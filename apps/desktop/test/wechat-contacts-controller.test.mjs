/**
 * Contacts controller behavior: connect -> bounded contact page, retained rows
 * while a newer query loads, generation-guarded overlapping queries, stable
 * error codes per load, retry of the last query, and the dispose lifecycle.
 *
 * Only synthetic contacts and coverage; no account data, keys, or real contact
 * rows are used anywhere in this file.
 */
import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

register(pathToFileURL(join(import.meta.dirname, "helpers/ts-import-hooks.mjs")));
const { createContactsController } = await import(
  "../src/features/wechat/customers/contacts-controller.ts"
);

const CONTACT_A = {
  id: "wxid_alpha",
  username: "wxid_alpha",
  displayName: "Alpha",
  nickname: "Al",
};
const CONTACT_B = {
  id: "wxid_beta",
  username: "wxid_beta",
  displayName: "Beta",
  remark: "Beta Remark",
};

const COVERAGE = {
  layer: "passphrase",
  matched: 3,
  total: 3,
  missing: [],
  invalid: [],
  skipped: [],
  required: { session: true, contact: true, message: true },
  ok: true,
  partial: false,
};

const PAGE_A = { contacts: [CONTACT_A], coverage: COVERAGE, nextCursor: null };
const PAGE_B = { contacts: [CONTACT_B], coverage: COVERAGE, nextCursor: null };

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

test("the initial snapshot is an idle empty view", () => {
  const controller = createContactsController({
    ensureConnected: async () => CONNECTED,
    contacts: async () => ({ contacts: [], nextCursor: null }),
  });
  assert.deepEqual(controller.getState(), {
    contacts: [],
    loading: false,
    errorCode: null,
    coverage: null,
    query: "",
    capped: false,
  });
});

test("load connects, then reads the bounded contact page", async () => {
  const calls = [];
  const api = {
    ensureConnected: async () => {
      calls.push(["ensureConnected"]);
      return CONNECTED;
    },
    contacts: async (query) => {
      calls.push(["contacts", query]);
      return PAGE_A;
    },
  };
  const controller = createContactsController(api);
  await controller.load("");
  assert.deepEqual(calls, [
    ["ensureConnected"],
    ["contacts", { query: "", limit: 500 }],
  ]);
  const state = controller.getState();
  assert.deepEqual(state.contacts, [CONTACT_A]);
  assert.equal(state.loading, false);
  assert.equal(state.errorCode, null);
  assert.deepEqual(state.coverage, COVERAGE);
  assert.equal(state.query, "");
});

test("a full contact page marks the view as capped; a partial page clears it", async () => {
  const fullPage = {
    contacts: Array.from({ length: 500 }, (_, index) => ({
      id: `wxid_${index}`,
      username: `wxid_${index}`,
      displayName: `Contact ${index}`,
    })),
    coverage: COVERAGE,
    nextCursor: null,
  };
  let page = fullPage;
  const controller = createContactsController({
    ensureConnected: async () => CONNECTED,
    contacts: async () => page,
  });
  await controller.load("");
  assert.equal(controller.getState().capped, true);
  assert.equal(controller.getState().contacts.length, 500);

  page = PAGE_A;
  await controller.load("");
  assert.equal(controller.getState().capped, false);
});

test("a non-connected status keeps its stable code and never reads contacts", async () => {
  let contactsCalled = false;
  const failing = {
    state: "error",
    configured: true,
    platformSupported: true,
    errorCode: "WECHAT_DB_BUSY",
  };
  const controller = createContactsController({
    ensureConnected: async () => failing,
    contacts: async () => {
      contactsCalled = true;
      return { contacts: [], nextCursor: null };
    },
  });
  await controller.load("wang");
  assert.equal(contactsCalled, false);
  let state = controller.getState();
  assert.equal(state.loading, false);
  assert.equal(state.errorCode, "WECHAT_DB_BUSY");
  assert.deepEqual(state.contacts, []);

  const bare = { state: "disconnected", configured: false, platformSupported: true };
  const second = createContactsController({
    ensureConnected: async () => bare,
    contacts: async () => {
      throw new Error("contacts must not be called for a non-connected status");
    },
  });
  await second.load("");
  state = second.getState();
  assert.equal(state.errorCode, "WECHAT_NOT_CONNECTED");
  assert.equal(state.loading, false);
});

