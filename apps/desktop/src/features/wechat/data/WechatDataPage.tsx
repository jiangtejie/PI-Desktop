/**
 * Data page — the workstation audit trail (Phase A/A4).
 *
 * The ledger is Main-authoritative: host-core stores the rows, the operator
 * session decides who may read which slice, and every read here is one
 * sender-asserted `pi-desktop/wechat/audit.list` call. The page asks for the
 * 50-row page on mount, renders time (locale clock), kind, operator, status
 * and reason for each row, and resolves operator ids through the directory
 * with the raw id as the fallback. An administrator can export the current
 * operator scope; Main owns the gate, the bounded read, the save dialog, the
 * write, and the audit row.
 *
 * Role rules live in Main, not here: an operator's request never names a
 * ledger even when the local scope still remembers an admin filter, and a
 * cross-operator read with a lapsed admin window answers WECHAT_AUTH_REQUIRED.
 * That answer renders as the administrator unlock prompt — never as an empty
 * ledger — because the rows exist and the operator simply may not read them.
 * A shift switch resets the view and revokes the reads it interrupts (see
 * `audit-read-gate`): the previous operator's rows must neither stay on
 * screen nor arrive late once the gate lifts for the next one.
 *
 * `WechatDataView` is the SSR seam; `WechatDataPage` binds it to the operator
 * store. PINs live in the unlock form's local state for one request.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { IPC } from "@pi-desktop/shared";
import type {
  WechatAuditRow,
  WechatExportFormat,
  WechatOperatorSession,
  WechatOperatorSummary,
} from "@pi-desktop/shared";
import { IconRefresh } from "../../../components/icons";
import {
  Badge,
  Button,
  Field,
  Input,
  Panel,
  Select,
} from "../../../components/ui";
import { useAppStore } from "../../../stores/app-store";
import {
  operatorErrorCopyKey,
  pinReady,
  useWechatOperator,
} from "../../operators/use-wechat-operator";
import { wechatTimeLabel } from "../conversations/wechat-time";
import { invokeWechat, readWechatErrorCode, wechatErrorCopyKey } from "../wechat-api";
import {
  auditExportErrorCopyKey,
  exportWechatAudit,
} from "../wechat-audit-export-api";
import {
  exportWechatIssues,
  issueExportErrorCopyKey,
} from "../wechat-issue-export-api";
import {
  auditReadIsCurrent,
  beginAuditRead,
  invalidateAuditReads,
  newAuditReadGate,
} from "./audit-read-gate";

/** The page's read window; the host's own ledger cap stays 500. */
export const AUDIT_PAGE_LIMIT = 50;

/** Which ledger the page shows: the whole one, or one operator's. */
export type WechatDataScope =
  | { kind: "all" }
  | { kind: "operator"; operatorId: string };

export type WechatDataState = {
  scope: WechatDataScope;
  rows: WechatAuditRow[];
  /** True while a read is in flight; retained rows stay readable meanwhile. */
  loading: boolean;
  /** True once the current scope completed its first read. */
  loadedOnce: boolean;
  /** Stable failure code from the last read; null when healthy. */
  errorCode: string | null;
};

/**
 * The channel request for one read. Only an administrator may name a ledger;
 * every other session asks for the default page and Main scopes the answer to
 * the session's own operator id.
 */
export function auditReadParams(
  session: Pick<WechatOperatorSession, "role"> | null,
  scope: WechatDataScope,
): { limit: number; operatorId?: string } {
  return session?.role === "admin" && scope.kind === "operator"
    ? { operatorId: scope.operatorId, limit: AUDIT_PAGE_LIMIT }
    : { limit: AUDIT_PAGE_LIMIT };
}

/**
 * One row's operator cell: the directory name, the raw id when the operator
 * left the directory, or the system label for rows no operator wrote.
 */
