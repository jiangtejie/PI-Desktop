/**
 * Main-side operator session and role-checked operator channels (Phase A/A2).
 *
 * The renderer never decides identity: Main owns the on-shift operator, the
 * idle and admin windows, scrypt verification, and the shift/audit
 * boundaries. These tests drive the real session manager and the registered
 * IPC handlers against a fake host that speaks the `wechat.operators.*` /
 * `wechat.shift.*` / `wechat.audit.*` protocol, then pin the source contract
 * that keeps PINs out of logs, audit rows, verification host params, and
 * renderer answers, and that keeps every channel pinned to a fixed method.
 */
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { scryptSync } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "vite";
import { fileURLToPath } from "node:url";
import { IPC } from "@pi-desktop/shared";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

const IDLE_MS = 10 * 60 * 1000;
const ADMIN_MS = 5 * 60 * 1000;

const hash = (pin, salt) =>
  scryptSync(pin, salt, 32, { N: 16384, r: 8, p: 1 }).toString("hex");

const seedOperators = () =>
  new Map([
    ["op1", { id: "op1", name: "Li", role: "admin", pinHash: hash("1234", "s1"), pinSalt: "s1", disabled: false }],
    ["op2", { id: "op2", name: "Zhao", role: "operator", pinHash: null, pinSalt: null, disabled: false }],
  ]);

const summary = (row) => ({
  id: row.id,
  name: row.name,
  role: row.role,
  disabled: row.disabled,
  hasPin: typeof row.pinHash === "string" && row.pinHash.length > 0,
});

function authFailed() {
  return Object.assign(new Error("wechat auth failed"), { errorCode: "WECHAT_AUTH_FAILED" });
}

/** One fake host per test: the real wire protocol without a Rust process. */
function createFakeHost({ seed = true } = {}) {
  const operators = seed ? seedOperators() : new Map();
  const state = { operators, calls: [], shifts: [], closedShifts: [], audits: [], nextShiftId: 1 };
  const host = {
    call: async (method, params = {}) => {
      state.calls.push({ method, params });
      switch (method) {
        case "wechat.operators.list":
          return { operators: [...operators.values()].map(summary) };
        case "wechat.operators.create": {
          if (operators.has(params.id)) {
            throw Object.assign(new Error(`operator ${params.id} already exists`), { errorCode: "INTERNAL" });
          }
          // The host keeps its own invariant: an administrator row always
          // carries hash material, whoever the caller is.
          if (params.role === "admin" && !params.pinHash) {
            throw Object.assign(new Error("administrators need a PIN hash"), { errorCode: "INVALID_PARAMS" });
          }
          const row = {
            id: params.id,
            name: params.name,
            role: params.role,
            pinHash: params.pinHash || null,
            pinSalt: params.pinSalt || null,
            disabled: false,
          };
          operators.set(row.id, row);
          return { operator: summary(row) };
        }
        case "wechat.operators.update": {
          const row = operators.get(params.id);
          if (!row) throw Object.assign(new Error("operator not found"), { errorCode: "INTERNAL" });
          // Trial the update first, like the host's transaction: a refused
          // update must leave the row untouched.
          const next = { ...row };
          if (params.name !== undefined) next.name = params.name;
          if (params.role !== undefined) next.role = params.role;
          if (params.disabled !== undefined) next.disabled = params.disabled;
          if (params.pinHash !== undefined || params.pinSalt !== undefined) {
            if (!params.pinHash || !params.pinSalt) {
              throw Object.assign(new Error("pinHash and pinSalt must be set together"), { errorCode: "INVALID_PARAMS" });
            }
            next.pinHash = params.pinHash;
            next.pinSalt = params.pinSalt;
          }
          if (next.role === "admin" && !next.pinHash) {
            throw Object.assign(new Error("administrators need a PIN hash"), { errorCode: "INVALID_PARAMS" });
          }
          operators.set(row.id, next);
          return { operator: summary(next) };
        }
        case "wechat.operators.secret": {
          const row = operators.get(params.id);
          if (!row || row.disabled || !row.pinHash) throw authFailed();
          return { pinHash: row.pinHash, pinSalt: row.pinSalt };
        }
        case "wechat.shift.start": {
          const row = operators.get(params.operatorId);
          if (!row || row.disabled) {
            throw Object.assign(new Error(`unknown or disabled operator ${params.operatorId}`), { errorCode: "INTERNAL" });
          }
          const open = state.shifts.find((shift) => shift.endedAt === null);
          if (open) {
            open.endedAt = params.at;
            open.endReason = "switch";
            state.closedShifts.push({ at: params.at, reason: "switch" });
          }
          const shift = {
            id: state.nextShiftId++,
            operatorId: params.operatorId,
            startedAt: params.at,
            endedAt: null,
            endReason: null,
          };
          state.shifts.push(shift);
          return { shift };
        }
        case "wechat.shift.end": {
          const open = state.shifts.find((shift) => shift.endedAt === null);
          state.closedShifts.push({ at: params.at, reason: params.reason });
          if (!open) return { shift: null };
          open.endedAt = params.at;
          open.endReason = params.reason;
          return { shift: open };
        }
        case "wechat.audit.append": {
          const id = state.audits.length + 1;
          state.audits.push({ id, ...params });
          return { id };
        }
        case "wechat.audit.list": {
          const limit = typeof params.limit === "number" ? params.limit : 100;
          const rows = state.audits
            .filter((row) => params.operatorId === undefined || row.operatorId === params.operatorId)
            .slice(-limit)
            .reverse()
            .map((row) => ({
              id: row.id,
              kind: row.kind,
              operatorId: row.operatorId ?? null,
              conversationId: null,
              messageId: null,
              decisionId: null,
              status: row.status,
              reasonCode: row.reasonCode ?? null,
              createdAt: row.at,
            }));
          return { rows };
        }
        default:
          throw new Error(`unexpected host method ${method}`);
      }
    },
  };
  return { host, state };
}

