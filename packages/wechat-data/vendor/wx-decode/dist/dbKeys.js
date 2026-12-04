"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.normalizeDbLabel = normalizeDbLabel;
exports.registerKeyMap = registerKeyMap;
exports.keyMapPathForAccount = keyMapPathForAccount;
exports.loadKeyMapFile = loadKeyMapFile;
exports.saveKeyMapFile = saveKeyMapFile;
exports.keyMapEntries = keyMapEntries;
exports.hasKeyMap = hasKeyMap;
exports.keyMapSize = keyMapSize;
exports.setAccountPassphrase = setAccountPassphrase;
exports.getAccountPassphrase = getAccountPassphrase;
exports.hasAccountPassphrase = hasAccountPassphrase;
exports.keyLayer = keyLayer;
exports.firstMappedKey = firstMappedKey;
exports.resolveKeyForDb = resolveKeyForDb;
exports.resetKeyMap = resetKeyMap;
const node_crypto_1 = require("node:crypto");
const node_fs_1 = require("node:fs");
const node_os_1 = require("node:os");
const node_path_1 = require("node:path");
/**
 * Key storage for both layers WeChat has used.
 *
 * **It is still one key per account.** An account has a single passphrase; each
 * database stores its own random 16-byte salt, and the AES key for that
 * database is `PBKDF2(passphrase, salt, 256000)`. So one secret opens every
 * database — the salt differs per file, the secret does not.
 *
 * What changed in 4.1.11+ is only *what WeChat caches in memory*: instead of
 * keeping the passphrase around (the old `x'<key><salt>'` literals), it caches
 * the already-derived per-database keys inside `Config.Cipher`. Those cached
 * values are `dbkey` (KDF output), one per database, which is why a memory scan
 * now returns N different values. They were all derived from the same
 * passphrase, and PBKDF2 cannot be run backwards, so they cannot be merged back
 * into it — but a hook on the call that hands the key to SQLCipher still sees
 * the passphrase itself.
 *
 * Therefore this module tracks both:
 * - `passphrase` — one per account, opens everything (preferred, set by a hook
 *   capture or supplied by the user);
 * - `keyMap` — label -> `dbkey` for the databases only a per-database key can
 *   open (the Config.Cipher scan result).
 *
 * Labels are the same relative paths `dbLabel()` produces.
 */
const HEX_KEY = /^[0-9a-f]{64}$/i;
const keyMap = new Map();
/**
 * The account-level passphrase, when one is known. Kept separate from `keyMap`
 * because it is not tied to a label — it opens every database of the account.
 */
