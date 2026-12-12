const fs = require("node:fs");
const path = require("node:path");
const { normalizeKeyRing } = require("./key-ring.cjs");

/**
 * Adapter around the vendored MIT `wdecode` reader (see ../vendor/wx-decode).
 * It receives the key ring and image keys in memory from `connection.connect`,
 * verifies every database's page-1 HMAC, and exposes session/message reads
 * against the user-selected `db_storage`. Read-only; keys never leave this
 * process, are never written to disk, and never enter logs.
 */
const vendorDist = path.join(__dirname, "../vendor/wx-decode/dist");
const dbKeys = require(path.join(vendorDist, "dbKeys.js"));
const dbSession = require(path.join(vendorDist, "dbSession.js"));
const sqlcipher = require(path.join(vendorDist, "sqlcipher.js"));
const dbExplorer = require(path.join(vendorDist, "dbExplorer.js"));
const mediaIndex = require(path.join(vendorDist, "mediaIndex.js"));
const {
  tierForFile,
  tierRank,
  orderImageCandidates,
  degradedReasonFor,
} = require("./image-tier.cjs");
const dat = require(path.join(vendorDist, "dat.js"));

let cachedOptions = null;
let cachedPreflight = null;
let cachedPreflightSignature = null;
let mediaIndexCache = null;
let mediaIndexAccount = null;
let keyRingVersion = null;
let imageKeys = null;

function realError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function resolveDbStorage(root) {
  if (!root) {
    throw realError("WECHAT_NOT_CONNECTED", "no WeChat data root selected");
  }
  const resolved = path.resolve(root);
  if (path.basename(resolved).toLowerCase() === "db_storage" && fs.existsSync(resolved)) {
    return resolved;
  }
  const nested = path.join(resolved, "db_storage");
  if (fs.existsSync(nested)) return nested;
  if (fs.existsSync(resolved)) return resolved;
  throw realError("WECHAT_NOT_CONNECTED", "WeChat db_storage was not found");
}

function accountWxid(dbStoragePath) {
  const accountDir = path.basename(path.dirname(dbStoragePath));
  const match = /^(wxid_[A-Za-z0-9]+)/.exec(accountDir);
  return match ? match[1] : undefined;
}

function fileSignature(file) {
  try {
    const stat = fs.statSync(file);
    return `${stat.size}:${stat.mtimeMs}`;
  } catch {
    return "missing";
  }
}

/** Apply the in-memory key ring; never write it to disk. */
function configure({ dataRoot, keyRing, imageKeys: nextImageKeys } = {}) {
  const dbStoragePath = resolveDbStorage(dataRoot);
  // Accepts the P1-A envelope plus P0 passphrase-only rings and the legacy
  // flat map; see key-ring.cjs. The canonical shape is what reaches dbKeys.
  const ring = normalizeKeyRing(keyRing);
  dbKeys.resetKeyMap();
  if (!ring) {
    throw realError("WECHAT_KEY_INVALID", "key ring is invalid");
  }
  if (ring.passphrase) {
    dbKeys.setAccountPassphrase(ring.passphrase);
  }
  const count = dbKeys.registerKeyMap(ring.keys);
  if (!count && !ring.passphrase) {
    throw realError("WECHAT_KEY_INVALID", "key ring is empty");
  }
  cachedOptions = {
    dbStoragePath,
    keyHex: "",
    myWxid: accountWxid(dbStoragePath),
    useCache: true,
  };
  cachedPreflight = null;
  cachedPreflightSignature = null;
  keyRingVersion = ring.version;
  imageKeys = nextImageKeys ?? null;
}

function init() {
  if (!cachedOptions) {
    throw realError("WECHAT_NOT_CONNECTED", "wechat data service is not configured");
  }
  return cachedOptions;
}

function readPage1(file) {
  const stat = fs.statSync(file);
  if (stat.size < sqlcipher.PAGE_SIZE) return null;
  const fd = fs.openSync(file, "r");
  try {
    const page = Buffer.alloc(sqlcipher.PAGE_SIZE);
    const read = fs.readSync(fd, page, 0, sqlcipher.PAGE_SIZE, 0);
    return read === sqlcipher.PAGE_SIZE ? page : null;
  } finally {
    fs.closeSync(fd);
  }
}

