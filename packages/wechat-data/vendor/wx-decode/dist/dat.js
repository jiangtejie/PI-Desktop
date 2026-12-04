"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.getDatVersion = getDatVersion;
exports.isWxgfImage = isWxgfImage;
exports.looksLikeImage = looksLikeImage;
exports.ffmpegAvailable = ffmpegAvailable;
exports.convertImageWithFfmpeg = convertImageWithFfmpeg;
exports.asciiKey16 = asciiKey16;
exports.decryptDatBuffer = decryptDatBuffer;
exports.detectImageExtension = detectImageExtension;
exports.decryptDatPath = decryptDatPath;
exports.decryptDatDirectory = decryptDatDirectory;
exports.ensureReadableFile = ensureReadableFile;
const node_child_process_1 = require("node:child_process");
const node_fs_1 = require("node:fs");
const promises_1 = require("node:fs/promises");
const node_path_1 = require("node:path");
const node_crypto_1 = require("node:crypto");
const fsUtils_1 = require("./fsUtils");
const DEFAULT_V1_AES_KEY = 'cfcd208495d565ef';
const V1_SIGNATURE = Buffer.from([0x07, 0x08, 0x56, 0x31, 0x08, 0x07]);
const V2_SIGNATURE = Buffer.from([0x07, 0x08, 0x56, 0x32, 0x08, 0x07]);
function getDatVersion(data) {
    if (data.length < 6)
        return 0;
    const signature = data.subarray(0, 6);
    if (signature.equals(V1_SIGNATURE))
        return 1;
    if (signature.equals(V2_SIGNATURE))
        return 2;
    return 0;
}
/** WeChat's proprietary wxgf image container (`wxgf` magic). */
function isWxgfImage(buffer) {
    return buffer.length >= 4 && buffer[0] === 0x77 && buffer[1] === 0x78 && buffer[2] === 0x67 && buffer[3] === 0x66;
}
/** True when the buffer already starts with a recognisable image header. */
function looksLikeImage(buffer) {
    return detectImageExtension(buffer) !== null;
}
let ffmpegProbe = null;
/** Probing ffmpeg spawns a process, so the result is cached for the run. */
function ffmpegAvailable() {
    if (ffmpegProbe === null) {
        try {
            (0, node_child_process_1.execFileSync)('ffmpeg', ['-version'], { stdio: 'ignore' });
            ffmpegProbe = true;
        }
        catch {
            ffmpegProbe = false;
        }
    }
    return ffmpegProbe;
}
/**
 * Decode a wxgf/HEVC image into a viewable file. wxgf wraps HEVC, which no
 * image header sniffing can recognise, so ffmpeg has to do the work.
 */
function convertImageWithFfmpeg(inputPath, outputPath) {
    try {
        (0, node_child_process_1.execFileSync)('ffmpeg', ['-y', '-loglevel', 'error', '-i', inputPath, '-frames:v', '1', outputPath], {
            stdio: 'ignore'
        });
        return (0, node_fs_1.existsSync)(outputPath) && (0, node_fs_1.statSync)(outputPath).size > 0;
    }
    catch {
        return false;
    }
}
/**
 * `decryptDatBuffer` names an unrecognised payload `.bin`; when that payload
 * is a wxgf container, convert it in place and return the readable file.
 */
