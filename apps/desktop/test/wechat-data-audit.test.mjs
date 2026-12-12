/**
 * Data page — the workstation audit trail (Phase A/A4).
 *
 * `WechatDataView` is the SSR seam: one session snapshot plus the operator
 * directory, the loaded ledger state, and the intent callbacks, so every state
 * — the first load, rows with resolved operator names, the empty ledger, a
 * stable failure, the locked-admin unlock prompt instead of a silent empty
 * list, the admin-only operator filter chips — renders from props with the
 * real English catalog. Server rendering runs no effects, so the mount read
 * and the operator-change reset are pinned at the source, the same way the
 * other workbench surfaces pin their wiring.
 *
 * The Main-side role rules are already covered by `wechat-operators-ipc.test.mjs`
 * (an operator's filter is forced to the session operator; a locked admin may
 * not read across operators). This file pins what the page itself guarantees:
 * the exported helpers never let a non-admin name a ledger, the page asks for
 * the 50-row page, and AppShell routes Data to this surface.
 *
 * Only synthetic operators and audit rows are used; no account data, keys,
 * or real message bodies.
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

const adminSession = {
  operatorId: "op1",
  name: "Li Wei",
  role: "admin",
  adminUnlocked: false,
  expiresAt: 9_999_999_999,
};

const operatorSession = {
  operatorId: "op2",
  name: "Zhao Min",
  role: "operator",
  adminUnlocked: false,
  expiresAt: 9_999_999_999,
};

const operators = [
  { id: "op1", name: "Li Wei", role: "admin", disabled: false, hasPin: true },
  { id: "op2", name: "Zhao Min", role: "operator", disabled: false, hasPin: false },
];

/** One complete audit row; overrides carve out the cells under test. */
function row(overrides = {}) {
  return {
    id: 1,
    kind: "shift",
    operatorId: "op2",
    conversationId: null,
    messageId: null,
    decisionId: null,
    status: "ok",
    reasonCode: "switch",
    createdAt: Date.UTC(2026, 11, 8, 9, 30),
    ...overrides,
  };
}

const idleState = {
  scope: { kind: "all" },
  rows: [],
  loading: false,
  loadedOnce: false,
  errorCode: null,
};

const rowsState = {
  scope: { kind: "all" },
  rows: [
    row(),
    row({
      id: 2,
      kind: "admin_unlock",
      operatorId: "op-gone",
      status: "login_failed",
      reasonCode: null,
    }),
    row({ id: 3, kind: "operator", operatorId: null, status: "ok", reasonCode: "create" }),
  ],
  loading: false,
  loadedOnce: true,
  errorCode: null,
};

/** The local-time expectation for the locale clock, independent of the TZ. */
function localeClock(ms) {
  return new Intl.DateTimeFormat("en", {
    dateStyle: "short",
    timeStyle: "short",
  }).format(new Date(ms));
}

async function withDataModules(run) {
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
    const data = await server.ssrLoadModule(
      "/src/features/wechat/data/WechatDataPage.tsx",
    );
    const gate = await server.ssrLoadModule(
      "/src/features/wechat/data/audit-read-gate.ts",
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
          createElement(data.WechatDataView, {
            session: adminSession,
            operators,
            state: rowsState,
            busy: false,
            unlockError: null,
            onScopeChange: () => undefined,
            onRefresh: () => undefined,
            onUnlock: () => undefined,
            exporting: false,
            onExport: () => undefined,
            exportingIssues: false,
            onExportIssues: () => undefined,
            ...props,
          }),
        ),
      );
    return await run({ data, gate, renderView });
  } finally {
    await server.close();
  }
}

test("the table shows time, kind, operator name, status and reason per row", async () => {
  await withDataModules(({ renderView }) => {
    const html = renderView();
    assert.match(html, /<table[^>]*aria-label="Recent audit rows"/);
    for (const [column, key] of [
      ["Time", "columnTime"],
      ["Kind", "columnKind"],
      ["Operator", "columnOperator"],
      ["Status", "columnStatus"],
      ["Reason", "columnReason"],
    ]) {
      assert.match(
        html,
        new RegExp(`<th scope="col">${column}</th>`),
        `the ${key} header is a column header`,
      );
    }
    assert.equal((html.match(/<th scope="col">/g) ?? []).length, 5);

    // The time cell is the locale clock, not a raw epoch (AT-3).
    const expected = localeClock(Date.UTC(2026, 11, 8, 9, 30));
    assert.match(html, new RegExp(`class="data-time">${expected}<`));
    assert.ok(
      !html.includes(String(Date.UTC(2026, 11, 8, 9, 30))),
      "the epoch value never renders",
    );

    // Kind and reason are the stored codes; the status is a badge.
    assert.match(html, /class="data-table"[\s\S]*<code>shift<\/code>/);
    assert.match(html, /<code>switch<\/code>/);
    assert.match(html, /class="badge badge-success"[^>]*>ok</);
    assert.match(html, /class="badge badge-warning"[^>]*>login_failed</);
    assert.match(html, /<code>admin_unlock<\/code>/);
    // A row without a reason keeps its cell quiet instead of an empty code.
    assert.match(html, /class="data-none">—</);
  });
});

