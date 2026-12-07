/**
 * Offline DAT image-key derivation.
 *
 * WeChat 4.x derives the account's DAT image AES key from its numeric uin:
 * `md5(`${uin}${wxid}`)[0:16]`, whose ASCII hex characters are used directly
 * as the AES-128 key. The derivation is entirely read-only and needs no
 * running WeChat process, no hook, and no third-party binary:
 *
 * - The uin candidates come from kvcomm cache file names under
 *   `%APPDATA%/Tencent/xwechat/<component>/kvcomm`, whose names embed the
 *   account uin as a decimal run. Wrong numbers simply fail verification.
 * - The XOR key comes from cached `_t.dat` templates (the last two bytes vote:
 *   `x ^ 0xff === y ^ 0xd9`).
 * - A V2 template's first AES block `[0x0f, 0x1f)` is the verifier: the
 *   derived key must decrypt it to a known image magic (or WeChat's wxgf).
 *
 * The key is returned to the caller and never logged. This module bounds
 * every input: template walk count, candidate count, and the candidate digit
 * length.
 */
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const V2_SIGNATURE = Buffer.from([0x07, 0x08, 0x56, 0x32, 0x08, 0x07]);
const TEMPLATE_CAP = 2048;
const TEMPLATE_READ_BUDGET = 64 * 1024 * 1024;
const UIN_CANDIDATE_CAP = 400;
const MIN_UIN_DIGITS = 5;
const MAX_UIN_DIGITS = 12;
const MAX_WALK_DEPTH = 12;

function defaultKvcommRoot() {
  const appData =
    typeof process.env.APPDATA === "string" ? process.env.APPDATA.trim() : "";
  if (appData) return path.join(appData, "Tencent", "xwechat");
  // The data service runs under a minimal environment that drops APPDATA;
  // USERPROFILE is the same directory's parent and is still forwarded.
  const profile =
    typeof process.env.USERPROFILE === "string" ? process.env.USERPROFILE.trim() : "";
  return profile
    ? path.join(profile, "AppData", "Roaming", "Tencent", "xwechat")
    : null;
}

/** The account folder that holds `msg/`; a selected `db_storage` steps up. */
function accountRoot(accountDir) {
  const resolved = path.resolve(accountDir);
  return path.basename(resolved).toLowerCase() === "db_storage"
    ? path.dirname(resolved)
    : resolved;
}

/** The account id used in the key formula: the wxid without its folder suffix. */
function accountWxid(accountDir) {
  const name = path.basename(path.resolve(accountDir));
  const wxid = /^(wxid_[A-Za-z0-9]+)/i.exec(name)?.[1];
  if (wxid) return wxid;
  const stripped = /^(.+)_[A-Za-z0-9]{4}$/.exec(name)?.[1];
  return stripped && stripped.length > 0 ? stripped : name;
}

function looksLikeImageStart(bytes) {
  if (bytes.length < 12) return false;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return true;
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return true;
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return true;
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return true;
  }
  if (bytes[0] === 0x77 && bytes[1] === 0x78 && bytes[2] === 0x67 && bytes[3] === 0x66) {
    return true;
  }
  return false;
}

function walkTemplateFiles(dir, out, cap, depth = 0) {
  if (out.length >= cap || depth > MAX_WALK_DEPTH) return;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (out.length >= cap) return;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkTemplateFiles(fullPath, out, cap, depth + 1);
    } else if (entry.isFile() && /_t\.dat$/i.test(entry.name)) {
      out.push(fullPath);
    }
  }
}

/**
 * XOR vote plus the first V2 template block, or a null pair.
 *
 * Real accounts mix formats: templates whose last two bytes do not satisfy
 * `xorKey === (y ^ 0xd9)` are junk for this rule and must not win the vote
 * (an account can have more junk templates than valid ones). Only
 * self-consistent pairs count, and the read volume is budgeted.
 */
