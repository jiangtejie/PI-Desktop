"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.md5 = md5;
exports.quoteIdentifier = quoteIdentifier;
exports.sourceSignature = sourceSignature;
exports.decryptSource = decryptSource;
const node_crypto_1 = require("node:crypto");
const node_fs_1 = require("node:fs");
const node_path_1 = require("node:path");
const wal_1 = require("./wal");
const dbKeys_1 = require("./dbKeys");
/** Lowercase hex MD5, used for WeChat's `Msg_<md5(session)>` table names. */
function md5(value) {
    return (0, node_crypto_1.createHash)('md5').update(value).digest('hex').toLowerCase();
}
function quoteIdentifier(name) {
    return `"${String(name).replace(/"/g, '""')}"`;
}
/** Cheap change detector for an encrypted db plus its `-wal` sidecar. */
function sourceSignature(sourceDb) {
    try {
        const stats = (0, node_fs_1.statSync)(sourceDb);
        let signature = `${stats.size}:${stats.mtimeMs}`;
        const walPath = `${sourceDb}-wal`;
        if ((0, node_fs_1.existsSync)(walPath)) {
            const walStats = (0, node_fs_1.statSync)(walPath);
            signature += `|${walStats.size}:${walStats.mtimeMs}`;
        }
        return signature;
    }
    catch {
        return '';
    }
}
/**
 * Copy an encrypted db (and its `-wal`) into `workDir` and decrypt it there,
 * returning the plain database path. Shared by the db explorer and the chat
 * watcher, which always work on throwaway copies.
 */
function decryptSource(sourceDb, keyHex, workDir, label) {
    const safeLabel = label.replace(/[^a-zA-Z0-9._-]/g, '_');
    const input = (0, node_path_1.join)(workDir, `${safeLabel}.copy.db`);
    const output = (0, node_path_1.join)(workDir, `${safeLabel}.plain.db`);
    // A loaded per-database key table (the Config.Cipher cache on 4.1.11+) wins
    // over the account passphrase for the labels it covers; everything else is
    // still opened by the passphrase plus that database's own salt.
    const resolvedKey = (0, dbKeys_1.resolveKeyForDb)(keyHex, label);
    const result = (0, wal_1.decryptCopiedDatabase)({ sourceDb, keyHex: resolvedKey, copyPath: input, outputPath: output });
    if (!result.ok)
        throw new Error(result.reason);
    return output;
}
