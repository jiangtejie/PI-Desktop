import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));

const mapModule = await import("../src/lib/wechat-assistant-sessions.ts");
const managerModule = await import("../src/features/wechat/conversations/assistant-session-manager.ts");
const contextModule = await import("../src/features/wechat/conversations/assistant-context.ts");

function deferred() {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function memoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem(key) {
      return data.has(key) ? data.get(key) : null;
    },
    setItem(key, value) {
      data.set(key, value);
    },
  };
}

function makeDeps(overrides = {}) {
  const state = {
    map: { ...(overrides.map ?? {}) },
    sessions: [...(overrides.sessions ?? [])],
  };
  const calls = { create: [], select: [], save: 0, refresh: 0 };
  const deps = {
    loadMap: () => ({ ...state.map }),
    saveMap: (map) => {
      state.map = { ...map };
      calls.save += 1;
    },
    listSessions: () => state.sessions.map((session) => ({ id: session.id })),
    createSession: async (title) => {
      calls.create.push(title);
      const created = overrides.createSession
        ? await overrides.createSession(title)
        : { id: `created-${calls.create.length}` };
      state.sessions.push(created);
      return created;
    },
    refreshSessions: async () => {
      calls.refresh += 1;
    },
    selectInPlace: async (id) => {
      calls.select.push(id);
    },
  };
  return { deps, state, calls };
}

test("the assistant session map round-trips through storage and degrades to empty", () => {
  assert.equal(mapModule.WECHAT_ASSISTANT_MAP_STORAGE_KEY, "pi.desktop.wechatAssistantSessions.v1");
  assert.equal(mapModule.assistantSessionMapKey("account-a", "wx-1"), "account-a|wx-1");

  const storage = memoryStorage();
  const map = { "account-a|wx-1": "session-1", "account-b|wx-2": "session-2" };
  mapModule.saveAssistantSessionMap(map, storage);
  assert.equal(
    storage.data.get(mapModule.WECHAT_ASSISTANT_MAP_STORAGE_KEY),
    JSON.stringify(map),
    "the map is stored as JSON under the versioned key",
  );
  assert.deepEqual(mapModule.loadAssistantSessionMap(storage), map);

  storage.data.set(mapModule.WECHAT_ASSISTANT_MAP_STORAGE_KEY, "{not json");
  assert.deepEqual(mapModule.loadAssistantSessionMap(storage), {}, "corrupt JSON reads as empty");

  storage.data.set(mapModule.WECHAT_ASSISTANT_MAP_STORAGE_KEY, "null");
  assert.deepEqual(mapModule.loadAssistantSessionMap(storage), {});

  storage.data.set(mapModule.WECHAT_ASSISTANT_MAP_STORAGE_KEY, JSON.stringify(["a", "b"]));
  assert.deepEqual(mapModule.loadAssistantSessionMap(storage), {}, "an array is not a map");

  storage.data.set(
    mapModule.WECHAT_ASSISTANT_MAP_STORAGE_KEY,
    JSON.stringify({ "account-a|wx-1": 7, "account-b|wx-2": "session-2" }),
  );
  assert.deepEqual(
    mapModule.loadAssistantSessionMap(storage),
    { "account-b|wx-2": "session-2" },
    "non-string entries are dropped, not coerced",
  );

  const blocked = {
    getItem() {
      throw new Error("storage disabled");
    },
    setItem() {
      throw new Error("storage disabled");
    },
  };
  assert.deepEqual(mapModule.loadAssistantSessionMap(blocked), {});
  mapModule.saveAssistantSessionMap({ "account-a|wx-1": "session-1" }, blocked);

  assert.deepEqual(mapModule.loadAssistantSessionMap(null), {});
  mapModule.saveAssistantSessionMap({ "account-a|wx-1": "session-1" }, null);
});

test("the reserved set mirrors the sessions the WeChat map owns", () => {
  const storage = memoryStorage();
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  try {
    Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
    assert.deepEqual([...mapModule.reservedAssistantSessionIds()], [], "an empty store reserves nothing");
    mapModule.saveAssistantSessionMap(
      { "account-a|wx-1": "session-1", "account-b|wx-2": "session-2" },
      storage,
    );
    assert.deepEqual(
      [...mapModule.reservedAssistantSessionIds()].sort(),
      ["session-1", "session-2"],
      "every mapped assistant session is reserved",
    );
  } finally {
    if (descriptor) Object.defineProperty(globalThis, "localStorage", descriptor);
    else delete globalThis.localStorage;
  }
});

