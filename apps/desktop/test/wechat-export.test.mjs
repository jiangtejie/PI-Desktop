/**
 * Conversation audit export (P2-1a).
 *
 * Drives the formatter, the export service, and the IPC front door with
 * synthetic rows only: no account data, keys, or real message bodies. The
 * service harness injects the admin gate, the data read, the save dialog, the
 * writer, and the audit append, so the security order and the audit payload
 * are observable without Electron.
 */
import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));

const {
  WECHAT_EXPORT_MESSAGE_LIMIT,
  createWechatConversationExport,
  exportFileName,
  formatWechatExportCsv,
  formatWechatExportJson,
  formatWechatExportMarkdown,
} = await import("../electron/main/wechat-export.ts");
const { registerWechatExportIpc } = await import(
  "../electron/main/ipc/wechat-export-ipc.ts"
);
const { canExportWechatConversation, exportErrorCopyKey } = await import(
  "../src/features/wechat/wechat-export-api.ts"
);
const { catalogs } = await import("@pi-desktop/i18n");

const AT = Date.UTC(2026, 11, 12, 8, 45, 30);
const SESSION = { id: "wxid_customer", title: "Li Wei", kind: "direct" };

function textMessage(overrides = {}) {
  return {
    id: "m1",
    sessionId: SESSION.id,
    sender: "Li Wei",
    kind: "text",
    text: "See you at six.",
    createdAt: AT - 120_000,
    isSend: false,
    ...overrides,
  };
}

function documentFor(messages) {
  return { session: SESSION, messages, exportedAt: AT, appVersion: "9.9.9" };
}

function richMessages() {
  return [
    textMessage(),
    {
      ...textMessage({
        id: "m2",
        text: "At six.",
        createdAt: AT - 60_000,
      }),
      quote: { sender: "Li Wei", text: "When?" },
    },
    {
      ...textMessage({
        id: "m3",
        kind: "other",
        text: "",
        createdAt: AT - 50_000,
      }),
      forward: { title: "Order notes", count: 2, preview: ["A", "B"] },
    },
    {
      ...textMessage({
        id: "m4",
        kind: "file",
        text: "<appmsg><title>raw</title></appmsg>",
        createdAt: AT - 40_000,
      }),
      app: { type: "transfer", title: "¥100", description: "Transfer" },
    },
    {
      ...textMessage({
        id: "m5",
        kind: "other",
        text: "Li Wei recalled a message",
        createdAt: AT - 30_000,
      }),
      system: { text: "Li Wei recalled a message" },
    },
    textMessage({
      id: "m6",
      kind: "image",
      text: "",
      createdAt: AT - 20_000,
    }),
    {
      ...textMessage({
        id: "m7",
        kind: "file",
        text: "<appmsg><title>raw</title></appmsg>",
        createdAt: AT - 10_000,
      }),
      card: { title: "Notice", description: "Office closed" },
    },
    {
      ...textMessage({
        id: "m8",
        kind: "file",
        text: "<msg><appmsg>raw</appmsg></msg>",
        createdAt: AT - 5_000,
      }),
      file: { name: "contract.pdf", extension: "pdf", sizeBytes: 1024 },
    },
  ];
}

