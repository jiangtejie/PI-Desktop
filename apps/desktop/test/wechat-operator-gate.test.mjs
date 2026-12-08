/**
 * Team-console operator gate (Phase A).
 *
 * `OperatorGateView` is the SSR seam for the boot/shift overlay: one status
 * (`loading` / `setup` / `select` / `locked`), the operator directory, and
 * intent callbacks. Server rendering runs no handlers and no effects, so the
 * shift/activity/timer wiring is exercised on the store factory with a fake
 * IPC api and pinned at the source for the React effects, the same way the
 * neighboring workbench surfaces pin their event wiring.
 *
 * The store tests drive `createWechatOperatorStore` directly: directory read,
 * PIN verification (a rejected PIN keeps the gate and records only the stable
 * code), shift lock, touch extension, idle expiry, operator creation, and the
 * admin unlock window. Storage assertions prove only the operator id is kept —
 * never a PIN.
 *
 * Only synthetic operator names are used; no account data, keys, or real
 * message bodies.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { catalogs } from "@pi-desktop/i18n";
import { createServer } from "vite";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

const adminOperator = {
  id: "op-admin",
  name: "Li Wei",
  role: "admin",
  disabled: false,
  hasPin: true,
};

const deskOperator = {
  id: "op-desk",
  name: "Wang Fang",
  role: "operator",
  disabled: false,
  hasPin: false,
};

const disabledOperator = {
  id: "op-off",
  name: "Zhao Min",
  role: "operator",
  disabled: true,
  hasPin: false,
};

const activeSession = {
  operatorId: "op-admin",
  name: "Li Wei",
  role: "admin",
  adminUnlocked: false,
  // Far future: the fixture is active unless a test overrides the deadline.
  expiresAt: 9_000_000_000_000,
};

async function withOperatorModules(run) {
  const server = await createServer({
    root: ROOT,
    configFile: false,
    logLevel: "silent",
    server: { middlewareMode: true, hmr: false, ws: false },
    esbuild: { jsx: "automatic" },
    appType: "custom",
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  try {
    const gate = await server.ssrLoadModule("/src/features/operators/OperatorGate.tsx");
    const cover = await server.ssrLoadModule(
      "/src/features/operators/OperatorGateCover.tsx",
    );
    const storeModule = await server.ssrLoadModule(
      "/src/features/operators/use-wechat-operator.ts",
    );
    const i18n = createInstance();
    await i18n.init({
      lng: "en",
      resources: { en: { translation: catalogs.en } },
      interpolation: { escapeValue: false },
    });
    const renderGate = (props = {}) =>
      renderToStaticMarkup(
        createElement(
          I18nextProvider,
          { i18n },
          createElement(gate.OperatorGateView, {
            status: "select",
            operators: [adminOperator, deskOperator],
            lastOperatorId: null,
            error: null,
            busy: false,
            onRetry: () => undefined,
            onCreate: () => undefined,
            onVerify: () => undefined,
            ...props,
          }),
        ),
      );
    const renderCover = (props = {}) =>
      renderToStaticMarkup(
        createElement(
          cover.OperatorGateCover,
          { status: "locked", className: "app-chat-shell", ...props },
          createElement("button", { type: "button", "data-covered": "composer" }, "Send"),
        ),
      );
    return await run({ gate, cover, storeModule, renderGate, renderCover });
  } finally {
    await server.close();
  }
}

/** A storage double that records what the store keeps on this workstation. */
function memoryStorage() {
  const values = new Map();
  return {
    values,
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => {
      values.set(key, String(value));
    },
  };
}

/** The fake Main surface; each call is recorded with its exact wire params. */
function makeApi(overrides = {}) {
  const calls = [];
  const api = {
    calls,
    list: async () => {
      calls.push(["list"]);
      return { operators: [adminOperator, deskOperator], session: null };
    },
    verify: async (input) => {
      calls.push(["verify", input]);
      return { ...activeSession, operatorId: input.operatorId };
    },
    touch: async () => {
      calls.push(["touch"]);
      return { ...activeSession, expiresAt: 2_000_000 };
    },
    lock: async (input) => {
      calls.push(["lock", input ?? {}]);
      return null;
    },
    create: async (input) => {
      calls.push(["create", input]);
      return {
        operator: {
          id: "op-new",
          name: input.name,
          role: input.role,
          disabled: false,
          hasPin: false,
        },
      };
    },
    update: async (input) => {
      calls.push(["update", input]);
      return { operator: { ...deskOperator, ...input } };
    },
    adminUnlock: async (input) => {
      calls.push(["adminUnlock", input]);
      return { ...activeSession, adminUnlocked: true };
    },
    ...overrides,
  };
  return api;
}

