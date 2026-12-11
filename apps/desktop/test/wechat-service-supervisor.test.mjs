/**
 * Candidate/live generation behavior for the WeChat data utility process.
 *
 * The supervisor is pure: it only talks to a `utilityProcess`-shaped object
 * injected through `fork`, so these tests drive generations with fakes and
 * never start Electron. The fence contract under test: a promoted candidate
 * makes every call issued against the previous live generation fail with
 * `WECHAT_RESTARTING`, and a reply from the old process can never resolve a
 * call in the new generation.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { register } from "node:module";
import { pathToFileURL } from "node:url";
import { join } from "node:path";

register(pathToFileURL(join(import.meta.dirname, "helpers/ts-import-hooks.mjs")));
// The token store lives beside the protocol module, whose only Electron import
// is `protocol`; a stub module is enough to import the real store here.
register(
  `data:text/javascript,${encodeURIComponent(`
    export async function resolve(specifier, context, next) {
      if (specifier === "electron") return { url: "data:text/javascript,export const protocol = {};", shortCircuit: true };
      return next(specifier, context);
    }
  `)}`,
);
const { WechatServiceSupervisor } = await import(
  "../electron/main/wechat-service-supervisor.ts"
);
const { createWechatMediaTokens } = await import(
  "../electron/main/wechat-media-protocol.ts"
);

/** No key material: the supervisor only forwards the payload to the child. */
const CONNECT = { dataRoot: "/tmp", keyRing: { version: 2, keys: {} } };

function connectReply(message) {
  return message.method === "connection.connect"
    ? { id: message.id, ok: true, data: { mode: "real", coverage: { matched: 1, total: 1 } } }
    : { id: message.id, ok: true, data: {} };
}

/**
 * A `utilityProcess`-shaped fake. `reply` returns the response to post, or
 * `null` to leave the request unanswered (timeout and fence probes).
 */
function fakeProcess(reply = connectReply) {
  const handlers = new Map();
  return {
    sent: [],
    killed: false,
    postMessage(message) {
      this.sent.push(message);
      const response = reply(message);
      if (!response) return;
      queueMicrotask(() => handlers.get("message")?.(response));
    },
    on(event, handler) {
      handlers.set(event, handler);
    },
    kill() {
      this.killed = true;
      handlers.get("exit")?.(0);
    },
    crash(code) {
      handlers.get("exit")?.(code);
    },
  };
}

function createSupervisor(processes) {
  const forked = [];
  const supervisor = new WechatServiceSupervisor({
    fork: (env) => {
      const process = processes.shift() ?? fakeProcess();
      forked.push({ process, env });
      return process;
    },
  });
  return { supervisor, forked };
}

test("promotes a candidate and rejects old-generation calls", async () => {
  const { supervisor, forked } = createSupervisor([fakeProcess(), fakeProcess()]);

  const verified = await supervisor.startCandidate(CONNECT);
  assert.equal(verified.mode, "real");
  assert.deepEqual(forked[0].env, {}, "the supervisor forwards no environment values");
  assert.equal(forked[0].process.sent[0].method, "connection.connect");
  assert.deepEqual(forked[0].process.sent[0].params, CONNECT);

  // First connect: there is no previous live generation.
  supervisor.promoteCandidate();
  assert.equal(supervisor.status().state, "connected");

  // Re-import: the verified candidate runs beside the live generation.
  await supervisor.startCandidate(CONNECT);
  assert.equal(supervisor.status().state, "connected", "verifying keeps the live generation");
  const oldCall = supervisor.call("sessions.list", {}, 1000);
  supervisor.promoteCandidate();

  await assert.rejects(oldCall, /WECHAT_RESTARTING/);
  assert.equal(supervisor.status().state, "connected");
  assert.equal(forked[0].process.killed, true, "the replaced generation is stopped");
  assert.equal(forked[1].process.killed, false);
});

