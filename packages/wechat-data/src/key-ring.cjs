/**
 * Key-ring normalization shared by the connection handler and the real adapter.
 *
 * P1-A imports the `wdecode` JSON over the typed connection payload, but P0
 * users still have key files written by the same tool. Those files may be:
 *
 * - the P1-A envelope `{ version: 1|2, keys: {...}, passphrase? }`;
 * - a passphrase-only ring (`keys` empty or absent) whose single 64-hex
 *   account key opens every database;
 * - a legacy flat map `{ "<db label>": "<key>" }` with no `keys` object,
 *   optionally carrying the account passphrase under an alias.
 *
 * Every accepted shape is folded into one canonical
 * `{ version, passphrase, keys }` record so downstream code never
 * re-implements the alias list. `passphrase` is only taken from a 64-hex
 * string; the vendored reader rejects anything else anyway.
 */
const PASSPHRASE_FIELDS = ["passphrase", "accountKey", "account_key", "passphraseHex"];
const KEY_HEX_PATTERN = /^[0-9a-fA-F]{64}$/;

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readPassphrase(value) {
  for (const field of PASSPHRASE_FIELDS) {
    const candidate = value[field];
    if (typeof candidate === "string" && KEY_HEX_PATTERN.test(candidate)) {
      return candidate;
    }
  }
  return null;
}

function readVersion(value) {
  return value.version === 1 || value.version === 2 ? value.version : 1;
}

/**
 * Canonical `{ version, passphrase, keys }`, or `null` when the document
 * cannot describe at least one usable key layer. The returned `keys` object
 * is the caller's, not a copy: validation is intentionally shallow and the
 * vendored reader ignores unusable entries.
 */
function normalizeKeyRing(value) {
  if (!isRecord(value)) return null;
  const passphrase = readPassphrase(value);
  if (Object.prototype.hasOwnProperty.call(value, "keys")) {
    // The envelope path keeps its P1-A version gate; only an empty ring may
    // fall back to the passphrase layer.
    if (value.version !== 1 && value.version !== 2) return null;
    if (!isRecord(value.keys)) return null;
    if (Object.keys(value.keys).length > 0) {
      return { version: value.version, passphrase, keys: value.keys };
    }
    return passphrase ? { version: value.version, passphrase, keys: {} } : null;
  }
  // No `keys` object: a legacy flat map. `version` is metadata, and the
  // passphrase aliases are not database labels.
  const keys = {};
  for (const [label, key] of Object.entries(value)) {
    if (label === "version" || PASSPHRASE_FIELDS.includes(label)) continue;
    keys[label] = key;
  }
  const version = readVersion(value);
  if (Object.keys(keys).length > 0) return { version, passphrase, keys };
  return passphrase ? { version, passphrase, keys } : null;
}

module.exports = { normalizeKeyRing };
