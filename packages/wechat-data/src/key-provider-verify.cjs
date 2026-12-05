/**
 * Host-side verification and attribution for KeyProviderV1 candidates.
 *
 * Providers only propose key/salt values. This module maps them to database
 * pages, verifies every key with the real SQLCipher page-1 HMAC, and returns a
 * key ring plus coverage. Nothing here trusts a provider's "layer" hint; the
 * hint only selects which verification path is worth trying first.
 */
const fs = require("node:fs");
const path = require("node:path");

const vendorDist = path.join(__dirname, "..", "vendor", "wx-decode", "dist");
const dbSession = require(path.join(vendorDist, "dbSession.js"));
const sqlcipher = require(path.join(vendorDist, "sqlcipher.js"));

const KEY_PATTERN = /^[0-9a-f]{64}$/;
const SALT_PATTERN = /^[0-9a-f]{32}$/;

function readPage1(file) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    return null;
  }
  if (stat.size < sqlcipher.PAGE_SIZE) return null;
  let fd;
  try {
    fd = fs.openSync(file, "r");
    const page = Buffer.alloc(sqlcipher.PAGE_SIZE);
    const read = fs.readSync(fd, page, 0, sqlcipher.PAGE_SIZE, 0);
    return read === sqlcipher.PAGE_SIZE ? page : null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/** Read the first page of every database under the consented db_storage root. */
function collectDatabasePages(dbStoragePath) {
  const pages = [];
  const skipped = [];
  for (const file of dbSession.listAllDbFiles(dbStoragePath)) {
    const label = dbSession.dbLabel(dbStoragePath, file);
    const page = readPage1(file);
    if (!page) {
      skipped.push(label);
      continue;
    }
    pages.push({
      label,
      salt: page.subarray(0, sqlcipher.SALT_SIZE).toString("hex"),
      page1: page,
    });
  }
  return { pages, skipped };
}

function normalizeCandidate(candidate) {
  if (!candidate || typeof candidate !== "object") return null;
  const key = typeof candidate.key === "string" ? candidate.key.toLowerCase() : "";
  if (!KEY_PATTERN.test(key)) return null;
  const salt =
    typeof candidate.salt === "string" && SALT_PATTERN.test(candidate.salt.toLowerCase())
      ? candidate.salt.toLowerCase()
      : undefined;
  const layer =
    candidate.layer === "db-key" ||
    candidate.layer === "passphrase" ||
    candidate.layer === "unknown"
      ? candidate.layer
      : "unknown";
  return { key, salt, layer };
}

function verifyKeyCandidates(
  databasePages,
  candidates,
  {
    skipped = [],
    verifyRaw = sqlcipher.verifyEncryptedPage1Raw,
    verifyPass = sqlcipher.verifyEncryptedPage1,
  } = {},
) {
  const pages = databasePages.map((page) => ({
    ...page,
    salt: String(page.salt).toLowerCase(),
  }));
  const skippedLabels = new Set(skipped);
  const keyByLabel = new Map();
  let passphrase = null;
  const seen = new Set();

  for (const rawCandidate of candidates) {
    const candidate = normalizeCandidate(rawCandidate);
    if (!candidate) continue;
    const identity = `${candidate.key}:${candidate.salt ?? ""}`;
    if (seen.has(identity)) continue;
    seen.add(identity);

    if (
      candidate.layer === "passphrase" ||
      (candidate.layer === "unknown" && candidate.salt === undefined)
    ) {
      let all = true;
      let any = false;
      for (const page of pages) {
        try {
          if (verifyPass(page.page1, Buffer.from(candidate.key, "hex"))) any = true;
          else all = false;
        } catch {
          all = false;
        }
      }
      if (any && all && pages.length > 0) {
        passphrase = candidate.key;
        break;
      }
    }

    const targets = candidate.salt
      ? pages.filter((page) => page.salt === candidate.salt)
      : pages.filter((page) => !keyByLabel.has(page.label));
    for (const page of targets) {
      if (keyByLabel.has(page.label)) continue;
      try {
        if (verifyRaw(page.page1, Buffer.from(candidate.key, "hex"))) {
          keyByLabel.set(page.label, candidate.key);
        }
      } catch {
        // A malformed page/candidate must not abort the other databases.
      }
    }
  }

  const matched = passphrase ? pages.length : keyByLabel.size;
  const missing = passphrase
    ? []
    : pages.filter((page) => !keyByLabel.has(page.label)).map((page) => page.label);
  const verifiedLabels = passphrase
    ? pages.map((page) => page.label)
    : [...keyByLabel.keys()];
  const required = {
    session: verifiedLabels.includes("session/session.db"),
    contact: verifiedLabels.includes("contact/contact.db"),
    message: verifiedLabels.some((label) => label.startsWith("message/")),
  };
  const coverage = {
    layer: passphrase ? "passphrase" : keyByLabel.size > 0 ? "db-keys" : "none",
    matched,
    total: pages.length + skippedLabels.size,
    missing,
    invalid: [],
    skipped: [...skippedLabels],
    required,
    ok: required.session && required.contact && required.message,
    partial:
      missing.length > 0 ||
      skippedLabels.size > 0,
  };
  const keyRing = passphrase
    ? { version: 2, passphrase, keys: Object.fromEntries(keyByLabel) }
    : keyByLabel.size > 0
      ? { version: 2, keys: Object.fromEntries(keyByLabel) }
      : null;

  return {
    keyRing,
    passphrase,
    coverage,
    matched,
    total: pages.length + skippedLabels.size,
  };
}

module.exports = {
  collectDatabasePages,
  verifyKeyCandidates,
};
