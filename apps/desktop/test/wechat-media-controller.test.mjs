/**
 * Per-row WeChat media controller behavior: lazy start, ready/error outcomes,
 * synchronous loader throws contained as a normal error outcome, retry after
 * failure, stale-attempt protection, and the dispose lifecycle that a session
 * or message change triggers — including the React StrictMode replay, where
 * the same memoized controller is disposed and then re-armed and must revive
 * instead of staying on the loading copy forever.
 *
 * The controller is framework-free: it owns one row's load state and calls the
 * injected loader with the media id it was created for. Only synthetic media
 * payloads; no account media, keys, paths, or message bodies appear here.
 *
 * The `loading` publish happens synchronously, but the loader itself is
 * invoked through a promise hop, so loader-call observations drain the
 * microtask queue first. Synchronization uses deferred promises and explicit
 * microtask drains, never sleeps, so every assertion observes a settled
 * controller state.
 */
import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

register(pathToFileURL(join(import.meta.dirname, "helpers/ts-import-hooks.mjs")));
const { createWechatMediaController } = await import(
  "../src/features/wechat/conversations/wechat-media-controller.ts"
);

const IMAGE = { kind: "image", mime: "image/png", bytes: 1, dataUrl: "data:image/png;base64,AA==" };
const VOICE = { kind: "voice", mime: "audio/silk", bytes: 2, dataUrl: "data:audio/silk;base64,AA==" };

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Drain every queued microtask so a settled load reaches its publish. */
const flush = () => new Promise((resolve) => setImmediate(resolve));

test("start moves idle to loading once and never duplicates an in-flight load", async () => {
  const calls = [];
  const load = deferred();
  const controller = createWechatMediaController("srv:1", (mediaId) => {
    calls.push(mediaId);
    return load.promise;
  });
  let notified = 0;
  controller.subscribe(() => notified += 1);
  assert.equal(controller.getState().phase, "idle");
  controller.start();
  assert.equal(controller.getState().phase, "loading");
  assert.equal(controller.getState().result, null);
  assert.equal(controller.getState().errorCode, null);
  assert.equal(notified, 1);
  await flush();
  assert.deepEqual(calls, ["srv:1"]);
  controller.start();
  await flush();
  assert.deepEqual(calls, ["srv:1"], "a second start while loading must not reload");
  load.resolve(IMAGE);
  await flush();
  assert.equal(controller.getState().phase, "ready");
  assert.deepEqual(controller.getState().result, IMAGE);
  assert.equal(notified, 2);
  controller.start();
  await flush();
  assert.deepEqual(calls, ["srv:1"], "start only runs from idle");
  assert.equal(notified, 2);
});

test("a resolved load publishes ready with the media result", async () => {
  const controller = createWechatMediaController("srv:2", async () => IMAGE);
  controller.start();
  await flush();
  const state = controller.getState();
  assert.equal(state.phase, "ready");
  assert.deepEqual(state.result, IMAGE);
  assert.equal(state.errorCode, null);
});

test("a rejection preserves the stable WeChat code", async () => {
  const fromErrorCode = createWechatMediaController("srv:3", async () => {
    throw Object.assign(new Error("partial coverage"), { errorCode: "WECHAT_KEY_PARTIAL" });
  });
  fromErrorCode.start();
  await flush();
  assert.equal(fromErrorCode.getState().phase, "error");
  assert.equal(fromErrorCode.getState().result, null);
  assert.equal(fromErrorCode.getState().errorCode, "WECHAT_KEY_PARTIAL");

  const fromCode = createWechatMediaController("srv:4", async () => {
    throw Object.assign(new Error("busy"), { code: "WECHAT_DB_BUSY" });
  });
  fromCode.start();
  await flush();
  assert.equal(fromCode.getState().errorCode, "WECHAT_DB_BUSY");
});