// One Vite SSR loader for the whole file: both modules are stateless factories,
// so every test gets its own session and fake host without a fresh server.
let sharedServer;
let modulesPromise;
function loadModules() {
  modulesPromise ??= (async () => {
    sharedServer = await createServer({
      root: ROOT,
      configFile: false,
      logLevel: "silent",
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: "custom",
      optimizeDeps: { noDiscovery: true, include: [] },
    });
    const sessionModule = await sharedServer.ssrLoadModule("/electron/main/wechat-operator-session.ts");
    const ipcModule = await sharedServer.ssrLoadModule("/electron/main/ipc/wechat-operators-ipc.ts");
    return { sessionModule, ipcModule };
  })();
  return modulesPromise;
}

after(async () => {
  await sharedServer?.close();
});

function rejectsCode(promise, code) {
  return assert.rejects(promise, (error) => {
    assert.equal(error.errorCode, code);
    return true;
  });
}

async function createSession(now = () => 1000) {
  const { sessionModule } = await loadModules();
  const fake = createFakeHost();
  const session = sessionModule.createWechatOperatorSession({ getHost: () => fake.host, now });
  return { session, state: fake.state };
}

const CHANNELS = [
  IPC.invoke.wechatOperatorsList,
  IPC.invoke.wechatOperatorsVerify,
  IPC.invoke.wechatOperatorsTouch,
  IPC.invoke.wechatOperatorsLock,
  IPC.invoke.wechatOperatorsCreate,
  IPC.invoke.wechatOperatorsUpdate,
  IPC.invoke.wechatOperatorsAdminUnlock,
  IPC.invoke.wechatAuditList,
];

async function withRegistered(overrides = {}, run) {
  const { sessionModule, ipcModule } = await loadModules();
  const fake = createFakeHost({ seed: overrides.seed !== false });
  const handlers = new Map();
  const mainWindow = { isDestroyed: () => false, webContents: { id: 1 } };
  const trustedEvent = { sender: mainWindow.webContents };
  let senderTrusted = true;
  let now = 1000;
  const host = "host" in overrides ? overrides.host : fake.host;
  const session = sessionModule.createWechatOperatorSession({ getHost: () => host, now: () => now });
  const registrar = {
    ipcMain: {},
    handle(channel, handler) {
      handlers.set(channel, handler);
    },
    handleWithEvent(channel, handler) {
      handlers.set(channel, handler);
    },
    assertMainWindowSender(event) {
      if (!senderTrusted || event?.sender !== mainWindow.webContents) {
        throw Object.assign(new Error("renderer is not the main window"), { errorCode: "PERMISSION_DENIED" });
      }
    },
  };
  ipcModule.registerWechatOperatorsIpc({
    registrar,
    getMainWindow: () => mainWindow,
    getHost: () => host,
    session,
  });
  await run({
    handlers,
    session,
    state: fake.state,
    trustedEvent,
    setSenderTrusted: (value) => {
      senderTrusted = value;
    },
    advance: (ms) => {
      now += ms;
    },
  });
}

// --------------------------------------------------------------- session --

test("verify starts a shift and returns the operator session", async () => {
  const { session, state } = await createSession();
  const result = await session.verify("op1", "1234");
  assert.deepEqual(result, {
    operatorId: "op1",
    name: "Li",
    role: "admin",
    adminUnlocked: false,
    expiresAt: 1000 + IDLE_MS,
  });
  assert.equal(state.shifts.length, 1);
  assert.equal(state.shifts[0].operatorId, "op1");
  assert.equal(state.shifts[0].startedAt, 1000);
  const audit = state.audits.at(-1);
  assert.equal(audit.kind, "shift");
  assert.equal(audit.status, "ok");
  assert.equal(audit.operatorId, "op1");
});