test("operator ids resolve to names, fall back to the id, and null is the system", async () => {
  await withDataModules(({ renderView }) => {
    const html = renderView();
    assert.match(html, /class="data-operator">Zhao Min</);
    assert.match(html, /class="data-operator">op-gone</, "an unknown id renders as itself");
    assert.match(html, /class="data-operator">System</, "a row without an operator is system-written");
  });
});

test("the empty ledger explains the page instead of a bare table", async () => {
  await withDataModules(({ renderView }) => {
    const html = renderView({
      state: { ...idleState, loadedOnce: true },
    });
    assert.match(html, /No audit rows yet/);
    assert.match(html, /Shift, sign-in, and operator-change records will appear here\./);
    assert.doesNotMatch(html, /<table/);
    // The export card is a stable part of the page; an administrator keeps
    // the scope hint and format controls even with an empty ledger.
    assert.match(html, /<h2>Export<\/h2>/);
    assert.match(html, /Audit trail: current operator filter, newest 500 rows\./);
    assert.match(html, /Issue ledger: all conversations, newest 500 issues with evidence\./);
    assert.match(html, /aria-label="Export format"/);
    assert.match(html, />Export audit trail<\/button>/);
    assert.match(html, />Export issues<\/button>/);
    assert.match(html, /Both exports require the unlocked administrator window\./);
  });
});

test("the export card offers controls to administrators and a forbidden hint to operators", async () => {
  await withDataModules(({ renderView }) => {
    const admin = renderView();
    assert.match(admin, /aria-label="Export format"/);
    assert.match(admin, /<option value="markdown"[^>]*>Markdown \(\.md\)<\/option>/);
    assert.match(admin, /<option value="json"[^>]*>JSON \(\.json\)<\/option>/);
    assert.match(admin, /<option value="csv"[^>]*>CSV \(\.csv\)<\/option>/);
    assert.match(admin, />Export audit trail<\/button>/);
    assert.match(admin, />Export issues<\/button>/);

    const busy = renderView({ exporting: true });
    assert.match(busy, />Exporting…<\/button>/);
    assert.match(busy, /disabled/);

    const issueBusy = renderView({ exportingIssues: true });
    assert.match(issueBusy, />Exporting…<\/button>/);

    const operator = renderView({ session: operatorSession });
    assert.match(operator, /Only administrators can export\./);
    assert.doesNotMatch(operator, /aria-label="Export format"/);
    assert.doesNotMatch(operator, />Export audit trail<\/button>/);
    assert.doesNotMatch(operator, />Export issues<\/button>/);
  });
});

test("the first load says it is loading and keeps retained rows on refresh", async () => {
  await withDataModules(({ renderView }) => {
    const first = renderView({
      state: { ...idleState, loading: true },
    });
    assert.match(first, /class="private-domain-loading" role="status">Loading audit rows…</);
    assert.doesNotMatch(first, /No audit rows yet/, "the empty state waits for the answer");

    const retained = renderView({ state: { ...rowsState, loading: true } });
    assert.doesNotMatch(retained, /Loading audit rows…/, "a refresh is not a first load");
    assert.match(retained, /<table[^>]*aria-busy="true"/, "retained rows mark the refresh");
    assert.match(retained, /Zhao Min/);
  });
});