test("a rejection without a stable code falls back to WECHAT_MEDIA_UNAVAILABLE", async () => {
  const controller = createWechatMediaController("srv:5", async () => {
    throw new Error("boom");
  });
  controller.start();
  await flush();
  assert.equal(controller.getState().phase, "error");
  assert.equal(controller.getState().errorCode, "WECHAT_MEDIA_UNAVAILABLE");

  const nonError = createWechatMediaController("srv:6", async () => {
    throw "not-an-error";
  });
  nonError.start();
  await flush();
  assert.equal(nonError.getState().errorCode, "WECHAT_MEDIA_UNAVAILABLE");
});

test("a loader that throws synchronously lands in the error path instead of escaping", async () => {
  const rejections = [];
  const onRejection = (reason) => rejections.push(reason);
  process.on("unhandledRejection", onRejection);
  try {
    const fromErrorCode = createWechatMediaController("srv:11", () => {
      throw Object.assign(new Error("sync partial"), { errorCode: "WECHAT_KEY_PARTIAL" });
    });
    assert.doesNotThrow(() => fromErrorCode.start(), "a sync throw must not escape start()");
    assert.equal(fromErrorCode.getState().phase, "loading");
    await flush();
    await flush();
    assert.equal(fromErrorCode.getState().phase, "error");
    assert.equal(fromErrorCode.getState().result, null);
    assert.equal(fromErrorCode.getState().errorCode, "WECHAT_KEY_PARTIAL");

    const bare = createWechatMediaController("srv:12", () => {
      throw new Error("sync boom");
    });
    assert.doesNotThrow(() => bare.start(), "a sync throw must not escape start()");
    await flush();
    await flush();
    assert.equal(bare.getState().phase, "error");
    assert.equal(bare.getState().result, null);
    assert.equal(bare.getState().errorCode, "WECHAT_MEDIA_UNAVAILABLE");
    assert.doesNotThrow(() => bare.retry(), "a sync throw must not escape retry()");
    assert.equal(bare.getState().phase, "loading");
    await flush();
    await flush();
    assert.equal(bare.getState().phase, "error");
    assert.equal(bare.getState().errorCode, "WECHAT_MEDIA_UNAVAILABLE");
    assert.deepEqual(rejections, []);
  } finally {
    process.off("unhandledRejection", onRejection);
  }
});

test("retry after an error starts a new load and the newer answer wins", async () => {
  const deferreds = [];
  const controller = createWechatMediaController("srv:7", () => {
    const next = deferred();
    deferreds.push(next);
    return next.promise;
  });
  controller.start();
  await flush();
  assert.equal(deferreds.length, 1);
  deferreds[0].reject(Object.assign(new Error("partial"), { errorCode: "WECHAT_KEY_PARTIAL" }));
  await flush();
  assert.equal(controller.getState().phase, "error");
  assert.equal(controller.getState().errorCode, "WECHAT_KEY_PARTIAL");
  controller.retry();
  assert.equal(controller.getState().phase, "loading");
  assert.equal(controller.getState().result, null);
  assert.equal(controller.getState().errorCode, null);
  await flush();
  assert.equal(deferreds.length, 2);
  deferreds[1].resolve(VOICE);
  await flush();
  assert.equal(controller.getState().phase, "ready");
  assert.deepEqual(controller.getState().result, VOICE);
});

test("a late failure from a superseded attempt cannot overwrite the newer one", async () => {
  const deferreds = [];
  const controller = createWechatMediaController("srv:8", () => {
    const next = deferred();
    deferreds.push(next);
    return next.promise;
  });
  controller.start();
  controller.retry();
  await flush();
  assert.equal(deferreds.length, 2);
  deferreds[0].reject(Object.assign(new Error("stale"), { code: "WECHAT_TIMEOUT" }));
  await flush();
  assert.equal(controller.getState().phase, "loading", "the stale failure must be dropped");
  assert.equal(controller.getState().errorCode, null);
  deferreds[1].resolve(IMAGE);
  await flush();
  assert.equal(controller.getState().phase, "ready");
  assert.deepEqual(controller.getState().result, IMAGE);
});