function readTemplateKeys(templates) {
  const votes = new Map();
  let budget = TEMPLATE_READ_BUDGET;
  for (const file of templates) {
    if (budget <= 0) break;
    let bytes;
    try {
      bytes = fs.readFileSync(file);
    } catch {
      // An unreadable template must not hide the rest.
      continue;
    }
    budget -= bytes.length;
    if (bytes.length < 2) continue;
    const x = bytes[bytes.length - 2];
    const y = bytes[bytes.length - 1];
    const xorKey = x ^ 0xff;
    if (xorKey !== (y ^ 0xd9)) continue;
    votes.set(xorKey, (votes.get(xorKey) ?? 0) + 1);
  }
  let xorKey = null;
  for (const [candidate, count] of votes) {
    if (xorKey === null || count > (votes.get(xorKey) ?? 0)) xorKey = candidate;
  }
  if (xorKey === null) return { xorKey: null, cipher: null };

  budget = TEMPLATE_READ_BUDGET;
  for (const file of templates) {
    if (budget <= 0) break;
    let bytes;
    try {
      bytes = fs.readFileSync(file);
    } catch {
      continue;
    }
    budget -= bytes.length;
    if (bytes.length < 0x1f) continue;
    if (!bytes.subarray(0, 6).equals(V2_SIGNATURE)) continue;
    return { xorKey, cipher: bytes.subarray(0x0f, 0x1f) };
  }
  return { xorKey, cipher: null };
}

function collectUinCandidates(kvcommRoot) {
  const candidates = [];
  const seen = new Set();
  let components;
  try {
    components = fs.readdirSync(kvcommRoot, { withFileTypes: true });
  } catch {
    return candidates;
  }
  for (const component of components) {
    if (!component.isDirectory() || candidates.length >= UIN_CANDIDATE_CAP) continue;
    let names;
    try {
      names = fs.readdirSync(path.join(kvcommRoot, component.name, "kvcomm"));
    } catch {
      continue;
    }
    for (const name of names) {
      for (const match of name.matchAll(new RegExp(`\\d{${MIN_UIN_DIGITS},${MAX_UIN_DIGITS}}`, "g"))) {
        const value = Number(match[0]);
        if (!Number.isSafeInteger(value) || value <= 0 || seen.has(value)) continue;
        seen.add(value);
        candidates.push(value);
        if (candidates.length >= UIN_CANDIDATE_CAP) break;
      }
      if (candidates.length >= UIN_CANDIDATE_CAP) break;
    }
  }
  return candidates;
}

function aesKeyCandidates(uin, wxid) {
  return crypto
    .createHash("md5")
    .update(`${uin}${wxid}`)
    .digest("hex")
    .slice(0, 16);
}

function cipherDecryptsToImage(cipher, aesKey) {
  try {
    const decipher = crypto.createDecipheriv(
      "aes-128-ecb",
      Buffer.from(aesKey, "ascii"),
      null,
    );
    decipher.setAutoPadding(false);
    const plain = Buffer.concat([decipher.update(cipher), decipher.final()]);
    return looksLikeImageStart(plain);
  } catch {
    return false;
  }
}

/**
 * Derive the image key pair for one account folder.
 *
 * Returns `{ imageKeys: {xorKey, aesKey} | null, templateCount, reason }`;
 * `reason` is a stable code for diagnosis and never includes key material.
 */
function deriveImageKeys({
  accountDir,
  kvcommRoot = defaultKvcommRoot(),
  templateCap = TEMPLATE_CAP,
} = {}) {
  if (typeof accountDir !== "string" || accountDir.trim().length === 0) {
    throw Object.assign(new Error("account directory is required"), {
      code: "INVALID_ARGUMENT",
    });
  }
  const root = accountRoot(accountDir);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    throw Object.assign(new Error("account directory is missing"), {
      code: "INVALID_ARGUMENT",
    });
  }
  const templates = [];
  walkTemplateFiles(path.join(root, "msg"), templates, templateCap);
  const templateCount = templates.length;
  if (templateCount === 0) {
    return { imageKeys: null, templateCount, reason: "no-template" };
  }
  const { xorKey, cipher } = readTemplateKeys(templates);
  if (xorKey === null) {
    return { imageKeys: null, templateCount, reason: "no-xor-key" };
  }
  if (cipher === null) {
    return { imageKeys: null, templateCount, reason: "no-v2-template" };
  }
  const wxid = accountWxid(root);
  if (!wxid) {
    return { imageKeys: null, templateCount, reason: "no-account-id" };
  }
  const candidates = collectUinCandidates(kvcommRoot);
  if (candidates.length === 0) {
    return { imageKeys: null, templateCount, reason: "no-kvcomm" };
  }
  for (const uin of candidates) {
    const aesKey = aesKeyCandidates(uin, wxid);
    if (cipherDecryptsToImage(cipher, aesKey)) {
      return {
        imageKeys: { xorKey, aesKey },
        templateCount,
        reason: "derived",
      };
    }
  }
  return { imageKeys: null, templateCount, reason: "no-verified-key" };
}

module.exports = { deriveImageKeys, defaultKvcommRoot, accountWxid };
