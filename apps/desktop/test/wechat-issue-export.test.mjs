/**
 * Issue-ledger export (P2-1c).
 *
 * Drives the issue formatter, the admin-gated export service, the IPC front
 * door, and the renderer error map with synthetic issue rows only: no account
 * data, keys, or message bodies beyond the stored evidence snippets.
 */
import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));

const {
  WECHAT_ISSUE_EXPORT_LIMIT,
  createWechatIssueExport,
  formatWechatIssueExportCsv,
  formatWechatIssueExportJson,
  formatWechatIssueExportMarkdown,
} = await import("../electron/main/wechat-issue-export.ts");
const { registerWechatIssueExportIpc } = await import(
  "../electron/main/ipc/wechat-issue-export-ipc.ts"
);
const { canExportWechatIssues, issueExportErrorCopyKey } = await import(
  "../src/features/wechat/wechat-issue-export-api.ts"
);
const { catalogs } = await import("@pi-desktop/i18n");

const AT = Date.UTC(2026, 11, 12, 10, 0, 0);
const EVIDENCE = [
  {
    messageId: "m1",
    role: "anchor",
    sender: "Li Wei",
    snippet: "The lid arrived cracked.",
    createdAt: Date.UTC(2026, 11, 6, 9, 30),
  },
];

function issue(overrides = {}) {
  return {
    id: "issue-1",
    sessionId: "s1",
    sessionTitle: "Studio group",
    type: "complaint",
    title: "Cracked lid",
    summary: "The customer reports a cracked lid.",
    status: "open",
    doubt: false,
    severity: "high",
    customers: ["Li Wei"],
    anchorMessageId: "m1",
    anchorAt: Date.UTC(2026, 11, 6, 9, 30),
    followUp: false,
    autoDone: false,
    reopenCount: 0,
    createdAt: Date.UTC(2026, 11, 6, 9, 31),
    updatedAt: Date.UTC(2026, 11, 6, 9, 31),
    evidence: EVIDENCE,
    ...overrides,
  };
}

function documentFor(issues) {
  return { issues, exportedAt: AT, appVersion: "9.9.9" };
}