function preflight(options) {
  const opts = options || cachedOptions;
  if (!opts) {
    throw realError("WECHAT_NOT_CONNECTED", "wechat data service is not initialized");
  }

  const files = dbSession.listAllDbFiles(opts.dbStoragePath);
  const dbSignature = files.map(fileSignature).join("|");
  const keySignature = `${dbKeys.keyLayer()}:${dbKeys.keyMapSize()}`;
  const signature = `${keySignature}|${opts.dbStoragePath}|${dbSignature}`;
  if (cachedPreflight && cachedPreflightSignature === signature) {
    return cachedPreflight;
  }

  const entries = dbKeys.keyMapEntries();
  const keyedLabels = new Set(Object.keys(entries).map(dbKeys.normalizeDbLabel));
  const passphrase = dbKeys.getAccountPassphrase();
  const verified = new Set();
  const missing = [];
  const invalid = [];
  const skipped = [];
  let matched = 0;

  for (const file of files) {
    const label = dbSession.dbLabel(opts.dbStoragePath, file);
    let page = null;
    try {
      page = readPage1(file);
    } catch {
      skipped.push(label);
      continue;
    }
    if (!page) {
      skipped.push(label);
      continue;
    }

    const normalized = dbKeys.normalizeDbLabel(label);
    let ok = false;
    if (keyedLabels.has(normalized)) {
      try {
        const keyHex = dbKeys.resolveKeyForDb("", label);
        ok = sqlcipher.verifyEncryptedPage1Raw(page, Buffer.from(keyHex, "hex"));
      } catch {
        ok = false;
      }
    }
    if (!ok && passphrase) {
      try {
        ok = sqlcipher.verifyEncryptedPage1(page, Buffer.from(passphrase, "hex"));
      } catch {
        ok = false;
      }
    }

    if (ok) {
      matched += 1;
      verified.add(label);
    } else if (keyedLabels.has(normalized) || passphrase) {
      invalid.push(label);
    } else {
      missing.push(label);
    }
  }

  const required = {
    session: verified.has("session/session.db"),
    contact: verified.has("contact/contact.db"),
    message: [...verified].some((label) => label.startsWith("message/")),
  };
  const ok = required.session && required.contact && required.message;
  const coverage = {
    layer: dbKeys.keyLayer(),
    matched,
    total: files.length,
    missing,
    invalid,
    skipped,
    required,
    ok,
    partial: missing.length > 0 || invalid.length > 0 || skipped.length > 0,
  };

  cachedPreflight = coverage;
  cachedPreflightSignature = signature;
  return coverage;
}

function status() {
  const coverage = preflight();
  return {
    mode: "real",
    configured: true,
    keyRingVersion,
    coverage,
  };
}

async function listSessions(limit) {
  const options = init();
  const rows = await dbExplorer.getSessionsData(options);
  return Number.isFinite(limit) ? rows.slice(0, limit) : rows;
}

/** Raw contact rows from `contact/contact.db`; the handler bounds the payload. */
async function listContacts() {
  const options = init();
  return dbExplorer.getContactsData(options);
}

/** One locally cached avatar buffer from the account's head_image database. */
async function contactAvatar(username) {
  const options = init();
  return dbExplorer.getAvatarData(options, username);
}

async function listMessages(sessionId, limit) {
  const options = init();
  return dbExplorer.getMessagesData(options, sessionId, limit);
}

/**
 * Bounded window around the message closest to `focusAt` (ms). The reader
 * works in whole seconds, the unit stored in the message tables.
 */
async function listMessagesAround(sessionId, focusAt, limit) {
  const options = init();
  return dbExplorer.getMessagesAroundData(
    options,
    sessionId,
    Math.floor(focusAt / 1000),
    limit,
  );
}

/** Whether the account's message FTS database is present; search needs it. */
async function hasMessageFts() {
  const options = init();
  return dbSession.withState(options, (state) => Boolean(dbSession.findFtsDb(state)));
}

/**
 * Whether any local media folder exists under the account. Mirrors the
 * vendored media index's roots; the self-check reports one boolean, never a
 * path.
 */
