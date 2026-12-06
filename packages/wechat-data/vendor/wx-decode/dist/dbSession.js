"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SESSION_TYPE_LABELS = exports.sourceSignature = exports.quoteIdentifier = exports.md5 = exports.decryptSource = void 0;
exports.dbLabel = dbLabel;
exports.listAllDbFiles = listAllDbFiles;
exports.allDbFiles = allDbFiles;
exports.formatValue = formatValue;
exports.renderTable = renderTable;
exports.renderDetail = renderDetail;
exports.ensureDecrypted = ensureDecrypted;
exports.closeCurrent = closeCurrent;
exports.openDb = openDb;
exports.withPlainDb = withPlainDb;
exports.resolveDbFile = resolveDbFile;
exports.findDbBySuffix = findDbBySuffix;
exports.findContactDb = findContactDb;
exports.findSessionDb = findSessionDb;
exports.findSnsDb = findSnsDb;
exports.findFavoriteDb = findFavoriteDb;
exports.findHardlinkDb = findHardlinkDb;
exports.findHeadImageDb = findHeadImageDb;
exports.findFtsDb = findFtsDb;
exports.withContactDb = withContactDb;
exports.withSessionDb = withSessionDb;
exports.tableColumns = tableColumns;
exports.firstColumn = firstColumn;
exports.pickColumn = pickColumn;
exports.selectList = selectList;
exports.contactColumns = contactColumns;
exports.resolveSessionTableName = resolveSessionTableName;
exports.resolveContactTableName = resolveContactTableName;
exports.loadContactMetaMap = loadContactMetaMap;
exports.loadContactNameMap = loadContactNameMap;
exports.readSessionRows = readSessionRows;
exports.classifySession = classifySession;
exports.getGroupMemberCount = getGroupMemberCount;
exports.printDbs = printDbs;
exports.printHelp = printHelp;
exports.requireCurrent = requireCurrent;
exports.queryRows = queryRows;
exports.sqlString = sqlString;
exports.buildExplorerState = buildExplorerState;
exports.createState = createState;
exports.ensureMediaIndex = ensureMediaIndex;
exports.disposeState = disposeState;
exports.withState = withState;
const node_fs_1 = require("node:fs");
const node_sqlite_1 = require("node:sqlite");
const node_os_1 = require("node:os");
const node_path_1 = require("node:path");
const fsUtils_1 = require("./fsUtils");
const dbUtils_1 = require("./dbUtils");
Object.defineProperty(exports, "decryptSource", { enumerable: true, get: function () { return dbUtils_1.decryptSource; } });
Object.defineProperty(exports, "md5", { enumerable: true, get: function () { return dbUtils_1.md5; } });
Object.defineProperty(exports, "quoteIdentifier", { enumerable: true, get: function () { return dbUtils_1.quoteIdentifier; } });
Object.defineProperty(exports, "sourceSignature", { enumerable: true, get: function () { return dbUtils_1.sourceSignature; } });
const mediaIndex_1 = require("./mediaIndex");
const ui_1 = require("./ui");
// Process-wide pool of ExplorerStates for useCache mode (one per account+key).
const sharedExplorerStates = new Map();
/**
 * Decrypted copies are kept in a temp work dir; cap how many are retained so a
 * long-running `serve` session cannot grow the temp dir without bound.
 */