test("the setup state creates the first administrator", async () => {
  await withOperatorModules(({ renderGate, storeModule }) => {
    const html = renderGate({ status: "setup", operators: [], lastOperatorId: null });
    assert.match(html, /Create the first administrator/);
    assert.match(html, /This account manages auto-reply policy and operators\./);
    // Name, PIN and confirm: the first administrator is created with a PIN.
    assert.equal((html.match(/<input[^>]*type="password"/g) ?? []).length, 2);
    assert.match(html, /aria-label="Name"|>Name</);
    assert.match(html, /Confirm PIN/);
    // An empty form cannot submit: the gate stays until the account is valid.
    const submit = html.match(/<button[^>]*>Start shift<\/button>/);
    assert.ok(submit, "the setup form offers the shift start");
    assert.match(submit[0], /disabled=""/);

    // The validity rule the disabled state reads is exported and exact.
    const { firstAdminReady } = storeModule;
    assert.equal(firstAdminReady({ name: "", pin: "4821", confirmPin: "4821" }), false);
    assert.equal(firstAdminReady({ name: "Li Wei", pin: "48", confirmPin: "48" }), false);
    assert.equal(firstAdminReady({ name: "Li Wei", pin: "4821", confirmPin: "4822" }), false);
    assert.equal(firstAdminReady({ name: "   ", pin: "4821", confirmPin: "4821" }), false);
    assert.equal(firstAdminReady({ name: "Li Wei", pin: "4821", confirmPin: "4821" }), true);
  });
});

test("the select state lists operators and asks for a PIN only when needed", async () => {
  await withOperatorModules(({ renderGate }) => {
    // The PIN-less operator is preselected: no PIN field exists at all.
    const open = renderGate({ status: "select", lastOperatorId: deskOperator.id });
    assert.match(open, /Who is on shift\?/);
    assert.match(open, /The service desk shares one workstation\./);
    assert.match(open, /Li Wei/);
    assert.match(open, /Wang Fang/);
    assert.doesNotMatch(open, /type="password"/);
    assert.match(open, /<button[^>]*>Start shift<\/button>/);

    // The PIN-carrying operator asks for it; a disabled row is not selectable.
    const withPin = renderGate({
      status: "select",
      lastOperatorId: adminOperator.id,
      operators: [adminOperator, deskOperator, disabledOperator],
    });
    assert.equal((withPin.match(/<input[^>]*type="password"/g) ?? []).length, 1);
    assert.match(withPin, /aria-label="PIN"/);
    assert.match(withPin, /<button[^>]*aria-pressed="true"[^>]*>[\s\S]*?Li Wei/, "the last operator is preselected");
    assert.match(withPin, /Zhao Min/);
    assert.match(withPin, /Disabled/);
    assert.match(withPin, /data-operator-disabled|disabled=""/);
    const submit = withPin.match(/<button[^>]*>Start shift<\/button>/);
    assert.match(submit[0], /disabled=""/, "a PIN-carrying operator cannot start without a PIN");

    // With no remembered operator the first enabled row is preselected.
    const first = renderGate({
      status: "select",
      lastOperatorId: null,
      operators: [disabledOperator, deskOperator, adminOperator],
    });
    assert.doesNotMatch(first, /type="password"/, "the first enabled row is the PIN-less operator");
  });
});

test("the locked state explains the idle lock and offers re-entry", async () => {
  await withOperatorModules(({ renderGate }) => {
    const html = renderGate({ status: "locked", lastOperatorId: adminOperator.id });
    assert.match(html, /Workstation locked/);
    assert.match(html, /Idle lock returned this workstation to the operator selection\./);
    assert.match(html, /Li Wei/, "the same selection list returns");
    assert.match(html, /Wang Fang/);
    assert.match(html, /<button[^>]*>Switch operator<\/button>/);
    assert.doesNotMatch(html, /Create the first administrator/);
    assert.doesNotMatch(html, /Who is on shift\?/);
  });
});

