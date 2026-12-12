import { useTranslation } from "react-i18next";
import type {
  WechatMessageKind,
  WechatMessageSearchHit,
  WechatMessageSemantic,
  WechatSessionKind,
  WechatSessionSummary,
} from "@pi-desktop/shared";
import { Badge, Button, Input, SegmentedControl, TooltipButton } from "../../../components/ui";
import { IconChevronLeft, IconListChecks, IconRefresh } from "../../../components/icons";
import { WechatActionErrorNotice } from "../WechatActionErrorNotice";
import { wechatErrorCopyKey } from "../wechat-api";
import { isWaitingForReply, sortWaitingFirst } from "./conversation-waiting";
import type { ConversationListFilter } from "./conversation-waiting";
import { isMediaPlaceholderText } from "./wechat-media-text";
import { HighlightedText } from "./conversation-highlight";
import { ConversationAvatar } from "./conversation-avatar";
import { wechatListTimeLabel, wechatTimeLabel } from "./wechat-time";

/**
 * The Conversations workbench's session column.
 *
 * Presentational by design: it renders one controller snapshot and forwards
 * user intent, so every state (first load, empty account, rows, a stable
 * failure) is reachable without the preload bridge. The rows keep the
 * service's last-activity order; the conversation kind is a badge on the row,
 * never a section heading, because the list is the reading order the data
 * source already decided. Selecting a row asks the caller to load its thread.
 *
 * The head carries the caller-controlled search field: the list owns no query
 * state and issues no reads, it only renders the text and forwards typing. A
 * non-blank query with no results is a search miss, not an empty account, so
 * it gets its own copy and never the "open a conversation in WeChat" guidance;
 * the caller's query-aware Retry stays off that body because there is nothing
 * to re-read until the query or the account changes.
 *
 * A query splits the column into its two result kinds: the session rows under
 * their own "Conversations" section heading and, when the message-body search
 * has hits, a pending read, or a hint, the same list's "Messages" section. A
 * pending session read keeps its section too, with a quiet status line when
 * nothing is retained yet, so arrived message hits never hide the other
 * read's progress. A hit is a button (session title, sender, snippet, time)
 * because selecting it opens that session, not the message; the snippet is
 * bounded by the service and ellipsized by the border. Both sections share
 * one scroll container, so the column scrolls as a whole instead of growing a
 * second scroller per section.
 *
 * The message search owns its loading and failure fields. A hit, an in-flight
 * read, or a hint decides whether the Messages section exists; retained hits
 * stay on screen while a newer read loads and only mark the section busy. The
 * list's main alert is reserved for the sessions failure: `WECHAT_INDEX_NOT_READY`
 * renders the muted unavailable note (the account has no FTS index), and any
 * other message-search code renders its stable copy and code in the same
 * muted note, never the alert. The no-match body waits for both reads, so a
 * pending or failed message search cannot read as a completed miss.
 *
 * A refresh keeps the previous sessions on screen (the controller retains
 * them), so `loading` with rows only marks the list `aria-busy` instead of
 * blanking it; the loading row is reserved for a load with nothing to retain.
 * A failure renders above whatever body the snapshot has: above the retained
 * rows during a refresh, above the loading row, and in place of the empty
 * state, which must never read as "no conversations" while a read failed.
 *
 * The caller may hand the list a per-session open-issue count map (derived
 * from the smart-issue hook, never read here): a row with open issues shows a
 * quiet brand count before its unread badge, so the two counts line up down
 * the column. The count repeats the unread badge's assistive pattern — a
 * visually hidden label beside an `aria-hidden` number — because an
 * `aria-label` on a generic span is not reliably exposed by screen readers.
 *
 * The plain column also carries the waiting-for-reply filter: one shared
 * `SegmentedControl` above the rows with All and Waiting (and the waiting
 * count), driven by the caller's mode and the pure `conversation-waiting`
 * rule. Waiting mode keeps the rows the rule names, longest wait first, and a
 * wait list with nothing in it explains itself instead of reusing the account
 * empty state. Rows stay the same selectable buttons in both modes, and a
 * query keeps its dedicated sections — the filter is a view of the unqueried
 * column, never a second search.
 *
 * Official accounts are not rows of their own in the unqueried All column: one
 * folder row stands at the latest official message, aggregates their unread
 * count, and opens a scoped official-account sublist with a back action. A
 * query or the waiting queue keeps the normal rows so an account stays
 * findable and the reply queue stays customer-only.
 */