const MAX_CACHED_DATABASES = 24;
function explorerStateKey(options) {
    return [
        options.dbStoragePath,
        options.keyHex,
        options.myWxid || '',
        options.xorKey === undefined ? '' : String(options.xorKey),
        options.aesKey || ''
    ].join('\u0000');
}
let explorerExitCleanupRegistered = false;
function registerExplorerExitCleanup() {
    if (explorerExitCleanupRegistered)
        return;
    explorerExitCleanupRegistered = true;
    // Clean up temp decrypted copies when the process exits (e.g. Ctrl+C on serve).
    process.once('exit', () => {
        for (const state of sharedExplorerStates.values()) {
            try {
                closeCurrent(state);
            }
            catch {
                /* ignore */
            }
            try {
                (0, node_fs_1.rmSync)(state.workDir, { recursive: true, force: true });
            }
            catch {
                /* ignore */
            }
        }
        sharedExplorerStates.clear();
    });
}
function dbLabel(dbStoragePath, filePath) {
    return (0, node_path_1.relative)(dbStoragePath, filePath).replace(/\\/g, '/');
}
function listAllDbFiles(dbStoragePath) {
    return (0, fsUtils_1.walkFiles)(dbStoragePath, (name) => /\.db$/i.test(name))
        .filter((filePath) => {
        const base = (0, node_path_1.basename)(filePath).toLowerCase();
        return !/-wal$|-shm$|-journal$/.test(base) && !base.endsWith('.kvdb');
    })
        .sort();
}
/**
 * Walk the account tree at most once every couple of seconds.
 *
 * Every `find*Db` helper and the export loops call this, and a single web
 * request can need it a dozen times; the walk itself is a full recursive
 * readdir. WeChat writes databases continuously, so the memo is deliberately
 * short-lived rather than permanent.
 */
const DB_FILE_CACHE_TTL_MS = 2000;
function allDbFiles(state) {
    const cached = state.dbFileCache;
    if (cached && Date.now() - cached.at < DB_FILE_CACHE_TTL_MS)
        return cached.files;
    const files = listAllDbFiles(state.dbStoragePath);
    state.dbFileCache = { at: Date.now(), files };
    return files;
}
function formatValue(value) {
    if (value === null || value === undefined)
        return 'NULL';
    if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
        const buffer = Buffer.from(value);
        return `<blob ${buffer.length}B>`;
    }
    if (typeof value === 'bigint')
        return String(value);
    const text = String(value);
    return text.length > 100 ? `${text.slice(0, 100)}...` : text;
}
function renderTable(columns, rows, limit = 50) {
    if (!columns.length) {
        console.log((0, ui_1.paint)('(empty)', ui_1.colors.dim));
        return;
    }
    const shown = rows.slice(0, limit);
    const widths = columns.map((column) => {
        let width = column.length;
        for (const row of shown) {
            width = Math.max(width, formatValue(row[column]).length);
        }
        return Math.min(width, 40);
    });
    const renderRow = (values) => {
        return `| ${values
            .map((value, index) => {
            const width = widths[index] ?? 0;
            return value.length > width ? value.slice(0, width) : value.padEnd(width);
        })
            .join(' | ')} |`;
    };
    console.log(renderRow(columns));
    console.log(`|${widths.map((width) => '-'.repeat(width + 2)).join('|')}|`);
    for (const row of shown) {
        console.log(renderRow(columns.map((column) => formatValue(row[column]))));
    }
    if (rows.length > shown.length) {
        console.log((0, ui_1.paint)(`... ${rows.length - shown.length} more rows`, ui_1.colors.dim));
    }
}
function renderDetail(row) {
    for (const [key, value] of Object.entries(row)) {
        console.log(`  ${(0, ui_1.paint)(key, ui_1.colors.cyan)}: ${formatValue(value)}`);
    }
}
function ensureDecrypted(state, sourceDb) {
    const label = dbLabel(state.dbStoragePath, sourceDb);
    const cached = state.cache.get(label);
    if (cached && cached.signature === (0, dbUtils_1.sourceSignature)(sourceDb) && (0, node_fs_1.existsSync)(cached.path)) {
        // Re-insert to keep the Map in least-recently-used order.
        state.cache.delete(label);
        state.cache.set(label, cached);
        return cached.path;
    }
    const plainPath = (0, dbUtils_1.decryptSource)(sourceDb, state.keyHex, state.workDir, label);
    state.cache.set(label, { path: plainPath, signature: (0, dbUtils_1.sourceSignature)(sourceDb) });
    evictStaleCache(state);
    return plainPath;
}
function evictStaleCache(state) {
    while (state.cache.size > MAX_CACHED_DATABASES) {
        const oldest = state.cache.keys().next();
        if (oldest.done)
            return;
        // Never evict the database the explorer currently has open: on Windows the
        // file cannot be removed while the connection holds it.
        if (oldest.value === state.currentLabel)
            return;
        const entry = state.cache.get(oldest.value);
        state.cache.delete(oldest.value);
        if (entry) {
            try {
                (0, node_fs_1.rmSync)(entry.path, { force: true });
            }
            catch {
                /* ignore */
            }
            try {
                (0, node_fs_1.rmSync)(`${entry.path}-wal`, { force: true });
            }
            catch {
                /* ignore */
            }
        }
    }
}
function closeCurrent(state) {
    if (state.current) {
        try {
            state.current.close();
        }
        catch {
            // ignore close errors
        }
        state.current = null;
        state.currentLabel = null;
    }
}
function openDb(state, sourceDb) {
    closeCurrent(state);
    const plainPath = ensureDecrypted(state, sourceDb);
    state.current = new node_sqlite_1.DatabaseSync(plainPath);
    state.currentLabel = dbLabel(state.dbStoragePath, sourceDb);
}
/**
 * Run `action` against a private read-only connection to a decrypted copy of
 * `sourceDb`. Every query helper below goes through this instead of keeping a
 * shared connection on the state, so concurrent web requests cannot close each
 * other's handle.
 */