test("a boot selection and a rail switch show the shift prompt; only an idle expiry shows the lock", async () => {
  await withOperatorModules(async ({ gate, renderGate }) => {
    const { gateViewStatus } = gate;
    assert.equal(gateViewStatus("loading", null), "loading");
    assert.equal(gateViewStatus("setup", null), "setup");
    assert.equal(gateViewStatus("locked", null), "select", "a boot selection is not an idle lock");
    assert.equal(gateViewStatus("locked", "switch"), "select", "a rail switch is not an idle lock");
    assert.equal(gateViewStatus("locked", "idle"), "locked");
    assert.equal(gateViewStatus("active", null), "select");

    // The copy each mapped state renders; the view tests above own the rest.
    const boot = renderGate({ status: "select" });
    assert.match(boot, /Who is on shift\?/);
    assert.doesNotMatch(boot, /Workstation locked/);
    const idle = renderGate({ status: "locked" });
    assert.match(idle, /Workstation locked/);

    const source = await readFile(
      new URL("../src/features/operators/OperatorGate.tsx", import.meta.url),
      "utf8",
    );
    assert.match(
      source,
      /gateViewStatus\(status, lockReason\)/,
      "the container presents the mapped state",
    );
  });
});

test("a failed PIN shows the stable copy and never echoes a PIN or a code", async () => {
  await withOperatorModules(({ renderGate }) => {
    const wrong = renderGate({
      status: "select",
      lastOperatorId: adminOperator.id,
      error: "WECHAT_AUTH_FAILED",
    });
    assert.match(wrong, /role="alert"/);
    assert.match(wrong, /PIN did not match/);
    assert.doesNotMatch(wrong, /WECHAT_AUTH_FAILED/, "the raw code stays out of the UI");

    const ended = renderGate({ status: "select", error: "WECHAT_AUTH_REQUIRED" });
    assert.match(ended, /The shift ended\. Choose an operator to continue\./);

    const unknown = renderGate({ status: "select", error: "WECHAT_RESTARTING" });
    assert.match(unknown, /The workstation did not answer\. Try again\./);
    assert.doesNotMatch(unknown, /WECHAT_RESTARTING/);
  });
});

test("the loading state waits with a retry path", async () => {
  await withOperatorModules(({ renderGate }) => {
    const html = renderGate({ status: "loading", operators: [], lastOperatorId: null });
    assert.match(html, /role="status"/);
    assert.match(html, /Loading…/);
    assert.doesNotMatch(html, /Create the first administrator/);
    const failed = renderGate({
      status: "loading",
      operators: [],
      lastOperatorId: null,
      error: "WECHAT_RESTARTING",
    });
    assert.match(failed, /<button[^>]*>Try again<\/button>/);
  });
});

test("the gate can never be dismissed: no close control, backdrop click or Escape handler", async () => {
  await withOperatorModules(async ({ renderGate }) => {
    const html = renderGate({ status: "select" });
    assert.doesNotMatch(html, /aria-label="Close"/, "no close button");
    const source = await readFile(
      new URL("../src/features/operators/OperatorGate.tsx", import.meta.url),
      "utf8",
    );
    assert.match(source, /useModalDialog\(dialogRef\)/, "the modal traps focus and ignores Escape");
    assert.doesNotMatch(source, /onClose=/, "the gate has no closing path");
    assert.doesNotMatch(source, /role="presentation"[^>]*onClick/, "the backdrop does not dismiss");
    // No PIN value may ever reach a log or a URL.
    assert.doesNotMatch(source, /console\./);
    // App overlays mount into the same root after the gate; the gate must
    // paint above them (40/41) so the startup guide cannot open Settings
    // over an unverified workstation.
    const css = await readFile(
      new URL("../src/styles/private-domain.css", import.meta.url),
      "utf8",
    );
    assert.match(css, /\.operator-gate-overlay \{\s*z-index: 42;/);
    // Full-screen translucent sheet: the modal fills the viewport and the
    // covered shell stays visible through a blurred veil.
    assert.match(
      css,
      /\.operator-gate \{[^}]*width: 100%;[^}]*height: 100%;[^}]*place-items: center;/s,
    );
    assert.match(css, /\.operator-gate-overlay \{[^}]*backdrop-filter: blur\(/s);
    assert.match(
      html,
      /class="operator-gate-content"/,
      "the identity column is the full-screen sheet's content",
    );
    assert.match(html, /operator-gate-kicker/);
  });
});

