import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { IPC } from "@pi-desktop/shared";

register(pathToFileURL(join(import.meta.dirname, "helpers/ts-import-hooks.mjs")));
const { wechatDataApi } = await import("../src/features/wechat/wechat-data-api.ts");

test("sessions and messages go through the typed channels with params", async () => {
  const calls = [];
  globalThis.window = {
    piDesktop: {
      invoke: async (channel, params) => {
        calls.push([channel, params]);
        if (channel === IPC.invoke.wechatSessionsList) {
          return { ok: true, data: { sessions: [], nextCursor: null } };
        }
        return { ok: true, data: { messages: [], nextCursor: null } };
      },
    },
  };
  try {
    await wechatDataApi.sessions({ limit: 50 });
    await wechatDataApi.messages({ sessionId: "group-1", limit: 100 });
    assert.deepEqual(calls, [
      [IPC.invoke.wechatSessionsList, { query: "", limit: 50 }],
      [IPC.invoke.wechatMessagesList, { sessionId: "group-1", limit: 100 }],
    ]);
  } finally {
    delete globalThis.window;
  }
});

test("omitted limits default to the initial workbench page", async () => {
  const calls = [];
  globalThis.window = {
    piDesktop: {
      invoke: async (channel, params) => {
        calls.push([channel, params]);
        if (channel === IPC.invoke.wechatSessionsList) {
          return { ok: true, data: { sessions: [], nextCursor: null } };
        }
        return { ok: true, data: { messages: [], nextCursor: null } };
      },
    },
  };
  try {
    await wechatDataApi.sessions();
    await wechatDataApi.messages({ sessionId: "group-1" });
    assert.deepEqual(calls, [
      [IPC.invoke.wechatSessionsList, { query: "", limit: 50 }],
      [IPC.invoke.wechatMessagesList, { sessionId: "group-1", limit: 100 }],
    ]);
  } finally {
    delete globalThis.window;
  }
});

test("messages forwards a focus anchor only when requested", async () => {
  const calls = [];
  globalThis.window = {
    piDesktop: {
      invoke: async (channel, params) => {
        calls.push([channel, params]);
        return { ok: true, data: { messages: [], nextCursor: null } };
      },
    },
  };
  try {
    await wechatDataApi.messages({
      sessionId: "group-1",
      limit: 100,
      focusAt: 1_796_000_200_000,
    });
    await wechatDataApi.messages({ sessionId: "group-1", limit: 100 });
    assert.deepEqual(calls, [
      [
        IPC.invoke.wechatMessagesList,
        { sessionId: "group-1", limit: 100, focusAt: 1_796_000_200_000 },
      ],
      [IPC.invoke.wechatMessagesList, { sessionId: "group-1", limit: 100 }],
    ]);
  } finally {
    delete globalThis.window;
  }
});

test("messages forwards a wider window for older-message loading", async () => {
  const calls = [];
  globalThis.window = {
    piDesktop: {
      invoke: async (channel, params) => {
        calls.push([channel, params]);
        return { ok: true, data: { messages: [], nextCursor: null } };
      },
    },
  };
  try {
    await wechatDataApi.messages({ sessionId: "group-1", limit: 200 });
    await wechatDataApi.messages({ sessionId: "group-1", limit: 500 });
    assert.deepEqual(calls, [
      [IPC.invoke.wechatMessagesList, { sessionId: "group-1", limit: 200 }],
      [IPC.invoke.wechatMessagesList, { sessionId: "group-1", limit: 500 }],
    ]);
  } finally {
    delete globalThis.window;
  }
});

test("sessions forwards an optional search query", async () => {
  const calls = [];
  globalThis.window = {
    piDesktop: {
      invoke: async (channel, params) => {
        calls.push([channel, params]);
        return { ok: true, data: { sessions: [], nextCursor: null } };
      },
    },
  };
  try {
    await wechatDataApi.sessions({ query: "wang", limit: 25 });
    assert.deepEqual(calls, [[IPC.invoke.wechatSessionsList, { query: "wang", limit: 25 }]]);
  } finally {
    delete globalThis.window;
  }
});

test("message search goes through the typed channel with its params", async () => {
  const calls = [];
  const page = { messages: [], nextCursor: null };
  globalThis.window = {
    piDesktop: {
      invoke: async (channel, params) => {
        calls.push([channel, params]);
        return { ok: true, data: page };
      },
    },
  };
  try {
    const result = await wechatDataApi.searchMessages({ query: "货", limit: 10 });
    assert.deepEqual(result, page);
    assert.deepEqual(calls, [[IPC.invoke.wechatMessagesSearch, { query: "货", limit: 10 }]]);
  } finally {
    delete globalThis.window;
  }
});

test("message search defaults the limit to 20", async () => {
  const calls = [];
  globalThis.window = {
    piDesktop: {
      invoke: async (channel, params) => {
        calls.push([channel, params]);
        return { ok: true, data: { messages: [], nextCursor: null } };
      },
    },
  };
  try {
    await wechatDataApi.searchMessages({ query: "货" });
    assert.deepEqual(calls, [[IPC.invoke.wechatMessagesSearch, { query: "货", limit: 20 }]]);
  } finally {
    delete globalThis.window;
  }
});

test("message search preserves the stable WeChat error code", async () => {
  globalThis.window = {
    piDesktop: {
      invoke: async () => ({
        ok: false,
        error: { code: "WECHAT_INDEX_NOT_READY", message: "message search index is not available" },
      }),
    },
  };
  try {
    await assert.rejects(
      wechatDataApi.searchMessages({ query: "货" }),
      (error) => error.code === "WECHAT_INDEX_NOT_READY" &&
        error.errorCode === "WECHAT_INDEX_NOT_READY",
    );
  } finally {
    delete globalThis.window;
  }
});