test("an operator without a PIN verifies without one", async () => {
  const { session, state } = await createSession();
  assert.equal((await session.verify("op2")).operatorId, "op2");
  assert.ok(
    !state.calls.some((call) => call.method === "wechat.operators.secret"),
    "a PIN-less operator never fetches a secret",
  );
});

test("idle expiry locks the session and closes the shift", async () => {
  let now = 1000;
  const { session, state } = await createSession(() => now);
  await session.verify("op2");
  now += IDLE_MS + 1;
  await rejectsCode(session.requireSession(), "WECHAT_AUTH_REQUIRED");
  assert.deepEqual(state.closedShifts.at(-1), { at: now, reason: "idle" });
  assert.equal(session.snapshot(), null);
});

test("admin actions require an unlocked admin session that expires", async () => {
  let now = 1000;
  const { session } = await createSession(() => now);
  await session.verify("op1", "1234");
  await rejectsCode(session.requireAdmin(), "WECHAT_AUTH_REQUIRED");
  const unlocked = await session.adminUnlock("1234");
  assert.equal(unlocked.adminUnlocked, true);
  assert.equal((await session.requireAdmin()).adminUnlocked, true);
  now += ADMIN_MS + 1;
  await rejectsCode(session.requireAdmin(), "WECHAT_AUTH_REQUIRED");
  assert.equal((await session.requireSession()).operatorId, "op1", "the operator session outlives the admin window");
});

test("an operator session is forbidden from admin actions", async () => {
  const { session } = await createSession();
  await session.verify("op2");
  await rejectsCode(session.adminUnlock("1234"), "WECHAT_FORBIDDEN");
  await rejectsCode(session.requireAdmin(), "WECHAT_FORBIDDEN");
});

test("a wrong PIN opens no shift and audits the failed login", async () => {
  const { session, state } = await createSession();
  await rejectsCode(session.verify("op1", "9999"), "WECHAT_AUTH_FAILED");
  assert.equal(state.shifts.length, 0);
  assert.equal(session.snapshot(), null);
  const audit = state.audits.at(-1);
  assert.equal(audit.kind, "shift");
  assert.equal(audit.status, "login_failed");
  assert.equal(audit.reasonCode, "WECHAT_AUTH_FAILED");
  assert.equal(audit.operatorId, "op1");
  assert.ok(!JSON.stringify(audit).includes("9999"), "the attempted PIN never reaches the ledger");
});

test("a wrong admin PIN fails with the stable auth error and keeps the session", async () => {
  const { session, state } = await createSession();
  await session.verify("op1", "1234");
  await rejectsCode(session.adminUnlock("0000"), "WECHAT_AUTH_FAILED");
  assert.equal(session.snapshot().operatorId, "op1");
  assert.equal(session.snapshot().adminUnlocked, false);
  const audit = state.audits.at(-1);
  assert.equal(audit.kind, "admin_unlock");
  assert.equal(audit.status, "login_failed");
});

test("a disabled or unknown operator fails with the stable auth error", async () => {
  const { session, state } = await createSession();
  state.operators.get("op2").disabled = true;
  await rejectsCode(session.verify("op2"), "WECHAT_AUTH_FAILED");
  await rejectsCode(session.verify("ghost"), "WECHAT_AUTH_FAILED");
  assert.equal(state.shifts.length, 0);
});

test("an overlong PIN fails closed without hashing", async () => {
  const { session, state } = await createSession();
  await rejectsCode(session.verify("op1", "1".repeat(65)), "WECHAT_AUTH_FAILED");
  assert.ok(!state.calls.some((call) => call.method === "wechat.operators.secret"));
});

test("touch extends the idle window", async () => {
  let now = 1000;
  const { session } = await createSession(() => now);
  await session.verify("op2");
  now += IDLE_MS - 1000;
  const touched = await session.touch();
  assert.equal(touched.expiresAt, now + IDLE_MS);
  now += IDLE_MS - 1000;
  assert.equal((await session.requireSession()).operatorId, "op2");
  now += 2000;
  await rejectsCode(session.requireSession(), "WECHAT_AUTH_REQUIRED");
});

test("a lapsed admin window locks admin actions but keeps the shift", async () => {
  let now = 1000;
  const { session } = await createSession(() => now);
  await session.verify("op1", "1234");
  await session.adminUnlock("1234");
  now += ADMIN_MS + 1;
  assert.equal(session.snapshot().adminUnlocked, false);
  await rejectsCode(session.requireAdmin(), "WECHAT_AUTH_REQUIRED");
  assert.equal((await session.requireSession()).operatorId, "op1");
});