test("global shortcuts and menu commands refuse to dispatch while the gate is up", async () => {
  await withOperatorModules(async ({ storeModule }) => {
    const { operatorGateUp } = storeModule;
    // One predicate decides coverage: every state but an on-shift operator
    // demands re-entry, including the boot read and both lock reasons.
    assert.equal(operatorGateUp("loading"), true);
    assert.equal(operatorGateUp("setup"), true);
    assert.equal(operatorGateUp("locked"), true);
    assert.equal(operatorGateUp("active"), false, "only an on-shift operator drives the shell");

    const runtime = await readFile(
      new URL("../src/features/app/useAppShellRuntime.tsx", import.meta.url),
      "utf8",
    );
    // The keyboard dispatcher reads the live store at key time — a lock that
    // lands after mount still wins, and no captured copy can go stale.
    const keyHandler = runtime.slice(
      runtime.indexOf("const onKey ="),
      runtime.indexOf('window.addEventListener("keydown", onKey)'),
    );
    assert.ok(keyHandler.length > 0, "the keydown dispatcher exists");
    const guard = keyHandler.indexOf(
      "operatorGateUp(useWechatOperator.getState().status)",
    );
    assert.ok(guard !== -1, "the dispatcher consults the operator store");
    assert.ok(
      guard < keyHandler.indexOf("KEYBOARD_SHORTCUTS.find"),
      "the refusal runs before any shortcut is looked up, prevented, or run",
    );
    // Menu accelerators (Settings, search, new task) reach the same covered
    // surfaces without a renderer keydown, so that path fails closed too.
    const menuDispatch = runtime.slice(
      runtime.indexOf("api.onMenuCommand"),
      runtime.indexOf("}, [runMenuCommand])"),
    );
    assert.match(
      menuDispatch,
      /operatorGateUp\(useWechatOperator\.getState\(\)\.status\)/,
      "menu commands are refused while the gate is up",
    );
  });
});

test("the covered shell is inert while the gate is up and live once a shift starts", async () => {
  await withOperatorModules(async ({ renderCover }) => {
    for (const status of ["loading", "setup", "locked"]) {
      const html = renderCover({ status });
      assert.match(
        html,
        /^<div class="app-chat-shell" inert="">/,
        `${status} keeps the covered shell out of focus and the accessibility tree`,
      );
      assert.match(
        html,
        /data-covered="composer"/,
        "the shell body keeps rendering underneath the gate",
      );
    }

    const active = renderCover({ status: "active" });
    assert.match(active, /^<div class="app-chat-shell">/, "an on-shift operator uses a live shell");
    assert.doesNotMatch(active, /inert/, "the cover clears as soon as the shift starts");
    assert.match(active, /data-covered="composer"/);

    // AppShell mounts the shell inside the cover and keeps the gate outside
    // it; the search spotlight is the one in-tree floating surface, so it is
    // covered through its own attribute instead of the container.
    const appShell = await readFile(
      new URL("../src/features/app/AppShell.tsx", import.meta.url),
      "utf8",
    );
    assert.match(appShell, /<OperatorGateCover\s+status=\{operator\.status\}/);
    const coverClose = appShell.indexOf("</OperatorGateCover>");
    const gateRender = appShell.indexOf("{gateUp ? <OperatorGate /> : null}");
    assert.ok(coverClose !== -1, "the shell body is wrapped in the cover");
    assert.ok(
      gateRender > coverClose,
      "the gate renders outside the inert container it demands re-entry for",
    );
    assert.match(appShell, /<SearchDialog\s+open=\{searchOpen\}\s+inert=\{gateUp\}/);

    const searchDialog = await readFile(
      new URL("../src/components/SearchDialog.tsx", import.meta.url),
      "utf8",
    );
    assert.match(searchDialog, /inert: covered/, "the spotlight accepts the covered flag");
    assert.match(
      searchDialog,
      /className="search-overlay"[\s\S]{0,80}?inert=\{covered \? true : undefined\}/,
      "the covered spotlight stays mounted but cannot take focus",
    );
  });
});

