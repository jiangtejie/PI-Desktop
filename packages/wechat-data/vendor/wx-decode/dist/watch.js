"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.LOCAL_TYPE_LABELS = void 0;
exports.resolveDbStoragePath = resolveDbStoragePath;
exports.guessMyWxid = guessMyWxid;
exports.findMessageDbFiles = findMessageDbFiles;
exports.loadMessageContext = loadMessageContext;
exports.listMessageTables = listMessageTables;
exports.decodeMessageBuffer = decodeMessageBuffer;
exports.decodeRawMessageContent = decodeRawMessageContent;
exports.decodeMessageContent = decodeMessageContent;
exports.getMessageTypeLabel = getMessageTypeLabel;
exports.extractXmlValue = extractXmlValue;
exports.formatMessageContent = formatMessageContent;
exports.startWatch = startWatch;
const fzstd = __importStar(require("fzstd"));
const node_fs_1 = require("node:fs");
const node_sqlite_1 = require("node:sqlite");
const node_os_1 = require("node:os");
const node_path_1 = require("node:path");
const fsUtils_1 = require("./fsUtils");
const dbUtils_1 = require("./dbUtils");
const discovery_1 = require("./discovery");
const format_1 = require("./format");
const MESSAGE_DB_RE = /^(?:message|biz_message)_\d+\.db$/i;
const MESSAGE_TABLE_RE = /^msg_([0-9a-f]{32})$/i;
function cleanWxid(value) {
    return (0, discovery_1.accountIdFromDirName)(value);
}
function resolveDbStoragePath(input) {
    if (!(0, node_fs_1.existsSync)(input))
        throw new Error(`输入路径不存在：${input}`);
    const stats = (0, node_fs_1.statSync)(input);
    if (stats.isFile())
        throw new Error('输入必须是账号目录或 db_storage 目录');
    if ((0, node_path_1.basename)(input).toLowerCase() === 'db_storage')
        return input;
    const candidate = (0, node_path_1.join)(input, 'db_storage');
    if ((0, node_fs_1.existsSync)(candidate))
        return candidate;
    throw new Error(`未在该目录下找到 db_storage：${input}`);
}
function guessMyWxid(dbStoragePath) {
    const parent = (0, node_path_1.basename)((0, node_path_1.dirname)(dbStoragePath));
    if (!parent || parent.toLowerCase() === 'db_storage')
        return undefined;
    const cleaned = cleanWxid(parent);
    return cleaned || undefined;
}
function findMessageDbFiles(dbStoragePath) {
    const messageDir = (0, node_path_1.join)(dbStoragePath, 'message');
    return (0, fsUtils_1.walkFiles)(messageDir, (name) => MESSAGE_DB_RE.test(name));
}
function loadMessageContext(db, myWxid) {
    const idToName = new Map();
    const rows = db.prepare('SELECT rowid, user_name FROM Name2Id').all();
    for (const row of rows) {
        idToName.set(Number(row.rowid), String(row.user_name || ''));
    }
    const hashToSession = new Map();
    for (const userName of idToName.values()) {
        if (userName)
            hashToSession.set((0, dbUtils_1.md5)(userName), userName);
    }
    let myRowId = null;
    const wxid = myWxid ? cleanWxid(myWxid) : '';
    if (wxid) {
        for (const [rowId, userName] of idToName) {
            if (userName === wxid) {
                myRowId = rowId;
                break;
            }
        }
    }
    return { idToName, hashToSession, myRowId };
}
function listMessageTables(db) {
    const rows = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND lower(name) LIKE 'msg_%'")
        .all();
    return rows.map((row) => String(row.name)).filter((name) => MESSAGE_TABLE_RE.test(name));
}
function cleanText(value) {
    return (String(value || '')
        // Control characters are exactly what this strips from chat text.
        // eslint-disable-next-line no-control-regex
        .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F]/g, '')
        .trim());
}
function looksReadable(text) {
    if (!text)
        return false;
    let printable = 0;
    for (let i = 0; i < text.length; i += 1) {
        const code = text.charCodeAt(i);
        if (code >= 32 || code === 9 || code === 10 || code === 13)
            printable += 1;
    }
    return printable / text.length > 0.7;
}
/** Decode one message field: transparently fzstd-decompress blobs, drop control chars. */
function decodeMessageBuffer(raw) {
    if (raw === null || raw === undefined)
        return '';
    if (typeof raw === 'string')
        return cleanText(raw);
    let buffer = raw instanceof Uint8Array ? Buffer.from(raw) : Buffer.from(String(raw));
    if (buffer.length >= 4 && buffer.readUInt32LE(0) === 0xfd2fb528) {
        try {
            buffer = Buffer.from(fzstd.decompress(buffer));
        }
        catch {
            // keep the original compressed bytes if decompression fails
        }
    }
    return cleanText(buffer.toString('utf8'));
}
function decodeRawMessageContent(messageContent, compressContent) {
    return decodeMessageBuffer(compressContent) || decodeMessageBuffer(messageContent);
}
function decodeMessageContent(messageContent, compressContent) {
    const raw = decodeRawMessageContent(messageContent, compressContent);
    if (looksReadable(raw))
        return raw;
    const xml = extractXmlFragment(raw);
    if (xml) {
        const title = decodeHtmlEntities(extractXmlValue(xml, 'title') || extractXmlAttribute(xml, 'appmsg', 'title'));
        return title;
    }
    return raw;
}
function extractXmlFragment(text) {
    const start = text.indexOf('<');
    const end = text.lastIndexOf('>');
    return start >= 0 && end > start ? text.slice(start, end + 1) : '';
}
exports.LOCAL_TYPE_LABELS = {
    1: '文本',
    3: '图片',
    34: '语音',
    42: '名片',
    43: '视频',
    47: '表情',
    48: '位置',
    49: '应用消息',
    50: '通话',
    10000: '系统'
};
function normalizedLocalType(localType) {
    const value = Number(localType || 0);
    if (!Number.isSafeInteger(value) || value <= 0xffffffff)
        return value;
    return Number(BigInt(Math.trunc(value)) & 0xffffffffn);
}
function encodedAppHigh(localType) {
    if (!Number.isSafeInteger(localType) || localType <= 0xffffffff)
        return 0;
    return Math.floor(localType / 0x100000000);
}
function getMessageTypeLabel(localType) {
    const normalized = normalizedLocalType(localType);
    if (normalized === 49) {
        const high = encodedAppHigh(localType);
        if (high === 57)
            return '引用';
        if (high === 87)
            return '群公告';
        if (high === 2000)
            return '转账';
        if (high === 2001)
            return '红包';
        if (high === 6)
            return '文件';
        if (high === 5)
            return '链接';
        if (high === 33 || high === 36)
            return '小程序';
        return '应用消息';
    }
    return exports.LOCAL_TYPE_LABELS[normalized] || '消息';
}
function extractXmlValue(xml, tagName) {
    const regex = new RegExp('<' + tagName + '>([\\s\\S]*?)</' + tagName + '>', 'i');
    const match = regex.exec(xml);
    if (!match)
        return '';
    return (match?.[1] ??
        ''
            .replace(/<!\[CDATA\[/g, '')
            .replace(/\]\]>/g, '')
            .trim());
}
function extractXmlAttribute(xml, tagName, attrName) {
    const regex = new RegExp('<' + tagName + '[^>]*\\s' + attrName + '\\s*=\\s*[\'"]([^\'"]*)[\'"]', 'i');
    const match = regex.exec(xml);
    return match?.[1] ?? '';
}
function decodeHtmlEntities(content) {
    return String(content || '')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&apos;/g, "'")
        .replace(/&nbsp;/g, ' ')
        .replace(/&#x([0-9a-fA-F]+);/g, (entity, hex) => {
        const code = Number.parseInt(hex, 16);
        return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
    })
        .replace(/&#(\d+);/g, (entity, dec) => {
        const code = Number.parseInt(dec, 10);
        return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
    });
}
function stripSenderPrefix(content) {
    return content.replace(/^[\s]*([a-zA-Z0-9_-]+):(?!\/\/)\s*/, '');
}
function parseQuoteMessage(xml) {
    const start = xml.indexOf('<refermsg>');
    const end = xml.indexOf('</refermsg>');
    if (start < 0 || end < 0)
        return '';
    const refer = xml.slice(start, end + 11);
    const sender = decodeHtmlEntities(extractXmlValue(refer, 'displayname'));
    const referType = extractXmlValue(refer, 'type');
    const rawContent = decodeHtmlEntities(extractXmlValue(refer, 'content'));
    const content = stripSenderPrefix(rawContent)
        .replace(/^[\s:：-]+/, '')
        .replace(/\s+/g, ' ')
        .trim();
    let preview = '[消息]';
    if (referType === '1')
        preview = content || '[文本]';
    else if (referType === '3')
        preview = '[图片]';
    else if (referType === '34')
        preview = '[语音]';
    else if (referType === '43')
        preview = '[视频]';
    else if (referType === '47')
        preview = '[表情]';
    else if (referType === '42')
        preview = '[名片]';
    else if (referType === '48')
        preview = '[位置]';
    else if (referType === '49')
        preview = decodeHtmlEntities(extractXmlValue(refer, 'title')) || '[链接]';
    else if (content && !/^[0-9a-f]{32,}$/i.test(content) && !content.includes('wxid_'))
        preview = content;
    return sender ? sender + ': ' + preview : preview;
}
function parseAppMessage(xml) {
    const xmlType = extractXmlValue(xml, 'type') || extractXmlAttribute(xml, 'appmsg', 'type');
    const title = decodeHtmlEntities(extractXmlValue(xml, 'title') || extractXmlAttribute(xml, 'appmsg', 'title'));
    const des = decodeHtmlEntities(extractXmlValue(xml, 'des'));
    if (xmlType === '6') {
        const ext = extractXmlValue(xml, 'fileext');
        const size = Number(extractXmlValue(xml, 'totallen') || 0);
        return '[文件] ' + (title || '文件') + (ext ? ' .' + ext : '') + (size ? ' · ' + (0, format_1.formatBytes)(size) : '');
    }
    if (xmlType === '5' || xmlType === '49') {
        return '[链接] ' + (title || '分享链接') + (des ? ' · ' + des : '');
    }
    if (xmlType === '19')
        return '[聊天记录] ' + (title || '合并转发');
    if (xmlType === '33' || xmlType === '36')
        return '[小程序] ' + (title || '小程序');
    if (xmlType === '57') {
        const quoted = parseQuoteMessage(xml);
        return quoted ? '[引用] ' + quoted : '[引用] ' + (title || '引用消息');
    }
    if (xmlType === '87') {
        const announcement = decodeHtmlEntities(extractXmlValue(xml, 'textannouncement'));
        return ('[群公告] ' + (announcement || title || '')).trimEnd();
    }
    if (xmlType === '2000') {
        const desc = decodeHtmlEntities(extractXmlValue(xml, 'feedesc') || extractXmlValue(xml, 'pay_memo'));
        return ('[转账] ' + (desc || title || '')).trimEnd();
    }
    if (xmlType === '2001') {
        const greeting = decodeHtmlEntities(extractXmlValue(xml, 'receivertitle') || extractXmlValue(xml, 'sendertitle'));
        return ('[红包] ' + (greeting || title || '')).trimEnd();
    }
    if (xmlType === '115') {
        const wish = decodeHtmlEntities(extractXmlValue(xml, 'wishmessage')) || '送你一份心意';
        const sku = decodeHtmlEntities(extractXmlValue(xml, 'skutitle'));
        return sku ? '[礼物] ' + wish + ' · ' + sku : '[礼物] ' + wish;
    }
    if (xmlType === '3')
        return ('[音乐] ' + (title || '') + (des ? ' - ' + des : '')).trimEnd();
    if (xmlType === '1')
        return title ? '[文本] ' + title : '[应用消息]';
    return title || '[应用消息]';
}
function parseNewsReader(xml) {
    const source = decodeHtmlEntities(extractXmlValue(xml, 'name'));
    const title = decodeHtmlEntities(extractXmlValue(xml, 'title'));
    return ('[新闻] ' + (source || '') + (title ? ' · ' + title : '')).trimEnd();
}
function cleanSystemMessage(xml) {
    const cleaned = xml
        .replace(/<\?xml[^?]*\?>/gi, '')
        .replace(/<[^>]+>/g, '')
        .replace(/\d+\s*$/, '')
        .replace(/\s+/g, ' ')
        .trim();
    return '[系统] ' + (cleaned || '消息');
}
function formatMessageContent(messageContent, compressContent, localType) {
    const raw = decodeRawMessageContent(messageContent, compressContent);
    const label = getMessageTypeLabel(localType);
    if (!raw)
        return '[' + label + ']';
    const xml = extractXmlFragment(raw);
    if (!/(<msg|<appmsg|<mmreader|<videomsg|<voicemsg|<\?xml|<msgsource)/i.test(xml)) {
        const text = stripSenderPrefix(decodeHtmlEntities(raw)).trim();
        return text || '[' + label + ']';
    }
    const xmlType = extractXmlValue(xml, 'type') || extractXmlAttribute(xml, 'appmsg', 'type');
    const normalized = normalizedLocalType(localType);
    if (xmlType && /<appmsg/i.test(xml))
        return parseAppMessage(xml);
    if (/<mmreader/i.test(xml))
        return parseNewsReader(xml);
    if (normalized === 3) {
        const md5 = extractXmlAttribute(xml, 'img', 'md5') || extractXmlValue(xml, 'md5');
        return '[图片]' + (md5 ? ' ' + md5 : '');
    }
    if (normalized === 34) {
        const duration = extractXmlAttribute(xml, 'voicemsg', 'voicelength') ||
            extractXmlAttribute(xml, 'voicemsg', 'length') ||
            extractXmlValue(xml, 'voicelength');
        return '[语音]' + (duration ? ' ' + (Number(duration) / 1000).toFixed(1) + 's' : '');
    }
    if (normalized === 43) {
        const md5 = extractXmlAttribute(xml, 'videomsg', 'md5') ||
            extractXmlAttribute(xml, 'videomsg', 'newmd5') ||
            extractXmlValue(xml, 'md5');
        const duration = extractXmlAttribute(xml, 'videomsg', 'playlength') || extractXmlValue(xml, 'playlength');
        return '[视频]' + (md5 ? ' ' + md5 : '') + (duration ? ' · ' + duration + 's' : '');
    }
    if (normalized === 47) {
        const md5 = extractXmlAttribute(xml, 'emoji', 'md5') || extractXmlValue(xml, 'md5');
        return '[表情]' + (md5 ? ' ' + md5 : '');
    }
    if (normalized === 42) {
        const nickname = /nickname="([^"]*)"/i.exec(xml)?.[1];
        return nickname ? '[名片] ' + decodeHtmlEntities(nickname) : '[名片]';
    }
    if (normalized === 48) {
        const label = /poiname="([^"]*)"/i.exec(xml)?.[1] || /label="([^"]*)"/i.exec(xml)?.[1];
        return label ? '[位置] ' + decodeHtmlEntities(label) : '[位置]';
    }
    if (normalized === 50) {
        const msg = decodeHtmlEntities(extractXmlValue(xml, 'msg'));
        return msg ? '[通话] ' + msg : '[通话]';
    }
    if (normalized === 10000)
        return cleanSystemMessage(xml);
    if (xmlType)
        return parseAppMessage(xml);
    const title = decodeHtmlEntities(extractXmlValue(xml, 'title'));
    return title ? '[' + label + '] ' + title : '[' + label + ']';
}
function mapRowToMessage(row, tableHash, context) {
    const localType = Number(row.local_type || 0);
    const senderRowId = row.real_sender_id === null || row.real_sender_id === undefined ? null : Number(row.real_sender_id);
    const sender = senderRowId === null ? '' : context.idToName.get(senderRowId) || '';
    const sessionId = context.hashToSession.get(tableHash) || `会话 ${tableHash.slice(0, 8)}`;
    const content = formatMessageContent(row.message_content, row.compress_content, localType);
    return {
        sessionId,
        sender,
        isSend: senderRowId !== null && context.myRowId !== null && senderRowId === context.myRowId,
        localType,
        createTime: Number(row.create_time || 0),
        content
    };
}
async function scanCycle(options, state, workDir, initial) {
    const messages = [];
    for (const sourceDb of findMessageDbFiles(options.dbStoragePath)) {
        const signature = (0, dbUtils_1.sourceSignature)(sourceDb);
        // The db vanished between the walk and the stat: skip it this cycle.
        if (!signature)
            continue;
        const plainPath = (0, node_path_1.join)(workDir, `${(0, node_path_1.basename)(sourceDb)}.plain.db`);
        if (!(0, node_fs_1.existsSync)(plainPath) || state.signatures.get(sourceDb) !== signature) {
            try {
                (0, dbUtils_1.decryptSource)(sourceDb, options.keyHex, workDir, (0, node_path_1.basename)(sourceDb));
                state.signatures.set(sourceDb, signature);
                state.contexts.delete(sourceDb);
            }
            catch (error) {
                options.onStatus?.(`skip ${(0, node_path_1.basename)(sourceDb)}: ${error instanceof Error ? error.message : String(error)}`);
                continue;
            }
        }
        const db = new node_sqlite_1.DatabaseSync(plainPath);
        try {
            let cached = state.contexts.get(sourceDb);
            if (!cached || cached.signature !== signature) {
                cached = {
                    signature,
                    context: loadMessageContext(db, options.myWxid),
                    tables: listMessageTables(db)
                };
                state.contexts.set(sourceDb, cached);
            }
            const context = cached.context;
            for (const tableName of cached.tables) {
                const tableHash = MESSAGE_TABLE_RE.exec(tableName)?.[1]?.toLowerCase() || '';
                const maxRowid = Number(db.prepare(`SELECT MAX(rowid) AS maxRowid FROM ${(0, dbUtils_1.quoteIdentifier)(tableName)}`).get()?.maxRowid || 0);
                const cursorKey = `${sourceDb}|${tableName}`;
                const cursor = state.cursors.get(cursorKey) || 0;
                if (initial && (options.tail || 0) > 0 && maxRowid > 0) {
                    const rows = db
                        .prepare(`SELECT rowid, local_type, real_sender_id, create_time, message_content, compress_content
             FROM ${(0, dbUtils_1.quoteIdentifier)(tableName)} ORDER BY rowid DESC LIMIT ?`)
                        .all(options.tail || 0);
                    for (const row of rows.reverse()) {
                        messages.push(mapRowToMessage(row, tableHash, context));
                    }
                }
                else if (!initial && maxRowid > cursor) {
                    const rows = db
                        .prepare(`SELECT rowid, local_type, real_sender_id, create_time, message_content, compress_content
             FROM ${(0, dbUtils_1.quoteIdentifier)(tableName)} WHERE rowid > ? ORDER BY rowid ASC`)
                        .all(cursor);
                    for (const row of rows) {
                        messages.push(mapRowToMessage(row, tableHash, context));
                    }
                }
                state.cursors.set(cursorKey, maxRowid);
            }
        }
        finally {
            db.close();
        }
    }
    return messages;
}
function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
async function startWatch(options) {
    const workDir = (0, node_fs_1.mkdtempSync)((0, node_path_1.join)((0, node_os_1.tmpdir)(), 'wdecode-watch-'));
    const state = { signatures: new Map(), cursors: new Map(), contexts: new Map() };
    let stopped = false;
    const stop = () => {
        stopped = true;
    };
    process.once('SIGINT', stop);
    try {
        const initialMessages = await scanCycle(options, state, workDir, true);
        for (const message of initialMessages) {
            options.onMessage?.(message);
        }
        options.onStatus?.(`initial snapshot loaded${initialMessages.length ? `, showing ${initialMessages.length} recent messages` : ''}; waiting for new messages...`);
        if (options.once)
            return;
        while (!stopped) {
            await sleep(options.intervalMs);
            const messages = await scanCycle(options, state, workDir, false);
            for (const message of messages) {
                options.onMessage?.(message);
            }
        }
    }
    finally {
        process.removeListener('SIGINT', stop);
        (0, node_fs_1.rmSync)(workDir, { recursive: true, force: true });
    }
}