test("lock ends the shift, audits the reason, and clears the session", async () => {
  const { session, state } = await createSession();
  await session.verify("op2");
  await session.lock("idle");
  assert.deepEqual(state.closedShifts.at(-1), { at: 1000, reason: "idle" });
  assert.equal(session.snapshot(), null);
  const audit = state.audits.at(-1);
  assert.equal(audit.kind, "shift");
  assert.equal(audit.reasonCode, "idle");
  const callsBefore = state.calls.length;
  await session.lock();
  assert.equal(state.calls.length, callsBefore, "a duplicate lock is a no-op");
  assert.equal(state.closedShifts.length, 1);
});

test("switching operators closes the previous shift in Main", async () => {
  const { session, state } = await createSession();
  await session.verify("op2");
  await session.verify("op1", "1234");
  assert.deepEqual(state.closedShifts.at(-1), { at: 1000, reason: "switch" });
  assert.equal(session.snapshot().operatorId, "op1");
  const closure = state.audits.find((row) => row.operatorId === "op2" && row.reasonCode === "switch");
  assert.ok(closure, "the closed shift is audited with its reason");
});

// ------------------------------------------------------------------- ipc --

test("the eight operator channels are registered and reject an untrusted sender", async () => {
  await withRegistered({}, async ({ handlers, state, trustedEvent, setSenderTrusted }) => {
    for (const channel of CHANNELS) {
      assert.equal(typeof handlers.get(channel), "function", channel);
    }
    setSenderTrusted(false);
    for (const channel of CHANNELS) {
      await rejectsCode(handlers.get(channel)(trustedEvent, {}), "PERMISSION_DENIED");
    }
    assert.equal(state.calls.length, 0, "no host call may run for an untrusted sender");
  });
});

test("list returns the directory and no session until an operator verifies", async () => {
  await withRegistered({}, async ({ handlers, state, trustedEvent }) => {
    const locked = await handlers.get(IPC.invoke.wechatOperatorsList)(trustedEvent);
    assert.equal(locked.session, null);
    assert.deepEqual(locked.operators.map((row) => row.id), ["op1", "op2"]);
    assert.deepEqual(Object.keys(locked.operators[0]).sort(), ["disabled", "hasPin", "id", "name", "role"]);
    const verified = await handlers.get(IPC.invoke.wechatOperatorsVerify)(trustedEvent, {
      operatorId: "op1",
      pin: "1234",
    });
    assert.deepEqual(verified, {
      operatorId: "op1",
      name: "Li",
      role: "admin",
      adminUnlocked: false,
      expiresAt: 1000 + IDLE_MS,
    });
    const active = await handlers.get(IPC.invoke.wechatOperatorsList)(trustedEvent);
    assert.equal(active.session.operatorId, "op1");
    const rendered = JSON.stringify(active);
    assert.ok(!rendered.includes("pinHash") && !rendered.includes("pinSalt"), "no hash material reaches the renderer");
    const secretCall = state.calls.find((call) => call.method === "wechat.operators.secret");
    assert.deepEqual(secretCall.params, { id: "op1" }, "the host sees the operator id only, never the PIN");
  });
});

test("verify maps a wrong PIN to the stable auth error without echoing it", async () => {
  await withRegistered({}, async ({ handlers, state, trustedEvent }) => {
    const verify = handlers.get(IPC.invoke.wechatOperatorsVerify);
    await rejectsCode(verify(trustedEvent, { operatorId: "op1", pin: "9999" }), "WECHAT_AUTH_FAILED");
    try {
      await verify(trustedEvent, { operatorId: "op1", pin: "9999" });
      assert.fail("a wrong PIN must reject");
    } catch (error) {
      assert.equal(error.errorCode, "WECHAT_AUTH_FAILED");
      assert.ok(!error.message.includes("9999"), "the error never echoes the PIN");
    }
    assert.equal(state.shifts.length, 0);
  });
});

test("verify rejects malformed input before any host call", async () => {
  await withRegistered({}, async ({ handlers, state, trustedEvent }) => {
    const verify = handlers.get(IPC.invoke.wechatOperatorsVerify);
    const rejected = [
      {},
      { operatorId: "  " },
      { operatorId: "op1", pin: "1".repeat(65) },
      { operatorId: "op1", pin: 1234 },
      { operatorId: "x".repeat(65), pin: "1234" },
      { operatorId: "op1", pin: "1234", role: "admin" },
      "not-an-object",
    ];
    for (const payload of rejected) {
      await rejectsCode(verify(trustedEvent, payload), "INVALID_PARAMS");
    }
    assert.equal(state.calls.length, 0, "invalid requests never reach the host");
  });
});

