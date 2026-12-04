"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.formatBytes = formatBytes;
/** Drop a trailing ".0" so whole numbers stay compact ("12 MB", not "12.0 MB"). */
function trimFixed(value, digits) {
    return value.toFixed(digits).replace(/\.0+$/, '');
}
/** Compact human-readable byte size, shared by the CLI and the message parser. */
function formatBytes(value) {
    const size = Number.isFinite(value) ? Math.max(0, value) : 0;
    if (size < 1024)
        return `${size} B`;
    if (size < 1024 * 1024)
        return `${trimFixed(size / 1024, 1)} KB`;
    if (size < 1024 * 1024 * 1024)
        return `${trimFixed(size / 1024 / 1024, 1)} MB`;
    return `${trimFixed(size / 1024 / 1024 / 1024, 1)} GB`;
}
