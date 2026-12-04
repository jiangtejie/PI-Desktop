"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.decryptDatabaseFileWithWal = decryptDatabaseFileWithWal;
exports.decryptDatabaseDirectoryWithWal = decryptDatabaseDirectoryWithWal;
exports.decryptCopiedDatabase = decryptCopiedDatabase;
const node_fs_1 = require("node:fs");
const node_path_1 = require("node:path");
const node_worker_threads_1 = require("node:worker_threads");
const fsUtils_1 = require("./fsUtils");
const sqlcipher_1 = require("./sqlcipher");
const dbKeys_1 = require("./dbKeys");
const WAL_HEADER_SIZE = 32;
const WAL_FRAME_HEADER_SIZE = 24;
const WAL_MAGIC = 0x377f0682;
function walChecksumBytes(nativeCksum, data, initial) {
    let s1 = initial[0];
    let s2 = initial[1];
    for (let i = 0; i < data.length; i += 8) {
        const a = nativeCksum ? data.readUInt32LE(i) : data.readUInt32BE(i);
        const b = nativeCksum ? data.readUInt32LE(i + 4) : data.readUInt32BE(i + 4);
        s1 = (s1 + a + s2) >>> 0;
        s2 = (s2 + b + s1) >>> 0;
    }
    return [s1, s2];
}
function parseValidFrames(walFd, walSize, pageSize) {
    const header = Buffer.alloc(WAL_HEADER_SIZE);
    if ((0, fsUtils_1.readExact)(walFd, header, 0) < WAL_HEADER_SIZE) {
        return { error: 'WAL file is too small' };
    }
    const magic = header.readUInt32BE(0);
    if ((magic & 0xfffffffe) !== WAL_MAGIC) {
        return { error: 'invalid WAL magic' };
    }
    const nativeCksum = (magic & 0x00000001) === 0;
    const pageSizeFromHeader = header.readUInt32BE(8);
    if (pageSizeFromHeader !== pageSize) {
        return { error: `WAL page size ${pageSizeFromHeader} does not match database page size ${pageSize}` };
    }
    const headerState = walChecksumBytes(nativeCksum, header.subarray(0, WAL_HEADER_SIZE - 8), [0, 0]);
    if (headerState[0] !== header.readUInt32BE(24) || headerState[1] !== header.readUInt32BE(28)) {
        return { error: 'WAL header checksum mismatch' };
    }
    const salt = Buffer.from(header.subarray(16, 24));
    const frameSize = pageSize + WAL_FRAME_HEADER_SIZE;
    const maxFrames = Math.floor((walSize - WAL_HEADER_SIZE) / frameSize);
    const frames = [];
    let checksumState = headerState;
    let lastCommit = 0;
    let finalPages = 0;
    const headerBytes = Buffer.alloc(8);
    const data = Buffer.alloc(pageSize);
    for (let index = 1; index <= maxFrames; index += 1) {
        const offset = WAL_HEADER_SIZE + (index - 1) * frameSize;
        const frameHeader = Buffer.alloc(WAL_FRAME_HEADER_SIZE);
        if ((0, fsUtils_1.readExact)(walFd, frameHeader, offset) < WAL_FRAME_HEADER_SIZE)
            break;
        if ((0, fsUtils_1.readExact)(walFd, data, offset + WAL_FRAME_HEADER_SIZE) < pageSize)
            break;
        if (!salt.equals(frameHeader.subarray(8, 16)))
            break;
        const pgno = frameHeader.readUInt32BE(0);
        const nTruncate = frameHeader.readUInt32BE(4);
        if (pgno === 0)
            break;
        headerBytes.set(frameHeader.subarray(0, 8), 0);
        const afterHeader = walChecksumBytes(nativeCksum, headerBytes, checksumState);
        const afterData = walChecksumBytes(nativeCksum, data, afterHeader);
        if (afterData[0] !== frameHeader.readUInt32BE(16) || afterData[1] !== frameHeader.readUInt32BE(20)) {
            break;
        }
        checksumState = afterData;
        frames.push({ index, pgno, nTruncate });
        if (nTruncate > 0) {
            lastCommit = index;
            finalPages = nTruncate;
        }
    }
    return { frames, lastCommit, finalPages };
}
function decryptDatabaseFileWithWal(dbPath, walPath, outputPath, keyHex) {
    const dbResult = (0, sqlcipher_1.decryptDatabaseFileWithKey)(dbPath, outputPath, keyHex);
    if (!dbResult.ok)
        return dbResult;
    if (!walPath)
        return { ok: true, pages: dbResult.pages };
    const walFd = (0, node_fs_1.openSync)(walPath, 'r');
    try {
        const walSize = (0, node_fs_1.fstatSync)(walFd).size;
        const parsed = parseValidFrames(walFd, walSize, sqlcipher_1.PAGE_SIZE);
        if ('error' in parsed) {
            return {
                ok: true,
                pages: dbResult.pages,
                wal: {
                    framesValid: 0,
                    lastCommitFrame: 0,
                    appliedFrames: 0,
                    finalPages: 0,
                    warning: `WAL merge skipped: ${parsed.error}`
                }
            };
        }
        if (!parsed.lastCommit) {
            return {
                ok: true,
                pages: dbResult.pages,
                wal: { framesValid: parsed.frames.length, lastCommitFrame: 0, appliedFrames: 0, finalPages: parsed.finalPages }
            };
        }
        const dbFd = (0, node_fs_1.openSync)(outputPath, 'r+');
        try {
            const encryptionKey = dbResult.encryptionKey;
            const appliedFrames = parsed.frames.filter((frame) => frame.index <= parsed.lastCommit);
            for (const frame of appliedFrames) {
                const frameHeader = Buffer.alloc(WAL_FRAME_HEADER_SIZE);
                const data = Buffer.alloc(sqlcipher_1.PAGE_SIZE);
                const offset = WAL_HEADER_SIZE + (frame.index - 1) * (sqlcipher_1.PAGE_SIZE + WAL_FRAME_HEADER_SIZE);
                (0, fsUtils_1.readExact)(walFd, frameHeader, offset);
                (0, fsUtils_1.readExact)(walFd, data, offset + WAL_FRAME_HEADER_SIZE);
                const decrypted = (0, sqlcipher_1.decryptPage)(data, encryptionKey, frame.pgno);
                (0, node_fs_1.writeSync)(dbFd, decrypted, 0, decrypted.length, (frame.pgno - 1) * sqlcipher_1.PAGE_SIZE);
            }
            const finalSize = parsed.finalPages * sqlcipher_1.PAGE_SIZE;
            (0, node_fs_1.truncateSync)(outputPath, finalSize);
            return {
                ok: true,
                pages: dbResult.pages,
                wal: {
                    framesValid: parsed.frames.length,
                    lastCommitFrame: parsed.lastCommit,
                    appliedFrames: appliedFrames.length,
                    finalPages: parsed.finalPages
                }
            };
        }
        finally {
            (0, node_fs_1.closeSync)(dbFd);
        }
    }
    finally {
        (0, node_fs_1.closeSync)(walFd);
    }
}
async function decryptDatabaseDirectoryWithWal(inputDir, outDir, keyHex, options = {}) {
    const summary = {
        ok: 0,
        failed: 0,
        walMerged: 0,
        walFrames: 0,
        failedFiles: [],
        walWarnings: []
    };
    const files = (0, fsUtils_1.walkFiles)(inputDir, (name) => name.toLowerCase().endsWith('.db'));
    if (!files.length)
        return summary;
    const concurrency = Math.max(1, Math.min(options.concurrency ?? 4, files.length));
    const workers = [];
    let completed = 0;
    let settled = false;
    const workerPath = (0, node_fs_1.existsSync)((0, node_path_1.join)(__dirname, 'dbDecryptWorker.js'))
        ? (0, node_path_1.join)(__dirname, 'dbDecryptWorker.js')
        : (0, node_path_1.join)(__dirname, '..', 'dist', 'dbDecryptWorker.js');
    try {
        await new Promise((resolve, reject) => {
            const fail = (error) => {
                if (settled)
                    return;
                settled = true;
                reject(error);
            };
            const finish = () => {
                if (settled)
                    return;
                settled = true;
                resolve();
            };
            for (let i = 0; i < concurrency; i += 1) {
                const worker = new node_worker_threads_1.Worker(workerPath);
                workers.push(worker);
                worker.on('error', fail);
                worker.on('exit', (code) => {
                    if (!settled)
                        fail(new Error(`db decrypt worker exited with code ${code}`));
                });
                worker.on('message', (message) => {
                    const file = files[message.id];
                    const relPath = file ? (0, node_path_1.relative)(inputDir, file).replace(/\\/g, '/') : `#${message.id}`;
                    if (message.result.ok) {
                        summary.ok += 1;
                        if (message.result.wal) {
                            if (message.result.wal.appliedFrames > 0) {
                                summary.walMerged += 1;
                                summary.walFrames += message.result.wal.appliedFrames;
                            }
                            if (message.result.wal.warning) {
                                summary.walWarnings.push({ file: relPath, message: message.result.wal.warning });
                            }
                        }
                    }
                    else {
                        summary.failed += 1;
                        summary.failedFiles.push({ file: relPath, reason: message.result.reason });
                    }
                    completed += 1;
                    options.onProgress?.(`[${completed}/${files.length}] ${relPath}`);
                    if (completed === files.length)
                        finish();
                });
            }
            for (let index = 0; index < files.length; index += 1) {
                const file = files[index];
                if (!file)
                    continue;
                const relPath = (0, node_path_1.relative)(inputDir, file).replace(/\\/g, '/');
                const outputPath = (0, node_path_1.join)(outDir, relPath);
                const walPath = `${file}-wal`;
                let walExists = false;
                try {
                    (0, node_fs_1.accessSync)(walPath);
                    walExists = true;
                }
                catch {
                    walExists = false;
                }
                const worker = workers[index % workers.length];
                if (!worker)
                    continue;
                worker.postMessage({
                    id: index,
                    dbPath: file,
                    walPath: walExists ? walPath : null,
                    outputPath,
                    keyHex: (0, dbKeys_1.resolveKeyForDb)(keyHex, relPath)
                });
            }
        });
    }
    finally {
        for (const worker of workers) {
            await worker.terminate();
        }
    }
    return summary;
}
/**
 * Copy an encrypted source db plus its -wal into copyPath, then decrypt it
 * into outputPath, merging WAL frames. Shared by the chat watcher and the db
 * explorer, which always work on throwaway copies so the running WeChat
 * client never sees its files opened in-place.
 */
function decryptCopiedDatabase(options) {
    (0, node_fs_1.copyFileSync)(options.sourceDb, options.copyPath);
    const walSource = `${options.sourceDb}-wal`;
    const walCopy = `${options.copyPath}-wal`;
    if ((0, node_fs_1.existsSync)(walSource)) {
        (0, node_fs_1.copyFileSync)(walSource, walCopy);
    }
    else if ((0, node_fs_1.existsSync)(walCopy)) {
        (0, node_fs_1.rmSync)(walCopy, { force: true });
    }
    return decryptDatabaseFileWithWal(options.copyPath, (0, node_fs_1.existsSync)(walCopy) ? walCopy : null, options.outputPath, options.keyHex);
}
