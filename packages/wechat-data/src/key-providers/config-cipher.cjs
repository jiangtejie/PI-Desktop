/**
 * Config.Cipher key provider.
 *
 * Read-only strategy: scan discovered WeChat process regions for the
 * `com.Tencent.WCDB.Config.Cipher` marker, follow the node/cfg/vector layout
 * described by the descriptor, XOR-decode the blob, and return only candidate
 * key/salt pairs. It never writes memory, injects code, or decides that a
 * candidate is trusted; the host must verify candidates against page-1 HMAC.
 */
const MAX_ADDRESS = 0x0000800000000000;

const DEFAULT_MANIFEST = Object.freeze({
  apiVersion: 1,
  id: "config-cipher-2026",
  version: "1.0.0",
  displayName: "Config.Cipher",
  description: "Read-only Config.Cipher key discovery for WeChat 4.x.",
  platform: "win32",
  wechatVersionRange: ">=4.1.11 <5.0.0",
  priority: 50,
  capabilities: ["database-keys"],
});

const DEFAULT_DESCRIPTOR = Object.freeze({
  type: "config-cipher",
  processNames: ["Weixin.exe", "WeChat.exe"],
  marker: "com.Tencent.WCDB.Config.Cipher",
  nodeBackOffset: 0x10,
  nodePointerOffset: 0x10,
  nodeLengthOffset: 0x18,
  objectPointerOffset: 0x28,
  blobVectorOffset: 0x88,
  vectorDataOffset: 0x8,
  vectorLengthOffset: 0x10,
  maxBlobBytes: 1024,
  xorMaskHex: "d2c7442458020000004889442450488b450048844c2448488944254048584c24",
  keyPattern: "[xX]'([0-9a-fA-F]{64,192})'",
  keyLength: 64,
  saltLength: 32,
  minDistinctBytes: 15,
  scanChunkBytes: 8 * 1024 * 1024,
  scanOverlapBytes: 64,
});

function providerError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function readU64(bytes, offset = 0) {
  if (!(bytes instanceof Uint8Array) || bytes.length < offset + 8) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const value = view.getBigUint64(offset, true);
  return value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : null;
}

function writeU64(buffer, offset, value) {
  buffer.writeBigUInt64LE(BigInt(value), offset);
}

function sameAddress(value, expected) {
  return value !== null && value === expected;
}

function decodeBlob(blob, xorMaskHex) {
  const mask = Buffer.from(xorMaskHex, "hex");
  if (mask.length === 0) return Buffer.alloc(0);
  const output = Buffer.alloc(blob.length);
  for (let index = 0; index < blob.length; index += 1) {
    output[index] = blob[index] ^ mask[index % mask.length];
  }
  return output;
}

function distinctBytes(value) {
  const bytes = Buffer.from(value, "hex");
  return new Set(bytes).size;
}

function candidateKeysFromPlainText(text, descriptor) {
  const pattern = new RegExp(descriptor.keyPattern, "g");
  const candidates = [];
  for (const match of text.matchAll(pattern)) {
    const run = String(match[1] ?? "").toLowerCase();
    if (!/^[0-9a-f]+$/.test(run)) continue;
    const starts = [0];
    if (run.length > 96) {
      for (let offset = 32; offset + 64 <= run.length; offset += 32) {
        starts.push(offset);
      }
    }
    for (const start of starts) {
      const key = run.slice(start, start + descriptor.keyLength);
      if (key.length !== descriptor.keyLength) continue;
      if (distinctBytes(key) < descriptor.minDistinctBytes) continue;
      const saltStart = start + descriptor.keyLength;
      const saltEnd = saltStart + descriptor.saltLength;
      const salt =
        saltEnd <= run.length ? run.slice(saltStart, saltEnd) : undefined;
      candidates.push({ key, salt, layer: "db-key" });
    }
  }
  return candidates;
}

async function readExact(host, pid, address, length, signal) {
  if (!Number.isSafeInteger(address) || address < 0 || address + length > MAX_ADDRESS) {
    return null;
  }
  if (signal?.aborted) throw providerError("KEY_PROVIDER_CANCELLED", "cancelled");
  try {
    const bytes = await host.readProcessMemory(pid, address, length, signal);
    if (!(bytes instanceof Uint8Array) || bytes.length < length) return null;
    return bytes;
  } catch {
    return null;
  }
}

async function scanRegions(host, pid, regions, needle, descriptor, signal) {
  const addresses = new Set();
  const chunkBytes = descriptor.scanChunkBytes;
  const overlap = descriptor.scanOverlapBytes;
  for (const region of regions) {
    if (signal?.aborted) throw providerError("KEY_PROVIDER_CANCELLED", "cancelled");
    const base = region.baseAddress;
    const size = region.size;
    if (!Number.isSafeInteger(base) || !Number.isSafeInteger(size) || size <= 0) {
      continue;
    }
    for (let offset = 0; offset < size; offset += Math.max(1, chunkBytes - overlap)) {
      const length = Math.min(chunkBytes, size - offset);
      const bytes = await readExact(host, pid, base + offset, length, signal);
      if (!bytes) continue;
      let cursor = bytes.indexOf(needle, 0);
      while (cursor >= 0) {
        addresses.add(base + offset + cursor);
        cursor = bytes.indexOf(needle, cursor + 1);
      }
      if (length < chunkBytes) break;
    }
  }
  return [...addresses];
}