test("dispose silences a late answer and drops every listener", async () => {
  const load = deferred();
  const calls = [];
  const controller = createWechatMediaController("srv:9", (mediaId) => {
    calls.push(mediaId);
    return load.promise;
  });
  let notified = 0;
  controller.subscribe(() => notified += 1);
  controller.start();
  assert.equal(notified, 1);
  controller.dispose();
  load.resolve(IMAGE);
  await flush();
  assert.equal(controller.getState().phase, "loading", "a late resolve must not publish");
  assert.equal(controller.getState().result, null);
  assert.equal(notified, 1, "dispose clears the listener set");
  assert.deepEqual(calls, ["srv:9"], "a disposal on its own issues no further load");
});

test("start after dispose revives a loading row: one new load, the pre-dispose answer stays stale", async () => {
  const deferreds = [];
  const controller = createWechatMediaController("srv:13", () => {
    const next = deferred();
    deferreds.push(next);
    return next.promise;
  });
  let notified = 0;
  controller.subscribe(() => notified += 1);
  controller.start();
  assert.equal(notified, 1);
  await flush();
  assert.equal(deferreds.length, 1);
  controller.dispose();
  assert.equal(notified, 1, "dispose clears the listener set");
  // StrictMode replay: useSyncExternalStore re-subscribes, then the arming
  // effect runs again and starts the revived controller.
  controller.subscribe(() => notified += 1);
  controller.start();
  assert.equal(controller.getState().phase, "loading");
  assert.equal(notified, 2, "a revival re-publishes loading to the new listener");
  await flush();
  assert.equal(deferreds.length, 2, "the revival issues exactly one new load");
  deferreds[0].resolve(VOICE);
  await flush();
  assert.equal(controller.getState().phase, "loading", "the pre-dispose answer is stale");
  assert.equal(controller.getState().result, null);
  assert.equal(deferreds.length, 2, "a stale answer must not start another load");
  deferreds[1].resolve(IMAGE);
  await flush();
  assert.equal(controller.getState().phase, "ready");
  assert.deepEqual(controller.getState().result, IMAGE);
});

test("start after dispose keeps a ready result and does not refetch", async () => {
  const calls = [];
  const controller = createWechatMediaController("srv:14", async (mediaId) => {
    calls.push(mediaId);
    return IMAGE;
  });
  controller.start();
  await flush();
  assert.equal(controller.getState().phase, "ready");
  assert.deepEqual(calls, ["srv:14"]);
  controller.dispose();
  controller.start();
  await flush();
  assert.deepEqual(calls, ["srv:14"], "a replay must not refetch a ready row");
  assert.equal(controller.getState().phase, "ready");
  assert.deepEqual(controller.getState().result, IMAGE);
});

test("retry after dispose starts a new load", async () => {
  const deferreds = [];
  const controller = createWechatMediaController("srv:15", () => {
    const next = deferred();
    deferreds.push(next);
    return next.promise;
  });
  controller.start();
  await flush();
  assert.equal(deferreds.length, 1);
  deferreds[0].reject(Object.assign(new Error("partial"), { errorCode: "WECHAT_KEY_PARTIAL" }));
  await flush();
  assert.equal(controller.getState().phase, "error");
  controller.dispose();
  controller.retry();
  assert.equal(controller.getState().phase, "loading");
  await flush();
  assert.equal(deferreds.length, 2);
  deferreds[1].resolve(VOICE);
  await flush();
  assert.equal(controller.getState().phase, "ready");
  assert.deepEqual(controller.getState().result, VOICE);
});

test("disposing mid-flight leaves no unhandled rejection when the load fails late", async () => {
  const rejections = [];
  const onRejection = (reason) => rejections.push(reason);
  process.on("unhandledRejection", onRejection);
  try {
    const load = deferred();
    const controller = createWechatMediaController("srv:10", () => load.promise);
    controller.start();
    controller.dispose();
    load.reject(Object.assign(new Error("gone"), { errorCode: "WECHAT_MEDIA_UNAVAILABLE" }));
    await flush();
    await flush();
    assert.deepEqual(rejections, []);
    assert.equal(controller.getState().phase, "loading");
    assert.equal(controller.getState().errorCode, null);
  } finally {
    process.off("unhandledRejection", onRejection);
  }
});
