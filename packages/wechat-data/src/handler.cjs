/**
 * Handler for the WeChat data service.
 *
 * All state lives inside one `createHandler` closure: the in-memory fixture
 * database, the connected read-only adapter, and the media descriptor cache.
 * The service starts idle. Nothing is read from the environment or from disk
 * at module load, and key material only ever exists in memory.
 */
const { enableStagedVendor } = require("./vendor-paths.cjs");
enableStagedVendor();

const path = require("node:path");
const scope = require("./scope.cjs");
const { normalizeKeyRing } = require("./key-ring.cjs");
const {
  parseAppCard,
  parseFileCard,
  parseVideoDurationSec,
  parseQuote,
  parseForward,
  parseAppMessage,
  parseSystemText,
  composeDisplayText,
} = require("./app-message.cjs");
const { deriveImageKeys } = require("./image-key-derive.cjs");

const MAX_DATA_ROOT_LENGTH = 32 * 1024;
const IMAGE_AES_KEY_LENGTH = 16;

const TOOL_TEXT_CAP_BYTES = 64 * 1024;
const TOOL_SESSION_LIMIT_DEFAULT = 50;
const TOOL_SESSION_LIMIT_MAX = 100;
const TOOL_MESSAGE_LIMIT_DEFAULT = 20;
const TOOL_MESSAGE_LIMIT_MAX = 50;
const TOOL_TITLE_MAX = 200;
const TOOL_MESSAGE_TEXT_MAX = 2000;
const TOOL_CONTACT_LIMIT_DEFAULT = 20;
const TOOL_CONTACT_LIMIT_MAX = 50;
const TOOL_SEARCH_LIMIT_DEFAULT = 10;
const TOOL_SEARCH_LIMIT_MAX = 20;
const TOOL_QUERY_MAX = 200;
const SESSION_SEARCH_SCAN_MAX = 500;
const MESSAGE_SEARCH_LIMIT_DEFAULT = 20;
const MESSAGE_SEARCH_LIMIT_MAX = 50;
const MESSAGE_SEARCH_SNIPPET_MAX = 200;

/** The session row's last-message preview stays a bounded one-liner. */
const SESSION_PREVIEW_MAX = 120;

/** The typed latest-message window is wider than the model-facing tool cap. */
const MESSAGES_LIST_LIMIT_DEFAULT = 10;
const MESSAGES_LIST_LIMIT_MAX = 500;

const CONTACT_LIMIT_DEFAULT = 200;
const CONTACT_LIMIT_MAX = 500;
const CONTACT_USERNAME_MAX_LENGTH = 256;
const CONTACT_AVATAR_MAX_BYTES = 512 * 1024;

const FIXTURE_SESSIONS = [
  ["group-product", "产品交流群", "group", 3, 1_796_000_300_000],
  ["direct-customer-a", "客户 A", "direct", 1, 1_796_000_200_000],
  ["official-notice", "公众号通知", "official", 0, 1_796_000_100_000],
];
const FIXTURE_MESSAGES = [
  ["m1", "group-product", "客户 A", "text", "这个型号还有货吗？", 1_796_000_100_000],
  ["m2", "group-product", "客服", "text", "有货，今天可以发。", 1_796_000_200_000],
  ["m3", "group-product", "客户 B", "text", "帮我留两件。", 1_796_000_300_000],
  ["m4", "direct-customer-a", "客户 A", "text", "下午能到吗？", 1_796_000_200_000],
  ["m5", "official-notice", "公众号通知", "text", "本周活动已开始。", 1_796_000_100_000],
];
/** Synthetic contacts: one friend, one group, one official account. */
const FIXTURE_CONTACTS = [
  {
    username: "wxid_fixture_friend",
    alias: "fixture-friend",
    nick_name: "示例好友",
    remark: "示例客户",
  },
  { username: "88888888@chatroom", nick_name: "示例群聊" },
  { username: "gh_fixture_official", nick_name: "示例公众号" },
];

function loadDatabase() {
  try {
    return require("better-sqlite3-multiple-ciphers");
  } catch (error) {
    if (error?.code !== "MODULE_NOT_FOUND") throw error;
    return require(path.join(__dirname, "../vendor/better-sqlite3-multiple-ciphers"));
  }
}

/** Fixture data is served only after an explicit fixture connect (tests). */
function createFixtureStore() {
  const Database = loadDatabase();
  const db = new Database(":memory:");
  db.exec(`
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      kind TEXT NOT NULL,
      unread INTEGER NOT NULL,
      last_message_at INTEGER NOT NULL
    );
    CREATE TABLE messages (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      sender TEXT NOT NULL,
      kind TEXT NOT NULL,
      text TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
  `);

  const insertSession = db.prepare(
    "INSERT INTO sessions (id, title, kind, unread, last_message_at) VALUES (?, ?, ?, ?, ?)",
  );
  for (const session of FIXTURE_SESSIONS) insertSession.run(...session);

  const insertMessage = db.prepare(
    "INSERT INTO messages (id, session_id, sender, kind, text, created_at) VALUES (?, ?, ?, ?, ?, ?)",
  );
  for (const message of FIXTURE_MESSAGES) insertMessage.run(...message);

  const listSessions = db.prepare(
    "SELECT id, title, kind, unread, last_message_at AS lastMessageAt FROM sessions ORDER BY last_message_at DESC LIMIT ?",
  );
  const listMessages = db.prepare(
    "SELECT id, session_id AS sessionId, sender, kind, text, created_at AS createdAt FROM messages WHERE session_id = ? ORDER BY created_at ASC LIMIT ?",
  );
  // The session row's direction field needs the thread's newest fixture row;
  // the fixture rows are already summaries (`sender === "客服"` is the account
  // side), unlike the real reader's raw rows.
  const latestMessage = db.prepare(
    "SELECT id, session_id AS sessionId, sender, kind, text, created_at AS createdAt FROM messages WHERE session_id = ? ORDER BY created_at DESC LIMIT 1",
  );
  // The watermark row itself counts as seen, so "unseen" is strictly newer.
  const listMessagesSince = db.prepare(
    "SELECT id, session_id AS sessionId, sender, kind, text, created_at AS createdAt FROM messages WHERE session_id = ? AND created_at > ? ORDER BY created_at ASC LIMIT ?",
  );

  return {
    listSessions: (limit) => listSessions.all(limit),
    listMessages: (sessionId, limit) => listMessages.all(sessionId, limit),
    latestMessage: (sessionId) => latestMessage.get(sessionId),
    listMessagesSince: (sessionId, sinceMs, limit) =>
      listMessagesSince.all(sessionId, sinceMs, limit),
    counts: {
      sessions: FIXTURE_SESSIONS.length,
      messages: FIXTURE_MESSAGES.length,
      sqlite: db.prepare("SELECT sqlite_version() AS version").get().version,
    },
  };
}