function withPlainDb(state, sourceDb, action) {
    const db = new node_sqlite_1.DatabaseSync(ensureDecrypted(state, sourceDb));
    try {
        return action(db);
    }
    finally {
        db.close();
    }
}
function resolveDbFile(state, arg) {
    const files = allDbFiles(state);
    if (/^\d+$/.test(arg)) {
        const index = Number(arg) - 1;
        return files[index] || null;
    }
    const normalized = arg.replace(/\\/g, '/').toLowerCase();
    return (files.find((filePath) => {
        const label = dbLabel(state.dbStoragePath, filePath).toLowerCase();
        return label === normalized || label.endsWith(`/${normalized}`) || label.endsWith(normalized);
    }) || null);
}
function findDbBySuffix(state, suffix) {
    const target = suffix.replace(/\\/g, '/').toLowerCase();
    return (allDbFiles(state).find((filePath) => {
        const label = dbLabel(state.dbStoragePath, filePath).toLowerCase();
        return label === target || label.endsWith(`/${target}`);
    }) || null);
}
function findContactDb(state) {
    return findDbBySuffix(state, 'contact/contact.db') || findDbBySuffix(state, 'contact.db');
}
function findSessionDb(state) {
    return findDbBySuffix(state, 'session/session.db') || findDbBySuffix(state, 'session.db');
}
function findSnsDb(state) {
    return findDbBySuffix(state, 'sns/sns.db') || findDbBySuffix(state, 'sns.db');
}
function findFavoriteDb(state) {
    return findDbBySuffix(state, 'favorite/favorite.db') || findDbBySuffix(state, 'favorite.db');
}
function findHardlinkDb(state) {
    return findDbBySuffix(state, 'hardlink/hardlink.db') || findDbBySuffix(state, 'hardlink.db');
}
function findHeadImageDb(state) {
    return findDbBySuffix(state, 'head_image/head_image.db') || findDbBySuffix(state, 'head_image.db');
}
function findFtsDb(state) {
    return findDbBySuffix(state, 'message/message_fts.db') || findDbBySuffix(state, 'message_fts.db');
}
function withContactDb(state, action) {
    const sourceDb = findContactDb(state);
    if (!sourceDb)
        throw new Error('未找到 contact.db');
    return withPlainDb(state, sourceDb, action);
}
/** Opens session.db and resolves the version-specific session table name. */
function withSessionDb(state, action) {
    const sourceDb = findSessionDb(state);
    if (!sourceDb)
        throw new Error('未找到 session.db');
    return withPlainDb(state, sourceDb, (db) => {
        const tableName = resolveSessionTableName(db);
        if (!tableName)
            throw new Error('session.db 中没有会话表');
        return action(db, tableName);
    });
}
function tableColumns(db, tableName) {
    const rows = queryRows(db, `PRAGMA table_info(${(0, dbUtils_1.quoteIdentifier)(tableName)})`);
    return rows.map((row) => String(row.name || '').toLowerCase());
}
function firstColumn(columns, candidates) {
    return candidates.find((name) => columns.includes(name.toLowerCase()));
}
/**
 * The first candidate column that actually exists, or null.
 *
 * Deliberately not `firstColumn(...) || 'canonical_name'`: pretending a column
 * exists produces a query SQLite rejects for the whole table, which is how a
 * newer WeChat schema used to break contacts/sessions entirely.
 */