export function auditOperatorName(
  operatorId: string | null,
  operators: WechatOperatorSummary[],
  systemLabel: string,
): string {
  if (operatorId === null || operatorId === "") return systemLabel;
  return operators.find((operator) => operator.id === operatorId)?.name ?? operatorId;
}

/** Badge tone for one stored status; unknown statuses stay neutral and honest. */
export function auditStatusTone(status: string): "success" | "warning" | "neutral" {
  if (status === "ok") return "success";
  if (status === "login_failed") return "warning";
  return "neutral";
}

/**
 * i18n key for one audit-read failure. Session codes keep their operator
 * copy; host and connection codes use the shared WeChat error table, which
 * also carries the unknown-code fallback.
 */
export function auditErrorCopyKey(code: string): string {
  switch (code) {
    case "WECHAT_AUTH_REQUIRED":
      return "operators.errorAuthRequired";
    case "WECHAT_FORBIDDEN":
      return "operators.errorForbidden";
    default:
      return wechatErrorCopyKey(code);
  }
}

function sameScope(a: WechatDataScope, b: WechatDataScope): boolean {
  if (a.kind === "all" || b.kind === "all") return a.kind === b.kind;
  return a.operatorId === b.operatorId;
}

const INITIAL_DATA_STATE: WechatDataState = {
  scope: { kind: "all" },
  rows: [],
  loading: false,
  loadedOnce: false,
  errorCode: null,
};