test("a mapped session is selected in place without creating anything", async () => {
  const { deps, calls } = makeDeps({
    map: { "account-a|wx-1": "session-1" },
    sessions: [{ id: "session-1" }],
  });
  const manager = managerModule.createAssistantSessionManager(deps);

  const id = await manager.ensure({ accountKey: "account-a", wechatSessionId: "wx-1", title: "Lead queue" });

  assert.equal(id, "session-1");
  assert.deepEqual(calls.select, ["session-1"]);
  assert.deepEqual(calls.create, [], "an existing mapping never creates");
  assert.equal(calls.refresh, 0);
  assert.equal(calls.save, 0, "an existing mapping is not rewritten");
});

test("a stale mapped id falls back to a fresh creation", async () => {
  const { deps, calls, state } = makeDeps({
    map: { "account-a|wx-1": "deleted-session" },
    sessions: [{ id: "session-9" }],
  });
  const manager = managerModule.createAssistantSessionManager(deps);

  const id = await manager.ensure({ accountKey: "account-a", wechatSessionId: "wx-1", title: "Lead queue" });

  assert.equal(id, "created-1");
  assert.deepEqual(calls.create, ["Lead queue"]);
  assert.equal(state.map["account-a|wx-1"], "created-1", "the stale mapping is replaced");
  assert.equal(calls.refresh, 1, "the created session is refreshed into the list");
  assert.deepEqual(calls.select, ["created-1"]);
});

test("a creation saves the mapping, refreshes the list, then selects", async () => {
  const events = [];
  const manager = managerModule.createAssistantSessionManager({
    loadMap: () => ({}),
    saveMap: (map) => {
      events.push(`save:${map["account-a|wx-1"]}`);
    },
    listSessions: () => [],
    createSession: async (title) => {
      events.push(`create:${title}`);
      return { id: "session-1" };
    },
    refreshSessions: async () => {
      events.push("refresh");
    },
    selectInPlace: async (id) => {
      events.push(`select:${id}`);
    },
  });

  const id = await manager.ensure({ accountKey: "account-a", wechatSessionId: "wx-1", title: "Lead queue" });

  assert.equal(id, "session-1");
  assert.deepEqual(events, ["create:Lead queue", "save:session-1", "refresh", "select:session-1"]);
});

test("a replayed ensure for the same conversation creates one session", async () => {
  const creation = deferred();
  const { deps, calls, state } = makeDeps({ createSession: () => creation.promise });
  const manager = managerModule.createAssistantSessionManager(deps);

  const first = manager.ensure({ accountKey: "account-a", wechatSessionId: "wx-1", title: "Lead queue" });
  const second = manager.ensure({ accountKey: "account-a", wechatSessionId: "wx-1", title: "Lead queue" });
  assert.equal(calls.create.length, 1, "the replay joins the in-flight create");

  creation.resolve({ id: "session-1" });
  assert.equal(await first, null, "the superseded ensure never selects");
  assert.equal(await second, "session-1");
  assert.deepEqual(calls.select, ["session-1"], "only the latest ensure selects");
  assert.equal(calls.save, 1);
  assert.equal(calls.refresh, 1);
  assert.deepEqual(state.map, { "account-a|wx-1": "session-1" });
});

test("racing conversations: only the latest ensure selects", async () => {
  const firstCreation = deferred();
  const secondCreation = deferred();
  const pendingCreates = [firstCreation, secondCreation];
  const { deps, calls, state } = makeDeps({ createSession: () => pendingCreates.shift().promise });
  const manager = managerModule.createAssistantSessionManager(deps);

  const first = manager.ensure({ accountKey: "account-a", wechatSessionId: "wx-1", title: "Lead queue" });
  const second = manager.ensure({ accountKey: "account-b", wechatSessionId: "wx-2", title: "Partner group" });
  assert.equal(calls.create.length, 2, "different keys each create");

  firstCreation.resolve({ id: "session-a" });
  assert.equal(await first, null, "the earlier ensure is stale");
  assert.deepEqual(calls.select, [], "a stale ensure never selects");

  secondCreation.resolve({ id: "session-b" });
  assert.equal(await second, "session-b");
  assert.deepEqual(calls.select, ["session-b"]);
  assert.deepEqual(
    state.map,
    { "account-a|wx-1": "session-a", "account-b|wx-2": "session-b" },
    "a late create still remembers its mapping",
  );
});

