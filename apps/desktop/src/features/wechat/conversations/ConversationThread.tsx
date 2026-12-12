import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type UIEvent,
} from "react";
import { useTranslation } from "react-i18next";
import type {
  WechatMessageSummary,
  WechatSessionKind,
} from "@pi-desktop/shared";
import { Button, TooltipButton } from "../../../components/ui";
import {
  IconChat,
  IconPanel,
  IconRefresh,
  IconStar,
} from "../../../components/icons";
import { wechatErrorCopyKey } from "../wechat-api";
import { WechatActionErrorNotice } from "../WechatActionErrorNotice";
import {
  ThreadExportMenu,
  type ConversationExportChoice,
} from "./ThreadExportMenu";
import { ThreadSendComposer } from "./ThreadSendComposer";
import { WechatMessage } from "./WechatMessage";
import { ConversationAvatar } from "./conversation-avatar";
import { groupWechatMessages } from "./wechat-message-groups";
import { wechatDividerParts } from "./wechat-time";
import { isAwayFromLatest } from "./thread-scroll";
import type { ConversationsSessionRef } from "./conversations-controller";
import type { SendComposerEntry } from "./send-composer-state";

/** Literal catalog keys per kind, so the parity scan sees every key. */
const KIND_LABEL_KEYS: Record<WechatSessionKind, string> = {
  group: "privateDomain.conversations.group",
  direct: "privateDomain.conversations.direct",
  official: "privateDomain.conversations.official",
};

/** Literal catalog keys for the watch toggle, so the parity scan sees both. */
const WATCH_LABEL_KEYS = {
  watched: "privateDomain.issues.unwatch",
  unwatched: "privateDomain.issues.watch",
};

/**
 * The Conversations workbench's reading pane.
 *
 * Presentational by design: it renders one controller snapshot — the selected
 * session, its loaded messages, a loading flag, and a stable failure — and
 * forwards only Retry and Load older, so every state is reachable without the
 * preload bridge. With no selected session the pane is a neutral selection
 * prompt; page-level failures stay in the session column there.
 *
 * The body follows the controller: a message read start clears the thread, so
 * `loading` owns the body until the answer lands and the loading row needs no
 * retained rows to protect. A failure renders above whatever body the
 * snapshot has, and the empty state never appears behind a failure, which must
 * not read as "no messages". Because the page arrives oldest first and the
 * list renders top-down, a fresh list starts pinned to its newest row.
 *
 * The latest-message window grows on demand: when the current page fills the
 * window, a compact "Load older messages" row sits above the list (the
 * container derives `canLoadOlder`; an in-flight older read keeps the rows
 * and disables the action). A click records the list's height and its
 * viewport top; the layout effect below re-anchors the reader once the larger
 * page renders — the height delta covers the rows prepended above the
 * viewport, and the top delta covers the action row itself joining or leaving
 * the layout, because the exhausting read unmounts it above the list. An
 * older-read failure is a muted stable-code notice announced to assistive
 * tech, with Retry on that row, never the pane-level alert, which stays
 * reserved for initial and selection reads.
 *
 * A search jump replaces the older row with a focus banner and a
 * "Back to latest" action. The matched row gains a tint and a ref; a layout
 * effect centers it once per focus request, after the list's mount pin. The
 * banner is a status region, so the mode change is announced without moving
 * keyboard focus.
 *
 * When the caller wires the smart-issue watch pair, the head carries the
 * watch chip beside the kind chip: it shows the stored flag with a star and
 * forwards the open session's pair with the inverted flag. The head's
 * trailing cluster also carries one side-panel toggle — the open
 * conversation's issue count rides it as a badge — so the panel opens from
 * the conversation it describes; the panel's own tab strip is the single
 * switch between its issues and assistant destinations. Without those
 * callbacks the pane stays purely presentational and renders none of them.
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
  /**
   * A wider latest-message window is possible: the current page fills the
   * window, the window is below the service cap, no initial or selection
   * read owns the pane, and no list refresh is in flight.
   */
  canLoadOlder: boolean;
  /** An older-page read is in flight; the retained rows stay on screen. */
  loadingOlder: boolean;
  /** An older-page read failed; kept apart from the pane's own failure. */
  olderErrorCode?: string | null;
  /** The open page is a bounded window around a search hit, not latest. */
  focusActive?: boolean;
  /** The row closest to the hit; centered and tinted once. */
  focusMessageId?: string | null;
  onBackToLatest?: () => void;
  onLoadOlder: () => void;
  onRetry: () => void;
  /** The open conversation is watched for smart issues; absent means not. */
  watched?: boolean;
  /**
   * The watch toggle's intent: forwards the open session's pair and the
   * inverted flag. Absent (no issues destination wired) hides the toggle.
   */
  onSetWatch?: (sessionId: string, sessionTitle: string, watched: boolean) => void;
  /** Open smart issues of the open conversation; zero hides the badge. */
  issueCount?: number;
  /** The side panel is open; its tab strip owns the destination switch. */
  sidePanelOpen?: boolean;
  /** Opens or closes the side panel (the last destination is remembered). */
  onToggleSidePanel?: () => void;
  /**
   * The admin-only audit export menu. Wired for an on-shift administrator;
   * Main re-checks the unlocked-admin window on the export call.
   */
  exportConversation?: {
    busy: boolean;
    onExport: (choice: ConversationExportChoice) => void;
  };
  /**
   * The guarded send row's per-conversation state and callbacks. Absent while
   * sending is not wired (tests, SSR frames) and hides the row entirely. The
   * entry carries the suggestion fields; the suggestion callbacks are
   * forwarded unchanged to the composer, which owns the preview's actions.
   */
  sendComposer?: {
    entry: SendComposerEntry;
    onTextChange: (text: string) => void;
    onSend: () => void;
    onSuggest: () => void;
    onCancelSuggest: () => void;
    onInsertSuggestion: () => void;
    onDismissSuggestion: () => void;
  };
  /**
   * Bumped when a send for the open, unfocused conversation settles; the
   * thread scrolls to the newest row once the refreshed page lands. The id
   * keeps a late tick from scrolling a conversation the user switched to.
   */
  sendTick?: number;
  sendTickSessionId?: string | null;
};

