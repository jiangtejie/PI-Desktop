"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.accountIdFromDirName = accountIdFromDirName;
exports.looksLikeAccountPath = looksLikeAccountPath;
exports.clearDiscoveryCache = clearDiscoveryCache;
exports.discoverAccounts = discoverAccounts;
exports.selectAccount = selectAccount;
exports.clearProcessInfoCache = clearProcessInfoCache;
exports.wechatProcessInfo = wechatProcessInfo;
const node_child_process_1 = require("node:child_process");
const node_fs_1 = require("node:fs");
const node_os_1 = require("node:os");
const node_path_1 = require("node:path");
const IS_WINDOWS = process.platform === 'win32';
const DRIVE_SCAN_MAX_DEPTH = 3;
const DRIVE_SCAN_BUDGET_MS = 4000;
const MAX_ROOTS = 8;
const CACHE_TTL_MS = 30_000;
/** Directory names that never contain WeChat data and are expensive to walk. */
const SKIP_DIR_NAMES = new Set([
    'windows',
    'program files',
    'program files (x86)',
    'programdata',
    '$recycle.bin',
    'system volume information',
    'recovery',
    'perflogs',
    'node_modules',
    'appdata',
    '.git',
    '.cache',
    'onedrivetemp',
    'msys64',
    'temp'
]);
/**
 * Turn an account directory name into a wxid: `wxid_abc_c16f` -> `wxid_abc`,
 * `something_9da0` -> `something`.
 */
function accountIdFromDirName(name) {
    const trimmed = String(name || '').trim();
    if (!trimmed)
        return '';
    if (trimmed.toLowerCase().startsWith('wxid_')) {
        const match = trimmed.match(/^(wxid_[a-zA-Z0-9]+)/i);
        return match?.[1] ?? trimmed;
    }
    const suffixMatch = trimmed.match(/^(.+)_([a-zA-Z0-9]{4})$/);
    return suffixMatch?.[1] ?? trimmed;
}
function isDirectory(candidate) {
    try {
        return (0, node_fs_1.statSync)(candidate).isDirectory();
    }
    catch {
        return false;
    }
}
function safeReaddir(dir) {
    try {
        return (0, node_fs_1.readdirSync)(dir, { withFileTypes: true });
    }
    catch {
        return [];
    }
}
/**
 * True when the path is a plausible WeChat account/db_storage directory. Used
 * to decide whether a lone positional argument is an input or an output.
 */
function looksLikeAccountPath(candidate) {
    if (!isDirectory(candidate))
        return false;
    const base = (0, node_path_1.basename)(candidate).toLowerCase();
    if (base === 'db_storage' || base === 'xwechat_files' || base === 'wechat files')
        return true;
    if ((0, node_fs_1.existsSync)((0, node_path_1.join)(candidate, 'db_storage')))
        return true;
    if ((0, node_fs_1.existsSync)((0, node_path_1.join)(candidate, 'session', 'session.db')))
        return true;
    return false;
}
/**
 * Base directory for every machine-local hint below.
 *
 * `WXDECODE_HOME` is the escape hatch used by the test suite (and by any
 * sandboxed run): without it, auto-detection reads the *real* user profile, so
 * the suite would only pass on machines that happen to have no WeChat data —
 * exactly the kind of non-hermetic test that hides until someone with WeChat
 * installed runs it.
 */
function homeDir() {
    return process.env.WXDECODE_HOME || (0, node_os_1.homedir)();
}
/**
 * True when the home directory has been relocated into a sandbox. Registry
 * hints are skipped in that case: their values are absolute machine-wide paths,
 * so honouring them would pull real accounts back into a sandboxed run.
 */
function homeIsSandboxed() {
    return Boolean(process.env.WXDECODE_HOME);
}
function appDataDir() {
    return process.env.WXDECODE_APPDATA || process.env.APPDATA || (0, node_path_1.join)(homeDir(), 'AppData', 'Roaming');
}
/**
 * WeChat 4.x records a customised save location as a tiny `*.ini` under
 * %APPDATA%\Tencent\xwechat\config whose whole content is the parent path.
 */
