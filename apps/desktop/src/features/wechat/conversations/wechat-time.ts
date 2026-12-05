/**
 * The conversation list's absolute timestamp label.
 *
 * WeChat reports `lastMessageAt` in epoch milliseconds. An unknown or unset
 * moment arrives as `0` (or something non-finite), and a corrupt value can be
 * finite yet outside `Date`'s range; the surfaces must say so instead of
 * painting an epoch date from 1970 or the literal "Invalid Date" string.
 * Callers substitute the `privateDomain.conversations.messageTimeUnknown`
 * copy for a `null` answer.
 */
export function wechatTimeLabel(ms: number, locale: string): string | null {
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const date = new Date(ms);
  // Finite but out of `Date`'s range (e.g. 1e300) yields an invalid date that
  // every formatter would print as "Invalid Date"; treat it as unknown too.
  if (!Number.isFinite(date.getTime())) return null;
  try {
    return new Intl.DateTimeFormat(locale || undefined, {
      dateStyle: "short",
      timeStyle: "short",
    }).format(date);
  } catch {
    // A locale tag the runtime does not know must not blank the row.
    return date.toLocaleString();
  }
}