function AuditTable({
  rows,
  operators,
  loading,
}: {
  rows: WechatAuditRow[];
  operators: WechatOperatorSummary[];
  loading: boolean;
}) {
  const { t, i18n } = useTranslation();
  return (
    <div className="data-table-wrap">
      <table
        className="data-table"
        aria-label={t("privateDomain.data.tableLabel")}
        aria-busy={loading || undefined}
      >
        <thead>
          <tr>
            <th scope="col">{t("privateDomain.data.columnTime")}</th>
            <th scope="col">{t("privateDomain.data.columnKind")}</th>
            <th scope="col">{t("privateDomain.data.columnOperator")}</th>
            <th scope="col">{t("privateDomain.data.columnStatus")}</th>
            <th scope="col">{t("privateDomain.data.columnReason")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const time = wechatTimeLabel(row.createdAt, i18n.language);
            return (
              <tr key={row.id}>
                <td className="data-time">
                  {time ?? t("privateDomain.data.timeUnknown")}
                </td>
                <td>
                  <code>{row.kind}</code>
                </td>
                <td className="data-operator">
                  {auditOperatorName(
                    row.operatorId,
                    operators,
                    t("privateDomain.data.systemOperator"),
                  )}
                </td>
                <td>
                  <Badge tone={auditStatusTone(row.status)}>{row.status}</Badge>
                </td>
                <td>
                  {row.reasonCode === null ? (
                    <span className="data-none">—</span>
                  ) : (
                    <code>{row.reasonCode}</code>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** The locked-admin prompt shown instead of a body the caller may not read. */
function DataUnlockCard({
  busy,
  error,
  onUnlock,
}: {
  busy: boolean;
  error: string | null;
  onUnlock: (pin: string) => void;
}) {
  const { t } = useTranslation();
  const [pin, setPin] = useState("");
  const copyKey = operatorErrorCopyKey(error);
  return (
    <Panel className="data-unlock-card">
      <h2 className="data-unlock-title">{t("privateDomain.data.unlockTitle")}</h2>
      <p className="data-unlock-body">{t("privateDomain.data.unlockBody")}</p>
      <form
        className="data-unlock-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (!pinReady(pin) || busy) return;
          onUnlock(pin);
          setPin("");
        }}
      >
        <Field label={t("operators.pinLabel")}>
          <Input
            type="password"
            value={pin}
            autoComplete="current-password"
            aria-label={t("operators.pinLabel")}
            onChange={(event) => setPin(event.target.value)}
          />
        </Field>
        <Button type="submit" variant="primary" disabled={!pinReady(pin) || busy}>
          {t("privateDomain.data.unlockAction")}
        </Button>
      </form>
      {copyKey === null ? null : (
        <p className="data-unlock-error" role="alert">
          {t(copyKey)}
        </p>
      )}
    </Panel>
  );
}

export type WechatDataViewProps = {
  session: WechatOperatorSession | null;
  operators: WechatOperatorSummary[];
  state: WechatDataState;
  /** The operator store is processing an administrator unlock. */
  busy: boolean;
  /** Stable code from the last failed administrator unlock, not a read. */
  unlockError: string | null;
  onScopeChange: (scope: WechatDataScope) => void;
  onRefresh: () => void;
  onUnlock: (pin: string) => void;
  /** An audit export is in flight; the export controls stay disabled. */
  exporting: boolean;
  /** Export the current scope as the chosen format. */
  onExport: (format: WechatExportFormat) => void;
  /** An issue-ledger export is in flight; the export controls stay disabled. */
  exportingIssues: boolean;
  /** Export the whole issue ledger as the chosen format. */
  onExportIssues: (format: WechatExportFormat) => void;
};

/** The page's pure view: one session snapshot, one ledger state, intents. */
export function WechatDataView({
  session,
  operators,
  state,
  busy,
  unlockError,
  onScopeChange,
  onRefresh,
  onUnlock,
  exporting,
  onExport,
  exportingIssues,
  onExportIssues,
}: WechatDataViewProps) {
  const { t } = useTranslation();
  const [exportFormat, setExportFormat] =
    useState<WechatExportFormat>("markdown");
  const exportBusy = exporting || exportingIssues;
  const isAdmin = session?.role === "admin";
  // The whole-ledger read of a lapsed admin window is a permission answer,
  // not a failure: the rows exist and the PIN reopens the window.
  const unlockRequired = state.errorCode === "WECHAT_AUTH_REQUIRED" && isAdmin;

  let body: ReactNode;
  if (unlockRequired) {
    body = <DataUnlockCard busy={busy} error={unlockError} onUnlock={onUnlock} />;
  } else if (state.errorCode !== null) {
    body = (
      <>
        <p className="data-error" role="alert">
          <strong>{t("privateDomain.data.errorTitle")}</strong>{" "}
          {t(auditErrorCopyKey(state.errorCode))} <code>{state.errorCode}</code>
        </p>
        {state.rows.length > 0 ? (
          <AuditTable rows={state.rows} operators={operators} loading={state.loading} />
        ) : null}
      </>
    );
  } else if (state.rows.length > 0) {
    body = <AuditTable rows={state.rows} operators={operators} loading={state.loading} />;
  } else if (state.loading || !state.loadedOnce) {
    body = (
      <div className="private-domain-loading" role="status">
        {t("privateDomain.data.loading")}
      </div>
    );
  } else {
    body = (
      <div className="data-empty">
        <h2>{t("privateDomain.data.emptyTitle")}</h2>
        <p>{t("privateDomain.data.emptyBody")}</p>
      </div>
    );
  }

  return (
    <div className="data-page">
      <header className="data-header">
        <div className="data-header-copy">
          <h1>{t("privateDomain.data.title")}</h1>
          <p>{t("privateDomain.data.subtitle")}</p>
        </div>
        <Button size="sm" variant="secondary" disabled={state.loading} onClick={onRefresh}>
          <IconRefresh size={14} aria-hidden />
          {t("privateDomain.data.refresh")}
        </Button>
      </header>

      {isAdmin ? (
        <div className="data-filter" role="group" aria-label={t("privateDomain.data.filterLabel")}>
          <Button
            size="sm"
            variant="ghost"
            className="data-filter-chip"
            aria-pressed={state.scope.kind === "all"}
            onClick={() => onScopeChange({ kind: "all" })}
          >
            {t("privateDomain.data.filterAll")}
          </Button>
          {operators.map((operator) => (
            <Button
              key={operator.id}
              size="sm"
              variant="ghost"
              className="data-filter-chip"
              aria-pressed={
                state.scope.kind === "operator" && state.scope.operatorId === operator.id
              }
              onClick={() => onScopeChange({ kind: "operator", operatorId: operator.id })}
            >
              {operator.name}
            </Button>
          ))}
        </div>
      ) : null}

      <Panel className="data-export-card">
        <h2>{t("privateDomain.data.exportTitle")}</h2>
        {isAdmin ? (
          <>
            <p>{t("privateDomain.data.exportHint")}</p>
            <div className="data-export-controls">
              <Select
                className="data-export-format"
                aria-label={t("privateDomain.data.exportFormatLabel")}
                value={exportFormat}
                disabled={exportBusy}
                onChange={(event) => {
                  const value = event.target.value;
                  setExportFormat(
                    value === "json" ? "json" : value === "csv" ? "csv" : "markdown",
                  );
                }}
              >
                <option value="markdown">
                  {t("privateDomain.export.markdown")}
                </option>
                <option value="json">{t("privateDomain.export.json")}</option>
                <option value="csv">{t("privateDomain.export.csv")}</option>
              </Select>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={exportBusy}
                onClick={() => onExport(exportFormat)}
              >
                {exporting
                  ? t("privateDomain.data.exporting")
                  : t("privateDomain.data.exportAuditAction")}
              </Button>
            </div>
            <p className="data-export-hint">
              {t("privateDomain.data.exportIssuesHint")}
            </p>
            <div className="data-export-controls">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={exportBusy}
                onClick={() => onExportIssues(exportFormat)}
              >
                {exportingIssues
                  ? t("privateDomain.data.exporting")
                  : t("privateDomain.data.exportIssuesAction")}
              </Button>
            </div>
            <p className="data-export-unlock">
              {t("privateDomain.data.exportUnlockHint")}
            </p>
          </>
        ) : (
          <p>{t("privateDomain.data.exportForbidden")}</p>
        )}
      </Panel>

      {body}
    </div>
  );
}

/**
 * The page binding: the store's session and directory, the ledger reads, the
 * administrator unlock, and the current-scope audit export.
 */
export function WechatDataPage() {
  const { t } = useTranslation();
  const showToast = useAppStore((store) => store.showToast);
  const [exporting, setExporting] = useState(false);
  const [exportingIssues, setExportingIssues] = useState(false);
  const session = useWechatOperator((state) => state.session);
  const operators = useWechatOperator((state) => state.operators);
  const busy = useWechatOperator((state) => state.busy);
  const unlockError = useWechatOperator((state) => state.error);
  const adminUnlock = useWechatOperator((state) => state.adminUnlock);
  const [state, setState] = useState<WechatDataState>(INITIAL_DATA_STATE);
  // One read owns the body: a slow answer for an older scope or shift must
  // never overwrite what the current read painted. Every reset revokes the
  // claims it interrupts, so a departing read cannot commit after the rows
  // it would have painted were dropped.
  const gate = useRef(newAuditReadGate());

  const load = useCallback(async (next: WechatDataScope) => {
    const readId = beginAuditRead(gate.current);
    setState((current) =>
      sameScope(current.scope, next)
        ? { ...current, loading: true, errorCode: null }
        : { scope: next, rows: [], loading: true, loadedOnce: false, errorCode: null },
    );
    try {
      // The role is read from the live store at request time: a stale render
      // never decides which ledger the request may name.
      const params = auditReadParams(useWechatOperator.getState().session, next);
      const result = await invokeWechat<{ rows: WechatAuditRow[] }>(
        IPC.invoke.wechatAuditList,
        params,
      );
      if (!auditReadIsCurrent(gate.current, readId)) return;
      const rows = Array.isArray(result?.rows) ? result.rows : [];
      setState({ scope: next, rows, loading: false, loadedOnce: true, errorCode: null });
    } catch (error) {
      if (!auditReadIsCurrent(gate.current, readId)) return;
      const code = readWechatErrorCode(error) ?? "WECHAT_RESTARTING";
      setState((current) => ({ ...current, loading: false, loadedOnce: true, errorCode: code }));
    }
  }, []);

  const sessionOperatorId = session?.operatorId ?? null;
  const previousOperatorId = useRef(sessionOperatorId);
  useEffect(() => {
    const switched = previousOperatorId.current !== sessionOperatorId;
    previousOperatorId.current = sessionOperatorId;
    if (switched) {
      // The gate covers the page and a new shift owns a fresh ledger view:
      // whatever the departing shift has in flight loses its claim here, so a
      // later answer never repaints another operator's rows.
      invalidateAuditReads(gate.current);
      setState(INITIAL_DATA_STATE);
    }
    if (sessionOperatorId === null) return;
    void load({ kind: "all" });
  }, [sessionOperatorId, load]);

  // A page torn down mid-read leaves no claim behind to commit into.
  useEffect(() => () => invalidateAuditReads(gate.current), []);

  const unlock = async (pin: string) => {
    // The admin window is Main-side truth: only a successful unlock re-reads
    // the whole ledger; a failed one keeps the prompt with its stable copy.
    const ok = await adminUnlock(pin);
    if (ok) await load(state.scope);
  };

  // The scope and format are fixed at click time; Main owns the dialog, the
  // write, and the export audit row. A canceled dialog stays quiet, and a
  // successful export re-reads the same scope so its new ledger row appears.
  const handleExport = async (format: WechatExportFormat) => {
    if (exporting) return;
    const scope = state.scope;
    setExporting(true);
    try {
      const result = await exportWechatAudit({
        ...(scope.kind === "operator" ? { operatorId: scope.operatorId } : {}),
        format,
      });
      if (result.status !== "saved") return;
      if (result.auditFailed) {
        showToast(
          t("privateDomain.export.auditFailed", { fileName: result.fileName }),
          { variant: "error" },
        );
        return;
      }
      showToast(
        t("privateDomain.export.saved", { fileName: result.fileName }),
        { variant: "success" },
      );
      void load(scope);
    } catch (error) {
      showToast(t(auditExportErrorCopyKey(readWechatErrorCode(error))), {
        variant: "error",
      });
    } finally {
      setExporting(false);
    }
  };

  // The issue ledger is account-wide; the chosen format is shared with the
  // audit export. A successful export appends its own audit row, so the same
  // scope is re-read afterwards.
  const handleExportIssues = async (format: WechatExportFormat) => {
    if (exportingIssues) return;
    setExportingIssues(true);
    try {
      const result = await exportWechatIssues(format);
      if (result.status !== "saved") return;
      if (result.auditFailed) {
        showToast(
          t("privateDomain.export.auditFailed", { fileName: result.fileName }),
          { variant: "error" },
        );
        return;
      }
      showToast(
        t("privateDomain.export.saved", { fileName: result.fileName }),
        { variant: "success" },
      );
      void load(state.scope);
    } catch (error) {
      showToast(t(issueExportErrorCopyKey(readWechatErrorCode(error))), {
        variant: "error",
      });
    } finally {
      setExportingIssues(false);
    }
  };

  return (
    <div className="data-surface">
      <WechatDataView
        session={session}
        operators={operators}
        state={state}
        busy={busy}
        unlockError={unlockError}
        onScopeChange={(next) => void load(next)}
        onRefresh={() => void load(state.scope)}
        onUnlock={(pin) => void unlock(pin)}
        exporting={exporting}
        onExport={(format) => void handleExport(format)}
        exportingIssues={exportingIssues}
        onExportIssues={(format) => void handleExportIssues(format)}
      />
    </div>
  );
}