export type ConversationListProps = {
  sessions: WechatSessionSummary[];
  /** The page is full: older conversations are not part of this read. */
  sessionsCapped?: boolean;
  activeSessionId: string | null;
  loading: boolean;
  errorCode?: string | null;
  /** The search text currently in the field, owned by the caller. */
  query: string;
  onQueryChange: (query: string) => void;
  onSelect: (sessionId: string) => void;
  onRetry: () => void;
  /**
   * The active row filter, owned by the caller so a refresh keeps the mode
   * the operator chose. Defaults to All.
   */
  listFilter?: ConversationListFilter;
  onListFilterChange?: (filter: ConversationListFilter) => void;
  /**
   * Watched session ids from the issue hook; a watched group waits on an
   * inbound last message even when it is read. Absent means none watched.
   */
  watchedSessionIds?: ReadonlySet<string>;
  /** Message-body hits for the typed query; retained while a search loads. */
  messageHits: WechatMessageSearchHit[];
  messageSearchLoading: boolean;
  /** The message search's own failure code; never the list's alert. */
  messageSearchErrorCode: string | null;
  /**
   * Opens the hit's session. The hit carries the session title the filtered
   * rows may not, so the whole hit travels instead of a bare id.
   */
  onSelectMessageHit: (hit: WechatMessageSearchHit) => void;
  /**
   * Open smart issues per session id, derived by the caller from the issue
   * hook's open rows. A missing entry (or zero) shows no indicator.
   */
  issueCounts?: Record<string, number>;
  /**
   * The all-scope issues entry offered while no conversation is open. The
   * reading pane's head owns the conversation-scoped entry, so the two never
   * coexist: this one appears only when there is no open conversation, and it
   * toggles the panel because the panel itself carries no close control.
   */
  allIssuesAction?: { count: number; pressed: boolean; onToggle: () => void };
  /** True while the column shows the official-account folder instead of the list. */
  officialFolderOpen?: boolean;
  /** Opens the official-account folder from its collapsed row. */
  onOpenOfficialFolder?: () => void;
  /** Returns from the official-account folder to the conversation list. */
  onCloseOfficialFolder?: () => void;
};

/** Literal catalog keys per kind, so the parity scan sees every key. */
const KIND_LABEL_KEYS: Record<WechatSessionKind, string> = {
  group: "privateDomain.conversations.group",
  direct: "privateDomain.conversations.direct",
  official: "privateDomain.conversations.official",
};

/** Literal preview labels for a media last message. */
const MEDIA_PREVIEW_KEYS: Partial<Record<WechatMessageKind, string>> = {
  image: "privateDomain.conversations.previewImage",
  voice: "privateDomain.conversations.previewVoice",
  video: "privateDomain.conversations.previewVideo",
  file: "privateDomain.conversations.previewFile",
};

/** Semantic labels for the last row when its raw text is not the preview. */
const SEMANTIC_PREVIEW_KEYS: Record<WechatMessageSemantic, string> = {
  system: "privateDomain.conversations.systemMessage",
  forward: "privateDomain.conversations.forwardedChat",
  app: "privateDomain.conversations.appMessage",
  sticker: "privateDomain.conversations.sticker",
};

const TITLE_ID = "wechat-conversation-list-title";
const SESSIONS_SECTION_ID = "wechat-conversation-list-sessions-title";
const MESSAGES_SECTION_ID = "wechat-conversation-list-messages-title";
const FOLDER_TITLE_ID = "wechat-official-folder-title";

/** One shared empty set, so an unwatched list never allocates per render. */
const NO_WATCHED: ReadonlySet<string> = new Set();

