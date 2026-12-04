const fs = require("node:fs");
const path = require("node:path");

/**
 * Adapter around the vendored MIT `wdecode` reader (see ../vendor/wx-decode).
 * It loads a local key ring once, verifies every database's page-1 HMAC, and
 * exposes session/message reads against the user-selected `db_storage`.
 * Read-only; keys never leave this process or enter logs.
 */
const vendorDist = path.join(__dirname, "../vendor/wx-decode/dist");
const dbKeys = require(path.join(vendorDist, "dbKeys.js"));
const dbSession = require(path.join(vendorDist, "dbSession.js"));
const sqlcipher = require(path.join(vendorDist, "sqlcipher.js"));
const dbExplorer = require(path.join(vendorDist, "dbExplorer.js"));
const mediaIndex = require(path.join(vendorDist, "mediaIndex.js"));
const dat = require(path.join(vendorDist, "dat.js"));

let loadedKeysFile = null;
let loadedKeysSignature = null;
let loadedKeysVersion = null;
let cachedOptions = null;
let cachedPreflight = null;
let cachedPreflightSignature = null;
let mediaIndexCache = null;
let mediaIndexAccount = null;
let loadedImageKeysFile = null;
let loadedImageKeysSignature = null;
let imageKeys = null;

function realError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function resolveDbStorage(root) {
  if (!root) {
    throw realError("WECHAT_NOT_CONNECTED", "no WeChat data root selected");
  }
  const resolved = path.resolve(root);
  if (path.basename(resolved).toLowerCase() === "db_storage" && fs.existsSync(resolved)) {
    return resolved;
  }
  const nested = path.join(resolved, "db_storage");
  if (fs.existsSync(nested)) return nested;
  if (fs.existsSync(resolved)) return resolved;
  throw realError("WECHAT_NOT_CONNECTED", "WeChat db_storage was not found");
}

function accountWxid(dbStoragePath) {
  const accountDir = path.basename(path.dirname(dbStoragePath));
  const match = /^(wxid_[A-Za-z0-9]+)/.exec(accountDir);
  return match ? match[1] : undefined;
}

function fileSignature(file) {
  try {
    const stat = fs.statSync(file);
    return `${stat.size}:${stat.mtimeMs}`;
  } catch {
    return "missing";
  }
}

function loadKeyFile(keysFile) {
  const resolvedKeys = keysFile ? path.resolve(keysFile) : "";
  if (!resolvedKeys || !fs.existsSync(resolvedKeys)) {
    throw realError("WECHAT_KEY_INVALID", "key ring file was not found");
  }
  const stat = fs.statSync(resolvedKeys);
  const signature = `${stat.size}:${stat.mtimeMs}`;
  if (loadedKeysFile === resolvedKeys && loadedKeysSignature === signature) {
    return;
  }

  let version = 1;
  try {
    version = Number(JSON.parse(fs.readFileSync(resolvedKeys, "utf8")).version ?? 1);
  } catch {
    throw realError("WECHAT_KEY_INVALID", "key ring could not be read");
  }

  dbKeys.resetKeyMap();
  let count = 0;
  try {
    count = dbKeys.loadKeyMapFile(resolvedKeys);
  } catch {
    throw realError("WECHAT_KEY_INVALID", "key ring could not be loaded");
  }
  if (!count) {
    throw realError("WECHAT_KEY_INVALID", "key ring is empty");
  }

  loadedKeysFile = resolvedKeys;
  loadedKeysSignature = signature;
  loadedKeysVersion = version;
  cachedPreflight = null;
  cachedPreflightSignature = null;
}

function init(root, keysFile) {
  const dbStoragePath = resolveDbStorage(root);
  loadKeyFile(keysFile);
  if (!cachedOptions || cachedOptions.dbStoragePath !== dbStoragePath) {
    cachedOptions = {
      dbStoragePath,
      keyHex: "",
      myWxid: accountWxid(dbStoragePath),
      useCache: true,
    };
    cachedPreflight = null;
    cachedPreflightSignature = null;
  }
  return cachedOptions;
}

function readPage1(file) {
  const stat = fs.statSync(file);
  if (stat.size < sqlcipher.PAGE_SIZE) return null;
  const fd = fs.openSync(file, "r");
  try {
    const page = Buffer.alloc(sqlcipher.PAGE_SIZE);
    const read = fs.readSync(fd, page, 0, sqlcipher.PAGE_SIZE, 0);
    return read === sqlcipher.PAGE_SIZE ? page : null;
  } finally {
    fs.closeSync(fd);
  }
}

