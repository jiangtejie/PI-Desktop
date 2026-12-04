/**
 * P0 WeChat data service. It runs in an Electron utilityProcess.
 *
 * Fixture mode (default) serves the in-memory S5/S6/S8 fixtures.
 * Real mode (`PI_WECHAT_REAL=1`) reads sessions/messages from the
 * user-selected `db_storage` through the vendored MIT `wdecode` reader.
 * Both modes are read-only.
 */
const path = require("node:path");
const scope = require("./scope.cjs");

function loadDatabase() {
  try {
    return require("better-sqlite3-multiple-ciphers");
  } catch (error) {
    if (error?.code !== "MODULE_NOT_FOUND") throw error;
    return require(path.join(__dirname, "../vendor/better-sqlite3-multiple-ciphers"));
  }
}

const Database = loadDatabase();

const dataRoot = process.env.PI_WECHAT_DATA_ROOT || "";
const realRoot = process.env.PI_WECHAT_REAL_DB_STORAGE || dataRoot;
const realKeys = process.env.PI_WECHAT_KEYS_FILE || "";
const realRequested = process.env.PI_WECHAT_REAL === "1";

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

const sessions = [
  ["group-product", "产品交流群", "group", 3, 1_796_000_300_000],
  ["direct-customer-a", "客户 A", "direct", 1, 1_796_000_200_000],
  ["official-notice", "公众号通知", "official", 0, 1_796_000_100_000],
];
const insertSession = db.prepare(
  "INSERT INTO sessions (id, title, kind, unread, last_message_at) VALUES (?, ?, ?, ?, ?)",
);
for (const session of sessions) insertSession.run(...session);

const messages = [
  ["m1", "group-product", "客户 A", "text", "这个型号还有货吗？", 1_796_000_100_000],
  ["m2", "group-product", "客服", "text", "有货，今天可以发。", 1_796_000_200_000],
  ["m3", "group-product", "客户 B", "text", "帮我留两件。", 1_796_000_300_000],
  ["m4", "direct-customer-a", "客户 A", "text", "下午能到吗？", 1_796_000_200_000],
  ["m5", "official-notice", "公众号通知", "text", "本周活动已开始。", 1_796_000_100_000],
];
const insertMessage = db.prepare(
  "INSERT INTO messages (id, session_id, sender, kind, text, created_at) VALUES (?, ?, ?, ?, ?, ?)",
);
for (const message of messages) insertMessage.run(...message);

const listSessions = db.prepare(
  "SELECT id, title, kind, unread, last_message_at AS lastMessageAt FROM sessions ORDER BY last_message_at DESC LIMIT ?",
);
const listMessages = db.prepare(
  "SELECT id, session_id AS sessionId, sender, kind, text, created_at AS createdAt FROM messages WHERE session_id = ? ORDER BY created_at ASC LIMIT ?",
);

let realModule = null;
const mediaDescriptors = new Map();

