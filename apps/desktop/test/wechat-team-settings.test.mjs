/**
 * Settings -> Team & permissions (Phase A).
 *
 * `TeamSettingsView` is the SSR seam for the operator directory: one session
 * snapshot plus the directory and the intent callbacks, so the locked-admin
 * gate, the role/disable controls, the add dialog, the promotion PIN prompt,
 * and the read-only idle-lock row all render from props with the real English
 * catalog. Server rendering runs no handlers, so the admin gating rule is
 * exercised on the exported validity helpers and pinned at the source for the
 * wiring.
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

const offOperator = {
  id: "op-off",
  name: "Zhao Min",
  role: "operator",
  disabled: true,
  hasPin: false,
};

const adminSession = {
  operatorId: "op-admin",
  name: "Li Wei",
  role: "admin",
  adminUnlocked: true,
  expiresAt: 1_000_000,
};

const lockedAdminSession = { ...adminSession, adminUnlocked: false };

async function withTeamModules(run) {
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
    const team = await server.ssrLoadModule(
      "/src/features/settings/team/TeamSettingsPage.tsx",
    );
    const nav = await server.ssrLoadModule(
      "/src/features/wechat/shell/PrivateDomainNav.tsx",
    );
    const i18n = createInstance();
    await i18n.init({
      lng: "en",
      resources: { en: { translation: catalogs.en } },
      interpolation: { escapeValue: false },
    });
    const renderView = (props = {}) =>
      renderToStaticMarkup(
        createElement(
          I18nextProvider,
          { i18n },
          createElement(team.TeamSettingsView, {
            session: adminSession,
            operators: [adminOperator, deskOperator, offOperator],
            busy: false,
            error: null,
            onAdminUnlock: () => undefined,
            onCreate: () => undefined,
            onUpdate: () => undefined,
            ...props,
          }),
        ),
      );
    const renderNav = (props) =>
      renderToStaticMarkup(
        createElement(
          I18nextProvider,
          { i18n },
          createElement(nav.PrivateDomainNav, {
            page: "conversations",
            onNavigate: () => undefined,
            onOpenSettings: () => undefined,
            ...props,
          }),
        ),
      );
    return await run({ team, renderView, renderNav, i18n });
  } finally {
    await server.close();
  }
}

/**
 * Server rendering runs no effects: the dialogs never reach the real overlay
 * root, and the rail's BrandLogo only reads `document.documentElement.dataset`
 * — so the nav render gets a two-field shim and the dialog renders get none
 * (a stubbed document would send `portalOverlay` into `createPortal`).
 */
const previousDocument = globalThis.document;
function withDocumentShim(run) {
  globalThis.document = { documentElement: { dataset: {} } };
  try {
    return run();
  } finally {
    globalThis.document = previousDocument;
  }
}

test("the operator list names every operator with role and disabled state", async () => {
  await withTeamModules(({ renderView }) => {
    const html = renderView();
    assert.match(html, /Operators/);
    assert.match(html, /Li Wei/);
    assert.match(html, /Wang Fang/);
    assert.match(html, /Zhao Min/);
    // Role badges and the disabled state are visible, not only in a tooltip.
    assert.match(html, /class="badge[^"]*"[^>]*>Administrator</);
    assert.match(html, /class="badge[^"]*"[^>]*>Operator</);
    assert.match(html, /class="badge[^"]*"[^>]*>Disabled</);
    // Role and disable controls exist per operator, with the shared select.
    assert.match(html, /aria-haspopup="listbox"[^>]*aria-label="Role"/);
    assert.match(html, /<button[^>]*>Disable<\/button>/);
    assert.match(html, /<button[^>]*>Enable<\/button>/);
    // The page action is the add dialog entry point.
    assert.match(html, /<button[^>]*>Add operator<\/button>/);
    assert.doesNotMatch(html, /<button[^>]*disabled[^>]*>Add operator<\/button>/);
  });
});