async function hasMediaRoot() {
  const options = init();
  const accountDir = path.dirname(options.dbStoragePath);
  return [
    path.join(accountDir, "msg", "attach"),
    path.join(accountDir, "msg", "file"),
    path.join(accountDir, "msg", "video"),
    path.join(accountDir, "cache"),
    path.join(accountDir, "FileStorage", "File"),
  ].some((root) => fs.existsSync(root));
}

/** The vendored decoder probes once per service process; the result is cached. */
function ffmpegAvailable() {
  return dat.ffmpegAvailable();
}

/** Bounded message-body hits from the FTS index; no LIKE fallback here. */
async function searchMessages(query, limit) {
  const options = init();
  return dbExplorer.searchMessagesData(options, query, limit);
}

function getMediaIndex(options) {
  const accountDir = path.dirname(options.dbStoragePath);
  if (mediaIndexAccount !== accountDir) {
    mediaIndexCache = mediaIndex.buildMediaIndex(accountDir);
    mediaIndexAccount = accountDir;
  }
  return mediaIndexCache;
}

/** Drop the cached media index so the next lookup rebuilds it from disk. */
function invalidateMediaIndex() {
  mediaIndexCache = null;
  mediaIndexAccount = null;
}

/**
 * Cached MP4 candidates for a descriptor hint, in media-index order. The
 * index spans several message roots, so entries outside `msg/video` can
 * precede the cached video; callers must try every candidate.
 */
function videoCandidates(options, hint) {
  return mediaIndex
    .findMediaByPrefix(getMediaIndex(options), hint)
    .filter((file) => /\.mp4$/i.test(file));
}

function datHint(descriptor) {
  if (descriptor.packedInfoBase64) {
    const packed = Buffer.from(descriptor.packedInfoBase64, "base64");
    const printable = Buffer.from(
      packed.map((byte) => (byte >= 0x20 && byte <= 0x7e ? byte : 0x20)),
    ).toString("utf8");
    const datMatch = /([0-9a-fA-F]{8,})(?:\.t)?\.dat/.exec(printable);
    if (datMatch?.[1]) return datMatch[1].toLowerCase();
    const hexMatch = /([0-9a-fA-F]{16,})/.exec(printable);
    if (hexMatch?.[1]) return hexMatch[1].toLowerCase();
  }
  const contentMatch = /([0-9a-fA-F]{16,})/.exec(String(descriptor.content ?? ""));
  return contentMatch?.[1]?.toLowerCase() ?? null;
}

const THUMBNAIL_MAX_BYTES = 256 * 1024;
const FULL_IMAGE_MAX_BYTES = 8 * 1024 * 1024;
const VIDEO_MAX_BYTES = 512 * 1024 * 1024;
const VIDEO_POSTER_MAX_BYTES = 256 * 1024;

/** Largest candidate whose cached size fits the tool thumbnail cap, or null. */
function pickThumbnailCandidate(candidates, capBytes) {
  if (!Array.isArray(candidates) || !Number.isFinite(capBytes)) return null;
  let best = null;
  for (const candidate of candidates) {
    if (!candidate || !Number.isFinite(candidate.size)) continue;
    if (candidate.size < 0 || candidate.size > capBytes) continue;
    if (!best || candidate.size > best.size) best = candidate;
  }
  return best;
}

function imageMimeFor(data) {
  const extension = String(dat.detectImageExtension(data) ?? "").replace(/^\./, "").toLowerCase();
  if (extension === "jpg" || extension === "jpeg") return "image/jpeg";
  if (extension === "gif") return "image/gif";
  if (extension === "webp") return "image/webp";
  return "image/png";
}

/** Decode one cached DAT tier; callers decide which tier to trust. */
function decodeImageCandidate(candidate, keys) {
  let raw;
  let result;
  try {
    raw = fs.readFileSync(candidate.file);
    result = dat.decryptDatBuffer(raw, {
      xorKey: Number(keys.xorKey),
      aesKey: keys.aesKey,
    });
  } catch {
    throw realError("WECHAT_MEDIA_UNAVAILABLE", "image could not be decoded");
  }
  if (!result?.data || !dat.looksLikeImage(result.data)) {
    throw realError("WECHAT_MEDIA_UNAVAILABLE", "image decode did not produce an image");
  }
  return { raw, data: result.data };
}

