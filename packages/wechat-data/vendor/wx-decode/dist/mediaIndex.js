"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.buildMediaIndex = buildMediaIndex;
exports.findMediaByPrefix = findMediaByPrefix;
exports.findMediaByName = findMediaByName;
const node_fs_1 = require("node:fs");
const node_path_1 = require("node:path");
const fsUtils_1 = require("./fsUtils");
function pushEntry(map, key, filePath) {
    const list = map.get(key);
    if (list) {
        list.push(filePath);
    }
    else {
        map.set(key, [filePath]);
    }
}
function buildMediaIndex(accountDir) {
    const index = { byMd5: new Map(), byName: new Map(), entries: [], names: [] };
    const roots = [
        (0, node_path_1.join)(accountDir, 'msg', 'attach'),
        (0, node_path_1.join)(accountDir, 'msg', 'file'),
        (0, node_path_1.join)(accountDir, 'msg', 'video'),
        (0, node_path_1.join)(accountDir, 'cache'),
        (0, node_path_1.join)(accountDir, 'FileStorage', 'File')
    ];
    for (const root of roots) {
        if (!(0, node_fs_1.existsSync)(root))
            continue;
        for (const filePath of (0, fsUtils_1.walkFiles)(root, () => true)) {
            if (!(0, node_fs_1.statSync)(filePath).isFile())
                continue;
            const name = (0, node_path_1.basename)(filePath).toLowerCase();
            index.entries.push(filePath);
            index.names.push(name);
            pushEntry(index.byName, name, filePath);
            const md5 = /[0-9a-f]{32}/.exec(name)?.[0];
            if (md5)
                pushEntry(index.byMd5, md5, filePath);
        }
    }
    return index;
}
/** Substring scan over the pre-normalised name list. */
function scanByName(index, key) {
    const matches = [];
    for (let i = 0; i < index.names.length; i += 1) {
        const name = index.names[i];
        const entry = index.entries[i];
        if (name !== undefined && entry !== undefined && name.includes(key))
            matches.push(entry);
    }
    return matches;
}
function findMediaByPrefix(index, prefix) {
    const key = prefix.toLowerCase();
    if (/^[0-9a-f]{32}$/.test(key)) {
        return index.byMd5.get(key) || [];
    }
    return scanByName(index, key);
}
function findMediaByName(index, name) {
    const key = name.toLowerCase();
    const exact = index.byName.get(key);
    if (exact)
        return exact;
    return scanByName(index, key);
}
