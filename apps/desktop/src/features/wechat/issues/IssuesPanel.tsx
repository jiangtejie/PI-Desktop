/**
 * The side panel's issues destination.
 *
 * Presentational by design: it renders one `WechatIssuesState` snapshot —
 * watch rows, issues, the failure code, the analysis flag — plus the scope,
 * the engine switch, and intent callbacks, so every state is reachable
 * without the preload bridge: the engine being off, the open conversation not
 * being watched, three grouped tabs with their cards, and a stable failure.
 *
 * Grouping follows the stored status: `open`, `done`, and `stalled` are the
 * three tabs; a dismissed (archived) issue leaves all of them. The head keeps
 * the tab strip and the analyse action fixed, and the body below it is the
 * panel's single scroll region, so neither the tabs nor the action scroll
 * away while the cards do.
 *
 * The first refresh owns the panel body only until a refresh has actually
 * answered (`loadedOnce`): while it is in flight and nothing is retained yet,
 * the panel says it is loading instead of flashing the unwatched or
 * global-empty state, because the stored watch rows decide which of those
 * states is even true. Once an answer has landed, a later poll keeps the real
 * state even when the account has no watch rows or issues. The all scope has
 * no single conversation, so an empty tab there is neutral ("Nothing here")
 * when the scope holds issues elsewhere, a wholly empty scope explains how to
 * start, and a card names its own conversation. The session scope's
 * watched-empty state also repeats when this conversation was last analysed,
 * from the same watch row the thread head's toggle reads. Watching is the
 * reading pane head's chip — the panel's not-watched state explains it and
 * keeps only the one-off Analyse now action, so the watch intent has a single
 * entry point.
 *
 * An evidence point is a button: selecting one asks the workbench to open
 * that message through the message-search focus path, which centers and tints
 * the row in the reading pane. Cards keep the issue's own title, summary,
 * type, flags, and moment as plain text — never markup.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  WechatIssue,
  WechatIssueType,
} from "@pi-desktop/shared";
import { Button } from "../../../components/ui";
import { wechatTimeLabel } from "../conversations/wechat-time";
import type { WechatIssuesState } from "./use-wechat-issues";

export type IssuesScope =
  | { kind: "session"; sessionId: string; sessionTitle: string; watched: boolean }
  | { kind: "all" };

type IssuesTab = "open" | "done" | "stalled";

const TABS: readonly IssuesTab[] = ["open", "done", "stalled"];

/** Literal catalog keys per tab / type, so the parity scan sees every key. */
const TAB_LABEL_KEYS: Record<IssuesTab, string> = {
  open: "privateDomain.issues.tab.open",
  done: "privateDomain.issues.tab.done",
  stalled: "privateDomain.issues.tab.stalled",
};

const TYPE_LABEL_KEYS: Record<WechatIssueType, string> = {
  complaint: "privateDomain.issues.type.complaint",
  aftersales: "privateDomain.issues.type.aftersales",
  logistics: "privateDomain.issues.type.logistics",
  price: "privateDomain.issues.type.price",
  inquiry: "privateDomain.issues.type.inquiry",
  suggestion: "privateDomain.issues.type.suggestion",
  other: "privateDomain.issues.type.other",
};

const TAB_IDS: Record<IssuesTab, string> = {
  open: "wechat-issues-tab-open",
  done: "wechat-issues-tab-done",
  stalled: "wechat-issues-tab-stalled",
};

const BODY_ID = "wechat-issues-body";

/** Groups one issue list by the three tab statuses; archived leaves all. */
export function groupIssuesByStatus(
  issues: WechatIssue[],
): Record<IssuesTab, WechatIssue[]> {
  return {
    open: issues.filter((issue) => issue.status === "open"),
    done: issues.filter((issue) => issue.status === "done"),
    stalled: issues.filter((issue) => issue.status === "stalled"),
  };
}