test("a stable failure keeps the code and the ledger readable behind it", async () => {
  await withDataModules(({ renderView }) => {
    const html = renderView({ state: { ...rowsState, errorCode: "WECHAT_RESTARTING" } });
    assert.match(html, /role="alert"/);
    assert.match(html, /Could not load the audit trail\./);
    assert.match(html, /<code>WECHAT_RESTARTING<\/code>/);
    assert.match(html, /class="badge badge-success"/, "retained rows stay readable");
    assert.match(html, /Refresh<\/button>/, "refresh stays available beside the failure");

    const emptyFailed = renderView({
      state: { ...idleState, loadedOnce: true, errorCode: "WECHAT_RESTARTING" },
    });
    assert.match(emptyFailed, /<code>WECHAT_RESTARTING<\/code>/);
    assert.doesNotMatch(
      emptyFailed,
      /No audit rows yet/,
      "a failed read is not an empty ledger",
    );
  });
});

test("a locked administrator sees the unlock prompt, not an empty list", async () => {
  await withDataModules(({ renderView }) => {
    const html = renderView({
      state: { ...idleState, loadedOnce: true, errorCode: "WECHAT_AUTH_REQUIRED" },
    });
    assert.match(html, /class="[^"]*data-unlock-card"/);
    assert.match(html, /Administrator actions are locked/);
    assert.match(
      html,
      /Enter this administrator&#x27;s PIN to read the whole team&#x27;s audit trail\./,
    );
    assert.match(html, /type="password"/);
    const unlock = html.match(/<button[^>]*>Unlock<\/button>/);
    assert.ok(unlock, "the unlock action renders");
    assert.match(unlock[0], /disabled=""/, "an empty PIN cannot unlock");
    assert.doesNotMatch(html, /<table/, "no empty ledger stands in for the locked view");
    assert.doesNotMatch(html, /No audit rows yet/);

    // A failed unlock attempt surfaces its stable copy beside the prompt.
    const failed = renderView({
      state: { ...idleState, loadedOnce: true, errorCode: "WECHAT_AUTH_REQUIRED" },
      unlockError: "WECHAT_AUTH_FAILED",
    });
    assert.match(failed, /PIN did not match/);
  });
});

test("an operator never gets an admin PIN prompt from a lapsed session", async () => {
  await withDataModules(({ renderView }) => {
    const html = renderView({
      session: operatorSession,
      state: { ...idleState, loadedOnce: true, errorCode: "WECHAT_AUTH_REQUIRED" },
    });
    assert.doesNotMatch(html, /class="data-unlock-card"/);
    assert.doesNotMatch(html, /type="password"/);
    assert.match(html, /role="alert"/);
    assert.match(html, /<code>WECHAT_AUTH_REQUIRED<\/code>/);
    assert.match(html, /The shift ended\. Choose an operator to continue\./);
  });
});

test("only an administrator sees the operator filter chip row", async () => {
  await withDataModules(({ renderView }) => {
    const admin = renderView();
    assert.match(admin, /class="data-filter"[^>]*role="group"[^>]*aria-label="Operator filter"/);
    assert.match(admin, /aria-pressed="true"[^>]*>All operators</);
    assert.match(admin, /aria-pressed="false"[^>]*>Li Wei</);
    assert.match(admin, /aria-pressed="false"[^>]*>Zhao Min</);

    const filtered = renderView({
      state: { ...rowsState, scope: { kind: "operator", operatorId: "op2" } },
    });
    assert.match(filtered, /aria-pressed="true"[^>]*>Zhao Min</);
    assert.match(filtered, /aria-pressed="false"[^>]*>All operators</);

    const desk = renderView({ session: operatorSession });
    assert.doesNotMatch(
      desk,
      /class="data-filter"/,
      "an operator is never offered a foreign ledger",
    );
    assert.doesNotMatch(desk, /All operators/);
  });
});