test("create needs an unlocked admin before anything reaches the host", async () => {
  await withRegistered({}, async ({ handlers, state, trustedEvent }) => {
    const create = handlers.get(IPC.invoke.wechatOperatorsCreate);
    const payload = { name: "Wang", role: "operator" };
    await rejectsCode(create(trustedEvent, payload), "WECHAT_AUTH_REQUIRED");
    await handlers.get(IPC.invoke.wechatOperatorsVerify)(trustedEvent, { operatorId: "op2" });
    await rejectsCode(create(trustedEvent, payload), "WECHAT_FORBIDDEN");
    await handlers.get(IPC.invoke.wechatOperatorsLock)(trustedEvent);
    await handlers.get(IPC.invoke.wechatOperatorsVerify)(trustedEvent, { operatorId: "op1", pin: "1234" });
    await rejectsCode(create(trustedEvent, payload), "WECHAT_AUTH_REQUIRED");
    assert.equal(state.calls.filter((call) => call.method === "wechat.operators.create").length, 0);
  });
});

test("the first administrator boots the empty directory without a session", async () => {
  await withRegistered({ seed: false }, async ({ handlers, state, trustedEvent }) => {
    const create = handlers.get(IPC.invoke.wechatOperatorsCreate);
    // An empty directory may only bootstrap an administrator.
    await rejectsCode(create(trustedEvent, { name: "Owner", role: "operator" }), "INVALID_PARAMS");
    assert.equal(state.calls.filter((call) => call.method === "wechat.operators.create").length, 0);

    const created = await create(trustedEvent, { name: "Owner", role: "admin", pin: "1234" });
    assert.equal(created.operator.role, "admin");
    assert.equal(created.operator.hasPin, true);
    const call = state.calls.filter((entry) => entry.method === "wechat.operators.create").at(-1);
    assert.match(call.params.pinHash, /^[0-9a-f]{64}$/, "Main hashed the PIN");
    const audit = state.audits.filter((row) => row.kind === "operator").at(-1);
    assert.equal(audit.reasonCode, "create");
    assert.equal(audit.operatorId, undefined, "no acting operator exists yet");

    const session = await handlers.get(IPC.invoke.wechatOperatorsVerify)(trustedEvent, {
      operatorId: created.operator.id,
      pin: "1234",
    });
    assert.equal(session.role, "admin");
  });
});

test("bootstrap is refused once any operator exists", async () => {
  await withRegistered({}, async ({ handlers, state, trustedEvent }) => {
    await rejectsCode(
      handlers.get(IPC.invoke.wechatOperatorsCreate)(trustedEvent, {
        name: "Owner",
        role: "admin",
        pin: "1234",
      }),
      "WECHAT_AUTH_REQUIRED",
    );
    assert.equal(state.calls.filter((call) => call.method === "wechat.operators.create").length, 0);
  });
});

test("create hashes the PIN in Main and never forwards it", async () => {
  await withRegistered({}, async ({ handlers, state, trustedEvent }) => {
    await handlers.get(IPC.invoke.wechatOperatorsVerify)(trustedEvent, { operatorId: "op1", pin: "1234" });
    await handlers.get(IPC.invoke.wechatOperatorsAdminUnlock)(trustedEvent, { pin: "1234" });
    const create = handlers.get(IPC.invoke.wechatOperatorsCreate);
    await rejectsCode(create(trustedEvent, { name: "Wang", role: "admin", pin: "12" }), "INVALID_PARAMS");
    await rejectsCode(create(trustedEvent, { name: "Wang", role: "admin" }), "INVALID_PARAMS");
    await rejectsCode(create(trustedEvent, { name: "Wang", role: "owner", pin: "5678" }), "INVALID_PARAMS");
    await rejectsCode(create(trustedEvent, { name: "  ", role: "operator" }), "INVALID_PARAMS");

    const created = await create(trustedEvent, { name: "Wang", role: "admin", pin: "5678" });
    assert.equal(created.operator.role, "admin");
    assert.equal(created.operator.name, "Wang");
    assert.equal(created.operator.hasPin, true);
    assert.equal(typeof created.operator.id, "string");
    assert.ok(created.operator.id.length > 0);
    const adminCall = state.calls.filter((call) => call.method === "wechat.operators.create").at(-1);
    assert.ok(!JSON.stringify(adminCall.params).includes("5678"), "the plaintext PIN never leaves Main");
    assert.match(adminCall.params.pinHash, /^[0-9a-f]{64}$/);
    assert.match(adminCall.params.pinSalt, /^[0-9a-f]{32}$/);
    assert.equal(adminCall.params.pinHash, hash("5678", adminCall.params.pinSalt));

    const plain = await create(trustedEvent, { name: "Qian", role: "operator" });
    assert.equal(plain.operator.hasPin, false);
    const plainCall = state.calls.filter((call) => call.method === "wechat.operators.create").at(-1);
    assert.equal(plainCall.params.pinHash, "");
    assert.equal(plainCall.params.pinSalt, "");

    await handlers.get(IPC.invoke.wechatOperatorsLock)(trustedEvent);
    const session = await handlers.get(IPC.invoke.wechatOperatorsVerify)(trustedEvent, {
      operatorId: plain.operator.id,
    });
    assert.equal(session.role, "operator");
    assert.equal(session.name, "Qian");
    const operatorAudit = state.audits.filter((row) => row.kind === "operator").at(-1);
    assert.equal(operatorAudit.reasonCode, "create");
    assert.equal(operatorAudit.operatorId, "op1", "the acting admin is audited");
  });
});