let accountPassphrase = null;
function normalizeHexKey(value) {
    if (typeof value !== 'string')
        return null;
    const trimmed = value.trim().toLowerCase();
    return HEX_KEY.test(trimmed) ? trimmed : null;
}
function normalizeDbLabel(label) {
    return String(label || '')
        .replace(/\\/g, '/')
        .replace(/^[a-zA-Z]:\//, '')
        .replace(/^\.\//, '')
        .replace(/\/+/g, '/')
        .replace(/\/$/, '')
        .toLowerCase();
}
/** Fields other WeChat tooling uses for a 64-hex key inside an object entry. */
const KEY_FIELDS = ['enc_key', 'encKey', 'key', 'keyHex', 'dbKey', 'db_key'];
/** Fields that carry the account-level passphrase rather than a per-db key. */
const PASSPHRASE_FIELDS = ['passphrase', 'accountKey', 'account_key', 'passphraseHex'];
function extractKeyHex(value) {
    const direct = normalizeHexKey(value);
    if (direct)
        return direct;
    if (value && typeof value === 'object') {
        const record = value;
        for (const field of KEY_FIELDS) {
            const candidate = normalizeHexKey(record[field]);
            if (candidate)
                return candidate;
        }
    }
    return null;
}
function registerKeyMap(entries) {
    let added = 0;
    for (const [label, value] of Object.entries(entries || {})) {
        const normalized = normalizeDbLabel(label);
        const keyHex = extractKeyHex(value);
        if (!normalized || !keyHex)
            continue;
        keyMap.set(normalized, keyHex);
        added += 1;
    }
    return added;
}
/**
 * Key files are kept per account: two logged-in WeChat accounts have the same
 * relative db labels but completely different random keys.
 */
function keyMapPathForAccount(dbStoragePath) {
    const digest = (0, node_crypto_1.createHash)('sha1').update((0, node_path_1.resolve)(dbStoragePath).toLowerCase()).digest('hex').slice(0, 16);
    return (0, node_path_1.join)((0, node_os_1.homedir)(), '.wx-decode', 'keys', `${digest}.json`);
}
/**
 * Load a key file. Accepts either a flat `{ "contact/contact.db": "<hex>" }`
 * object or a `{ keys: { ... } }` envelope; entries may also be objects with an
 * `enc_key` field, matching the shape other WeChat tooling writes.
 *
 * The account passphrase is read from a top-level `passphrase` (or
 * `accountKey`) field when present, so a file written by
 * `scan --method hook` still carries the single key for the whole account.
 */
function loadKeyMapFile(filePath) {
    if (!(0, node_fs_1.existsSync)(filePath))
        return 0;
    let parsed;
    try {
        parsed = JSON.parse((0, node_fs_1.readFileSync)(filePath, 'utf8'));
    }
    catch {
        throw new Error(`密钥文件格式无效：${filePath}`);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
        return 0;
    const envelope = parsed;
    let found = 0;
    for (const field of PASSPHRASE_FIELDS) {
        const passphrase = normalizeHexKey(envelope[field]);
        if (passphrase) {
            setAccountPassphrase(passphrase);
            found += 1;
            break;
        }
    }
    const entries = envelope.keys && typeof envelope.keys === 'object' && !Array.isArray(envelope.keys)
        ? envelope.keys
        : envelope;
    return found + registerKeyMap(entries);
}
/**
 * Persist the key table. Version 2 carries the account passphrase next to the
 * per-database keys; version 1 files (no passphrase field) still load.
 */
function saveKeyMapFile(filePath, entries, passphrase = accountPassphrase) {
    // The file holds the account passphrase and database keys in plain text, so
    // keep it owner-only just like accounts.json (mode is a no-op on Windows).
    (0, node_fs_1.mkdirSync)((0, node_path_1.dirname)(filePath), { recursive: true, mode: 0o700 });
    const sorted = {};
    for (const label of Object.keys(entries).sort()) {
        const value = entries[label];
        if (value !== undefined)
            sorted[label] = value;
    }
    const payload = { version: 2 };
    if (passphrase)
        payload.passphrase = passphrase;
    // Keep the map even when a passphrase covers everything: a later WeChat build
    // may cache different per-database keys, and the file stays self-describing.
    payload.keys = sorted;
    (0, node_fs_1.writeFileSync)(filePath, `${JSON.stringify(payload, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
}
function keyMapEntries() {
    const out = {};
    for (const [label, keyHex] of keyMap)
        out[label] = keyHex;
    return out;
}
function hasKeyMap() {
    return keyMap.size > 0;
}
function keyMapSize() {
    return keyMap.size;
}
/** Record (or clear, with `null`) the account-level passphrase. */
function setAccountPassphrase(keyHex) {
    const normalized = normalizeHexKey(keyHex);
    accountPassphrase = normalized;
    return normalized !== null;
}
function getAccountPassphrase() {
    return accountPassphrase;
}
function hasAccountPassphrase() {
    return accountPassphrase !== null;
}
/**
 * Which layers are currently loaded — surfaced in CLI output so a user can tell
 * "one key for everything" from "N keys, one per database".
 */
function keyLayer() {
    if (accountPassphrase)
        return 'passphrase';
    return keyMap.size > 0 ? 'db-keys' : 'none';
}
/**
 * The single key to use when a caller has none of its own. The passphrase wins
 * because it opens every database, not just the first one in the map.
 */
function firstMappedKey() {
    if (accountPassphrase)
        return accountPassphrase;
    const first = keyMap.values().next();
    return first.done ? null : first.value;
}
/**
 * Resolve the key for one database. `labelOrPath` may be a relative label
 * (`session/session.db`), an absolute path, or just a file name; anything the
 * map does not cover falls back to the single account-level key.
 */
function resolveKeyForDb(keyHex, labelOrPath) {
    // The account passphrase opens every database, so it is the right fallback
    // for a label the table does not cover.
    const fallback = accountPassphrase || keyHex;
    if (!keyMap.size)
        return fallback;
    const normalized = normalizeDbLabel(labelOrPath);
    if (!normalized)
        return fallback;
    const direct = keyMap.get(normalized);
    if (direct)
        return direct;
    for (const [label, key] of keyMap) {
        if (normalized.endsWith(`/${label}`))
            return key;
    }
    const base = normalized.slice(normalized.lastIndexOf('/') + 1);
    if (base) {
        for (const [label, key] of keyMap) {
            if (label === base || label.endsWith(`/${base}`))
                return key;
        }
    }
    return fallback;
}
/** Test hook: forget everything loaded so far. */
function resetKeyMap() {
    keyMap.clear();
    accountPassphrase = null;
}
