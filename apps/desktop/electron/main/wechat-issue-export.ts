import type {
  WechatIssue,
  WechatIssueEvidence,
  WechatIssueExportRequest,
  WechatIssueExportResult,
  WechatIssueStatus,
  WechatIssueType,
} from "@pi-desktop/shared";
import { WECHAT_ISSUE_TYPES } from "@pi-desktop/shared";
import {
  csvRow,
  exportFileName,
  exportFormatFilters,
  saveWechatExportFile,
  type WechatExportFileDeps,
} from "./wechat-export";

/**
 * Issue-ledger export (P2-1c).
 *
 * The read-only issue ledger becomes a Markdown or JSON document. Rows carry
 * the stored issue fields and bounded evidence snippets only; no raw message
 * table, tool payload, key material, or path is read. The formatter is pure;
 * the service owns the injected admin gate, host read, save dialog, write,
 * and audit append.
 */

export const WECHAT_ISSUE_EXPORT_LIMIT = 500;
export const WECHAT_ISSUE_EXPORT_SCHEMA_VERSION = 1;

const ISSUE_STATUSES: readonly WechatIssueStatus[] = [
  "open",
  "done",
  "stalled",
  "archived",
];
export type WechatIssueExportDocument = {
  issues: WechatIssue[];
  exportedAt: number;
  appVersion: string;
};

export type WechatIssueExportDeps = WechatExportFileDeps & {
  /** Main's unlocked-admin gate; runs before any issue read. */
  requireAdmin(): Promise<{ operatorId: string }>;
  readIssues(params: { includeEvidence: true; limit: number }): Promise<unknown>;
  appVersion: string;
  now?: () => number;
};

export type WechatIssueExport = {
  export(request: WechatIssueExportRequest): Promise<WechatIssueExportResult>;
};

function issueExportError(code: string, message: string): Error {
  return Object.assign(new Error(message), { errorCode: code, code });
}