test("a live exit notifies subscribers; a candidate exit or a requested disconnect does not", async () => {
  const { supervisor, forked } = createSupervisor([
    fakeProcess(),
    fakeProcess(),
    fakeProcess(),
    fakeProcess(),
  ]);
  const exits = [];
  const unsubscribe = supervisor.subscribeLiveExit(() => exits.push("exit"));
  await supervisor.startCandidate(CONNECT);
  supervisor.promoteCandidate();

  await supervisor.startCandidate(CONNECT);
  forked[1].process.crash(1);
  assert.deepEqual(exits, [], "a candidate exit is not a live loss");

  forked[0].process.crash(1);
  assert.deepEqual(exits, ["exit"], "the live exit notifies once");
  assert.equal(supervisor.status().state, "disconnected");

  await supervisor.startCandidate(CONNECT);
  supervisor.promoteCandidate();
  supervisor.disconnect();
  assert.deepEqual(exits, ["exit"], "a requested disconnect is not a crash");

  unsubscribe();
  await supervisor.startCandidate(CONNECT);
  supervisor.promoteCandidate();
  forked[3].process.crash(1);
  assert.deepEqual(exits, ["exit"], "an unsubscribed listener stops receiving exits");
});

test("the generation fence advances on promotion and disconnect", async () => {
  const { supervisor } = createSupervisor([fakeProcess()]);
  const initial = supervisor.generation;
  await supervisor.startCandidate(CONNECT);
  supervisor.promoteCandidate();
  const promoted = supervisor.generation;
  assert.ok(promoted > initial, "promotion starts a new generation");
  supervisor.disconnect();
  assert.ok(
    supervisor.generation > promoted,
    "a disconnect ends the connection a media token was minted under",
  );
});

test("calls are rejected while only a candidate exists", async () => {
  const { supervisor } = createSupervisor([fakeProcess()]);
  await supervisor.startCandidate(CONNECT);
  await assert.rejects(supervisor.call("sessions.list"), /WECHAT_NOT_CONNECTED/);
});

test("a failed candidate leaves the live generation serving", async () => {
  const live = fakeProcess();
  const failing = fakeProcess((message) =>
    message.method === "connection.connect"
      ? {
          id: message.id,
          ok: false,
          error: { code: "WECHAT_KEY_INVALID", message: "connection could not be verified" },
        }
      : connectReply(message),
  );
  const { supervisor } = createSupervisor([live, failing]);

  await supervisor.startCandidate(CONNECT);
  supervisor.promoteCandidate();
  await assert.rejects(supervisor.startCandidate(CONNECT), (error) => {
    assert.equal(error.code, "WECHAT_KEY_INVALID");
    return true;
  });

  assert.equal(failing.killed, true, "the rejected candidate is stopped");
  assert.equal(live.killed, false, "the live generation is untouched");
  assert.equal(supervisor.status().state, "connected");
  assert.deepEqual(await supervisor.call("sessions.list", {}), {});
});

test("cancelling a candidate keeps the live generation", async () => {
  const { supervisor, forked } = createSupervisor([fakeProcess(), fakeProcess()]);

  await supervisor.startCandidate(CONNECT);
  supervisor.promoteCandidate();
  await supervisor.startCandidate(CONNECT);
  supervisor.cancelCandidate();

  assert.equal(forked[1].process.killed, true);
  assert.equal(forked[0].process.killed, false);
  assert.equal(supervisor.status().state, "connected");
  assert.deepEqual(await supervisor.call("sessions.list", {}), {});
});

test("disconnect stops the live service and rejects pending calls", async () => {
  const live = fakeProcess((message) =>
    message.method === "sessions.list" ? null : connectReply(message),
  );
  const { supervisor } = createSupervisor([live]);

  await supervisor.startCandidate(CONNECT);
  supervisor.promoteCandidate();
  const pending = supervisor.call("sessions.list", {}, 1000);
  supervisor.disconnect();

  await assert.rejects(pending, /WECHAT_NOT_CONNECTED/);
  assert.equal(live.killed, true);
  assert.equal(supervisor.status().state, "disconnected");
  await assert.rejects(supervisor.call("health"), /WECHAT_NOT_CONNECTED/);
});