test("the store reads the directory into setup, select and active states", async () => {
  await withOperatorModules(({ storeModule }) => {
    const { createWechatOperatorStore } = storeModule;
    const storage = memoryStorage();

    const setupStore = createWechatOperatorStore({
      api: makeApi({ list: async () => ({ operators: [], session: null }) }),
      storage,
    });
    assert.equal(setupStore.getState().status, "loading");
    return (async () => {
      await setupStore.getState().refresh();
      assert.equal(setupStore.getState().status, "setup");
      assert.deepEqual(setupStore.getState().operators, []);

      const lockedStore = createWechatOperatorStore({ api: makeApi(), storage });
      await lockedStore.getState().refresh();
      assert.equal(lockedStore.getState().status, "locked");
      assert.equal(lockedStore.getState().lockReason, null, "a boot selection is not an idle lock");
      assert.equal(lockedStore.getState().operators.length, 2);

      const activeStore = createWechatOperatorStore({
        api: makeApi({ list: async () => ({ operators: [adminOperator, deskOperator], session: activeSession }) }),
        storage,
      });
      await activeStore.getState().refresh();
      assert.equal(activeStore.getState().status, "active");
      assert.equal(activeStore.getState().session.operatorId, "op-admin");
    })();
  });
});

test("a verified shift starts, persists only the operator id and never the PIN", async () => {
  await withOperatorModules(({ storeModule }) => {
    const { createWechatOperatorStore } = storeModule;
    const storage = memoryStorage();
    const api = makeApi();
    const store = createWechatOperatorStore({ api, storage });
    return (async () => {
      await store.getState().refresh();
      const started = await store.getState().verify(adminOperator.id, "4821");
      assert.equal(started, true);
      assert.equal(store.getState().status, "active");
      assert.equal(store.getState().session.operatorId, "op-admin");
      assert.equal(store.getState().lastOperatorId, "op-admin");
      assert.deepEqual(api.calls.find(([name]) => name === "verify"), [
        "verify",
        { operatorId: "op-admin", pin: "4821" },
      ]);
      // Renderer memory keeps the id; neither storage nor state keeps the PIN.
      assert.deepEqual([...storage.values.values()], ["op-admin"]);
      assert.doesNotMatch(JSON.stringify([...storage.values]), /4821/);
      assert.doesNotMatch(JSON.stringify(store.getState().session), /4821/);
    })();
  });
});

test("a rejected PIN keeps the gate, records the stable code and starts no shift", async () => {
  await withOperatorModules(({ storeModule }) => {
    const { createWechatOperatorStore } = storeModule;
    const rejected = Object.assign(new Error("operator PIN did not match"), {
      errorCode: "WECHAT_AUTH_FAILED",
      code: "WECHAT_AUTH_FAILED",
    });
    const storage = memoryStorage();
    const store = createWechatOperatorStore({
      api: makeApi({
        verify: async (input) => {
          void input;
          throw rejected;
        },
      }),
      storage,
    });
    return (async () => {
      await store.getState().refresh();
      const started = await store.getState().verify(adminOperator.id, "0000");
      assert.equal(started, false);
      assert.equal(store.getState().status, "locked");
      assert.equal(store.getState().session, null);
      assert.equal(store.getState().error, "WECHAT_AUTH_FAILED");
      assert.equal(storage.values.size, 0, "a failed verification stores nothing");
    })();
  });
});

test("the shift lock returns the gate to the selection and tells Main why", async () => {
  await withOperatorModules(({ storeModule }) => {
    const { createWechatOperatorStore } = storeModule;
    const api = makeApi();
    const store = createWechatOperatorStore({ api, storage: memoryStorage() });
    return (async () => {
      await store.getState().refresh();
      await store.getState().verify(adminOperator.id, "4821");
      assert.equal(store.getState().status, "active");
      await store.getState().lock("switch");
      assert.equal(store.getState().status, "locked");
      assert.equal(store.getState().session, null);
      assert.equal(store.getState().lockReason, "switch");
      assert.deepEqual(api.calls.find(([name]) => name === "lock"), ["lock", { reason: "switch" }]);
    })();
  });
});

