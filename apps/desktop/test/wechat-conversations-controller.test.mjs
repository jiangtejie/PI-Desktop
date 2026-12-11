/**
 * Conversations controller behavior: connect -> sessions -> active thread,
 * selection retention across refreshes, stale selection protection, per-pane
 * stable error codes, mixed session + message search over a separate list
 * generation, and dispose lifecycle.
 *
 * The session column and the reading pane own separate failure fields, so a
 * failed thread never paints as a failed list (and vice versa); the tests here
 * assert the field that owns each failure.
 *
 * Conversation search merges two reads: the session page and the bounded
 * message-body hits. The message search owns its loading and error fields, so
 * an absent FTS index is a non-fatal hint instead of a failed list, retained
 * hits stay on screen while the newer message read loads, and a failed query
 * clears its hits so no snippet from another query stays on screen.
 *
 * The state carries the open session's summary beside its id: a filtered list
 * that no longer holds the open session must not take the reading pane down
 * with it, so a search leaves the summary alone and a thread retry re-reads
 * the summary instead of a row. A message-search hit is not a row of the
 * session page, so a selection may pass its `{id, title}` ref explicitly and
 * the reading pane still opens.
 *
 * The thread's latest-message window starts at the initial limit and grows by
 * one page step on `loadOlder` up to the maximum. An older read retains the
 * rows and the open session, owns `loadingOlder` and its own `olderErrorCode`
 * (the main `messagesErrorCode` stays reserved for initial and selection
 * reads), and a newer load, selection, or dispose drops its late answer.
 * Loads and selections reset the window and clear the paging fields.
 *
 * Only synthetic sessions and messages; no account data, keys, or real message
 * bodies are used anywhere in this file.
 */
import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

register(pathToFileURL(join(import.meta.dirname, "helpers/ts-import-hooks.mjs")));
const {
  createConversationsController,
  MESSAGE_INITIAL_LIMIT,
  MESSAGE_MAX_LIMIT,
  MESSAGE_PAGE_STEP,
} = await import("../src/features/wechat/conversations/conversations-controller.ts");

const SESSION_A = { id: "a", title: "Alpha", kind: "direct", unread: 1, lastMessageAt: 2 };
const SESSION_B = { id: "b", title: "Beta", kind: "group", unread: 0, lastMessageAt: 1 };
const MESSAGE_A = { id: "a:1", sessionId: "a", sender: "A", kind: "text", text: "hello", createdAt: 1 };
const MESSAGE_A_OLDER = {
  id: "a:0",
  sessionId: "a",
  sender: "A",
  kind: "text",
  text: "older hello",
  createdAt: 0,
};
const MESSAGE_B = { id: "b:1", sessionId: "b", sender: "B", kind: "text", text: "world", createdAt: 1 };
const HIT_BETA = {
  sessionId: "b",
  sessionTitle: "Beta",
  sender: "B",
  snippet: "wang said hi in Beta",
  createdAt: 2,
};
const HIT_ALPHA = {
  sessionId: "a",
  sessionTitle: "Alpha",
  sender: "A",
  snippet: "studio notes in Alpha",
  createdAt: 1,
};
const HIT_SESSION = { id: "hit-session", title: "Hit chat" };
const MESSAGE_HIT = {
  id: "hit-session:1",
  sessionId: HIT_SESSION.id,
  sender: "Kai",
  kind: "text",
  text: "the body that matched",
  createdAt: 3,
};

const COVERAGE = {
  layer: "passphrase",
  matched: 2,
  total: 2,
  missing: [],
  invalid: [],
  skipped: [],
  required: { session: true, contact: true, message: true },
  ok: true,
  partial: false,
};

const CONNECTED = { state: "connected", configured: true, platformSupported: true };

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Drain every queued microtask so the controller reaches its next `await`. */
const flush = () => new Promise((resolve) => setImmediate(resolve));

test("the initial snapshot starts in the list's loading state", () => {
  const controller = createConversationsController({
    ensureConnected: async () => CONNECTED,
    sessions: async () => ({ sessions: [], nextCursor: null }),
    messages: async () => ({ messages: [], nextCursor: null }),
  });
  const state = controller.getState();
  assert.deepEqual(state.sessions, []);
  assert.equal(state.query, "", "the list starts on the empty query");
  assert.equal(
    state.sessionsLoading,
    true,
    "the workbench's first frame is the loading row, not a flash of the empty state",
  );
  assert.equal(state.activeSessionId, null);
  assert.equal(state.activeSession, null, "nothing is selected on the first frame");
  assert.deepEqual(state.messages, []);
  assert.equal(state.messagesLoading, false);
  assert.deepEqual(state.messageHits, [], "no message-body hits before a search");
  assert.equal(state.messageSearchLoading, false);
  assert.equal(state.messageSearchErrorCode, null);
  assert.equal(state.sessionsErrorCode, null);
  assert.equal(state.messagesErrorCode, null);
  assert.equal(state.messageLimit, 100, "the thread opens on the initial 100-message window");
  assert.equal(state.loadingOlder, false);
  assert.equal(state.olderErrorCode, null, "no older-read failure on the first frame");
});

test("load connects, lists sessions, then opens the first thread", async () => {
  const calls = [];
  const api = {
    ensureConnected: async () => {
      calls.push(["ensureConnected"]);
      return CONNECTED;
    },
    sessions: async (query) => {
      calls.push(["sessions", query]);
      return { sessions: [SESSION_A, SESSION_B], coverage: COVERAGE, nextCursor: null };
    },
    messages: async (query) => {
      calls.push(["messages", query]);
      return { messages: [MESSAGE_A], nextCursor: null };
    },
  };
  const controller = createConversationsController(api);
  await controller.load();
  assert.deepEqual(calls, [
    ["ensureConnected"],
    ["sessions", { limit: 100, includeLastDirection: true }],
    ["messages", { sessionId: "a", limit: 100 }],
  ]);
  const state = controller.getState();
  assert.deepEqual(state.sessions, [SESSION_A, SESSION_B]);
  assert.equal(state.sessionsLoading, false);
  assert.equal(state.activeSessionId, "a");
  assert.deepEqual(state.activeSession, SESSION_A, "the load publishes the chosen summary");
  assert.deepEqual(state.messages, [MESSAGE_A]);
  assert.equal(state.messagesLoading, false);
  assert.deepEqual(state.coverage, COVERAGE);
  assert.equal(state.sessionsErrorCode, null);
  assert.equal(state.messagesErrorCode, null);
});

test("every session read asks for the last message direction", async () => {
  // The waiting filter derives rows from `lastMessageIsSend`/`lastMessageKind`
  // and nothing else, so the list read — the load and both search edges —
  // must always opt in; a read without the flag would silently empty the
  // waiting state until the next refresh.
  const queries = [];
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: async (query) => {
      queries.push(query);
      return { sessions: [SESSION_A], nextCursor: null };
    },
    messages: async () => ({ messages: [MESSAGE_A], nextCursor: null }),
    searchMessages: async () => ({ messages: [], nextCursor: null }),
  };
  const controller = createConversationsController(api);
  await controller.load();
  await controller.search("wang");
  await controller.search("");
  assert.deepEqual(queries, [
    { limit: 100, includeLastDirection: true },
    { query: "wang", limit: 100, includeLastDirection: true },
    { query: "", limit: 100, includeLastDirection: true },
  ]);
});

test("a slow session A response never replaces the later session B thread", async () => {
  const slowA = deferred();
  let messageCallsForA = 0;
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: async () => ({ sessions: [SESSION_A, SESSION_B], nextCursor: null }),
    messages: (query) => {
      if (query.sessionId === "a") {
        messageCallsForA += 1;
        return messageCallsForA === 1
          ? Promise.resolve({ messages: [MESSAGE_A], nextCursor: null })
          : slowA.promise;
      }
      return Promise.resolve({ messages: [MESSAGE_B], nextCursor: null });
    },
  };
  const controller = createConversationsController(api);
  await controller.load();
  assert.deepEqual(controller.getState().messages, [MESSAGE_A]);

  const stale = controller.selectSession("a");
  await controller.selectSession("b");
  assert.equal(controller.getState().activeSessionId, "b");
  assert.deepEqual(controller.getState().messages, [MESSAGE_B]);

  slowA.resolve({ messages: [MESSAGE_A], nextCursor: null });
  await stale;
  assert.equal(controller.getState().activeSessionId, "b");
  assert.deepEqual(controller.getState().messages, [MESSAGE_B]);
  assert.equal(controller.getState().messagesLoading, false);
});

test("a selection during a pending load ends the list loading state and wins", async () => {
  const ensure = deferred();
  const sessionsGate = deferred();
  const api = {
    ensureConnected: () => ensure.promise,
    sessions: () => sessionsGate.promise,
    messages: async (query) => ({
      messages: query.sessionId === "b" ? [MESSAGE_B] : [MESSAGE_A],
      nextCursor: null,
    }),
  };
  const controller = createConversationsController(api);
  const loading = controller.load();
  assert.equal(controller.getState().sessionsLoading, true);

  ensure.resolve(CONNECTED);
  await flush();
  // The load now waits for the session page; the user selects B first.
  const selected = controller.selectSession("b");
  assert.equal(controller.getState().sessionsLoading, false);
  await selected;
  assert.equal(controller.getState().activeSessionId, "b");
  assert.deepEqual(controller.getState().messages, [MESSAGE_B]);
  assert.equal(controller.getState().messagesLoading, false);

  // The superseded load answers late and must not replace the selection.
  sessionsGate.resolve({ sessions: [SESSION_A, SESSION_B], nextCursor: null });
  await loading;
  const state = controller.getState();
  assert.equal(state.sessionsLoading, false);
  assert.deepEqual(state.sessions, []);
  assert.equal(state.activeSessionId, "b");
  assert.deepEqual(state.messages, [MESSAGE_B]);
});

test("a reload while the first thread is still loading clears the stale thread", async () => {
  const sessionsGate = deferred();
  const slowMessages = deferred();
  let sessionsCalls = 0;
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: () => {
      sessionsCalls += 1;
      return sessionsCalls === 1
        ? sessionsGate.promise
        : Promise.resolve({ sessions: [], nextCursor: null });
    },
    messages: () => slowMessages.promise,
  };
  const controller = createConversationsController(api);
  const first = controller.load();
  sessionsGate.resolve({ sessions: [SESSION_A], nextCursor: null });
  await flush();
  assert.equal(controller.getState().sessionsLoading, false);
  assert.equal(controller.getState().messagesLoading, true);
  assert.equal(controller.getState().activeSessionId, "a");

  const second = controller.load();
  assert.equal(controller.getState().sessionsLoading, true);
  assert.equal(controller.getState().messagesLoading, false);
  await second;
  assert.equal(controller.getState().sessionsLoading, false);
  assert.equal(controller.getState().messagesLoading, false);
  assert.deepEqual(controller.getState().sessions, []);
  assert.equal(controller.getState().activeSessionId, null);
  assert.deepEqual(controller.getState().messages, []);

  // The superseded first load answers late; none of it may resurface.
  slowMessages.resolve({ messages: [MESSAGE_A], nextCursor: null });
  await first;
  const state = controller.getState();
  assert.equal(state.messagesLoading, false);
  assert.deepEqual(state.sessions, []);
  assert.equal(state.activeSessionId, null);
  assert.deepEqual(state.messages, []);
});