/**
 * Bounded tool delivery: try the highest-quality tier at or under the cap and
 * fall back to smaller tiers, so one corrupt tier cannot hide the others.
 */
function mediaImageThumbnail(keys, candidates) {
  const eligible = candidates.filter((candidate) => candidate.size <= THUMBNAIL_MAX_BYTES);
  let remaining = candidates;
  let candidate = pickThumbnailCandidate(remaining, THUMBNAIL_MAX_BYTES);
  let decodedOversize = false;
  while (candidate) {
    remaining = remaining.filter((entry) => entry !== candidate);
    try {
      const decoded = decodeImageCandidate(candidate, keys);
      if (decoded.data.length <= THUMBNAIL_MAX_BYTES) {
        const mime = imageMimeFor(decoded.data);
        return {
          kind: "image",
          mime,
          bytes: decoded.data.length,
          version: dat.getDatVersion(decoded.raw),
          tierCount: candidates.length,
          delivered: "thumbnail",
          image: { data: Buffer.from(decoded.data).toString("base64"), mimeType: mime },
        };
      }
      decodedOversize = true;
    } catch {
      // A corrupt or oversized tier must not hide smaller tiers.
    }
    candidate = pickThumbnailCandidate(remaining, THUMBNAIL_MAX_BYTES);
  }
  if (!eligible.length || decodedOversize) {
    return { kind: "image", tierCount: candidates.length, delivered: "metadata-only" };
  }
  throw realError("WECHAT_MEDIA_UNAVAILABLE", "image could not be decoded");
}

function mediaImage(descriptor, deliveryOptions) {
  const delivery = deliveryOptions?.delivery === "tool" ? "tool" : "full";
  const keys = imageKeys;
  if (!keys) {
    throw realError("WECHAT_IMAGE_KEY_REQUIRED", "image keys are not configured");
  }
  const options = init();
  const hint = datHint(descriptor);
  if (!hint) {
    throw realError("WECHAT_MEDIA_UNAVAILABLE", "image media hint was not found");
  }
  let files = [];
  for (let attempt = 0; attempt < 2; attempt += 1) {
    files = mediaIndex
      .findMediaByPrefix(getMediaIndex(options), hint)
      .filter((file) => /\.dat$/i.test(file));
    if (files.length) break;
    // An image cached after the index was built (normal for live traffic) is
    // invisible until it is rebuilt; refresh once per miss and retry.
    if (attempt === 0) invalidateMediaIndex();
  }
  if (!files.length) {
    throw realError("WECHAT_MEDIA_UNAVAILABLE", "image file is not cached locally");
  }
  let candidates;
  try {
    candidates = files
      .map((file) => ({ file, size: fs.statSync(file).size }))
      .sort((left, right) => right.size - left.size);
  } catch {
    throw realError("WECHAT_MEDIA_UNAVAILABLE", "image files could not be inspected");
  }
  if (delivery === "tool") {
    return mediaImageThumbnail(keys, candidates);
  }

  // Best-available first (hd -> original -> thumbnail), then fall back on a
  // decode failure; byte size alone never decides the tier.
  const ordered = orderImageCandidates(candidates);
  let source = null;
  let decoded = null;
  for (const candidate of ordered) {
    try {
      decoded = decodeImageCandidate(candidate, keys);
      source = candidate;
      break;
    } catch {
      // A corrupt or HEVC-only tier must not hide the tiers after it.
    }
  }
  if (!decoded || !source) {
    throw realError("WECHAT_MEDIA_UNAVAILABLE", "image could not be decoded");
  }
  const bytes = decoded.data.length;
  if (bytes > FULL_IMAGE_MAX_BYTES) {
    throw realError("WECHAT_MEDIA_UNAVAILABLE", "image exceeds the delivery limit");
  }
  const mime = imageMimeFor(decoded.data);
  const tier = tierForFile(source.file);
  const betterTierExisted = ordered.some(
    (candidate) => tierRank(tierForFile(candidate.file)) < tierRank(tier),
  );
  const degradedReason = degradedReasonFor({
    deliveredTier: tier,
    betterTierExisted,
    ffmpegAvailable: dat.ffmpegAvailable(),
  });
  return {
    kind: "image",
    mime,
    bytes,
    version: dat.getDatVersion(decoded.raw),
    tierCount: candidates.length,
    sourceBytes: source.size,
    tier,
    ...(degradedReason ? { degradedReason } : {}),
    dataUrl: `data:${mime};base64,${Buffer.from(decoded.data).toString("base64")}`,
  };
}