export function IssuesPanel({
  scope,
  state,
  engineEnabled,
  onAnalyze,
  onSetStatus,
  onJump,
}: {
  scope: IssuesScope;
  state: WechatIssuesState;
  engineEnabled: boolean;
  onAnalyze: (sessionId: string, sessionTitle: string) => void;
  onSetStatus: (issueId: string, status: "open" | "done" | "archived") => void;
  onJump: (issue: WechatIssue, messageId: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language;
  const [tab, setTab] = useState<IssuesTab>("open");
  // A stable failure stays visible wherever the panel is: a failed watch or
  // status write must never leave the user without feedback.
  const errorNotice =
    state.errorCode === null ? null : (
      <p className="issues-error" role="alert">
        <strong>{t("privateDomain.issues.errorTitle")}</strong>{" "}
        {t("privateDomain.issues.errorBody")} <code>{state.errorCode}</code>
      </p>
    );
  if (!engineEnabled) {
    return (
      <div className="issues-panel">
        <div className="issues-body is-empty">
          <div className="issues-empty">
            <h3>{t("privateDomain.issues.engineOffTitle")}</h3>
            <p>{t("privateDomain.issues.engineOffBody")}</p>
          </div>
        </div>
      </div>
    );
  }
  // The hook's first refresh has not answered and nothing is retained: the
  // stored watch rows are unknown, so neither the unwatched state nor the
  // global empty state may flash before the answer lands. `loadedOnce` keeps
  // later polls out of this state, so an empty account never flashes the note
  // again on its 60 s refresh.
  if (
    state.loading &&
    !state.loadedOnce &&
    state.sessions.length === 0 &&
    state.issues.length === 0
  ) {
    return (
      <div className="issues-panel">
        <div className="issues-body is-empty">
          <p className="private-domain-loading" role="status">
            {t("privateDomain.issues.loading")}
          </p>
        </div>
      </div>
    );
  }
  if (scope.kind === "session" && !scope.watched) {
    return (
      <div className="issues-panel">
        <div className="issues-body is-empty">
          {errorNotice}
          <div className="issues-empty">
            <h3>{t("privateDomain.issues.emptyNotWatchedTitle")}</h3>
            <p>{t("privateDomain.issues.emptyNotWatchedBody")}</p>
            <div className="issues-empty-actions">
              <Button
                size="sm"
                variant="secondary"
                disabled={state.analyzing}
                onClick={() => onAnalyze(scope.sessionId, scope.sessionTitle)}
              >
                {state.analyzing
                  ? t("privateDomain.issues.analyzing")
                  : t("privateDomain.issues.analyze")}
              </Button>
            </div>
          </div>
        </div>
      </div>
    );
  }
  const scoped =
    scope.kind === "session"
      ? state.issues.filter((issue) => issue.sessionId === scope.sessionId)
      : state.issues;
  const groups = groupIssuesByStatus(scoped);
  // The all scope has no single conversation to speak for: an empty tab there
  // says nothing else lives in this tab, and only a wholly empty scope
  // explains how to start instead of promising automatic analysis for the
  // open conversation.
  const emptyGlobal = scope.kind === "all";
  const scopeEmpty = emptyGlobal && scoped.length === 0;
  // The watched-empty state repeats the last analysis moment from the same
  // watch row the thread head's toggle reads; an absent row or a stored zero
  // has nothing to say.
  const watchRow =
    scope.kind === "session"
      ? state.sessions.find((row) => row.sessionId === scope.sessionId)
      : undefined;
  const lastAnalyzed =
    watchRow?.lastAnalyzedAt === undefined
      ? null
      : wechatTimeLabel(watchRow.lastAnalyzedAt, locale);
  // The host serializes an absent stamp as `lastError: null` (an optional
  // Rust string without `skip_serializing_if`), so only a non-empty string is
  // a recorded failure; `undefined`, `null`, and "" all mean "no failure".
  const lastErrorCode =
    typeof watchRow?.lastError === "string" && watchRow.lastError.length > 0
      ? watchRow.lastError
      : null;
  return (
    <div className="issues-panel">
      <header className="issues-panel-head">
        <div className="issues-tabs" role="tablist">
          {TABS.map((key) => (
            <button
              key={key}
              type="button"
              role="tab"
              id={TAB_IDS[key]}
              aria-controls={BODY_ID}
              aria-selected={tab === key}
              onClick={() => setTab(key)}
            >
              {t(TAB_LABEL_KEYS[key])}
              <span className="issues-tab-count">{groups[key].length}</span>
            </button>
          ))}
        </div>
        {scope.kind === "session" ? (
          <Button
            size="sm"
            variant="secondary"
            disabled={state.analyzing}
            onClick={() => onAnalyze(scope.sessionId, scope.sessionTitle)}
          >
            {state.analyzing
              ? t("privateDomain.issues.analyzing")
              : t("privateDomain.issues.analyze")}
          </Button>
        ) : null}
      </header>
      <div
        className={
          groups[tab].length === 0 ? "issues-body is-empty" : "issues-body"
        }
        id={BODY_ID}
        role="tabpanel"
        aria-labelledby={TAB_IDS[tab]}
      >
        {errorNotice}
        {groups[tab].length === 0 ? (
          <div className="issues-empty">
            {emptyGlobal ? (
              scopeEmpty ? (
                <>
                  <h3>{t("privateDomain.issues.emptyGlobalTitle")}</h3>
                  <p>{t("privateDomain.issues.emptyGlobalBody")}</p>
                </>
              ) : (
                <>
                  <h3>{t("privateDomain.issues.emptyTabTitle")}</h3>
                  <p>{t("privateDomain.issues.emptyTabBody")}</p>
                </>
              )
            ) : (
              <>
                <h3>{t("privateDomain.issues.emptyWatchedTitle")}</h3>
                <p>{t("privateDomain.issues.emptyWatchedBody")}</p>
                {lastAnalyzed === null ? null : (
                  <p className="issues-last-analyzed">
                    {t("privateDomain.issues.lastAnalyzed", {
                      time: lastAnalyzed,
                    })}
                  </p>
                )}
                {/* The automatic pass records a stable failure code on the
                    watch row; the empty state repeats it as a quiet line so a
                    silent retry loop is visible. The alert stays reserved for
                    IPC failures above. */}
                {lastErrorCode === null ? null : (
                  <p className="issues-last-error">
                    {/* "Last analysis failed (CODE)"; the code keeps its own element. */}
                    {t("privateDomain.issues.lastErrorLine")} (<code>{lastErrorCode}</code>)
                  </p>
                )}
              </>
            )}
          </div>
        ) : null}
        <ul className="issues-list">
          {groups[tab].map((issue) => {
            const time = wechatTimeLabel(issue.anchorAt, locale);
            return (
              <li key={issue.id} className="issues-card">
                <div className="issues-card-head">
                  <span className="issues-type">{t(TYPE_LABEL_KEYS[issue.type])}</span>
                  <span className="issues-title">{issue.title}</span>
                </div>
                <span className="issues-summary">{issue.summary}</span>
                {scope.kind === "all" ? (
                  <span className="issues-session">{issue.sessionTitle}</span>
                ) : null}
                <span className="issues-meta">
                  {issue.doubt ? (
                    <em className="issues-flag is-warn">
                      {t("privateDomain.issues.doubt")}
                    </em>
                  ) : null}
                  {issue.followUp ? (
                    <em className="issues-flag">{t("privateDomain.issues.followUp")}</em>
                  ) : null}
                  {issue.autoDone ? (
                    <em className="issues-flag is-quiet">
                      {t("privateDomain.issues.autoDone")}
                    </em>
                  ) : null}
                  <time
                    dateTime={
                      time === null
                        ? undefined
                        : new Date(issue.anchorAt).toISOString()
                    }
                  >
                    {time ??
                      t("privateDomain.conversations.messageTimeUnknown")}
                  </time>
                </span>
                <div className="issues-actions">
                  {issue.status === "open" ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => onSetStatus(issue.id, "done")}
                    >
                      {t("privateDomain.issues.markDone")}
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => onSetStatus(issue.id, "open")}
                    >
                      {t("privateDomain.issues.reopen")}
                    </Button>
                  )}
                  {issue.doubt ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        if (window.confirm(t("privateDomain.issues.dismissConfirm"))) {
                          onSetStatus(issue.id, "archived");
                        }
                      }}
                    >
                      {t("privateDomain.issues.dismiss")}
                    </Button>
                  ) : null}
                </div>
                {issue.evidence.length > 0 ? (
                  <ol
                    className="issues-evidence"
                    aria-label={t("privateDomain.issues.evidence")}
                  >
                    {issue.evidence.map((point) => (
                      <li key={point.messageId}>
                        <button
                          type="button"
                          onClick={() => onJump(issue, point.messageId)}
                        >
                          <span className="issues-evidence-sender">{point.sender}</span>
                          <span className="issues-evidence-snippet">{point.snippet}</span>
                        </button>
                      </li>
                    ))}
                  </ol>
                ) : null}
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