test("update requires admin and forwards only allowlisted fields", async () => {
  await withRegistered({}, async ({ handlers, state, trustedEvent }) => {
    const update = handlers.get(IPC.invoke.wechatOperatorsUpdate);
    await rejectsCode(update(trustedEvent, { id: "op2", name: "Zhao Wei" }), "WECHAT_AUTH_REQUIRED");
    await handlers.get(IPC.invoke.wechatOperatorsVerify)(trustedEvent, { operatorId: "op2" });
    await rejectsCode(update(trustedEvent, { id: "op2", name: "Zhao Wei" }), "WECHAT_FORBIDDEN");
    await handlers.get(IPC.invoke.wechatOperatorsLock)(trustedEvent);
    await handlers.get(IPC.invoke.wechatOperatorsVerify)(trustedEvent, { operatorId: "op1", pin: "1234" });
    await handlers.get(IPC.invoke.wechatOperatorsAdminUnlock)(trustedEvent, { pin: "1234" });
    await rejectsCode(update(trustedEvent, { id: "op2" }), "INVALID_PARAMS");
    await rejectsCode(update(trustedEvent, { id: "op2", role: "owner" }), "INVALID_PARAMS");
    await rejectsCode(update(trustedEvent, { id: "op2", name: "Zhao", pin: "9999" }), "INVALID_PARAMS");
    await rejectsCode(update(trustedEvent, { id: "op2", disabled: "yes" }), "INVALID_PARAMS");

    const updated = await update(trustedEvent, { id: "op2", name: "Zhao Wei", disabled: false });
    assert.equal(updated.operator.name, "Zhao Wei");
    const call = state.calls.filter((entry) => entry.method === "wechat.operators.update").at(-1);
    assert.deepEqual(call.params, { id: "op2", name: "Zhao Wei", disabled: false });
    const audit = state.audits.filter((row) => row.kind === "operator").at(-1);
    assert.equal(audit.reasonCode, "update");
    assert.equal(audit.operatorId, "op1");
  });
});

test("promoting a PIN-less operator needs a PIN, and the new admin can unlock", async () => {
  await withRegistered({}, async ({ handlers, state, trustedEvent }) => {
    await handlers.get(IPC.invoke.wechatOperatorsVerify)(trustedEvent, { operatorId: "op1", pin: "1234" });
    await handlers.get(IPC.invoke.wechatOperatorsAdminUnlock)(trustedEvent, { pin: "1234" });
    const update = handlers.get(IPC.invoke.wechatOperatorsUpdate);
    const updateCalls = () => state.calls.filter((call) => call.method === "wechat.operators.update");

    // An update granting admin may never leave the row without a PIN hash:
    // the PIN-less promotion is refused in Main before the host is asked.
    await rejectsCode(update(trustedEvent, { id: "op2", role: "admin" }), "INVALID_PARAMS");
    assert.equal(updateCalls().length, 0, "the host never sees an admin update without a hash");
    assert.equal(state.operators.get("op2").role, "operator");

    // The fresh PIN must satisfy the same 4-character floor as create.
    await rejectsCode(update(trustedEvent, { id: "op2", role: "admin", pin: "12" }), "INVALID_PARAMS");
    assert.equal(updateCalls().length, 0);

    // Promoting with a PIN hashes it in Main and forwards only the pair.
    const promoted = await update(trustedEvent, { id: "op2", role: "admin", pin: "5678" });
    assert.equal(promoted.operator.role, "admin");
    assert.equal(promoted.operator.hasPin, true);
    const call = updateCalls().at(-1);
    assert.deepEqual(Object.keys(call.params).sort(), ["id", "pinHash", "pinSalt", "role"]);
    assert.ok(!JSON.stringify(call.params).includes("5678"), "the plaintext PIN never leaves Main");
    assert.match(call.params.pinHash, /^[0-9a-f]{64}$/);
    assert.match(call.params.pinSalt, /^[0-9a-f]{32}$/);
    assert.equal(call.params.pinHash, hash("5678", call.params.pinSalt));

    // The promoted administrator verifies and unlocks with the new PIN.
    await handlers.get(IPC.invoke.wechatOperatorsLock)(trustedEvent);
    const session = await handlers.get(IPC.invoke.wechatOperatorsVerify)(trustedEvent, {
      operatorId: "op2",
      pin: "5678",
    });
    assert.equal(session.role, "admin");
    assert.equal(session.adminUnlocked, false);
    assert.equal(
      (await handlers.get(IPC.invoke.wechatOperatorsAdminUnlock)(trustedEvent, { pin: "5678" })).adminUnlocked,
      true,
    );
  });
});