test("media reads go through the typed channel with the media id", async () => {
  const calls = [];
  globalThis.window = {
    piDesktop: {
      invoke: async (channel, params) => {
        calls.push([channel, params]);
        return { ok: true, data: { kind: "image", mime: "image/png", bytes: 1, dataUrl: "data:image/png;base64,AA==" } };
      },
    },
  };
  try {
    const result = await wechatDataApi.media({ mediaId: "srv:1" });
    assert.equal(result.kind, "image");
    assert.deepEqual(calls, [[IPC.invoke.wechatMediaGet, { mediaId: "srv:1" }]]);
  } finally {
    delete globalThis.window;
  }
});

test("video reads go through the typed video channel with the media id", async () => {
  const calls = [];
  const videoResult = {
    kind: "video",
    mime: "video/mp4",
    bytes: 2048,
    expiresAt: Date.UTC(2026, 11, 5, 10, 30),
    url: "pi-wechat-media://0123456789abcdef0123456789abcdef",
  };
  globalThis.window = {
    piDesktop: {
      invoke: async (channel, params) => {
        calls.push([channel, params]);
        return { ok: true, data: videoResult };
      },
    },
  };
  try {
    const result = await wechatDataApi.video({ mediaId: "srv:9" });
    assert.deepEqual(result, videoResult);
    assert.deepEqual(calls, [[IPC.invoke.wechatMediaVideo, { mediaId: "srv:9" }]]);
  } finally {
    delete globalThis.window;
  }
});

test("video reads preserve the stable WeChat error code", async () => {
  globalThis.window = {
    piDesktop: {
      invoke: async () => ({
        ok: false,
        error: { code: "WECHAT_MEDIA_UNAVAILABLE", message: "video file is not cached locally" },
      }),
    },
  };
  try {
    await assert.rejects(
      wechatDataApi.video({ mediaId: "srv:9" }),
      (error) => error.code === "WECHAT_MEDIA_UNAVAILABLE" &&
        error.errorCode === "WECHAT_MEDIA_UNAVAILABLE",
    );
  } finally {
    delete globalThis.window;
  }
});

test("data API preserves the stable WeChat error code", async () => {
  globalThis.window = {
    piDesktop: {
      invoke: async () => ({
        ok: false,
        error: { code: "WECHAT_KEY_PARTIAL", message: "partial coverage" },
      }),
    },
  };
  try {
    await assert.rejects(
      wechatDataApi.sessions(),
      (error) => error.code === "WECHAT_KEY_PARTIAL" &&
        error.errorCode === "WECHAT_KEY_PARTIAL",
    );
  } finally {
    delete globalThis.window;
  }
});

test("contacts go through the typed channel with the query and limit", async () => {
  const calls = [];
  const contact = {
    id: "wxid_wang",
    username: "wxid_wang",
    displayName: "Wang",
    nickname: "Little Wang",
  };
  globalThis.window = {
    piDesktop: {
      invoke: async (channel, params) => {
        calls.push([channel, params]);
        return { ok: true, data: { contacts: [contact], nextCursor: null } };
      },
    },
  };
  try {
    const page = await wechatDataApi.contacts({ query: "wang", limit: 500 });
    assert.deepEqual(page.contacts, [contact], "the Result envelope is unwrapped");
    assert.deepEqual(calls, [
      [IPC.invoke.wechatContactsList, { query: "wang", limit: 500 }],
    ]);
  } finally {
    delete globalThis.window;
  }
});

test("omitted contact arguments default to the empty, bounded page", async () => {
  const calls = [];
  globalThis.window = {
    piDesktop: {
      invoke: async (channel, params) => {
        calls.push([channel, params]);
        return { ok: true, data: { contacts: [], nextCursor: null } };
      },
    },
  };
  try {
    await wechatDataApi.contacts();
    assert.deepEqual(calls, [[IPC.invoke.wechatContactsList, { query: "", limit: 200 }]]);
  } finally {
    delete globalThis.window;
  }
});

test("a contact avatar goes through its own channel and may be null", async () => {
  const calls = [];
  const avatar = {
    mime: "image/png",
    bytes: 24,
    dataUrl: "data:image/png;base64,iVBORw0KGgo=",
  };
  globalThis.window = {
    piDesktop: {
      invoke: async (channel, params) => {
        calls.push([channel, params]);
        return {
          ok: true,
          data: { avatar: params.username === "wxid_empty" ? null : avatar },
        };
      },
    },
  };
  try {
    assert.deepEqual(
      await wechatDataApi.contactAvatar({ username: "wxid_wang" }),
      avatar,
      "the avatar page unwraps to its optional image",
    );
    assert.equal(
      await wechatDataApi.contactAvatar({ username: "wxid_empty" }),
      null,
    );
    assert.deepEqual(calls, [
      [IPC.invoke.wechatContactsAvatar, { username: "wxid_wang" }],
      [IPC.invoke.wechatContactsAvatar, { username: "wxid_empty" }],
    ]);
  } finally {
    delete globalThis.window;
  }
});

test("contact reads preserve the stable WeChat error code", async () => {
  globalThis.window = {
    piDesktop: {
      invoke: async () => ({
        ok: false,
        error: { code: "WECHAT_KEY_PARTIAL", message: "partial coverage" },
      }),
    },
  };
  try {
    await assert.rejects(
      wechatDataApi.contacts({ query: "wang" }),
      (error) => error.code === "WECHAT_KEY_PARTIAL" &&
        error.errorCode === "WECHAT_KEY_PARTIAL",
    );
  } finally {
    delete globalThis.window;
  }
});