test("a refresh keeps the active selection when the new page still has it", async () => {
  const reads = [];
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: async () => ({ sessions: [SESSION_A, SESSION_B], nextCursor: null }),
    messages: async (query) => {
      reads.push(query.sessionId);
      return query.sessionId === "b"
        ? { messages: [MESSAGE_B], nextCursor: null }
        : { messages: [MESSAGE_A], nextCursor: null };
    },
  };
  const controller = createConversationsController(api);
  await controller.load();
  assert.equal(controller.getState().activeSessionId, "a");

  await controller.selectSession("b");
  assert.equal(controller.getState().activeSessionId, "b");
  assert.deepEqual(controller.getState().messages, [MESSAGE_B]);

  // List Retry re-reads the whole workbench, but the reading position must
  // survive it: B stays selected and B's messages reload instead of A's.
  await controller.refresh();
  const state = controller.getState();
  assert.equal(state.activeSessionId, "b", "the refresh keeps the selected session");
  assert.deepEqual(state.messages, [MESSAGE_B], "the refresh re-reads the selected thread");
  assert.equal(state.sessionsLoading, false);
  assert.equal(state.messagesLoading, false);
  assert.deepEqual(reads, ["a", "b", "b"], "the refresh reads B again, never the first row");
});

test("a refresh that finds no sessions clears the open thread", async () => {
  let page = { sessions: [SESSION_A], nextCursor: null };
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: async () => page,
    messages: async () => ({ messages: [MESSAGE_A], nextCursor: null }),
  };
  const controller = createConversationsController(api);
  await controller.load();
  assert.equal(controller.getState().activeSessionId, "a");
  assert.deepEqual(controller.getState().messages, [MESSAGE_A]);

  page = { sessions: [], nextCursor: null };
  await controller.refresh();
  const state = controller.getState();
  assert.deepEqual(state.sessions, []);
  assert.equal(state.sessionsLoading, false);
  assert.equal(state.activeSessionId, null);
  assert.deepEqual(state.messages, []);
  assert.equal(state.messagesLoading, false);
});

test("a failed connect keeps the stable code and never lists sessions", async () => {
  let sessionsCalled = false;
  const api = {
    ensureConnected: async () => {
      throw Object.assign(new Error("key ring rejected"), {
        code: "WECHAT_KEY_INVALID",
        errorCode: "WECHAT_KEY_INVALID",
      });
    },
    sessions: async () => {
      sessionsCalled = true;
      return { sessions: [], nextCursor: null };
    },
    messages: async () => ({ messages: [], nextCursor: null }),
  };
  const controller = createConversationsController(api);
  await controller.load();
  assert.equal(sessionsCalled, false);
  const state = controller.getState();
  assert.equal(state.sessionsLoading, false);
  assert.equal(state.sessionsErrorCode, "WECHAT_KEY_INVALID");
  assert.equal(state.messagesErrorCode, null, "a connect failure is not a thread failure");
  assert.deepEqual(state.sessions, []);
});

test("a non-connected status stops before sessions and keeps its code", async () => {
  let sessionsCalled = false;
  const api = {
    ensureConnected: async () => ({
      state: "error",
      configured: true,
      platformSupported: true,
      errorCode: "WECHAT_DB_BUSY",
    }),
    sessions: async () => {
      sessionsCalled = true;
      return { sessions: [], nextCursor: null };
    },
    messages: async () => ({ messages: [], nextCursor: null }),
  };
  const controller = createConversationsController(api);
  await controller.load();
  assert.equal(sessionsCalled, false);
  assert.equal(controller.getState().sessionsErrorCode, "WECHAT_DB_BUSY");

  const bare = {
    state: "disconnected",
    configured: false,
    platformSupported: true,
  };
  const second = createConversationsController({
    ensureConnected: async () => bare,
    sessions: async () => {
      throw new Error("sessions must not be called for a non-connected status");
    },
    messages: async () => ({ messages: [], nextCursor: null }),
  });
  await second.load();
  assert.equal(second.getState().sessionsErrorCode, "WECHAT_NOT_CONNECTED");
});

test("an unknown failure falls back to WECHAT_CONNECTION_INVALID", async () => {
  const api = {
    ensureConnected: async () => {
      throw new Error("bridge down");
    },
    sessions: async () => {
      throw new Error("sessions must not be called after a failed connect");
    },
    messages: async () => ({ messages: [], nextCursor: null }),
  };
  const controller = createConversationsController(api);
  await controller.load();
  const state = controller.getState();
  assert.equal(state.sessionsLoading, false);
  assert.equal(state.sessionsErrorCode, "WECHAT_CONNECTION_INVALID");
});

test("each pane owns its failure, so one failure never paints over the other pane", async () => {
  const failure = (code) => Object.assign(new Error(code), { code, errorCode: code });

  const threadFailure = createConversationsController({
    ensureConnected: async () => CONNECTED,
    sessions: async () => ({ sessions: [SESSION_A], nextCursor: null }),
    messages: async () => {
      throw failure("WECHAT_DB_BUSY");
    },
  });
  await threadFailure.load();
  let state = threadFailure.getState();
  assert.deepEqual(state.sessions, [SESSION_A], "the session list survives a failed thread");
  assert.equal(state.activeSessionId, "a");
  assert.equal(state.sessionsLoading, false);
  assert.equal(state.messagesLoading, false);
  assert.equal(state.messagesErrorCode, "WECHAT_DB_BUSY", "the thread failure lands on the thread");
  assert.equal(state.sessionsErrorCode, null, "a failed thread does not fail the session list");

  const listFailure = createConversationsController({
    ensureConnected: async () => CONNECTED,
    sessions: async () => {
      throw failure("WECHAT_DB_BUSY");
    },
    messages: async () => ({ messages: [], nextCursor: null }),
  });
  await listFailure.load();
  state = listFailure.getState();
  assert.equal(state.sessionsErrorCode, "WECHAT_DB_BUSY", "the list failure lands on the list");
  assert.equal(state.messagesErrorCode, null, "a failed list does not fail the thread");
});

test("a thread retry clears its failure when the read starts", async () => {
  const retryGate = deferred();
  let failing = true;
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: async () => ({ sessions: [SESSION_A], nextCursor: null }),
    messages: () => {
      if (failing) {
        return Promise.reject(
          Object.assign(new Error("db busy"), {
            code: "WECHAT_DB_BUSY",
            errorCode: "WECHAT_DB_BUSY",
          }),
        );
      }
      return retryGate.promise;
    },
  };
  const controller = createConversationsController(api);
  await controller.load();
  assert.equal(controller.getState().messagesErrorCode, "WECHAT_DB_BUSY");

  failing = false;
  const retry = controller.selectSession("a");
  const atStart = controller.getState();
  assert.equal(atStart.messagesErrorCode, null, "the retry clears the failure as it starts");
  assert.equal(atStart.messagesLoading, true);
  retryGate.resolve({ messages: [MESSAGE_A], nextCursor: null });
  await retry;
  assert.equal(controller.getState().messagesErrorCode, null);
  assert.deepEqual(controller.getState().messages, [MESSAGE_A]);
});

test("a load retry clears the previous list failure before the connect answers", async () => {
  const connectGate = deferred();
  let ensureCalls = 0;
  let failing = true;
  const api = {
    ensureConnected: () => {
      ensureCalls += 1;
      return ensureCalls === 1 ? Promise.resolve(CONNECTED) : connectGate.promise;
    },
    sessions: () => {
      if (failing) {
        return Promise.reject(
          Object.assign(new Error("db busy"), {
            code: "WECHAT_DB_BUSY",
            errorCode: "WECHAT_DB_BUSY",
          }),
        );
      }
      return Promise.resolve({ sessions: [SESSION_A], nextCursor: null });
    },
    messages: async () => ({ messages: [MESSAGE_A], nextCursor: null }),
  };
  const controller = createConversationsController(api);
  await controller.load();
  assert.equal(controller.getState().sessionsErrorCode, "WECHAT_DB_BUSY");

  failing = false;
  const retry = controller.load();
  // The retry's connect promise is still pending, so the cleared failure and
  // the raised loading flag can only come from the load start itself.
  const atStart = controller.getState();
  assert.equal(atStart.sessionsErrorCode, null, "the retry clears the list failure as it starts");
  assert.equal(atStart.sessionsLoading, true);
  connectGate.resolve(CONNECTED);
  await retry;
  const state = controller.getState();
  assert.equal(state.sessionsLoading, false);
  assert.equal(state.sessionsErrorCode, null);
  assert.deepEqual(state.sessions, [SESSION_A]);
  assert.equal(state.activeSessionId, "a");
  assert.deepEqual(state.messages, [MESSAGE_A]);
});

test("dispose drops the late thread answer and clears listeners", async () => {
  const slow = deferred();
  let messageCalls = 0;
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: async () => ({ sessions: [SESSION_A], nextCursor: null }),
    messages: () => {
      messageCalls += 1;
      return messageCalls === 1
        ? Promise.resolve({ messages: [MESSAGE_A], nextCursor: null })
        : slow.promise;
    },
  };
  const controller = createConversationsController(api);
  let notified = 0;
  controller.subscribe(() => {
    notified += 1;
  });
  await controller.load();
  assert.ok(notified > 0, "a loaded controller notifies its subscribers");

  const pending = controller.selectSession("b");
  const atDispose = controller.getState();
  assert.equal(atDispose.messagesLoading, true);
  const notifiedAtDispose = notified;

  controller.dispose();
  slow.resolve({ messages: [MESSAGE_B], nextCursor: null });
  await pending;

  assert.deepEqual(controller.getState(), atDispose);
  assert.equal(notified, notifiedAtDispose, "a disposed controller has no listeners");
});

test("a load after dispose revives the controller", async () => {
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: async () => ({ sessions: [SESSION_A], nextCursor: null }),
    messages: async () => ({ messages: [MESSAGE_A], nextCursor: null }),
  };
  const controller = createConversationsController(api);
  await controller.load();
  controller.dispose();
  await controller.load();
  const state = controller.getState();
  assert.deepEqual(state.sessions, [SESSION_A]);
  assert.deepEqual(state.messages, [MESSAGE_A]);
  assert.equal(state.sessionsLoading, false);
  assert.equal(state.sessionsErrorCode, null);
  assert.equal(state.messagesErrorCode, null);
});

