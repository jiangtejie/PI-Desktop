"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.RESERVE_SIZE = exports.HMAC_SIZE = exports.IV_SIZE = exports.SALT_SIZE = exports.KEY_SIZE = exports.PAGE_SIZE = void 0;
exports.deriveEncryptionKey = deriveEncryptionKey;
exports.clearKeyCache = clearKeyCache;
exports.verifyEncryptedPage1 = verifyEncryptedPage1;
exports.verifyEncryptedPage1Raw = verifyEncryptedPage1Raw;
exports.resolveEncryptionKey = resolveEncryptionKey;
exports.detectEncryptionKey = detectEncryptionKey;
exports.decryptPage = decryptPage;
exports.decryptDatabaseFileWithKey = decryptDatabaseFileWithKey;
const node_crypto_1 = require("node:crypto");
const node_fs_1 = require("node:fs");
const node_path_1 = require("node:path");
const fsUtils_1 = require("./fsUtils");
exports.PAGE_SIZE = 4096;
exports.KEY_SIZE = 32;
exports.SALT_SIZE = 16;
exports.IV_SIZE = 16;
exports.HMAC_SIZE = 64;
exports.RESERVE_SIZE = 80;
const KDF_ITERATIONS = 256000;
const SQLITE_HEADER = Buffer.from('SQLite format 3\0');
/** Reserved trailing bytes SQLCipher leaves at the end of every page. */
const ZERO_RESERVE = Buffer.alloc(exports.RESERVE_SIZE);
function requireKeyBuffer(keyHex) {
    const normalized = String(keyHex || '')
        .trim()
        .toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(normalized)) {
        throw new Error('数据库密钥必须是 64 位十六进制字符串');
    }
    return Buffer.from(normalized, 'hex');
}
/**
 * A 256000-round PBKDF2 costs ~90 ms, and the same (passphrase, salt) pair is
 * re-derived every time a database is opened again — the web server reopens a
 * decrypted copy per request whenever the source changed. Memoize the handful
 * of keys a run actually needs.
 */
const KEY_CACHE_LIMIT = 128;
const encryptionKeyCache = new Map();
function deriveEncryptionKey(password, salt) {
    const id = `${password.toString('hex')}:${salt.toString('hex')}`;
    const cached = encryptionKeyCache.get(id);
    if (cached) {
        // Refresh the insertion order so the cache behaves like an LRU.
        encryptionKeyCache.delete(id);
        encryptionKeyCache.set(id, cached);
        return cached;
    }
    const derived = (0, node_crypto_1.pbkdf2Sync)(password, salt, KDF_ITERATIONS, exports.KEY_SIZE, 'sha512');
    encryptionKeyCache.set(id, derived);
    if (encryptionKeyCache.size > KEY_CACHE_LIMIT) {
        const oldest = encryptionKeyCache.keys().next();
        if (!oldest.done)
            encryptionKeyCache.delete(oldest.value);
    }
    return derived;
}
/** Test hook: drop memoized keys. */
function clearKeyCache() {
    encryptionKeyCache.clear();
}
function deriveMacKey(encryptionKey, salt) {
    const macSalt = Buffer.from(salt.map((value) => value ^ 0x3a));
    return (0, node_crypto_1.pbkdf2Sync)(encryptionKey, macSalt, 2, exports.KEY_SIZE, 'sha512');
}
/** SQLCipher page-1 HMAC over the encrypted body plus the little-endian page number. */
function matchesPageMac(page, encryptionKey) {
    const salt = page.subarray(0, exports.SALT_SIZE);
    const macKey = deriveMacKey(encryptionKey, salt);
    const hmacData = page.subarray(exports.SALT_SIZE, exports.PAGE_SIZE - exports.RESERVE_SIZE + exports.SALT_SIZE);
    const hmac = (0, node_crypto_1.createHmac)('sha512', macKey);
    hmac.update(hmacData);
    const pageNumber = Buffer.alloc(4);
    pageNumber.writeUInt32LE(1, 0);
    hmac.update(pageNumber);
    return hmac.digest().equals(page.subarray(exports.PAGE_SIZE - exports.HMAC_SIZE, exports.PAGE_SIZE));
}
/**
 * Passphrase mode (WeChat 4.0): the supplied 32 bytes go through SQLCipher's
 * PBKDF2 key derivation before they become the AES key.
 */
function verifyEncryptedPage1(page, password) {
    if (page.length < exports.PAGE_SIZE)
        return false;
    return matchesPageMac(page, deriveEncryptionKey(password, page.subarray(0, exports.SALT_SIZE)));
}
/**
 * Raw-key mode: the supplied 32 bytes are the AES key itself and SQLCipher
 * skips the passphrase KDF. This is the layer WeChat 4.1.11+ caches per
 * database in Config.Cipher — each value was derived from the account
 * passphrase and its own database's salt, so it opens exactly one database.
 */