test("activity extends the idle window through Main and only while on shift", async () => {
  await withOperatorModules(({ storeModule }) => {
    const { createWechatOperatorStore } = storeModule;
    const api = makeApi();
    const store = createWechatOperatorStore({ api, storage: memoryStorage() });
    return (async () => {
      await store.getState().touch();
      assert.equal(api.calls.filter(([name]) => name === "touch").length, 0, "no shift, no touch");
      await store.getState().refresh();
      await store.getState().verify(deskOperator.id);
      await store.getState().touch();
      assert.equal(store.getState().session.expiresAt, 2_000_000);
      assert.deepEqual(api.calls.find(([name]) => name === "touch"), ["touch"]);
    })();
  });
});

test("an expired session turns the gate into the idle-lock state and closes the shift", async () => {
  await withOperatorModules(({ storeModule }) => {
    const { createWechatOperatorStore, sessionExpired } = storeModule;
    assert.equal(sessionExpired(null, 10), false);
    assert.equal(sessionExpired({ expiresAt: 10 }, 9), false);
    assert.equal(sessionExpired({ expiresAt: 10 }, 10), true);

    const api = makeApi({
      list: async () => ({
        operators: [adminOperator, deskOperator],
        session: { ...activeSession, expiresAt: 500 },
      }),
    });
    const store = createWechatOperatorStore({
      api,
      storage: memoryStorage(),
      now: () => 1_000,
    });
    return (async () => {
      await store.getState().refresh();
      assert.equal(store.getState().status, "locked");
      assert.equal(store.getState().session, null);
      assert.equal(store.getState().lockReason, "idle");
      assert.deepEqual(api.calls.find(([name]) => name === "lock"), ["lock", { reason: "idle" }]);
    })();
  });
});

test("creating the first administrator forwards the request and lands in the selection", async () => {
  await withOperatorModules(({ storeModule }) => {
    const { createWechatOperatorStore } = storeModule;
    const api = makeApi({ list: async () => ({ operators: [], session: null }) });
    const store = createWechatOperatorStore({ api, storage: memoryStorage() });
    return (async () => {
      await store.getState().refresh();
      assert.equal(store.getState().status, "setup");
      const created = await store.getState().create({
        name: "Li Wei",
        role: "admin",
        pin: "4821",
      });
      assert.equal(created.id, "op-new");
      assert.deepEqual(api.calls.find(([name]) => name === "create"), [
        "create",
        { name: "Li Wei", role: "admin", pin: "4821" },
      ]);
      assert.equal(store.getState().operators.length, 1);
      assert.equal(store.getState().status, "locked", "a created operator turns setup into selection");
    })();
  });
});

test("the admin unlock window is opened through Main and a wrong PIN stays observable", async () => {
  await withOperatorModules(({ storeModule }) => {
    const { createWechatOperatorStore } = storeModule;
    const store = createWechatOperatorStore({ api: makeApi(), storage: memoryStorage() });
    return (async () => {
      await store.getState().refresh();
      await store.getState().verify(adminOperator.id, "4821");
      const unlocked = await store.getState().adminUnlock("4821");
      assert.equal(unlocked, true);
      assert.equal(store.getState().session.adminUnlocked, true);

      const failing = createWechatOperatorStore({
        api: makeApi({
          list: async () => ({ operators: [adminOperator], session: activeSession }),
          adminUnlock: async () => {
            throw Object.assign(new Error("no"), { errorCode: "WECHAT_AUTH_FAILED" });
          },
        }),
        storage: memoryStorage(),
      });
      await failing.getState().refresh();
      const rejected = await failing.getState().adminUnlock("0000");
      assert.equal(rejected, false);
      assert.equal(failing.getState().error, "WECHAT_AUTH_FAILED");
      assert.equal(failing.getState().session.adminUnlocked, false);
    })();
  });
});

