/**
 * The conversation list's absolute timestamp label.
 *
 * WeChat reports `lastMessageAt` in epoch milliseconds. An unknown or unset
 * moment arrives as `0` (or something non-finite), and the surfaces must say
 * so instead of painting an epoch date from 1970; callers substitute the
 * `privateDomain.conversations.messageTimeUnknown` copy for a `null` answer.
 */
export function wechatTimeLabel(ms: number, locale: string): string | null {
  if (!Number.isFinite(ms) || ms <= 0) return null;
  try {
    return new Intl.DateTimeFormat(locale || undefined, {
      dateStyle: "short",
      timeStyle: "short",
    }).format(new Date(ms));
  } catch {
    // A locale tag the runtime does not know must not blank the row.
    return new Date(ms).toLocaleString();
  }
}