const TITLE_ID = "wechat-conversation-thread-title";

export function ConversationThread({
  session,
  messages,
  loading,
  errorCode = null,
  canLoadOlder,
  loadingOlder,
  olderErrorCode = null,
  focusActive = false,
  focusMessageId = null,
  onBackToLatest = () => undefined,
  onLoadOlder,
  onRetry,
  watched = false,
  onSetWatch,
  issueCount = 0,
  sidePanelOpen = false,
  onToggleSidePanel,
  exportConversation,
  sendComposer,
  sendTick = 0,
  sendTickSessionId = null,
}: ConversationThreadProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language;
  const listRef = useRef<HTMLOListElement | null>(null);
  const focusRowRef = useRef<HTMLLIElement | null>(null);
  const focusScrolledRef = useRef<string | null>(null);
  // The list's scroll height and viewport top when the last load-older click
  // ran; null between reads.
  const olderAnchorRef = useRef<{ scrollHeight: number; top: number } | null>(
    null,
  );
  // The floating "Back to latest" action appears only when the reader has
  // scrolled away from the newest message; a fresh list is pinned at mount.
  const [awayFromLatest, setAwayFromLatest] = useState(false);

  // Stable, so unrelated re-renders never re-run the mount pin: the browser
  // calls it only when the list actually attaches or detaches.
  const attachMessageList = useCallback((node: HTMLOListElement | null) => {
    listRef.current = node;
    // A fresh list starts pinned to its newest row; a focus scroll effect
    // overrides this before paint when the page is centered on a hit.
    if (node !== null) node.scrollTop = node.scrollHeight;
  }, []);

  const attachFocusRow = useCallback((node: HTMLLIElement | null) => {
    focusRowRef.current = node;
  }, []);

  const sessionId = session === null ? null : session.id;
  // The page arrives oldest first; the grouped rows add time dividers and
  // hide repeated sender lines. Memoized so unrelated re-renders keep the
  // item identity (and the focus row ref lookup) stable.
  const threadItems = useMemo(() => groupWechatMessages(messages), [messages]);
  const dividerLabel = (at: number): string => {
    const parts = wechatDividerParts(at, locale);
    if (parts === null) return "";
    if (parts.relative === "today") {
      return `${t("privateDomain.conversations.timeToday")} ${parts.text}`;
    }
    if (parts.relative === "yesterday") {
      return `${t("privateDomain.conversations.timeYesterday")} ${parts.text}`;
    }
    return parts.text;
  };

  // A pending anchor belongs to the thread that asked for it: a session
  // switch drops it before the new history can render.
  useLayoutEffect(() => {
    olderAnchorRef.current = null;
    focusScrolledRef.current = null;
    setAwayFromLatest(false);
  }, [sessionId]);

  // Center the focused row once per focus request. Ref callbacks run before
  // layout effects, so this runs after the list's mount pin; a page without a
  // resolved anchor falls back to its newest row instead of the top.
  const focusScrollKey = focusActive
    ? `${focusMessageId ?? "window"}:${messages.length}:${messages[0]?.id ?? ""}`
    : null;
  useLayoutEffect(() => {
    if (focusScrollKey === null) {
      focusScrolledRef.current = null;
      return;
    }
    if (focusScrolledRef.current === focusScrollKey) return;
    focusScrolledRef.current = focusScrollKey;
    const row = focusRowRef.current;
    if (row !== null) {
      row.scrollIntoView({ block: "center" });
      return;
    }
    const list = listRef.current;
    if (list !== null) list.scrollTop = list.scrollHeight;
  }, [focusScrollKey]);

  // The larger page prepends older rows, so the list height jumps upward; the
  // exhausting read also unmounts the older row above the list, so the list's
  // own top moves. Adding both deltas keeps the reader on the messages already
  // on screen. A full re-read unmounts the list (its mount pin owns that
  // frame), so a pending anchor is dropped instead of jumping the fresh
  // thread. Layout effects never run during server rendering, so this stays
  // SSR-safe.
  useLayoutEffect(() => {
    const list = listRef.current;
    const anchor = olderAnchorRef.current;
    if (anchor === null) return;
    olderAnchorRef.current = null;
    if (list === null) return;
    list.scrollTop +=
      list.scrollHeight -
      anchor.scrollHeight +
      (list.getBoundingClientRect().top - anchor.top);
  }, [messages]);

  // Records the reading anchor before the controller swaps in the larger
  // window: both the list height and its viewport top, because the action row
  // above the list may join or leave the layout with the same answer. The
  // effect above restores the offset once the rows render.
  const handleThreadScroll = (event: UIEvent<HTMLOListElement>) => {
    const node = event.currentTarget;
    setAwayFromLatest(
      isAwayFromLatest(node.scrollHeight, node.scrollTop, node.clientHeight),
    );
  };

  // A settled send asks the thread to show the newest row once the refresh
  // lands. The pending flag waits for the messages update instead of scrolling
  // the pre-refresh page, and a tick for another conversation is discarded.
  const sendTickPendingRef = useRef(false);
  const lastSendTickRef = useRef(sendTick);
  useLayoutEffect(() => {
    if (sendTick === lastSendTickRef.current) return;
    lastSendTickRef.current = sendTick;
    sendTickPendingRef.current =
      sendTick > 0 && sendTickSessionId === session?.id;
  }, [sendTick, sendTickSessionId, session?.id]);
  useLayoutEffect(() => {
    if (!sendTickPendingRef.current) return;
    sendTickPendingRef.current = false;
    if (sendTickSessionId !== session?.id) return;
    const list = listRef.current;
    if (list !== null) list.scrollTop = list.scrollHeight;
  }, [messages, sendTickSessionId, session?.id]);

  const jumpToLatest = () => {
    const list = listRef.current;
    if (list !== null) {
      list.scrollTo({ top: list.scrollHeight, behavior: "smooth" });
    }
    setAwayFromLatest(false);
  };

  const handleLoadOlder = () => {
    const list = listRef.current;
    olderAnchorRef.current =
      list === null
        ? null
        : {
            scrollHeight: list.scrollHeight,
            top: list.getBoundingClientRect().top,
          };
    onLoadOlder();
  };

  if (session === null) {
    return (
      <section className="conversation-thread" aria-labelledby={TITLE_ID}>
        <div className="conversation-thread-select">
          <span className="conversation-thread-select-glyph" aria-hidden>
            <IconChat size={22} />
          </span>
          <h2 className="conversation-thread-title" id={TITLE_ID}>
            {t("privateDomain.conversations.selectTitle")}
          </h2>
          <p>{t("privateDomain.conversations.selectBody")}</p>
        </div>
      </section>
    );
  }

  const showOlder = olderErrorCode !== null || canLoadOlder || loadingOlder;

  return (
    <section className="conversation-thread" aria-labelledby={TITLE_ID}>
      <header className="conversation-thread-head">
        <ConversationAvatar
          className="conversation-thread-avatar"
          username={session.id}
          title={session.title}
        />
        <h2 className="conversation-thread-title" id={TITLE_ID}>
          {session.title}
        </h2>
        {session.kind ? (
          <span className="conversation-thread-kind">
            {t(KIND_LABEL_KEYS[session.kind])}
          </span>
        ) : null}
        <div className="conversation-thread-actions">
          {exportConversation ? (
            <ThreadExportMenu
              busy={exportConversation.busy}
              onExport={exportConversation.onExport}
            />
          ) : null}
          {onSetWatch ? (
            <Button
              size="sm"
              variant="ghost"
              className={
                watched
                  ? "conversation-thread-watch is-watched"
                  : "conversation-thread-watch"
              }
              aria-pressed={watched}
              title={t(watched ? WATCH_LABEL_KEYS.watched : WATCH_LABEL_KEYS.unwatched)}
              onClick={() => onSetWatch(session.id, session.title, !watched)}
            >
              <IconStar size={14} aria-hidden />
              {t(watched ? WATCH_LABEL_KEYS.watched : WATCH_LABEL_KEYS.unwatched)}
            </Button>
          ) : null}
          {onToggleSidePanel ? (
            <TooltipButton
              type="button"
              className="conversation-thread-panel-toggle"
              tooltip={t("privateDomain.issues.panelLabel")}
              ariaLabel={t("privateDomain.issues.panelLabel")}
              aria-expanded={sidePanelOpen}
              onClick={onToggleSidePanel}
            >
              <IconPanel size={17} aria-hidden />
              {issueCount > 0 ? (
                <span className="conversation-thread-count" aria-hidden>
                  {issueCount}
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
      {loading ? (
        <div className="private-domain-loading" role="status">
          {t("privateDomain.conversations.messageLoading")}
        </div>
      ) : messages.length > 0 ? (
        <>
          {focusActive ? (
            <div className="conversation-thread-focus" key="focus">
              <p className="conversation-thread-focus-status" role="status">
                {t("privateDomain.conversations.focusNotice")}
              </p>
              <Button size="sm" variant="secondary" onClick={onBackToLatest}>
                {t("privateDomain.conversations.focusBack")}
              </Button>
            </div>
          ) : showOlder ? (
            <div className="conversation-thread-older" key="older">
              {olderErrorCode !== null ? (
                <p className="conversation-thread-older-error" role="status">
                  {t(wechatErrorCopyKey(olderErrorCode))} <code>{olderErrorCode}</code>
                </p>
              ) : loadingOlder ? (
                <p className="conversation-thread-older-status" role="status">
                  {t("privateDomain.conversations.loadingOlder")}
                </p>
              ) : null}
              {olderErrorCode !== null ? (
                <Button size="sm" variant="secondary" onClick={handleLoadOlder}>
                  <IconRefresh size={14} />
                  {t("wechat.error.retry")}
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={loadingOlder}
                  onClick={handleLoadOlder}
                >
                  {t("privateDomain.conversations.loadOlder")}
                </Button>
              )}
            </div>
          ) : null}
          <ol
            className="conversation-thread-messages"
            aria-labelledby={TITLE_ID}
            ref={attachMessageList}
            key="messages"
            onScroll={handleThreadScroll}
          >
            {threadItems.map((item) =>
              item.type === "divider" ? (
                // A time divider is a visual landmark, not content: it stays
                // out of the accessible message sequence.
                <li
                  key={item.key}
                  className="wechat-thread-divider"
                  aria-hidden="true"
                >
                  <span>{dividerLabel(item.at)}</span>
                </li>
              ) : (
                <WechatMessage
                  key={item.key}
                  message={item.message}
                  showHead={item.showHead}
                  highlighted={item.message.id === focusMessageId}
                  rowRef={
                    item.message.id === focusMessageId ? attachFocusRow : undefined
                  }
                />
              ),
            )}
          </ol>
          {awayFromLatest && !focusActive ? (
            <Button
              size="sm"
              variant="secondary"
              className="conversation-thread-jump"
              onClick={jumpToLatest}
            >
              {t("privateDomain.conversations.focusBack")}
            </Button>
          ) : null}
        </>
      ) : errorCode === null ? (
        <div className="conversation-thread-empty">
          <h3>{t("privateDomain.conversations.messagesEmptyTitle")}</h3>
          <p>{t("privateDomain.conversations.messagesEmptyBody")}</p>
        </div>
      ) : null}
      {sendComposer === undefined ? null : (
        <ThreadSendComposer
          entry={sendComposer.entry}
          onTextChange={sendComposer.onTextChange}
          onSend={sendComposer.onSend}
          onSuggest={sendComposer.onSuggest}
          onCancelSuggest={sendComposer.onCancelSuggest}
          onInsertSuggestion={sendComposer.onInsertSuggestion}
          onDismissSuggestion={sendComposer.onDismissSuggestion}
        />
      )}
    </section>
  );
}
