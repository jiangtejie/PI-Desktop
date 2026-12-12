/**
 * Audit-trail export (P2-1b).
 *
 * Drives the audit formatter, the export service, the IPC front door, and the
 * renderer error map with synthetic ledger rows only: no payload, message
 * bodies, keys, or real account data. The service harness injects the admin
 * gate, the ledger read, the operator directory, the save dialog, the writer,
 * and the audit append so the security order and the exported/audited shapes
 * are observable without Electron.
 */
import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));

const {
  WECHAT_AUDIT_EXPORT_LIMIT,
  createWechatAuditExport,
  formatWechatAuditExportCsv,
  formatWechatAuditExportJson,
  formatWechatAuditExportMarkdown,
} = await import("../electron/main/wechat-audit-export.ts");
const { registerWechatAuditExportIpc } = await import(
  "../electron/main/ipc/wechat-audit-export-ipc.ts"
);
const { canExportWechatAudit, auditExportErrorCopyKey } = await import(
  "../src/features/wechat/wechat-audit-export-api.ts"
);
const { catalogs } = await import("@pi-desktop/i18n");

const AT = Date.UTC(2026, 11, 12, 9, 0, 0);
const OPERATORS = [
  { id: "op1", name: "Li Wei", role: "admin", disabled: false, hasPin: true },
  { id: "op2", name: "Zhao Min", role: "operator", disabled: false, hasPin: false },
];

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

const ROWS = [
  row(),
  row({
    id: 2,
    kind: "admin_unlock",
    operatorId: "op-gone",
    status: "login_failed",
    reasonCode: null,
  }),
  row({
    id: 3,
    kind: "operator",
    operatorId: null,
    status: "ok",
    reasonCode: "create",
  }),
];

function documentFor(rows, scope = { kind: "all" }, operators = OPERATORS) {
  return { scope, rows, operators, exportedAt: AT, appVersion: "9.9.9" };
}