/**
 * Locate a cached MP4 under `<accountRoot>/msg/video` and return a bounded
 * descriptor. It carries no keys, no bytes, and no absolute file path; Main
 * re-validates the descriptor against the connected root before streaming.
 */
function videoCandidate(accountRoot, file) {
  if (!/\.mp4$/i.test(file)) {
    throw realError("WECHAT_MEDIA_UNSUPPORTED", "only cached MP4 is supported");
  }
  let root;
  let real;
  try {
    root = fs.realpathSync(accountRoot);
    real = fs.realpathSync(file);
  } catch {
    throw realError("WECHAT_MEDIA_UNAVAILABLE", "video file is not cached locally");
  }
  const relative = path.relative(root, real);
  const posix = relative.split(path.sep).join("/");
  if (
    !relative ||
    relative.startsWith("..") ||
    path.isAbsolute(relative) ||
    !posix.startsWith("msg/video/")
  ) {
    throw realError("WECHAT_PERMISSION_DENIED", "video path escapes the account cache");
  }
  let stat;
  try {
    stat = fs.statSync(real);
  } catch {
    throw realError("WECHAT_MEDIA_UNAVAILABLE", "video file is not cached locally");
  }
  if (!stat.isFile() || stat.size <= 0 || stat.size > VIDEO_MAX_BYTES) {
    throw realError("WECHAT_MEDIA_UNAVAILABLE", "video file is unavailable or too large");
  }
  return {
    kind: "video",
    accountRoot: root,
    relativePath: posix,
    mime: "video/mp4",
    bytes: stat.size,
    mtimeMs: stat.mtimeMs,
  };
}

/** Plain (never encrypted) image bytes as a data-URL poster, or null. */
function videoPoster(options, hint) {
  let best = null;
  for (const file of mediaIndex.findMediaByPrefix(getMediaIndex(options), hint)) {
    if (!/\.(jpe?g|png|webp)$/i.test(file)) continue;
    try {
      const stat = fs.statSync(file);
      if (!stat.isFile() || stat.size <= 0 || stat.size > VIDEO_POSTER_MAX_BYTES) continue;
      if (!best || stat.size > best.size) best = { file, size: stat.size };
    } catch {
      // A candidate that cannot be inspected must not hide the rest.
    }
  }
  if (!best) return null;
  try {
    const data = fs.readFileSync(best.file);
    let mime = null;
    if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
      mime = "image/jpeg";
    } else if (
      data.length >= 8 &&
      data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    ) {
      mime = "image/png";
    } else if (
      data.length >= 12 &&
      data.subarray(0, 4).toString("ascii") === "RIFF" &&
      data.subarray(8, 12).toString("ascii") === "WEBP"
    ) {
      mime = "image/webp";
    }
    if (!mime) return null;
    return { mime, dataUrl: `data:${mime};base64,${data.toString("base64")}` };
  } catch {
    return null;
  }
}

function createWavBuffer(pcmData, sampleRate = 24000, channels = 1) {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcmData.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * channels * 2, 28);
  header.writeUInt16LE(channels * 2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcmData.length, 40);
  return Buffer.concat([header, pcmData]);
}

