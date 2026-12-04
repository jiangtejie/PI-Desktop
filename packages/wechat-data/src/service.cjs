/**
 * P0 S5 fixture service. It runs in an Electron utilityProcess and serves
 * read-only WeChat-shaped data from an in-memory SQLite database.
 *
 * This is spike code, not a production data path. The real service will open
 * WeChat databases read-only and own a rebuildable metadata/index store.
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

function respond(request, result) {
  process.parentPort.postMessage({ id: request.id, ...result });
}

function handle(request) {
  const limit = Math.max(1, Math.min(100, Number(request.params?.limit ?? 10)));
  switch (request.method) {
    case "health":
      return {
        ok: true,
        data: {
          service: "wechat-data-spike",
          sessions: sessions.length,
          messages: messages.length,
          sqlite: db.prepare("SELECT sqlite_version() AS version").get().version,
        },
      };
    case "sessions.list":
      return { ok: true, data: { sessions: listSessions.all(limit), nextCursor: null } };
    case "messages.list": {
      const sessionId = String(request.params?.sessionId ?? "").trim();
      if (!sessionId) {
        return { ok: false, error: { code: "INVALID_ARGUMENT", message: "sessionId required" } };
      }
      return {
        ok: true,
        data: { messages: listMessages.all(sessionId, limit), nextCursor: null },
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
  try {
    respond(request, handle(request));
  } catch (error) {
    respond(request, {
      ok: false,
      error: {
        code: typeof error?.code === "string" ? error.code : "SPIKE_FAILED",
        message: String((error && error.message) || error),
      },
    });
  }
});