test("read params and cell helpers encode the role rules as pure functions", async () => {
  await withDataModules(({ data, ...rest }) => {
    const { auditReadParams, auditOperatorName, auditStatusTone, auditErrorCopyKey } = data;
    assert.equal(typeof auditReadParams, "function");
    assert.equal(typeof rest.renderView, "function");

    assert.deepEqual(
      auditReadParams({ role: "admin" }, { kind: "operator", operatorId: "op2" }),
      { limit: 50, operatorId: "op2" },
      "an admin may name one ledger",
    );
    assert.deepEqual(auditReadParams({ role: "admin" }, { kind: "all" }), { limit: 50 });
    assert.deepEqual(
      auditReadParams({ role: "operator" }, { kind: "operator", operatorId: "op2" }),
      { limit: 50 },
      "an operator's request never names a ledger",
    );
    assert.deepEqual(auditReadParams(null, { kind: "operator", operatorId: "op2" }), {
      limit: 50,
    });

    assert.equal(auditOperatorName("op2", operators, "System"), "Zhao Min");
    assert.equal(auditOperatorName("op-gone", operators, "System"), "op-gone");
    assert.equal(auditOperatorName(null, operators, "System"), "System");

    assert.equal(auditStatusTone("ok"), "success");
    assert.equal(auditStatusTone("login_failed"), "warning");
    assert.equal(auditStatusTone("denied"), "neutral");

    assert.equal(auditErrorCopyKey("WECHAT_AUTH_REQUIRED"), "operators.errorAuthRequired");
    assert.equal(auditErrorCopyKey("WECHAT_FORBIDDEN"), "operators.errorForbidden");
    assert.equal(auditErrorCopyKey("WECHAT_RESTARTING"), "wechat.error.WECHAT_RESTARTING");
    assert.equal(auditErrorCopyKey("SOMETHING_NEW"), "wechat.error.unknown");
  });
});

test("a shift reset invalidates the audit read it interrupts", async () => {
  await withDataModules(({ gate }) => {
    const { newAuditReadGate, beginAuditRead, invalidateAuditReads, auditReadIsCurrent } =
      gate;
    const counter = newAuditReadGate();
    const departing = beginAuditRead(counter);

    // The shift locks or switches while the departing read is in flight.
    invalidateAuditReads(counter);
    const committed = [];
    if (auditReadIsCurrent(counter, departing)) committed.push("departing rows");
    assert.deepEqual(committed, [], "an interrupted read commits nothing after the reset");

    // The incoming shift's read owns the body; the old answer stays buried.
    const incoming = beginAuditRead(counter);
    assert.notEqual(incoming, departing);
    assert.equal(auditReadIsCurrent(counter, incoming), true);
    assert.equal(auditReadIsCurrent(counter, departing), false);

    // Between two reads without a reset, only the newest one may commit.
    const newer = beginAuditRead(counter);
    assert.equal(auditReadIsCurrent(counter, incoming), false);
    assert.equal(auditReadIsCurrent(counter, newer), true);
  });
});

test("the page reads the 50-row ledger on mount and resets on an operator change", async () => {
  const source = await readFile(
    new URL("../src/features/wechat/data/WechatDataPage.tsx", import.meta.url),
    "utf8",
  );
  assert.match(source, /export const AUDIT_PAGE_LIMIT = 50;/);
  assert.match(source, /IPC\.invoke\.wechatAuditList/);
  assert.match(
    source,
    /auditReadParams\(useWechatOperator\.getState\(\)\.session/,
    "every read resolves the acting role from the live store, never a captured copy",
  );
  // A shift switch must not leave the previous operator's rows on screen.
  assert.match(source, /sessionOperatorId/);
  assert.match(source, /rows: \[\], loading: true, loadedOnce: false/, "a new shift starts empty");
  // Every reset also invalidates the reads it interrupts, before the rows go.
  assert.match(source, /beginAuditRead\(gate\.current\)/, "each read takes a fresh claim");
  assert.match(
    source,
    /invalidateAuditReads\(gate\.current\);\s*setState\(INITIAL_DATA_STATE\)/,
    "a shift lock or switch invalidates in-flight reads before dropping the rows",
  );
  assert.match(
    source,
    /auditReadIsCurrent\(gate\.current, readId\)/,
    "an answer commits only while its claim is current",
  );
  assert.match(
    source,
    /useEffect\(\(\) => \(\) => invalidateAuditReads\(gate\.current\), \[\]\)/,
    "unmount invalidates in-flight reads",
  );
  assert.doesNotMatch(source, /console\./, "the page never logs");
  assert.doesNotMatch(source, /localStorage|sessionStorage/, "nothing is persisted");
});

test("AppShell routes only to the shipped Data and Conversations surfaces", async () => {
  const shell = await readFile(
    new URL("../src/features/app/AppShell.tsx", import.meta.url),
    "utf8",
  );
  assert.match(
    shell,
    /import \{ WechatDataPage \} from "\.\.\/wechat\/data\/WechatDataPage"/,
  );
  assert.match(shell, /<WechatDataPage \/>/);
  assert.doesNotMatch(shell, /DataPlaceholder/, "the Data route no longer lands on the placeholder");
  assert.doesNotMatch(
    shell,
    /MonitorPlaceholder|page === "monitor"/,
    "Monitor is no longer a destination",
  );
});