function pickColumn(columns, candidates) {
    return firstColumn(columns, candidates) ?? null;
}
/** `col AS alias` for the columns that exist, `NULL AS alias` for the rest. */
function selectList(picks) {
    return picks
        .map(({ alias, column }) => column ? `${(0, dbUtils_1.quoteIdentifier)(column)} AS ${(0, dbUtils_1.quoteIdentifier)(alias)}` : `NULL AS ${(0, dbUtils_1.quoteIdentifier)(alias)}`)
        .join(', ');
}
/** Resolve every contact column this WeChat build has, once. */
function contactColumns(db, tableName) {
    const columns = tableColumns(db, tableName);
    return {
        tableName,
        username: pickColumn(columns, ['username', 'user_name', 'wxid']),
        alias: pickColumn(columns, ['alias', 'Alias']),
        nick: pickColumn(columns, ['nick_name', 'nickname', 'NickName']),
        remark: pickColumn(columns, ['remark', 'Remark']),
        description: pickColumn(columns, ['description', 'Description']),
        localType: pickColumn(columns, ['local_type', 'localType', 'type']),
        type: pickColumn(columns, ['type', 'Type']),
        pyInitial: pickColumn(columns, ['py_initial', 'pyInitial', 'PyInitial']),
        pyFull: pickColumn(columns, ['quan_pin', 'quanPin', 'QuanPin', 'py_full', 'pyFull']),
        deleteFlag: pickColumn(columns, ['delete_flag', 'deleteFlag'])
    };
}
function resolveSessionTableName(db) {
    const names = queryRows(db, "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('SessionTable','Session','session')");
    for (const candidate of ['SessionTable', 'Session', 'session']) {
        if (names.some((row) => String(row.name) === candidate))
            return candidate;
    }
    return null;
}
function resolveContactTableName(db) {
    const rows = queryRows(db, "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('contact','Contact')");
    return rows.some((row) => String(row.name) === 'contact') ? 'contact' : rows[0]?.name || null;
}
/**
 * Contacts rarely change during a session, and every export path needs this
 * map, so it is memoized per decrypted-copy signature.
 */
function loadContactMetaMap(state) {
    const sourceDb = findContactDb(state);
    if (!sourceDb)
        return new Map();
    const signature = (0, dbUtils_1.sourceSignature)(sourceDb);
    if (state.contactMetaCache && state.contactMetaCache.signature === signature) {
        return state.contactMetaCache.map;
    }
    const map = withPlainDb(state, sourceDb, (db) => buildContactMetaMap(db));
    state.contactMetaCache = { signature, map };
    return map;
}
/**
 * Chatroom display names sometimes live in the `stranger` table (contact-like
 * rows not yet promoted into the contact set) while the contact row itself has
 * no name. Only a chatroom name fills a gap here; the contact table always
 * wins and strangers never become listed contacts.
 */
