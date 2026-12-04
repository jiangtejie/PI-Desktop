const { existsSync } = require("node:fs");
const path = require("node:path");

/**
 * Adapter around the vendored MIT `wdecode` reader (see ../vendor/wx-decode).
 * It loads a local key ring once, then exposes session and message reads
 * against the user-selected `db_storage` directory. Read-only.
 */
const vendorDist = path.join(__dirname, "../vendor/wx-decode/dist");
const dbKeys = require(path.join(vendorDist, "dbKeys.js"));
const dbExplorer = require(path.join(vendorDist, "dbExplorer.js"));

let loadedKeysFile = null;
let cachedOptions = null;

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
  if (path.basename(resolved).toLowerCase() === "db_storage" && existsSync(resolved)) {
    return resolved;
  }
  const nested = path.join(resolved, "db_storage");
  if (existsSync(nested)) return nested;
  if (existsSync(resolved)) return resolved;
  throw realError("WECHAT_NOT_CONNECTED", "WeChat db_storage was not found");
}

function accountWxid(dbStoragePath) {
  const accountDir = path.basename(path.dirname(dbStoragePath));
  const match = /^(wxid_[A-Za-z0-9]+)/.exec(accountDir);
  return match ? match[1] : undefined;
}

function init(root, keysFile) {
  const dbStoragePath = resolveDbStorage(root);
  const resolvedKeys = keysFile ? path.resolve(keysFile) : "";
  if (!resolvedKeys || !existsSync(resolvedKeys)) {
    throw realError("WECHAT_KEY_INVALID", "key ring file was not found");
  }
  if (loadedKeysFile !== resolvedKeys) {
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
  }
  if (!cachedOptions || cachedOptions.dbStoragePath !== dbStoragePath) {
    cachedOptions = {
      dbStoragePath,
      keyHex: "",
      myWxid: accountWxid(dbStoragePath),
      useCache: true,
    };
  }
  return cachedOptions;
}

async function listSessions(options) {
  return dbExplorer.getSessionsData(options);
}

async function listMessages(options, sessionId, limit) {
  return dbExplorer.getMessagesData(options, sessionId, limit);
}

module.exports = { init, listSessions, listMessages };
