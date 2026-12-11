/**
 * Draft cleanup for reply suggestions.
 *
 * The model is asked for reply text alone, but real output can still arrive
 * wrapped in a code fence or quotes. The cleaner removes that formatting
 * noise and enforces the empty / length bounds so only a usable draft ever
 * reaches the renderer.
 *
 * Pure: no Electron, no I/O, no clock.
 */

/** Final draft bound agreed by the reply-suggest design (B1). */
export const REPLY_DRAFT_MAX_CHARS = 2000;

export type ReplyDraftErrorCode = "WECHAT_SUGGEST_EMPTY" | "WECHAT_SUGGEST_TOO_LONG";

export type ReplyDraftResult =
  | { ok: true; draft: string }
  | { ok: false; errorCode: ReplyDraftErrorCode };

/** Opening pair → matching closing pair stripped once the outer layer is removed. */
const QUOTE_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['"', '"'],
  ["'", "'"],
  ["\u201c", "\u201d"],
  ["\u2018", "\u2019"],
];

/**
 * Strip a full triple-backtick fence around the text when present, with an
 * optional language tag on the opening line. A fence missing its partner is
 * stripped independently (leading line / trailing token) so one stray fence
 * does not block the rest of the cleanup.
 */
function stripFences(text: string): string {
  const paired = text.match(/^```[^\r\n]*\r?\n([\s\S]*?)\r?\n?```$/);
  if (paired) {
    return paired[1];
  }
  const inline = text.match(/^```([\s\S]*?)```$/);
  if (inline) {
    return inline[1];
  }
  let stripped = text;
  if (stripped.startsWith("```")) {
    stripped = stripped.replace(/^```[^\r\n]*(?:\r?\n)?/, "");
  }
  if (stripped.endsWith("```")) {
    stripped = stripped.slice(0, -"```".length);
  }
  return stripped;
}

/** Strip one or more matching straight/curly quote layers around the text. */
function stripQuotes(text: string): string {
  let stripped = text;
  for (;;) {
    const pair = QUOTE_PAIRS.find(
      ([open, close]) =>
        stripped.length >= 2 && stripped.startsWith(open) && stripped.endsWith(close),
    );
    if (!pair) {
      return stripped;
    }
    stripped = stripped.slice(pair[0].length, stripped.length - pair[1].length).trim();
  }
}

/**
 * Normalize one model reply into a draft or a typed failure.
 *
 * Fences and matching quotes are removed, the result is trimmed, and the
 * cleaned text must be non-empty and at most `REPLY_DRAFT_MAX_CHARS`.
 */
export function cleanReplyDraft(text: string): ReplyDraftResult {
  const draft = stripQuotes(stripFences(text.trim())).trim();
  if (draft.length === 0) {
    return { ok: false, errorCode: "WECHAT_SUGGEST_EMPTY" };
  }
  if (draft.length > REPLY_DRAFT_MAX_CHARS) {
    return { ok: false, errorCode: "WECHAT_SUGGEST_TOO_LONG" };
  }
  return { ok: true, draft };
}