function verifyEncryptedPage1Raw(page, rawKey) {
    if (page.length < exports.PAGE_SIZE)
        return false;
    return matchesPageMac(page, rawKey);
}
/**
 * Work out how `keyBytes` opens `page1`, tolerating both the passphrase layout
 * older WeChat builds used and the per-database keys 4.1.11+ caches. Returns
 * the AES key plus the layer it came from, or null when neither verifies.
 *
 * The passphrase reading is tried first because it is the more useful answer:
 * a passphrase opens every database of the account, whereas a `dbkey` only
 * opens the one database it was derived for.
 */
function resolveEncryptionKey(keyBytes, page1) {
    if (page1.length < exports.PAGE_SIZE)
        return null;
    const derived = deriveEncryptionKey(keyBytes, page1.subarray(0, exports.SALT_SIZE));
    if (matchesPageMac(page1, derived))
        return { mode: 'passphrase', encryptionKey: derived };
    if (matchesPageMac(page1, keyBytes))
        return { mode: 'dbkey', encryptionKey: Buffer.from(keyBytes) };
    return null;
}
/**
 * Encryption key only, without the layer. Kept for callers that just need to
 * decrypt one file; prefer `resolveEncryptionKey` when the layer matters.
 */
function detectEncryptionKey(keyBytes, page1) {
    return resolveEncryptionKey(keyBytes, page1)?.encryptionKey ?? null;
}
function decryptPage(page, encryptionKey, pageNumber) {
    const iv = page.subarray(exports.PAGE_SIZE - exports.RESERVE_SIZE, exports.PAGE_SIZE - exports.RESERVE_SIZE + exports.IV_SIZE);
    const encrypted = pageNumber === 1 ? page.subarray(exports.SALT_SIZE, exports.PAGE_SIZE - exports.RESERVE_SIZE) : page.subarray(0, exports.PAGE_SIZE - exports.RESERVE_SIZE);
    const decipher = (0, node_crypto_1.createDecipheriv)('aes-256-cbc', encryptionKey, iv);
    decipher.setAutoPadding(false);
    const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
    if (pageNumber === 1) {
        return Buffer.concat([SQLITE_HEADER, decrypted, ZERO_RESERVE]);
    }
    return Buffer.concat([decrypted, ZERO_RESERVE]);
}
function decryptDatabaseFileWithKey(inputPath, outputPath, keyHex) {
    const password = requireKeyBuffer(keyHex);
    const inputFd = (0, node_fs_1.openSync)(inputPath, 'r');
    let outputFd = null;
    try {
        const fileSize = (0, node_fs_1.fstatSync)(inputFd).size;
        const totalPages = Math.ceil(fileSize / exports.PAGE_SIZE);
        if (totalPages === 0) {
            return { ok: false, reason: '文件为空' };
        }
        const firstPage = Buffer.alloc(exports.PAGE_SIZE);
        const firstRead = (0, fsUtils_1.readExact)(inputFd, firstPage, 0);
        if (firstRead < exports.PAGE_SIZE) {
            return { ok: false, reason: '文件不足一个加密页（4096 字节）' };
        }
        const encryptionKey = detectEncryptionKey(password, firstPage);
        if (!encryptionKey) {
            return { ok: false, reason: 'HMAC 校验失败：密钥与该数据库不匹配' };
        }
        (0, node_fs_1.mkdirSync)((0, node_path_1.dirname)(outputPath), { recursive: true });
        outputFd = (0, node_fs_1.openSync)(outputPath, 'w');
        // Write in batches: one writeSync per 4096-byte page is the slow path for
        // multi-gigabyte histories.
        const pagesPerBatch = 256;
        let batch = [];
        const flush = () => {
            if (!batch.length)
                return;
            (0, node_fs_1.writeSync)(outputFd, Buffer.concat(batch, batch.length * exports.PAGE_SIZE));
            batch = [];
        };
        // One reusable read buffer: decryptPage() allocates the output page, so
        // reusing the input avoids a 4 KB allocation per page on GB-sized databases.
        const page = Buffer.alloc(exports.PAGE_SIZE);
        for (let pageNumber = 1; pageNumber <= totalPages; pageNumber += 1) {
            const count = (0, fsUtils_1.readExact)(inputFd, page, (pageNumber - 1) * exports.PAGE_SIZE);
            if (count < exports.PAGE_SIZE)
                page.fill(0, count);
            batch.push(decryptPage(page, encryptionKey, pageNumber));
            if (batch.length >= pagesPerBatch)
                flush();
        }
        flush();
        return { ok: true, pages: totalPages, encryptionKey };
    }
    finally {
        if (outputFd !== null)
            (0, node_fs_1.closeSync)(outputFd);
        (0, node_fs_1.closeSync)(inputFd);
    }
}
