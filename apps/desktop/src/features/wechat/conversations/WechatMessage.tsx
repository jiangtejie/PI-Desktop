import { useTranslation } from "react-i18next";
import type { WechatMessageKind, WechatMessageSummary } from "@pi-desktop/shared";
import { WechatFileCard } from "./WechatFileCard";
import { WechatMedia } from "./WechatMedia";
import { WechatVideo } from "./WechatVideo";
import { ConversationAvatar } from "./conversation-avatar";
import { isMediaPlaceholderText } from "./wechat-media-text";
import { wechatClockLabel } from "./wechat-time";

/**
 * One message row in the conversation thread.
 *
 * The row paints a WeChat-style entry: a monogram avatar, the sender and moment
 * on a quiet head line, and the message itself inside a bubble. Text bodies
 * render as text, system/`other` notices collapse to one centered notice
 * instead of a sender row, and a media row renders its real caption only:
 * WeChat's fallback label plus cached file name (`[图片] bd3f…`) is suppressed
 * because the media boundary itself is the content. An image or voice row
 * that carries a media id mounts the
 * per-row media boundary (`WechatMedia`), and a video row with a media id
 * mounts the video boundary (`WechatVideo`); both own the visibility-armed
 * read and paint the loading, ready (image preview, voice player, or cached
 * video player), or failed frame. A parsed official-account/link card renders
 * as a title-over-body card instead of the flattened text, so a notice keeps
 * its own line structure. A file transfer with parsed appmsg metadata renders
 * a file card; the same media kinds without an id keep the pending
 * placeholder, and a file row without metadata falls back to it too.
 * The row itself never reads a payload and never injects HTML: an image/voice
 * source is only ever the service's bounded data URL on the boundary's
 * element, a video source is only the host-minted `pi-wechat-media` token URL,
 * and every message field renders through React text nodes.
 *
 * The time label prefers WeChat's own string (`timeText`, trimmed) and falls
 * back to the formatted `createdAt`; a corrupt or missing moment reads as the
 * catalog's unknown-time copy instead of an epoch date or "Invalid Date". The
 * machine-readable `dateTime` follows the same validity rule as the label
 * (`createdAt > 0` and inside `Date`'s range), so an unset `0` never claims
 * 1970 when the visible label says the time is unknown.
 *
 * A search jump may mark one row as focused: it gains a tint class and an
 * optional callback ref so the thread can center it once, without changing
 * the row's text or media boundaries.
 */
const MEDIA_KINDS: ReadonlySet<WechatMessageKind> = new Set<WechatMessageKind>([
  "image",
  "voice",
  "video",
  "file",
]);

export type WechatMessageProps = {
  message: WechatMessageSummary;
  /** A search jump landed on this row; the thread centers and tints it. */
  highlighted?: boolean;
  /** The focused row's node, so the thread can scroll it into view once. */
  rowRef?: (node: HTMLLIElement | null) => void;
  /**
   * The sender line renders on the first row of a run; consecutive rows from
   * the same sender hide it. Standalone renders default to showing it.
   */
  showHead?: boolean;
};

export function WechatMessage({
  message,
  highlighted = false,
  rowRef,
  showHead = true,
}: WechatMessageProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language;
  const sentAt = new Date(message.createdAt);
  const machineTime =
    message.createdAt > 0 && Number.isFinite(sentAt.getTime())
      ? sentAt.toISOString()
      : undefined;
  const providedTime = message.timeText?.trim();
  // The head line shows the clock only; the time divider above the block
  // already carries the date.
  const timeLabel = providedTime || wechatClockLabel(message.createdAt, locale);
  const hasText = message.text.trim().length > 0;
  // The bubble shows the media itself; WeChat's `[图片] <cached name>` fallback
  // is not a caption and must not leak into the conversation.
  const showText = hasText && !isMediaPlaceholderText(message.text, message.kind);
  // A system notice is a centered row of its own: it has no sender row to
  // speak of and no bubble to reply into.
  const isSystem = message.kind === "other";

  const body = message.card ? (
    <div className="wechat-message-card">
      <p className="wechat-message-card-title">{message.card.title}</p>
      {message.card.description ? (
        <p className="wechat-message-card-description">
          {message.card.description}
        </p>
      ) : null}
    </div>
  ) : message.kind === "text" ? (
      <p className="wechat-message-text">{message.text}</p>
    ) : message.kind === "image" ||
      message.kind === "voice" ||
      message.kind === "video" ? (
      <>
        {showText ? <p className="wechat-message-text">{message.text}</p> : null}
        {message.mediaId ? (
          message.kind === "video" ? (
            <WechatVideo message={message} />
          ) : (
            <WechatMedia message={message} />
          )
        ) : (
          <p className="wechat-message-pending">
            {t("privateDomain.conversations.mediaPending")}
          </p>
        )}
      </>
    ) : message.kind === "file" && message.file ? (
      <WechatFileCard file={message.file} />
    ) : MEDIA_KINDS.has(message.kind) ? (
      <>
        {showText ? <p className="wechat-message-text">{message.text}</p> : null}
        <p className="wechat-message-pending">
          {t("privateDomain.conversations.mediaPending")}
        </p>
      </>
    ) : hasText ? (
      <p className="wechat-message-text">{message.text}</p>
    ) : (
      <p className="wechat-message-pending">
        {t("privateDomain.conversations.mediaPending")}
      </p>
    );

  return (
    <li
      ref={rowRef}
      className={[
        "wechat-message",
        message.isSend === true ? "is-send" : null,
        highlighted ? "wechat-message-focus" : null,
      ]
        .filter(Boolean)
        .join(" ")}
      data-message-id={message.id}
    >
      {isSystem ? (
        <div className="wechat-message-system">{body}</div>
      ) : (
        <>
          <ConversationAvatar
            className="wechat-message-avatar"
            username={message.senderUsername ?? ""}
            title={message.sender}
            lazy
          />
          <div className="wechat-message-body">
            {showHead ? (
              <div className="wechat-message-head">
                <span className="wechat-message-sender">{message.sender}</span>
                <time className="wechat-message-time" dateTime={machineTime}>
                  {timeLabel ?? t("privateDomain.conversations.messageTimeUnknown")}
                </time>
              </div>
            ) : null}
            <div className="wechat-message-bubble">{body}</div>
          </div>
        </>
      )}
    </li>
  );
}
