/**
 * Prompt builder for issue extraction. Plain text only — the system message
 * pins the strict JSON contract and the user message carries the newest
 * message tail plus the session's open-issue appendix.
 *
 * Pure: no Electron, no I/O, no clock reads.
 */
import type { WechatMessageSummary } from "@pi-desktop/shared";
import type { OpenIssueRef } from "./extract.js";

/** Default cap on the rendered message tail; the newest messages win. */
const DEFAULT_MAX_CHARS = 40_000;

/** Each line's text is bounded so one huge message cannot crowd out the tail. */
const MESSAGE_TEXT_LIMIT = 500;

/**
 * Build `{ system, user }` for one extraction batch. Message lines render as
 * `[<message id>] <iso time> | <sender>[(me)] | <text>` so the model can
 * return the exact anchor/evidence ids the parser validates; the joined tail
 * is cut to `maxChars` from the start (keeping the newest lines), and the
 * open-issue appendix is appended after the tail so it is never truncated
 * away.
 */
export function buildExtractionPrompt(input: {
  messages: WechatMessageSummary[];
  openIssues: OpenIssueRef[];
  maxChars?: number;
}): { system: string; user: string } {
  const system = [
    "You extract actionable issues from a private-domain WeChat conversation.",
    "Return strict JSON only, no markdown:",
    '{"issues":[{"type":"complaint|aftersales|logistics|price|inquiry|suggestion|other","title":"<=120 chars","summary":"<=400 chars","customers":["..."],"severity":"high|normal|low","anchorMessageId":"...","evidenceMessageIds":["..."]}],"sameAs":[{"index":0,"existingIssueId":"..."}]}',
    "Every message line starts with its message id in [brackets]. Use the id itself, without the brackets, for anchorMessageId and evidenceMessageIds; never invent an id.",
    "Only extract customer requests that still need action. Point sameAs at an existing issue when the new messages continue it.",
    "Context markers such as [quote], [forward], [app], and [sticker] describe how a customer message arrived; they are not requests by themselves.",
  ].join("\n");
  const limit = input.maxChars ?? DEFAULT_MAX_CHARS;
  const lines = input.messages
    .filter((message) => message.system === undefined)
    .map(
      (message) =>
        `[${message.id}] ${new Date(message.createdAt).toISOString()} | ${message.sender}${message.isSend ? " (me)" : ""} | ${(message.displayText ?? message.text).slice(0, MESSAGE_TEXT_LIMIT)}`,
    );
  let user = lines.join("\n").slice(-limit);
  if (input.openIssues.length > 0) {
    user +=
      "\n\nOpen issues:\n" +
      input.openIssues
        .map((issue) => `${issue.id} | ${issue.type} | ${issue.title} | anchor: ${issue.anchorMessageId}`)
        .join("\n");
  }
  return { system, user };
}