function configRootHints() {
    const hints = [];
    const configDir = (0, node_path_1.join)(appDataDir(), 'Tencent', 'xwechat', 'config');
    for (const entry of safeReaddir(configDir)) {
        if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.ini'))
            continue;
        const filePath = (0, node_path_1.join)(configDir, entry.name);
        let value = '';
        try {
            const stats = (0, node_fs_1.statSync)(filePath);
            if (stats.size === 0 || stats.size > 512)
                continue;
            value = (0, node_fs_1.readFileSync)(filePath, 'utf8')
                .replace(/^\uFEFF/, '')
                .trim();
        }
        catch {
            continue;
        }
        if (!value || /[\r\n]/.test(value))
            continue;
        if (!/^[a-zA-Z]:[\\/]/.test(value) && !value.startsWith('\\\\'))
            continue;
        for (const root of [(0, node_path_1.join)(value, 'xwechat_files'), (0, node_path_1.join)(value, 'WeChat Files'), value]) {
            if (isDirectory(root))
                hints.push({ root, source: 'config' });
        }
    }
    return hints;
}
function registryRootHints() {
    if (!IS_WINDOWS)
        return [];
    const hints = [];
    const queries = [
        ['HKCU\\Software\\Tencent\\Weixin', 'FileSavePath'],
        ['HKCU\\Software\\Tencent\\Weixin', 'OldFileSavePath'],
        ['HKCU\\Software\\Tencent\\WeChat', 'FileSavePath']
    ];
    for (const [key, value] of queries) {
        try {
            const output = (0, node_child_process_1.execFileSync)('reg', ['query', key, '/v', value], {
                encoding: 'utf8',
                timeout: 3000,
                windowsHide: true,
                // reg writes "value not found" to stderr; that is expected here.
                stdio: ['ignore', 'pipe', 'ignore']
            });
            const match = /REG_[A-Z_]+\s+(.+)/.exec(output);
            const raw = match?.[1]?.trim();
            if (!raw)
                continue;
            for (const candidate of [raw, (0, node_path_1.join)(raw, 'xwechat_files'), (0, node_path_1.join)(raw, 'WeChat Files')]) {
                if (isDirectory(candidate))
                    hints.push({ root: candidate, source: 'registry' });
            }
        }
        catch {
            // key or value missing
        }
    }
    return hints;
}
function defaultRootHints() {
    const home = homeDir();
    const candidates = [
        (0, node_path_1.join)(home, 'Documents', 'xwechat_files'),
        (0, node_path_1.join)(home, 'Documents', 'WeChat Files'),
        (0, node_path_1.join)(home, 'xwechat_files'),
        (0, node_path_1.join)(appDataDir(), 'Tencent', 'xwechat_files')
    ];
    if (!IS_WINDOWS) {
        candidates.push((0, node_path_1.join)(home, 'Library', 'Containers', 'com.tencent.xinWeChat', 'Data', 'Documents', 'xwechat_files'));
    }
    return candidates.filter(isDirectory).map((root) => ({ root, source: 'default' }));
}
function fixedDriveRoots() {
    if (!IS_WINDOWS)
        return [(0, node_path_1.resolve)('/')];
    const roots = [];
    for (let code = 67; code <= 90; code += 1) {
        const drive = String.fromCharCode(code) + ':\\';
        if ((0, node_fs_1.existsSync)(drive))
            roots.push(drive);
    }
    return roots;
}
/**
 * Bounded breadth-first search for WeChat data roots on every fixed drive.
 * Only directory metadata is read, system directories are skipped, and the
 * whole sweep is capped by a time budget.
 */
function scanDrivesForRoots(timeBudgetMs) {
    const roots = [];
    const seen = new Set();
    const deadline = Date.now() + timeBudgetMs;
    for (const drive of fixedDriveRoots()) {
        let frontier = [{ dir: drive, depth: 0 }];
        while (frontier.length) {
            if (Date.now() > deadline || roots.length >= MAX_ROOTS)
                break;
            const next = [];
            for (const { dir, depth } of frontier) {
                if (depth >= DRIVE_SCAN_MAX_DEPTH)
                    continue;
                for (const entry of safeReaddir(dir)) {
                    if (!entry.isDirectory() || entry.isSymbolicLink())
                        continue;
                    const name = entry.name.toLowerCase();
                    if (SKIP_DIR_NAMES.has(name) || name.startsWith('.') || name.startsWith('$'))
                        continue;
                    const full = (0, node_path_1.join)(dir, entry.name);
                    if (seen.has(full.toLowerCase()))
                        continue;
                    seen.add(full.toLowerCase());
                    if (name === 'xwechat_files' || name === 'wechat files') {
                        roots.push({ root: full, source: 'scan' });
                        if (roots.length >= MAX_ROOTS)
                            break;
                        continue;
                    }
                    if ((0, node_fs_1.existsSync)((0, node_path_1.join)(full, 'db_storage'))) {
                        roots.push({ root: dir, source: 'scan' });
                        if (roots.length >= MAX_ROOTS)
                            break;
                        continue;
                    }
                    next.push({ dir: full, depth: depth + 1 });
                }
            }
            frontier = next;
        }
    }
    return roots;
}
/**
 * The drive sweep is bounded but still costs up to four seconds, and it runs on
 * the first command of every process. Remember what it found for a day: the
 * roots it returns are directories, and a stale hit is re-validated by
 * `collectAccountsInRoot` before it is used.
 */
