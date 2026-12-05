import { useTranslation } from "react-i18next";
import type {
  WechatKeyCoverage,
  WechatMessageSummary,
  WechatSessionSummary,
} from "@pi-desktop/shared";
import { WechatActionErrorNotice } from "../WechatActionErrorNotice";
import { WechatCoverageNotice } from "./WechatCoverageNotice";
import { WechatMessage } from "./WechatMessage";

/**
 * The Conversations workbench's reading pane.
 *
 * Presentational by design: it renders one controller snapshot — the selected
 * session, its loaded messages, a loading flag, partial-key coverage, and a
 * stable failure — and forwards only Retry, so every state is reachable
 * without the preload bridge. With no selected session the pane is a neutral
 * selection prompt; page-level failures stay in the session column there.
 *
 * A refresh keeps the retained messages on screen (the controller clears them
 * only when a read starts or fails), so `loading` with rows only marks the
 * list `aria-busy` instead of blanking it; the loading row is reserved for a
 * read with nothing to retain. A failure renders above whatever body the
 * snapshot has, and the empty state never appears behind a failure, which must
 * not read as "no messages".
 *
 * Rows render text only: media kinds stay placeholders until the media phase
 * (see `WechatMessage`), and message text never goes through HTML injection.
 */
export type ConversationThreadProps = {
  session: WechatSessionSummary | null;
  messages: WechatMessageSummary[];
  loading: boolean;
  coverage?: WechatKeyCoverage | null;
  errorCode?: string | null;
  onRetry: () => void;
};

const TITLE_ID = "wechat-conversation-thread-title";

export function ConversationThread({
  session,
  messages,
  loading,
  coverage = null,
  errorCode = null,
  onRetry,
}: ConversationThreadProps) {
  const { t } = useTranslation();

  if (session === null) {
    return (
      <section
        className="conversation-thread conversation-thread-neutral"
        aria-labelledby={TITLE_ID}
      >
        <div className="conversation-thread-select">
          <h2 className="conversation-thread-title" id={TITLE_ID}>
            {t("privateDomain.conversations.selectTitle")}
          </h2>
          <p>{t("privateDomain.conversations.selectBody")}</p>
        </div>
      </section>
    );
  }

  return (
    <section className="conversation-thread" aria-labelledby={TITLE_ID}>
      <header className="conversation-thread-head">
        <h2 className="conversation-thread-title" id={TITLE_ID}>
          {session.title}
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
      {loading && messages.length === 0 ? (
        <div className="private-domain-loading" role="status">
          {t("privateDomain.conversations.messageLoading")}
        </div>
      ) : messages.length > 0 ? (
        <ol
          className="conversation-thread-messages"
          aria-labelledby={TITLE_ID}
          aria-busy={loading || undefined}
        >
          {messages.map((message) => (
            <WechatMessage key={message.id} message={message} />
          ))}
        </ol>
      ) : errorCode === null ? (
        <div className="conversation-thread-empty">
          <h3>{t("privateDomain.conversations.messagesEmptyTitle")}</h3>
          <p>{t("privateDomain.conversations.messagesEmptyBody")}</p>
        </div>
      ) : null}
    </section>
  );
}
