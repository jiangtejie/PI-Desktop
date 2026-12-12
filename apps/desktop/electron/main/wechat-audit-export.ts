import type {
  WechatAuditExportRequest,
  WechatAuditExportResult,
  WechatAuditRow,
  WechatExportFormat,
  WechatOperatorSummary,
} from "@pi-desktop/shared";
import {
  csvRow,
  exportFileName,
  exportFormatFilters,
  saveWechatExportFile,
  type WechatExportFileDeps,
} from "./wechat-export";

/**
 * Audit-trail export (P2-1b).
 *
 * The Data page's current operator scope becomes a Markdown table or a JSON
 * document. The ledger list never carries the audit payload, so neither does
 * the export: rows are identifiers, status, reason, and timestamps only. The
 * formatter is pure; the service owns the injected admin gate, host read,
 * operator directory, save dialog, write, and audit append.
 */

export const WECHAT_AUDIT_EXPORT_LIMIT = 500;
export const WECHAT_AUDIT_EXPORT_SCHEMA_VERSION = 1;

export type WechatAuditExportScope =
  | { kind: "all" }
  | { kind: "operator"; operatorId: string; operatorName?: string };

export type WechatAuditExportDocument = {
  scope: WechatAuditExportScope;
  rows: WechatAuditRow[];
  operators: WechatOperatorSummary[];
  exportedAt: number;
  appVersion: string;
};

export type WechatAuditExportDeps = WechatExportFileDeps & {
  /** Main's unlocked-admin gate; runs before any ledger read. */
  requireAdmin(): Promise<{ operatorId: string }>;
  readAudit(params: { operatorId?: string; limit: number }): Promise<unknown>;
  readOperators(): Promise<WechatOperatorSummary[]>;
  appVersion: string;
  now?: () => number;
};

export type WechatAuditExport = {
  export(request: WechatAuditExportRequest): Promise<WechatAuditExportResult>;
};

function auditExportError(code: string, message: string): Error {
  return Object.assign(new Error(message), { errorCode: code, code });
}