function mapSession(row) {
  const type = String(row.sessionType ?? "");
  const kind =
    type === "group"
      ? "group"
      : type === "official"
        ? "official"
        : type === "private"
          ? "direct"
          : "official";
  const last = Number(row["最后时间"] ?? 0);
  const session = {
    id: String(row["会话"] ?? ""),
    title: String(row["显示名"] ?? row["会话"] ?? ""),
    kind,
    unread: Number(row["未读"] ?? 0),
    lastMessageAt: last > 0 && last < 1e12 ? last * 1000 : last,
  };
  // The reader already carries the retained summary and its sender; they stay
  // optional so a fixture without them never claims an empty preview.
  const preview = String(row["摘要"] ?? "").trim();
  if (preview) session.lastMessagePreview = truncateText(preview, SESSION_PREVIEW_MAX);
  const lastSender = String(row["最后发送者"] ?? "").trim();
  if (lastSender) session.lastSender = truncateText(lastSender, TOOL_TITLE_MAX);
  return session;
}

/** Session search matches the display title or the session id, case-insensitively. */
function matchesSessionQuery(session, query) {
  return (
    String(session.title ?? "").toLowerCase().includes(query) ||
    String(session.id ?? "").toLowerCase().includes(query)
  );
}

/**
 * One bounded contact summary. The raw row's description, avatar URL, and
 * session classification never cross the data channel; an empty username
 * drops the row because it cannot address anything.
 */
function contactKind(row, username) {
  const kind = String(row.sessionType ?? "").toLowerCase();
  if (kind === "group" || kind === "official") return kind;
  if (username.endsWith("@chatroom")) return "group";
  if (username.startsWith("gh_")) return "official";
  return "direct";
}

function contactSortLetter(row, displayName) {
  const raw = String(row.py_initial ?? "").trim().toUpperCase();
  if (/^[A-Z]$/.test(raw[0] ?? "")) return raw[0];
  const first = displayName.trim()[0] ?? "";
  if (/^[A-Za-z]$/.test(first)) return first.toUpperCase();
  return "#";
}

function contactSortKey(row, displayName) {
  return String(row.quan_pin ?? "").trim() || displayName;
}

function mapContact(row) {
  const username = String(row.username ?? "").trim();
  if (!username) return null;
  const remark = String(row.remark ?? "").trim();
  const nickname = String(row.nick_name ?? "").trim();
  const alias = String(row.alias ?? "").trim();
  const displayName =
    String(row.displayName ?? "").trim() || remark || nickname || alias || username;
  return {
    id: username,
    username,
    displayName,
    ...(remark ? { remark } : {}),
    ...(nickname ? { nickname } : {}),
    ...(alias ? { alias } : {}),
    kind: contactKind(row, username),
    sortLetter: contactSortLetter(row, displayName),
    sortKey: contactSortKey(row, displayName),
  };
}

function detectContactAvatarMime(buffer) {
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return "image/png";
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "image/jpeg";
  }
  if (buffer.length >= 6 && buffer.subarray(0, 4).toString("ascii") === "GIF8") {
    return "image/gif";
  }
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    buffer.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }
  return null;
}

function contactMatches(contact, query) {
  if (!query) return true;
  return [
    contact.displayName,
    contact.remark,
    contact.nickname,
    contact.alias,
    contact.username,
  ].some(
    (value) => typeof value === "string" && value.toLowerCase().includes(query),
  );
}

function mapMessageKind(localType) {
  switch (Number(localType)) {
    case 1:
      return "text";
    case 3:
      return "image";
    case 34:
      return "voice";
    case 43:
      return "video";
    case 49:
      return "file";
    default:
      return "other";
  }
}

function isOptionalImageKeys(value) {
  if (value === undefined || value === null) return true;
  if (typeof value !== "object" || Array.isArray(value)) return false;
  return (
    typeof value.xorKey === "number" &&
    Number.isFinite(value.xorKey) &&
    typeof value.aesKey === "string" &&
    value.aesKey.length === IMAGE_AES_KEY_LENGTH
  );
}

function clampLimit(value, fallback, max) {
  const numeric = Number(value ?? fallback) || fallback;
  return Math.max(1, Math.min(max, numeric));
}

/** Tool limits use their own range: an explicit 0 clamps to 1, not the default. */
function clampToolLimit(value, fallback, max) {
  const numeric = Number(value ?? fallback);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.max(1, Math.min(max, Math.floor(numeric)));
}

/** Contact pages clamp into a fixed window; an explicit 0 still reads one row. */
function clampContactLimit(value) {
  const numeric = Number(value ?? CONTACT_LIMIT_DEFAULT);
  if (!Number.isFinite(numeric)) return CONTACT_LIMIT_DEFAULT;
  return Math.max(1, Math.min(CONTACT_LIMIT_MAX, Math.floor(numeric)));
}

function truncateText(value, max) {
  const text = String(value ?? "");
  return text.length > max ? text.slice(0, max) : text;
}

/**
 * Serialize a tool payload under the 64 KiB text cap, shrinking the delivered
 * items first. `build(count, capped)` must grow monotonically with `count`; it
 * includes the final `truncated` flag so the cap reflects the delivered text.
 */
