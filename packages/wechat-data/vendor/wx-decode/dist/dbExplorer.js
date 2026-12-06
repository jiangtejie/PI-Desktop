"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.exportSessionHtml = exportSessionHtml;
exports.exportVoiceFiles = exportVoiceFiles;
exports.exportContactsData = exportContactsData;
exports.exportSessionsData = exportSessionsData;
exports.exportMessagesData = exportMessagesData;
exports.exportAllData = exportAllData;
exports.exportSnsData = exportSnsData;
exports.exportSnsHtml = exportSnsHtml;
exports.exportFavoritesData = exportFavoritesData;
exports.backupData = backupData;
exports.statsData = statsData;
exports.getContactsData = getContactsData;
exports.getAvatarData = getAvatarData;
exports.getSessionsData = getSessionsData;
exports.getMessagesData = getMessagesData;
exports.getMessagesAroundData = getMessagesAroundData;
exports.getStatsData = getStatsData;
exports.searchMessagesData = searchMessagesData;
exports.runDbExplorer = runDbExplorer;
const node_child_process_1 = require("node:child_process");
const node_fs_1 = require("node:fs");
const node_path_1 = require("node:path");
const promises_1 = require("node:readline/promises");
const node_process_1 = require("node:process");
const fsUtils_1 = require("./fsUtils");
const watch_1 = require("./watch");
const ui_1 = require("./ui");
const exportFormat_1 = require("./exportFormat");
const dat_1 = require("./dat");
const mediaIndex_1 = require("./mediaIndex");
const dbSession_1 = require("./dbSession");
/**
 * Project only the contact columns the database actually has. WeChat versions
 * differ in whether `description` / `delete_flag` exist, and a hard-coded
 * SELECT list fails the whole export when one is missing.
 */
function contactSelectRows(db, limit) {
    const tableName = (0, dbSession_1.resolveContactTableName)(db) || 'contact';
    const columns = (0, dbSession_1.tableColumns)(db, tableName);
    const wanted = ['username', 'alias', 'nick_name', 'remark', 'description']
        .map((name) => (0, dbSession_1.firstColumn)(columns, [name]))
        .filter((name) => Boolean(name));
    const projection = wanted.length ? wanted.map(dbSession_1.quoteIdentifier).join(', ') : '*';
    const deleteFlagCol = (0, dbSession_1.firstColumn)(columns, ['delete_flag', 'deleteFlag']);
    const where = deleteFlagCol ? `WHERE ${(0, dbSession_1.quoteIdentifier)(deleteFlagCol)} = 0` : '';
    const orderBy = (0, dbSession_1.firstColumn)(columns, ['nick_name']) || 'rowid';
    const limitClause = limit === undefined ? '' : ` LIMIT ${Math.max(1, limit)}`;
    return (0, dbSession_1.queryRows)(db, `SELECT ${projection} FROM ${(0, dbSession_1.quoteIdentifier)(tableName)} ${where} ORDER BY ${(0, dbSession_1.quoteIdentifier)(orderBy)}${limitClause}`);
}
/** Column names of the first row, or a fallback when the result is empty. */
function rowColumns(rows, fallback = []) {
    const first = rows[0];
    return first ? Object.keys(first) : fallback;
}
function handleContacts(state, limit) {
    (0, dbSession_1.withContactDb)(state, (db) => {
        const rows = contactSelectRows(db, limit);
        (0, dbSession_1.renderTable)(rowColumns(rows, ['username', 'alias', 'nick_name', 'remark']), rows);
    });
}
function handleContactDetail(state, username) {
    (0, dbSession_1.withContactDb)(state, (db) => {
        const tableName = (0, dbSession_1.resolveContactTableName)(db);
        const columns = tableName ? (0, dbSession_1.contactColumns)(db, tableName) : null;
        if (!tableName || !columns?.username) {
            console.log((0, ui_1.paint)('联系人表缺少 username 列，无法查询详情', ui_1.colors.yellow));
            return;
        }
        const rows = (0, dbSession_1.queryRows)(db, `SELECT * FROM ${(0, dbSession_1.quoteIdentifier)(tableName)} WHERE ${(0, dbSession_1.quoteIdentifier)(columns.username)} = ${(0, dbSession_1.sqlString)(username)} LIMIT 1`);
        if (rows[0])
            (0, dbSession_1.renderDetail)(rows[0]);
        else
            console.log((0, ui_1.paint)(`未找到联系人：${username}`, ui_1.colors.yellow));
    });
}
/** Session rows in display form, shared by the `sessions` command and exports. */
function sessionDisplayRows(state, limit) {
    const contactMap = (0, dbSession_1.loadContactNameMap)(state);
    return (0, dbSession_1.readSessionRows)(state, limit).map((row) => ({
        显示名: contactMap.get(row.username) || row.username,
        会话: row.username,
        未读: String(row.unread),
        摘要: row.summary,
        最后发送者: row.lastSender,
        最后时间: String(row.lastTimestamp)
    }));
}
function handleSessions(state, limit) {
    const displayRows = sessionDisplayRows(state, limit);
    (0, dbSession_1.renderTable)(rowColumns(displayRows), displayRows);
}
function handleSessionDetail(state, username) {
    (0, dbSession_1.withSessionDb)(state, (db, tableName) => {
        const usernameColumn = (0, dbSession_1.pickColumn)((0, dbSession_1.tableColumns)(db, tableName), ['username', 'user_name']);
        if (!usernameColumn) {
            console.log((0, ui_1.paint)('会话表缺少 username 列，无法查询详情', ui_1.colors.yellow));
            return;
        }
        const rows = (0, dbSession_1.queryRows)(db, `SELECT * FROM ${(0, dbSession_1.quoteIdentifier)(tableName)} WHERE ${(0, dbSession_1.quoteIdentifier)(usernameColumn)} = ${(0, dbSession_1.sqlString)(username)} LIMIT 1`);
        if (rows[0])
            (0, dbSession_1.renderDetail)(rows[0]);
        else
            console.log((0, ui_1.paint)(`未找到会话：${username}`, ui_1.colors.yellow));
    });
}
function rowToDisplayMessage(state, row, contactMap) {
    const time = Number(row.create_time || 0);
    const timeText = time > 0 ? new Date(time * 1000).toLocaleString('zh-CN', { hour12: false }) : '--';
    let sender = String(row.sender_username || '未知');
    const senderRaw = sender;
    if (state.myWxid && sender === state.myWxid)
        sender = '我';
    else
        sender = contactMap.get(sender) || sender;
    return {
        time: timeText,
        sender,
        content: (0, watch_1.formatMessageContent)(row.message_content, row.compress_content, Number(row.local_type || 0)),
        localType: Number(row.local_type || 0),
        localId: Number(row.local_id || 0),
        serverId: row.server_id === null || row.server_id === undefined ? null : String(row.server_id),
        senderRaw,
        createTime: time,
        rawContent: decodeRawContent(row.message_content, row.compress_content),
        packedInfo: row.packed_info_data instanceof Uint8Array || Buffer.isBuffer(row.packed_info_data)
            ? Buffer.from(row.packed_info_data)
            : undefined,
        isSend: sender === '我'
    };
}
/**
 * The session -> message table index, rebuilt only when the message directory
 * changes.
 *
 * Reopening every message database for every session was the dominant cost of
 * `export all` (sessions x databases); indexing them once makes it one open per
 * database plus one open per session, and no `sqlite_master` scan per lookup.
 */
function messageIndexFor(state) {
    const signature = (0, dbSession_1.sourceSignature)((0, node_path_1.join)(state.dbStoragePath, 'message'));
    const cached = state.messageIndex;
    if (cached && cached.signature === signature)
        return cached;
    const tables = new Map();
    const byDatabase = new Map();
    for (const sourceDb of (0, watch_1.findMessageDbFiles)(state.dbStoragePath)) {
        try {
            (0, dbSession_1.withPlainDb)(state, sourceDb, (db) => {
                const names = (0, watch_1.listMessageTables)(db);
                byDatabase.set(sourceDb, names);
                for (const tableName of names) {
                    const key = tableName.toLowerCase();
                    const refs = tables.get(key) ?? [];
                    refs.push({ sourceDb, tableName });
                    tables.set(key, refs);
                }
            });
        }
        catch {
            // A database this key cannot open must not hide the others.
        }
    }
    const index = { signature, tables, byDatabase, contexts: new Map() };
    state.messageIndex = index;
    return index;
}
/** Per-database Name2Id context, derived on first use and cached with the index. */
function messageContextFor(state, index, sourceDb, db) {
    const cached = index.contexts.get(sourceDb);
    if (cached)
        return cached;
    const context = (0, watch_1.loadMessageContext)(db, state.myWxid);
    index.contexts.set(sourceDb, context);
    return context;
}
function collectMessages(state, sessionId, limit) {
    const expectedTable = `msg_${(0, dbSession_1.md5)(sessionId)}`.toLowerCase();
    const contactMap = (0, dbSession_1.loadContactNameMap)(state);
    const messages = [];
    const refs = messageIndexFor(state).tables.get(expectedTable);
    if (!refs?.length)
        return messages;
    for (const ref of refs) {
        (0, dbSession_1.withPlainDb)(state, ref.sourceDb, (db) => {
            // Message tables are written as both `Msg_<hash>` and `msg_<hash>`
            // depending on the WeChat version; the index key is case-insensitive.
            const rows = (0, dbSession_1.queryRows)(db, `SELECT m.rowid, m.local_type, m.local_id, CAST(m.server_id AS TEXT) AS server_id, m.create_time, m.packed_info_data,
                n.user_name AS sender_username, m.message_content, m.compress_content
         FROM ${(0, dbSession_1.quoteIdentifier)(ref.tableName)} m LEFT JOIN Name2Id n ON m.real_sender_id = n.rowid
         ORDER BY m.rowid DESC LIMIT ${Math.max(1, limit)}`);
            for (const row of rows.reverse()) {
                messages.push(rowToDisplayMessage(state, row, contactMap));
            }
        });
    }
    return messages;
}
/**
 * Local additive read: a bounded window around `focusSec` (whole seconds).
 * Reads up to half the window at or before the moment and the rest after it
 * from every message-table ref, merges across databases, dedupes, and keeps
 * chronological order. The handler chooses the anchor id from the mapped
 * page; this function only guarantees the window contains it.
 */