test("markdown renders rich semantics without raw XML or remote URLs", () => {
  const markdown = formatWechatExportMarkdown(documentFor(richMessages()));

  assert.match(markdown, /^# Li Wei$/m);
  assert.match(markdown, /- Exported: 2026-12-12T08:45:30\.000Z/);
  assert.match(markdown, /- Source: WeChat conversation \(direct\)/);
  assert.match(markdown, /- Messages: 8/);
  assert.match(markdown, /\[quote Li Wei: When\?\] At six\./);
  assert.match(markdown, /\[forward 2: Order notes\] A \/ B/);
  assert.match(markdown, /\[transfer\] ¥100 · Transfer/);
  assert.match(markdown, /\[system\] Li Wei recalled a message/);
  assert.match(markdown, /\[image\]/);
  assert.match(markdown, /\[link\] Notice · Office closed/);
  assert.match(markdown, /\[file\] contract\.pdf \(1 KB\)/);
  assert.doesNotMatch(markdown, /<appmsg|<msg>|raw<\/title>/);
  assert.doesNotMatch(markdown, /https?:\/\//);
});

test("json is a structured explicit projection", () => {
  const messages = richMessages();
  const payload = JSON.parse(formatWechatExportJson(documentFor(messages)));

  assert.equal(payload.schemaVersion, 1);
  assert.equal(payload.exportedAt, "2026-12-12T08:45:30.000Z");
  assert.equal(payload.appVersion, "9.9.9");
  assert.deepEqual(payload.session, SESSION);
  assert.equal(payload.messageCount, messages.length);
  assert.equal(payload.messages[0].createdAt, "2026-12-12T08:43:30.000Z");
  assert.equal(payload.messages[0].text, "See you at six.");
  assert.deepEqual(payload.messages[1].quote, { sender: "Li Wei", text: "When?" });
  assert.deepEqual(payload.messages[2].forward, {
    title: "Order notes",
    count: 2,
    preview: ["A", "B"],
  });
  assert.equal(payload.messages[3].text, "[transfer] ¥100 · Transfer");
  assert.equal(payload.messages[6].text, "[link] Notice · Office closed");
  assert.equal(payload.messages[7].text, "[file] contract.pdf (1 KB)");
  assert.ok(!("mediaId" in payload.messages[0]), "internal media handles never export");
  assert.ok(!("displayText" in payload.messages[0]), "derived flat text is not duplicated");
  assert.doesNotMatch(JSON.stringify(payload), /<appmsg|<msg>|raw<\/title>/);
});

test("csv rows quote commas, quotes and newlines without raw XML", () => {
  const csv = formatWechatExportCsv(
    documentFor([
      textMessage({ text: 'Hi, "Li"\nnext line' }),
      textMessage({
        id: "m2",
        kind: "file",
        text: "<appmsg>raw</appmsg>",
        file: { name: "a,b.pdf", sizeBytes: 2048 },
      }),
    ]),
  );
  assert.match(csv, /^Time,Sender,Direction,Kind,Text\r\n/);
  assert.match(csv, /"Hi, ""Li""\nnext line"/);
  assert.match(csv, /Li Wei,in,text/);
  assert.match(csv, /"\[file\] a,b\.pdf \(2 KB\)"/);
  assert.doesNotMatch(csv, /<appmsg>/);
});

test("file names are sanitized, bounded, and deterministic", () => {
  assert.ok(exportFileName("x", "csv", AT).endsWith(".csv"));
  assert.equal(
    exportFileName('  Li/Wei: "chat"  ', "markdown", AT),
    "Li Wei chat-20261212-084530.md",
  );
  assert.equal(
    exportFileName("客户/咨询", "json", AT),
    "客户 咨询-20261212-084530.json",
  );
  const long = exportFileName("x".repeat(100), "json", AT);
  assert.equal(long, `${"x".repeat(60)}-20261212-084530.json`);
  assert.ok(long.length < 90);
  assert.equal(
    exportFileName("///", "json", AT),
    "wechat-conversation-20261212-084530.json",
  );
});

function harness(overrides = {}) {
  const calls = { admin: 0, reads: [], dialogs: [], writes: [], audits: [] };
  const deps = {
    requireAdmin: async () => {
      calls.admin += 1;
      return { operatorId: "op1" };
    },
    readMessages: async (params) => {
      calls.reads.push(params);
      if (overrides.readError !== undefined) throw overrides.readError;
      // The real Main service supervisor unwraps `{ ok, data }`; the raw
      // envelope stays covered by the failed/malformed cases below.
      return (
        overrides.envelope ?? {
          messages: overrides.messages ?? [textMessage()],
        }
      );
    },
    showSaveDialog: async (options) => {
      calls.dialogs.push(options);
      return overrides.canceled === true
        ? { canceled: true }
        : { canceled: false, filePath: overrides.filePath ?? "C:\\Exports\\li-wei.md" };
    },
    writeFile: async (filePath, content) => {
      calls.writes.push({ filePath, content });
      if (overrides.writeError !== undefined) throw overrides.writeError;
    },
    appendAudit: async (entry) => {
      calls.audits.push(entry);
      if (overrides.auditError !== undefined) throw overrides.auditError;
    },
    defaultDirectory: "C:\\Exports",
    appVersion: "9.9.9",
    now: () => AT,
    ...overrides.deps,
  };
  return { exporter: createWechatConversationExport(deps), calls };
}

const REQUEST = {
  sessionId: SESSION.id,
  sessionTitle: SESSION.title,
  sessionKind: "direct",
  format: "markdown",
};

test("the admin gate runs before any conversation read", async () => {
  const denied = Object.assign(new Error("forbidden"), {
    errorCode: "WECHAT_FORBIDDEN",
  });
  const { exporter, calls } = harness({
    deps: {
      requireAdmin: async () => {
        throw denied;
      },
    },
  });

  await assert.rejects(exporter.export(REQUEST), /forbidden/);
  assert.equal(calls.reads.length, 0);
  assert.equal(calls.dialogs.length, 0);
  assert.equal(calls.writes.length, 0);
  assert.equal(calls.audits.length, 0);
});

test("a saved export writes the file and audits metadata only", async () => {
  const { exporter, calls } = harness();
  const result = await exporter.export(REQUEST);

  assert.deepEqual(result, {
    status: "saved",
    format: "markdown",
    messageCount: 1,
    fileName: "li-wei.md",
  });
  assert.deepEqual(calls.reads[0], {
    sessionId: SESSION.id,
    limit: WECHAT_EXPORT_MESSAGE_LIMIT,
  });
  assert.ok(
    calls.dialogs[0].defaultPath.endsWith("Li Wei-20261212-084530.md"),
    "the suggested name carries the sanitized title and the export moment",
  );
  assert.equal(calls.writes.length, 1);
  assert.match(calls.writes[0].content, /See you at six\./);

  assert.equal(calls.audits.length, 1);
  const entry = calls.audits[0];
  assert.equal(entry.kind, "export");
  assert.equal(entry.operatorId, "op1");
  assert.equal(entry.conversationId, SESSION.id);
  assert.equal(entry.status, "ok");
  assert.equal(entry.reasonCode, "conversation");
  assert.equal(entry.at, AT);
  assert.deepEqual(JSON.parse(entry.payload), {
    format: "markdown",
    messageCount: 1,
  });
  assert.ok(
    !JSON.stringify(entry).includes("See you at six."),
    "the audit row never carries message content",
  );
});

test("a canceled save dialog writes nothing and audits nothing", async () => {
  const { exporter, calls } = harness({ canceled: true });
  const result = await exporter.export(REQUEST);

  assert.deepEqual(result, { status: "canceled" });
  assert.equal(calls.dialogs.length, 1);
  assert.equal(calls.writes.length, 0);
  assert.equal(calls.audits.length, 0);
});

test("an empty conversation refuses before opening the dialog", async () => {
  const { exporter, calls } = harness({ messages: [] });
  await assert.rejects(
    exporter.export(REQUEST),
    (error) => error.errorCode === "WECHAT_EXPORT_EMPTY",
  );
  assert.equal(calls.dialogs.length, 0);
  assert.equal(calls.writes.length, 0);
});

test("a failed or malformed read answers WECHAT_EXPORT_UNAVAILABLE", async () => {
  const failed = harness({
    envelope: { ok: false, error: { code: "WECHAT_DB_BUSY" } },
  });
  await assert.rejects(
    failed.exporter.export(REQUEST),
    (error) => error.errorCode === "WECHAT_EXPORT_UNAVAILABLE",
  );

  const malformed = harness({
    envelope: { ok: true, data: { messages: [{ id: 1 }] } },
  });
  await assert.rejects(
    malformed.exporter.export(REQUEST),
    (error) => error.errorCode === "WECHAT_EXPORT_UNAVAILABLE",
  );
  assert.equal(failed.calls.dialogs.length, 0);
  assert.equal(malformed.calls.dialogs.length, 0);
});

test("the message window is capped at the service limit", async () => {
  const messages = Array.from({ length: 600 }, (_, index) =>
    textMessage({
      id: `m${index}`,
      text: `Message ${index}`,
      createdAt: AT - (600 - index) * 1000,
    }),
  );
  const { exporter, calls } = harness({ messages });
  const result = await exporter.export(REQUEST);

  assert.equal(result.messageCount, WECHAT_EXPORT_MESSAGE_LIMIT);
  assert.equal(calls.reads[0].limit, WECHAT_EXPORT_MESSAGE_LIMIT);
  assert.equal(
    (calls.writes[0].content.match(/^> Message /gm) ?? []).length,
    WECHAT_EXPORT_MESSAGE_LIMIT,
  );
  assert.match(calls.writes[0].content, /^> Message 599$/m, "the newest row survives");
  assert.doesNotMatch(
    calls.writes[0].content,
    /^> Message 0$/m,
    "an over-long answer drops the oldest rows first",
  );
});

test("a failed write refuses and leaves the ledger untouched", async () => {
  const { exporter, calls } = harness({ writeError: new Error("disk full") });
  await assert.rejects(
    exporter.export(REQUEST),
    (error) => error.errorCode === "WECHAT_EXPORT_WRITE_FAILED",
  );
  assert.equal(calls.audits.length, 0);
});

test("a failed audit still reports the saved file", async () => {
  const { exporter } = harness({ auditError: new Error("ledger down") });
  const result = await exporter.export(REQUEST);

  assert.equal(result.status, "saved");
  assert.equal(result.auditFailed, true);
});

test("the IPC front door validates fields before the exporter runs", async () => {
  const seen = [];
  let handler = null;
  const registrar = {
    ipcMain: {},
    handle: () => undefined,
    handleWithEvent: (_channel, next) => {
      handler = next;
    },
    assertMainWindowSender: () => undefined,
  };
  const window = { isDestroyed: () => false, webContents: {} };
  registerWechatExportIpc({
    registrar,
    getMainWindow: () => window,
    exporter: {
      export: async (request) => {
        seen.push(request);
        return { status: "canceled" };
      },
    },
  });
  assert.ok(handler, "the export channel registers one handler");
  const event = { sender: window.webContents };

  await assert.rejects(
    handler(event, { sessionId: "s", sessionTitle: "t", format: "pdf" }),
    (error) => error.errorCode === "INVALID_PARAMS",
  );
  assert.equal(seen.length, 0);

  const result = await handler(event, {
    sessionId: "s",
    sessionTitle: "t",
    sessionKind: "group",
    format: "json",
  });
  assert.deepEqual(result, { status: "canceled" });
  assert.deepEqual(seen[0], {
    sessionId: "s",
    sessionTitle: "t",
    sessionKind: "group",
    format: "json",
  });
});

test("only an administrator sees the export menu", () => {
  assert.equal(canExportWechatConversation(null), false);
  assert.equal(canExportWechatConversation({ role: "operator" }), false);
  assert.equal(canExportWechatConversation({ role: "admin" }), true);
});

test("every export error code resolves to copy in all nine catalogs", () => {
  const codes = [
    "WECHAT_EXPORT_EMPTY",
    "WECHAT_EXPORT_UNAVAILABLE",
    "WECHAT_EXPORT_WRITE_FAILED",
    "WECHAT_AUTH_REQUIRED",
    "WECHAT_FORBIDDEN",
    "WECHAT_RESTARTING",
    null,
  ];
  assert.equal(Object.keys(catalogs).length, 9);
  for (const code of codes) {
    const key = exportErrorCopyKey(code);
    for (const [locale, catalog] of Object.entries(catalogs)) {
      const value = key
        .split(".")
        .reduce((node, part) => (node ?? {})[part], catalog);
      assert.equal(
        typeof value,
        "string",
        `${locale} is missing copy for ${code ?? "the default"} (${key})`,
      );
      assert.ok(value.length > 0);
    }
  }
});