function unavailable(): Error {
  return issueExportError(
    "WECHAT_EXPORT_UNAVAILABLE",
    "the issue ledger could not be read for export",
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asEvidence(value: unknown): WechatIssueEvidence {
  if (!isRecord(value)) throw unavailable();
  const { messageId, role, sender, snippet, createdAt } = value;
  if (
    typeof messageId !== "string" ||
    (role !== "anchor" && role !== "evidence") ||
    typeof sender !== "string" ||
    typeof snippet !== "string" ||
    typeof createdAt !== "number" ||
    !Number.isFinite(createdAt)
  ) {
    throw unavailable();
  }
  return { messageId, role, sender, snippet, createdAt };
}

/** Explicit projection so unknown host fields never enter the file. */
function asIssue(value: unknown): WechatIssue {
  if (!isRecord(value)) throw unavailable();
  const {
    id,
    sessionId,
    sessionTitle,
    type,
    title,
    summary,
    status,
    doubt,
    customers,
    anchorMessageId,
    anchorAt,
    followUp,
    autoDone,
    reopenCount,
    createdAt,
    updatedAt,
    evidence,
  } = value;
  if (
    typeof id !== "string" ||
    typeof sessionId !== "string" ||
    typeof sessionTitle !== "string" ||
    !(WECHAT_ISSUE_TYPES as readonly string[]).includes(type as string) ||
    typeof title !== "string" ||
    typeof summary !== "string" ||
    !(ISSUE_STATUSES as readonly string[]).includes(status as string) ||
    typeof doubt !== "boolean" ||
    !Array.isArray(customers) ||
    customers.some((entry) => typeof entry !== "string") ||
    typeof anchorMessageId !== "string" ||
    typeof anchorAt !== "number" ||
    !Number.isFinite(anchorAt) ||
    typeof followUp !== "boolean" ||
    typeof autoDone !== "boolean" ||
    typeof reopenCount !== "number" ||
    !Number.isFinite(reopenCount) ||
    typeof createdAt !== "number" ||
    !Number.isFinite(createdAt) ||
    typeof updatedAt !== "number" ||
    !Number.isFinite(updatedAt) ||
    !Array.isArray(evidence)
  ) {
    throw unavailable();
  }
  const issue: WechatIssue = {
    id,
    sessionId,
    sessionTitle,
    type: type as WechatIssueType,
    title,
    summary,
    status: status as WechatIssueStatus,
    doubt,
    customers,
    anchorMessageId,
    anchorAt,
    followUp,
    autoDone,
    reopenCount,
    createdAt,
    updatedAt,
    evidence: evidence.map(asEvidence),
  };
  if (
    value.severity === "high" ||
    value.severity === "normal" ||
    value.severity === "low"
  ) {
    issue.severity = value.severity;
  }
  if (typeof value.followUpAt === "number" && Number.isFinite(value.followUpAt)) {
    issue.followUpAt = value.followUpAt;
  }
  if (typeof value.resolvedAt === "number" && Number.isFinite(value.resolvedAt)) {
    issue.resolvedAt = value.resolvedAt;
  }
  return issue;
}

function readIssues(envelope: unknown): WechatIssue[] {
  if (!isRecord(envelope) || !Array.isArray(envelope.issues)) {
    throw unavailable();
  }
  return envelope.issues.map(asIssue);
}

function oneLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function issueFlags(issue: WechatIssue): string[] {
  const flags: string[] = [];
  if (issue.doubt) flags.push("doubt");
  if (issue.followUp) flags.push("follow-up");
  if (issue.autoDone) flags.push("auto-done");
  return flags;
}

export function formatWechatIssueExportMarkdown(
  document: WechatIssueExportDocument,
): string {
  const lines = [
    "# WeChat issue export",
    "",
    `- Exported: ${new Date(document.exportedAt).toISOString()}`,
    "- Scope: All conversations",
    `- Issues: ${document.issues.length} (newest first)`,
    "",
    "---",
    "",
  ];
  for (const issue of document.issues) {
    const meta = [`Status: ${issue.status}`, `Type: ${issue.type}`];
    if (issue.severity !== undefined) meta.push(`Severity: ${issue.severity}`);
    lines.push(`## ${oneLine(issue.title)}`, "");
    lines.push(`- ${meta.join(" · ")}`);
    lines.push(`- Session: ${oneLine(issue.sessionTitle)}`);
    lines.push(
      `- Customers: ${issue.customers.length > 0 ? issue.customers.map(oneLine).join(", ") : "—"}`,
    );
    lines.push(`- Anchor: ${new Date(issue.anchorAt).toISOString()}`);
    const flags = issueFlags(issue);
    if (flags.length > 0) lines.push(`- Flags: ${flags.join(", ")}`);
    lines.push(`- Summary: ${oneLine(issue.summary)}`);
    if (issue.evidence.length === 0) {
      lines.push("- Evidence: —");
    } else {
      lines.push("- Evidence:");
      for (const evidence of issue.evidence) {
        lines.push(
          `  - ${new Date(evidence.createdAt).toISOString()} · ${oneLine(evidence.sender)}: ${oneLine(evidence.snippet)}`,
        );
      }
    }
    lines.push("");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

/** One row per issue; evidence snippets are joined inside one quoted cell. */
export function formatWechatIssueExportCsv(
  document: WechatIssueExportDocument,
): string {
  const rows = [
    "Title,Status,Type,Severity,Session,Customers,Anchor,Summary,Evidence",
    ...document.issues.map((issue) =>
      csvRow([
        issue.title,
        issue.status,
        issue.type,
        issue.severity ?? "",
        issue.sessionTitle,
        issue.customers.join("; "),
        new Date(issue.anchorAt).toISOString(),
        issue.summary,
        issue.evidence
          .map(
            (entry) =>
              `${new Date(entry.createdAt).toISOString()} ${entry.sender}: ${entry.snippet}`,
          )
          .join(" | "),
      ]),
    ),
  ];
  return `${rows.join("\r\n")}\r\n`;
}

export function formatWechatIssueExportJson(
  document: WechatIssueExportDocument,
): string {
  const issues = document.issues.map((issue) => ({
    id: issue.id,
    sessionId: issue.sessionId,
    sessionTitle: issue.sessionTitle,
    type: issue.type,
    title: issue.title,
    summary: issue.summary,
    status: issue.status,
    doubt: issue.doubt,
    ...(issue.severity ? { severity: issue.severity } : {}),
    customers: issue.customers,
    anchorMessageId: issue.anchorMessageId,
    anchorAt: new Date(issue.anchorAt).toISOString(),
    followUp: issue.followUp,
    ...(issue.followUpAt !== undefined
      ? { followUpAt: new Date(issue.followUpAt).toISOString() }
      : {}),
    autoDone: issue.autoDone,
    reopenCount: issue.reopenCount,
    ...(issue.resolvedAt !== undefined
      ? { resolvedAt: new Date(issue.resolvedAt).toISOString() }
      : {}),
    createdAt: new Date(issue.createdAt).toISOString(),
    updatedAt: new Date(issue.updatedAt).toISOString(),
    evidence: issue.evidence.map((evidence) => ({
      messageId: evidence.messageId,
      role: evidence.role,
      sender: evidence.sender,
      snippet: evidence.snippet,
      createdAt: new Date(evidence.createdAt).toISOString(),
    })),
  }));
  const payload = {
    schemaVersion: WECHAT_ISSUE_EXPORT_SCHEMA_VERSION,
    exportedAt: new Date(document.exportedAt).toISOString(),
    appVersion: document.appVersion,
    scope: { kind: "all" },
    issueCount: issues.length,
    issues,
  };
  return `${JSON.stringify(payload, null, 2)}\n`;
}

export function createWechatIssueExport(
  deps: WechatIssueExportDeps,
): WechatIssueExport {
  const now = deps.now ?? Date.now;
  return {
    async export(request) {
      // Admin first: a refused caller learns nothing about the ledger.
      const acting = await deps.requireAdmin();
      let envelope: unknown;
      try {
        envelope = await deps.readIssues({
          includeEvidence: true,
          limit: WECHAT_ISSUE_EXPORT_LIMIT,
        });
      } catch {
        throw unavailable();
      }
      // The host lists newest first; an over-long answer keeps its newest rows.
      const issues = readIssues(envelope).slice(0, WECHAT_ISSUE_EXPORT_LIMIT);
      if (issues.length === 0) {
        throw issueExportError(
          "WECHAT_EXPORT_EMPTY",
          "there are no issues to export",
        );
      }
      const at = now();
      const document: WechatIssueExportDocument = {
        issues,
        exportedAt: at,
        appVersion: deps.appVersion,
      };
      const content =
        request.format === "json"
          ? formatWechatIssueExportJson(document)
          : request.format === "csv"
            ? formatWechatIssueExportCsv(document)
            : formatWechatIssueExportMarkdown(document);
      const saved = await saveWechatExportFile(deps, {
        title: "Export WeChat issue ledger",
        suggestedName: exportFileName("wechat-issues", request.format, at),
        content,
        filters: exportFormatFilters(request.format),
        auditEntry: {
          kind: "export",
          operatorId: acting.operatorId,
          status: "ok",
          reasonCode: "issues",
          payload: JSON.stringify({
            target: "issues",
            format: request.format,
            issueCount: issues.length,
          }),
          at,
        },
      });
      if (saved.status === "canceled") return { status: "canceled" };
      const result = {
        status: "saved" as const,
        format: request.format,
        issueCount: issues.length,
        fileName: saved.fileName,
      };
      return saved.auditFailed ? { ...result, auditFailed: true } : result;
    },
  };
}