function buildStrangerChatroomNames(db) {
    const names = new Map();
    const stranger = queryRows(db, "SELECT name FROM sqlite_master WHERE type='table' AND lower(name) = 'stranger'")[0];
    if (!stranger)
        return names;
    const tableName = String(stranger.name || '');
    if (!tableName)
        return names;
    const columns = contactColumns(db, tableName);
    if (!columns.username)
        return names;
    const rows = queryRows(db, `SELECT ${selectList([
        { alias: 'username', column: columns.username },
        { alias: 'remark', column: columns.remark },
        { alias: 'nick_name', column: columns.nick },
        { alias: 'alias', column: columns.alias }
    ])} FROM ${(0, dbUtils_1.quoteIdentifier)(tableName)}`);
    for (const row of rows) {
        const username = String(row.username || '');
        if (!username.endsWith('@chatroom'))
            continue;
        const name = String(row.remark || row.nick_name || row.alias || '').trim();
        if (name && name !== username)
            names.set(username, name);
    }
    return names;
}
function buildContactMetaMap(db) {
    const map = new Map();
    const tableName = resolveContactTableName(db);
    if (!tableName)
        return map;
    const columns = contactColumns(db, tableName);
    if (!columns.username)
        return map;
    const rows = queryRows(db, `SELECT ${selectList([
        { alias: 'username', column: columns.username },
        { alias: 'remark', column: columns.remark },
        { alias: 'nick_name', column: columns.nick },
        { alias: 'alias', column: columns.alias },
        { alias: 'local_type', column: columns.localType },
        { alias: 'type', column: columns.type }
    ])} FROM ${(0, dbUtils_1.quoteIdentifier)(tableName)}`);
    for (const row of rows) {
        const username = String(row.username || '');
        if (!username)
            continue;
        const rawLocalType = row.local_type;
        const rawType = row.type;
        map.set(username, {
            username,
            displayName: String(row.remark || row.nick_name || row.alias || username),
            localType: rawLocalType === null || rawLocalType === undefined ? undefined : Number(rawLocalType),
            type: rawType === null || rawType === undefined ? undefined : Number(rawType)
        });
    }
    for (const [username, displayName] of buildStrangerChatroomNames(db)) {
        const entry = map.get(username);
        if (!entry) {
            map.set(username, { username, displayName, localType: undefined, type: undefined });
        }
        else if (entry.displayName === username) {
            map.set(username, { ...entry, displayName });
        }
    }
    return map;
}
/**
 * Display-name map, cached next to the metadata map it is derived from.
 * `export all` used to rebuild this for every session.
 */
function loadContactNameMap(state) {
    const meta = loadContactMetaMap(state);
    const cache = state.contactMetaCache;
    if (cache?.names)
        return cache.names;
    const names = new Map();
    for (const [username, entry] of meta)
        names.set(username, entry.displayName);
    if (cache)
        cache.names = names;
    return names;
}
/**
 * Session rows normalized across WeChat schema variants.
 *
 * Column discovery is per-database: a build without `last_sender_display_name`
 * or with `user_name` instead of `username` yields NULLs/aliases rather than a
 * hard SQL error, and the same rows feed both `export sessions` and the web API.
 */
