/**
 * Conversation HTML archive (P3-1a).
 *
 * Drives the offline HTML/manifest formatters, the admin-gated archive
 * service, the IPC front door, and the renderer error map with synthetic
 * conversations and fake local media: no real account data, keys, or paths.
 */
import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));

const {
  WECHAT_ARCHIVE_TOTAL_BYTES,
  createWechatConversationArchive,
  formatWechatArchiveHtml,
  formatWechatArchiveManifest,
} = await import("../electron/main/wechat-conversation-archive.ts");
const { registerWechatConversationArchiveIpc } = await import(
  "../electron/main/ipc/wechat-archive-ipc.ts"
);
const { archiveErrorCopyKey } = await import(
  "../src/features/wechat/wechat-archive-api.ts"
);
const { catalogs } = await import("@pi-desktop/i18n");

const AT = Date.UTC(2026, 11, 12, 11, 0, 0);
const SESSION = { id: "s1", title: "Studio group", kind: "group" };

function message(overrides = {}) {
  return {
    id: "m0",
    sessionId: SESSION.id,
    sender: "Li Wei",
    senderUsername: "wxid_li",
    kind: "text",
    text: "Hello",
    createdAt: AT - 60_000,
    isSend: false,
    ...overrides,
  };
}

const MESSAGES = [
  message({ text: "<script>alert(1)</script>" }),
  message({
    id: "m1",
    kind: "image",
    text: "",
    mediaId: "img-1",
    mediaKind: "image",
  }),
  message({
    id: "m2",
    kind: "voice",
    text: "",
    mediaId: "voice-1",
    mediaKind: "voice",
    sender: "Me",
    senderUsername: "wxid_me",
    isSend: true,
  }),
  message({
    id: "m3",
    kind: "video",
    text: "",
    mediaId: "video-1",
    mediaKind: "video",
  }),
  message({
    id: "m4",
    kind: "other",
    text: "Li Wei recalled a message",
    system: { text: "Li Wei recalled a message" },
  }),
  message({
    id: "m5",
    kind: "file",
    text: "<appmsg>raw</appmsg>",
    file: { name: "contract.pdf", extension: "pdf", sizeBytes: 1024 },
  }),
];

function documentFor(overrides = {}) {
  return {
    session: SESSION,
    messages: MESSAGES,
    exportedAt: AT,
    appVersion: "9.9.9",
    assets: new Map([
      ["m1", { path: "media/m1.jpg", mime: "image/jpeg" }],
      ["m2", { path: "media/m2.wav", mime: "audio/wav" }],
    ]),
    avatars: new Map([["wxid_li", { path: "avatars/a0.png" }]]),
    resources: [
      { messageId: "m1", kind: "image", status: "saved", path: "media/m1.jpg", mime: "image/jpeg", bytes: 2 },
      { messageId: "m2", kind: "voice", status: "saved", path: "media/m2.wav", mime: "audio/wav", bytes: 2 },
      { messageId: "m3", kind: "video", status: "missing", reason: "WECHAT_MEDIA_UNAVAILABLE" },
    ],
    avatarResources: [
      { username: "wxid_li", status: "saved", path: "avatars/a0.png", mime: "image/png" },
      { username: "wxid_me", status: "missing" },
    ],
    ...overrides,
  };
}