async function readVoiceData(options, descriptor) {
  const mediaDbs = dbSession
    .listAllDbFiles(options.dbStoragePath)
    .filter((file) => /(?:^|[\\/])media_\d+\.db$/i.test(file));
  let found = null;

  await dbSession.withState(options, (state) => {
    for (const sourceDb of mediaDbs) {
      if (found) break;
      try {
        dbSession.withPlainDb(state, sourceDb, (db) => {
          const hasTable = db
            .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'VoiceInfo'")
            .all();
          if (!hasTable.length) return;

          if (descriptor.serverId && descriptor.serverId !== "0") {
            const byServer = db
              .prepare("SELECT voice_data FROM VoiceInfo WHERE CAST(svr_id AS TEXT) = ?")
              .get(String(descriptor.serverId));
            if (byServer?.voice_data) {
              found = byServer.voice_data;
              return;
            }
          }
          const byLocal = db
            .prepare("SELECT voice_data FROM VoiceInfo WHERE local_id = ? AND create_time = ?")
            .get(Number(descriptor.localId), Number(descriptor.createTime));
          if (byLocal?.voice_data) {
            found = byLocal.voice_data;
          }
        });
      } catch {
        // A media database this key cannot open must not hide the others.
      }
    }
  });

  if (!found) {
    throw realError("WECHAT_MEDIA_UNAVAILABLE", "voice data was not found");
  }
  return found;
}

async function mediaVoice(descriptor, deliveryOptions) {
  const delivery = deliveryOptions?.delivery === "tool" ? "tool" : "full";
  const options = init();
  const raw = await readVoiceData(options, descriptor);
  if (delivery === "tool") {
    return { kind: "voice", available: true, delivered: "metadata-only" };
  }
  let silkWasm;
  try {
    silkWasm = require("silk-wasm");
  } catch {
    throw realError("WECHAT_MEDIA_UNAVAILABLE", "SILK decoder is unavailable");
  }
  let decoded;
  try {
    decoded = await silkWasm.decode(Buffer.from(raw), 24000);
  } catch {
    throw realError("WECHAT_MEDIA_UNAVAILABLE", "voice could not be decoded");
  }
  if (!decoded?.data) {
    throw realError("WECHAT_MEDIA_UNAVAILABLE", "voice decode returned no PCM data");
  }
  const wav = createWavBuffer(Buffer.from(decoded.data), 24000);
  if (wav.length > 10 * 1024 * 1024) {
    throw realError("WECHAT_MEDIA_UNAVAILABLE", "voice exceeds the delivery limit");
  }
  return {
    kind: "voice",
    mime: "audio/wav",
    bytes: wav.length,
    dataUrl: `data:audio/wav;base64,${wav.toString("base64")}`,
  };
}

/** Locate a cached video for a message descriptor; delivery stays host-owned. */
async function mediaVideo(descriptor) {
  const options = init();
  const accountRoot = path.dirname(options.dbStoragePath);
  const hint = datHint(descriptor);
  if (!hint) {
    throw realError("WECHAT_MEDIA_UNAVAILABLE", "video media hint was not found");
  }
  // Try every MP4 candidate: one outside `msg/video` must not mask the cached
  // video. `videoCandidate` keeps the specific locator error for direct
  // checks; once every candidate failed, the renderer only needs to know that
  // no playable cached video exists.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    // A cached thumbnail is optional decoration; a missing or unreadable
    // poster never blocks the playable video behind it.
    const poster = videoPoster(options, hint);
    for (const file of videoCandidates(options, hint)) {
      try {
        const located = videoCandidate(accountRoot, file);
        return poster ? { ...located, poster } : located;
      } catch {
        // Rejecting one candidate must not hide the ones the index lists after
        // it; the final failure below is the single "no cached video" verdict.
      }
    }
    // A video cached after the index was built is invisible until it is
    // rebuilt; refresh once per miss and retry before failing.
    if (attempt === 0) invalidateMediaIndex();
  }
  throw realError("WECHAT_MEDIA_UNAVAILABLE", "video file is not cached locally");
}

module.exports = {
  configure,
  init,
  preflight,
  status,
  listSessions,
  listContacts,
  contactAvatar,
  listMessages,
  listMessagesAround,
  hasMessageFts,
  hasMediaRoot,
  ffmpegAvailable,
  searchMessages,
  mediaImage,
  mediaVideo,
  mediaVoice,
  videoCandidate,
  pickThumbnailCandidate,
  THUMBNAIL_MAX_BYTES,
  VIDEO_MAX_BYTES,
  VIDEO_POSTER_MAX_BYTES,
};