function boundToolText(build, itemCount) {
  const fullText = JSON.stringify(build(itemCount, false));
  if (Buffer.byteLength(fullText, "utf8") <= TOOL_TEXT_CAP_BYTES) return fullText;
  let low = 0;
  let high = itemCount - 1;
  let best = null;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const text = JSON.stringify(build(mid, true));
    if (Buffer.byteLength(text, "utf8") <= TOOL_TEXT_CAP_BYTES) {
      best = text;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return best ?? JSON.stringify(build(0, true));
}

function createHandler({
  realFactory = () => require("./real.cjs"),
  keyAcquirer = (options) => require("./key-provider-acquire.cjs").acquireKeyRing(options),
  imageKeyDeriver = (params) => deriveImageKeys(params),
} = {}) {
  let real = null;
  let fixture = false;
  let configured = false;
  let connectedRoot = null;
  let coverage = null;
  let fixtureStore = null;
  const mediaDescriptors = new Map();

  const fail = (code, message) => ({ ok: false, error: { code, message } });

  function reset() {
    real = null;
    fixture = false;
    configured = false;
    connectedRoot = null;
    coverage = null;
    mediaDescriptors.clear();
  }

  function ensureFixtureStore() {
    if (!fixtureStore) fixtureStore = createFixtureStore();
    return fixtureStore;
  }

  function mapMessage(sessionId, row, index) {
    const localId = Number(row.localId ?? 0);
    const serverId =
      row.serverId === null || row.serverId === undefined ? null : String(row.serverId);
    const createTime = Number(row.createTime ?? 0);
    const localType = Number(row.localType ?? 0);
    const mediaKind =
      localType === 3 ? "image" : localType === 34 ? "voice" : localType === 43 ? "video" : null;
    const mediaId = mediaKind
      ? serverId && serverId !== "0"
        ? `srv:${serverId}`
        : `${sessionId}:${localId || index}`
      : null;
    if (mediaId) {
      mediaDescriptors.set(mediaId, {
        sessionId,
        localId,
        serverId,
        createTime,
        localType,
        content: row.content,
        packedInfoBase64: row.packedInfoBase64,
        mediaKind,
      });
    }
    const parsedTime =
      Number.isFinite(createTime) && createTime > 0
        ? createTime * 1000
        : Date.parse(String(row.time ?? "").replace(/\//g, "-"));
    // A quote/forward/app card is the outer appmsg; the plain-card and file
    // parsers only run when no richer semantic claimed the row. System events
    // and stickers do not carry an appmsg envelope.
    const rich =
      parseQuote(row.rawContent) ??
      parseForward(row.rawContent) ??
      parseAppMessage(row.rawContent);
    const localTypeNumber = Number(localType);
    const systemText =
      localTypeNumber === 10000 || localTypeNumber === 10002
        ? parseSystemText(row.rawContent || row.content)
        : null;
    const sticker =
      localTypeNumber === 47 ? { animated: true } : undefined;
    const message = {
      id: serverId && serverId !== "0" ? `srv:${serverId}` : `${sessionId}:${localId || index}`,
      sessionId,
      sender: String(row.sender ?? ""),
      kind: mapMessageKind(localType),
      text:
        rich?.text ||
        (systemText ?? String(row.content ?? "").slice(0, 4000)),
      createdAt: Number.isFinite(parsedTime) ? parsedTime : 0,
      timeText: String(row.time ?? ""),
      mediaId,
      mediaKind,
      ...(rich?.quote ? { quote: rich.quote } : {}),
      ...(rich?.forward ? { forward: rich.forward } : {}),
      ...(rich?.app ? { app: rich.app } : {}),
      ...(systemText ? { system: { text: systemText } } : {}),
      ...(sticker ? { sticker } : {}),
    };
    // The reader marks the account's own messages; a row without the flag
    // keeps the field absent instead of claiming a direction.
    if (typeof row.isSend === "boolean") message.isSend = row.isSend;
    // The raw sender identity drives the local head-image lookup; display
    // names never address the avatar database.
    const senderUsername = String(row.senderRaw ?? "").trim();
    if (senderUsername) message.senderUsername = truncateText(senderUsername, TOOL_TITLE_MAX);
    if (!rich && !systemText && !sticker) {
      const card = parseAppCard(row.rawContent);
      if (card) message.card = card;
      if (message.kind === "file") {
        const file = parseFileCard(row.rawContent);
        if (file) message.file = file;
      }
      if (message.kind === "video") {
        const durationSec = parseVideoDurationSec(row.rawContent);
        if (durationSec !== undefined) message.videoDurationSec = durationSec;
      }
    }
    message.displayText = composeDisplayText(message);
    return message;
  }

  /**
   * The mapped row closest to the requested moment. Ties prefer the earlier
   * timestamp so a hit exactly on a second boundary does not jump past its
   * own row; the mapped id keeps the result stable for the renderer.
   */
  function pickFocusMessageId(messages, focusAt) {
    let best = null;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const message of messages) {
      const distance = Math.abs(message.createdAt - focusAt);
      if (
        distance < bestDistance ||
        (distance === bestDistance && best !== null && message.createdAt < best.createdAt)
      ) {
        best = message;
        bestDistance = distance;
      }
    }
    return best ? best.id : null;
  }

  /**
   * Fixture counterpart of the reader's around window: the fixture rows are
   * already summaries, so take up to `limit` rows with the anchor at or
   * before the requested moment (or the first row when the moment precedes
   * them all), then center the slice on that anchor.
   */
  function fixtureFocusWindow(rows, focusAt, limit) {
    if (!rows.length) return { messages: [], focusMessageId: null };
    let anchor = rows.length - 1;
    for (let index = 0; index < rows.length; index += 1) {
      if (rows[index].createdAt > focusAt) {
        anchor = Math.max(0, index - 1);
        break;
      }
    }
    const half = Math.ceil(limit / 2);
    let start = Math.max(0, anchor - half + 1);
    let end = Math.min(rows.length, start + limit);
    start = Math.max(0, end - limit);
    const messages = rows.slice(start, end);
    return { messages, focusMessageId: pickFocusMessageId(messages, focusAt) };
  }

  async function connect(rawParams) {
    const params = rawParams && typeof rawParams === "object" ? rawParams : {};
    if (params.fixture === true) {
      reset();
      fixture = true;
      configured = true;
      return { ok: true, data: { mode: "fixture", configured: true } };
    }
    // P1-A envelope, P0 passphrase-only ring, or P0 legacy flat map: all fold
    // into one canonical record before the adapter sees them.
    const keyRing = normalizeKeyRing(params.keyRing);
    if (
      typeof params.dataRoot !== "string" ||
      !params.dataRoot.trim() ||
      params.dataRoot.length > MAX_DATA_ROOT_LENGTH ||
      !keyRing ||
      !isOptionalImageKeys(params.imageKeys)
    ) {
      return fail("WECHAT_CONNECTION_INVALID", "invalid connection payload");
    }
    try {
      const instance = realFactory();
      instance.configure({
        dataRoot: params.dataRoot,
        keyRing,
        imageKeys: params.imageKeys,
      });
      instance.init();
      const status = instance.status();
      reset();
      real = instance;
      connectedRoot = params.dataRoot;
      coverage = status && typeof status.coverage === "object" ? status.coverage : null;
      configured = true;
      return { ok: true, data: status };
    } catch (error) {
      reset();
      return fail(
        typeof error?.code === "string" ? error.code : "WECHAT_CONNECTION_INVALID",
        "connection could not be verified",
      );
    }
  }

  async function listSessions(limit, params) {
    // A search reads a bounded window of the account's sessions, filters,
    // then applies the caller's limit; an empty query keeps the latest page.
    const query = String(params.query ?? "").trim().toLowerCase();
    const scanLimit = query ? SESSION_SEARCH_SCAN_MAX : limit;
    const includeLastDirection = params.includeLastDirection === true;
    if (!real) {
      const store = ensureFixtureStore();
      const rows = store.listSessions(scanLimit);
      const sessions = (query ? rows.filter((row) => matchesSessionQuery(row, query)) : rows).slice(
        0,
        limit,
      );
      if (includeLastDirection) fillFixtureLastDirections(store, sessions);
      return {
        ok: true,
        data: { sessions, nextCursor: null },
      };
    }
    const preflight = real.preflight();
    if (!preflight.required.session || !preflight.required.contact) {
      const requiredInvalid =
        preflight.invalid.includes("session/session.db") ||
        preflight.invalid.includes("contact/contact.db");
      return fail(
        requiredInvalid ? "WECHAT_KEY_INVALID" : "WECHAT_KEY_PARTIAL",
        "required WeChat database keys are not verified",
      );
    }
    const rows = await real.listSessions(scanLimit);
    const mapped = rows.slice(0, scanLimit).map(mapSession);
    const sessions = (
      query ? mapped.filter((session) => matchesSessionQuery(session, query)) : mapped
    ).slice(0, limit);
    // The direction of a thread can only be read when its message database
    // is verified; without it the rows stay as they are, fields absent.
    if (includeLastDirection && preflight.required.message) {
      await fillLastDirections(sessions);
    }
    return {
      ok: true,
      data: { sessions, coverage: preflight, nextCursor: null },
    };
  }

  /**
   * Opt-in `lastMessageIsSend`/`lastMessageKind` for the returned session page
   * (waiting-for-reply derivation, spec 06 §6.1). The reads are bounded to the
   * page; one unreadable thread skips its own row's fields instead of failing
   * the whole page, so the renderer never guesses a direction.
   */
  async function fillLastDirections(sessions) {
    for (const session of sessions) {
      try {
        const rows = await real.listMessages(session.id, 1);
        const mapped = rows.map((row, index) => mapMessage(session.id, row, index));
        const last = mapped[mapped.length - 1];
        if (!last) continue;
        session.lastMessageIsSend = last.isSend === true;
        session.lastMessageKind = last.kind;
        if (last.system) session.lastMessageSemantic = "system";
        else if (last.forward) session.lastMessageSemantic = "forward";
        else if (last.app) session.lastMessageSemantic = "app";
        else if (last.sticker) session.lastMessageSemantic = "sticker";
      } catch {
        // Skipped fields are the deliberate degradation; the row stays.
      }
    }
  }

  /** Fixture counterpart: the store's newest row names the direction. */
  function fillFixtureLastDirections(store, sessions) {
    for (const session of sessions) {
      const last = store.latestMessage(session.id);
      if (!last) continue;
      session.lastMessageIsSend = last.sender === "客服";
      session.lastMessageKind = last.kind;
    }
  }

  /**
   * Shared real-mode contact read for `contacts.list` and
   * `tools.list_contacts`: the contact key gate, the raw rows, and the
   * preflight coverage. The callers keep their own mapping, filtering, limits,
   * and payloads; a key problem is an explicit error, never an empty page.
   */
  async function readRealContacts() {
    const preflight = real.preflight();
    if (!preflight.required.contact) {
      const contactInvalid = preflight.invalid.includes("contact/contact.db");
      return {
        failure: fail(
          contactInvalid ? "WECHAT_KEY_INVALID" : "WECHAT_KEY_PARTIAL",
          "contact database keys are not verified",
        ),
      };
    }
    try {
      return { rows: await real.listContacts(), coverage: preflight };
    } catch (error) {
      return { failure: toolError(error, "WeChat contacts could not be read") };
    }
  }

  /**
   * Optional local avatar for one contact. A missing database, key, entry, or
   * unsupported image is a null avatar, never a page failure: the renderer
   * falls back to its monogram, and no path or remote URL crosses the channel.
   */
  async function getContactAvatar(params) {
    const username = String(params.username ?? "").trim();
    if (!username || username.length > CONTACT_USERNAME_MAX_LENGTH) {
      return fail("INVALID_ARGUMENT", "username required");
    }
    if (!real) return { ok: true, data: { avatar: null } };
    try {
      const preflight = real.preflight();
      if (!preflight.required.contact) return { ok: true, data: { avatar: null } };
      const buffer = await real.contactAvatar(username);
      if (!Buffer.isBuffer(buffer) || buffer.length === 0 || buffer.length > CONTACT_AVATAR_MAX_BYTES) {
        return { ok: true, data: { avatar: null } };
      }
      const mime = detectContactAvatarMime(buffer);
      if (!mime) return { ok: true, data: { avatar: null } };
      return {
        ok: true,
        data: {
          avatar: {
            mime,
            bytes: buffer.length,
            dataUrl: `data:${mime};base64,${buffer.toString("base64")}`,
          },
        },
      };
    } catch {
      return { ok: true, data: { avatar: null } };
    }
  }

  /**
   * Bounded contact page: map, filter by the query across the display fields,
   * then cap. A missing/invalid contact key is an explicit error, not an
   * empty list; fixture mode serves synthetic rows and no coverage.
   */
  async function getContacts(params) {
    const limit = clampContactLimit(params.limit);
    const query = String(params.query ?? "").trim().toLowerCase();
    let rows;
    let coverage;
    if (!real) {
      rows = FIXTURE_CONTACTS;
    } else {
      const read = await readRealContacts();
      if (read.failure) return read.failure;
      rows = read.rows;
      coverage = read.coverage;
    }
    const contacts = rows
      .map(mapContact)
      .filter((contact) => contact && contactMatches(contact, query))
      .slice(0, limit);
    const data = { contacts, nextCursor: null };
    if (coverage) data.coverage = coverage;
    return { ok: true, data };
  }

  async function listMessages(params) {
    const sessionId = String(params.sessionId ?? "").trim();
    if (!sessionId) {
      return fail("INVALID_ARGUMENT", "sessionId required");
    }
    // The thread may grow its latest window in bounded steps; tools keep
    // their own narrower cap through `clampToolLimit`.
    const limit = clampLimit(
      params.limit,
      MESSAGES_LIST_LIMIT_DEFAULT,
      MESSAGES_LIST_LIMIT_MAX,
    );
    const hasFocus = params.focusAt !== undefined && params.focusAt !== null;
    const focusAt = hasFocus ? Number(params.focusAt) : null;
    if (hasFocus && (!Number.isFinite(focusAt) || focusAt <= 0)) {
      return fail("INVALID_ARGUMENT", "focusAt must be a positive timestamp");
    }
    if (!real) {
      if (focusAt === null) {
        return {
          ok: true,
          data: { messages: ensureFixtureStore().listMessages(sessionId, limit), nextCursor: null },
        };
      }
      const rows = ensureFixtureStore().listMessages(sessionId, MESSAGES_LIST_LIMIT_MAX);
      const window = fixtureFocusWindow(rows, focusAt, limit);
      return {
        ok: true,
        data: {
          messages: window.messages,
          focusMessageId: window.focusMessageId,
          nextCursor: null,
        },
      };
    }
    const preflight = real.preflight();
    if (!preflight.required.message) {
      const messageInvalid = preflight.invalid.some((label) => label.startsWith("message/"));
      return fail(
        messageInvalid ? "WECHAT_KEY_INVALID" : "WECHAT_KEY_PARTIAL",
        "message database keys are not verified",
      );
    }
    const rows =
      focusAt === null
        ? await real.listMessages(sessionId, limit)
        : await real.listMessagesAround(sessionId, focusAt, limit);
    const messagePartial = [...preflight.missing, ...preflight.invalid, ...preflight.skipped].some(
      (label) => label.startsWith("message/"),
    );
    if (!rows.length && messagePartial) {
      return fail("WECHAT_KEY_PARTIAL", "message database coverage is incomplete");
    }
    const messages = rows.map((row, index) => mapMessage(sessionId, row, index));
    const data = {
      messages,
      coverage: preflight,
      nextCursor: null,
    };
    if (focusAt !== null) {
      data.focusMessageId = pickFocusMessageId(messages, focusAt);
    }
    return { ok: true, data };
  }

  /**
   * The oldest unseen window for the issue engine: mapped messages strictly
   * newer than the watermark, oldest first. A row exactly at the watermark
   * counts as already seen. `truncated` means the caller must cycle again:
   * unseen rows remain beyond the window, or the bounded reader window does
   * not reach back to the watermark and coverage is incomplete.
   */
  async function messagesSince(params) {
    const sessionId = String(params.sessionId ?? "").trim();
    const sinceMs = Number(params.sinceMs);
    if (!sessionId) return fail("INVALID_ARGUMENT", "sessionId required");
    if (!Number.isFinite(sinceMs) || sinceMs < 0) {
      return fail("INVALID_ARGUMENT", "sinceMs must be a non-negative timestamp");
    }
    const limit = clampLimit(params.limit, 200, MESSAGES_LIST_LIMIT_MAX);
    if (!real) {
      // One row past the window proves unseen rows remain; a single query
      // per call serves both the delivered page and the flag.
      const rows = ensureFixtureStore().listMessagesSince(sessionId, sinceMs, limit + 1);
      return {
        ok: true,
        data: {
          messages: rows.slice(0, limit),
          truncated: rows.length > limit,
          nextCursor: null,
        },
      };
    }
    const preflight = real.preflight();
    if (!preflight.required.message) {
      return fail("WECHAT_KEY_PARTIAL", "message database keys are not verified");
    }
    const window = (await real.listMessages(sessionId, MESSAGES_LIST_LIMIT_MAX)).map((row, index) =>
      mapMessage(sessionId, row, index),
    );
    const unseen = window
      .filter((row) => Number(row.createdAt ?? 0) > sinceMs)
      .sort((left, right) => left.createdAt - right.createdAt);
    // The reader returns the newest bounded window oldest-first: if even its
    // first row is newer than the watermark, older unseen rows may have
    // fallen out of the window.
    const readerCut =
      window.length >= MESSAGES_LIST_LIMIT_MAX && Number(window[0]?.createdAt ?? 0) > sinceMs;
    const page = unseen.slice(0, limit);
    const truncated = readerCut || unseen.length > page.length;
    return { ok: true, data: { messages: page, truncated, nextCursor: null } };
  }

  /**
   * Shared real-mode message search for `messages.search` and
   * `tools.search_messages`: the message key gate, the FTS availability gate,
   * the raw reader call, and the preflight coverage. The caller owns the
   * reader window (the search tool asks for one extra row to detect a
   * saturated page) and the payload shape; every reader failure becomes a
   * stable code instead of a raw error.
   */
  async function readRealMessageSearch(query, limit) {
    const preflight = real.preflight();
    if (!preflight.required.message) {
      const messageInvalid = preflight.invalid.some((label) => label.startsWith("message/"));
      return {
        failure: fail(
          messageInvalid ? "WECHAT_KEY_INVALID" : "WECHAT_KEY_PARTIAL",
          "message database keys are not verified",
        ),
      };
    }
    // A present-but-undecryptable FTS database would make the reader throw;
    // report the stable not-ready hint instead of a service failure. Other
    // coverage gaps (missing keys, unreadable pages) keep their own codes.
    const ftsIndexInvalid = preflight.invalid.some(
      (label) => label === "message/message_fts.db" || label === "message_fts.db",
    );
    if (ftsIndexInvalid) {
      return { failure: fail("WECHAT_INDEX_NOT_READY", "message search index is not available") };
    }
    let hasFts;
    try {
      hasFts = await real.hasMessageFts();
    } catch (error) {
      return { failure: toolError(error, "message search index is not available") };
    }
    if (!hasFts) {
      return { failure: fail("WECHAT_INDEX_NOT_READY", "message search index is not available") };
    }
    let rows;
    try {
      rows = await real.searchMessages(query, limit);
    } catch (error) {
      return { failure: toolError(error) };
    }
    const hits = rows
      .map((row) => {
        const seconds = Number(row.time ?? 0);
        return {
          sessionId: String(row.sessionIdRaw ?? ""),
          sessionTitle: String(row.sessionTitle ?? ""),
          sender: String(row.sender ?? ""),
          text: truncateText(row.content, MESSAGE_SEARCH_SNIPPET_MAX),
          createdAt: Number.isFinite(seconds) ? seconds * 1000 : 0,
        };
      })
      // Rows without a raw session id cannot open a thread, so they never
      // become hits.
      .filter((hit) => hit.sessionId.length > 0)
      // Each FTS content table is read oldest-first and the tables are
      // concatenated, so order the merged window newest-first.
      .sort((a, b) => b.createdAt - a.createdAt);
    return { hits, coverage: preflight };
  }

  /**
   * Message-body search runs against WeChat's FTS index only. A missing or
   * undecryptable index is a stable, generic `WECHAT_INDEX_NOT_READY` (no
   * path); the caller shows a hint instead of retrying with a full-table scan.
   */
  async function getMessageSearch(params) {
    const query = String(params.query ?? "").trim();
    if (!query) {
      return { ok: true, data: { messages: [], nextCursor: null } };
    }
    const limit = clampLimit(
      params.limit,
      MESSAGE_SEARCH_LIMIT_DEFAULT,
      MESSAGE_SEARCH_LIMIT_MAX,
    );
    if (!real) {
      const lowered = query.toLowerCase();
      const titles = new Map(FIXTURE_SESSIONS.map(([id, title]) => [id, title]));
      const messages = FIXTURE_MESSAGES.filter((message) =>
        String(message[4]).toLowerCase().includes(lowered),
      )
        // The fixture mirrors the real reader's contract: newest hits first,
        // so the limit keeps the newest fixtures too.
        .sort((a, b) => b[5] - a[5])
        .slice(0, limit)
        .map(([, sessionId, sender, , text, createdAt]) => ({
          sessionId,
          sessionTitle: titles.get(sessionId) ?? sessionId,
          sender,
          snippet: truncateText(text, MESSAGE_SEARCH_SNIPPET_MAX),
          createdAt,
        }));
      return { ok: true, data: { messages, nextCursor: null } };
    }
    const shared = await readRealMessageSearch(query, limit);
    if (shared.failure) return shared.failure;
    // The shared reader already ordered the hits newest-first, so the page
    // keeps the newest ones the caller asked for; the UI payload names the
    // clipped body `snippet`.
    const messages = shared.hits.slice(0, limit).map((hit) => ({
      sessionId: hit.sessionId,
      sessionTitle: hit.sessionTitle,
      sender: hit.sender,
      snippet: hit.text,
      createdAt: hit.createdAt,
    }));
    return {
      ok: true,
      data: { messages, coverage: shared.coverage, nextCursor: null },
    };
  }

  async function getMedia(params) {
    const mediaId = String(params.mediaId ?? "").trim();
    if (!mediaId) {
      return fail("INVALID_ARGUMENT", "mediaId required");
    }
    const descriptor = mediaDescriptors.get(mediaId);
    if (!descriptor) {
      return fail("NOT_FOUND", "media descriptor not found");
    }
    if (!real) {
      return fail("WECHAT_NOT_CONNECTED", "WeChat is not connected");
    }
    if (descriptor.mediaKind === "image") {
      return { ok: true, data: real.mediaImage(descriptor) };
    }
    if (descriptor.mediaKind === "voice") {
      return { ok: true, data: await real.mediaVoice(descriptor) };
    }
    return fail("WECHAT_MEDIA_UNSUPPORTED", "media type is not supported yet");
  }

  /** Locate a cached video descriptor; Main turns it into a token URL. */
  async function getVideo(params) {
    const mediaId = String(params.mediaId ?? "").trim();
    if (!mediaId) return fail("INVALID_ARGUMENT", "mediaId required");
    const descriptor = mediaDescriptors.get(mediaId);
    if (!descriptor) return fail("NOT_FOUND", "media descriptor not found");
    if (!real) return fail("WECHAT_NOT_CONNECTED", "WeChat is not connected");
    if (descriptor.mediaKind !== "video") {
      return fail("WECHAT_MEDIA_UNSUPPORTED", "media type is not a video");
    }
    try {
      return { ok: true, data: await real.mediaVideo(descriptor) };
    } catch (error) {
      return toolError(error, "video could not be delivered");
    }
  }

  /** Stable tool errors: known service codes pass through, details never do. */
  function toolError(error, message = "WeChat data could not be read") {
    const code =
      typeof error?.code === "string" && /^WECHAT_[A-Z0-9_]+$/.test(error.code)
        ? error.code
        : "WECHAT_SERVICE_FAILED";
    return fail(code, message);
  }

  function toolCoverage() {
    if (!coverage || typeof coverage !== "object") return null;
    return {
      layer: typeof coverage.layer === "string" ? coverage.layer : null,
      matched: Number(coverage.matched ?? 0),
      total: Number(coverage.total ?? 0),
    };
  }

  function toolMessage(row) {
    const text = String(row.displayText ?? row.text ?? "");
    return {
      message: {
        id: String(row.id ?? ""),
        sender: String(row.sender ?? ""),
        kind: String(row.kind ?? "other"),
        text: truncateText(text, TOOL_MESSAGE_TEXT_MAX),
        createdAt: Number(row.createdAt ?? 0),
        mediaId: row.mediaId ?? null,
        mediaKind: row.mediaKind ?? null,
      },
      truncated: text.length > TOOL_MESSAGE_TEXT_MAX,
    };
  }

  async function toolListSessions(params) {
    const limit = clampToolLimit(
      params.limit,
      TOOL_SESSION_LIMIT_DEFAULT,
      TOOL_SESSION_LIMIT_MAX,
    );
    let rows;
    try {
      rows = real
        ? (await real.listSessions(limit)).slice(0, limit).map(mapSession)
        : ensureFixtureStore().listSessions(limit);
    } catch (error) {
      return toolError(error);
    }
    let titleTruncated = false;
    const sessions = rows.map((row) => {
      const title = String(row.title ?? "");
      if (title.length > TOOL_TITLE_MAX) titleTruncated = true;
      return {
        id: String(row.id ?? ""),
        title: truncateText(title, TOOL_TITLE_MAX),
        kind: String(row.kind ?? "official"),
        unread: Number(row.unread ?? 0),
        lastMessageAt: Number(row.lastMessageAt ?? 0),
      };
    });
    const coveragePayload = toolCoverage();
    const text = boundToolText((count, capped) => {
      const truncated = titleTruncated || capped;
      const payload = { sessions: sessions.slice(0, count) };
      if (coveragePayload) payload.coverage = coveragePayload;
      payload.truncated = truncated;
      if (truncated) payload.deliveredCount = count;
      return payload;
    }, sessions.length);
    return { ok: true, data: { text } };
  }

  async function toolGetMessages(params) {
    const sessionId = String(params.sessionId ?? "").trim();
    if (!sessionId) {
      return fail("INVALID_ARGUMENT", "sessionId required");
    }
    const limit = clampToolLimit(
      params.limit,
      TOOL_MESSAGE_LIMIT_DEFAULT,
      TOOL_MESSAGE_LIMIT_MAX,
    );
    let rows;
    try {
      rows = real
        ? (await real.listMessages(sessionId, limit))
            .slice(0, limit)
            .map((row, index) => mapMessage(sessionId, row, index))
        : ensureFixtureStore().listMessages(sessionId, limit);
    } catch (error) {
      return toolError(error);
    }
    let textTruncated = false;
    const messages = rows.map((row) => {
      const mapped = toolMessage(row);
      if (mapped.truncated) textTruncated = true;
      return mapped.message;
    });
    const coveragePayload = toolCoverage();
    const text = boundToolText((count, capped) => {
      const payload = {
        sessionId: truncateText(sessionId, TOOL_TITLE_MAX),
        // Keep the newest messages when the cap forces a smaller window.
        messages: messages.slice(messages.length - count),
      };
      if (coveragePayload) payload.coverage = coveragePayload;
      payload.deliveredCount = count;
      payload.truncated = textTruncated || capped;
      return payload;
    }, messages.length);
    return { ok: true, data: { text } };
  }

  /**
   * Bounded contact tool page: map the raw rows to `{id, title, remark?}`,
   * filter by the query across the display fields, then cap. `truncated`
   * flags both the item window (matches beyond the limit) and the text-budget
   * shrink; `title`/`remark` clip silently. Contact preflight mirrors
   * `contacts.list`; fixture mode serves synthetic rows and no coverage.
   */
  async function toolListContacts(params) {
    const query = truncateText(String(params.query ?? "").trim(), TOOL_QUERY_MAX).toLowerCase();
    const limit = clampToolLimit(
      params.limit,
      TOOL_CONTACT_LIMIT_DEFAULT,
      TOOL_CONTACT_LIMIT_MAX,
    );
    let rows;
    if (!real) {
      rows = FIXTURE_CONTACTS;
    } else {
      const read = await readRealContacts();
      if (read.failure) return read.failure;
      rows = read.rows;
    }
    const matched = rows
      .map(mapContact)
      .filter((contact) => contact && contactMatches(contact, query));
    // The match count decides the flag before the window shrinks, so a full
    // page reports `truncated` even when its text still fits the budget.
    const limitTruncated = matched.length > limit;
    const contacts = matched.slice(0, limit).map((contact) => ({
      id: contact.id,
      // Field clipping stays silent, like session titles: only the item
      // window and the text budget set `truncated`.
      title: truncateText(contact.displayName, TOOL_TITLE_MAX),
      ...(contact.remark ? { remark: truncateText(contact.remark, TOOL_TITLE_MAX) } : {}),
    }));
    const coveragePayload = toolCoverage();
    const text = boundToolText((count, capped) => {
      const truncated = limitTruncated || capped;
      const payload = { contacts: contacts.slice(0, count) };
      if (coveragePayload) payload.coverage = coveragePayload;
      payload.truncated = truncated;
      if (truncated) payload.deliveredCount = count;
      return payload;
    }, contacts.length);
    return { ok: true, data: { text } };
  }

  /**
   * Bounded message-body search tool page over WeChat's FTS index only. The
   * reader is asked for one row past the limit so a saturated window is
   * detectable; `truncated` flags it and the 64 KiB text-budget shrink.
   * Snippets clip silently to 200 chars. A missing or undecryptable index is
   * the stable `WECHAT_INDEX_NOT_READY` hint; each hit keeps the raw session
   * id so the model can open the thread with the messages tool.
   */
  async function toolSearchMessages(params) {
    const query = truncateText(String(params.query ?? "").trim(), TOOL_QUERY_MAX);
    if (!query) {
      return { ok: true, data: { text: JSON.stringify({ messages: [], truncated: false }) } };
    }
    const limit = clampToolLimit(
      params.limit,
      TOOL_SEARCH_LIMIT_DEFAULT,
      TOOL_SEARCH_LIMIT_MAX,
    );
    let hits;
    if (!real) {
      const lowered = query.toLowerCase();
      const titles = new Map(FIXTURE_SESSIONS.map(([id, title]) => [id, title]));
      hits = FIXTURE_MESSAGES.filter((message) =>
        String(message[4]).toLowerCase().includes(lowered),
      )
        // The fixture mirrors the real reader's contract: newest hits first
        // and one row past the requested window so saturation is detectable.
        .sort((a, b) => b[5] - a[5])
        .slice(0, limit + 1)
        .map(([, sessionId, sender, , text, createdAt]) => ({
          sessionId,
          sessionTitle: titles.get(sessionId) ?? sessionId,
          sender,
          text: truncateText(text, MESSAGE_SEARCH_SNIPPET_MAX),
          createdAt,
        }));
    } else {
      // One row past the window so a saturated search page is detectable.
      const shared = await readRealMessageSearch(query, limit + 1);
      if (shared.failure) return shared.failure;
      hits = shared.hits;
    }
    // A hit past the requested window proves the search page is saturated;
    // the delivered page keeps the newest hits up to the caller's limit.
    const limitTruncated = hits.length > limit;
    const delivered = hits.slice(0, limit);
    const coveragePayload = toolCoverage();
    const text = boundToolText((count, capped) => {
      const truncated = limitTruncated || capped;
      const payload = { messages: delivered.slice(0, count) };
      if (coveragePayload) payload.coverage = coveragePayload;
      payload.truncated = truncated;
      if (truncated) payload.deliveredCount = count;
      return payload;
    }, delivered.length);
    return { ok: true, data: { text } };
  }

  async function toolGetMedia(params) {
    const mediaId = String(params.mediaId ?? "").trim();
    if (!mediaId) {
      return fail("INVALID_ARGUMENT", "mediaId required");
    }
    const descriptor = mediaDescriptors.get(mediaId);
    if (!descriptor) {
      return fail("WECHAT_MEDIA_UNAVAILABLE", "media descriptor is not available");
    }
    if (!real) {
      return fail("WECHAT_NOT_CONNECTED", "WeChat is not connected");
    }
    const boundedId = truncateText(mediaId, TOOL_TITLE_MAX);
    if (descriptor.mediaKind === "image") {
      let result;
      try {
        result = await real.mediaImage(descriptor, { delivery: "tool" });
      } catch (error) {
        return toolError(error, "media could not be delivered");
      }
      const image =
        typeof result?.image?.data === "string" &&
        result.image.data.length > 0 &&
        typeof result.image.mimeType === "string"
          ? { data: result.image.data, mimeType: result.image.mimeType }
          : null;
      const payload = { mediaId: boundedId, kind: "image" };
      if (typeof result?.mime === "string") payload.mime = result.mime;
      if (Number.isFinite(result?.bytes)) payload.bytes = result.bytes;
      payload.delivered = image ? "thumbnail" : "metadata-only";
      const data = { text: JSON.stringify(payload) };
      if (image) data.image = image;
      return { ok: true, data };
    }
    if (descriptor.mediaKind === "voice") {
      let result;
      try {
        result = await real.mediaVoice(descriptor, { delivery: "tool" });
      } catch (error) {
        return toolError(error, "media could not be delivered");
      }
      return {
        ok: true,
        data: {
          text: JSON.stringify({
            mediaId: boundedId,
            kind: "voice",
            available: result?.available === true,
            delivered: "metadata-only",
          }),
        },
      };
    }
    return fail("WECHAT_MEDIA_UNSUPPORTED", "media type is not supported");
  }

  /**
   * Offline DAT image-key derivation for one account folder. Read-only and
   * process-free; a failure is a stable code, and the key never enters a log
   * or the renderer.
   */
  function deriveImage(params) {
    const accountDir =
      typeof params.accountDir === "string" ? params.accountDir.trim() : "";
    if (!accountDir) return fail("INVALID_ARGUMENT", "accountDir required");
    // Main passes the kvcomm root explicitly because the service runs under a
    // minimal environment without APPDATA. A non-absolute value is ignored so
    // the module falls back to its own profile-based default.
    const kvcommRoot =
      typeof params.kvcommRoot === "string" &&
      params.kvcommRoot.trim().length > 0 &&
      params.kvcommRoot.length <= 1024 &&
      path.isAbsolute(params.kvcommRoot.trim())
        ? params.kvcommRoot.trim()
        : undefined;
    let result;
    try {
      result = imageKeyDeriver({ accountDir, kvcommRoot });
    } catch (error) {
      const code = error?.code === "INVALID_ARGUMENT" ? "INVALID_ARGUMENT" : "IMAGE_KEY_DERIVE_FAILED";
      return fail(code, "image keys could not be derived");
    }
    return { ok: true, data: result };
  }

  async function acquireKeys(params) {
    if (typeof params.accountDir !== "string" || params.accountDir.trim().length === 0) {
      return fail("INVALID_ARGUMENT", "accountDir required");
    }
    try {
      const result = await keyAcquirer({
        accountDir: params.accountDir,
        wechatVersion:
          typeof params.wechatVersion === "string" ? params.wechatVersion : null,
        timeoutMs: params.timeoutMs,
      });
      return { ok: true, data: result };
    } catch (error) {
      return fail(
        typeof error?.code === "string" ? error.code : "KEY_PROVIDER_ACQUIRE_FAILED",
        "key acquisition failed",
      );
    }
  }

  async function handle(request) {
    const method = request?.method;
    const params = request?.params ?? {};

    if (method === "keys.acquire") return acquireKeys(params);
    if (method === "keys.deriveImage") return deriveImage(params);
    if (method === "connection.connect") return connect(params);
    if (method === "connection.disconnect") {
      reset();
      return { ok: true, data: { ok: true } };
    }
    if (method === "connection.status") {
      const mode = fixture ? "fixture" : real ? "real" : "none";
      return {
        ok: true,
        data: coverage ? { mode, configured, coverage } : { mode, configured },
      };
    }
    if (method === "health") {
      if (real) {
        return { ok: true, data: { service: "wechat-data", mode: "real", configured: true } };
      }
      if (fixture) {
        return {
          ok: true,
          data: {
            service: "wechat-data",
            mode: "fixture",
            ...ensureFixtureStore().counts,
          },
        };
      }
      return { ok: true, data: { service: "wechat-data", mode: "none", configured: false } };
    }
    if (!configured) {
      return fail("WECHAT_NOT_CONNECTED", "WeChat is not connected");
    }

    const limit = clampLimit(params.limit, 10, 100);
    switch (method) {
      case "keys.status":
        return real
          ? { ok: true, data: real.status() }
          : { ok: true, data: { mode: "fixture", configured: false } };
      case "sessions.list":
        return listSessions(limit, params);
      case "contacts.list":
        return getContacts(params);
      case "contacts.avatar":
        return getContactAvatar(params);
      case "messages.list":
        return listMessages(params);
      case "messages.since":
        return messagesSince(params);
      case "messages.search":
        return getMessageSearch(params);
      case "media.get":
        return getMedia(params);
      case "media.video":
        return getVideo(params);
      case "tools.list_sessions":
        return toolListSessions(params);
      case "tools.get_messages":
        return toolGetMessages(params);
      case "tools.list_contacts":
        return toolListContacts(params);
      case "tools.search_messages":
        return toolSearchMessages(params);
      case "tools.get_media":
        return toolGetMedia(params);
      case "scope.status": {
        let root;
        try {
          root = scope.resolveRoot(connectedRoot);
        } catch {
          return {
            ok: true,
            data: {
              configured: false,
              root: null,
              readOnly: true,
              fts: null,
              mediaRoot: null,
              ffmpeg: null,
            },
          };
        }
        // Capability booleans only: the self-check never receives a path,
        // message body, or key material from this call. A failing probe stays
        // null ("not verified") instead of failing the whole status.
        let fts = null;
        let mediaRoot = null;
        let ffmpeg = null;
        if (real) {
          try {
            fts = await real.hasMessageFts();
          } catch {
            fts = null;
          }
          try {
            mediaRoot = await real.hasMediaRoot();
          } catch {
            mediaRoot = null;
          }
          try {
            ffmpeg = real.ffmpegAvailable();
          } catch {
            ffmpeg = null;
          }
        }
        return {
          ok: true,
          data: { configured: true, root, readOnly: true, fts, mediaRoot, ffmpeg },
        };
      }
      default:
        return fail("NOT_FOUND", `unknown method ${method}`);
    }
  }

  return { handle };
}

module.exports = { createHandler };
