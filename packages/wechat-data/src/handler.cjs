/**
 * Handler for the WeChat data service.
 *
 * All state lives inside one `createHandler` closure: the in-memory fixture
 * database, the connected read-only adapter, and the media descriptor cache.
 * The service starts idle. Nothing is read from the environment or from disk
 * at module load, and key material only ever exists in memory.
 */
const path = require("node:path");
const scope = require("./scope.cjs");

const MAX_DATA_ROOT_LENGTH = 32 * 1024;
const IMAGE_AES_KEY_LENGTH = 16;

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

  return {
    listSessions: (limit) => listSessions.all(limit),
    listMessages: (sessionId, limit) => listMessages.all(sessionId, limit),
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
  return {
    id: String(row["会话"] ?? ""),
    title: String(row["显示名"] ?? row["会话"] ?? ""),
    kind,
    unread: Number(row["未读"] ?? 0),
    lastMessageAt: last > 0 && last < 1e12 ? last * 1000 : last,
  };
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

function isKeyRing(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  if (value.version !== 1 && value.version !== 2) return false;
  if (!value.keys || typeof value.keys !== "object" || Array.isArray(value.keys)) return false;
  return Object.keys(value.keys).length > 0;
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

function createHandler({ realFactory = () => require("./real.cjs") } = {}) {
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
    return {
      id: serverId && serverId !== "0" ? `srv:${serverId}` : `${sessionId}:${localId || index}`,
      sessionId,
      sender: String(row.sender ?? ""),
      kind: mapMessageKind(localType),
      text: String(row.content ?? "").slice(0, 4000),
      createdAt: Number.isFinite(parsedTime) ? parsedTime : 0,
      timeText: String(row.time ?? ""),
      mediaId,
      mediaKind,
    };
  }

  async function connect(rawParams) {
    const params = rawParams && typeof rawParams === "object" ? rawParams : {};
    if (params.fixture === true) {
      reset();
      fixture = true;
      configured = true;
      return { ok: true, data: { mode: "fixture", configured: true } };
    }
    if (
      typeof params.dataRoot !== "string" ||
      !params.dataRoot.trim() ||
      params.dataRoot.length > MAX_DATA_ROOT_LENGTH ||
      !isKeyRing(params.keyRing) ||
      !isOptionalImageKeys(params.imageKeys)
    ) {
      return fail("WECHAT_CONNECTION_INVALID", "invalid connection payload");
    }
    try {
      const instance = realFactory();
      instance.configure({
        dataRoot: params.dataRoot,
        keyRing: params.keyRing,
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

  async function listSessions(limit) {
    if (!real) {
      return {
        ok: true,
        data: { sessions: ensureFixtureStore().listSessions(limit), nextCursor: null },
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
    const rows = await real.listSessions(limit);
    return {
      ok: true,
      data: { sessions: rows.slice(0, limit).map(mapSession), coverage: preflight, nextCursor: null },
    };
  }

  async function listMessages(limit, params) {
    const sessionId = String(params.sessionId ?? "").trim();
    if (!sessionId) {
      return fail("INVALID_ARGUMENT", "sessionId required");
    }
    if (!real) {
      return {
        ok: true,
        data: { messages: ensureFixtureStore().listMessages(sessionId, limit), nextCursor: null },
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
    const rows = await real.listMessages(sessionId, limit);
    const messagePartial = [...preflight.missing, ...preflight.invalid, ...preflight.skipped].some(
      (label) => label.startsWith("message/"),
    );
    if (!rows.length && messagePartial) {
      return fail("WECHAT_KEY_PARTIAL", "message database coverage is incomplete");
    }
    return {
      ok: true,
      data: {
        messages: rows.map((row, index) => mapMessage(sessionId, row, index)),
        coverage: preflight,
        nextCursor: null,
      },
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

  async function handle(request) {
    const method = request?.method;
    const params = request?.params ?? {};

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
        return { ok: true, data: { service: "wechat-data-spike", mode: "real", configured: true } };
      }
      if (fixture) {
        return {
          ok: true,
          data: {
            service: "wechat-data-spike",
            mode: "fixture",
            ...ensureFixtureStore().counts,
          },
        };
      }
      return { ok: true, data: { service: "wechat-data-spike", mode: "none", configured: false } };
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
        return listSessions(limit);
      case "messages.list":
        return listMessages(limit, params);
      case "media.get":
        return getMedia(params);
      case "scope.status": {
        try {
          return {
            ok: true,
            data: { configured: true, root: scope.resolveRoot(connectedRoot), readOnly: true },
          };
        } catch {
          return { ok: true, data: { configured: false, root: null, readOnly: true } };
        }
      }
      default:
        return fail("NOT_FOUND", `unknown method ${method}`);
    }
  }

  return { handle };
}

module.exports = { createHandler };