test("renames and demotions need no PIN; a stray PIN is refused", async () => {
  await withRegistered({}, async ({ handlers, state, trustedEvent }) => {
    await handlers.get(IPC.invoke.wechatOperatorsVerify)(trustedEvent, { operatorId: "op1", pin: "1234" });
    await handlers.get(IPC.invoke.wechatOperatorsAdminUnlock)(trustedEvent, { pin: "1234" });
    const update = handlers.get(IPC.invoke.wechatOperatorsUpdate);

    // Renaming a PIN-less operator never asks for nor forwards a PIN.
    const renamed = await update(trustedEvent, { id: "op2", name: "Zhao Wei", disabled: false });
    assert.equal(renamed.operator.name, "Zhao Wei");
    const renameCall = state.calls.filter((call) => call.method === "wechat.operators.update").at(-1);
    assert.deepEqual(renameCall.params, { id: "op2", name: "Zhao Wei", disabled: false });

    // A PIN that no promotion consumes is a renderer contract violation, not
    // a silent PIN reset or a dropped secret.
    await rejectsCode(update(trustedEvent, { id: "op2", name: "Zhao", pin: "5678" }), "INVALID_PARAMS");
    await rejectsCode(update(trustedEvent, { id: "op2", role: "operator", pin: "5678" }), "INVALID_PARAMS");
    await rejectsCode(update(trustedEvent, { id: "op1", role: "admin", pin: "1234" }), "INVALID_PARAMS");
    assert.equal(
      state.calls.filter((call) => call.method === "wechat.operators.update").length,
      1,
      "refused PIN updates never reach the host",
    );

    // Promotion keeps the hash on file; demoting back needs no PIN either.
    await update(trustedEvent, { id: "op2", role: "admin", pin: "5678" });
    const demoted = await update(trustedEvent, { id: "op2", role: "operator" });
    assert.equal(demoted.operator.role, "operator");
    assert.equal(demoted.operator.hasPin, true, "demotion keeps the stored hash");
  });
});

test("cross-operator audit reads require an unlocked admin window", async () => {
  await withRegistered({}, async ({ handlers, state, trustedEvent }) => {
    const auditList = handlers.get(IPC.invoke.wechatAuditList);
    // An administrator whose window is locked is not an admin for reads that
    // span operators: another operator's ledger and the full ledger are both
    // refused before the host is asked.
    await handlers.get(IPC.invoke.wechatOperatorsVerify)(trustedEvent, { operatorId: "op1", pin: "1234" });
    await rejectsCode(auditList(trustedEvent, { operatorId: "op2", limit: 10 }), "WECHAT_AUTH_REQUIRED");
    await rejectsCode(auditList(trustedEvent, {}), "WECHAT_AUTH_REQUIRED");
    assert.equal(state.calls.filter((call) => call.method === "wechat.audit.list").length, 0);

    // The admin's own rows are readable without the admin window, exactly
    // like an operator's.
    const own = await auditList(trustedEvent, { operatorId: "op1", limit: 10 });
    const ownCall = state.calls.filter((call) => call.method === "wechat.audit.list").at(-1);
    assert.deepEqual(ownCall.params, { operatorId: "op1", limit: 10 });
    assert.ok(own.rows.every((row) => row.operatorId === "op1"));

    // Unlocking opens the cross-operator ledger and the unfiltered one.
    await handlers.get(IPC.invoke.wechatOperatorsAdminUnlock)(trustedEvent, { pin: "1234" });
    await auditList(trustedEvent, { operatorId: "op2", limit: 10 });
    const crossCall = state.calls.filter((call) => call.method === "wechat.audit.list").at(-1);
    assert.deepEqual(crossCall.params, { operatorId: "op2", limit: 10 });
    await auditList(trustedEvent, {});
    const allCall = state.calls.filter((call) => call.method === "wechat.audit.list").at(-1);
    assert.deepEqual(allCall.params, {}, "an unfiltered read forwards no operator filter");
  });
});