function collectMessagesAround(state, sessionId, focusSec, limit) {
    const expectedTable = `msg_${(0, dbSession_1.md5)(sessionId)}`.toLowerCase();
    const contactMap = (0, dbSession_1.loadContactNameMap)(state);
    const refs = messageIndexFor(state).tables.get(expectedTable);
    if (!refs?.length)
        return [];
    const size = Math.max(1, Math.floor(Number(limit) || 100));
    const beforeCount = Math.ceil(size / 2);
    const afterCount = size - beforeCount;
    const focus = Number.isSafeInteger(focusSec) ? focusSec : Math.max(0, Math.floor(Number(focusSec) || 0));
    const rows = [];
    for (const ref of refs) {
        (0, dbSession_1.withPlainDb)(state, ref.sourceDb, (db) => {
            const before = (0, dbSession_1.queryRows)(db, `SELECT m.rowid, m.local_type, m.local_id, CAST(m.server_id AS TEXT) AS server_id, m.create_time, m.packed_info_data,
                n.user_name AS sender_username, m.message_content, m.compress_content
         FROM ${(0, dbSession_1.quoteIdentifier)(ref.tableName)} m LEFT JOIN Name2Id n ON m.real_sender_id = n.rowid
         WHERE m.create_time <= ${focus}
         ORDER BY m.rowid DESC LIMIT ${beforeCount + 1}`);
            rows.push(...before.reverse());
            const after = (0, dbSession_1.queryRows)(db, `SELECT m.rowid, m.local_type, m.local_id, CAST(m.server_id AS TEXT) AS server_id, m.create_time, m.packed_info_data,
                n.user_name AS sender_username, m.message_content, m.compress_content
         FROM ${(0, dbSession_1.quoteIdentifier)(ref.tableName)} m LEFT JOIN Name2Id n ON m.real_sender_id = n.rowid
         WHERE m.create_time > ${focus}
         ORDER BY m.rowid ASC LIMIT ${afterCount + 1}`);
            rows.push(...after);
        });
    }
    const byIdentity = new Map();
    for (const row of rows) {
        const identity = row.server_id !== null && row.server_id !== undefined && String(row.server_id) !== '0'
            ? `srv:${row.server_id}`
            : `${row.local_id}|${row.create_time}`;
        byIdentity.set(identity, row);
    }
    const merged = [...byIdentity.values()].sort((left, right) => Number(left.create_time) - Number(right.create_time) ||
        Number(left.local_id) - Number(right.local_id));
    const before = merged.filter((row) => Number(row.create_time) <= focus).slice(-beforeCount);
    const after = merged.filter((row) => Number(row.create_time) > focus).slice(0, afterCount);
    return [...before, ...after].map((row) => rowToDisplayMessage(state, row, contactMap));
}
async function getMessagesAroundData(options, sessionId, focusSec, limit = 100) {
    return (0, dbSession_1.withState)(options, (state) => {
        const messages = collectMessagesAround(state, sessionId, focusSec, limit);
        return messages.map((message) => ({
            time: message.time,
            sender: message.sender,
            senderRaw: message.senderRaw,
            localType: message.localType,
            typeLabel: (0, watch_1.getMessageTypeLabel)(message.localType),
            content: message.content,
            rawContent: message.rawContent || null,
            mediaPath: message.mediaPath || null,
            mediaKind: message.mediaKind || null,
            createTime: message.createTime,
            localId: message.localId,
            serverId: message.serverId,
            packedInfoBase64: message.packedInfo ? Buffer.from(message.packedInfo).toString('base64') : null,
            isSend: message.isSend
        }));
    });
}
function handleMessages(state, sessionId, limit) {
    const messages = collectMessages(state, sessionId, limit);
    if (!messages.length) {
        console.log((0, ui_1.paint)(`该会话没有消息表：${sessionId}`, ui_1.colors.yellow));
        return;
    }
    for (const message of messages) {
        console.log(`${(0, ui_1.paint)(message.time, ui_1.colors.dim)} ${(0, ui_1.paint)(message.sender, ui_1.colors.green)}: ${message.content}`);
    }
}
function decodeRawContent(messageContent, compressContent) {
    const candidates = [compressContent, messageContent];
    for (const raw of candidates) {
        if (raw === null || raw === undefined)
            continue;
        if (typeof raw !== 'string' && !(raw instanceof Uint8Array))
            continue;
        const text = (0, watch_1.decodeMessageBuffer)(raw);
        if (!text)
            continue;
        const xmlStart = text.indexOf('<');
        const xmlEnd = text.lastIndexOf('>');
        if (xmlStart >= 0 && xmlEnd > xmlStart) {
            const xml = text.slice(xmlStart, xmlEnd + 1);
            if (/(<msg|<appmsg|<videomsg|<voicemsg|<msgsource)/i.test(xml))
                return xml;
        }
        if ((text.match(/\uFFFD/g) || []).length < text.length * 0.2)
            return text;
    }
    return '';
}
function isMd5(value) {
    return !!value && /^[0-9a-f]{32}$/.test(value);
}
function parseFileAttachmentInfo(rawContent) {
    if (!rawContent || !/<appmsg/i.test(rawContent))
        return null;
    if ((0, watch_1.extractXmlValue)(rawContent, 'type') !== '6')
        return null;
    const title = (0, watch_1.extractXmlValue)(rawContent, 'title');
    if (!title)
        return null;
    const md5 = (0, watch_1.extractXmlValue)(rawContent, 'md5').toLowerCase() || undefined;
    const totalLen = Number((0, watch_1.extractXmlValue)(rawContent, 'totallen')) || undefined;
    return { title, md5, totalLen };
}
function locateFileViaHardlink(state, fileMd5) {
    const sourceDb = (0, dbSession_1.findHardlinkDb)(state);
    if (!sourceDb)
        return null;
    return (0, dbSession_1.withPlainDb)(state, sourceDb, (db) => {
        const tables = (0, dbSession_1.queryRows)(db, "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'file_hardlink_info%'");
        if (!tables.length)
            return null;
        const dirNames = new Map();
        for (const row of (0, dbSession_1.queryRows)(db, 'SELECT rowid, username FROM dir2id')) {
            dirNames.set(Number(row.rowid), String(row.username || ''));
        }
        const firstTable = tables[0];
        if (!firstTable)
            return null;
        const tableName = String(firstTable.name);
        const row = (0, dbSession_1.queryRows)(db, `SELECT file_name, dir1, dir2 FROM ${(0, dbSession_1.quoteIdentifier)(tableName)} WHERE lower(md5) = ${(0, dbSession_1.sqlString)(fileMd5.toLowerCase())} LIMIT 1`)[0];
        if (!row)
            return null;
        const fileName = String(row.file_name || '')
            .replace(/\\/g, '/')
            .split('/')
            .pop();
        if (!fileName)
            return null;
        const fileRoot = (0, node_path_1.join)((0, node_path_1.dirname)(state.dbStoragePath), 'msg', 'file');
        const dirs = [Number(row.dir1), Number(row.dir2)]
            .filter((id) => id > 0)
            .map((id) => dirNames.get(id) || '')
            .filter(Boolean);
        const candidates = [];
        const [primaryDir, secondaryDir] = dirs;
        if (primaryDir && secondaryDir)
            candidates.push((0, node_path_1.join)(fileRoot, primaryDir, secondaryDir, fileName));
        for (const dir of dirs)
            candidates.push((0, node_path_1.join)(fileRoot, dir, fileName));
        candidates.push((0, node_path_1.join)(fileRoot, fileName));
        for (const candidate of candidates) {
            if ((0, node_fs_1.existsSync)(candidate) && (0, node_fs_1.statSync)(candidate).isFile())
                return candidate;
        }
        return null;
    });
}
function parseImageDatName(packed) {
    if (!packed || packed.length === 0)
        return undefined;
    const printable = Buffer.from(packed.map((byte) => (byte >= 0x20 && byte <= 0x7e ? byte : 0x20))).toString('utf8');
    const datMatch = /([0-9a-fA-F]{8,})(?:\.t)?\.dat/.exec(printable);
    if (datMatch?.[1])
        return datMatch[1].toLowerCase();
    const hexMatch = /([0-9a-fA-F]{16,})/.exec(printable);
    return hexMatch?.[1]?.toLowerCase();
}
function dateFolder(timestamp) {
    const date = new Date(timestamp * 1000);
    return `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, '0')}${String(date.getDate()).padStart(2, '0')}`;
}
function copyMediaToExport(message, sourcePath, mediaDir, kind, fileName) {
    const relDir = `${kind}/${dateFolder(message.createTime)}`;
    const targetDir = (0, node_path_1.join)(mediaDir, relDir);
    (0, node_fs_1.mkdirSync)(targetDir, { recursive: true });
    const targetPath = (0, node_path_1.join)(targetDir, fileName);
    if (!(0, node_fs_1.existsSync)(targetPath))
        (0, node_fs_1.copyFileSync)(sourcePath, targetPath);
    message.mediaPath = `${relDir}/${fileName}`;
    message.mediaKind = kind;
}
function findMediaDbs(state) {
    return (0, fsUtils_1.walkFiles)((0, node_path_1.join)(state.dbStoragePath, 'message'), (name) => /^media_\d+\.db$/i.test(name));
}
function createWavBuffer(pcmData, sampleRate = 24000, channels = 1) {
    const header = Buffer.alloc(44);
    header.write('RIFF', 0);
    header.writeUInt32LE(36 + pcmData.length, 4);
    header.write('WAVE', 8);
    header.write('fmt ', 12);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(channels, 22);
    header.writeUInt32LE(sampleRate, 24);
    header.writeUInt32LE(sampleRate * channels * 2, 28);
    header.writeUInt16LE(channels * 2, 32);
    header.writeUInt16LE(16, 34);
    header.write('data', 36);
    header.writeUInt32LE(pcmData.length, 40);
    return Buffer.concat([header, pcmData]);
}
/** Voice lookup is chunked so a long history does not blow the SQL parameter limit. */
const VOICE_LOOKUP_CHUNK = 300;
async function exportVoiceForMessages(state, messages, mediaDir) {
    const pending = messages.filter((item) => item.localType === 34 && !item.mediaPath);
    if (!pending.length)
        return 0;
    const mediaDbs = findMediaDbs(state);
    if (!mediaDbs.length)
        return 0;
    let silkWasm;
    try {
        silkWasm = require('silk-wasm');
    }
    catch {
        return 0;
    }
    const byServerId = new Map();
    const byLocalId = new Map();
    for (const message of pending) {
        if (message.serverId)
            byServerId.set(message.serverId, message);
        byLocalId.set(`${message.localId}|${message.createTime}`, message);
    }
    const writeVoice = async (message, raw) => {
        if (message.mediaPath)
            return false;
        if (!(raw instanceof Uint8Array) && !Buffer.isBuffer(raw))
            return false;
        const result = await silkWasm.decode(Buffer.from(raw), 24000);
        if (!result?.data)
            return false;
        const relDir = `voices/${dateFolder(message.createTime)}`;
        const targetDir = (0, node_path_1.join)(mediaDir, relDir);
        (0, node_fs_1.mkdirSync)(targetDir, { recursive: true });
        const fileName = `${message.localId}.wav`;
        (0, node_fs_1.writeFileSync)((0, node_path_1.join)(targetDir, fileName), createWavBuffer(Buffer.from(result.data), 24000));
        message.mediaPath = `${relDir}/${fileName}`;
        message.mediaKind = 'voices';
        message.mediaLabel = '[语音]';
        return true;
    };
    let exported = 0;
    for (const sourceDb of mediaDbs) {
        if (!byServerId.size && !byLocalId.size)
            break;
        const hits = [];
        (0, dbSession_1.withPlainDb)(state, sourceDb, (db) => {
            const hasVoiceInfo = (0, dbSession_1.queryRows)(db, "SELECT name FROM sqlite_master WHERE type='table' AND name = 'VoiceInfo'").length > 0;
            if (!hasVoiceInfo)
                return;
            const serverIds = [...byServerId.keys()];
            for (let index = 0; index < serverIds.length; index += VOICE_LOOKUP_CHUNK) {
                const chunk = serverIds.slice(index, index + VOICE_LOOKUP_CHUNK);
                const rows = (0, dbSession_1.queryRows)(db, `SELECT CAST(svr_id AS TEXT) AS svr_id, voice_data FROM VoiceInfo
           WHERE CAST(svr_id AS TEXT) IN (${chunk.map(dbSession_1.sqlString).join(', ')})`);
                for (const row of rows) {
                    const message = byServerId.get(String(row.svr_id ?? ''));
                    if (message) {
                        byServerId.delete(String(row.svr_id ?? ''));
                        hits.push({ message, raw: row.voice_data });
                    }
                }
            }
            const localPairs = [...byLocalId.entries()];
            for (let index = 0; index < localPairs.length; index += VOICE_LOOKUP_CHUNK) {
                const chunk = localPairs.slice(index, index + VOICE_LOOKUP_CHUNK);
                const where = chunk
                    .map(([, message]) => `(local_id = ${message.localId} AND create_time = ${message.createTime})`)
                    .join(' OR ');
                const rows = (0, dbSession_1.queryRows)(db, `SELECT local_id, create_time, voice_data FROM VoiceInfo WHERE ${where}`);
                for (const row of rows) {
                    const key = `${Number(row.local_id)}|${Number(row.create_time)}`;
                    const message = byLocalId.get(key);
                    if (message) {
                        byLocalId.delete(key);
                        hits.push({ message, raw: row.voice_data });
                    }
                }
            }
        });
        for (const hit of hits) {
            if (await writeVoice(hit.message, hit.raw))
                exported += 1;
        }
    }
    return exported;
}
async function exportMediaForMessages(state, messages, mediaDir) {
    let exported = 0;
    let skippedNoKey = 0;
    let skippedNoFile = 0;
    let skippedDecrypt = 0;
    for (const message of messages) {
        try {
            const fileInfo = parseFileAttachmentInfo(message.rawContent);
            if (fileInfo) {
                let sourcePath = fileInfo.md5 ? locateFileViaHardlink(state, fileInfo.md5) : null;
                if (!sourcePath && fileInfo.title) {
                    sourcePath = (0, mediaIndex_1.findMediaByName)((0, dbSession_1.ensureMediaIndex)(state), fileInfo.title)[0] || null;
                }
                if (sourcePath) {
                    const safeTitle = (fileInfo.title || `file_${message.localId}`)
                        .replace(/[<>:"/\\|?*\s]/g, '_')
                        .replace(/\.+$/, '');
                    const fileName = `${message.localId}_${safeTitle}`;
                    copyMediaToExport(message, sourcePath, mediaDir, 'files', fileName);
                    message.mediaLabel = '[文件]';
                    exported += 1;
                }
                continue;
            }
            if (message.localType === 3) {
                if (state.xorKey === undefined) {
                    skippedNoKey += 1;
                    continue;
                }
                const md5 = [(0, watch_1.extractXmlValue)(message.rawContent, 'md5'), parseImageDatName(message.packedInfo)].find(isMd5);
                const sourcePath = md5
                    ? (0, mediaIndex_1.findMediaByPrefix)((0, dbSession_1.ensureMediaIndex)(state), md5).find((file) => file.toLowerCase().endsWith('.dat')) || null
                    : null;
                if (!sourcePath) {
                    skippedNoFile += 1;
                    continue;
                }
                try {
                    const result = (0, dat_1.decryptDatBuffer)((0, node_fs_1.readFileSync)(sourcePath), {
                        xorKey: state.xorKey,
                        aesKey: state.aesKey
                    });
                    const relDir = `images/${dateFolder(message.createTime)}`;
                    const targetDir = (0, node_path_1.join)(mediaDir, relDir);
                    (0, node_fs_1.mkdirSync)(targetDir, { recursive: true });
                    const isWxgf = (0, dat_1.isWxgfImage)(result.data);
                    let fileName = `${message.localId}_${md5 || 'image'}${result.ext}`;
                    let wrote = false;
                    if (isWxgf && (0, dat_1.ffmpegAvailable)()) {
                        const tmpPath = (0, node_path_1.join)(mediaDir, `wxgf-${message.localId}.bin`);
                        (0, node_fs_1.writeFileSync)(tmpPath, result.data);
                        const jpgName = `${message.localId}_${md5 || 'image'}.jpg`;
                        if ((0, dat_1.convertImageWithFfmpeg)(tmpPath, (0, node_path_1.join)(targetDir, jpgName))) {
                            fileName = jpgName;
                            wrote = true;
                        }
                        (0, node_fs_1.rmSync)(tmpPath, { force: true });
                    }
                    if (!wrote)
                        (0, node_fs_1.writeFileSync)((0, node_path_1.join)(targetDir, fileName), result.data);
                    message.mediaPath = `${relDir}/${fileName}`;
                    message.mediaKind = 'image';
                    message.mediaLabel = '[图片]';
                    exported += 1;
                }
                catch (error) {
                    skippedDecrypt += 1;
                    if (!state.imageWarningShown &&
                        /(AES\s*key|AES 密钥)/i.test(error instanceof Error ? error.message : String(error))) {
                        state.imageWarningShown = true;
                        console.error((0, ui_1.paint)('[export] 缺少 DAT AES 密钥，V2 格式图片无法导出；可用 -a <16位密钥> 显式提供。', ui_1.colors.yellow));
                    }
                }
            }
            else if (message.localType === 43) {
                const md5 = [(0, watch_1.extractXmlValue)(message.rawContent, 'md5'), parseImageDatName(message.packedInfo)].find(isMd5);
                const sourcePath = md5
                    ? (0, mediaIndex_1.findMediaByPrefix)((0, dbSession_1.ensureMediaIndex)(state), md5).find((file) => /\.(mp4|ts|mov|m4v)$/i.test(file)) || null
                    : null;
                if (sourcePath) {
                    const fileName = `${message.localId}_${md5 || 'video'}.mp4`;
                    const relDir = `videos/${dateFolder(message.createTime)}`;
                    const targetDir = (0, node_path_1.join)(mediaDir, relDir);
                    (0, node_fs_1.mkdirSync)(targetDir, { recursive: true });
                    const targetPath = (0, node_path_1.join)(targetDir, fileName);
                    if (sourcePath.toLowerCase().endsWith('.mp4')) {
                        if (!(0, node_fs_1.existsSync)(targetPath))
                            (0, node_fs_1.copyFileSync)(sourcePath, targetPath);
                    }
                    else if ((0, dat_1.ffmpegAvailable)()) {
                        try {
                            (0, node_child_process_1.execFileSync)('ffmpeg', ['-y', '-i', sourcePath, '-c:v', 'libx264', '-c:a', 'aac', targetPath], {
                                stdio: 'ignore'
                            });
                        }
                        catch {
                            // keep the raw source if conversion fails
                            if (!(0, node_fs_1.existsSync)(targetPath))
                                (0, node_fs_1.copyFileSync)(sourcePath, targetPath);
                        }
                    }
                    else if (!(0, node_fs_1.existsSync)(targetPath)) {
                        (0, node_fs_1.copyFileSync)(sourcePath, targetPath);
                    }
                    message.mediaPath = `${relDir}/${fileName}`;
                    message.mediaKind = 'videos';
                    message.mediaLabel = '[视频]';
                    exported += 1;
                }
            }
            else if (message.localType === 49) {
                const fileInfo = parseFileAttachmentInfo(message.rawContent);
                let sourcePath = fileInfo?.md5 ? locateFileViaHardlink(state, fileInfo.md5) : null;
                if (!sourcePath && fileInfo?.title) {
                    sourcePath = (0, mediaIndex_1.findMediaByName)((0, dbSession_1.ensureMediaIndex)(state), fileInfo.title)[0] || null;
                }
                if (sourcePath) {
                    const safeTitle = (fileInfo?.title || `file_${message.localId}`)
                        .replace(/[<>:"/\\|?*\s]/g, '_')
                        .replace(/\.+$/, '');
                    const fileName = `${message.localId}_${safeTitle}`;
                    copyMediaToExport(message, sourcePath, mediaDir, 'files', fileName);
                    message.mediaLabel = '[文件]';
                    exported += 1;
                }
            }
            else if (message.localType === 47) {
                const md5 = (0, watch_1.extractXmlValue)(message.rawContent, 'md5');
                const sourcePath = md5
                    ? (0, mediaIndex_1.findMediaByPrefix)((0, dbSession_1.ensureMediaIndex)(state), md5).find((file) => /\.(gif|png|jpg)$/i.test(file)) || null
                    : null;
                if (sourcePath) {
                    const ext = sourcePath.toLowerCase().endsWith('.gif') ? '.gif' : '.png';
                    const fileName = `${message.localId}_${md5}${ext}`;
                    copyMediaToExport(message, sourcePath, mediaDir, 'emojis', fileName);
                    message.mediaLabel = '[表情]';
                    exported += 1;
                }
            }
        }
        catch {
            // skip media that cannot be located or decrypted
        }
    }
    if (skippedNoKey > 0 && !state.imageWarningShown) {
        state.imageWarningShown = true;
        console.error((0, ui_1.paint)(`[export] 没有 DAT XOR 密钥，已跳过 ${skippedNoKey} 个图片；可用 -x/-a 指定。`, ui_1.colors.yellow));
    }
    if (skippedNoFile > 0) {
        console.error((0, ui_1.paint)(`[export] ${skippedNoFile} 个图片在本地没有原图文件（未下载过的图片只有缩略图）。`, ui_1.colors.dim));
    }
    if (skippedDecrypt > 0 && !state.imageWarningShown) {
        state.imageWarningShown = true;
        console.error((0, ui_1.paint)(`[export] ${skippedDecrypt} 个图片解密失败；通常是缺少 AES 密钥。`, ui_1.colors.yellow));
    }
    exported += await exportVoiceForMessages(state, messages, mediaDir);
    return exported;
}
function exportStandaloneMedia(state, mediaDir) {
    const accountDir = (0, node_path_1.dirname)(state.dbStoragePath);
    const roots = [
        { dir: (0, node_path_1.join)(accountDir, 'msg', 'file'), kind: 'files' },
        { dir: (0, node_path_1.join)(accountDir, 'msg', 'video'), kind: 'videos', only: '.mp4' }
    ];
    let exported = 0;
    for (const item of roots) {
        if (!(0, node_fs_1.existsSync)(item.dir))
            continue;
        const files = (0, fsUtils_1.walkFiles)(item.dir, () => true).filter((file) => (0, node_fs_1.statSync)(file).isFile());
        for (const sourcePath of files) {
            if (item.only && !sourcePath.toLowerCase().endsWith(item.only))
                continue;
            const rel = (0, node_path_1.relative)(item.dir, sourcePath).replace(/\\/g, '/');
            const target = (0, node_path_1.join)(mediaDir, 'standalone', item.kind, rel);
            (0, node_fs_1.mkdirSync)((0, node_path_1.dirname)(target), { recursive: true });
            if (!(0, node_fs_1.existsSync)(target))
                (0, node_fs_1.copyFileSync)(sourcePath, target);
            exported += 1;
        }
    }
    return exported;
}
function escapeHtml(value) {
    return String(value || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}
function renderMessageHtml(message) {
    const mediaHtml = message.mediaPath
        ? message.mediaKind === 'image'
            ? `<img src="media/${escapeHtml(message.mediaPath)}" alt="图片">`
            : message.mediaKind === 'videos'
                ? `<video controls src="media/${escapeHtml(message.mediaPath)}"></video>`
                : message.mediaKind === 'voices'
                    ? `<audio controls src="media/${escapeHtml(message.mediaPath)}"></audio>`
                    : message.mediaKind === 'emojis'
                        ? `<img class="emoji" src="media/${escapeHtml(message.mediaPath)}" alt="表情">`
                        : `<a href="media/${escapeHtml(message.mediaPath)}" target="_blank" rel="noopener">打开${escapeHtml(message.mediaLabel || '附件')}</a>`
        : '';
    const content = escapeHtml(message.content);
    const avatar = escapeHtml((message.sender || '?').slice(0, 1));
    const status = message.isSend ? '<span class="status">已发送</span>' : '';
    return `<div class="msg ${message.isSend ? 'self' : ''}" data-type="${message.localType}"><div class="avatar">${avatar}</div><div class="content"><div class="meta">${escapeHtml(message.time)} · ${escapeHtml(message.sender)} ${status}</div><div class="body" data-raw="${content}">${mediaHtml || content}</div></div></div>`;
}
function writeSessionHtml(sessionId, messages, outDir) {
    const safeName = sessionId.replace(/[^a-zA-Z0-9_-]/g, '_') || 'session';
    const htmlPath = (0, node_path_1.join)(outDir, `${safeName}.html`);
    const title = `聊天记录 - ${escapeHtml(sessionId)}`;
    const grouped = new Map();
    for (const message of messages) {
        const day = message.time.split(' ')[0] || '未知日期';
        const list = grouped.get(day) || [];
        list.push(message);
        grouped.set(day, list);
    }
    const groupedHtml = [...grouped.entries()]
        .map(([day, list]) => `<h2 class="day">${escapeHtml(day)}</h2>${list.map(renderMessageHtml).join('')}`)
        .join('');
    const typeOptions = [...new Set(messages.map((message) => message.localType))]
        .map((type) => `<option value="${type}">类型 ${type}</option>`)
        .join('');
    const senderOptions = [...new Set(messages.map((message) => message.sender))]
        .map((sender) => `<option value="${escapeHtml(sender)}">${escapeHtml(sender)}</option>`)
        .join('');
    const style = `
    :root { --bg:#f5f6f8; --card:#fff; --text:#222; --muted:#888; --accent:#2563eb; --border:#e5e7eb; }
    body.dark { --bg:#111; --card:#1c1c1e; --text:#eee; --muted:#999; --border:#333; }
    body { font-family: "Microsoft YaHei", sans-serif; max-width: 900px; margin: 0 auto; padding: 24px; background: var(--bg); color: var(--text); }
    h1 { font-size: 20px; }
    .day { margin: 18px 0 6px; color: var(--muted); font-size: 13px; }
    .controls { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 14px; }
    input, select, button { padding: 8px 10px; border: 1px solid var(--border); border-radius: 8px; background: var(--card); color: var(--text); }
    input { flex: 1; min-width: 220px; }
    .msg { display: flex; gap: 10px; background: var(--card); border-radius: 10px; padding: 10px 14px; margin: 8px 0; box-shadow: 0 1px 3px rgba(0,0,0,.08); }
    .msg.self { flex-direction: row-reverse; }
    .avatar { width: 36px; height: 36px; border-radius: 50%; background: var(--accent); color: #fff; display: flex; align-items: center; justify-content: center; font-weight: bold; flex-shrink: 0; }
    .content { min-width: 0; flex: 1; }
    .meta { font-size: 12px; color: var(--muted); margin-bottom: 4px; }
    .status { margin-left: 6px; color: #16a34a; }
    .body { font-size: 15px; line-height: 1.6; word-break: break-word; white-space: pre-wrap; }
    img { max-width: 100%; max-height: 420px; border-radius: 6px; }
    video { max-width: 100%; max-height: 420px; border-radius: 6px; }
    img.emoji { width: 72px; height: 72px; }
    mark { background: #fef08a; }
  `;
    const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>${style}</style></head><body><h1>${title}</h1><p>共 ${messages.length} 条消息</p><div class="controls"><input id="q" placeholder="搜索消息..." autocomplete="off"><select id="type"><option value="">全部类型</option>${typeOptions}</select><select id="sender"><option value="">全部发送者</option>${senderOptions}</select><button id="theme">主题</button></div><div id="list">${groupedHtml}</div><script>
  const esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
  function apply(){const k=$('#q').value.trim();const t=$('#type').value;const s=$('#sender').value;document.querySelectorAll('.msg').forEach(m=>{const b=m.querySelector('.body');const raw=b.dataset.raw||b.textContent;let show=(!t||m.dataset.type===t)&&(!s||m.textContent.includes(s));if(k){const key=esc(k);b.innerHTML=esc(raw).split(key).join('<mark>'+key+'</mark>');}else{b.innerHTML=esc(raw);}m.style.display=show?'':'none';});}
  $('#q').addEventListener('input',apply);$('#type').addEventListener('change',apply);$('#sender').addEventListener('change',apply);$('#theme').onclick=()=>document.body.classList.toggle('dark');
  </script></body></html>`;
    (0, node_fs_1.writeFileSync)(htmlPath, html, 'utf8');
    return htmlPath;
}
function writeExportIndexHtml(outDir, sessions) {
    const indexPath = (0, node_path_1.join)(outDir, 'index.html');
    const rows = sessions
        .map((session) => `<tr><td>${escapeHtml(session.name)}</td><td>${session.messages}</td><td><a href="${escapeHtml(session.file)}">打开</a></td></tr>`)
        .join('');
    const style = `body{font-family:"Microsoft YaHei",sans-serif;max-width:960px;margin:0 auto;padding:24px;background:#f5f6f8}table{width:100%;border-collapse:collapse;background:#fff}th,td{padding:8px 12px;border-bottom:1px solid #eee;text-align:left}`;
    const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>微信数据导出</title><style>${style}</style></head><body><h1>微信数据导出</h1><p>共 ${sessions.length} 个会话</p><table><thead><tr><th>会话</th><th>消息数</th><th>聊天记录</th></tr></thead><tbody>${rows}</tbody></table></body></html>`;
    (0, node_fs_1.writeFileSync)(indexPath, html, 'utf8');
    return indexPath;
}
async function exportSessionHtml(options, sessionId, outDir, limit = 1000) {
    return (0, dbSession_1.withState)(options, async (state) => {
        (0, node_fs_1.mkdirSync)(outDir, { recursive: true });
        const messages = collectMessages(state, sessionId, limit);
        if (!messages.length)
            throw new Error(`该会话没有消息：${sessionId}`);
        const mediaCount = await exportMediaForMessages(state, messages, (0, node_path_1.join)(outDir, 'media'));
        if (mediaCount > 0)
            console.log((0, ui_1.paint)(`已导出 ${mediaCount} 个媒体文件`, ui_1.colors.green));
        const htmlPath = writeSessionHtml(sessionId, messages, outDir);
        console.log((0, ui_1.paint)(`已导出 HTML 聊天记录 -> ${htmlPath}`, ui_1.colors.green));
        return htmlPath;
    });
}
/**
 * Export only the voice messages of one session and return the WAV paths.
 * `transcribe` needs the audio but not the images/videos a full HTML export
 * would also write.
 */
async function exportVoiceFiles(options, sessionId, outDir, limit = 1000) {
    return (0, dbSession_1.withState)(options, async (state) => {
        const messages = collectMessages(state, sessionId, limit);
        if (!messages.length)
            return [];
        const mediaDir = (0, node_path_1.join)(outDir, 'media');
        await exportVoiceForMessages(state, messages, mediaDir);
        return messages
            .filter((message) => message.mediaKind === 'voices' && message.mediaPath)
            .map((message) => (0, node_path_1.join)(mediaDir, message.mediaPath));
    });
}
function loadSnsRows(state) {
    const sourceDb = (0, dbSession_1.findSnsDb)(state);
    if (!sourceDb)
        throw new Error('未找到 sns.db');
    return (0, dbSession_1.withPlainDb)(state, sourceDb, (db) => {
        const table = (0, dbSession_1.queryRows)(db, "SELECT name FROM sqlite_master WHERE type='table' AND lower(name) = 'snstimeline'")[0];
        if (!table)
            throw new Error('sns.db 中没有 SnsTimeLine 表');
        const tableName = String(table.name);
        const columns = (0, dbSession_1.tableColumns)(db, tableName);
        const orderColumn = (0, dbSession_1.pickColumn)(columns, ['tid']);
        return (0, dbSession_1.queryRows)(db, `SELECT ${(0, dbSession_1.selectList)([
            { alias: 'tid', column: (0, dbSession_1.pickColumn)(columns, ['tid']) },
            { alias: 'user_name', column: (0, dbSession_1.pickColumn)(columns, ['user_name', 'username']) },
            { alias: 'content', column: (0, dbSession_1.pickColumn)(columns, ['content']) }
        ])} FROM ${(0, dbSession_1.quoteIdentifier)(tableName)}${orderColumn ? ` ORDER BY ${(0, dbSession_1.quoteIdentifier)(orderColumn)}` : ''}`);
    });
}
async function writeExport(rows, outputPath) {
    (0, node_fs_1.mkdirSync)((0, node_path_1.dirname)(outputPath), { recursive: true });
    await (0, exportFormat_1.writeRowsFile)(rows, outputPath);
    console.log((0, ui_1.paint)(`已导出 ${rows.length} 行 -> ${outputPath}`, ui_1.colors.green));
}
function defaultExportDir() {
    return (0, node_path_1.join)(process.cwd(), 'wx-decode-export');
}
function normalizeFormat(value) {
    const format = String(value || 'csv').toLowerCase();
    if (format === 'json' || format === 'xlsx')
        return format;
    return 'csv';
}
async function handleExport(state, args) {
    const kind = String(args[0] || '').toLowerCase();
    if (kind === 'contacts') {
        const rows = (0, dbSession_1.withContactDb)(state, (db) => contactSelectRows(db));
        await writeExport(rows, args[1] || (0, node_path_1.join)(defaultExportDir(), 'contacts.csv'));
    }
    else if (kind === 'sessions') {
        await writeExport(sessionDisplayRows(state), args[1] || (0, node_path_1.join)(defaultExportDir(), 'sessions.csv'));
    }
    else if (kind === 'sns') {
        await writeExport(loadSnsRows(state), args[1] || (0, node_path_1.join)(defaultExportDir(), 'sns.csv'));
    }
    else if (kind === 'favorite' || kind === 'favorites') {
        const sourceDb = (0, dbSession_1.findFavoriteDb)(state);
        if (!sourceDb)
            throw new Error('未找到 favorite.db');
        const rows = (0, dbSession_1.withPlainDb)(state, sourceDb, (db) => {
            const table = (0, dbSession_1.queryRows)(db, "SELECT name FROM sqlite_master WHERE type='table' AND lower(name) = 'fav_db_item'")[0];
            if (!table)
                throw new Error('favorite.db 中没有 fav_db_item 表');
            const tableName = String(table.name);
            const columns = (0, dbSession_1.tableColumns)(db, tableName);
            const orderColumn = (0, dbSession_1.pickColumn)(columns, ['update_time', 'updateTime']);
            return (0, dbSession_1.queryRows)(db, `SELECT ${(0, dbSession_1.selectList)([
                { alias: 'local_id', column: (0, dbSession_1.pickColumn)(columns, ['local_id', 'localId']) },
                { alias: 'server_id', column: (0, dbSession_1.pickColumn)(columns, ['server_id', 'serverId']) },
                { alias: 'type', column: (0, dbSession_1.pickColumn)(columns, ['type']) },
                { alias: 'update_time', column: (0, dbSession_1.pickColumn)(columns, ['update_time', 'updateTime']) },
                { alias: 'content', column: (0, dbSession_1.pickColumn)(columns, ['content']) }
            ])} FROM ${(0, dbSession_1.quoteIdentifier)(tableName)}${orderColumn ? ` ORDER BY ${(0, dbSession_1.quoteIdentifier)(orderColumn)}` : ''}`);
        });
        await writeExport(rows, args[1] || (0, node_path_1.join)(defaultExportDir(), 'favorites.csv'));
    }
    else if (kind === 'messages') {
        const sessionId = args[1];
        if (!sessionId)
            throw new Error('用法：export messages <sessionId> [output] [limit]');
        let output = args[2] || (0, node_path_1.join)(defaultExportDir(), `messages-${sessionId.replace(/[^a-zA-Z0-9_-]/g, '_')}.csv`);
        let limit = 1000;
        if (args[2] && /^\d+$/.test(args[2])) {
            limit = Number(args[2]);
            output = args[3] || (0, node_path_1.join)(defaultExportDir(), `messages-${sessionId.replace(/[^a-zA-Z0-9_-]/g, '_')}.csv`);
        }
        else if (args[3] && /^\d+$/.test(args[3])) {
            limit = Number(args[3]);
        }
        const messages = collectMessages(state, sessionId, limit);
        const mediaCount = await exportMediaForMessages(state, messages, (0, node_path_1.join)((0, node_path_1.dirname)(output), 'media'));
        if (mediaCount > 0)
            console.log((0, ui_1.paint)(`已导出 ${mediaCount} 个媒体文件`, ui_1.colors.green));
        const rows = messages.map((message) => ({
            time: message.time,
            sender: message.sender,
            localType: message.localType,
            content: message.content,
            media: message.mediaPath || ''
        }));
        await writeExport(rows, output);
    }
    else if (kind === 'html') {
        const sessionId = args[1];
        if (!sessionId)
            throw new Error('用法：export html <sessionId> <输出目录> [limit]');
        const outDir = args[2] || (0, node_path_1.join)(defaultExportDir(), 'html');
        const limit = Number(args[3]) || 1000;
        await exportSessionHtml({
            dbStoragePath: state.dbStoragePath,
            keyHex: state.keyHex,
            myWxid: state.myWxid,
            xorKey: state.xorKey,
            aesKey: state.aesKey
        }, sessionId, outDir, limit);
    }
    else if (kind === 'all') {
        const outDir = args[1] || defaultExportDir();
        let format = 'csv';
        let limit = 1000;
        const formatArg = args[2] || 'csv';
        if (/^\d+$/.test(formatArg)) {
            limit = Number(formatArg);
        }
        else {
            format = normalizeFormat(formatArg);
            if (args[3] && /^\d+$/.test(args[3]))
                limit = Number(args[3]);
        }
        const resolvedFormat = normalizeFormat(format);
        await handleExport(state, ['contacts', (0, node_path_1.join)(outDir, `contacts.${resolvedFormat}`)]);
        await handleExport(state, ['sessions', (0, node_path_1.join)(outDir, `sessions.${resolvedFormat}`)]);
        const sessionRows = (0, dbSession_1.readSessionRows)(state);
        if (sessionRows.length) {
            const messageDir = (0, node_path_1.join)(outDir, 'messages');
            (0, node_fs_1.mkdirSync)(messageDir, { recursive: true });
            const summaries = [];
            let processed = 0;
            for (const sessionRow of sessionRows) {
                processed += 1;
                state.onProgress?.(`[${processed}/${sessionRows.length}] ${sessionRow.username}`);
                const sessionId = sessionRow.username;
                if (!sessionId)
                    continue;
                // Collected per session so a full export never holds every chat in memory.
                const messages = collectMessages(state, sessionId, limit);
                if (!messages.length)
                    continue;
                const safeName = sessionId.replace(/[^a-zA-Z0-9_-]/g, '_');
                const sessionDir = (0, node_path_1.join)(messageDir, safeName);
                (0, node_fs_1.mkdirSync)(sessionDir, { recursive: true });
                const mediaCount = await exportMediaForMessages(state, messages, (0, node_path_1.join)(sessionDir, 'media'));
                if (mediaCount > 0)
                    console.log((0, ui_1.paint)(`会话 ${sessionId}：已导出 ${mediaCount} 个媒体文件`, ui_1.colors.green));
                const rows = messages.map((message) => ({
                    time: message.time,
                    sender: message.sender,
                    localType: message.localType,
                    content: message.content,
                    media: message.mediaPath || ''
                }));
                await writeExport(rows, (0, node_path_1.join)(sessionDir, `messages.${resolvedFormat}`));
                writeSessionHtml(sessionId, messages, sessionDir);
                summaries.push({ name: sessionId, file: `${safeName}/${safeName}.html`, messages: messages.length });
            }
            if (summaries.length)
                writeExportIndexHtml(outDir, summaries);
        }
        state.onProgress?.('standalone media...');
        const standaloneCount = exportStandaloneMedia(state, (0, node_path_1.join)(outDir, 'media'));
        if (standaloneCount > 0)
            console.log((0, ui_1.paint)(`已导出 ${standaloneCount} 个独立媒体文件`, ui_1.colors.green));
        console.log((0, ui_1.paint)(`导出完成 -> ${outDir}`, ui_1.colors.green));
    }
    else {
        throw new Error('用法：export contacts|sessions|messages <sessionId>|all [output]');
    }
}
function handleBackup(state, outDir) {
    const files = (0, dbSession_1.listAllDbFiles)(state.dbStoragePath);
    if (!files.length)
        throw new Error('未找到数据库文件');
    (0, node_fs_1.mkdirSync)(outDir, { recursive: true });
    let count = 0;
    let failed = 0;
    for (const sourceDb of files) {
        const label = (0, dbSession_1.dbLabel)(state.dbStoragePath, sourceDb);
        try {
            const plainPath = (0, dbSession_1.ensureDecrypted)(state, sourceDb);
            const target = (0, node_path_1.join)(outDir, label);
            (0, node_fs_1.mkdirSync)((0, node_path_1.dirname)(target), { recursive: true });
            (0, node_fs_1.copyFileSync)(plainPath, target);
            count += 1;
        }
        catch (error) {
            failed += 1;
            console.error((0, ui_1.paint)(`备份失败：${label} - ${error instanceof Error ? error.message : String(error)}`, ui_1.colors.red));
        }
    }
    console.log((0, ui_1.paint)(`已备份 ${count} 个解密数据库 -> ${outDir}`, ui_1.colors.green));
    if (failed)
        console.error((0, ui_1.paint)(`${failed} 个数据库备份失败`, ui_1.colors.red));
}
function likePattern(keyword) {
    return `%${keyword.replace(/%/g, '\\%').replace(/_/g, '\\_')}%`;
}
/**
 * Hit rows for one FTS content table. The FTS5 index is used when its tokenizer
 * is `trigram`, which gives true substring semantics; otherwise a LIKE scan
 * over the content table is the only way to keep substring matching correct.
 */
function searchFtsTable(db, contentTable, keyword, limit) {
    const ftsName = contentTable.replace(/_content$/, '');
    const ddl = String((0, dbSession_1.queryRows)(db, `SELECT sql FROM sqlite_master WHERE name = ${(0, dbSession_1.sqlString)(ftsName)}`)[0]?.sql || '');
    const columns = 'c0, c3, c4, c5, c6';
    if (/trigram/i.test(ddl) && keyword.length >= 3) {
        try {
            return (0, dbSession_1.queryRows)(db, `SELECT ${columns} FROM ${(0, dbSession_1.quoteIdentifier)(ftsName)}
         WHERE ${(0, dbSession_1.quoteIdentifier)(ftsName)} MATCH ${(0, dbSession_1.sqlString)(`"${keyword.replace(/"/g, '""')}"`)}
         ORDER BY c6 DESC LIMIT ${Math.max(1, limit)}`);
        }
        catch {
            // fall through to the LIKE scan
        }
    }
    return (0, dbSession_1.queryRows)(db, `SELECT ${columns} FROM ${(0, dbSession_1.quoteIdentifier)(contentTable)}
     WHERE c0 LIKE ${(0, dbSession_1.sqlString)(likePattern(keyword))} ESCAPE '\\'
     ORDER BY c6 DESC LIMIT ${Math.max(1, limit)}`);
}
function searchFtsRowsData(state, keyword, limit) {
    const sourceDb = (0, dbSession_1.findFtsDb)(state);
    if (!sourceDb)
        return [];
    const contactMap = (0, dbSession_1.loadContactNameMap)(state);
    return (0, dbSession_1.withPlainDb)(state, sourceDb, (db) => {
        const rows = [];
        const idToName = new Map();
        for (const row of (0, dbSession_1.queryRows)(db, 'SELECT rowid, username FROM name2id')) {
            idToName.set(Number(row.rowid), String(row.username || ''));
        }
        const contentTables = (0, dbSession_1.queryRows)(db, "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'message_fts_v4_%_content'");
        for (const tableRow of contentTables) {
            const hits = searchFtsTable(db, String(tableRow.name), keyword, limit);
            for (const hit of hits.reverse()) {
                const rawSession = idToName.get(Number(hit.c4 || 0)) || '';
                const rawSender = idToName.get(Number(hit.c5 || 0)) || '';
                const displaySession = contactMap.get(rawSession) || rawSession || `会话 ${String(hit.c4 || '')}`;
                const sender = contactMap.get(rawSender) || rawSender || '未知';
                rows.push({
                    time: Number(hit.c6 || 0),
                    sessionId: displaySession,
                    sessionIdRaw: rawSession,
                    sessionTitle: contactMap.get(rawSession) || rawSession || displaySession,
                    sender,
                    content: String(hit.c0 || '')
                });
            }
        }
        return rows;
    });
}
function handleSearch(state, args) {
    const kind = String(args[0] || '').toLowerCase();
    const keyword = String(args[1] || '').trim();
    if (!keyword)
        throw new Error('用法：search contacts|sessions|messages <关键词>');
    const pattern = `%${keyword.replace(/%/g, '\\%').replace(/_/g, '\\_')}%`;
    if (kind === 'contacts') {
        const rows = (0, dbSession_1.withContactDb)(state, (db) => {
            const tableName = (0, dbSession_1.resolveContactTableName)(db);
            if (!tableName)
                return [];
            const columns = (0, dbSession_1.contactColumns)(db, tableName);
            if (!columns.username)
                return [];
            const searchable = [columns.username, columns.alias, columns.nick, columns.remark].filter((column) => Boolean(column));
            const where = searchable
                .map((column) => `${(0, dbSession_1.quoteIdentifier)(column)} LIKE ${(0, dbSession_1.sqlString)(pattern)} ESCAPE '\\'`)
                .join(' OR ');
            return (0, dbSession_1.queryRows)(db, `SELECT ${(0, dbSession_1.selectList)([
                { alias: 'username', column: columns.username },
                { alias: 'alias', column: columns.alias },
                { alias: 'nick_name', column: columns.nick },
                { alias: 'remark', column: columns.remark }
            ])} FROM ${(0, dbSession_1.quoteIdentifier)(tableName)} WHERE ${where} LIMIT 100`);
        });
        (0, dbSession_1.renderTable)(rowColumns(rows), rows);
    }
    else if (kind === 'sessions') {
        const rows = sessionDisplayRows(state, 500);
        const displayRows = rows
            .map((row) => ({
            显示名: String(row.显示名),
            会话: String(row.会话),
            摘要: String(row.摘要),
            最后时间: String(row.最后时间)
        }))
            .filter((row) => {
            const haystack = `${row.显示名} ${row.会话} ${row.摘要} ${row.最后时间}`.toLowerCase();
            return haystack.includes(keyword.toLowerCase());
        })
            .slice(0, 100);
        (0, dbSession_1.renderTable)(rowColumns(displayRows), displayRows);
    }
    else if (kind === 'messages') {
        const limit = Math.min(Number(args[2]) || 50, 200);
        const ftsRows = searchFtsRowsData(state, keyword, limit);
        for (const row of ftsRows) {
            const timeText = Number(row.time || 0) > 0 ? new Date(Number(row.time) * 1000).toLocaleString('zh-CN', { hour12: false }) : '--';
            console.log(`${(0, ui_1.paint)(timeText, ui_1.colors.dim)} [${(0, ui_1.paint)(String(row.sessionId), ui_1.colors.cyan)}] ${(0, ui_1.paint)(String(row.sender), ui_1.colors.green)}: ${String(row.content || '')}`);
        }
        if (ftsRows.length > 0)
            return;
        let found = 0;
        const index = messageIndexFor(state);
        for (const [sourceDb, tableNames] of index.byDatabase) {
            (0, dbSession_1.withPlainDb)(state, sourceDb, (db) => {
                for (const tableName of tableNames) {
                    const rows = (0, dbSession_1.queryRows)(db, `SELECT m.rowid, m.local_type, m.create_time, n.user_name AS sender_username,
                    m.message_content, m.compress_content
             FROM ${(0, dbSession_1.quoteIdentifier)(tableName)} m LEFT JOIN Name2Id n ON m.real_sender_id = n.rowid
             WHERE m.message_content LIKE ${(0, dbSession_1.sqlString)(pattern)} ESCAPE '\\'
                OR m.compress_content LIKE ${(0, dbSession_1.sqlString)(pattern)} ESCAPE '\\'
             ORDER BY m.rowid DESC LIMIT ${limit}`);
                    for (const row of rows.reverse()) {
                        found += 1;
                        const time = Number(row.create_time || 0);
                        const timeText = time > 0 ? new Date(time * 1000).toLocaleString('zh-CN', { hour12: false }) : '--';
                        const sender = String(row.sender_username || '未知');
                        const content = (0, watch_1.formatMessageContent)(row.message_content, row.compress_content, Number(row.local_type || 0));
                        console.log(`${(0, ui_1.paint)(timeText, ui_1.colors.dim)} ${(0, ui_1.paint)(sender, ui_1.colors.green)}: ${content}`);
                    }
                }
            });
        }
        if (!found)
            console.log((0, ui_1.paint)('没有匹配的消息', ui_1.colors.yellow));
    }
    else {
        throw new Error('用法：search contacts|sessions|messages <关键词>');
    }
}
/**
 * Aggregate message statistics purely in SQL (COUNT / GROUP BY local_type per
 * message table). Unlike loadAllMessages this never decodes message content,
 * so it stays cheap even on very large chat histories.
 */
function loadStatsDataCore(state) {
    const stats = { total: 0, sessionCount: 0, typeCounts: new Map(), topSessions: [] };
    const index = messageIndexFor(state);
    for (const [sourceDb, tableNames] of index.byDatabase) {
        (0, dbSession_1.withPlainDb)(state, sourceDb, (db) => {
            const context = messageContextFor(state, index, sourceDb, db);
            for (const tableName of tableNames) {
                const tableHash = /^msg_([0-9a-f]{32})$/i.exec(tableName)?.[1]?.toLowerCase() || '';
                const sessionId = context.hashToSession.get(tableHash) || `会话 ${tableHash.slice(0, 8)}`;
                const typeRows = (0, dbSession_1.queryRows)(db, `SELECT local_type AS t, COUNT(*) AS c FROM ${(0, dbSession_1.quoteIdentifier)(tableName)} GROUP BY local_type`);
                let count = 0;
                for (const row of typeRows) {
                    const type = Number(row.t || 0);
                    const rowCount = Number(row.c || 0);
                    count += rowCount;
                    stats.typeCounts.set(type, (stats.typeCounts.get(type) || 0) + rowCount);
                }
                stats.total += count;
                stats.topSessions.push({ sessionId, count });
            }
        });
    }
    stats.sessionCount = stats.topSessions.length;
    stats.topSessions.sort((a, b) => b.count - a.count);
    return stats;
}
function handleStats(state) {
    let sessionCount = 0;
    if ((0, dbSession_1.findSessionDb)(state)) {
        sessionCount = (0, dbSession_1.withSessionDb)(state, (db, tableName) => {
            const row = (0, dbSession_1.queryRows)(db, `SELECT COUNT(*) AS c FROM ${(0, dbSession_1.quoteIdentifier)(tableName)}`)[0];
            return row ? Number(row.c || 0) : 0;
        });
    }
    const stats = loadStatsDataCore(state);
    console.log(`\n${(0, ui_1.paint)('聊天统计', ui_1.colors.cyan, true)}`);
    (0, ui_1.printDivider)();
    console.log(`  总消息数：${(0, ui_1.paint)(String(stats.total), ui_1.colors.green, true)}`);
    console.log(`  会话数：${(0, ui_1.paint)(String(sessionCount), ui_1.colors.green, true)}`);
    console.log(`  消息类型：${[...stats.typeCounts.entries()].map(([type, count]) => `${(0, watch_1.getMessageTypeLabel)(type)}=${count}`).join('，') || '无'}`);
    (0, ui_1.printDivider)();
    (0, dbSession_1.renderTable)(['会话', '消息数'], stats.topSessions.slice(0, 10).map((item) => ({ 会话: item.sessionId, 消息数: item.count })));
}
function splitArgs(line) {
    const result = [];
    let current = '';
    let inQuote = false;
    for (const char of line) {
        if (char === '"') {
            inQuote = !inQuote;
        }
        else if (char === ' ' && !inQuote) {
            if (current)
                result.push(current);
            current = '';
        }
        else {
            current += char;
        }
    }
    if (current)
        result.push(current);
    return result;
}
async function handleCommand(state, rawLine) {
    const line = rawLine.trim();
    if (!line)
        return;
    const parts = splitArgs(line);
    const [rawCommand = '', ...args] = parts;
    const command = rawCommand.toLowerCase();
    try {
        if (command === 'help' || command === '?') {
            (0, dbSession_1.printHelp)();
        }
        else if (command === 'dbs' || command === 'databases') {
            (0, dbSession_1.printDbs)(state);
        }
        else if (command === 'open' || command === 'use' || command === 'switch') {
            if (!args[0])
                throw new Error('用法：open <序号或库名>');
            const sourceDb = (0, dbSession_1.resolveDbFile)(state, args[0]);
            if (!sourceDb)
                throw new Error(`database not found: ${args[0]}`);
            (0, dbSession_1.openDb)(state, sourceDb);
            console.log((0, ui_1.paint)(`opened: ${state.currentLabel}`, ui_1.colors.green));
        }
        else if (command === 'tables') {
            const db = (0, dbSession_1.requireCurrent)(state);
            const rows = (0, dbSession_1.queryRows)(db, "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name");
            (0, dbSession_1.renderTable)(['name'], rows);
        }
        else if (command === 'schema') {
            const db = (0, dbSession_1.requireCurrent)(state);
            if (!args[0])
                throw new Error('用法：schema <表名>');
            const rows = (0, dbSession_1.queryRows)(db, `PRAGMA table_info("${args[0].replace(/"/g, '""')}")`);
            (0, dbSession_1.renderTable)(rowColumns(rows, ['cid', 'name', 'type', 'notnull', 'dflt_value', 'pk']), rows);
        }
        else if (command === 'query') {
            const db = (0, dbSession_1.requireCurrent)(state);
            const sql = args.join(' ').trim();
            if (!sql)
                throw new Error('用法：query <SQL>');
            const rows = (0, dbSession_1.queryRows)(db, sql);
            const columns = rowColumns(rows);
            (0, dbSession_1.renderTable)(columns, rows);
        }
        else if (command === 'contacts') {
            handleContacts(state, Number(args[0]) || 100);
        }
        else if (command === 'contact') {
            if (!args[0])
                throw new Error('用法：contact <username>');
            handleContactDetail(state, args[0]);
        }
        else if (command === 'sessions') {
            handleSessions(state, Number(args[0]) || 50);
        }
        else if (command === 'session') {
            if (!args[0])
                throw new Error('用法：session <username>');
            handleSessionDetail(state, args[0]);
        }
        else if (command === 'messages' || command === 'msg') {
            if (!args[0])
                throw new Error('用法：messages <sessionId> [limit]');
            handleMessages(state, args[0], Number(args[1]) || 20);
        }
        else if (command === 'search') {
            handleSearch(state, args);
        }
        else if (command === 'stats') {
            handleStats(state);
        }
        else if (command === 'export') {
            await handleExport(state, args);
        }
        else if (command === 'backup') {
            if (!args[0])
                throw new Error('用法：backup <输出目录>');
            handleBackup(state, args[0]);
        }
        else {
            console.log((0, ui_1.paint)(`unknown command: ${command}`, ui_1.colors.red));
            console.log((0, ui_1.paint)('输入 help 查看可用命令', ui_1.colors.dim));
        }
    }
    catch (error) {
        console.error((0, ui_1.paint)(`错误：${error instanceof Error ? error.message : String(error)}`, ui_1.colors.red));
    }
}
async function exportContactsData(options, outputPath) {
    await (0, dbSession_1.withState)(options, (state) => handleExport(state, ['contacts', outputPath]));
}
async function exportSessionsData(options, outputPath) {
    await (0, dbSession_1.withState)(options, (state) => handleExport(state, ['sessions', outputPath]));
}
async function exportMessagesData(options, sessionId, outputPath, limit = 1000) {
    await (0, dbSession_1.withState)(options, (state) => handleExport(state, ['messages', sessionId, outputPath, String(limit)]));
}
async function exportAllData(options, outDir, format = 'csv', limit = 1000) {
    await (0, dbSession_1.withState)(options, (state) => handleExport(state, ['all', outDir, format, String(limit)]));
}
async function exportSnsData(options, outputPath) {
    await (0, dbSession_1.withState)(options, (state) => handleExport(state, ['sns', outputPath]));
}
/**
 * Moments (Sns) media cache dirs under an account dir, e.g. cache/<YYYY-MM>/Sns/Img.
 * Scans every month subdir instead of hard-coding calendar months, newest first;
 * also accepts a top-level cache/Sns/<kind> layout for newer WeChat versions.
 */
function collectSnsCacheDirs(accountDir, kind) {
    const cacheRoot = (0, node_path_1.join)(accountDir, 'cache');
    const dirs = [];
    const direct = (0, node_path_1.join)(cacheRoot, 'Sns', kind);
    if ((0, node_fs_1.existsSync)(direct))
        dirs.push(direct);
    let entries = [];
    try {
        entries = (0, node_fs_1.readdirSync)(cacheRoot);
    }
    catch {
        return dirs;
    }
    const months = entries
        .filter((name) => /^\d{4}-\d{2}$/.test(name))
        .sort()
        .reverse();
    for (const month of months) {
        const dir = (0, node_path_1.join)(cacheRoot, month, 'Sns', kind);
        if ((0, node_fs_1.existsSync)(dir))
            dirs.push(dir);
    }
    return dirs;
}
async function exportSnsHtml(options, outDir) {
    return (0, dbSession_1.withState)(options, (state) => {
        (0, node_fs_1.mkdirSync)(outDir, { recursive: true });
        const rows = loadSnsRows(state);
        const accountDir = (0, node_path_1.dirname)(state.dbStoragePath);
        const collectMedia = (kind, predicate) => {
            const files = [];
            for (const dir of collectSnsCacheDirs(accountDir, kind)) {
                if ((0, node_fs_1.existsSync)(dir))
                    files.push(...(0, fsUtils_1.walkFiles)(dir, predicate));
            }
            return files;
        };
        const copyRoot = (files, kind) => {
            const relPaths = [];
            for (const file of files) {
                const rel = `${kind}/${(0, node_path_1.basename)(file)}`;
                const target = (0, node_path_1.join)(outDir, 'media', rel);
                (0, node_fs_1.mkdirSync)((0, node_path_1.dirname)(target), { recursive: true });
                if (!(0, node_fs_1.existsSync)(target))
                    (0, node_fs_1.copyFileSync)(file, target);
                relPaths.push(`media/${rel}`);
            }
            return relPaths;
        };
        const images = copyRoot(collectMedia('Img', () => true), 'sns_images');
        const videos = copyRoot(collectMedia('Video', (name) => name.toLowerCase().endsWith('.mp4')), 'sns_videos');
        // WeChat names Moments cache files after a hash that also appears in the
        // post XML, so most posts can point at their own media. Anything that
        // cannot be matched still shows up in the gallery, so no copied file is
        // silently invisible in the report.
        const mediaByHash = new Map();
        for (const rel of [...images, ...videos]) {
            const hash = /[0-9a-f]{16,}/i.exec((0, node_path_1.basename)(rel))?.[0];
            if (hash)
                mediaByHash.set(hash.toLowerCase(), rel);
        }
        const mediaForPost = (content) => {
            const found = new Set();
            for (const match of content.matchAll(/[0-9a-f]{16,}/gi)) {
                const rel = mediaByHash.get(match[0].toLowerCase());
                if (rel)
                    found.add(rel);
            }
            return [...found];
        };
        const renderMedia = (rel) => rel.toLowerCase().endsWith('.mp4')
            ? `<video controls src="${escapeHtml(rel)}"></video>`
            : `<img loading="lazy" src="${escapeHtml(rel)}" alt="">`;
        const posts = rows
            .map((row) => {
            const content = String(row.content || '');
            const desc = /<contentDesc>([\s\S]*?)<\/contentDesc>/i.exec(content)?.[1] || content.slice(0, 200);
            const media = mediaForPost(content).map(renderMedia).join('');
            return `<div class="post"><div class="meta">${escapeHtml(String(row.user_name || ''))} · ${escapeHtml(String(row.tid || ''))}</div><div class="body">${escapeHtml(desc)}</div><div class="media">${media}</div></div>`;
        })
            .join('');
        const gallery = [...images, ...videos].map(renderMedia).join('');
        const style = `body{font-family:"Microsoft YaHei",sans-serif;max-width:900px;margin:0 auto;padding:24px;background:#f5f6f8}.post{background:#fff;border-radius:10px;padding:12px 16px;margin:10px 0}.meta{color:#888;font-size:12px;margin-bottom:6px}.body{white-space:pre-wrap;line-height:1.6}.media img,.media video{max-width:100%;max-height:420px;border-radius:8px;margin:6px 6px 0 0;display:inline-block;vertical-align:top}`;
        const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>朋友圈</title><style>${style}</style></head><body><h1>朋友圈</h1><p>${rows.length} 条动态，${images.length} 张图片，${videos.length} 个视频</p>${posts}<h2>全部媒体</h2><div class="media">${gallery}</div></body></html>`;
        const htmlPath = (0, node_path_1.join)(outDir, 'sns.html');
        (0, node_fs_1.writeFileSync)(htmlPath, html, 'utf8');
        console.log((0, ui_1.paint)(`已导出朋友圈 HTML -> ${htmlPath}`, ui_1.colors.green));
        return htmlPath;
    });
}
async function exportFavoritesData(options, outputPath) {
    await (0, dbSession_1.withState)(options, (state) => handleExport(state, ['favorites', outputPath]));
}
async function backupData(options, outDir) {
    await (0, dbSession_1.withState)(options, (state) => handleBackup(state, outDir));
}
async function statsData(options) {
    await (0, dbSession_1.withState)(options, (state) => handleStats(state));
}
async function getContactsData(options) {
    return (0, dbSession_1.withState)(options, (state) => {
        const sourceDb = (0, dbSession_1.findContactDb)(state);
        if (!sourceDb)
            return [];
        // Resolved names before the row query: a chatroom whose own row has no
        // name can still carry one in the stranger table.
        const contactNames = (0, dbSession_1.loadContactMetaMap)(state);
        return (0, dbSession_1.withPlainDb)(state, sourceDb, (db) => {
            const tableName = (0, dbSession_1.resolveContactTableName)(db);
            if (!tableName)
                return [];
            const columns = (0, dbSession_1.contactColumns)(db, tableName);
            if (!columns.username)
                return [];
            const where = columns.deleteFlag ? `WHERE ${(0, dbSession_1.quoteIdentifier)(columns.deleteFlag)} = 0` : '';
            const orderBy = columns.nick ? (0, dbSession_1.quoteIdentifier)(columns.nick) : 'rowid';
            const rows = (0, dbSession_1.queryRows)(db, `SELECT ${(0, dbSession_1.selectList)([
                { alias: 'username', column: columns.username },
                { alias: 'alias', column: columns.alias },
                { alias: 'nick_name', column: columns.nick },
                { alias: 'remark', column: columns.remark },
                { alias: 'description', column: columns.description },
                { alias: 'local_type', column: columns.localType },
                { alias: 'type', column: columns.type },
                { alias: 'py_initial', column: columns.pyInitial },
                { alias: 'quan_pin', column: columns.pyFull }
            ])} FROM ${(0, dbSession_1.quoteIdentifier)(tableName)} ${where} ORDER BY ${orderBy}`);
            return rows.map((row) => {
                const username = String(row.username || '');
                const ownName = String(row.remark || row.nick_name || row.alias || '').trim();
                const fallbackName = contactNames.get(username)?.displayName ?? '';
                const displayName = ownName ||
                    (fallbackName && fallbackName !== username ? fallbackName : '') ||
                    username;
                const kind = (0, dbSession_1.classifySession)(username, {
                    username,
                    displayName,
                    localType: row.local_type === null || row.local_type === undefined ? undefined : Number(row.local_type),
                    type: row.type === null || row.type === undefined ? undefined : Number(row.type)
                });
                return {
                    username,
                    alias: row.alias,
                    nick_name: row.nick_name,
                    remark: row.remark,
                    description: row.description,
                    displayName,
                    py_initial: row.py_initial,
                    quan_pin: row.quan_pin,
                    avatarUrl: `/api/avatar?user=${encodeURIComponent(username)}`,
                    sessionType: kind,
                    typeLabel: dbSession_1.SESSION_TYPE_LABELS[kind]
                };
            });
        });
    });
}
async function getAvatarData(options, username) {
    return (0, dbSession_1.withState)(options, (state) => {
        const sourceDb = (0, dbSession_1.findHeadImageDb)(state);
        if (!sourceDb)
            return null;
        return (0, dbSession_1.withPlainDb)(state, sourceDb, (db) => {
            const table = (0, dbSession_1.queryRows)(db, "SELECT name FROM sqlite_master WHERE type='table' AND lower(name) = 'head_image'")[0];
            if (!table)
                return null;
            const tableName = String(table.name);
            const columns = (0, dbSession_1.tableColumns)(db, tableName);
            const usernameColumn = (0, dbSession_1.pickColumn)(columns, ['username', 'user_name']);
            const imageColumn = (0, dbSession_1.pickColumn)(columns, ['image_buffer', 'imageBuffer', 'image']);
            if (!usernameColumn || !imageColumn)
                return null;
            const row = (0, dbSession_1.queryRows)(db, `SELECT ${(0, dbSession_1.quoteIdentifier)(imageColumn)} AS image FROM ${(0, dbSession_1.quoteIdentifier)(tableName)} WHERE ${(0, dbSession_1.quoteIdentifier)(usernameColumn)} = ${(0, dbSession_1.sqlString)(username)} LIMIT 1`)[0];
            if (!row)
                return null;
            const raw = row.image;
            return raw instanceof Uint8Array ? Buffer.from(raw) : null;
        });
    });
}
async function getSessionsData(options) {
    return (0, dbSession_1.withState)(options, (state) => {
        const rows = (0, dbSession_1.readSessionRows)(state);
        if (!rows.length)
            return [];
        const contactMetaMap = (0, dbSession_1.loadContactMetaMap)(state);
        return rows.map((row) => {
            const username = row.username;
            const meta = contactMetaMap.get(username);
            const kind = (0, dbSession_1.classifySession)(username, meta);
            const displayName = username === 'brandsessionholder'
                ? '公众号'
                : username === 'brandservicesessionholder'
                    ? '订阅号消息'
                    : username === '@placeholder_foldgroup'
                        ? '折叠的聊天'
                        : meta?.displayName || username;
            return {
                显示名: displayName,
                会话: username,
                avatarUrl: `/api/avatar?user=${encodeURIComponent(username)}`,
                sessionType: kind,
                typeLabel: dbSession_1.SESSION_TYPE_LABELS[kind],
                memberCount: kind === 'group' ? (0, dbSession_1.getGroupMemberCount)(state, username) : null,
                未读: row.unread,
                摘要: row.summary,
                最后发送者: row.lastSender,
                最后时间: row.lastTimestamp
            };
        });
    });
}
async function getMessagesData(options, sessionId, limit = 200) {
    return (0, dbSession_1.withState)(options, (state) => {
        const messages = collectMessages(state, sessionId, limit);
        return messages.map((message) => ({
            time: message.time,
            sender: message.sender,
            senderRaw: message.senderRaw,
            localType: message.localType,
            typeLabel: (0, watch_1.getMessageTypeLabel)(message.localType),
            content: message.content,
            rawContent: message.rawContent || null,
            mediaPath: message.mediaPath || null,
            mediaKind: message.mediaKind || null,
            createTime: message.createTime,
            localId: message.localId,
            serverId: message.serverId,
            packedInfoBase64: message.packedInfo ? Buffer.from(message.packedInfo).toString('base64') : null,
            isSend: message.isSend
        }));
    });
}
async function getStatsData(options) {
    return (0, dbSession_1.withState)(options, (state) => {
        const stats = loadStatsDataCore(state);
        const typeCounts = {};
        // Labels come from the shared message-type table so the web client does not
        // need its own copy of the mapping.
        const typeLabels = {};
        for (const [type, count] of stats.typeCounts) {
            typeCounts[String(type)] = count;
            typeLabels[String(type)] = (0, watch_1.getMessageTypeLabel)(type);
        }
        return {
            total: stats.total,
            sessions: stats.sessionCount,
            typeCounts,
            typeLabels,
            topSessions: stats.topSessions.slice(0, 10)
        };
    });
}
async function searchMessagesData(options, keyword, limit = 50) {
    return (0, dbSession_1.withState)(options, (state) => searchFtsRowsData(state, keyword, limit));
}
async function runDbExplorer(options, rl) {
    const state = (0, dbSession_1.createState)(options);
    const ownsRl = !rl;
    const promptRl = rl || (0, promises_1.createInterface)({ input: node_process_1.stdin, output: node_process_1.stdout });
    try {
        console.log(`\n${(0, ui_1.paint)('数据库浏览器', ui_1.colors.cyan, true)}`);
        (0, ui_1.printDivider)();
        console.log(`${(0, ui_1.paint)('使用说明', ui_1.colors.dim)}：open 打开库，query 执行 SQL，help 查看全部命令`);
        (0, dbSession_1.printDbs)(state);
        while (true) {
            const line = await promptRl.question(`${(0, ui_1.paint)('explore>', ui_1.colors.cyan, true)} `);
            const trimmed = line.trim();
            if (trimmed === 'exit' || trimmed === 'quit')
                break;
            await handleCommand(state, line);
        }
    }
    finally {
        (0, dbSession_1.disposeState)(state);
        if (ownsRl)
            promptRl.close();
    }
}
