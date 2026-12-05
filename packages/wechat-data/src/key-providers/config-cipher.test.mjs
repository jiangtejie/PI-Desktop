import assert from "node:assert/strict";
import test from "node:test";
import providerModule from "./config-cipher.cjs";

const { createConfigCipherProvider, DEFAULT_DESCRIPTOR } = providerModule;

const BASE = 0x10000;
const MARKER_OFFSET = 0x100;
const PAIR_OFFSET = 0x200;
const NODE_OFFSET = 0x1f0;
const CFG_OFFSET = 0x300;
const VECTOR_OFFSET = 0x388;
const BLOB_OFFSET = 0x400;

function writeU64(buffer, offset, value) {
  buffer.writeBigUInt64LE(BigInt(value), offset);
}

function descriptor(overrides = {}) {
  return {
    ...DEFAULT_DESCRIPTOR,
    processNames: ["Weixin.exe"],
    xorMaskHex: "00ff",
    scanChunkBytes: 64 * 1024,
    scanOverlapBytes: 64,
    ...overrides,
  };
}

function fixture() {
  const bytes = Buffer.alloc(0x1000);
  const key = "00112233445566778899aabbccddeeff".repeat(2);
  const salt = "fedcba9876543210".repeat(2);
  const configured = descriptor();
  Buffer.from(configured.marker).copy(bytes, MARKER_OFFSET);
  writeU64(bytes, PAIR_OFFSET, BASE + MARKER_OFFSET);
  writeU64(bytes, PAIR_OFFSET + 8, Buffer.byteLength(configured.marker));
  writeU64(bytes, NODE_OFFSET + configured.objectPointerOffset, BASE + CFG_OFFSET);
  writeU64(bytes, VECTOR_OFFSET + configured.vectorDataOffset, BASE + BLOB_OFFSET);
  const plain = Buffer.from(`x'${key}${salt}'`, "latin1");
  const mask = Buffer.from(configured.xorMaskHex, "hex");
  const blob = Buffer.alloc(plain.length);
  for (let index = 0; index < plain.length; index += 1) {
    blob[index] = plain[index] ^ mask[index % mask.length];
  }
  writeU64(bytes, VECTOR_OFFSET + configured.vectorLengthOffset, blob.length);
  blob.copy(bytes, BLOB_OFFSET);
  return { bytes, key, salt, descriptor: configured };
}

function fakeHost(bytes, { onRead } = {}) {
  const calls = [];
  return {
    calls,
    async listProcesses(names) {
      calls.push(["listProcesses", names]);
      return [{ pid: 42, name: "Weixin.exe", memoryBytes: 4096 }];
    },
    async listReadableRegions(pid) {
      calls.push(["listReadableRegions", pid]);
      return [{ baseAddress: BASE, size: bytes.length, protection: "read-only" }];
    },
    async readProcessMemory(pid, address, length, signal) {
      calls.push(["readProcessMemory", pid, address, length, signal]);
      onRead?.();
      const offset = address - BASE;
      if (offset < 0 || offset + length > bytes.length) {
        return new Uint8Array(0);
      }
      return bytes.subarray(offset, offset + length);
    },
    async listAccountFiles() {
      return [];
    },
    async readAccountFile() {
      return new Uint8Array(0);
    },
    reportProgress(message) {
      calls.push(["reportProgress", message]);
    },
  };
}

test("probes a running WeChat process", async () => {
  const { bytes, descriptor: configured } = fixture();
  const provider = createConfigCipherProvider({ descriptor: configured });
  const result = await provider.probe({
    accountDir: "C:\\account",
    dbStoragePath: "C:\\account\\db_storage",
    platform: "win32",
    host: fakeHost(bytes),
  });
  assert.deepEqual(result, { supported: true });
});

test("extracts a synthetic candidate from the Config.Cipher layout", async () => {
  const { bytes, key, salt, descriptor: configured } = fixture();
  const provider = createConfigCipherProvider({ descriptor: configured });
  const result = await provider.acquire({
    accountDir: "C:\\account",
    dbStoragePath: "C:\\account\\db_storage",
    platform: "win32",
    host: fakeHost(bytes),
    timeoutMs: 1_000,
  });
  assert.equal(result.provider.id, "config-cipher-2026");
  assert.deepEqual(result.databaseKeyCandidates, [
    { key, salt, layer: "db-key" },
  ]);
});

test("returns no candidates when the marker is absent", async () => {
  const { descriptor: configured } = fixture();
  const provider = createConfigCipherProvider({ descriptor: configured });
  const result = await provider.acquire({
    accountDir: "C:\\account",
    dbStoragePath: "C:\\account\\db_storage",
    platform: "win32",
    host: fakeHost(Buffer.alloc(0x1000)),
    timeoutMs: 1_000,
  });
  assert.deepEqual(result.databaseKeyCandidates, []);
});

test("honors cancellation before scanning memory", async () => {
  const { bytes, descriptor: configured } = fixture();
  const provider = createConfigCipherProvider({ descriptor: configured });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    provider.acquire({
      accountDir: "C:\\account",
      dbStoragePath: "C:\\account\\db_storage",
      platform: "win32",
      host: fakeHost(bytes),
      timeoutMs: 1_000,
      signal: controller.signal,
    }),
    (error) => error.code === "KEY_PROVIDER_CANCELLED",
  );
});