test("touch and lock are session-guarded; lock validates its reason", async () => {
  await withRegistered({}, async ({ handlers, state, trustedEvent, advance }) => {
    await rejectsCode(handlers.get(IPC.invoke.wechatOperatorsTouch)(trustedEvent), "WECHAT_AUTH_REQUIRED");
    await handlers.get(IPC.invoke.wechatOperatorsVerify)(trustedEvent, { operatorId: "op2" });
    advance(60_000);
    const touched = await handlers.get(IPC.invoke.wechatOperatorsTouch)(trustedEvent);
    assert.equal(touched.expiresAt, 61_000 + IDLE_MS);
    const lock = handlers.get(IPC.invoke.wechatOperatorsLock);
    await rejectsCode(lock(trustedEvent, { reason: "lunch" }), "INVALID_PARAMS");
    await rejectsCode(lock(trustedEvent, { reason: 7 }), "INVALID_PARAMS");
    const locked = await lock(trustedEvent, { reason: "quit" });
    assert.equal(locked, null);
    assert.deepEqual(state.closedShifts.at(-1), { at: 61_000, reason: "quit" });
    await rejectsCode(handlers.get(IPC.invoke.wechatOperatorsTouch)(trustedEvent), "WECHAT_AUTH_REQUIRED");
  });
});

test("an operator reads only their own audit rows; an admin may filter", async () => {
  await withRegistered({}, async ({ handlers, state, trustedEvent }) => {
    await rejectsCode(handlers.get(IPC.invoke.wechatAuditList)(trustedEvent, {}), "WECHAT_AUTH_REQUIRED");
    await handlers.get(IPC.invoke.wechatOperatorsVerify)(trustedEvent, { operatorId: "op2" });
    const own = await handlers.get(IPC.invoke.wechatAuditList)(trustedEvent, { operatorId: "op1", limit: 2000 });
    const ownCall = state.calls.filter((entry) => entry.method === "wechat.audit.list").at(-1);
    assert.deepEqual(ownCall.params, { operatorId: "op2", limit: 500 }, "the operator filter is forced in Main");
    assert.ok(own.rows.length > 0);
    assert.ok(own.rows.every((row) => row.operatorId === "op2"));

    await handlers.get(IPC.invoke.wechatOperatorsLock)(trustedEvent);
    await handlers.get(IPC.invoke.wechatOperatorsVerify)(trustedEvent, { operatorId: "op1", pin: "1234" });
    await rejectsCode(
      handlers.get(IPC.invoke.wechatAuditList)(trustedEvent, { operatorId: "op2", limit: 10 }),
      "WECHAT_AUTH_REQUIRED",
    );
    await handlers.get(IPC.invoke.wechatOperatorsAdminUnlock)(trustedEvent, { pin: "1234" });
    await handlers.get(IPC.invoke.wechatAuditList)(trustedEvent, { operatorId: "op2", limit: 10 });
    const adminCall = state.calls.filter((entry) => entry.method === "wechat.audit.list").at(-1);
    assert.deepEqual(adminCall.params, { operatorId: "op2", limit: 10 });
    await rejectsCode(handlers.get(IPC.invoke.wechatAuditList)(trustedEvent, { limit: "ten" }), "INVALID_PARAMS");
    await rejectsCode(handlers.get(IPC.invoke.wechatAuditList)(trustedEvent, { operatorId: 5 }), "INVALID_PARAMS");
  });
});

test("an unavailable host fails every channel closed", async () => {
  await withRegistered({ host: null }, async ({ handlers, state, trustedEvent }) => {
    await rejectsCode(handlers.get(IPC.invoke.wechatOperatorsList)(trustedEvent), "WECHAT_RESTARTING");
    await rejectsCode(
      handlers.get(IPC.invoke.wechatOperatorsVerify)(trustedEvent, { operatorId: "op1", pin: "1234" }),
      "WECHAT_RESTARTING",
    );
    assert.equal(state.calls.length, 0);
  });
});

// ---------------------------------------------------------------- source --

test("the source keeps PINs hashed, compares constant-time, and pins methods", async () => {
  const sessionSource = await readFile(
    new URL("../electron/main/wechat-operator-session.ts", import.meta.url),
    "utf8",
  );
  const ipcSource = await readFile(
    new URL("../electron/main/ipc/wechat-operators-ipc.ts", import.meta.url),
    "utf8",
  );
  assert.match(sessionSource, /scryptSync\(pin, salt, 32, \{ N: 16384, r: 8, p: 1 \}\)/);
  assert.match(sessionSource, /timingSafeEqual/);
  assert.match(sessionSource, /10 \* 60 \* 1000/);
  assert.match(sessionSource, /5 \* 60 \* 1000/);
  assert.doesNotMatch(sessionSource, /console\.(log|info|warn|error|debug)/, "the session manager never logs");
  assert.match(ipcSource, /assertMainWindowSender/);
  assert.match(ipcSource, /requireAdmin/);
  assert.match(ipcSource, /requireSession/);
  assert.doesNotMatch(ipcSource, /\.\.\.\s*\(?\s*params\b/, "renderer params are never forwarded wholesale");
  for (const method of ["wechat.operators.create", "wechat.operators.update", "wechat.audit.list"]) {
    assert.ok(
      ipcSource.includes(`"${method}"`) || sessionSource.includes(`"${method}"`),
      `${method} is pinned in Main`,
    );
  }
});