const SCAN_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const SCAN_CACHE_FILE = 'scan-roots.json';
function scanCachePath() {
    return (0, node_path_1.join)(homeDir(), '.wx-decode', SCAN_CACHE_FILE);
}
function readScanRootsCache() {
    try {
        const parsed = JSON.parse((0, node_fs_1.readFileSync)(scanCachePath(), 'utf8'));
        if (!parsed || typeof parsed.at !== 'number' || !Array.isArray(parsed.roots))
            return null;
        if (Date.now() - parsed.at > SCAN_CACHE_TTL_MS)
            return null;
        return parsed.roots.filter((hint) => typeof hint?.root === 'string' && isDirectory(hint.root));
    }
    catch {
        return null;
    }
}
function writeScanRootsCache(roots) {
    try {
        const filePath = scanCachePath();
        (0, node_fs_1.mkdirSync)((0, node_path_1.dirname)(filePath), { recursive: true, mode: 0o700 });
        (0, node_fs_1.writeFileSync)(filePath, JSON.stringify({ at: Date.now(), roots }, null, 2), { encoding: 'utf8', mode: 0o600 });
    }
    catch {
        // Caching is an optimisation; a read-only home must not break discovery.
    }
}
function lastActiveMs(dbStoragePath) {
    for (const probe of [(0, node_path_1.join)(dbStoragePath, 'session', 'session.db'), dbStoragePath]) {
        try {
            return (0, node_fs_1.statSync)(probe).mtimeMs;
        }
        catch {
            // try the next probe
        }
    }
    return 0;
}
function collectAccountsInRoot(root, source) {
    const accounts = [];
    const push = (accountDir) => {
        const dbStoragePath = (0, node_path_1.join)(accountDir, 'db_storage');
        accounts.push({
            dbStoragePath,
            accountDir,
            accountName: (0, node_path_1.basename)(accountDir),
            wxid: accountIdFromDirName((0, node_path_1.basename)(accountDir)),
            lastActiveMs: lastActiveMs(dbStoragePath),
            root,
            source
        });
    };
    if ((0, node_fs_1.existsSync)((0, node_path_1.join)(root, 'db_storage'))) {
        push(root);
        return accounts;
    }
    for (const entry of safeReaddir(root)) {
        if (!entry.isDirectory() || entry.isSymbolicLink())
            continue;
        if ((0, node_fs_1.existsSync)((0, node_path_1.join)(root, entry.name, 'db_storage')))
            push((0, node_path_1.join)(root, entry.name));
    }
    return accounts;
}
let cachedDiscovery = null;
function clearDiscoveryCache() {
    cachedDiscovery = null;
}
/**
 * Find every usable account directory. Explicit roots win, then WeChat's own
 * configuration, then the default install locations, and finally a bounded
 * drive scan. Results are cached briefly so repeated menu actions stay instant.
 */