test("html escapes text, links local media, and renders rich semantics", () => {
  const html = formatWechatArchiveHtml(documentFor());

  assert.match(html, /^<!doctype html>/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
  assert.match(html, /<img class="media image" src="media\/m1\.jpg"/);
  assert.match(html, /<audio class="media" controls[^>]*src="media\/m2\.wav"/);
  assert.match(html, /Video not cached locally/);
  assert.match(html, /Sticker|File|Forward/);
  assert.match(html, /contract\.pdf/);
  assert.match(html, /Li Wei recalled a message/);
  assert.match(html, /data-search="/);
  assert.match(html, /id="q"/);
  assert.match(html, /src="avatars\/a0\.png"/);
  assert.doesNotMatch(html, /src="http/);
  assert.doesNotMatch(html, /<appmsg>raw<\/appmsg>/);
});

test("a quoted reply renders its quote and reply exactly once", () => {
  const html = formatWechatArchiveHtml(
    documentFor({
      messages: [
        message({
          id: "q1",
          text: "At six.",
          quote: { sender: "Li Wei", text: "When?" },
        }),
      ],
      assets: new Map(),
      avatars: new Map(),
      resources: [],
      avatarResources: [],
    }),
  );
  assert.match(html, /When\?/);
  assert.equal((html.match(/At six\./g) ?? []).length, 1);
});

test("manifest records resources and dropped the raw message bodies", () => {
  const manifest = JSON.parse(formatWechatArchiveManifest(documentFor()));

  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.appVersion, "9.9.9");
  assert.equal(manifest.messageCount, MESSAGES.length);
  assert.deepEqual(manifest.assets, { saved: 2, missing: 1, excluded: 0 });
  assert.equal(manifest.resources[2].reason, "WECHAT_MEDIA_UNAVAILABLE");
  assert.equal(manifest.avatars[1].status, "missing");
  assert.doesNotMatch(JSON.stringify(manifest), /contract\.pdf|Hello/);
});

function harness(overrides = {}) {
  const calls = {
    admin: 0,
    messages: 0,
    media: [],
    avatars: [],
    zips: [],
    dialogs: [],
    writes: [],
    audits: [],
  };
  const deps = {
    requireAdmin: async () => {
      calls.admin += 1;
      return { operatorId: "op1" };
    },
    readMessages: async () => {
      calls.messages += 1;
      return overrides.messages ?? { messages: overrides.rows ?? MESSAGES };
    },
    readMedia: async ({ mediaId, kind, maxBytes }) => {
      calls.media.push({ mediaId, kind, maxBytes });
      if (overrides.mediaError?.[mediaId]) throw overrides.mediaError[mediaId];
      if (kind === "image") return { mime: "image/jpeg", bytes: new Uint8Array([1, 2]) };
      if (kind === "voice") return { mime: "audio/wav", bytes: new Uint8Array([3, 4]) };
      if (kind === "video") return { mime: "video/mp4", bytes: new Uint8Array([5, 6]) };
      return null;
    },
    readAvatar: async (username) => {
      calls.avatars.push(username);
      if (username === "wxid_li") return { mime: "image/png", bytes: new Uint8Array([7]) };
      return null;
    },
    zip: async (files) => {
      calls.zips.push(files);
      return new Uint8Array([9, 9, 9]);
    },
    showSaveDialog: async (options) => {
      calls.dialogs.push(options);
      return overrides.canceled === true
        ? { canceled: true }
        : { canceled: false, filePath: overrides.filePath ?? "C:\\Exports\\chat.zip" };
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
  return { exporter: createWechatConversationArchive(deps), calls };
}

const REQUEST = {
  sessionId: SESSION.id,
  sessionTitle: SESSION.title,
  sessionKind: "group",
};

test("the admin gate runs before any conversation or media read", async () => {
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
  assert.equal(calls.messages, 0);
  assert.equal(calls.media.length, 0);
  assert.equal(calls.dialogs.length, 0);
  assert.equal(calls.zips.length, 0);
});

test("a saved archive writes one ZIP with html, manifest, media and avatars", async () => {
  const { exporter, calls } = harness();
  const result = await exporter.export(REQUEST);

  assert.equal(result.status, "saved");
  assert.equal(result.format, "html");
  assert.equal(result.messageCount, MESSAGES.length);
  assert.equal(result.assetCount, 4, "three media rows plus one avatar");
  assert.equal(result.skippedCount, 0);
  assert.equal(result.excludedCount, 0);
  assert.equal(result.fileName, "chat.zip");
  assert.ok(
    calls.dialogs[0].defaultPath.endsWith(
      "Studio group-archive-20261212-110000.zip",
    ),
  );
  const entries = calls.zips[0];
  const paths = entries.map((entry) => entry.path);
  assert.ok(paths.includes("index.html"));
  assert.ok(paths.includes("manifest.json"));
  assert.ok(paths.some((path) => path.startsWith("media/")));
  assert.ok(paths.some((path) => path.startsWith("avatars/")));
  const html = entries.find((entry) => entry.path === "index.html").data;
  assert.match(html, /media\/m1\.jpg/);
  assert.match(html, /&lt;script&gt;/);

  const entry = calls.audits[0];
  assert.equal(entry.kind, "export");
  assert.equal(entry.reasonCode, "archive");
  assert.equal(entry.conversationId, SESSION.id);
  assert.deepEqual(JSON.parse(entry.payload), {
    format: "html",
    messageCount: MESSAGES.length,
    assetCount: 4,
    skippedCount: 0,
    excludedCount: 0,
  });
  assert.ok(!JSON.stringify(entry).includes("Hello"));
});

test("a canceled dialog reads no media and writes nothing", async () => {
  const { exporter, calls } = harness({ canceled: true });
  const result = await exporter.export(REQUEST);

  assert.deepEqual(result, { status: "canceled" });
  assert.equal(calls.media.length, 0);
  assert.equal(calls.zips.length, 0);
  assert.equal(calls.writes.length, 0);
  assert.equal(calls.audits.length, 0);
});

test("an empty conversation refuses before the dialog", async () => {
  const { exporter, calls } = harness({ rows: [] });
  await assert.rejects(
    exporter.export(REQUEST),
    (error) => error.errorCode === "WECHAT_EXPORT_EMPTY",
  );
  assert.equal(calls.dialogs.length, 0);
});

test("missing media and a full budget degrade into manifest statuses", async () => {
  const { exporter, calls } = harness({
    mediaError: { "video-1": Object.assign(new Error("missing"), { errorCode: "WECHAT_MEDIA_UNAVAILABLE" }) },
    deps: { maxTotalBytes: 2 },
  });
  const result = await exporter.export(REQUEST);

  assert.equal(result.status, "saved");
  assert.equal(result.assetCount, 1, "only the image fits; the voice is skipped");
  assert.equal(result.skippedCount, 2, "voice over budget and video missing");
  const manifest = calls.zips[0].find((entry) => entry.path === "manifest.json").data;
  assert.match(manifest, /WECHAT_ARCHIVE_SIZE_LIMIT/);
  const html = calls.zips[0].find((entry) => entry.path === "index.html").data;
  assert.match(html, /Voice not cached locally/);
  assert.match(html, /Video not cached locally/);
});

test("the text-only preset skips every media and avatar read", async () => {
  const { exporter, calls } = harness();
  const result = await exporter.export({ ...REQUEST, textOnly: true });

  assert.equal(result.status, "saved");
  assert.equal(result.assetCount, 0);
  assert.equal(result.skippedCount, 0);
  assert.equal(result.excludedCount, 3, "image, voice and video are excluded");
  assert.equal(calls.media.length, 0);
  assert.equal(calls.avatars.length, 0);
  const paths = calls.zips[0].map((entry) => entry.path);
  assert.equal(paths.some((path) => path.startsWith("media/")), false);
  assert.equal(paths.some((path) => path.startsWith("avatars/")), false);
  const html = calls.zips[0].find((entry) => entry.path === "index.html").data;
  assert.match(html, /excluded from this archive/);
  const manifest = JSON.parse(
    calls.zips[0].find((entry) => entry.path === "manifest.json").data,
  );
  assert.equal(manifest.assets.excluded, 3);
  assert.deepEqual(JSON.parse(calls.audits[0].payload), {
    format: "html",
    messageCount: MESSAGES.length,
    assetCount: 0,
    skippedCount: 0,
    excludedCount: 3,
  });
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
  registerWechatConversationArchiveIpc({
    registrar,
    getMainWindow: () => window,
    exporter: {
      export: async (request) => {
        seen.push(request);
        return { status: "canceled" };
      },
    },
  });
  assert.ok(handler);
  const event = { sender: window.webContents };

  await assert.rejects(
    handler(event, { sessionTitle: "t" }),
    (error) => error.errorCode === "INVALID_PARAMS",
  );
  await assert.rejects(
    handler(event, { sessionId: "s", sessionTitle: "t", format: "zip" }),
    (error) => error.errorCode === "INVALID_PARAMS",
  );
  await assert.rejects(
    handler(event, { sessionId: "s", sessionTitle: "t", textOnly: "yes" }),
    (error) => error.errorCode === "INVALID_PARAMS",
  );
  assert.equal(seen.length, 0);

  const result = await handler(event, {
    sessionId: "s",
    sessionTitle: "t",
    sessionKind: "direct",
  });
  assert.deepEqual(result, { status: "canceled" });
  assert.deepEqual(seen[0], {
    sessionId: "s",
    sessionTitle: "t",
    sessionKind: "direct",
  });

  await handler(event, { sessionId: "s", sessionTitle: "t", textOnly: true });
  assert.deepEqual(seen[1], {
    sessionId: "s",
    sessionTitle: "t",
    textOnly: true,
  });
});

test("the archive budget constant leaves room for media", () => {
  assert.ok(WECHAT_ARCHIVE_TOTAL_BYTES >= 100 * 1024 * 1024);
});

test("every archive error code resolves to copy in all nine catalogs", () => {
  const codes = [
    "WECHAT_EXPORT_EMPTY",
    "WECHAT_EXPORT_UNAVAILABLE",
    "WECHAT_EXPORT_WRITE_FAILED",
    "WECHAT_AUTH_REQUIRED",
    "WECHAT_FORBIDDEN",
    null,
  ];
  assert.equal(Object.keys(catalogs).length, 9);
  for (const code of codes) {
    const key = archiveErrorCopyKey(code);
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