test("search updates the session list and never moves the open thread", async () => {
  const searchGate = deferred();
  const calls = [];
  let sessionsCalls = 0;
  const api = {
    ensureConnected: async () => {
      calls.push(["ensureConnected"]);
      return CONNECTED;
    },
    sessions: (query) => {
      calls.push(["sessions", query]);
      sessionsCalls += 1;
      if (sessionsCalls === 1) {
        return Promise.resolve({
          sessions: [SESSION_A, SESSION_B],
          coverage: COVERAGE,
          nextCursor: null,
        });
      }
      return searchGate.promise;
    },
    messages: async (query) => {
      calls.push(["messages", query]);
      return { messages: [MESSAGE_A], nextCursor: null };
    },
    searchMessages: async () => ({ messages: [], nextCursor: null }),
  };
  const controller = createConversationsController(api);
  await controller.load();

  const searching = controller.search("wang");
  const atStart = controller.getState();
  assert.equal(atStart.query, "wang", "the typed query is state");
  assert.equal(atStart.sessionsLoading, true);
  assert.equal(atStart.sessionsErrorCode, null);
  assert.deepEqual(
    atStart.sessions,
    [SESSION_A, SESSION_B],
    "rows stay on screen while the search loads",
  );
  assert.equal(atStart.activeSessionId, "a", "a search never changes the open thread");
  assert.deepEqual(
    atStart.activeSession,
    SESSION_A,
    "a search never drops the open session's summary",
  );
  assert.deepEqual(atStart.messages, [MESSAGE_A]);
  assert.equal(atStart.messagesLoading, false);

  const SEARCH_COVERAGE = { ...COVERAGE, matched: 1 };
  searchGate.resolve({ sessions: [SESSION_B], coverage: SEARCH_COVERAGE, nextCursor: null });
  await searching;

  const state = controller.getState();
  assert.deepEqual(state.sessions, [SESSION_B]);
  assert.deepEqual(state.coverage, SEARCH_COVERAGE, "the search page carries its coverage");
  assert.equal(state.query, "wang");
  assert.equal(state.sessionsLoading, false);
  assert.equal(state.activeSessionId, "a");
  assert.deepEqual(
    state.activeSession,
    SESSION_A,
    "the filtered-out open session keeps its summary for the reading pane",
  );
  assert.deepEqual(state.messages, [MESSAGE_A]);
  assert.equal(state.messagesLoading, false);
  assert.deepEqual(
    calls.at(-1),
    ["sessions", { query: "wang", limit: 100, includeLastDirection: true }],
    "the search reads the bounded page with the typed query",
  );
});

test("a thread retry after a filtered search still targets the open session", async () => {
  const messageReads = [];
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: async (query) =>
      query.query === "studio"
        ? { sessions: [SESSION_B], nextCursor: null }
        : { sessions: [SESSION_A, SESSION_B], nextCursor: null },
    messages: async (query) => {
      messageReads.push(query.sessionId);
      return query.sessionId === "a"
        ? { messages: [MESSAGE_A], nextCursor: null }
        : { messages: [MESSAGE_B], nextCursor: null };
    },
    searchMessages: async () => ({ messages: [], nextCursor: null }),
  };
  const controller = createConversationsController(api);
  await controller.load();
  await controller.search("studio");
  const filtered = controller.getState();
  assert.deepEqual(filtered.sessions, [SESSION_B], "the search filtered the open session out");
  assert.equal(filtered.activeSessionId, "a");
  assert.deepEqual(filtered.activeSession, SESSION_A);

  // The reading pane's Retry re-selects the open session by id. The filtered
  // rows no longer contain it, so the summary must come from the open session
  // itself and the read must still target it.
  await controller.selectSession("a");
  const state = controller.getState();
  assert.equal(state.activeSessionId, "a");
  assert.deepEqual(state.activeSession, SESSION_A, "the retry keeps the open summary");
  assert.deepEqual(state.messages, [MESSAGE_A], "the retry re-reads the open session");
  assert.equal(messageReads.at(-1), "a", "the retry never reads a filtered row");

  // A row from the filtered page still opens its own summary.
  await controller.selectSession("b");
  assert.equal(controller.getState().activeSessionId, "b");
  assert.deepEqual(controller.getState().activeSession, SESSION_B);
});

test("a message-search hit opens its thread even when the rows do not contain it", async () => {
  const messageReads = [];
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: async () => ({ sessions: [SESSION_A, SESSION_B], nextCursor: null }),
    messages: async (query) => {
      messageReads.push(query.sessionId);
      return query.sessionId === HIT_SESSION.id
        ? { messages: [MESSAGE_HIT], nextCursor: null }
        : { messages: [MESSAGE_A], nextCursor: null };
    },
    searchMessages: async () => ({ messages: [HIT_BETA], nextCursor: null }),
  };
  const controller = createConversationsController(api);
  await controller.load();
  assert.equal(controller.getState().activeSessionId, "a");
  assert.equal(
    controller.getState().sessions.some((session) => session.id === HIT_SESSION.id),
    false,
    "the hit's session is not a row of the session page",
  );

  // A hit row carries only the id/title pair, so the selection supplies it
  // explicitly; without that ref there is nothing to put in the reading pane.
  await controller.selectSession(HIT_SESSION.id, HIT_SESSION);
  let state = controller.getState();
  assert.equal(state.activeSessionId, HIT_SESSION.id);
  assert.deepEqual(
    state.activeSession,
    HIT_SESSION,
    "the explicit ref becomes the open session's summary",
  );
  assert.deepEqual(state.messages, [MESSAGE_HIT], "the hit's thread loads");
  assert.equal(state.messagesLoading, false);
  assert.equal(state.messagesErrorCode, null);
  assert.equal(
    messageReads.at(-1),
    HIT_SESSION.id,
    "the message read targets the hit's session",
  );

  // The thread retry re-selects by id only; the open ref survives via the
  // active-session fallback, so the pane keeps its title.
  await controller.selectSession(HIT_SESSION.id);
  state = controller.getState();
  assert.deepEqual(state.activeSession, HIT_SESSION, "the retry keeps the hit's ref");
  assert.deepEqual(state.messages, [MESSAGE_HIT]);
  assert.equal(messageReads.at(-1), HIT_SESSION.id);

  // An explicit ref also wins over a matching row's summary, so a hit that
  // names a session the list also returned keeps the hit's title.
  await controller.selectSession("b", { id: "b", title: "Beta (hit)" });
  state = controller.getState();
  assert.equal(state.activeSessionId, "b");
  assert.deepEqual(state.activeSession, { id: "b", title: "Beta (hit)" });
  assert.equal(messageReads.at(-1), "b");
});

test("a hit opens a focus window and back to latest restores the latest page", async () => {
  const calls = [];
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: async () => ({ sessions: [SESSION_A], nextCursor: null }),
    messages: async (query) => {
      calls.push(query);
      if (query.focusAt !== undefined) {
        return {
          messages: [MESSAGE_HIT],
          focusMessageId: MESSAGE_HIT.id,
          nextCursor: null,
        };
      }
      return { messages: [MESSAGE_A], nextCursor: null };
    },
  };
  const controller = createConversationsController(api);
  await controller.load();

  await controller.selectMessageHit({
    sessionId: HIT_SESSION.id,
    sessionTitle: HIT_SESSION.title,
    sender: "Kai",
    snippet: "the body that matched",
    createdAt: 3,
  });
  let state = controller.getState();
  assert.deepEqual(calls.at(-1), {
    sessionId: HIT_SESSION.id,
    limit: 100,
    focusAt: 3,
  });
  assert.deepEqual(state.activeSession, HIT_SESSION);
  assert.deepEqual(state.messages, [MESSAGE_HIT]);
  assert.equal(state.messageFocusAt, 3);
  assert.equal(state.focusMessageId, MESSAGE_HIT.id);
  assert.equal(state.messagesLoading, false);

  const reads = calls.length;
  await controller.loadOlder();
  assert.equal(calls.length, reads, "focus mode never grows the latest window");

  await controller.clearMessageFocus();
  state = controller.getState();
  assert.deepEqual(calls.at(-1), { sessionId: HIT_SESSION.id, limit: 100 });
  assert.equal(state.messageFocusAt, null);
  assert.equal(state.focusMessageId, null);
  assert.deepEqual(state.messages, [MESSAGE_A], "the latest page returns");
});

test("a slow focus read cannot publish after a newer selection", async () => {
  const focusGate = deferred();
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: async () => ({ sessions: [SESSION_A], nextCursor: null }),
    messages: (query) =>
      query.focusAt === undefined
        ? Promise.resolve({ messages: [MESSAGE_A], nextCursor: null })
        : focusGate.promise,
  };
  const controller = createConversationsController(api);
  await controller.load();
  const focusing = controller.selectMessageHit({
    sessionId: HIT_SESSION.id,
    sessionTitle: HIT_SESSION.title,
    sender: "Kai",
    snippet: "the body that matched",
    createdAt: 3,
  });
  await flush();
  await controller.selectSession("a");
  focusGate.resolve({
    messages: [MESSAGE_HIT],
    focusMessageId: MESSAGE_HIT.id,
    nextCursor: null,
  });
  await focusing;
  const state = controller.getState();
  assert.equal(state.activeSessionId, "a");
  assert.equal(state.messageFocusAt, null);
  assert.equal(state.focusMessageId, null);
  assert.deepEqual(state.messages, [MESSAGE_A], "the newer latest read survives");
});

test("a hit without a usable timestamp opens the latest thread", async () => {
  const calls = [];
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: async () => ({ sessions: [SESSION_A], nextCursor: null }),
    messages: async (query) => {
      calls.push(query);
      return { messages: [MESSAGE_A], nextCursor: null };
    },
  };
  const controller = createConversationsController(api);
  await controller.load();
  await controller.selectMessageHit({
    sessionId: HIT_SESSION.id,
    sessionTitle: HIT_SESSION.title,
    sender: "Kai",
    snippet: "corrupt moment",
    createdAt: 0,
  });
  assert.equal("focusAt" in calls.at(-1), false);
  assert.equal(controller.getState().messageFocusAt, null);
  assert.equal(controller.getState().focusMessageId, null);
});

test("a newer search wins over a slow earlier search", async () => {
  const slowWang = deferred();
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: (query) =>
      query.query === "wang"
        ? slowWang.promise
        : Promise.resolve({ sessions: [SESSION_B], nextCursor: null }),
    messages: async () => ({ messages: [], nextCursor: null }),
    searchMessages: async () => ({ messages: [], nextCursor: null }),
  };
  const controller = createConversationsController(api);

  const stale = controller.search("wang");
  const newest = controller.search("li");
  await newest;
  assert.equal(controller.getState().query, "li");
  assert.deepEqual(controller.getState().sessions, [SESSION_B]);
  assert.equal(controller.getState().sessionsLoading, false);

  slowWang.resolve({ sessions: [SESSION_A], nextCursor: null });
  await stale;
  const state = controller.getState();
  assert.deepEqual(state.sessions, [SESSION_B], "the stale search answer is dropped");
  assert.equal(state.query, "li");
  assert.equal(state.sessionsLoading, false);
});

