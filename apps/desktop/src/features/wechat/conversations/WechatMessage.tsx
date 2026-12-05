import { useTranslation } from "react-i18next";
import type { WechatMessageKind, WechatMessageSummary } from "@pi-desktop/shared";
import { wechatTimeLabel } from "./wechat-time";

/**
 * One message row in the conversation thread.
 *
 * The thread is text-only for now: text bodies render as text, system/`other`
 * notices keep their text when there is one, and media kinds (image, voice,
 * video, file) render the message text (a file name) first, followed by the
 * pending placeholder, instead of a media element. Reading the media is a
 * later phase, so no `src`, no media id, and no HTML injection path may reach
 * the DOM — every message field renders through React text nodes.
 *
 * The time label prefers WeChat's own string (`timeText`, trimmed) and falls
 * back to the formatted `createdAt`; a corrupt or missing moment reads as the
 * catalog's unknown-time copy instead of an epoch date or "Invalid Date". The
 * machine-readable `dateTime` follows the same validity rule as the label
 * (`createdAt > 0` and inside `Date`'s range), so an unset `0` never claims
 * 1970 when the visible label says the time is unknown.
 */
const MEDIA_KINDS: ReadonlySet<WechatMessageKind> = new Set<WechatMessageKind>([
  "image",
  "voice",
  "video",
  "file",
]);

export type WechatMessageProps = {
  message: WechatMessageSummary;
};

export function WechatMessage({ message }: WechatMessageProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language;
  const sentAt = new Date(message.createdAt);
  const machineTime =
    message.createdAt > 0 && Number.isFinite(sentAt.getTime())
      ? sentAt.toISOString()
      : undefined;
  const providedTime = message.timeText?.trim();
  const timeLabel = providedTime || wechatTimeLabel(message.createdAt, locale);
  const hasText = message.text.trim().length > 0;

  return (
    <li className="wechat-message">
      <div className="wechat-message-head">
        <span className="wechat-message-sender">{message.sender}</span>
        <time className="wechat-message-time" dateTime={machineTime}>
          {timeLabel ?? t("privateDomain.conversations.messageTimeUnknown")}
        </time>
      </div>
      {message.kind === "text" ? (
        <p className="wechat-message-text">{message.text}</p>
      ) : MEDIA_KINDS.has(message.kind) ? (
        <>
          {hasText ? <p className="wechat-message-text">{message.text}</p> : null}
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
      )}
    </li>
  );
}
