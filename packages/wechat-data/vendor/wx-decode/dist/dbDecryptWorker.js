"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const node_worker_threads_1 = require("node:worker_threads");
const wal_1 = require("./wal");
const port = node_worker_threads_1.parentPort;
if (!port) {
    throw new Error('dbDecryptWorker must run inside a worker thread');
}
port.on('message', (request) => {
    try {
        const result = (0, wal_1.decryptDatabaseFileWithWal)(request.dbPath, request.walPath, request.outputPath, request.keyHex);
        port.postMessage({ id: request.id, result });
    }
    catch (error) {
        port.postMessage({
            id: request.id,
            result: { ok: false, reason: error instanceof Error ? error.message : String(error) }
        });
    }
});