test("loads and searches supersede each other's list publish", async () => {
  // A load started after a pending search owns the list: its fresh page and
  // cleared query win, and the late search answer is dropped.
  const pendingSearch = deferred();
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: (query) =>
      query.query === "wang"
        ? pendingSearch.promise
        : Promise.resolve({
            sessions: [SESSION_A, SESSION_B],
            coverage: COVERAGE,
            nextCursor: null,
          }),
    messages: async () => ({ messages: [MESSAGE_A], nextCursor: null }),
    searchMessages: async () => ({ messages: [], nextCursor: null }),
  };
  const controller = createConversationsController(api);
  const searching = controller.search("wang");
  assert.equal(controller.getState().query, "wang");

  await controller.load();
  let state = controller.getState();
  assert.equal(state.query, "", "the load publishes the empty-query list");
  assert.deepEqual(state.sessions, [SESSION_A, SESSION_B]);
  assert.equal(state.activeSessionId, "a");
  assert.deepEqual(state.messages, [MESSAGE_A]);

  pendingSearch.resolve({ sessions: [SESSION_B], nextCursor: null });
  await searching;
  state = controller.getState();
  assert.deepEqual(
    state.sessions,
    [SESSION_A, SESSION_B],
    "the superseded search never overwrites the load",
  );
  assert.equal(state.query, "");
  assert.equal(state.sessionsLoading, false);
  assert.equal(state.activeSessionId, "a");
  assert.deepEqual(state.messages, [MESSAGE_A]);

  // A search started after the load's session fetch owns the list: the late
  // load page must not publish and must not start a thread read.
  const loadPage = deferred();
  const searchPage = deferred();
  let sessionsCalls = 0;
  let messageCalls = 0;
  const racing = createConversationsController({
    ensureConnected: async () => CONNECTED,
    sessions: () => {
      sessionsCalls += 1;
      return sessionsCalls === 1 ? loadPage.promise : searchPage.promise;
    },
    messages: async () => {
      messageCalls += 1;
      return { messages: [MESSAGE_A], nextCursor: null };
    },
    searchMessages: async () => ({ messages: [], nextCursor: null }),
  });
  const loading = racing.load();
  await flush(); // the load is now waiting on its session page
  const raced = racing.search("wang");
  searchPage.resolve({ sessions: [SESSION_B], nextCursor: null });
  await raced;
  loadPage.resolve({
    sessions: [SESSION_A, SESSION_B],
    coverage: COVERAGE,
    nextCursor: null,
  });
  await loading;
  state = racing.getState();
  assert.deepEqual(state.sessions, [SESSION_B], "the search result stands");
  assert.equal(state.query, "wang");
  assert.equal(state.sessionsLoading, false);
  assert.equal(state.activeSessionId, null, "the superseded load starts no thread");
  assert.deepEqual(state.messages, []);
  assert.equal(messageCalls, 0, "the superseded load never reads a thread");
});

test("a search error keeps the rows and lands its stable code on the list", async () => {
  let failing = false;
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: async () => {
      if (failing) {
        throw Object.assign(new Error("db busy"), {
          code: "WECHAT_DB_BUSY",
          errorCode: "WECHAT_DB_BUSY",
        });
      }
      return { sessions: [SESSION_A, SESSION_B], nextCursor: null };
    },
    messages: async () => ({ messages: [MESSAGE_A], nextCursor: null }),
    searchMessages: async () => ({ messages: [], nextCursor: null }),
  };
  const controller = createConversationsController(api);
  await controller.load();
  failing = true;
  await controller.search("wang");
  const state = controller.getState();
  assert.deepEqual(state.sessions, [SESSION_A, SESSION_B], "a failed search keeps the rows");
  assert.equal(state.sessionsLoading, false);
  assert.equal(state.sessionsErrorCode, "WECHAT_DB_BUSY");
  assert.equal(state.query, "wang", "the typed query stays for retry");
  assert.equal(state.activeSessionId, "a", "a failed search never moves the thread");
  assert.deepEqual(state.activeSession, SESSION_A);
  assert.deepEqual(state.messages, [MESSAGE_A]);
  assert.equal(state.messagesErrorCode, null);
});

test("search('') restores the empty-query list", async () => {
  const calls = [];
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: async (query) => {
      calls.push(query);
      return query.query === "wang"
        ? { sessions: [SESSION_B], nextCursor: null }
        : { sessions: [SESSION_A, SESSION_B], coverage: COVERAGE, nextCursor: null };
    },
    messages: async () => ({ messages: [MESSAGE_A], nextCursor: null }),
    searchMessages: async () => ({ messages: [], nextCursor: null }),
  };
  const controller = createConversationsController(api);
  await controller.load();
  await controller.search("wang");
  assert.deepEqual(controller.getState().sessions, [SESSION_B]);

  await controller.search("");
  const state = controller.getState();
  assert.deepEqual(calls.at(-1), { query: "", limit: 100, includeLastDirection: true });
  assert.deepEqual(state.sessions, [SESSION_A, SESSION_B]);
  assert.deepEqual(state.coverage, COVERAGE);
  assert.equal(state.query, "");
  assert.equal(state.sessionsLoading, false);
  assert.equal(state.activeSessionId, "a", "clearing the query leaves the open thread alone");
  assert.deepEqual(state.messages, [MESSAGE_A]);
});

test("dispose drops a late search answer", async () => {
  const slow = deferred();
  let sessionsCalls = 0;
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: () => {
      sessionsCalls += 1;
      return sessionsCalls === 1
        ? Promise.resolve({ sessions: [SESSION_A], nextCursor: null })
        : slow.promise;
    },
    messages: async () => ({ messages: [MESSAGE_A], nextCursor: null }),
    searchMessages: async () => ({ messages: [], nextCursor: null }),
  };
  const controller = createConversationsController(api);
  let notified = 0;
  controller.subscribe(() => {
    notified += 1;
  });
  await controller.load();

  const pending = controller.search("wang");
  const atDispose = controller.getState();
  assert.equal(atDispose.sessionsLoading, true);
  assert.equal(atDispose.query, "wang");
  const notifiedAtDispose = notified;

  controller.dispose();
  slow.resolve({ sessions: [SESSION_B], nextCursor: null });
  await pending;

  assert.deepEqual(controller.getState(), atDispose);
  assert.equal(notified, notifiedAtDispose, "a disposed controller has no listeners");
});

test("search never starts the service connection", async () => {
  let ensureCalls = 0;
  const api = {
    ensureConnected: async () => {
      ensureCalls += 1;
      return CONNECTED;
    },
    sessions: async () => ({ sessions: [SESSION_B], nextCursor: null }),
    messages: async () => ({ messages: [], nextCursor: null }),
    searchMessages: async () => ({ messages: [], nextCursor: null }),
  };
  const controller = createConversationsController(api);
  await controller.search("wang");
  assert.equal(ensureCalls, 0, "the workbench load already ensured the connection");
  const state = controller.getState();
  assert.deepEqual(state.sessions, [SESSION_B]);
  assert.equal(state.query, "wang");
  assert.equal(state.sessionsLoading, false);
  assert.equal(state.sessionsErrorCode, null);
});

test("a non-empty search reads sessions and message hits in parallel and publishes both", async () => {
  const sessionsGate = deferred();
  const messagesGate = deferred();
  const calls = [];
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: (query) => {
      calls.push(["sessions", query]);
      return sessionsGate.promise;
    },
    messages: async () => ({ messages: [], nextCursor: null }),
    searchMessages: (query) => {
      calls.push(["searchMessages", query]);
      return messagesGate.promise;
    },
  };
  const controller = createConversationsController(api);
  const searching = controller.search("wang");
  const atStart = controller.getState();
  assert.equal(atStart.query, "wang");
  assert.equal(atStart.sessionsLoading, true);
  assert.equal(atStart.messageSearchLoading, true, "the message pane starts loading with the search");
  assert.equal(atStart.messageSearchErrorCode, null);
  assert.equal(calls.length, 2, "both reads start before either one answers");
  assert.deepEqual(
    calls.find(([name]) => name === "sessions")[1],
    { query: "wang", limit: 100, includeLastDirection: true },
  );
  assert.deepEqual(
    calls.find(([name]) => name === "searchMessages")[1],
    { query: "wang", limit: 20 },
    "the message read takes the bounded hit page",
  );

  messagesGate.resolve({ messages: [HIT_BETA], nextCursor: null });
  await flush();
  let state = controller.getState();
  assert.deepEqual(state.messageHits, [HIT_BETA], "the hits land before the session page");
  assert.equal(state.messageSearchLoading, false);
  assert.equal(state.messageSearchErrorCode, null);
  assert.equal(state.sessionsLoading, true, "the session read is still pending");

  sessionsGate.resolve({ sessions: [SESSION_B], coverage: COVERAGE, nextCursor: null });
  await searching;
  state = controller.getState();
  assert.deepEqual(state.sessions, [SESSION_B]);
  assert.equal(state.sessionsLoading, false);
  assert.deepEqual(state.messageHits, [HIT_BETA], "the session answer never touches the hits");
  assert.equal(state.sessionsErrorCode, null);
});

test("an empty query clears the message fields and skips the message API", async () => {
  let messageSearchCalls = 0;
  let failing = false;
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: async (query) => ({
      sessions: query.query === "wang" ? [SESSION_B] : [SESSION_A, SESSION_B],
      nextCursor: null,
    }),
    messages: async () => ({ messages: [MESSAGE_A], nextCursor: null }),
    searchMessages: async () => {
      messageSearchCalls += 1;
      if (failing) {
        throw Object.assign(new Error("index absent"), {
          code: "WECHAT_INDEX_NOT_READY",
          errorCode: "WECHAT_INDEX_NOT_READY",
        });
      }
      return { messages: [HIT_BETA], nextCursor: null };
    },
  };
  const controller = createConversationsController(api);
  await controller.load();
  await controller.search("wang");
  assert.deepEqual(controller.getState().messageHits, [HIT_BETA]);
  assert.equal(messageSearchCalls, 1);

  failing = true;
  await controller.search("studio");
  assert.equal(
    controller.getState().messageSearchErrorCode,
    "WECHAT_INDEX_NOT_READY",
    "the failed search leaves its hint for the empty query to clear",
  );

  await controller.search("");
  const state = controller.getState();
  assert.equal(messageSearchCalls, 2, "the empty query never calls the message API");
  assert.deepEqual(state.messageHits, [], "the empty query clears the hits");
  assert.equal(state.messageSearchLoading, false);
  assert.equal(state.messageSearchErrorCode, null, "the empty query clears the hint");
  assert.deepEqual(state.sessions, [SESSION_A, SESSION_B]);
  assert.equal(state.query, "");
});

