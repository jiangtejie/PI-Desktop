import { useTranslation } from "react-i18next";
import type {
  WechatSessionKind,
  WechatSessionSummary,
} from "@pi-desktop/shared";
import { Badge, Button, Input } from "../../../components/ui";
import { IconRefresh } from "../../../components/icons";
import { WechatActionErrorNotice } from "../WechatActionErrorNotice";
import { wechatTimeLabel } from "./wechat-time";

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
 * non-blank query with no rows is a search miss, not an empty account, so it
 * gets its own copy and never the "open a conversation in WeChat" guidance;
 * the caller's query-aware Retry stays off that body because there is nothing
 * to re-read until the query or the account changes.
 *
 * A refresh keeps the previous sessions on screen (the controller retains
 * them), so `loading` with rows only marks the list `aria-busy` instead of
 * blanking it; the loading row is reserved for a load with nothing to retain.
 * A failure renders above whatever body the snapshot has: above the retained
 * rows during a refresh, above the loading row, and in place of the empty
 * state, which must never read as "no conversations" while a read failed.
 */
export type ConversationListProps = {
  sessions: WechatSessionSummary[];
  activeSessionId: string | null;
  loading: boolean;
  errorCode?: string | null;
  /** The search text currently in the field, owned by the caller. */
  query: string;
  onQueryChange: (query: string) => void;
  onSelect: (sessionId: string) => void;
  onRetry: () => void;
};

/** Literal catalog keys per kind, so the parity scan sees every key. */
const KIND_LABEL_KEYS: Record<WechatSessionKind, string> = {
  group: "privateDomain.conversations.group",
  direct: "privateDomain.conversations.direct",
  official: "privateDomain.conversations.official",
};

const TITLE_ID = "wechat-conversation-list-title";

export function ConversationList({
  sessions,
  activeSessionId,
  loading,
  errorCode = null,
  query,
  onQueryChange,
  onSelect,
  onRetry,
}: ConversationListProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language;
  const searching = query.trim().length > 0;
  return (
    <section className="conversation-list" aria-labelledby={TITLE_ID}>
      <header className="conversation-list-head">
        <h2 className="conversation-list-title" id={TITLE_ID}>
          {t("privateDomain.conversations.title")}
        </h2>
        <Input
          className="conversation-search"
          type="search"
          value={query}
          placeholder={t("privateDomain.conversations.searchPlaceholder")}
          aria-label={t("privateDomain.conversations.searchLabel")}
          onChange={(event) => onQueryChange(event.target.value)}
        />
      </header>
      {errorCode === null ? null : (
        <WechatActionErrorNotice
          actionError={errorCode}
          busy={loading}
          onRetry={onRetry}
        />
      )}
      {loading && sessions.length === 0 ? (
        <div className="private-domain-loading" role="status">
          {t("privateDomain.conversations.loading")}
        </div>
      ) : sessions.length > 0 ? (
        <ul
          className="conversation-list-items"
          aria-labelledby={TITLE_ID}
          aria-busy={loading || undefined}
        >
          {sessions.map((session) => {
            const active = session.id === activeSessionId;
            const time = wechatTimeLabel(session.lastMessageAt, locale);
            return (
              <li key={session.id}>
                <button
                  type="button"
                  className="conversation-row"
                  aria-current={active ? "true" : undefined}
                  onClick={() => onSelect(session.id)}
                >
                  <span className="conversation-row-title">{session.title}</span>
                  <span className="conversation-row-meta">
                    <Badge>{t(KIND_LABEL_KEYS[session.kind])}</Badge>
                    {session.unread > 0 ? (
                      <Badge>
                        {t("privateDomain.conversations.unread")} {session.unread}
                      </Badge>
                    ) : null}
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
                </button>
              </li>
            );
          })}
        </ul>
      ) : errorCode === null ? (
        searching ? (
          <div className="conversation-list-empty">
            <h3>{t("privateDomain.conversations.searchEmptyTitle")}</h3>
            <p>{t("privateDomain.conversations.searchEmptyBody")}</p>
          </div>
        ) : (
          <div className="conversation-list-empty">
            <h3>{t("privateDomain.conversations.emptyTitle")}</h3>
            <p>{t("privateDomain.conversations.emptyBody")}</p>
            <Button size="sm" variant="secondary" onClick={onRetry}>
              <IconRefresh size={14} />
              {t("privateDomain.conversations.emptyAction")}
            </Button>
          </div>
        )
      ) : null}
    </section>
  );
}
