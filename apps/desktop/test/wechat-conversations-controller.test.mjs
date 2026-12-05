/**
 * Conversations controller behavior: connect -> sessions -> active thread,
 * selection retention across refreshes, stale selection protection, per-pane
 * stable error codes, and dispose lifecycle.
 *
 * The session column and the reading pane own separate failure fields, so a
 * failed thread never paints as a failed list (and vice versa); the tests here
 * assert the field that owns each failure.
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
const { createConversationsController } = await import(
  "../src/features/wechat/conversations/conversations-controller.ts"
);

const SESSION_A = { id: "a", title: "Alpha", kind: "direct", unread: 1, lastMessageAt: 2 };
const SESSION_B = { id: "b", title: "Beta", kind: "group", unread: 0, lastMessageAt: 1 };
const MESSAGE_A = { id: "a:1", sessionId: "a", sender: "A", kind: "text", text: "hello", createdAt: 1 };
const MESSAGE_B = { id: "b:1", sessionId: "b", sender: "B", kind: "text", text: "world", createdAt: 1 };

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
  assert.equal(
    state.sessionsLoading,
    true,
    "the workbench's first frame is the loading row, not a flash of the empty state",
  );
  assert.equal(state.activeSessionId, null);
  assert.deepEqual(state.messages, []);
  assert.equal(state.messagesLoading, false);
  assert.equal(state.sessionsErrorCode, null);
  assert.equal(state.messagesErrorCode, null);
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
    ["sessions", { limit: 50 }],
    ["messages", { sessionId: "a", limit: 100 }],
  ]);
  const state = controller.getState();
  assert.deepEqual(state.sessions, [SESSION_A, SESSION_B]);
  assert.equal(state.sessionsLoading, false);
  assert.equal(state.activeSessionId, "a");
  assert.deepEqual(state.messages, [MESSAGE_A]);
  assert.equal(state.messagesLoading, false);
  assert.deepEqual(state.coverage, COVERAGE);
  assert.equal(state.sessionsErrorCode, null);
  assert.equal(state.messagesErrorCode, null);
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