test("a whitespace-only query skips the message API and clears its fields", async () => {
  let messageSearchCalls = 0;
  let failing = false;
  const sessionQueries = [];
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: async (query) => {
      sessionQueries.push(query);
      return {
        sessions: query.query === "wang" ? [SESSION_B] : [SESSION_A, SESSION_B],
        nextCursor: null,
      };
    },
    messages: async () => ({ messages: [MESSAGE_A], nextCursor: null }),
    searchMessages: async () => {
      messageSearchCalls += 1;
      if (failing) {
        throw Object.assign(new Error("index absent"), {
          code: "WECHAT_INDEX_NOT_READY",
          errorCode: "WECHAT_INDEX_NOT_READY",
        });
      }
      return { messages: [HIT_BETA], nextCursor: null };
    },
  };
  const controller = createConversationsController(api);
  await controller.load();
  await controller.search("wang");
  assert.deepEqual(controller.getState().messageHits, [HIT_BETA]);
  assert.equal(messageSearchCalls, 1);

  failing = true;
  await controller.search("studio");
  assert.equal(controller.getState().messageSearchErrorCode, "WECHAT_INDEX_NOT_READY");

  await controller.search("   ");
  const state = controller.getState();
  assert.equal(
    messageSearchCalls,
    2,
    "a whitespace-only query never calls the message API",
  );
  assert.deepEqual(state.messageHits, [], "the whitespace-only query clears the hits");
  assert.equal(state.messageSearchLoading, false);
  assert.equal(state.messageSearchErrorCode, null, "the whitespace-only query clears the hint");
  assert.equal(state.query, "   ", "the typed query stays verbatim");
  assert.deepEqual(
    sessionQueries.at(-1),
    { query: "   ", limit: 100, includeLastDirection: true },
    "the session search still runs with the raw query",
  );
  assert.equal(state.sessionsLoading, false);
});

test("WECHAT_INDEX_NOT_READY lands only on the message search and keeps the list", async () => {
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: async () => ({
      sessions: [SESSION_A, SESSION_B],
      coverage: COVERAGE,
      nextCursor: null,
    }),
    messages: async () => ({ messages: [MESSAGE_A], nextCursor: null }),
    searchMessages: async () => {
      throw Object.assign(new Error("fts database absent"), {
        code: "WECHAT_INDEX_NOT_READY",
        errorCode: "WECHAT_INDEX_NOT_READY",
      });
    },
  };
  const controller = createConversationsController(api);
  await controller.load();
  await controller.search("wang");
  const state = controller.getState();
  assert.equal(state.messageSearchErrorCode, "WECHAT_INDEX_NOT_READY");
  assert.equal(state.messageSearchLoading, false);
  assert.deepEqual(state.messageHits, []);
  assert.deepEqual(state.sessions, [SESSION_A, SESSION_B], "the session rows survive the hint");
  assert.equal(state.sessionsLoading, false);
  assert.equal(state.sessionsErrorCode, null, "the index hint is never a list failure");
  assert.equal(state.activeSessionId, "a", "the reading pane is untouched");
  assert.deepEqual(state.messages, [MESSAGE_A]);
});

test("a failed message search clears the previous hits and keeps the session rows", async () => {
  let failing = false;
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: async () => ({ sessions: [SESSION_A, SESSION_B], nextCursor: null }),
    messages: async () => ({ messages: [MESSAGE_A], nextCursor: null }),
    searchMessages: async () => {
      if (failing) {
        throw Object.assign(new Error("db busy"), {
          code: "WECHAT_DB_BUSY",
          errorCode: "WECHAT_DB_BUSY",
        });
      }
      return { messages: [HIT_BETA], nextCursor: null };
    },
  };
  const controller = createConversationsController(api);
  await controller.load();
  await controller.search("wang");
  assert.deepEqual(controller.getState().messageHits, [HIT_BETA]);

  failing = true;
  await controller.search("studio");
  const state = controller.getState();
  assert.deepEqual(
    state.messageHits,
    [],
    "a failed query never leaves the previous query's snippets on screen",
  );
  assert.equal(state.messageSearchErrorCode, "WECHAT_DB_BUSY");
  assert.equal(state.messageSearchLoading, false);
  assert.equal(state.sessionsErrorCode, null, "a message failure never fails the list");
  assert.deepEqual(state.sessions, [SESSION_A, SESSION_B], "the session rows stay");
});

test("a newer search supersedes both the session rows and the message hits", async () => {
  const slowSessions = deferred();
  const slowMessages = deferred();
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: (query) =>
      query.query === "wang"
        ? slowSessions.promise
        : Promise.resolve({ sessions: [SESSION_B], nextCursor: null }),
    messages: async () => ({ messages: [MESSAGE_A], nextCursor: null }),
    searchMessages: (query) =>
      query.query === "wang"
        ? slowMessages.promise
        : Promise.resolve({ messages: [HIT_ALPHA], nextCursor: null }),
  };
  const controller = createConversationsController(api);
  const stale = controller.search("wang");
  const newest = controller.search("studio");
  await newest;
  let state = controller.getState();
  assert.equal(state.query, "studio");
  assert.deepEqual(state.sessions, [SESSION_B]);
  assert.deepEqual(state.messageHits, [HIT_ALPHA]);
  assert.equal(state.sessionsLoading, false);
  assert.equal(state.messageSearchLoading, false);

  slowSessions.resolve({ sessions: [SESSION_A], nextCursor: null });
  slowMessages.resolve({ messages: [HIT_BETA], nextCursor: null });
  await stale;
  state = controller.getState();
  assert.equal(state.query, "studio");
  assert.deepEqual(state.sessions, [SESSION_B], "the stale search rows are dropped");
  assert.deepEqual(state.messageHits, [HIT_ALPHA], "the stale hits are dropped");
  assert.equal(state.sessionsLoading, false, "the stale answer never raises a spinner");
  assert.equal(state.messageSearchLoading, false);
});

test("an older message search rejection never overwrites the newer hits", async () => {
  const slowWang = deferred();
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: async () => ({ sessions: [SESSION_A, SESSION_B], nextCursor: null }),
    messages: async () => ({ messages: [MESSAGE_A], nextCursor: null }),
    searchMessages: (query) =>
      query.query === "wang"
        ? slowWang.promise
        : Promise.resolve({ messages: [HIT_ALPHA], nextCursor: null }),
  };
  const controller = createConversationsController(api);
  await controller.load();
  const stale = controller.search("wang");
  await controller.search("studio");
  assert.deepEqual(controller.getState().messageHits, [HIT_ALPHA]);

  slowWang.reject(
    Object.assign(new Error("db busy"), {
      code: "WECHAT_DB_BUSY",
      errorCode: "WECHAT_DB_BUSY",
    }),
  );
  await stale;
  const state = controller.getState();
  assert.equal(state.query, "studio");
  assert.deepEqual(
    state.messageHits,
    [HIT_ALPHA],
    "the newer hits survive the stale rejection",
  );
  assert.equal(
    state.messageSearchErrorCode,
    null,
    "the stale failure never paints a hint over the newer search",
  );
  assert.equal(state.messageSearchLoading, false);
});

test("an older session search rejection never overwrites the newer rows or error", async () => {
  const slowWang = deferred();
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: (query) => {
      if (query.query === "wang") return slowWang.promise;
      if (query.query === "studio") {
        return Promise.reject(
          Object.assign(new Error("index busy"), {
            code: "WECHAT_INDEX_NOT_READY",
            errorCode: "WECHAT_INDEX_NOT_READY",
          }),
        );
      }
      return Promise.resolve({ sessions: [SESSION_A, SESSION_B], nextCursor: null });
    },
    messages: async () => ({ messages: [MESSAGE_A], nextCursor: null }),
    searchMessages: async () => ({ messages: [HIT_ALPHA], nextCursor: null }),
  };
  const controller = createConversationsController(api);
  await controller.load();
  const stale = controller.search("wang");
  await controller.search("studio");
  let state = controller.getState();
  assert.equal(state.sessionsErrorCode, "WECHAT_INDEX_NOT_READY");
  assert.deepEqual(state.sessions, [SESSION_A, SESSION_B], "the failed search keeps the rows");

  slowWang.reject(
    Object.assign(new Error("db busy"), {
      code: "WECHAT_DB_BUSY",
      errorCode: "WECHAT_DB_BUSY",
    }),
  );
  await stale;
  state = controller.getState();
  assert.equal(state.query, "studio");
  assert.deepEqual(
    state.sessions,
    [SESSION_A, SESSION_B],
    "the newer rows survive the stale rejection",
  );
  assert.equal(
    state.sessionsErrorCode,
    "WECHAT_INDEX_NOT_READY",
    "the newer failure survives the stale rejection",
  );
  assert.equal(state.sessionsLoading, false);
});

test("a loaded list survives a superseded search's rejections", async () => {
  const slowWang = deferred();
  const slowMessages = deferred();
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: (query) =>
      query.query === "wang"
        ? slowWang.promise
        : Promise.resolve({ sessions: [SESSION_A], nextCursor: null }),
    messages: async () => ({ messages: [MESSAGE_A], nextCursor: null }),
    searchMessages: () => slowMessages.promise,
  };
  const controller = createConversationsController(api);
  const searching = controller.search("wang");
  await controller.load();
  assert.equal(controller.getState().activeSessionId, "a");

  slowWang.reject(
    Object.assign(new Error("db busy"), {
      code: "WECHAT_DB_BUSY",
      errorCode: "WECHAT_DB_BUSY",
    }),
  );
  slowMessages.reject(
    Object.assign(new Error("fts busy"), {
      code: "WECHAT_INDEX_NOT_READY",
      errorCode: "WECHAT_INDEX_NOT_READY",
    }),
  );
  await searching;
  const state = controller.getState();
  assert.equal(state.query, "", "the loaded list keeps its empty query");
  assert.deepEqual(state.sessions, [SESSION_A], "the loaded rows survive the stale rejection");
  assert.equal(state.activeSessionId, "a");
  assert.deepEqual(state.messages, [MESSAGE_A]);
  assert.equal(
    state.sessionsErrorCode,
    null,
    "the stale session failure never paints the loaded list",
  );
  assert.equal(
    state.messageSearchErrorCode,
    null,
    "the stale message failure never leaves a hint",
  );
  assert.deepEqual(state.messageHits, []);
  assert.equal(state.sessionsLoading, false);
  assert.equal(state.messageSearchLoading, false);
});

test("a load supersedes the pending search and clears the message fields", async () => {
  const searchSessions = deferred();
  const searchMessagesGate = deferred();
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: (query) =>
      query.query === "wang"
        ? searchSessions.promise
        : Promise.resolve({ sessions: [SESSION_A], nextCursor: null }),
    messages: async () => ({ messages: [MESSAGE_A], nextCursor: null }),
    searchMessages: () => searchMessagesGate.promise,
  };
  const controller = createConversationsController(api);
  const searching = controller.search("wang");
  assert.equal(controller.getState().messageSearchLoading, true);

  await controller.load();
  let state = controller.getState();
  assert.equal(state.query, "", "the load clears the typed query");
  assert.deepEqual(state.messageHits, [], "the load clears the hits");
  assert.equal(state.messageSearchLoading, false, "the load ends the superseded message spinner");
  assert.equal(state.messageSearchErrorCode, null);

  searchSessions.resolve({ sessions: [SESSION_B], nextCursor: null });
  searchMessagesGate.resolve({ messages: [HIT_BETA], nextCursor: null });
  await searching;
  state = controller.getState();
  assert.deepEqual(state.sessions, [SESSION_A], "the superseded search never overwrites the load");
  assert.deepEqual(state.messageHits, [], "the superseded hits never publish after a load");
  assert.equal(state.query, "");
});