export function ConversationList({
  sessions,
  sessionsCapped = false,
  activeSessionId,
  loading,
  errorCode = null,
  query,
  onQueryChange,
  onSelect,
  onRetry,
  listFilter = "all",
  onListFilterChange = () => undefined,
  watchedSessionIds = NO_WATCHED,
  messageHits,
  messageSearchLoading,
  messageSearchErrorCode,
  onSelectMessageHit,
  issueCounts,
  allIssuesAction,
  officialFolderOpen = false,
  onOpenOfficialFolder = () => undefined,
  onCloseOfficialFolder = () => undefined,
}: ConversationListProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language;
  const searching = query.trim().length > 0;
  // The Messages section exists for hits, a pending read, or a hint; without
  // any of them a query's results are the session rows alone.
  const showMessagesSection =
    searching &&
    (messageHits.length > 0 || messageSearchLoading || messageSearchErrorCode !== null);
  // A pending session read under a query keeps the sessions section on screen
  // with a status line instead of being suppressed, so it stays visible beside
  // message hits that already arrived.
  const showSessionsSection = searching && (sessions.length > 0 || loading);
  const sessionsPending = searching && loading && sessions.length === 0;
  // The loading row is reserved for an unqueried read with nothing to retain:
  // a query renders its sections, including the pending-sessions status line.
  const showLoadingRow = loading && sessions.length === 0 && !searching;
  // A miss is complete only when both reads finished without a result: a
  // pending read and a message-search hint each own their section instead.
  const showNoMatch =
    searching &&
    !showSessionsSection &&
    !showMessagesSection &&
    errorCode === null &&
    !loading;
  // The waiting rule is pure; the list only chooses its rows and order.
  const waitingSessions = sessions.filter((session) =>
    isWaitingForReply(session, watchedSessionIds),
  );
  const waitingCount = waitingSessions.length;
  // Official accounts collapse into one folder row so subscription traffic does
  // not push customer conversations down the column. The folder is only for
  // the unqueried All view; a search or the waiting queue keeps its own rows.
  const officialSessions = sessions.filter((session) => session.kind === "official");
  const officialLatest = officialSessions.reduce<WechatSessionSummary | null>(
    (latest, session) =>
      latest === null || session.lastMessageAt > latest.lastMessageAt
        ? session
        : latest,
    null,
  );
  const officialUnread = officialSessions.reduce(
    (sum, session) => sum + session.unread,
    0,
  );
  const officialFolderAvailable =
    !searching && listFilter === "all" && officialSessions.length > 0;
  const officialFolderView = officialFolderAvailable && officialFolderOpen;
  const mainSessions = sessions.filter((session) => session.kind !== "official");
  type PlainEntry =
    | { kind: "session"; session: WechatSessionSummary }
    | { kind: "official-folder" };
  // All keeps the service's last-activity order; Waiting is the reply queue,
  // longest wait first. The filter row itself lives in the plain-column body
  // below, so a query's dedicated sections never stack with it.
  const plainEntries: PlainEntry[] =
    listFilter === "waiting"
      ? sortWaitingFirst(waitingSessions).map((session) => ({
          kind: "session",
          session,
        }))
      : mainSessions.map((session) => ({ kind: "session", session }));
  if (officialFolderAvailable && !officialFolderOpen && officialLatest !== null) {
    const folderAt = officialLatest.lastMessageAt;
    const index = plainEntries.findIndex(
      (entry) => entry.kind === "session" && entry.session.lastMessageAt < folderAt,
    );
    plainEntries.splice(index === -1 ? plainEntries.length : index, 0, {
      kind: "official-folder",
    });
  }
  const folderActive =
    activeSessionId !== null &&
    officialSessions.some((session) => session.id === activeSessionId);
  // One row renderer for both bodies: the plain column and the searching
  // session section must never drift on markup, badges, or the time label.
  const renderSessionRow = (
    session: WechatSessionSummary,
    options: { showKind?: boolean } = {},
  ) => {
    const showKind = options.showKind !== false;
    const active = session.id === activeSessionId;
    // Today shows the clock and yesterday the localized word; anything older
    // stays a short date, so the trailing column never crowds the title.
    const time = wechatListTimeLabel(session.lastMessageAt, locale, {
      yesterday: t("privateDomain.conversations.timeYesterday"),
    });
    const kindLabel = t(KIND_LABEL_KEYS[session.kind]);
    const rawPreview = session.lastMessagePreview?.trim();
    // WeChat's media preview is `[图片] <cached name>`; the list shows the kind
    // instead, while a real caption still reads as the preview.
    const previewKind = session.lastMessageKind;
    const semanticPreviewKey =
      session.lastMessageSemantic === undefined
        ? undefined
        : SEMANTIC_PREVIEW_KEYS[session.lastMessageSemantic];
    const mediaPreviewKey =
      previewKind !== undefined &&
      rawPreview !== undefined &&
      isMediaPlaceholderText(rawPreview, previewKind)
        ? MEDIA_PREVIEW_KEYS[previewKind]
        : undefined;
    const preview =
      semanticPreviewKey !== undefined
        ? t(semanticPreviewKey)
        : mediaPreviewKey !== undefined
          ? t(mediaPreviewKey)
          : rawPreview;
    // Open smart issues from the issue hook; zero stays off the row.
    const issueCount = issueCounts?.[session.id] ?? 0;
    // The second line prefers the retained last-message preview; a group row
    // prefixes its sender. Without a preview the kind label keeps the row
    // from reading as blank (fixture reads carry no summary).
    const summary =
      preview !== undefined && preview.length > 0
        ? session.kind === "group" && session.lastSender
          ? t("privateDomain.conversations.previewJoin", {
              sender: session.lastSender,
              preview,
            })
          : preview
        : showKind
          ? kindLabel
          : "";
    return (
      <li key={session.id}>
        <button
          type="button"
          className="conversation-row"
          aria-current={active ? "true" : undefined}
          onClick={() => onSelect(session.id)}
        >
          <ConversationAvatar
            className="conversation-row-avatar"
            username={session.id}
            title={session.title}
            lazy
          />
          <span className="conversation-row-main">
            <span className="conversation-row-top">
              <span className="conversation-row-title">
                {session.kind === "direct" || !showKind ? null : (
                  <span className="conversation-row-kind">{kindLabel}</span>
                )}
                <span className="conversation-row-title-text">
                  <HighlightedText text={session.title} query={query} />
                </span>
              </span>
              <time
                className="conversation-row-time"
                dateTime={
                  time === null
                    ? undefined
                    : new Date(session.lastMessageAt).toISOString()
                }
              >
                {time ?? t("privateDomain.conversations.messageTimeUnknown")}
              </time>
            </span>
            <span className="conversation-row-bottom">
              {summary.length === 0 ? null : (
                <span className="conversation-row-summary" title={summary}>
                  {summary}
                </span>
              )}
              {issueCount > 0 ? (
                <span className="conversation-row-issue-count">
                  <span className="conversation-issue-label">
                    {t("privateDomain.issues.countLabel", {
                      count: issueCount,
                    })}
                  </span>
                  <span aria-hidden>{issueCount}</span>
                </span>
              ) : null}
              {session.unread > 0 ? (
                <Badge className="conversation-row-unread">
                  <span className="conversation-unread-label">
                    {t("privateDomain.conversations.unread")}
                  </span>
                  {session.unread}
                </Badge>
              ) : null}
            </span>
          </span>
        </button>
      </li>
    );
  };
  const renderOfficialFolderRow = () => {
    if (officialLatest === null) return null;
    const time = wechatListTimeLabel(officialLatest.lastMessageAt, locale, {
      yesterday: t("privateDomain.conversations.timeYesterday"),
    });
    const summary = t("privateDomain.conversations.officialFolderSummary", {
      count: officialSessions.length,
    });
    return (
      <li key="official-folder">
        <button
          type="button"
          className="conversation-row conversation-folder-row"
          aria-current={folderActive ? "true" : undefined}
          onClick={onOpenOfficialFolder}
        >
          <ConversationAvatar
            className="conversation-row-avatar"
            username={officialLatest.id}
            title={officialLatest.title}
            lazy
          />
          <span className="conversation-row-main">
            <span className="conversation-row-top">
              <span className="conversation-row-title">
                <span className="conversation-row-title-text">
                  {t("privateDomain.conversations.officialFolderTitle")}
                </span>
              </span>
              <time
                className="conversation-row-time"
                dateTime={
                  time === null
                    ? undefined
                    : new Date(officialLatest.lastMessageAt).toISOString()
                }
              >
                {time ?? t("privateDomain.conversations.messageTimeUnknown")}
              </time>
            </span>
            <span className="conversation-row-bottom">
              <span className="conversation-row-summary" title={summary}>
                {summary}
              </span>
              {officialUnread > 0 ? (
                <Badge className="conversation-row-unread">
                  <span className="conversation-unread-label">
                    {t("privateDomain.conversations.unread")}
                  </span>
                  {officialUnread}
                </Badge>
              ) : null}
            </span>
          </span>
        </button>
      </li>
    );
  };
  return (
    <section className="conversation-list" aria-labelledby={TITLE_ID}>
      <header className="conversation-list-head">
        <h2 className="conversation-list-title" id={TITLE_ID}>
          {t("privateDomain.conversations.title")}
        </h2>
        <div className="conversation-list-head-row">
          <Input
            className="conversation-search"
            type="search"
            value={query}
            placeholder={t("privateDomain.conversations.searchPlaceholder")}
            aria-label={t("privateDomain.conversations.searchLabel")}
            onChange={(event) => onQueryChange(event.target.value)}
          />
          {allIssuesAction ? (
            <TooltipButton
              type="button"
              className="conversation-list-issues-toggle"
              tooltip={t("privateDomain.issues.panelLabel")}
              ariaLabel={t("privateDomain.issues.panelLabel")}
              aria-pressed={allIssuesAction.pressed}
              onClick={allIssuesAction.onToggle}
            >
              <IconListChecks size={16} aria-hidden />
              {allIssuesAction.count > 0 ? (
                <span className="conversation-list-issues-badge" aria-hidden>
                  {allIssuesAction.count}
                </span>
              ) : null}
            </TooltipButton>
          ) : null}
        </div>
      </header>
      {errorCode === null ? null : (
        <WechatActionErrorNotice
          actionError={errorCode}
          busy={loading}
          onRetry={onRetry}
        />
      )}
      {showLoadingRow ? (
        <div className="private-domain-loading" role="status">
          {t("privateDomain.conversations.loading")}
        </div>
      ) : searching && (showSessionsSection || showMessagesSection) ? (
        <div className="conversation-list-results">
          {showSessionsSection ? (
            <section
              className="conversation-list-section"
              aria-labelledby={SESSIONS_SECTION_ID}
            >
              <h3 className="conversation-list-section-title" id={SESSIONS_SECTION_ID}>
                {t("privateDomain.conversations.sessionsSection")}
              </h3>
              {sessionsPending ? (
                <p className="conversation-list-section-status" role="status">
                  {t("privateDomain.conversations.loading")}
                </p>
              ) : (
                <ul
                  className="conversation-list-items"
                  aria-busy={loading || undefined}
                >
                  {sessions.map((session) => renderSessionRow(session))}
                </ul>
              )}
            </section>
          ) : null}
          {showMessagesSection ? (
            <section
              className="conversation-list-section"
              aria-labelledby={MESSAGES_SECTION_ID}
              aria-busy={messageSearchLoading || undefined}
            >
              <h3 className="conversation-list-section-title" id={MESSAGES_SECTION_ID}>
                {t("privateDomain.conversations.messagesSection")}
              </h3>
              {messageSearchErrorCode === null ? null : (
                <p className="conversation-message-search-note">
                  {messageSearchErrorCode === "WECHAT_INDEX_NOT_READY" ? (
                    t("privateDomain.conversations.messageSearchUnavailable")
                  ) : (
                    <>
                      {t(wechatErrorCopyKey(messageSearchErrorCode))}{" "}
                      <code>{messageSearchErrorCode}</code>
                    </>
                  )}
                </p>
              )}
              {messageSearchLoading && messageHits.length === 0 ? (
                <p className="conversation-message-search-note" role="status">
                  {t("privateDomain.conversations.messageSearchLoading")}
                </p>
              ) : null}
              {messageHits.length > 0 ? (
                <ul className="conversation-message-hits">
                  {messageHits.map((hit, index) => {
                    const time = wechatTimeLabel(hit.createdAt, locale);
                    return (
                      // A hit has no row id: the session, moment, sender, and
                      // position keep the key unique within one search page.
                      <li key={`${hit.sessionId}:${hit.createdAt}:${hit.sender}:${index}`}>
                        <button
                          type="button"
                          className="conversation-message-hit"
                          onClick={() => onSelectMessageHit(hit)}
                        >
                          <span className="conversation-message-hit-head">
                            <span className="conversation-message-hit-title">
                              <HighlightedText text={hit.sessionTitle} query={query} />
                            </span>
                            <time
                              className="conversation-message-hit-time"
                              dateTime={
                                time === null
                                  ? undefined
                                  : new Date(hit.createdAt).toISOString()
                              }
                            >
                              {time ?? t("privateDomain.conversations.messageTimeUnknown")}
                            </time>
                          </span>
                          <span className="conversation-message-hit-sender">
                            <HighlightedText text={hit.sender} query={query} />
                          </span>
                          <span className="conversation-message-hit-snippet">
                            <HighlightedText text={hit.snippet} query={query} />
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              ) : null}
            </section>
          ) : null}
        </div>
      ) : showNoMatch ? (
        <div className="conversation-list-empty">
          <h3>{t("privateDomain.conversations.searchEmptyTitle")}</h3>
          <p>{t("privateDomain.conversations.searchEmptyBody")}</p>
        </div>
      ) : searching ? null : officialFolderView ? (
        <div className="conversation-folder-view">
          <div className="conversation-folder-head">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="conversation-folder-back"
              onClick={onCloseOfficialFolder}
            >
              <IconChevronLeft size={14} aria-hidden />
              {t("privateDomain.conversations.officialFolderBack")}
            </Button>
            <h3 className="conversation-folder-title" id={FOLDER_TITLE_ID}>
              {t("privateDomain.conversations.officialFolderTitle")}
            </h3>
            <span className="conversation-folder-count">
              {t("privateDomain.conversations.officialFolderSummary", {
                count: officialSessions.length,
              })}
            </span>
          </div>
          <ul
            className="conversation-list-items"
            aria-labelledby={FOLDER_TITLE_ID}
            aria-busy={loading || undefined}
          >
            {officialSessions.map((session) =>
              renderSessionRow(session, { showKind: false }),
            )}
          </ul>
        </div>
      ) : sessions.length > 0 ? (
        <>
          <SegmentedControl
            className="conversation-list-filter"
            itemClassName="conversation-filter-btn"
            label={t("privateDomain.conversations.filterLabel")}
            value={listFilter}
            onChange={onListFilterChange}
            options={[
              { value: "all", label: t("privateDomain.conversations.filterAll") },
              {
                value: "waiting",
                label: t("privateDomain.conversations.filterWaiting", {
                  count: waitingCount,
                }),
              },
            ]}
          />
          {listFilter === "waiting" && waitingCount === 0 ? (
            <div className="conversation-list-empty">
              <p>{t("privateDomain.conversations.waitingEmpty")}</p>
            </div>
          ) : (
            <ul
              className="conversation-list-items"
              aria-labelledby={TITLE_ID}
              aria-busy={loading || undefined}
            >
              {plainEntries.map((entry) =>
                entry.kind === "official-folder"
                  ? renderOfficialFolderRow()
                  : renderSessionRow(entry.session),
              )}
            </ul>
          )}
          {sessionsCapped ? (
            <p className="conversation-list-note">
              {t("privateDomain.conversations.sessionsCapped", {
                count: sessions.length,
              })}
            </p>
          ) : null}
        </>
      ) : errorCode === null ? (
        <div className="conversation-list-empty">
          <h3>{t("privateDomain.conversations.emptyTitle")}</h3>
          <p>{t("privateDomain.conversations.emptyBody")}</p>
          <Button size="sm" variant="secondary" onClick={onRetry}>
            <IconRefresh size={14} />
            {t("privateDomain.conversations.emptyAction")}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
