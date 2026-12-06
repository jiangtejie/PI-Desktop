/**
 * Keyword fallback for issue extraction. Used only when the model path fails:
 * the newest message from anyone but the connected account is inspected for
 * action keywords and, on a hit, becomes a single low-confidence `doubt`
 * draft anchored at that message.
 *
 * Pure: no Electron, no I/O.
 */
import type { WechatMessageSummary } from "@pi-desktop/shared";
import type { DraftIssue } from "./extract.js";

/** First matching group wins, so the order encodes rule precedence. */
const KEYWORDS: Array<{ type: DraftIssue["type"]; words: string[] }> = [
  { type: "logistics", words: ["物流", "快递", "发货", "到货", "单号"] },
  { type: "aftersales", words: ["退货", "退款", "换货", "售后", "坏了", "破损"] },
  { type: "price", words: ["多少钱", "价格", "优惠", "便宜", "报价"] },
  { type: "inquiry", words: ["还有吗", "有货", "尺码", "怎么用", "在哪", "吗？", "吗?"] },
  { type: "complaint", words: ["投诉", "差评", "太差", "不满意"] },
  { type: "suggestion", words: ["建议", "希望"] },
];

const TITLE_LIMIT = 120;
const SUMMARY_LIMIT = 400;
const FALLBACK_TITLE = "客户留言";

/**
 * Rule-only extraction over one batch. Only the last non-own message is
 * considered; a keyword hit yields one `doubt: true` draft with that message
 * as anchor and evidence. No hit, or no non-own message, yields no drafts.
 */
export function ruleExtraction(messages: WechatMessageSummary[]): DraftIssue[] {
  const tail = [...messages].reverse().find((message) => message.isSend !== true);
  if (tail === undefined) return [];
  const hit = KEYWORDS.find((entry) => entry.words.some((word) => tail.text.includes(word)));
  if (hit === undefined) return [];
  const title = tail.text.trim().slice(0, TITLE_LIMIT) || FALLBACK_TITLE;
  return [
    {
      type: hit.type,
      title,
      summary: tail.text.trim().slice(0, SUMMARY_LIMIT),
      customers: [tail.sender].filter(Boolean),
      anchorMessageId: tail.id,
      evidenceMessageIds: [tail.id],
      doubt: true,
    },
  ];
}