function preflight(options) {
  const opts = options || cachedOptions;
  if (!opts) {
    throw realError("WECHAT_NOT_CONNECTED", "wechat data service is not initialized");
  }

  const files = dbSession.listAllDbFiles(opts.dbStoragePath);
  const dbSignature = files.map(fileSignature).join("|");
  const signature = `${loadedKeysSignature}|${opts.dbStoragePath}|${dbSignature}`;
  if (cachedPreflight && cachedPreflightSignature === signature) {
    return cachedPreflight;
  }

  const entries = dbKeys.keyMapEntries();
  const keyedLabels = new Set(Object.keys(entries).map(dbKeys.normalizeDbLabel));
  const passphrase = dbKeys.getAccountPassphrase();
  const verified = new Set();
  const missing = [];
  const invalid = [];
  const skipped = [];
  let matched = 0;

  for (const file of files) {
    const label = dbSession.dbLabel(opts.dbStoragePath, file);
    let page = null;
    try {
      page = readPage1(file);
    } catch {
      skipped.push(label);
      continue;
    }
    if (!page) {
      skipped.push(label);
      continue;
    }

    const normalized = dbKeys.normalizeDbLabel(label);
    let ok = false;
    if (keyedLabels.has(normalized)) {
      try {
        const keyHex = dbKeys.resolveKeyForDb("", label);
        ok = sqlcipher.verifyEncryptedPage1Raw(page, Buffer.from(keyHex, "hex"));
      } catch {
        ok = false;
      }
    }
    if (!ok && passphrase) {
      try {
        ok = sqlcipher.verifyEncryptedPage1(page, Buffer.from(passphrase, "hex"));
      } catch {
        ok = false;
      }
    }

    if (ok) {
      matched += 1;
      verified.add(label);
    } else if (keyedLabels.has(normalized) || passphrase) {
      invalid.push(label);
    } else {
      missing.push(label);
    }
  }

  const required = {
    session: verified.has("session/session.db"),
    contact: verified.has("contact/contact.db"),
    message: [...verified].some((label) => label.startsWith("message/")),
  };
  const ok = required.session && required.contact && required.message;
  const coverage = {
    layer: dbKeys.keyLayer(),
    matched,
    total: files.length,
    missing,
    invalid,
    skipped,
    required,
    ok,
    partial: missing.length > 0 || invalid.length > 0 || skipped.length > 0,
  };

  cachedPreflight = coverage;
  cachedPreflightSignature = signature;
  return coverage;
}

function status() {
  const coverage = preflight();
  return {
    mode: "real",
    configured: true,
    keyRingVersion: loadedKeysVersion,
    coverage,
  };
}

async function listSessions(options) {
  return dbExplorer.getSessionsData(options);
}

async function listMessages(options, sessionId, limit) {
  return dbExplorer.getMessagesData(options, sessionId, limit);
}

function loadImageKeys() {
  const file = process.env.PI_WECHAT_IMAGE_KEYS_FILE || "";
  if (!file) return null;
  const resolved = path.resolve(file);
  if (!fs.existsSync(resolved)) {
    throw realError("WECHAT_IMAGE_KEY_REQUIRED", "image key file was not found");
  }
  const signature = fileSignature(resolved);
  if (loadedImageKeysFile === resolved && loadedImageKeysSignature === signature) {
    return imageKeys;
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(resolved, "utf8"));
  } catch {
    throw realError("WECHAT_IMAGE_KEY_REQUIRED", "image key file could not be read");
  }
  if (typeof parsed?.xorKey !== "number" || typeof parsed?.aesKey !== "string") {
    throw realError("WECHAT_IMAGE_KEY_REQUIRED", "image key file is incomplete");
  }
  imageKeys = { xorKey: parsed.xorKey, aesKey: parsed.aesKey };
  loadedImageKeysFile = resolved;
  loadedImageKeysSignature = signature;
  return imageKeys;
}

function getMediaIndex(options) {
  const accountDir = path.dirname(options.dbStoragePath);
  if (mediaIndexAccount !== accountDir) {
    mediaIndexCache = mediaIndex.buildMediaIndex(accountDir);
    mediaIndexAccount = accountDir;
  }
  return mediaIndexCache;
}

function datHint(descriptor) {
  if (descriptor.packedInfoBase64) {
    const packed = Buffer.from(descriptor.packedInfoBase64, "base64");
    const printable = Buffer.from(
      packed.map((byte) => (byte >= 0x20 && byte <= 0x7e ? byte : 0x20)),
    ).toString("utf8");
    const datMatch = /([0-9a-fA-F]{8,})(?:\.t)?\.dat/.exec(printable);
    if (datMatch?.[1]) return datMatch[1].toLowerCase();
    const hexMatch = /([0-9a-fA-F]{16,})/.exec(printable);
    if (hexMatch?.[1]) return hexMatch[1].toLowerCase();
  }
  const contentMatch = /([0-9a-fA-F]{16,})/.exec(String(descriptor.content ?? ""));
  return contentMatch?.[1]?.toLowerCase() ?? null;
}

