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
function safeFormat(
  ms: number,
  locale: string,
  make: (target: Date) => Intl.DateTimeFormat,
): string | null {
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const date = new Date(ms);
  // Finite but out of `Date`'s range (e.g. 1e300) yields an invalid date that
  // every formatter would print as "Invalid Date"; treat it as unknown too.
  if (!Number.isFinite(date.getTime())) return null;
  try {
    return make(date).format(date);
  } catch {
    // A locale tag the runtime does not know must not blank the row.
    return date.toLocaleString();
  }
}

export function wechatTimeLabel(ms: number, locale: string): string | null {
  return safeFormat(ms, locale, () =>
    new Intl.DateTimeFormat(locale || undefined, {
      dateStyle: "short",
      timeStyle: "short",
    }),
  );
}

/**
 * The clock alone, for a message head inside the thread: the time divider
 * above the block already carries the date, so repeating it on every run
 * start only crowds the sender line.
 */
export function wechatClockLabel(ms: number, locale: string): string | null {
  return safeFormat(ms, locale, () =>
    new Intl.DateTimeFormat(locale || undefined, { timeStyle: "short" }),
  );
}

/**
 * The session row's last-activity label, WeChat-style: today shows the clock,
 * yesterday the localized word, anything older the short date. The relative
 * forms keep the row's trailing column narrow, so the title keeps its room.
 */
export function wechatListTimeLabel(
  ms: number,
  locale: string,
  words: { yesterday: string },
  now: number = Date.now(),
): string | null {
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const date = new Date(ms);
  if (!Number.isFinite(date.getTime())) return null;
  const current = new Date(now);
  const sameDay =
    date.getFullYear() === current.getFullYear() &&
    date.getMonth() === current.getMonth() &&
    date.getDate() === current.getDate();
  if (sameDay) return wechatClockLabel(ms, locale);
  const previousDay = new Date(current);
  previousDay.setDate(previousDay.getDate() - 1);
  const isYesterday =
    date.getFullYear() === previousDay.getFullYear() &&
    date.getMonth() === previousDay.getMonth() &&
    date.getDate() === previousDay.getDate();
  if (isYesterday) return words.yesterday;
  return safeFormat(ms, locale, () =>
    new Intl.DateTimeFormat(locale || undefined, { dateStyle: "short" }),
  );
}

/**
 * The thread's time-divider label parts: today and yesterday stay relative
 * (the copy for those words comes from the catalog), any older moment falls
 * back to the same short date-time the session rows use.
 */
export type WechatDividerParts = {
  relative: "today" | "yesterday" | null;
  text: string;
};

function sameCalendarDay(left: Date, right: Date): boolean {
  return (
    left.getFullYear() === right.getFullYear() &&
    left.getMonth() === right.getMonth() &&
    left.getDate() === right.getDate()
  );
}

export function wechatDividerParts(
  ms: number,
  locale: string,
  now: number = Date.now(),
): WechatDividerParts | null {
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const date = new Date(ms);
  if (!Number.isFinite(date.getTime())) return null;
  const current = new Date(now);
  // Calendar arithmetic, not a 24h subtraction: a DST boundary must not move
  // "yesterday" onto the wrong label.
  const previousDay = new Date(current);
  previousDay.setDate(previousDay.getDate() - 1);
  try {
    if (sameCalendarDay(date, current)) {
      return {
        relative: "today",
        text: new Intl.DateTimeFormat(locale || undefined, {
          timeStyle: "short",
        }).format(date),
      };
    }
    if (sameCalendarDay(date, previousDay)) {
      return {
        relative: "yesterday",
        text: new Intl.DateTimeFormat(locale || undefined, {
          timeStyle: "short",
        }).format(date),
      };
    }
    return {
      relative: null,
      text: new Intl.DateTimeFormat(locale || undefined, {
        dateStyle: "short",
        timeStyle: "short",
      }).format(date),
    };
  } catch {
    return { relative: null, text: date.toLocaleString() };
  }
}