async function acquireConfigCipher(host, descriptor, manifest, context) {
  const processes = await host.listProcesses(descriptor.processNames);
  if (!processes.length) {
    throw providerError("KEY_PROVIDER_UNSUPPORTED", "WeChat process was not found");
  }
  const deadline = Date.now() + Math.max(1, context.timeoutMs ?? 60_000);
  const signal = context.signal;
  const marker = Buffer.from(descriptor.marker, "utf8");
  const candidates = new Map();

  for (const process of processes.sort(
    (left, right) => (right.memoryBytes ?? 0) - (left.memoryBytes ?? 0),
  )) {
    if (signal?.aborted) throw providerError("KEY_PROVIDER_CANCELLED", "cancelled");
    if (Date.now() > deadline) throw providerError("KEY_PROVIDER_TIMEOUT", "timed out");
    const regions = await host.listReadableRegions(process.pid);
    const needles = await scanRegions(host, process.pid, regions, marker, descriptor, signal);

    for (const needle of needles) {
      if (signal?.aborted) throw providerError("KEY_PROVIDER_CANCELLED", "cancelled");
      if (Date.now() > deadline) throw providerError("KEY_PROVIDER_TIMEOUT", "timed out");
      const pair = Buffer.alloc(16);
      writeU64(pair, 0, needle);
      pair.writeBigUInt64LE(BigInt(marker.length), 8);
      const hits = await scanRegions(host, process.pid, regions, pair, descriptor, signal);
      for (const hit of hits) {
        const nodeAddress = hit - descriptor.nodeBackOffset;
        const nodeSize = Math.max(
          descriptor.nodePointerOffset + 8,
          descriptor.nodeLengthOffset + 8,
          descriptor.objectPointerOffset + 8,
        );
        const node = await readExact(host, process.pid, nodeAddress, nodeSize, signal);
        if (!node) continue;
        if (!sameAddress(readU64(node, descriptor.nodePointerOffset), needle)) continue;
        if (readU64(node, descriptor.nodeLengthOffset) !== marker.length) continue;
        const configAddress = readU64(node, descriptor.objectPointerOffset);
        if (configAddress === null) continue;
        const objectAddress = configAddress + descriptor.blobVectorOffset;
        const objectSize = Math.max(
          descriptor.vectorDataOffset + 8,
          descriptor.vectorLengthOffset + 8,
        );
        const object = await readExact(
          host,
          process.pid,
          objectAddress,
          objectSize,
          signal,
        );
        if (!object) continue;
        const dataAddress = readU64(object, descriptor.vectorDataOffset);
        const dataLength = readU64(object, descriptor.vectorLengthOffset);
        if (
          dataAddress === null ||
          dataLength === null ||
          dataLength === 0 ||
          dataLength > descriptor.maxBlobBytes
        ) {
          continue;
        }
        const blob = await readExact(host, process.pid, dataAddress, dataLength, signal);
        if (!blob) continue;
        const plain = decodeBlob(blob, descriptor.xorMaskHex).toString("latin1");
        for (const candidate of candidateKeysFromPlainText(plain, descriptor)) {
          const identity = `${candidate.key}:${candidate.salt ?? ""}`;
          if (!candidates.has(identity)) candidates.set(identity, candidate);
        }
      }
    }
  }

  return [...candidates.values()];
}

function createConfigCipherProvider({
  manifest = DEFAULT_MANIFEST,
  descriptor = DEFAULT_DESCRIPTOR,
} = {}) {
  return {
    manifest,
    async probe(context) {
      const processes = await context.host.listProcesses(descriptor.processNames);
      return processes.length > 0
        ? { supported: true }
        : { supported: false, reason: "WeChat process was not found" };
    },
    async acquire(context) {
      try {
        const databaseKeyCandidates = await acquireConfigCipher(
          context.host,
          descriptor,
          manifest,
          context,
        );
        return {
          provider: {
            id: manifest.id,
            version: manifest.version,
          },
          databaseKeyCandidates,
        };
      } catch (error) {
        if (typeof error?.code === "string") throw error;
        throw providerError("KEY_PROVIDER_ACQUIRE_FAILED", "Config.Cipher scan failed");
      }
    },
  };
}

module.exports = {
  DEFAULT_DESCRIPTOR,
  DEFAULT_MANIFEST,
  createConfigCipherProvider,
  decodeBlob,
  candidateKeysFromPlainText,
};