test("a lapsed admin window re-reads the session so the unlock prompt returns", async () => {
  await withOperatorModules(({ storeModule }) => {
    const { createWechatOperatorStore } = storeModule;
    const unlockedSession = { ...activeSession, adminUnlocked: true };
    let listCalls = 0;
    const api = makeApi({
      list: async () => {
        listCalls += 1;
        return {
          operators: [adminOperator, deskOperator],
          // The first read is the unlocked page; the resync sees the window
          // closed, exactly what Main reports after a refused admin action.
          session: listCalls === 1 ? unlockedSession : activeSession,
        };
      },
      update: async () => {
        throw Object.assign(new Error("enter the admin PIN"), {
          errorCode: "WECHAT_AUTH_REQUIRED",
        });
      },
      adminUnlock: async () => {
        throw Object.assign(new Error("no operator is on shift"), {
          errorCode: "WECHAT_AUTH_REQUIRED",
        });
      },
    });
    const store = createWechatOperatorStore({ api, storage: memoryStorage() });
    return (async () => {
      await store.getState().refresh();
      assert.equal(store.getState().session.adminUnlocked, true);

      const updated = await store.getState().update({ id: deskOperator.id, disabled: true });
      assert.equal(updated, false);
      assert.equal(listCalls, 2, "a refused admin action re-reads the session");
      assert.equal(store.getState().status, "active", "the shift itself is still open");
      assert.equal(store.getState().session.adminUnlocked, false);
      assert.equal(store.getState().error, null, "the unlock prompt replaces the raw failure");

      // An expired shift surfaces the gate instead of a stale session.
      const expired = createWechatOperatorStore({
        api: makeApi({
          list: async () => ({ operators: [adminOperator], session: activeSession }),
          adminUnlock: async () => {
            throw Object.assign(new Error("no operator is on shift"), {
              errorCode: "WECHAT_AUTH_REQUIRED",
            });
          },
        }),
        storage: memoryStorage(),
      });
      await expired.getState().refresh();
      const unlocked = await expired.getState().adminUnlock("4821");
      assert.equal(unlocked, false);
      assert.equal(expired.getState().status, "locked");
      assert.equal(expired.getState().session, null);
      assert.equal(expired.getState().lockReason, "idle");
    })();
  });
});

test("operator initials are stable for latin and CJK names", async () => {
  await withOperatorModules(({ storeModule }) => {
    const { operatorInitials } = storeModule;
    assert.equal(operatorInitials("Li Wei"), "LW");
    assert.equal(operatorInitials("  Wang   Fang "), "WF");
    assert.equal(operatorInitials("Madonna"), "MA");
    assert.equal(operatorInitials("李雷"), "李雷");
    assert.equal(operatorInitials(""), "?");
  });
});

test("AppShell renders the gate over the shell and the store owns activity and expiry", async () => {
  const appShell = await readFile(
    new URL("../src/features/app/AppShell.tsx", import.meta.url),
    "utf8",
  );
  assert.match(appShell, /import \{ OperatorGate \} from "\.\.\/operators\/OperatorGate"/);
  assert.match(
    appShell,
    /const gateUp = operatorGateUp\(operator\.status\);/,
    "one predicate decides whether the workstation is covered",
  );
  assert.match(
    appShell,
    /\{gateUp \? <OperatorGate \/> : null\}/,
    "the gate overlays the shell while no operator is on shift",
  );
  assert.match(
    appShell,
    /<\/OperatorGateCover>[\s\S]{0,200}?\{gateUp \? <OperatorGate \/> : null\}/,
    "the gate sits above the shell with the overlay host; startup keeps running below",
  );

  const store = await readFile(
    new URL("../src/features/operators/use-wechat-operator.ts", import.meta.url),
    "utf8",
  );
  assert.match(store, /TOUCH_INTERVAL_MS = 60_000/, "activity touches Main at most once a minute");
  assert.match(store, /window\.addEventListener\("pointerdown"/);
  assert.match(store, /window\.addEventListener\("keydown"/);
  assert.match(store, /session\.expiresAt/, "the local timer reads Main's idle deadline");
  assert.match(
    store,
    /setTimeout\([\s\S]{0,400}lock\("idle"\)/,
    "the local timer locks the workstation when the deadline passes",
  );
});