function discoverAccounts(options = {}) {
    const explicitRoots = (options.roots || []).filter(Boolean);
    const cacheable = explicitRoots.length === 0 && cachedDiscovery !== null;
    if (cacheable && Date.now() - cachedDiscovery.at < CACHE_TTL_MS) {
        return cachedDiscovery.result;
    }
    const notes = [];
    const roots = [];
    const seenRoots = new Set();
    const addRoot = (hint) => {
        const key = (0, node_path_1.resolve)(hint.root).toLowerCase();
        if (seenRoots.has(key))
            return;
        seenRoots.add(key);
        roots.push(hint);
    };
    for (const root of explicitRoots) {
        // An explicit path may be the account dir itself or a db_storage dir.
        const base = (0, node_path_1.basename)(root).toLowerCase();
        const parent = base === 'db_storage' ? (0, node_path_1.dirname)(root) : root;
        addRoot({ root: parent, source: 'explicit' });
    }
    if (!explicitRoots.length) {
        // Auto-detection only: an explicit root means "look here and nowhere else".
        for (const hint of configRootHints())
            addRoot(hint);
        if (!homeIsSandboxed()) {
            for (const hint of registryRootHints())
                addRoot(hint);
        }
        for (const hint of defaultRootHints())
            addRoot(hint);
    }
    let accounts = [];
    const collect = () => {
        accounts = [];
        for (const hint of roots)
            accounts.push(...collectAccountsInRoot(hint.root, hint.source));
        const byPath = new Map();
        for (const account of accounts) {
            const key = (0, node_path_1.resolve)(account.dbStoragePath).toLowerCase();
            if (!byPath.has(key))
                byPath.set(key, account);
        }
        accounts = [...byPath.values()];
    };
    collect();
    if (!accounts.length && options.scanDrives !== false) {
        // A fresh cache avoids the sweep entirely; if its roots no longer hold an
        // account (data moved, drive removed) the real scan runs and refreshes it.
        const cachedRoots = readScanRootsCache();
        if (cachedRoots?.length) {
            for (const hint of cachedRoots)
                addRoot(hint);
            collect();
        }
        if (!accounts.length) {
            const scanned = scanDrivesForRoots(options.timeBudgetMs ?? DRIVE_SCAN_BUDGET_MS);
            for (const hint of scanned)
                addRoot(hint);
            if (scanned.length) {
                notes.push(`扫描磁盘找到 ${scanned.length} 个候选数据目录`);
                collect();
            }
            writeScanRootsCache(scanned);
        }
    }
    accounts.sort((a, b) => b.lastActiveMs - a.lastActiveMs);
    const result = { accounts, roots, notes };
    if (explicitRoots.length === 0)
        cachedDiscovery = { at: Date.now(), result };
    return result;
}
/** Pick the most likely account, preferring a wxid match from a memory scan. */
function selectAccount(accounts, wxidHint) {
    if (!accounts.length)
        return { account: null, alternatives: [], reason: 'no-account' };
    // Sort defensively so callers do not have to know the discovery order.
    const ranked = [...accounts].sort((a, b) => b.lastActiveMs - a.lastActiveMs);
    if (wxidHint) {
        const wanted = wxidHint.toLowerCase();
        const match = ranked.find((account) => account.wxid.toLowerCase() === wanted);
        if (match)
            return { account: match, alternatives: ranked.filter((item) => item !== match), reason: 'wxid-match' };
    }
    const best = ranked[0];
    if (!best)
        return { account: null, alternatives: [], reason: 'no-account' };
    if (ranked.length === 1)
        return { account: best, alternatives: [], reason: 'only-one' };
    return { account: best, alternatives: ranked.slice(1), reason: 'most-recent' };
}
/**
 * Probing spawns PowerShell (several hundred ms), and one command can ask for
 * this more than once. Cache briefly so a single run pays for it once, while
 * still reflecting a WeChat that was started or closed a few seconds ago.
 */
const PROCESS_INFO_TTL_MS = 5000;
let processInfoCache = null;
function clearProcessInfoCache() {
    processInfoCache = null;
}
/** Running WeChat processes, used for diagnostics when a memory scan fails. */
function wechatProcessInfo(options = {}) {
    if (!options.refresh && processInfoCache !== null && Date.now() - processInfoCache.at < PROCESS_INFO_TTL_MS) {
        return processInfoCache.value;
    }
    const info = { running: false, names: [], version: null, exePath: null };
    try {
        const script = "Get-Process | Where-Object { $_.ProcessName -match '^(WeChat|Weixin)$' } | " +
            "Select-Object -First 1 ProcessName,Path,@{n='V';e={$_.MainModule.FileVersionInfo.FileVersion}} | " +
            'ConvertTo-Json -Compress';
        const output = (0, node_child_process_1.execFileSync)('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
            encoding: 'utf8',
            // PowerShell's first cold start can be slow; give it room before falling
            // back to tasklist.
            timeout: 15000,
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'ignore']
        }).trim();
        if (!output) {
            processInfoCache = { at: Date.now(), value: info };
            return info;
        }
        const parsed = JSON.parse(output);
        const first = Array.isArray(parsed) ? parsed[0] : parsed;
        info.running = true;
        info.names = [String(first.ProcessName || '')].filter(Boolean);
        info.version = first.V ? String(first.V) : null;
        info.exePath = first.Path ? String(first.Path) : null;
    }
    catch {
        // powershell missing or query failed: fall back to a plain process probe
        for (const imageName of ['Weixin.exe', 'WeChat.exe']) {
            try {
                const output = (0, node_child_process_1.execFileSync)('tasklist', ['/FI', `IMAGENAME eq ${imageName}`, '/NH'], {
                    encoding: 'utf8',
                    timeout: 8000,
                    windowsHide: true,
                    stdio: ['ignore', 'pipe', 'ignore']
                });
                if (output.toLowerCase().includes(imageName.toLowerCase())) {
                    info.running = true;
                    info.names = [imageName.replace(/\.exe$/i, '')];
                    break;
                }
            }
            catch {
                // try the next image name
            }
        }
    }
    processInfoCache = { at: Date.now(), value: info };
    return info;
}