function getReal() {
  if (!realModule) realModule = require("./real.cjs");
  return realModule;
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

function mapMessage(sessionId, row, index) {
  const localId = Number(row.localId ?? 0);
  const serverId = row.serverId === null || row.serverId === undefined ? null : String(row.serverId);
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

function respond(request, result) {
  process.parentPort.postMessage({ id: request.id, ...result });
}

async function handle(request) {
  const limit = Math.max(1, Math.min(100, Number(request.params?.limit ?? 10) || 10));
  switch (request.method) {
    case "health":
      return realRequested
        ? {
            ok: true,
            data: {
              service: "wechat-data-spike",
              mode: "real",
              configured: Boolean(realRoot && realKeys),
            },
          }
        : {
            ok: true,
            data: {
              service: "wechat-data-spike",
              mode: "fixture",
              sessions: sessions.length,
              messages: messages.length,
              sqlite: db.prepare("SELECT sqlite_version() AS version").get().version,
            },
          };
    case "keys.status": {
      if (!realRequested) {
        return { ok: true, data: { mode: "fixture", configured: false } };
      }
      const real = getReal();
      real.init(realRoot, realKeys);
      return { ok: true, data: real.status() };
    }
    case "sessions.list": {
      if (realRequested) {
        if (!realRoot) {
          return {
            ok: false,
            error: { code: "WECHAT_NOT_CONNECTED", message: "no WeChat data root selected" },
          };
        }
        if (!realKeys) {
          return {
            ok: false,
            error: { code: "WECHAT_KEY_INVALID", message: "no key ring selected" },
          };
        }
        const real = getReal();
        const options = real.init(realRoot, realKeys);
        const coverage = real.preflight(options);
        if (!coverage.required.session || !coverage.required.contact) {
          const requiredInvalid =
            coverage.invalid.includes("session/session.db") ||
            coverage.invalid.includes("contact/contact.db");
          return {
            ok: false,
            error: {
              code: requiredInvalid ? "WECHAT_KEY_INVALID" : "WECHAT_KEY_PARTIAL",
              message: "required WeChat database keys are not verified",
            },
          };
        }
        const rows = await real.listSessions(options);
        return {
          ok: true,
          data: {
            sessions: rows.slice(0, limit).map(mapSession),
            coverage,
            nextCursor: null,
          },
        };
      }
      return { ok: true, data: { sessions: listSessions.all(limit), nextCursor: null } };
    }
    case "messages.list": {
      const sessionId = String(request.params?.sessionId ?? "").trim();
      if (!sessionId) {
        return { ok: false, error: { code: "INVALID_ARGUMENT", message: "sessionId required" } };
      }
      if (realRequested) {
        if (!realRoot) {
          return {
            ok: false,
            error: { code: "WECHAT_NOT_CONNECTED", message: "no WeChat data root selected" },
          };
        }
        if (!realKeys) {
          return {
            ok: false,
            error: { code: "WECHAT_KEY_INVALID", message: "no key ring selected" },
          };
        }
        const real = getReal();
        const options = real.init(realRoot, realKeys);
        const coverage = real.preflight(options);
        if (!coverage.required.message) {
          const messageInvalid = coverage.invalid.some((label) => label.startsWith("message/"));
          return {
            ok: false,
            error: {
              code: messageInvalid ? "WECHAT_KEY_INVALID" : "WECHAT_KEY_PARTIAL",
              message: "message database keys are not verified",
            },
          };
        }
        const rows = await real.listMessages(options, sessionId, limit);
        const messagePartial = [...coverage.missing, ...coverage.invalid, ...coverage.skipped].some(
          (label) => label.startsWith("message/"),
        );
        if (!rows.length && messagePartial) {
          return {
            ok: false,
            error: {
              code: "WECHAT_KEY_PARTIAL",
              message: "message database coverage is incomplete",
            },
          };
        }
        return {
          ok: true,
          data: {
            messages: rows.map((row, index) => mapMessage(sessionId, row, index)),
            coverage,
            nextCursor: null,
          },
        };
      }
      return {
        ok: true,
        data: { messages: listMessages.all(sessionId, limit), nextCursor: null },
      };
    }
    case "media.get": {
      const mediaId = String(request.params?.mediaId ?? "").trim();
      if (!mediaId) {
        return { ok: false, error: { code: "INVALID_ARGUMENT", message: "mediaId required" } };
      }
      const descriptor = mediaDescriptors.get(mediaId);
      if (!descriptor) {
        return { ok: false, error: { code: "NOT_FOUND", message: "media descriptor not found" } };
      }
      if (descriptor.mediaKind === "image") {
        const result = getReal().mediaImage(descriptor);
        return { ok: true, data: result };
      }
      if (descriptor.mediaKind === "voice") {
        const result = await getReal().mediaVoice(descriptor);
        return { ok: true, data: result };
      }
      return {
        ok: false,
        error: { code: "WECHAT_MEDIA_UNSUPPORTED", message: "media type is not supported yet" },
      };
    }
    case "scope.status": {
      try {
        return {
          ok: true,
          data: { configured: true, root: scope.resolveRoot(dataRoot), readOnly: true },
        };
      } catch {
        return { ok: true, data: { configured: false, root: null, readOnly: true } };
      }
    }
    case "files.read": {
      const result = scope.readFileInRoot(dataRoot, String(request.params?.path ?? ""));
      return {
        ok: true,
        data: { path: result.path, size: result.size, content: result.content },
      };
    }
    default:
      return { ok: false, error: { code: "NOT_FOUND", message: `unknown method ${request.method}` } };
  }
}

process.parentPort.on("message", (event) => {
  const request = event && event.data !== undefined ? event.data : event;
  if (!request || typeof request.id !== "number") return;
  Promise.resolve(handle(request))
    .then((result) => respond(request, result))
    .catch((error) =>
      respond(request, {
        ok: false,
        error: {
          code: typeof error?.code === "string" ? error.code : "SPIKE_FAILED",
          message: String((error && error.message) || error),
        },
      }),
    );
});