test("an unanswered call times out with WECHAT_TIMEOUT", async () => {
  const live = fakeProcess((message) =>
    message.method === "sessions.list" ? null : connectReply(message),
  );
  const { supervisor } = createSupervisor([live]);

  await supervisor.startCandidate(CONNECT);
  supervisor.promoteCandidate();

  await assert.rejects(supervisor.call("sessions.list", {}, 20), /WECHAT_TIMEOUT/);
  assert.equal(supervisor.status().state, "connected");
});

test("an unexpected live exit clears the connection", async () => {
  const live = fakeProcess((message) =>
    message.method === "sessions.list" ? null : connectReply(message),
  );
  const { supervisor } = createSupervisor([live]);

  await supervisor.startCandidate(CONNECT);
  supervisor.promoteCandidate();
  const pending = supervisor.call("sessions.list", {}, 1000);
  live.crash(1);

  await assert.rejects(pending, /WECHAT_RESTARTING/);
  assert.equal(supervisor.status().state, "disconnected");
  await assert.rejects(supervisor.call("health"), /WECHAT_NOT_CONNECTED/);
});

test("a live exit advances the generation and invalidates minted video tokens", async () => {
  const live = fakeProcess((message) =>
    message.method === "sessions.list" ? null : connectReply(message),
  );
  const { supervisor } = createSupervisor([live]);

  await supervisor.startCandidate(CONNECT);
  supervisor.promoteCandidate();

  // Mint exactly as the IPC handler does: the entry is bound to the
  // generation that was live at mint time.
  const tokens = createWechatMediaTokens();
  const minted = tokens.mint({
    filePath: "/synthetic/account/msg/video/2026-01/a.mp4",
    size: 42,
    mtimeMs: 1000,
    generation: supervisor.generation,
  });
  const token = /^pi-wechat-media:\/\/([0-9a-f]{32})$/.exec(minted.url)?.[1];
  assert.ok(token, "mint returns a token URL");
  assert.ok(
    tokens.resolve(token, supervisor.generation),
    "the token resolves while the live service runs",
  );

  const before = supervisor.generation;
  live.crash(1);

  assert.ok(supervisor.generation > before, "a live exit advances the generation fence");
  assert.equal(
    tokens.resolve(token, supervisor.generation),
    null,
    "a token minted before the live exit no longer resolves",
  );
  assert.equal(supervisor.status().state, "disconnected");
});

test("a candidate that exits before promotion rejects verification", async () => {
  const dying = fakeProcess(() => null);
  const { supervisor } = createSupervisor([dying]);

  const verifying = supervisor.startCandidate(CONNECT);
  dying.crash(1);

  await assert.rejects(verifying, /WECHAT_RESTARTING/);
  assert.equal(supervisor.status().state, "disconnected");
});

test("one-shot key acquisition uses an isolated process and stops it", async () => {
  const process = fakeProcess((message) => ({
    id: message.id,
    ok: true,
    data: { provider: "config-cipher-2026" },
  }));
  const { supervisor, forked } = createSupervisor([process]);
  const result = await supervisor.callOneShot(
    "keys.acquire",
    { accountDir: "/tmp/account" },
    1000,
  );
  assert.deepEqual(result, { provider: "config-cipher-2026" });
  assert.deepEqual(forked[0].env, {}, "the acquisition child receives no environment values");
  assert.equal(forked[0].process.killed, true);
  assert.equal(supervisor.status().state, "disconnected");
});

test("one-shot key acquisition fails closed on timeout or provider error", async () => {
  const hung = fakeProcess(() => null);
  const first = createSupervisor([hung]);
  await assert.rejects(
    first.supervisor.callOneShot("keys.acquire", {}, 20),
    /WECHAT_TIMEOUT/,
  );
  assert.equal(hung.killed, true);

  const failed = fakeProcess((message) => ({
    id: message.id,
    ok: false,
    error: { code: "KEY_PROVIDER_UNSUPPORTED", message: "no provider" },
  }));
  const second = createSupervisor([failed]);
  await assert.rejects(
    second.supervisor.callOneShot("keys.acquire", {}, 1000),
    (error) => error.code === "KEY_PROVIDER_UNSUPPORTED",
  );
  assert.equal(failed.killed, true);
});