function mediaImage(descriptor) {
  const keys = loadImageKeys();
  if (!keys) {
    throw realError("WECHAT_IMAGE_KEY_REQUIRED", "image keys are not configured");
  }
  const options = cachedOptions;
  if (!options) {
    throw realError("WECHAT_NOT_CONNECTED", "wechat data service is not initialized");
  }
  const hint = datHint(descriptor);
  if (!hint) {
    throw realError("WECHAT_MEDIA_UNAVAILABLE", "image media hint was not found");
  }
  const files = mediaIndex
    .findMediaByPrefix(getMediaIndex(options), hint)
    .filter((file) => /\.dat$/i.test(file));
  if (!files.length) {
    throw realError("WECHAT_MEDIA_UNAVAILABLE", "image file is not cached locally");
  }
  let candidates;
  try {
    candidates = files
      .map((file) => ({ file, size: fs.statSync(file).size }))
      .sort((left, right) => right.size - left.size);
  } catch {
    throw realError("WECHAT_MEDIA_UNAVAILABLE", "image files could not be inspected");
  }
  const source = candidates[0];

  let raw;
  let result;
  try {
    raw = fs.readFileSync(source.file);
    result = dat.decryptDatBuffer(raw, {
      xorKey: Number(keys.xorKey),
      aesKey: keys.aesKey,
    });
  } catch {
    throw realError("WECHAT_MEDIA_UNAVAILABLE", "image could not be decoded");
  }
  if (!result?.data || !dat.looksLikeImage(result.data)) {
    throw realError("WECHAT_MEDIA_UNAVAILABLE", "image decode did not produce an image");
  }
  const bytes = result.data.length;
  if (bytes > 8 * 1024 * 1024) {
    throw realError("WECHAT_MEDIA_UNAVAILABLE", "image exceeds the delivery limit");
  }
  const extension = String(dat.detectImageExtension(result.data) ?? "").replace(/^\./, "").toLowerCase();
  const mime =
    extension === "jpg" || extension === "jpeg"
      ? "image/jpeg"
      : extension === "gif"
        ? "image/gif"
        : extension === "webp"
          ? "image/webp"
          : "image/png";
  return {
    kind: "image",
    mime,
    bytes,
    version: dat.getDatVersion(raw),
    tierCount: candidates.length,
    sourceBytes: source.size,
    dataUrl: `data:${mime};base64,${Buffer.from(result.data).toString("base64")}`,
  };
}

function createWavBuffer(pcmData, sampleRate = 24000, channels = 1) {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcmData.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * channels * 2, 28);
  header.writeUInt16LE(channels * 2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcmData.length, 40);
  return Buffer.concat([header, pcmData]);
}

async function readVoiceData(options, descriptor) {
  const mediaDbs = dbSession
    .listAllDbFiles(options.dbStoragePath)
    .filter((file) => /(?:^|[\\/])media_\d+\.db$/i.test(file));
  let found = null;

  await dbSession.withState(options, (state) => {
    for (const sourceDb of mediaDbs) {
      if (found) break;
      try {
        dbSession.withPlainDb(state, sourceDb, (db) => {
          const hasTable = db
            .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'VoiceInfo'")
            .all();
          if (!hasTable.length) return;

          if (descriptor.serverId && descriptor.serverId !== "0") {
            const byServer = db
              .prepare("SELECT voice_data FROM VoiceInfo WHERE CAST(svr_id AS TEXT) = ?")
              .get(String(descriptor.serverId));
            if (byServer?.voice_data) {
              found = byServer.voice_data;
              return;
            }
          }
          const byLocal = db
            .prepare("SELECT voice_data FROM VoiceInfo WHERE local_id = ? AND create_time = ?")
            .get(Number(descriptor.localId), Number(descriptor.createTime));
          if (byLocal?.voice_data) {
            found = byLocal.voice_data;
          }
        });
      } catch {
        // A media database this key cannot open must not hide the others.
      }
    }
  });

  if (!found) {
    throw realError("WECHAT_MEDIA_UNAVAILABLE", "voice data was not found");
  }
  return found;
}

async function mediaVoice(descriptor) {
  const options = cachedOptions;
  if (!options) {
    throw realError("WECHAT_NOT_CONNECTED", "wechat data service is not initialized");
  }
  const raw = await readVoiceData(options, descriptor);
  let silkWasm;
  try {
    silkWasm = require("silk-wasm");
  } catch {
    throw realError("WECHAT_MEDIA_UNAVAILABLE", "SILK decoder is unavailable");
  }
  let decoded;
  try {
    decoded = await silkWasm.decode(Buffer.from(raw), 24000);
  } catch {
    throw realError("WECHAT_MEDIA_UNAVAILABLE", "voice could not be decoded");
  }
  if (!decoded?.data) {
    throw realError("WECHAT_MEDIA_UNAVAILABLE", "voice decode returned no PCM data");
  }
  const wav = createWavBuffer(Buffer.from(decoded.data), 24000);
  if (wav.length > 10 * 1024 * 1024) {
    throw realError("WECHAT_MEDIA_UNAVAILABLE", "voice exceeds the delivery limit");
  }
  return {
    kind: "voice",
    mime: "audio/wav",
    bytes: wav.length,
    dataUrl: `data:audio/wav;base64,${wav.toString("base64")}`,
  };
}

module.exports = {
  init,
  preflight,
  status,
  listSessions,
  listMessages,
  mediaImage,
  mediaVoice,
};