function readSessionRows(state, limit) {
    const sourceDb = findSessionDb(state);
    if (!sourceDb)
        return [];
    return withPlainDb(state, sourceDb, (db) => {
        const tableName = resolveSessionTableName(db);
        if (!tableName)
            return [];
        const columns = tableColumns(db, tableName);
        const username = pickColumn(columns, ['username', 'user_name']);
        if (!username)
            return [];
        const timeColumn = pickColumn(columns, ['last_timestamp', 'lastTimestamp', 'sort_timestamp', 'sortTimestamp']);
        const picks = [
            { alias: 'username', column: username },
            { alias: 'unread_count', column: pickColumn(columns, ['unread_count', 'unreadCount']) },
            { alias: 'summary', column: pickColumn(columns, ['summary', 'Summary', 'digest']) },
            { alias: 'last_sender', column: pickColumn(columns, ['last_sender_display_name', 'lastSenderDisplayName']) },
            { alias: 'last_timestamp', column: timeColumn }
        ];
        const orderBy = timeColumn ? (0, dbUtils_1.quoteIdentifier)(timeColumn) : 'rowid';
        const limitClause = limit === undefined ? '' : ` LIMIT ${Math.max(1, Math.floor(limit))}`;
        const rows = queryRows(db, `SELECT ${selectList(picks)} FROM ${(0, dbUtils_1.quoteIdentifier)(tableName)} ORDER BY ${orderBy} DESC${limitClause}`);
        const out = [];
        for (const row of rows) {
            const name = String(row.username ?? '');
            if (!name)
                continue;
            out.push({
                username: name,
                unread: Number(row.unread_count ?? 0),
                summary: String(row.summary ?? ''),
                lastSender: String(row.last_sender ?? ''),
                lastTimestamp: Number(row.last_timestamp ?? 0)
            });
        }
        return out;
    });
}
exports.SESSION_TYPE_LABELS = {
    private: '私聊',
    group: '群聊',
    official: '公众号',
    system: '系统',
    other: '其他'
};
const SYSTEM_SESSION_USERNAMES = new Set([
    'filehelper',
    'fmessage',
    'floatbottle',
    'medianote',
    'newsapp',
    'qmessage',
    'qqmail',
    'weixin',
    'notifymessage',
    'opencustomerservicemsg',
    'notification_messages',
    'userexperience_alarm',
    '@placeholder_foldgroup'
]);
function classifySession(username, meta) {
    const lower = String(username || '')
        .trim()
        .toLowerCase();
    if (lower.endsWith('@chatroom'))
        return 'group';
    if (lower.startsWith('gh_') || lower === 'brandsessionholder' || lower === 'brandservicesessionholder')
        return 'official';
    if (meta && (meta.localType === 3 || meta.type === 3))
        return 'official';
    if (!lower)
        return 'other';
    if (SYSTEM_SESSION_USERNAMES.has(lower) ||
        lower.includes('@kefu.openim') ||
        lower.startsWith('service_') ||
        lower.startsWith('fake_'))
        return 'system';
    return 'private';
}
/**
 * Group member counts for every chatroom in one pass. Loading this per session
 * meant reopening contact.db for each group; callers now share one map.
 */