test("markdown renders a readable audit table with resolved operators", () => {
  const markdown = formatWechatAuditExportMarkdown(documentFor(ROWS));

  assert.match(markdown, /^# WeChat audit export$/m);
  assert.match(markdown, /- Exported: 2026-12-12T09:00:00\.000Z/);
  assert.match(markdown, /- Scope: All operators/);
  assert.match(markdown, /- Rows: 3 \(newest first\)/);
  assert.match(
    markdown,
    /\| Time \| Kind \| Operator \| Status \| Reason \| Conversation \|/,
  );
  assert.match(markdown, /Zhao Min/);
  assert.match(markdown, /op-gone/);
  assert.match(markdown, /System/);
  assert.match(markdown, /login_failed/);
  assert.match(markdown, /switch/);
  assert.match(markdown, /—/);
  assert.doesNotMatch(markdown, /payload/i);

  const scoped = formatWechatAuditExportMarkdown(
    documentFor(ROWS, { kind: "operator", operatorId: "op2", operatorName: "Zhao Min" }),
  );
  assert.match(scoped, /- Scope: Operator: Zhao Min \(op2\)/);
});

test("markdown escapes table separators in operator names", () => {
  const operators = [{ ...OPERATORS[0], name: "Li | Wei" }];
  const markdown = formatWechatAuditExportMarkdown(
    documentFor([row({ operatorId: "op1" })], { kind: "all" }, operators),
  );
  assert.match(markdown, /Li \\\| Wei/);
});

test("csv quotes operator names and keeps the audit columns", () => {
  const csv = formatWechatAuditExportCsv(
    documentFor(ROWS, { kind: "all" }, [
      { id: "op2", name: 'Zhao, "Min"', role: "operator", disabled: false, hasPin: false },
    ]),
  );
  assert.match(csv, /^Time,Kind,Operator,Status,Reason,Conversation\r\n/);
  assert.match(csv, /"Zhao, ""Min"""/);
  assert.match(csv, /2026-12-08T09:30:00\.000Z,shift/);
  assert.match(csv, /,switch,\r\n/);
});

test("json is a structured projection without the ledger payload", () => {
  const payload = JSON.parse(formatWechatAuditExportJson(documentFor(ROWS)));

  assert.equal(payload.schemaVersion, 1);
  assert.equal(payload.exportedAt, "2026-12-12T09:00:00.000Z");
  assert.equal(payload.appVersion, "9.9.9");
  assert.deepEqual(payload.scope, { kind: "all" });
  assert.equal(payload.rowCount, 3);
  assert.equal(payload.rows[0].createdAt, "2026-12-08T09:30:00.000Z");
  assert.deepEqual(payload.rows[0].operator, { id: "op2", name: "Zhao Min" });
  assert.equal(payload.rows[1].operator.name, undefined);
  assert.equal(payload.rows[2].operator, null);
  assert.equal(payload.rows[0].conversationId, null);
  assert.equal(payload.rows[0].messageId, null);
  assert.equal(payload.rows[0].decisionId, null);
  assert.ok(!("payload" in payload.rows[0]));
  assert.doesNotMatch(JSON.stringify(payload), /textHash|see you/i);
});

function harness(overrides = {}) {
  const calls = {
    admin: 0,
    reads: [],
    directories: 0,
    dialogs: [],
    writes: [],
    audits: [],
  };
  const deps = {
    requireAdmin: async () => {
      calls.admin += 1;
      return { operatorId: "op1" };
    },
    readAudit: async (params) => {
      calls.reads.push(params);
      if (overrides.readError !== undefined) throw overrides.readError;
      return overrides.audit ?? { rows: overrides.rows ?? ROWS };
    },
    readOperators: async () => {
      calls.directories += 1;
      if (overrides.operatorsError !== undefined) throw overrides.operatorsError;
      return overrides.operators ?? OPERATORS;
    },
    showSaveDialog: async (options) => {
      calls.dialogs.push(options);
      return overrides.canceled === true
        ? { canceled: true }
        : {
            canceled: false,
            filePath: overrides.filePath ?? "C:\\Exports\\audit.md",
          };
    },
    writeFile: async (filePath, content) => {
      calls.writes.push({ filePath, content });
      if (overrides.writeError !== undefined) throw overrides.writeError;
    },
    appendAudit: async (entry) => {
      calls.audits.push(entry);
      if (overrides.auditError !== undefined) throw overrides.auditError;
    },
    defaultDirectory: "C:\\Exports",
    appVersion: "9.9.9",
    now: () => AT,
    ...overrides.deps,
  };
  return { exporter: createWechatAuditExport(deps), calls };
}

test("the admin gate runs before any ledger or directory read", async () => {
  const denied = Object.assign(new Error("forbidden"), {
    errorCode: "WECHAT_FORBIDDEN",
  });
  const { exporter, calls } = harness({
    deps: {
      requireAdmin: async () => {
        throw denied;
      },
    },
  });

  await assert.rejects(exporter.export({ format: "markdown" }), /forbidden/);
  assert.equal(calls.reads.length, 0);
  assert.equal(calls.directories, 0);
  assert.equal(calls.dialogs.length, 0);
  assert.equal(calls.writes.length, 0);
  assert.equal(calls.audits.length, 0);
});

test("the export reads the current scope and caps at 500 newest rows", async () => {
  const all = harness();
  await all.exporter.export({ format: "markdown" });
  assert.deepEqual(all.calls.reads[0], {
    limit: WECHAT_AUDIT_EXPORT_LIMIT,
  });

  const scoped = harness();
  await scoped.exporter.export({ operatorId: "op2", format: "json" });
  assert.deepEqual(scoped.calls.reads[0], {
    operatorId: "op2",
    limit: WECHAT_AUDIT_EXPORT_LIMIT,
  });

  const many = Array.from({ length: 600 }, (_, index) =>
    row({
      id: 600 - index,
      kind: "shift",
      reasonCode: `row-${600 - index}`,
      createdAt: AT - index * 1000,
    }),
  );
  const capped = harness({ rows: many });
  const result = await capped.exporter.export({ format: "markdown" });
  assert.equal(result.rowCount, WECHAT_AUDIT_EXPORT_LIMIT);
  assert.match(capped.calls.writes[0].content, /row-600/);
  assert.doesNotMatch(capped.calls.writes[0].content, /row-1\b/);
});

test("a saved audit export writes the file and audits the scope metadata", async () => {
  const { exporter, calls } = harness();
  const result = await exporter.export({ operatorId: "op2", format: "markdown" });

  assert.deepEqual(result, {
    status: "saved",
    format: "markdown",
    rowCount: 3,
    fileName: "audit.md",
  });
  assert.ok(
    calls.dialogs[0].defaultPath.endsWith(
      "wechat-audit-Zhao Min-20261212-090000.md",
    ),
    "the suggested name carries the scope name and the export moment",
  );
  assert.match(calls.writes[0].content, /Zhao Min/);

  assert.equal(calls.audits.length, 1);
  const entry = calls.audits[0];
  assert.equal(entry.kind, "export");
  assert.equal(entry.operatorId, "op1");
  assert.equal(entry.conversationId, undefined);
  assert.equal(entry.status, "ok");
  assert.equal(entry.reasonCode, "audit");
  assert.equal(entry.at, AT);
  assert.deepEqual(JSON.parse(entry.payload), {
    target: "audit",
    format: "markdown",
    rowCount: 3,
    operatorId: "op2",
  });
  assert.ok(
    !JSON.stringify(entry).includes("login_failed"),
    "the audit row never carries the exported rows",
  );
});

test("the all-operator scope never sends an operator filter or name", async () => {
  const { exporter, calls } = harness();
  await exporter.export({ format: "json" });
  assert.deepEqual(calls.reads[0], { limit: WECHAT_AUDIT_EXPORT_LIMIT });
  assert.ok(
    calls.dialogs[0].defaultPath.endsWith(
      "wechat-audit-all-20261212-090000.json",
    ),
  );
  assert.deepEqual(JSON.parse(calls.audits[0].payload), {
    target: "audit",
    format: "json",
    rowCount: 3,
    operatorId: null,
  });
});

test("a canceled save dialog writes nothing and audits nothing", async () => {
  const { exporter, calls } = harness({ canceled: true });
  const result = await exporter.export({ format: "markdown" });

  assert.deepEqual(result, { status: "canceled" });
  assert.equal(calls.dialogs.length, 1);
  assert.equal(calls.writes.length, 0);
  assert.equal(calls.audits.length, 0);
});

test("an empty ledger refuses before opening the dialog", async () => {
  const { exporter, calls } = harness({ rows: [] });
  await assert.rejects(
    exporter.export({ format: "markdown" }),
    (error) => error.errorCode === "WECHAT_EXPORT_EMPTY",
  );
  assert.equal(calls.dialogs.length, 0);
  assert.equal(calls.writes.length, 0);
});

test("a failed or malformed ledger read answers WECHAT_EXPORT_UNAVAILABLE", async () => {
  const failed = harness({ readError: new Error("host down") });
  await assert.rejects(
    failed.exporter.export({ format: "markdown" }),
    (error) => error.errorCode === "WECHAT_EXPORT_UNAVAILABLE",
  );

  const malformed = harness({ audit: { rows: [{ id: 1 }] } });
  await assert.rejects(
    malformed.exporter.export({ format: "markdown" }),
    (error) => error.errorCode === "WECHAT_EXPORT_UNAVAILABLE",
  );
  assert.equal(failed.calls.dialogs.length, 0);
  assert.equal(malformed.calls.dialogs.length, 0);
});

test("a failed operator directory still exports ids instead of failing", async () => {
  const { exporter, calls } = harness({
    operatorsError: new Error("directory down"),
  });
  const result = await exporter.export({ operatorId: "op2", format: "markdown" });

  assert.equal(result.status, "saved");
  assert.match(calls.writes[0].content, /op2/);
  assert.doesNotMatch(calls.writes[0].content, /Zhao Min/);
  assert.ok(
    calls.dialogs[0].defaultPath.endsWith(
      "wechat-audit-op2-20261212-090000.md",
    ),
  );
});

test("a failed write refuses and leaves the ledger untouched", async () => {
  const { exporter, calls } = harness({ writeError: new Error("disk full") });
  await assert.rejects(
    exporter.export({ format: "markdown" }),
    (error) => error.errorCode === "WECHAT_EXPORT_WRITE_FAILED",
  );
  assert.equal(calls.audits.length, 0);
});

test("a failed audit still reports the saved file", async () => {
  const { exporter } = harness({ auditError: new Error("ledger down") });
  const result = await exporter.export({ format: "markdown" });

  assert.equal(result.status, "saved");
  assert.equal(result.auditFailed, true);
});

test("the IPC front door validates fields before the exporter runs", async () => {
  const seen = [];
  let handler = null;
  const registrar = {
    ipcMain: {},
    handle: () => undefined,
    handleWithEvent: (_channel, next) => {
      handler = next;
    },
    assertMainWindowSender: () => undefined,
  };
  const window = { isDestroyed: () => false, webContents: {} };
  registerWechatAuditExportIpc({
    registrar,
    getMainWindow: () => window,
    exporter: {
      export: async (request) => {
        seen.push(request);
        return { status: "canceled" };
      },
    },
  });
  assert.ok(handler, "the audit export channel registers one handler");
  const event = { sender: window.webContents };

  await assert.rejects(
    handler(event, { format: "pdf" }),
    (error) => error.errorCode === "INVALID_PARAMS",
  );
  await assert.rejects(
    handler(event, { operatorId: "", format: "json" }),
    (error) => error.errorCode === "INVALID_PARAMS",
  );
  await assert.rejects(
    handler(event, { operatorId: "x".repeat(201), format: "json" }),
    (error) => error.errorCode === "INVALID_PARAMS",
  );
  await assert.rejects(
    handler(event, { format: "json", path: "C:\\tmp\\x.json" }),
    (error) => error.errorCode === "INVALID_PARAMS",
  );
  assert.equal(seen.length, 0);

  const result = await handler(event, { operatorId: "op2", format: "json" });
  assert.deepEqual(result, { status: "canceled" });
  assert.deepEqual(seen[0], { operatorId: "op2", format: "json" });

  const all = await handler(event, { format: "markdown" });
  assert.deepEqual(all, { status: "canceled" });
  assert.deepEqual(seen[1], { format: "markdown" });
});

test("only an administrator sees the audit export controls", () => {
  assert.equal(canExportWechatAudit(null), false);
  assert.equal(canExportWechatAudit({ role: "operator" }), false);
  assert.equal(canExportWechatAudit({ role: "admin" }), true);
});

test("every audit export error code resolves to copy in all nine catalogs", () => {
  const codes = [
    "WECHAT_EXPORT_EMPTY",
    "WECHAT_EXPORT_UNAVAILABLE",
    "WECHAT_EXPORT_WRITE_FAILED",
    "WECHAT_AUTH_REQUIRED",
    "WECHAT_FORBIDDEN",
    null,
  ];
  assert.equal(Object.keys(catalogs).length, 9);
  for (const code of codes) {
    const key = auditExportErrorCopyKey(code);
    for (const [locale, catalog] of Object.entries(catalogs)) {
      const value = key
        .split(".")
        .reduce((node, part) => (node ?? {})[part], catalog);
      assert.equal(
        typeof value,
        "string",
        `${locale} is missing copy for ${code ?? "the default"} (${key})`,
      );
      assert.ok(value.length > 0);
    }
  }
});
