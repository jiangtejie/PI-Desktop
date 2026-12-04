"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.readExact = readExact;
exports.walkFiles = walkFiles;
const node_fs_1 = require("node:fs");
const node_path_1 = require("node:path");
function readExact(fd, buffer, position) {
    let offset = 0;
    while (offset < buffer.length) {
        const count = (0, node_fs_1.readSync)(fd, buffer, offset, buffer.length - offset, position + offset);
        if (count === 0)
            break;
        offset += count;
    }
    return offset;
}
function walkFiles(root, predicate) {
    const result = [];
    const stack = [root];
    while (stack.length) {
        const current = stack.pop();
        let entries;
        try {
            entries = (0, node_fs_1.readdirSync)(current, { withFileTypes: true });
        }
        catch {
            continue;
        }
        for (const entry of entries) {
            const fullPath = (0, node_path_1.join)(current, entry.name);
            if (entry.isDirectory()) {
                stack.push(fullPath);
            }
            else if (entry.isFile() && predicate(entry.name)) {
                result.push(fullPath);
            }
        }
    }
    return result.sort();
}
