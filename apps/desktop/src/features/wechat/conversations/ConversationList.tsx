import { useTranslation } from "react-i18next";
import type {
  WechatKeyCoverage,
  WechatSessionKind,
  WechatSessionSummary,
} from "@pi-desktop/shared";
import { Badge, Button } from "../../../components/ui";
import { IconRefresh } from "../../../components/icons";
import { WechatActionErrorNotice } from "../WechatActionErrorNotice";
import { WechatCoverageNotice } from "./WechatCoverageNotice";
import { wechatTimeLabel } from "./wechat-time";

/**
 * The Conversations workbench's session column.
 *
 * Presentational by design: it renders one controller snapshot and forwards
 * user intent, so every state (first load, empty account, rows, partial keys,
 * a stable failure) is reachable without the preload bridge. The rows keep the
 * service's last-activity order; the conversation kind is a badge on the row,
 * never a section heading, because the list is the reading order the data
 * source already decided. Selecting a row asks the caller to load its thread.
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
  coverage?: WechatKeyCoverage | null;
  errorCode?: string | null;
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
  coverage = null,
  errorCode = null,
  onSelect,
  onRetry,
}: ConversationListProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language;
  return (
    <section className="conversation-list" aria-labelledby={TITLE_ID}>
      <header className="conversation-list-head">
        <h2 className="conversation-list-title" id={TITLE_ID}>
          {t("privateDomain.conversations.title")}
        </h2>
      </header>
      <WechatCoverageNotice coverage={coverage} />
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