test("an invalidated create still remembers the mapping but never selects", async () => {
  const creation = deferred();
  const { deps, calls, state } = makeDeps({ createSession: () => creation.promise });
  const manager = managerModule.createAssistantSessionManager(deps);

  const pending = manager.ensure({ accountKey: "account-a", wechatSessionId: "wx-1", title: "Lead queue" });
  manager.invalidate();
  creation.resolve({ id: "session-1" });

  assert.equal(await pending, null);
  assert.deepEqual(calls.select, [], "a late create never selects");
  assert.deepEqual(state.map, { "account-a|wx-1": "session-1" });
});

test("a retry after a failed list refresh reuses the created session", async () => {
  // The create and the map write succeed, then the list refresh throws. The
  // panel shows its failure state and Retry runs ensure again; the created
  // session is not in inventory, so only the manager's own record can stop a
  // second session from being minted for the same conversation.
  const events = [];
  const sessions = [];
  const map = {};
  let refreshFails = true;
  const manager = managerModule.createAssistantSessionManager({
    loadMap: () => ({ ...map }),
    saveMap: (next) => {
      Object.assign(map, next);
    },
    listSessions: () => sessions.map((session) => ({ id: session.id })),
    createSession: async (title) => {
      events.push(`create:${title}`);
      return { id: "session-1" };
    },
    refreshSessions: async () => {
      events.push("refresh");
      if (refreshFails) throw new Error("list refresh failed");
    },
    selectInPlace: async (id) => {
      events.push(`select:${id}`);
    },
  });

  await assert.rejects(
    manager.ensure({ accountKey: "account-a", wechatSessionId: "wx-1", title: "Lead queue" }),
    /list refresh failed/,
  );
  assert.deepEqual(map, { "account-a|wx-1": "session-1" }, "the created session stays mapped");
  assert.deepEqual(sessions, [], "the failed refresh never published the session");

  refreshFails = false;
  const id = await manager.ensure({
    accountKey: "account-a",
    wechatSessionId: "wx-1",
    title: "Lead queue",
  });

  assert.equal(id, "session-1", "the retry reuses the session this manager created");
  assert.deepEqual(
    events,
    ["create:Lead queue", "refresh", "select:session-1"],
    "the retry selects the known session without creating a second one",
  );
});

test("the prompt prefix carries only the conversation id and title", () => {
  const prefix = contextModule.buildAssistantPromptPrefix({ id: "session-1", title: 'He said "hi"' });
  assert.equal(
    prefix,
    'WeChat conversation context: id=session-1, title="He said \\"hi\\"". Use the WeChat tools only when needed.',
  );
});

test("submit prepends context only when asked, trims, and targets the session", async () => {
  const sent = [];
  let answer = true;
  const sendPrompt = async (content, draft, sessionId) => {
    sent.push({ content, draft, sessionId });
    return answer;
  };
  const context = { id: "session-1", title: "Lead queue" };

  assert.equal(
    await contextModule.submitAssistantPrompt({
      text: "  summarize today  ",
      sessionId: "session-1",
      includeContext: true,
      context,
      sendPrompt,
    }),
    true,
  );
  assert.deepEqual(sent[0], {
    content: `${contextModule.buildAssistantPromptPrefix(context)}\n\nsummarize today`,
    draft: undefined,
    sessionId: "session-1",
  });

  answer = false;
  assert.equal(
    await contextModule.submitAssistantPrompt({
      text: "hello",
      sessionId: "session-2",
      includeContext: false,
      context,
      sendPrompt,
    }),
    false,
    "the send result is passed through",
  );
  assert.deepEqual(sent[1], { content: "hello", draft: undefined, sessionId: "session-2" });

  assert.equal(
    await contextModule.submitAssistantPrompt({
      text: "   ",
      sessionId: "session-1",
      includeContext: true,
      context,
      sendPrompt,
    }),
    false,
    "empty text is refused",
  );
  assert.equal(sent.length, 2, "empty text never reaches sendPrompt");
});