test("a thrown connect failure keeps its code, or the invalid fallback", async () => {
  const coded = createContactsController({
    ensureConnected: async () => {
      throw Object.assign(new Error("key ring rejected"), {
        code: "WECHAT_KEY_INVALID",
        errorCode: "WECHAT_KEY_INVALID",
      });
    },
    contacts: async () => {
      throw new Error("contacts must not be called after a failed connect");
    },
  });
  await coded.load("");
  assert.equal(coded.getState().errorCode, "WECHAT_KEY_INVALID");
  assert.equal(coded.getState().loading, false);

  const unknown = createContactsController({
    ensureConnected: async () => {
      throw new Error("bridge down");
    },
    contacts: async () => {
      throw new Error("contacts must not be called after a failed connect");
    },
  });
  await unknown.load("");
  assert.equal(unknown.getState().errorCode, "WECHAT_CONNECTION_INVALID");
});

test("an older query answer never replaces the newer query rows", async () => {
  const slowFirst = deferred();
  const reads = [];
  const api = {
    ensureConnected: async () => CONNECTED,
    contacts: (query) => {
      reads.push(query.query);
      return query.query === "wang" ? slowFirst.promise : Promise.resolve(PAGE_B);
    },
  };
  const controller = createContactsController(api);
  const first = controller.load("wang");
  await flush();
  assert.deepEqual(reads, ["wang"], "the first query is waiting on its page read");

  await controller.load("li");
  assert.deepEqual(reads, ["wang", "li"]);
  assert.deepEqual(controller.getState().contacts, [CONTACT_B]);
  assert.equal(controller.getState().query, "li");

  slowFirst.resolve(PAGE_A);
  await first;
  const state = controller.getState();
  assert.deepEqual(state.contacts, [CONTACT_B], "the stale answer never resurfaces");
  assert.equal(state.query, "li");
  assert.equal(state.loading, false, "the newer load owns the loading flag");
});

test("a load that loses the generation during ensureConnected never reads contacts", async () => {
  const lateEnsure = deferred();
  let ensureCalls = 0;
  const reads = [];
  const api = {
    ensureConnected: () => {
      ensureCalls += 1;
      return ensureCalls === 1 ? lateEnsure.promise : Promise.resolve(CONNECTED);
    },
    contacts: (query) => {
      reads.push(query.query);
      return Promise.resolve(PAGE_B);
    },
  };
  const controller = createContactsController(api);
  const stale = controller.load("a");
  await flush();
  assert.deepEqual(reads, [], "the older load is still waiting on its ensure");

  await controller.load("b");
  assert.deepEqual(reads, ["b"], "only the current load reaches contacts");

  lateEnsure.resolve(CONNECTED);
  await stale;
  assert.deepEqual(reads, ["b"], "the stale ensure answer never triggers a contact read");
  const state = controller.getState();
  assert.deepEqual(state.contacts, [CONTACT_B]);
  assert.equal(state.query, "b");
  assert.equal(state.loading, false, "the stale load does not touch the loading flag");
  assert.equal(state.errorCode, null);
});

test("a newer query keeps the previous rows on screen while it loads", async () => {
  const gate = deferred();
  let contactCalls = 0;
  const api = {
    ensureConnected: async () => CONNECTED,
    contacts: () => {
      contactCalls += 1;
      return contactCalls === 1 ? Promise.resolve(PAGE_A) : gate.promise;
    },
  };
  const controller = createContactsController(api);
  await controller.load("");
  assert.deepEqual(controller.getState().contacts, [CONTACT_A]);

  const pending = controller.load("wang");
  const atStart = controller.getState();
  assert.equal(atStart.loading, true);
  assert.equal(atStart.query, "wang");
  assert.deepEqual(atStart.contacts, [CONTACT_A], "the previous rows stay while the query loads");
  assert.equal(atStart.errorCode, null);

  gate.resolve(PAGE_B);
  await pending;
  const state = controller.getState();
  assert.deepEqual(state.contacts, [CONTACT_B]);
  assert.deepEqual(state.coverage, COVERAGE);
  assert.equal(state.loading, false);
  assert.equal(state.query, "wang");
});