function unavailable(): Error {
  return auditExportError(
    "WECHAT_EXPORT_UNAVAILABLE",
    "the audit trail could not be read for export",
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asAuditRow(value: unknown): WechatAuditRow {
  if (!isRecord(value)) throw unavailable();
  const {
    id,
    kind,
    operatorId,
    conversationId,
    messageId,
    decisionId,
    status,
    reasonCode,
    createdAt,
  } = value;
  const nullableText = (field: unknown): field is string | null =>
    field === null || typeof field === "string";
  if (
    typeof id !== "number" ||
    !Number.isFinite(id) ||
    typeof kind !== "string" ||
    !nullableText(operatorId) ||
    !nullableText(conversationId) ||
    !nullableText(messageId) ||
    !nullableText(decisionId) ||
    typeof status !== "string" ||
    !nullableText(reasonCode) ||
    typeof createdAt !== "number" ||
    !Number.isFinite(createdAt)
  ) {
    throw unavailable();
  }
  return {
    id,
    kind,
    operatorId,
    conversationId,
    messageId,
    decisionId,
    status,
    reasonCode,
    createdAt,
  };
}

function readAuditRows(envelope: unknown): WechatAuditRow[] {
  if (!isRecord(envelope) || !Array.isArray(envelope.rows)) {
    throw unavailable();
  }
  return envelope.rows.map(asAuditRow);
}

function operatorName(
  operatorId: string | null,
  operators: WechatOperatorSummary[],
): string | null {
  if (operatorId === null || operatorId === "") return null;
  return operators.find((operator) => operator.id === operatorId)?.name ?? null;
}

/** One Markdown table cell: single line, separators escaped, empty as a dash. */
function cell(value: string): string {
  const text = value.replace(/\s+/g, " ").trim();
  if (text === "") return "—";
  return text.replace(/\\/g, "\\\\").replace(/\|/g, "\\|");
}

function operatorLabel(
  operatorId: string | null,
  operators: WechatOperatorSummary[],
): string {
  if (operatorId === null || operatorId === "") return "System";
  return operatorName(operatorId, operators) ?? operatorId;
}

function scopeLabel(scope: WechatAuditExportScope): string {
  if (scope.kind === "all") return "All operators";
  return `Operator: ${scope.operatorName ?? scope.operatorId} (${scope.operatorId})`;
}

export function formatWechatAuditExportMarkdown(
  document: WechatAuditExportDocument,
): string {
  const lines = [
    "# WeChat audit export",
    "",
    `- Exported: ${new Date(document.exportedAt).toISOString()}`,
    `- Scope: ${scopeLabel(document.scope)}`,
    `- Rows: ${document.rows.length} (newest first)`,
    "",
    "---",
    "",
    "| Time | Kind | Operator | Status | Reason | Conversation |",
    "| --- | --- | --- | --- | --- | --- |",
  ];
  for (const row of document.rows) {
    lines.push(
      `| ${[
        new Date(row.createdAt).toISOString(),
        cell(row.kind),
        cell(operatorLabel(row.operatorId, document.operators)),
        cell(row.status),
        cell(row.reasonCode ?? "—"),
        cell(row.conversationId ?? "—"),
      ].join(" | ")} |`,
    );
  }
  return `${lines.join("\n")}\n`;
}

/** One row per audit entry; the payload is never part of the host list. */
export function formatWechatAuditExportCsv(
  document: WechatAuditExportDocument,
): string {
  const rows = [
    "Time,Kind,Operator,Status,Reason,Conversation",
    ...document.rows.map((row) =>
      csvRow([
        new Date(row.createdAt).toISOString(),
        row.kind,
        operatorLabel(row.operatorId, document.operators),
        row.status,
        row.reasonCode ?? "",
        row.conversationId ?? "",
      ]),
    ),
  ];
  return `${rows.join("\r\n")}\r\n`;
}

export function formatWechatAuditExportJson(
  document: WechatAuditExportDocument,
): string {
  const rows = document.rows.map((row) => {
    const name = operatorName(row.operatorId, document.operators);
    return {
      id: row.id,
      createdAt: new Date(row.createdAt).toISOString(),
      kind: row.kind,
      operator:
        row.operatorId === null || row.operatorId === ""
          ? null
          : {
              id: row.operatorId,
              ...(name && name !== row.operatorId ? { name } : {}),
            },
      status: row.status,
      reasonCode: row.reasonCode,
      conversationId: row.conversationId,
      messageId: row.messageId,
      decisionId: row.decisionId,
    };
  });
  const payload = {
    schemaVersion: WECHAT_AUDIT_EXPORT_SCHEMA_VERSION,
    exportedAt: new Date(document.exportedAt).toISOString(),
    appVersion: document.appVersion,
    scope: document.scope,
    rowCount: rows.length,
    rows,
  };
  return `${JSON.stringify(payload, null, 2)}\n`;
}

export function createWechatAuditExport(
  deps: WechatAuditExportDeps,
): WechatAuditExport {
  const now = deps.now ?? Date.now;
  return {
    async export(request) {
      // Admin first: a refused caller learns nothing about the ledger.
      const acting = await deps.requireAdmin();
      let envelope: unknown;
      try {
        envelope = await deps.readAudit({
          ...(request.operatorId ? { operatorId: request.operatorId } : {}),
          limit: WECHAT_AUDIT_EXPORT_LIMIT,
        });
      } catch {
        throw unavailable();
      }
      // The host lists newest first; an over-long answer keeps its newest rows.
      const rows = readAuditRows(envelope).slice(0, WECHAT_AUDIT_EXPORT_LIMIT);
      if (rows.length === 0) {
        throw auditExportError(
          "WECHAT_EXPORT_EMPTY",
          "there are no audit rows to export",
        );
      }
      // The directory only resolves display names; the ledger ids remain the
      // authoritative values, so a failed directory read degrades to ids
      // instead of failing the export.
      let operators: WechatOperatorSummary[] = [];
      try {
        operators = await deps.readOperators();
      } catch {
        operators = [];
      }
      const at = now();
      const name = request.operatorId
        ? operatorName(request.operatorId, operators)
        : null;
      const scope: WechatAuditExportScope = request.operatorId
        ? {
            kind: "operator",
            operatorId: request.operatorId,
            ...(name ? { operatorName: name } : {}),
          }
        : { kind: "all" };
      const document: WechatAuditExportDocument = {
        scope,
        rows,
        operators,
        exportedAt: at,
        appVersion: deps.appVersion,
      };
      const content =
        request.format === "json"
          ? formatWechatAuditExportJson(document)
          : request.format === "csv"
            ? formatWechatAuditExportCsv(document)
            : formatWechatAuditExportMarkdown(document);
      const stem = request.operatorId
        ? `wechat-audit-${name ?? request.operatorId}`
        : "wechat-audit-all";
      const saved = await saveWechatExportFile(deps, {
        title: "Export WeChat audit trail",
        suggestedName: exportFileName(stem, request.format, at),
        content,
        filters: exportFormatFilters(request.format),
        auditEntry: {
          kind: "export",
          operatorId: acting.operatorId,
          status: "ok",
          reasonCode: "audit",
          payload: JSON.stringify({
            target: "audit",
            format: request.format,
            rowCount: rows.length,
            operatorId: request.operatorId ?? null,
          }),
          at,
        },
      });
      if (saved.status === "canceled") return { status: "canceled" };
      const result = {
        status: "saved" as const,
        format: request.format,
        rowCount: rows.length,
        fileName: saved.fileName,
      };
      return saved.auditFailed ? { ...result, auditFailed: true } : result;
    },
  };
}