function loadChatroomMemberCounts(state) {
    const counts = new Map();
    const sourceDb = findContactDb(state);
    if (!sourceDb)
        return counts;
    try {
        withPlainDb(state, sourceDb, (db) => {
            const tables = queryRows(db, "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('chatroom_member','chat_room','contact')").map((row) => String(row.name || ''));
            if (!tables.includes('chatroom_member'))
                return;
            const idToUser = new Map();
            if (tables.includes('chat_room')) {
                for (const row of queryRows(db, 'SELECT id, username FROM chat_room')) {
                    const id = Number(row.id);
                    const username = String(row.username || '');
                    if (Number.isFinite(id) && username)
                        idToUser.set(id, username);
                }
            }
            if (tables.includes('contact')) {
                for (const row of queryRows(db, 'SELECT rowid AS id, username FROM contact')) {
                    const id = Number(row.id);
                    const username = String(row.username || '');
                    if (Number.isFinite(id) && username && !idToUser.has(id))
                        idToUser.set(id, username);
                }
            }
            for (const row of queryRows(db, 'SELECT room_id AS roomId, COUNT(*) AS c FROM chatroom_member GROUP BY room_id')) {
                const username = idToUser.get(Number(row.roomId));
                if (username)
                    counts.set(username, Number(row.c) || 0);
            }
        });
    }
    catch {
        return counts;
    }
    return counts;
}
function getGroupMemberCount(state, chatroomId) {
    if (!state.chatroomCounts)
        state.chatroomCounts = loadChatroomMemberCounts(state);
    const count = state.chatroomCounts.get(chatroomId);
    return count && count > 0 ? count : null;
}
function printDbs(state) {
    const files = listAllDbFiles(state.dbStoragePath);
    if (!files.length) {
        console.log((0, ui_1.paint)('未找到数据库文件', ui_1.colors.red));
        return;
    }
    files.forEach((filePath, index) => {
        const label = dbLabel(state.dbStoragePath, filePath);
        const size = (0, node_fs_1.statSync)(filePath).size;
        console.log(`  ${(0, ui_1.paint)(String(index + 1), ui_1.colors.cyan, true)}  ${label}  ${(0, ui_1.paint)(`(${size}B)`, ui_1.colors.dim)}`);
    });
}
function printHelp() {
    console.log(`\n${(0, ui_1.paint)('可用命令', ui_1.colors.cyan, true)}`);
    (0, ui_1.printDivider)();
    console.log('  dbs                              列出数据库');
    console.log('  open <序号或库名>                  打开数据库');
    console.log('  tables                           列出当前库的表');
    console.log('  schema <表名>                    查看表结构');
    console.log('  query <SQL>                      执行只读 SQL');
    console.log('  contacts [limit]                 查看联系人');
    console.log('  contact <username>               查看联系人详情');
    console.log('  sessions [limit]                 查看会话');
    console.log('  session <username>               查看会话详情');
    console.log('  messages / msg <sessionId> [n]   查看某个会话的消息');
    console.log('  search <类型> <关键词>            搜索联系人/会话/消息');
    console.log('  stats                            查看聊天统计');
    console.log('  export contacts|sessions|all     导出数据');
    console.log('  export sns <输出>                 导出朋友圈');
    console.log('  export favorites <输出>           导出收藏');
    console.log('  export messages <sessionId>      导出某个会话消息');
    console.log('  export html <sessionId> <目录>   导出 HTML 聊天记录和媒体');
    console.log('  backup <输出目录>                 备份全部解密数据库');
    console.log('  help / ?                         显示帮助');
    console.log('  exit / quit                      退出');
    (0, ui_1.printDivider)();
}
function requireCurrent(state) {
    if (!state.current)
        throw new Error('请先执行 open <数据库>');
    return state.current;
}
function queryRows(db, sql) {
    const rows = db.prepare(sql).all();
    return rows;
}
function sqlString(value) {
    return `'${String(value).replace(/'/g, "''")}'`;
}
function buildExplorerState(options) {
    return {
        dbStoragePath: options.dbStoragePath,
        keyHex: options.keyHex,
        workDir: (0, node_fs_1.mkdtempSync)((0, node_path_1.join)((0, node_os_1.tmpdir)(), 'wdecode-db-explorer-')),
        cache: new Map(),
        currentLabel: null,
        current: null,
        myWxid: options.myWxid,
        xorKey: options.xorKey,
        aesKey: options.aesKey,
        mediaIndex: options.mediaIndex,
        onProgress: options.onProgress,
        useCache: Boolean(options.useCache)
    };
}
function createState(options) {
    if (options.useCache) {
        const key = explorerStateKey(options);
        const existing = sharedExplorerStates.get(key);
        if (existing)
            return existing;
        const state = buildExplorerState(options);
        sharedExplorerStates.set(key, state);
        registerExplorerExitCleanup();
        return state;
    }
    return buildExplorerState(options);
}
function ensureMediaIndex(state) {
    if (!state.mediaIndex) {
        state.mediaIndex = (0, mediaIndex_1.buildMediaIndex)((0, node_path_1.dirname)(state.dbStoragePath));
    }
    return state.mediaIndex;
}
function disposeState(state) {
    closeCurrent(state);
    if (state.useCache)
        return;
    (0, node_fs_1.rmSync)(state.workDir, { recursive: true, force: true });
}
/** Create a one-shot state, run an action against it, then always clean up. */
async function withState(options, action) {
    const state = createState(options);
    try {
        return await action(state);
    }
    finally {
        disposeState(state);
    }
}