function convertWxgfOutput(outputPath, outDir, base, data) {
    if (!outputPath.endsWith('.bin') || !isWxgfImage(data) || !ffmpegAvailable())
        return outputPath;
    const imagePath = (0, node_path_1.join)(outDir, `${base}.jpg`);
    if (!convertImageWithFfmpeg(outputPath, imagePath))
        return outputPath;
    (0, node_fs_1.rmSync)(outputPath, { force: true });
    return imagePath;
}
function asciiKey16(keyString) {
    if (keyString.length !== 16) {
        throw new Error('AES 密钥必须正好是 16 个 ASCII 字符');
    }
    return Buffer.from(keyString, 'ascii');
}
function stripTrailingNulBytes(data) {
    let end = data.length;
    while (end > 0 && data[end - 1] === 0)
        end -= 1;
    return data.subarray(0, end);
}
function strictRemovePadding(data) {
    if (!data.length)
        throw new Error('解密结果为空');
    const paddingLength = data[data.length - 1] ?? 0;
    if (paddingLength === 0 || paddingLength > 16 || paddingLength > data.length) {
        throw new Error('PKCS7 填充无效');
    }
    for (let i = data.length - paddingLength; i < data.length; i += 1) {
        if (data[i] !== paddingLength)
            throw new Error('PKCS7 填充无效');
    }
    return data.subarray(0, data.length - paddingLength);
}
function decryptDatV3(data, xorKey) {
    if (detectImageExtension(data))
        return stripTrailingNulBytes(data);
    const output = Buffer.alloc(data.length);
    for (let i = 0; i < data.length; i += 1)
        output[i] = (data[i] ?? 0) ^ xorKey;
    return output;
}
function decryptDatV4(data, xorKey, aesKey) {
    if (data.length < 0x0f)
        throw new Error('文件太小');
    const header = data.subarray(0, 0x0f);
    const body = data.subarray(0x0f);
    const aesSize = header.readUInt32LE(6);
    const xorSize = header.readUInt32LE(10);
    if (aesSize > body.length)
        throw new Error('AES 数据长度无效');
    const remainder = ((aesSize % 16) + 16) % 16;
    const alignedAesSize = aesSize + (16 - remainder);
    if (alignedAesSize > body.length)
        throw new Error('AES 数据长度无效');
    const aesData = body.subarray(0, alignedAesSize);
    let unpadded = Buffer.alloc(0);
    if (aesData.length > 0) {
        const decipher = (0, node_crypto_1.createDecipheriv)('aes-128-ecb', aesKey, null);
        decipher.setAutoPadding(false);
        const decrypted = Buffer.concat([decipher.update(aesData), decipher.final()]);
        unpadded = strictRemovePadding(decrypted);
    }
    const remaining = body.subarray(alignedAesSize);
    if (xorSize < 0 || xorSize > remaining.length)
        throw new Error('XOR 数据长度无效');
    let rawData = Buffer.alloc(0);
    let xoredData = Buffer.alloc(0);
    if (xorSize > 0) {
        const rawLength = remaining.length - xorSize;
        if (rawLength < 0)
            throw new Error('原始数据长度无效');
        rawData = remaining.subarray(0, rawLength);
        xoredData = Buffer.alloc(xorSize);
        for (let i = 0; i < xorSize; i += 1) {
            xoredData[i] = (remaining[rawLength + i] ?? 0) ^ xorKey;
        }
    }
    else {
        rawData = remaining;
    }
    return Buffer.concat([unpadded, rawData, xoredData]);
}
function decryptDatBuffer(data, options) {
    const version = getDatVersion(data);
    let decrypted;
    if (version === 0) {
        decrypted = decryptDatV3(data, options.xorKey);
    }
    else if (version === 1) {
        decrypted = decryptDatV4(data, options.xorKey, asciiKey16(DEFAULT_V1_AES_KEY));
    }
    else if (version === 2) {
        if (!options.aesKey) {
            throw new Error('V2 格式 DAT 需要 AES 密钥（--aes-key，16 个字符）');
        }
        decrypted = decryptDatV4(data, options.xorKey, asciiKey16(options.aesKey));
    }
    else {
        throw new Error(`unsupported DAT version: ${version}`);
    }
    return {
        data: decrypted,
        ext: detectImageExtension(decrypted) || '.bin',
        version
    };
}
function detectImageExtensionAt(buffer, offset) {
    if (buffer.length < offset + 12)
        return null;
    if (buffer[offset] === 0x47 && buffer[offset + 1] === 0x49 && buffer[offset + 2] === 0x46)
        return '.gif';
    if (buffer[offset] === 0x89 &&
        buffer[offset + 1] === 0x50 &&
        buffer[offset + 2] === 0x4e &&
        buffer[offset + 3] === 0x47)
        return '.png';
    if (buffer[offset] === 0xff && buffer[offset + 1] === 0xd8 && buffer[offset + 2] === 0xff)
        return '.jpg';
    if (buffer[offset] === 0x52 &&
        buffer[offset + 1] === 0x49 &&
        buffer[offset + 2] === 0x46 &&
        buffer[offset + 3] === 0x46 &&
        buffer[offset + 8] === 0x57 &&
        buffer[offset + 9] === 0x45 &&
        buffer[offset + 10] === 0x42 &&
        buffer[offset + 11] === 0x50)
        return '.webp';
    return null;
}
function detectImageExtension(buffer) {
    if (buffer.length < 12)
        return null;
    if (buffer[0] === 0x77 && buffer[1] === 0x78 && buffer[2] === 0x67 && buffer[3] === 0x66) {
        const offsets = [0x10, 0x12, 0x14, 0x18, 0x20, 0xd0, 0x100];
        for (const offset of offsets) {
            const ext = detectImageExtensionAt(buffer, offset);
            if (ext)
                return ext;
        }
        for (let i = 4; i < Math.min(buffer.length - 3, 512); i += 1) {
            if (buffer[i] === 0xff && buffer[i + 1] === 0xd8 && buffer[i + 2] === 0xff)
                return '.jpg';
        }
        return null;
    }
    return detectImageExtensionAt(buffer, 0);
}
function decryptDatPath(inputPath, outDir, options) {
    const input = (0, node_fs_1.readFileSync)(inputPath);
    const result = decryptDatBuffer(input, options);
    const base = (0, node_path_1.basename)(inputPath, '.dat');
    (0, node_fs_1.mkdirSync)(outDir, { recursive: true });
    const outputPath = (0, node_path_1.join)(outDir, `${base}${result.ext}`);
    (0, node_fs_1.writeFileSync)(outputPath, result.data);
    return convertWxgfOutput(outputPath, outDir, base, result.data);
}
function walkDatFiles(root) {
    return (0, fsUtils_1.walkFiles)(root, (name) => name.toLowerCase().endsWith('.dat'));
}
async function decryptDatDirectory(inputDir, outDir, options, onProgress) {
    const summary = { ok: 0, failed: 0, failedFiles: [] };
    const files = walkDatFiles(inputDir);
    if (!files.length)
        return summary;
    const concurrency = Math.max(1, Math.min(4, files.length));
    let nextIndex = 0;
    const workers = Array.from({ length: concurrency }, async () => {
        while (true) {
            const index = nextIndex;
            nextIndex += 1;
            if (index >= files.length)
                break;
            const file = files[index];
            if (!file)
                break;
            const relPath = (0, node_path_1.relative)(inputDir, file).replace(/\\/g, '/');
            try {
                const input = await (0, promises_1.readFile)(file);
                const result = decryptDatBuffer(input, options);
                const base = (0, node_path_1.basename)(file, '.dat');
                const outputDir = (0, node_path_1.join)(outDir, (0, node_path_1.dirname)(relPath));
                const outputPath = (0, node_path_1.join)(outputDir, `${base}${result.ext}`);
                await (0, promises_1.mkdir)(outputDir, { recursive: true });
                await (0, promises_1.writeFile)(outputPath, result.data);
                convertWxgfOutput(outputPath, outputDir, base, result.data);
                summary.ok += 1;
            }
            catch (error) {
                summary.failed += 1;
                summary.failedFiles.push({ file: relPath, reason: error instanceof Error ? error.message : String(error) });
            }
            onProgress?.(`[${summary.ok + summary.failed}/${files.length}] ${relPath}`);
        }
    });
    await Promise.all(workers);
    return summary;
}
function ensureReadableFile(inputPath) {
    if (!(0, node_fs_1.existsSync)(inputPath))
        throw new Error(`file not found: ${inputPath}`);
    const stats = (0, node_fs_1.statSync)(inputPath);
    if (!stats.isFile())
        throw new Error(`not a file: ${inputPath}`);
}
