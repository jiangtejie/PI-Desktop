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

let loadedKeysFile = null;
let loadedKeysSignature = null;
let loadedKeysVersion = null;
let cachedOptions = null;
let cachedPreflight = null;
let cachedPreflightSignature = null;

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

module.exports = { init, preflight, status, listSessions, listMessages };