test("markdown renders the ledger with evidence and bounded fields", () => {
  const markdown = formatWechatIssueExportMarkdown(
    documentFor([
      issue(),
      issue({
        id: "issue-2",
        title: "Size chart",
        type: "inquiry",
        status: "done",
        severity: undefined,
        doubt: true,
        followUp: true,
        sessionTitle: "Direct chat",
        evidence: [],
      }),
    ]),
  );

  assert.match(markdown, /^# WeChat issue export$/m);
  assert.match(markdown, /- Exported: 2026-12-12T10:00:00\.000Z/);
  assert.match(markdown, /- Scope: All conversations/);
  assert.match(markdown, /- Issues: 2 \(newest first\)/);
  assert.match(markdown, /## Cracked lid/);
  assert.match(markdown, /Status: open · Type: complaint · Severity: high/);
  assert.match(markdown, /Session: Studio group/);
  assert.match(markdown, /Customers: Li Wei/);
  assert.match(markdown, /The customer reports a cracked lid\./);
  assert.match(markdown, /The lid arrived cracked\./);
  assert.match(markdown, /## Size chart/);
  assert.match(markdown, /Flags: doubt, follow-up/);
  assert.doesNotMatch(markdown, /payload/i);
});

test("csv quotes summaries and carries evidence in one row per issue", () => {
  const csv = formatWechatIssueExportCsv(
    documentFor([
      issue({ summary: 'Smoke, "loud"', customers: ["Li Wei", "Chen Yu"] }),
    ]),
  );
  assert.match(
    csv,
    /^Title,Status,Type,Severity,Session,Customers,Anchor,Summary,Evidence\r\n/,
  );
  assert.match(csv, /"Smoke, ""loud"""/);
  assert.match(csv, /Li Wei; Chen Yu/);
  assert.match(csv, /2026-12-06T09:30:00\.000Z Li Wei: The lid arrived cracked\./);
});

test("json is a structured projection with ISO moments", () => {
  const payload = JSON.parse(formatWechatIssueExportJson(documentFor([issue()])));

  assert.equal(payload.schemaVersion, 1);
  assert.equal(payload.exportedAt, "2026-12-12T10:00:00.000Z");
  assert.equal(payload.appVersion, "9.9.9");
  assert.deepEqual(payload.scope, { kind: "all" });
  assert.equal(payload.issueCount, 1);
  assert.equal(payload.issues[0].title, "Cracked lid");
  assert.equal(payload.issues[0].status, "open");
  assert.equal(payload.issues[0].type, "complaint");
  assert.equal(payload.issues[0].severity, "high");
  assert.deepEqual(payload.issues[0].customers, ["Li Wei"]);
  assert.equal(payload.issues[0].anchorAt, "2026-12-06T09:30:00.000Z");
  assert.equal(payload.issues[0].createdAt, "2026-12-06T09:31:00.000Z");
  assert.deepEqual(payload.issues[0].evidence[0], {
    messageId: "m1",
    role: "anchor",
    sender: "Li Wei",
    snippet: "The lid arrived cracked.",
    createdAt: "2026-12-06T09:30:00.000Z",
  });
  assert.ok(!("payload" in payload.issues[0]));
});

function harness(overrides = {}) {
  const calls = {
    admin: 0,
    reads: [],
    dialogs: [],
    writes: [],
    audits: [],
  };
  const deps = {
    requireAdmin: async () => {
      calls.admin += 1;
      return { operatorId: "op1" };
    },
    readIssues: async (params) => {
      calls.reads.push(params);
      if (overrides.readError !== undefined) throw overrides.readError;
      return overrides.list ?? { issues: overrides.issues ?? [issue()] };
    },
    showSaveDialog: async (options) => {
      calls.dialogs.push(options);
      return overrides.canceled === true
        ? { canceled: true }
        : { canceled: false, filePath: overrides.filePath ?? "C:\\Exports\\issues.md" };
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
  return { exporter: createWechatIssueExport(deps), calls };
}

test("the admin gate runs before any issue read", async () => {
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
  assert.equal(calls.dialogs.length, 0);
  assert.equal(calls.writes.length, 0);
  assert.equal(calls.audits.length, 0);
});

test("a saved issue export writes the file and audits metadata only", async () => {
  const { exporter, calls } = harness();
  const result = await exporter.export({ format: "markdown" });

  assert.deepEqual(result, {
    status: "saved",
    format: "markdown",
    issueCount: 1,
    fileName: "issues.md",
  });
  assert.deepEqual(calls.reads[0], {
    includeEvidence: true,
    limit: WECHAT_ISSUE_EXPORT_LIMIT,
  });
  assert.ok(
    calls.dialogs[0].defaultPath.endsWith("wechat-issues-20261212-100000.md"),
    "the suggested name carries the export moment",
  );
  assert.match(calls.writes[0].content, /Cracked lid/);

  assert.equal(calls.audits.length, 1);
  const entry = calls.audits[0];
  assert.equal(entry.kind, "export");
  assert.equal(entry.operatorId, "op1");
  assert.equal(entry.conversationId, undefined);
  assert.equal(entry.status, "ok");
  assert.equal(entry.reasonCode, "issues");
  assert.equal(entry.at, AT);
  assert.deepEqual(JSON.parse(entry.payload), {
    target: "issues",
    format: "markdown",
    issueCount: 1,
  });
  assert.ok(
    !JSON.stringify(entry).includes("Cracked lid"),
    "the audit row never carries the exported issues",
  );
});

test("a canceled save dialog writes nothing and audits nothing", async () => {
  const { exporter, calls } = harness({ canceled: true });
  const result = await exporter.export({ format: "markdown" });

  assert.deepEqual(result, { status: "canceled" });
  assert.equal(calls.writes.length, 0);
  assert.equal(calls.audits.length, 0);
});

test("an empty ledger refuses before opening the dialog", async () => {
  const { exporter, calls } = harness({ issues: [] });
  await assert.rejects(
    exporter.export({ format: "markdown" }),
    (error) => error.errorCode === "WECHAT_EXPORT_EMPTY",
  );
  assert.equal(calls.dialogs.length, 0);
});

test("a failed or malformed read answers WECHAT_EXPORT_UNAVAILABLE", async () => {
  const failed = harness({ readError: new Error("host down") });
  await assert.rejects(
    failed.exporter.export({ format: "markdown" }),
    (error) => error.errorCode === "WECHAT_EXPORT_UNAVAILABLE",
  );

  const malformed = harness({ list: { issues: [{ id: 1 }] } });
  await assert.rejects(
    malformed.exporter.export({ format: "markdown" }),
    (error) => error.errorCode === "WECHAT_EXPORT_UNAVAILABLE",
  );
  assert.equal(failed.calls.dialogs.length, 0);
  assert.equal(malformed.calls.dialogs.length, 0);
});

test("the issue window caps at 500 newest rows", async () => {
  const issues = Array.from({ length: 600 }, (_, index) =>
    issue({
      id: `issue-${600 - index}`,
      title: `Issue ${600 - index}`,
      updatedAt: AT - index * 1000,
    }),
  );
  const { exporter, calls } = harness({ issues });
  const result = await exporter.export({ format: "markdown" });

  assert.equal(result.issueCount, WECHAT_ISSUE_EXPORT_LIMIT);
  assert.match(calls.writes[0].content, /Issue 600/);
  assert.doesNotMatch(calls.writes[0].content, /## Issue 1\n/);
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
  registerWechatIssueExportIpc({
    registrar,
    getMainWindow: () => window,
    exporter: {
      export: async (request) => {
        seen.push(request);
        return { status: "canceled" };
      },
    },
  });
  assert.ok(handler, "the issue export channel registers one handler");
  const event = { sender: window.webContents };

  await assert.rejects(
    handler(event, { format: "pdf" }),
    (error) => error.errorCode === "INVALID_PARAMS",
  );
  await assert.rejects(
    handler(event, { format: "json", sessionId: "s1" }),
    (error) => error.errorCode === "INVALID_PARAMS",
  );
  assert.equal(seen.length, 0);

  const result = await handler(event, { format: "json" });
  assert.deepEqual(result, { status: "canceled" });
  assert.deepEqual(seen[0], { format: "json" });
});

test("only an administrator sees the issue export controls", () => {
  assert.equal(canExportWechatIssues(null), false);
  assert.equal(canExportWechatIssues({ role: "operator" }), false);
  assert.equal(canExportWechatIssues({ role: "admin" }), true);
});

test("every issue export error code resolves to copy in all nine catalogs", () => {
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
    const key = issueExportErrorCopyKey(code);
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
