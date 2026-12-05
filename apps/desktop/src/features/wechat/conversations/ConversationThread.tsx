import { useTranslation } from "react-i18next";
import type { WechatMessageSummary } from "@pi-desktop/shared";
import { WechatActionErrorNotice } from "../WechatActionErrorNotice";
import { WechatMessage } from "./WechatMessage";
import type { ConversationsSessionRef } from "./conversations-controller";

/**
 * The Conversations workbench's reading pane.
 *
 * Presentational by design: it renders one controller snapshot — the selected
 * session, its loaded messages, a loading flag, and a stable failure — and
 * forwards only Retry, so every state is reachable without the preload
 * bridge. With no selected session the pane is a neutral selection prompt;
 * page-level failures stay in the session column there.
 *
 * The body follows the controller: a message read start clears the thread, so
 * `loading` owns the body until the answer lands and the loading row needs no
 * retained rows to protect. A failure renders above whatever body the
 * snapshot has, and the empty state never appears behind a failure, which must
 * not read as "no messages". Because the page arrives oldest first and the
 * list renders top-down, a fresh list starts pinned to its newest row.
 *
 * Rows render their text and, for image and voice kinds that carry a media
 * id, the per-row media boundary; video and file kinds stay placeholders until
 * a later phase (see `WechatMessage`), and message text never goes through
 * HTML injection.
 *
 * The selected session arrives as a `ConversationsSessionRef`: the thread only
 * needs its title, and a message-search hit (which is not a list row) can open
 * the thread with the same ref.
 */
export type ConversationThreadProps = {
  session: ConversationsSessionRef | null;
  messages: WechatMessageSummary[];
  loading: boolean;
  errorCode?: string | null;
  onRetry: () => void;
};

const TITLE_ID = "wechat-conversation-thread-title";

/**
 * Mount-time scroll for the message list.
 *
 * The latest page arrives in ascending order, so the newest message sits at
 * the bottom of a list that renders top-down; a fresh mount starts there
 * instead of at the oldest row. The list remounts whenever the messages load
 * or the session switches (the controller clears `messages` at every read
 * start), so the callback ref reruns exactly when a new thread appears. A
 * module-level function keeps the ref identity stable, so unrelated
 * re-renders never reset a read position, and server rendering never calls it.
 */
function pinToNewestMessage(node: HTMLOListElement | null) {
  if (node === null) return;
  node.scrollTop = node.scrollHeight;
}

export function ConversationThread({
  session,
  messages,
  loading,
  errorCode = null,
  onRetry,
}: ConversationThreadProps) {
  const { t } = useTranslation();

  if (session === null) {
    return (
      <section className="conversation-thread" aria-labelledby={TITLE_ID}>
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
      {errorCode === null ? null : (
        <WechatActionErrorNotice
          actionError={errorCode}
          busy={loading}
          onRetry={onRetry}
        />
      )}
      {loading ? (
        <div className="private-domain-loading" role="status">
          {t("privateDomain.conversations.messageLoading")}
        </div>
      ) : messages.length > 0 ? (
        <ol
          className="conversation-thread-messages"
          aria-labelledby={TITLE_ID}
          ref={pinToNewestMessage}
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