test("the idle-lock row is read-only and states the enforced defaults", async () => {
  await withTeamModules(({ renderView }) => {
    const html = renderView();
    assert.match(html, /Lock the workstation after/);
    assert.match(html, /Operators 10 minutes · unlocked admins 5 minutes/);
    // Read-only: no control for the value while Phase A enforces constants.
    assert.doesNotMatch(html, /role="switch"/);
    assert.doesNotMatch(html, /<input[^>]*type="number"/);
    assert.match(html, /A forgotten admin PIN can only be reset with OS-level access to this machine\./);
  });
});

test("admin controls stay disabled until the admin PIN unlocks them", async () => {
  await withTeamModules(({ renderView }) => {
    const html = renderView({ session: lockedAdminSession });
    // The unlock prompt is present and explains what it gates.
    assert.match(html, /Administrator actions are locked/);
    assert.match(html, /Enter this administrator&#x27;s PIN to manage operators\./);
    assert.match(html, /aria-label="PIN"/);
    const unlock = html.match(/<button[^>]*>Unlock<\/button>/);
    assert.ok(unlock, "the unlock action exists");
    assert.match(unlock[0], /disabled=""/, "an empty PIN cannot unlock");

    // Every management control is truly disabled, not just styled.
    const add = html.match(/<button[^>]*>Add operator<\/button>/);
    assert.match(add[0], /disabled=""/);
    const roleTriggers = html.match(/<button[^>]*aria-haspopup="listbox"[^>]*aria-label="Role"[^>]*>/g) ?? [];
    assert.ok(roleTriggers.length > 0, "role controls render");
    for (const trigger of roleTriggers) {
      assert.match(trigger, /disabled=""/, "role controls are disabled while locked");
    }
    const disableActions = html.match(/<button[^>]*>Disable<\/button>/g) ?? [];
    assert.ok(disableActions.length > 0, "the disable actions stay visible");
    for (const action of disableActions) {
      assert.match(action, /disabled=""/, "disable actions are disabled while locked");
    }
  });
});

test("switching to a management action from a non-admin session is refused in the copy", async () => {
  await withTeamModules(({ renderView }) => {
    const html = renderView({
      session: { ...adminSession, operatorId: "op-desk", name: "Wang Fang", role: "operator" },
    });
    assert.match(html, /This action needs an administrator\./);
    assert.doesNotMatch(html, /<button[^>]*>Unlock<\/button>/, "an operator has no admin PIN to enter");
    const add = html.match(/<button[^>]*>Add operator<\/button>/);
    assert.match(add[0], /disabled=""/);
  });
});

test("adding an administrator requires a PIN; adding an operator may omit it", async () => {
  await withTeamModules(({ team, i18n }) => {
    const { addOperatorReady, AddOperatorDialog } = team;
    assert.equal(addOperatorReady({ name: "Li Wei", role: "operator", pin: "" }), true);
    assert.equal(addOperatorReady({ name: "Li Wei", role: "operator", pin: "42" }), false);
    assert.equal(addOperatorReady({ name: "Li Wei", role: "admin", pin: "" }), false);
    assert.equal(addOperatorReady({ name: "Li Wei", role: "admin", pin: "421" }), false);
    assert.equal(addOperatorReady({ name: "Li Wei", role: "admin", pin: "4821" }), true);
    assert.equal(addOperatorReady({ name: "   ", role: "operator", pin: "" }), false);

    const html = renderToStaticMarkup(
      createElement(
        I18nextProvider,
        { i18n },
        createElement(AddOperatorDialog, {
          busy: false,
          error: null,
          onCancel: () => undefined,
          onCreate: () => undefined,
        }),
      ),
    );
    assert.match(html, /role="dialog"/);
    assert.match(html, /aria-modal="true"/);
    assert.match(html, /aria-label="Name"/);
    assert.match(html, /aria-label="Role"/);
    assert.match(html, /aria-label="PIN"/);
    assert.match(html, /type="password"/);
    const submit = html.match(/<button[^>]*>Add operator<\/button>/);
    assert.ok(submit, "the dialog submits through the shared dialog copy");
    assert.match(submit[0], /disabled=""/, "an empty name cannot submit");
  });
});

test("promotion to administrator prompts for a PIN and forwards it through update", async () => {
  await withTeamModules(async ({ team, i18n }) => {
    const { promotionNeedsPin, pinReady, PromoteAdminDialog } = team;
    assert.equal(promotionNeedsPin({ role: "operator", hasPin: false }, "admin"), true);
    assert.equal(promotionNeedsPin({ role: "operator", hasPin: true }, "admin"), false);
    assert.equal(promotionNeedsPin({ role: "admin", hasPin: true }, "admin"), false);
    assert.equal(promotionNeedsPin({ role: "operator", hasPin: false }, "operator"), false);
    assert.equal(pinReady("421"), false);
    assert.equal(pinReady("4821"), true);

    const html = renderToStaticMarkup(
      createElement(
        I18nextProvider,
        { i18n },
        createElement(PromoteAdminDialog, {
          target: deskOperator,
          busy: false,
          error: null,
          onCancel: () => undefined,
          onSubmit: () => undefined,
        }),
      ),
    );
    assert.match(html, /Make Wang Fang an administrator/);
    assert.match(html, /type="password"/);
    assert.match(html, /A PIN of at least 4 characters is required/);
    const submit = html.match(/<button[^>]*>Make administrator<\/button>/);
    assert.ok(submit, "the dialog carries the promotion action");
    assert.match(submit[0], /disabled=""/, "an empty PIN cannot promote");

    const source = await readFile(
      new URL("../src/features/settings/team/TeamSettingsPage.tsx", import.meta.url),
      "utf8",
    );
    assert.match(
      source,
      /onUpdate\(\{ id: target\.id, role: "admin", pin \}\)/,
      "the granted role travels to update with its new PIN",
    );
    assert.doesNotMatch(source, /console\./);
  });
});

test("the team destination is wired into Settings and the gate covers non-admin roles", async () => {
  const search = await readFile(
    new URL("../src/lib/settings-search.ts", import.meta.url),
    "utf8",
  );
  assert.match(
    search,
    /id: "team",\s*labelKey: "settings\.nav\.team",\s*titleKey: "settings\.team",\s*subtitleKey: "settings\.teamSubtitle",\s*group: "workspace",/,
  );
  assert.match(
    search,
    /"settings\.team",\s*"settings\.teamOperators",\s*"settings\.teamIdleLock",\s*"settings\.teamRole",\s*"settings\.teamPin",/,
  );
  assert.match(search, /\| "team"/, "the tab id joins the settings union");

  const destination = await readFile(
    new URL("../src/features/settings/SettingsDestinationContent.tsx", import.meta.url),
    "utf8",
  );
  assert.match(destination, /\{tab === "team" && <TeamSettingsPage \/>\}/);

  const settingsPage = await readFile(
    new URL("../src/features/settings/SettingsPage.tsx", import.meta.url),
    "utf8",
  );
  assert.match(settingsPage, /team: <IconUsers size=\{14\} \/>/);
});

test("the rail footer shows the on-shift operator above the settings gear", async () => {
  await withTeamModules(({ renderNav }) => {
    const html = withDocumentShim(() =>
      renderNav({
        operator: adminSession,
        onSwitchOperator: () => undefined,
      }),
    );
    assert.match(html, /data-nav="operator-shift"/);
    assert.match(html, /aria-label="Li Wei · Administrator"/);
    assert.match(html, /class="operator-gate-initials"[^>]*>LW</);
    const chip = html.indexOf('data-nav="operator-shift"');
    const gear = html.indexOf('data-nav="settings"');
    assert.ok(chip >= 0 && gear > chip, "the operator chip sits above the gear");

    const hidden = withDocumentShim(() => renderNav({}));
    assert.doesNotMatch(hidden, /data-nav="operator-shift"/, "no session, no chip (the gate covers)");
  });
});