test("message hits are retained while a newer message search loads", async () => {
  const secondGate = deferred();
  let messageSearchCalls = 0;
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: async () => ({ sessions: [SESSION_A, SESSION_B], nextCursor: null }),
    messages: async () => ({ messages: [MESSAGE_A], nextCursor: null }),
    searchMessages: () => {
      messageSearchCalls += 1;
      return messageSearchCalls === 1
        ? Promise.resolve({ messages: [HIT_BETA], nextCursor: null })
        : secondGate.promise;
    },
  };
  const controller = createConversationsController(api);
  await controller.load();
  await controller.search("wang");
  assert.deepEqual(controller.getState().messageHits, [HIT_BETA]);

  const searching = controller.search("studio");
  const whileLoading = controller.getState();
  assert.deepEqual(
    whileLoading.messageHits,
    [HIT_BETA],
    "the previous hits stay on screen while the newer message search loads",
  );
  assert.equal(whileLoading.messageSearchLoading, true);

  secondGate.resolve({ messages: [HIT_ALPHA], nextCursor: null });
  await searching;
  const state = controller.getState();
  assert.deepEqual(state.messageHits, [HIT_ALPHA]);
  assert.equal(state.messageSearchLoading, false);
});

test("a failed session search never blocks the message hits", async () => {
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: async (query) => {
      if (query.query === "wang") {
        throw Object.assign(new Error("db busy"), {
          code: "WECHAT_DB_BUSY",
          errorCode: "WECHAT_DB_BUSY",
        });
      }
      return { sessions: [SESSION_A, SESSION_B], nextCursor: null };
    },
    messages: async () => ({ messages: [MESSAGE_A], nextCursor: null }),
    searchMessages: async () => ({ messages: [HIT_BETA], nextCursor: null }),
  };
  const controller = createConversationsController(api);
  await controller.load();
  await controller.search("wang");
  const state = controller.getState();
  assert.equal(state.sessionsErrorCode, "WECHAT_DB_BUSY");
  assert.deepEqual(state.sessions, [SESSION_A, SESSION_B], "the failed search keeps the old rows");
  assert.deepEqual(
    state.messageHits,
    [HIT_BETA],
    "the message hits publish despite the failed session search",
  );
  assert.equal(state.messageSearchErrorCode, null);
  assert.equal(state.messageSearchLoading, false);
});

test("dispose drops a late search answer for both result types", async () => {
  const slowSessions = deferred();
  const slowMessages = deferred();
  let sessionsCalls = 0;
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: () => {
      sessionsCalls += 1;
      return sessionsCalls === 1
        ? Promise.resolve({ sessions: [SESSION_A], nextCursor: null })
        : slowSessions.promise;
    },
    messages: async () => ({ messages: [MESSAGE_A], nextCursor: null }),
    searchMessages: () => slowMessages.promise,
  };
  const controller = createConversationsController(api);
  let notified = 0;
  controller.subscribe(() => {
    notified += 1;
  });
  await controller.load();

  const pending = controller.search("wang");
  const atDispose = controller.getState();
  assert.equal(atDispose.sessionsLoading, true);
  assert.equal(atDispose.messageSearchLoading, true);
  assert.equal(atDispose.query, "wang");
  const notifiedAtDispose = notified;

  controller.dispose();
  slowSessions.resolve({ sessions: [SESSION_B], nextCursor: null });
  slowMessages.resolve({ messages: [HIT_BETA], nextCursor: null });
  await pending;

  assert.deepEqual(controller.getState(), atDispose);
  assert.equal(notified, notifiedAtDispose, "a disposed controller has no listeners");
});

test("the message window constants describe the bounded growth", () => {
  assert.equal(MESSAGE_INITIAL_LIMIT, 100, "the thread opens on the latest 100 messages");
  assert.equal(MESSAGE_PAGE_STEP, 100, "each older read adds exactly one page");
  assert.equal(MESSAGE_MAX_LIMIT, 500, "the widest window the data service serves");
});

test("loadOlder grows the window by one step and keeps the rows while it loads", async () => {
  const olderGate = deferred();
  const calls = [];
  let messageCalls = 0;
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: async () => ({ sessions: [SESSION_A], nextCursor: null }),
    messages: (query) => {
      calls.push(["messages", query]);
      messageCalls += 1;
      return messageCalls === 1
        ? Promise.resolve({ messages: [MESSAGE_A], nextCursor: null })
        : olderGate.promise;
    },
  };
  const controller = createConversationsController(api);
  await controller.load();
  let state = controller.getState();
  assert.equal(state.messageLimit, 100, "the thread opens on the initial window");
  assert.equal(state.loadingOlder, false);
  assert.equal(state.olderErrorCode, null);

  const older = controller.loadOlder();
  state = controller.getState();
  assert.equal(state.loadingOlder, true, "the older read owns the older loading flag");
  assert.equal(state.messagesLoading, false, "an older read never raises the initial spinner");
  assert.deepEqual(
    state.messages,
    [MESSAGE_A],
    "the rows stay on screen while the older page loads",
  );
  assert.equal(state.messageLimit, 100, "the window grows only when the larger page arrives");
  assert.equal(state.activeSessionId, "a", "the older read keeps the open thread");
  assert.deepEqual(
    calls.at(-1),
    ["messages", { sessionId: "a", limit: 200 }],
    "the older read asks for the next window",
  );

  olderGate.resolve({ messages: [MESSAGE_A_OLDER, MESSAGE_A], nextCursor: null });
  await older;
  state = controller.getState();
  assert.deepEqual(
    state.messages,
    [MESSAGE_A_OLDER, MESSAGE_A],
    "the larger page replaces the rows",
  );
  assert.equal(state.messageLimit, 200);
  assert.equal(state.loadingOlder, false);
  assert.equal(state.messagesLoading, false);
  assert.equal(state.messagesErrorCode, null);
  assert.equal(state.olderErrorCode, null);
});

test("loadOlder stops at the 500-message ceiling", async () => {
  const requested = [];
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: async () => ({ sessions: [SESSION_A], nextCursor: null }),
    messages: async (query) => {
      requested.push(query.limit);
      return { messages: [MESSAGE_A], nextCursor: null };
    },
  };
  const controller = createConversationsController(api);
  await controller.load();
  for (let step = 0; step < 4; step += 1) await controller.loadOlder();
  assert.equal(controller.getState().messageLimit, 500);
  assert.deepEqual(
    requested,
    [100, 200, 300, 400, 500],
    "each older read asks for the next bounded window",
  );

  const callsAtMax = requested.length;
  await controller.loadOlder();
  assert.equal(requested.length, callsAtMax, "the ceiling never calls the API");
  const state = controller.getState();
  assert.equal(state.messageLimit, 500);
  assert.equal(state.loadingOlder, false);
  assert.equal(state.olderErrorCode, null);
});

test("loadOlder requires an active session and an idle thread", async () => {
  const sessionsGate = deferred();
  const threadGate = deferred();
  const olderGate = deferred();
  const reads = [];
  let sessionsCalls = 0;
  let messagesCalls = 0;
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: () => {
      sessionsCalls += 1;
      return sessionsCalls === 1
        ? Promise.resolve({ sessions: [SESSION_A], nextCursor: null })
        : sessionsGate.promise;
    },
    messages: (query) => {
      messagesCalls += 1;
      reads.push(query);
      if (messagesCalls === 1) {
        return Promise.resolve({ messages: [MESSAGE_A], nextCursor: null });
      }
      if (messagesCalls === 2) return threadGate.promise;
      return olderGate.promise;
    },
  };

  // No active session: there is no window to grow.
  const empty = createConversationsController({
    ensureConnected: async () => CONNECTED,
    sessions: async () => ({ sessions: [], nextCursor: null }),
    messages: async () => {
      throw new Error("loadOlder must not read without an active session");
    },
  });
  await empty.load();
  await empty.loadOlder();
  assert.equal(empty.getState().messageLimit, 100);

  const controller = createConversationsController(api);
  await controller.load();

  // A list load in flight owns the workbench: no older read may start under it.
  const reloading = controller.load();
  assert.equal(controller.getState().sessionsLoading, true);
  await controller.loadOlder();
  assert.equal(messagesCalls, 1, "an initial load in flight blocks the older read");
  sessionsGate.resolve({ sessions: [SESSION_A], nextCursor: null });
  await flush();
  assert.equal(controller.getState().messagesLoading, true, "the load now reads the thread");
  await controller.loadOlder();
  assert.equal(messagesCalls, 2, "the thread read in flight blocks the older read");
  threadGate.resolve({ messages: [MESSAGE_A], nextCursor: null });
  await reloading;
  assert.equal(controller.getState().messageLimit, 100, "the load resets the window");

  // An older read in flight blocks a second one.
  const older = controller.loadOlder();
  assert.equal(controller.getState().loadingOlder, true);
  await controller.loadOlder();
  assert.equal(messagesCalls, 3, "an older read in flight blocks another older read");
  olderGate.resolve({ messages: [MESSAGE_A_OLDER, MESSAGE_A], nextCursor: null });
  await older;
  const state = controller.getState();
  assert.equal(messagesCalls, 3);
  assert.equal(state.loadingOlder, false);
  assert.equal(state.messageLimit, 200);
  assert.deepEqual(reads.at(-1), { sessionId: "a", limit: 200 });
});

test("loadOlder refuses while a list refresh is in flight", async () => {
  // A refresh owns the whole workbench even though the thread itself is idle
  // (no initial or selection read is pending). The container hides the action
  // in the same state; if a read slipped through here, the button would
  // silently no-op.
  const refreshGate = deferred();
  const reads = [];
  let sessionsCalls = 0;
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: () => {
      sessionsCalls += 1;
      return sessionsCalls === 1
        ? Promise.resolve({ sessions: [SESSION_A], nextCursor: null })
        : refreshGate.promise;
    },
    messages: async (query) => {
      reads.push(query.limit);
      return { messages: [MESSAGE_A], nextCursor: null };
    },
  };
  const controller = createConversationsController(api);
  await controller.load();
  assert.deepEqual(reads, [100]);

  const refreshing = controller.refresh();
  const atRefresh = controller.getState();
  assert.equal(atRefresh.sessionsLoading, true, "the refresh owns the list");
  assert.equal(atRefresh.messagesLoading, false, "the thread read is idle");
  assert.equal(atRefresh.loadingOlder, false);
  assert.equal(atRefresh.messageLimit, 100, "the refresh resets the window below the cap");
  assert.equal(atRefresh.activeSessionId, "a", "the open thread survives until the page lands");

  await controller.loadOlder();
  assert.deepEqual(
    reads,
    [100],
    "a list refresh in flight blocks the older read before it reaches the API",
  );
  assert.equal(controller.getState().loadingOlder, false, "the refused call raises no busy flag");

  refreshGate.resolve({ sessions: [SESSION_A], nextCursor: null });
  await refreshing;
  assert.deepEqual(
    reads,
    [100, 100],
    "the refresh re-reads the open thread instead of growing it",
  );
  const state = controller.getState();
  assert.equal(state.sessionsLoading, false);
  assert.equal(state.messageLimit, 100);
  assert.equal(state.loadingOlder, false);
  assert.equal(state.olderErrorCode, null);
});