test("a failed query keeps the previous rows and codes the failure", async () => {
  let mode = "ok";
  const api = {
    ensureConnected: async () => CONNECTED,
    contacts: () => {
      if (mode === "fail") {
        return Promise.reject(
          Object.assign(new Error("db busy"), {
            code: "WECHAT_DB_BUSY",
            errorCode: "WECHAT_DB_BUSY",
          }),
        );
      }
      return Promise.resolve(mode === "ok" ? PAGE_A : PAGE_B);
    },
  };
  const controller = createContactsController(api);
  await controller.load("");
  mode = "fail";
  await controller.load("wang");
  const state = controller.getState();
  assert.deepEqual(state.contacts, [CONTACT_A], "the failure keeps the last rows");
  assert.deepEqual(state.coverage, COVERAGE, "the failure keeps the last coverage");
  assert.equal(state.loading, false);
  assert.equal(state.errorCode, "WECHAT_DB_BUSY");
  assert.equal(state.query, "wang", "the failed query is the one a retry repeats");
});

test("retry reloads the last query and clears the failure as it starts", async () => {
  const gate = deferred();
  let failing = true;
  const reads = [];
  const api = {
    ensureConnected: async () => CONNECTED,
    contacts: (query) => {
      reads.push(query);
      if (failing) {
        return Promise.reject(
          Object.assign(new Error("db busy"), {
            code: "WECHAT_DB_BUSY",
            errorCode: "WECHAT_DB_BUSY",
          }),
        );
      }
      return gate.promise;
    },
  };
  const controller = createContactsController(api);
  await controller.load("wang");
  assert.equal(controller.getState().errorCode, "WECHAT_DB_BUSY");

  failing = false;
  const retry = controller.retry();
  const atStart = controller.getState();
  assert.equal(atStart.errorCode, null, "the retry clears the failure as it starts");
  assert.equal(atStart.loading, true);
  assert.equal(atStart.query, "wang");
  gate.resolve(PAGE_B);
  await retry;
  const state = controller.getState();
  assert.deepEqual(reads, [
    { query: "wang", limit: 500 },
    { query: "wang", limit: 500 },
  ], "the retry repeats the last query, not the initial empty one");
  assert.deepEqual(state.contacts, [CONTACT_B]);
  assert.equal(state.errorCode, null);
  assert.equal(state.loading, false);
});

test("dispose drops the late page answer and clears listeners", async () => {
  const slow = deferred();
  let contactCalls = 0;
  const api = {
    ensureConnected: async () => CONNECTED,
    contacts: () => {
      contactCalls += 1;
      return contactCalls === 1 ? Promise.resolve(PAGE_A) : slow.promise;
    },
  };
  const controller = createContactsController(api);
  let notified = 0;
  controller.subscribe(() => {
    notified += 1;
  });
  await controller.load("");
  assert.ok(notified > 0, "a loaded controller notifies its subscribers");

  const pending = controller.load("wang");
  const atDispose = controller.getState();
  assert.equal(atDispose.loading, true);
  const notifiedAtDispose = notified;

  controller.dispose();
  slow.resolve(PAGE_B);
  await pending;

  assert.deepEqual(controller.getState(), atDispose);
  assert.equal(notified, notifiedAtDispose, "a disposed controller has no listeners");
});

test("a load after dispose revives the controller", async () => {
  const api = {
    ensureConnected: async () => CONNECTED,
    contacts: async () => PAGE_A,
  };
  const controller = createContactsController(api);
  await controller.load("");
  controller.dispose();

  let notified = 0;
  controller.subscribe(() => {
    notified += 1;
  });
  await controller.load("");
  await flush();
  assert.ok(notified > 0, "a revived controller notifies its new listeners");
  const state = controller.getState();
  assert.deepEqual(state.contacts, [CONTACT_A]);
  assert.equal(state.loading, false);
  assert.equal(state.errorCode, null);
});