test("a failed older read keeps the rows and lands only on olderErrorCode", async () => {
  let messageCalls = 0;
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: async () => ({ sessions: [SESSION_A], nextCursor: null }),
    messages: () => {
      messageCalls += 1;
      if (messageCalls === 2) {
        return Promise.reject(
          Object.assign(new Error("db busy"), {
            code: "WECHAT_DB_BUSY",
            errorCode: "WECHAT_DB_BUSY",
          }),
        );
      }
      return Promise.resolve({
        messages: messageCalls >= 3 ? [MESSAGE_A_OLDER, MESSAGE_A] : [MESSAGE_A],
        nextCursor: null,
      });
    },
  };
  const controller = createConversationsController(api);
  await controller.load();
  assert.equal(controller.getState().messageLimit, 100);

  await controller.loadOlder();
  let state = controller.getState();
  assert.deepEqual(state.messages, [MESSAGE_A], "a failed older read keeps the rows");
  assert.equal(state.messageLimit, 100, "a failed older read leaves the window alone");
  assert.equal(state.loadingOlder, false);
  assert.equal(state.olderErrorCode, "WECHAT_DB_BUSY", "the failure lands on the older field");
  assert.equal(
    state.messagesErrorCode,
    null,
    "the older failure never paints the main thread alert",
  );
  assert.equal(state.messagesLoading, false);
  assert.equal(state.activeSessionId, "a", "the failed older read keeps the open thread");

  // The older Retry grows the window from the same position and clears the hint.
  await controller.loadOlder();
  state = controller.getState();
  assert.deepEqual(state.messages, [MESSAGE_A_OLDER, MESSAGE_A]);
  assert.equal(state.messageLimit, 200);
  assert.equal(state.olderErrorCode, null, "the successful retry clears the older hint");
  assert.equal(state.messagesErrorCode, null);
});

test("selectSession resets the window and clears the paging fields", async () => {
  let messageCalls = 0;
  const selectionGate = deferred();
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: async () => ({ sessions: [SESSION_A, SESSION_B], nextCursor: null }),
    messages: () => {
      messageCalls += 1;
      if (messageCalls === 1) {
        return Promise.resolve({ messages: [MESSAGE_A], nextCursor: null });
      }
      if (messageCalls === 2) {
        return Promise.resolve({ messages: [MESSAGE_A_OLDER, MESSAGE_A], nextCursor: null });
      }
      if (messageCalls === 3) {
        return Promise.reject(
          Object.assign(new Error("db busy"), {
            code: "WECHAT_DB_BUSY",
            errorCode: "WECHAT_DB_BUSY",
          }),
        );
      }
      return selectionGate.promise;
    },
  };
  const controller = createConversationsController(api);
  await controller.load();
  await controller.loadOlder();
  assert.equal(controller.getState().messageLimit, 200);
  await controller.loadOlder();
  assert.equal(controller.getState().olderErrorCode, "WECHAT_DB_BUSY");

  const selected = controller.selectSession("b");
  let state = controller.getState();
  assert.equal(state.messageLimit, 100, "a selection opens the initial window");
  assert.equal(state.loadingOlder, false, "a selection clears the older loading flag");
  assert.equal(state.olderErrorCode, null, "a selection clears the older hint");
  assert.equal(state.messagesLoading, true);
  assert.deepEqual(state.messages, [], "a selection still blanks the previous thread");

  selectionGate.resolve({ messages: [MESSAGE_B], nextCursor: null });
  await selected;
  state = controller.getState();
  assert.equal(state.messageLimit, 100);
  assert.equal(state.olderErrorCode, null);
  assert.deepEqual(state.messages, [MESSAGE_B]);
});

test("a load resets the window and supersedes a pending older read", async () => {
  const olderGate = deferred();
  let messageCalls = 0;
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: async () => ({ sessions: [SESSION_A], nextCursor: null }),
    messages: () => {
      messageCalls += 1;
      if (messageCalls === 1) {
        return Promise.resolve({ messages: [MESSAGE_A], nextCursor: null });
      }
      if (messageCalls === 2) {
        return Promise.resolve({ messages: [MESSAGE_A_OLDER, MESSAGE_A], nextCursor: null });
      }
      if (messageCalls === 3) return olderGate.promise;
      return Promise.resolve({ messages: [MESSAGE_A], nextCursor: null });
    },
  };
  const controller = createConversationsController(api);
  await controller.load();
  await controller.loadOlder();
  assert.equal(controller.getState().messageLimit, 200);

  const stale = controller.loadOlder();
  assert.equal(controller.getState().loadingOlder, true);
  const reloading = controller.load();
  let state = controller.getState();
  assert.equal(state.messageLimit, 100, "the load start resets the window immediately");
  assert.equal(state.loadingOlder, false, "the load start clears the older loading flag");
  assert.equal(state.olderErrorCode, null);
  await reloading;
  assert.deepEqual(controller.getState().messages, [MESSAGE_A]);
  assert.equal(controller.getState().activeSessionId, "a");

  olderGate.resolve({ messages: [MESSAGE_A_OLDER, MESSAGE_A], nextCursor: null });
  await stale;
  state = controller.getState();
  assert.deepEqual(state.messages, [MESSAGE_A], "the superseded older page never lands");
  assert.equal(state.messageLimit, 100, "the superseded older page never regrows the window");
  assert.equal(state.loadingOlder, false);
  assert.equal(state.olderErrorCode, null);
});

test("dispose drops a late older answer", async () => {
  const olderGate = deferred();
  let messageCalls = 0;
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: async () => ({ sessions: [SESSION_A], nextCursor: null }),
    messages: () => {
      messageCalls += 1;
      return messageCalls === 1
        ? Promise.resolve({ messages: [MESSAGE_A], nextCursor: null })
        : olderGate.promise;
    },
  };
  const controller = createConversationsController(api);
  let notified = 0;
  controller.subscribe(() => {
    notified += 1;
  });
  await controller.load();

  const pending = controller.loadOlder();
  const atDispose = controller.getState();
  assert.equal(atDispose.loadingOlder, true);
  assert.equal(atDispose.messageLimit, 100);
  const notifiedAtDispose = notified;

  controller.dispose();
  olderGate.resolve({ messages: [MESSAGE_A_OLDER, MESSAGE_A], nextCursor: null });
  await pending;

  assert.deepEqual(controller.getState(), atDispose);
  assert.equal(notified, notifiedAtDispose, "a disposed controller has no listeners");
});

test("a quiet refresh updates the list and the open thread in place", async () => {
  const sessionReads = [];
  const messageReads = [];
  let sessionsData = [SESSION_A];
  let messagesData = [MESSAGE_A];
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: async (query) => {
      sessionReads.push(query);
      return { sessions: sessionsData, coverage: COVERAGE, nextCursor: null };
    },
    messages: async (query) => {
      messageReads.push(query);
      return { messages: messagesData, nextCursor: null };
    },
    searchMessages: async () => ({ messages: [], nextCursor: null }),
  };
  const controller = createConversationsController(api);
  await controller.load();
  await controller.search("alpha");
  await controller.loadOlder();
  assert.equal(controller.getState().messageLimit, 200);

  const updated = {
    ...SESSION_A,
    unread: 3,
    lastMessageAt: 9,
    lastMessageIsSend: false,
    lastMessageKind: "text",
  };
  const newer = { ...MESSAGE_A, id: "a:2", text: "newest", createdAt: 9 };
  sessionsData = [updated, SESSION_B];
  messagesData = [MESSAGE_A, newer];

  await controller.refreshQuiet();

  const state = controller.getState();
  assert.deepEqual(state.sessions, [updated, SESSION_B], "the list refresh lands silently");
  assert.deepEqual(state.activeSession, updated, "the open row takes the fresh summary");
  assert.deepEqual(state.messages, [MESSAGE_A, newer], "the thread polls its current window");
  assert.equal(state.messageLimit, 200, "the poll keeps the grown window");
  assert.equal(state.query, "alpha", "the poll keeps the typed query");
  assert.deepEqual(sessionReads.at(-1), {
    query: "alpha",
    limit: 100,
    includeLastDirection: true,
  });
  assert.deepEqual(messageReads.at(-1), { sessionId: "a", limit: 200 });
  assert.equal(state.sessionsLoading, false);
  assert.equal(state.messagesLoading, false);
  assert.equal(state.loadingOlder, false);
  assert.equal(state.sessionsErrorCode, null);
  assert.equal(state.messagesErrorCode, null);
});

test("a failed quiet refresh keeps the rows and paints no failure", async () => {
  let fail = false;
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: async () => {
      if (fail) throw Object.assign(new Error("busy"), { code: "WECHAT_DB_BUSY" });
      return { sessions: [SESSION_A], nextCursor: null };
    },
    messages: async () => {
      if (fail) throw Object.assign(new Error("busy"), { code: "WECHAT_DB_BUSY" });
      return { messages: [MESSAGE_A], nextCursor: null };
    },
  };
  const controller = createConversationsController(api);
  await controller.load();
  fail = true;

  await controller.refreshQuiet();

  const state = controller.getState();
  assert.deepEqual(state.sessions, [SESSION_A]);
  assert.deepEqual(state.messages, [MESSAGE_A]);
  assert.equal(state.sessionsErrorCode, null, "a poll never paints the list failure");
  assert.equal(state.messagesErrorCode, null, "a poll never paints the thread failure");
  assert.equal(state.sessionsLoading, false);
  assert.equal(state.messagesLoading, false);
});

test("a quiet refresh waits for a user selection instead of racing it", async () => {
  const selectionGate = deferred();
  let sessionReads = 0;
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: async () => {
      sessionReads += 1;
      return { sessions: [SESSION_A, SESSION_B], nextCursor: null };
    },
    messages: (query) =>
      query.sessionId === "b"
        ? selectionGate.promise
        : Promise.resolve({ messages: [MESSAGE_A], nextCursor: null }),
  };
  const controller = createConversationsController(api);
  await controller.load();
  assert.equal(sessionReads, 1);

  const selecting = controller.selectSession("b");
  assert.equal(controller.getState().messagesLoading, true);
  await controller.refreshQuiet();
  assert.equal(sessionReads, 1, "the poll yields while a selection is loading");

  selectionGate.resolve({ messages: [MESSAGE_B], nextCursor: null });
  await selecting;
  assert.equal(controller.getState().activeSessionId, "b");
  assert.deepEqual(controller.getState().messages, [MESSAGE_B]);
});

test("a quiet refresh never replaces a focused thread window", async () => {
  let messageCalls = 0;
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: async () => ({ sessions: [SESSION_A, SESSION_B], nextCursor: null }),
    messages: async (query) => {
      messageCalls += 1;
      if (typeof query.focusAt === "number") {
        return { messages: [MESSAGE_A], focusMessageId: "a:1", nextCursor: null };
      }
      return {
        messages: [MESSAGE_A, { ...MESSAGE_A, id: "a:2", createdAt: 9 }],
        nextCursor: null,
      };
    },
  };
  const controller = createConversationsController(api);
  await controller.load();
  await controller.selectMessageHit({
    sessionId: "a",
    sessionTitle: "Alpha",
    sender: "A",
    snippet: "hello",
    createdAt: 1,
  });
  assert.equal(controller.getState().messageFocusAt, 1);
  const callsAtFocus = messageCalls;

  await controller.refreshQuiet();

  const state = controller.getState();
  assert.equal(messageCalls, callsAtFocus, "the poll skips the focused thread read");
  assert.deepEqual(state.messages, [MESSAGE_A]);
  assert.equal(state.messageFocusAt, 1);
  assert.equal(state.focusMessageId, "a:1");
  assert.deepEqual(state.sessions, [SESSION_A, SESSION_B], "the list still refreshes");
});

test("a quiet refresh opens the first conversation once one exists", async () => {
  let sessionsData = [];
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: async () => ({ sessions: sessionsData, nextCursor: null }),
    messages: async () => ({ messages: [MESSAGE_A], nextCursor: null }),
  };
  const controller = createConversationsController(api);
  await controller.load();
  assert.equal(controller.getState().activeSessionId, null);

  sessionsData = [SESSION_A];
  await controller.refreshQuiet();

  const state = controller.getState();
  assert.equal(state.activeSessionId, "a");
  assert.deepEqual(state.activeSession, SESSION_A);
  assert.deepEqual(state.messages, [MESSAGE_A]);
  assert.equal(state.sessionsErrorCode, null);
  assert.equal(state.messagesErrorCode, null);
});

test("a quiet refresh yields while a send is in flight", async () => {
  let sessionReads = 0;
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: async () => {
      sessionReads += 1;
      return { sessions: [SESSION_A], coverage: COVERAGE, nextCursor: null };
    },
    messages: async () => ({ messages: [MESSAGE_A], nextCursor: null }),
  };
  const controller = createConversationsController(api);
  await controller.load();
  const readsAfterLoad = sessionReads;

  controller.setSendInFlight("a", true);
  await controller.refreshQuiet();
  assert.equal(sessionReads, readsAfterLoad, "the poll waits for the send to settle");

  controller.setSendInFlight("a", false);
  await controller.refreshQuiet();
  assert.equal(sessionReads, readsAfterLoad + 1, "the poll resumes after the send");
});

test("overlapping sends keep the poll out until the last one settles", async () => {
  let sessionReads = 0;
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: async () => {
      sessionReads += 1;
      return { sessions: [SESSION_A], coverage: COVERAGE, nextCursor: null };
    },
    messages: async () => ({ messages: [MESSAGE_A], nextCursor: null }),
  };
  const controller = createConversationsController(api);
  await controller.load();
  const readsAfterLoad = sessionReads;

  controller.setSendInFlight("a", true);
  controller.setSendInFlight("a", true);
  controller.setSendInFlight("a", false);
  await controller.refreshQuiet();
  assert.equal(sessionReads, readsAfterLoad, "the first settle does not release the gate");

  controller.setSendInFlight("a", false);
  await controller.refreshQuiet();
  assert.equal(sessionReads, readsAfterLoad + 1, "the last settle releases the gate");
});

test("a quiet refresh that started before a send drops its late answer", async () => {
  const pollGate = deferred();
  let sessionReads = 0;
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: async () => {
      sessionReads += 1;
      if (sessionReads === 1) {
        return { sessions: [SESSION_A], coverage: COVERAGE, nextCursor: null };
      }
      return pollGate.promise;
    },
    messages: async () => ({ messages: [MESSAGE_A], nextCursor: null }),
  };
  const controller = createConversationsController(api);
  await controller.load();

  const polling = controller.refreshQuiet();
  controller.setSendInFlight("a", true);
  pollGate.resolve({ sessions: [SESSION_A, SESSION_B], coverage: COVERAGE, nextCursor: null });
  await polling;

  assert.deepEqual(
    controller.getState().sessions,
    [SESSION_A],
    "a poll that crossed a send start never publishes its page",
  );
  controller.setSendInFlight("a", false);
});

test("a send refresh keeps the query, the grown window, and the open session", async () => {
  const sessionReads = [];
  const messageReads = [];
  let sessionsData = [SESSION_A];
  let messagesData = [MESSAGE_A];
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: async (query) => {
      sessionReads.push(query);
      return { sessions: sessionsData, coverage: COVERAGE, nextCursor: null };
    },
    messages: async (query) => {
      messageReads.push(query);
      return { messages: messagesData, nextCursor: null };
    },
    searchMessages: async () => ({ messages: [], nextCursor: null }),
  };
  const controller = createConversationsController(api);
  await controller.load();
  await controller.search("alpha");
  await controller.loadOlder();
  assert.equal(controller.getState().messageLimit, 200);

  const updated = { ...SESSION_A, unread: 4, lastMessageAt: 9 };
  const newer = { ...MESSAGE_A, id: "a:2", text: "newest", createdAt: 9 };
  sessionsData = [updated, SESSION_B];
  messagesData = [MESSAGE_A, newer];

  await controller.refreshAfterSend("a");

  const state = controller.getState();
  assert.deepEqual(state.sessions, [updated, SESSION_B]);
  assert.deepEqual(state.activeSession, updated);
  assert.deepEqual(state.messages, [MESSAGE_A, newer]);
  assert.equal(state.query, "alpha", "the send refresh keeps the typed query");
  assert.equal(state.messageLimit, 200, "the send refresh keeps the grown window");
  assert.equal(state.activeSessionId, "a");
  assert.deepEqual(sessionReads.at(-1), {
    query: "alpha",
    limit: 100,
    includeLastDirection: true,
  });
  assert.deepEqual(messageReads.at(-1), { sessionId: "a", limit: 200 });
  assert.equal(state.sessionsLoading, false);
  assert.equal(state.messagesLoading, false);
  assert.equal(state.sessionsErrorCode, null);
  assert.equal(state.messagesErrorCode, null);
});

test("a send refresh keeps the open summary when the filtered list drops its row", async () => {
  let sessionsData = [SESSION_A, SESSION_B];
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: async () => ({ sessions: sessionsData, coverage: COVERAGE, nextCursor: null }),
    messages: async (query) => ({
      messages: query.sessionId === "a" ? [MESSAGE_A] : [MESSAGE_B],
      nextCursor: null,
    }),
    searchMessages: async () => ({ messages: [], nextCursor: null }),
  };
  const controller = createConversationsController(api);
  await controller.load();
  sessionsData = [SESSION_B];
  await controller.search("beta");
  assert.equal(controller.getState().activeSessionId, "a");

  await controller.refreshAfterSend("a");

  const state = controller.getState();
  assert.deepEqual(state.sessions, [SESSION_B], "the filtered page is re-read");
  assert.equal(state.activeSessionId, "a", "the sent conversation keeps the pane");
  assert.deepEqual(state.activeSession, SESSION_A, "its summary survives the filtered page");
});

test("a send refresh never replaces a focused thread window", async () => {
  let messageCalls = 0;
  let sessionsData = [SESSION_A];
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: async () => ({ sessions: sessionsData, coverage: COVERAGE, nextCursor: null }),
    messages: async (query) => {
      messageCalls += 1;
      if (typeof query.focusAt === "number") {
        return { messages: [MESSAGE_A], focusMessageId: "a:1", nextCursor: null };
      }
      return { messages: [MESSAGE_A], nextCursor: null };
    },
  };
  const controller = createConversationsController(api);
  await controller.load();
  await controller.selectMessageHit({
    sessionId: "a",
    sessionTitle: "Alpha",
    sender: "A",
    snippet: "hello",
    createdAt: 1,
  });
  const callsAtFocus = messageCalls;
  sessionsData = [{ ...SESSION_A, unread: 5 }];

  await controller.refreshAfterSend("a");

  const state = controller.getState();
  assert.equal(messageCalls, callsAtFocus, "the focused window is left alone");
  assert.deepEqual(state.messages, [MESSAGE_A]);
  assert.equal(state.messageFocusAt, 1);
  assert.equal(state.focusMessageId, "a:1");
  assert.deepEqual(state.sessions, sessionsData, "the list still refreshes");
});

test("a send refresh for an inactive conversation leaves the open thread alone", async () => {
  let messageCalls = 0;
  let sessionsData = [SESSION_A, SESSION_B];
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: async () => ({ sessions: sessionsData, coverage: COVERAGE, nextCursor: null }),
    messages: async () => {
      messageCalls += 1;
      return { messages: [MESSAGE_A], nextCursor: null };
    },
  };
  const controller = createConversationsController(api);
  await controller.load();
  const callsAfterLoad = messageCalls;
  sessionsData = [{ ...SESSION_A, unread: 2 }, SESSION_B];

  await controller.refreshAfterSend("b");

  assert.equal(messageCalls, callsAfterLoad, "only the list refreshes for another conversation");
  assert.deepEqual(controller.getState().sessions, sessionsData);
  assert.equal(controller.getState().activeSessionId, "a");
});

test("a user search started during a send refresh wins over its late page", async () => {
  const gate = deferred();
  let sessionsCalls = 0;
  const api = {
    ensureConnected: async () => CONNECTED,
    sessions: async () => {
      sessionsCalls += 1;
      if (sessionsCalls === 2) return gate.promise;
      return {
        sessions: sessionsCalls === 3 ? [SESSION_B] : [SESSION_A],
        coverage: COVERAGE,
        nextCursor: null,
      };
    },
    messages: async (query) => ({
      messages: query.sessionId === "b" ? [MESSAGE_B] : [MESSAGE_A],
      nextCursor: null,
    }),
    searchMessages: async () => ({ messages: [], nextCursor: null }),
  };
  const controller = createConversationsController(api);
  await controller.load();

  const refreshing = controller.refreshAfterSend("a");
  await controller.search("beta");
  gate.resolve({ sessions: [SESSION_A, SESSION_B], coverage: COVERAGE, nextCursor: null });
  await refreshing;

  const state = controller.getState();
  assert.equal(state.query, "beta");
  assert.deepEqual(state.sessions, [SESSION_B], "the user's page is the one that lands");
  assert.equal(state.activeSessionId, "a", "the send refresh never moves the selection");
});
