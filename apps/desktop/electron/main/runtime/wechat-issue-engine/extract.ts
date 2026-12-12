/**
 * Model-output contract for issue extraction: strict parsing of the model's
 * JSON reply and rule-based dedupe against the session's open issues.
 *
 * Pure: no Electron, no I/O. The caller supplies the analyzed batch (for id
 * validation) and the open issues compiled from the store.
 */
import type { WechatIssueType, WechatMessageSummary } from "@pi-desktop/shared";
import { WECHAT_ISSUE_TYPES } from "@pi-desktop/shared";
import { titleSimilarity } from "./similarity.js";

/** The store-side view of an open issue the model may continue. */
export type OpenIssueRef = { id: string; type: string; title: string; anchorMessageId: string };

/** One extracted issue before persistence; `doubt` marks weak rule drafts. */
export type DraftIssue = {
  type: WechatIssueType;
  title: string;
  summary: string;
  customers: string[];
  severity?: "high" | "normal" | "low";
  anchorMessageId: string;
  evidenceMessageIds: string[];
  doubt: boolean;
};

export type ExtractionOutput = {
  issues: DraftIssue[];
  sameAs: Array<{ index: number; existingIssueId: string }>;
};

export type MergeResult = {
  create: DraftIssue[];
  merge: Array<{ issueId: string; draft: DraftIssue }>;
};

/** Titles and summaries are bounded so one reply cannot bloat a stored row. */
const TITLE_LIMIT = 120;
const SUMMARY_LIMIT = 400;
/** A draft names at most this many customers. */
const CUSTOMER_LIMIT = 10;

const isType = (value: unknown): value is WechatIssueType =>
  typeof value === "string" && (WECHAT_ISSUE_TYPES as readonly string[]).includes(value);

/**
 * The model is asked for strict JSON, but providers commonly wrap it in a
 * markdown fence or a sentence. Try the raw document, a fenced block, then
 * the first balanced `{...}`. This only removes transport wrappers: the
 * structural validation below still rejects any malformed extraction.
 */
function parseJsonDocument(text: string): unknown {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  const candidates: string[] = [trimmed];
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) candidates.push(fenced[1].trim());
  const object = firstJsonObject(trimmed);
  if (object !== null) candidates.push(object);
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch {
      // Try the next wrapper.
    }
  }
  return null;
}

/** The first balanced top-level object, respecting braces inside strings. */
function firstJsonObject(text: string): string | null {
  const start = text.indexOf("{");
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      continue;
    }
    if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return text.slice(start, index + 1);
    }
  }
  return null;
}

/**
 * Parse the model's raw reply. The whole document is validated in one pass and
 * any structural violation returns `null`, so a malformed batch is never
 * half-applied. When `batch` is supplied, `anchorMessageId` must name a batch
 * message and evidence ids are filtered to the batch; without a batch only
 * string ids are kept. `sameAs` entries that are not `{ index, existingIssueId }`
 * are dropped rather than failing the batch.
 */
export function parseExtractionOutput(
  text: string,
  batch?: WechatMessageSummary[],
): ExtractionOutput | null {
  const raw = parseJsonDocument(text);
  if (raw === null) return null;
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  if (!Array.isArray(record.issues) || !Array.isArray(record.sameAs ?? [])) return null;
  const ids = new Set((batch ?? []).map((message) => message.id));
  const issues: DraftIssue[] = [];
  for (const item of record.issues) {
    if (typeof item !== "object" || item === null) return null;
    const issue = item as Record<string, unknown>;
    if (
      !isType(issue.type) ||
      typeof issue.title !== "string" ||
      typeof issue.summary !== "string" ||
      typeof issue.anchorMessageId !== "string"
    ) {
      return null;
    }
    if (
      issue.title.length === 0 ||
      issue.title.length > TITLE_LIMIT ||
      issue.summary.length > SUMMARY_LIMIT
    ) {
      return null;
    }
    if (batch !== undefined && !ids.has(issue.anchorMessageId)) return null;
    const evidenceMessageIds = Array.isArray(issue.evidenceMessageIds)
      ? issue.evidenceMessageIds.filter(
          (value): value is string =>
            typeof value === "string" && (batch === undefined || ids.has(value)),
        )
      : [];
    issues.push({
      type: issue.type,
      title: issue.title,
      summary: issue.summary,
      customers: Array.isArray(issue.customers)
        ? issue.customers.filter((value): value is string => typeof value === "string").slice(0, CUSTOMER_LIMIT)
        : [],
      severity: issue.severity === "high" || issue.severity === "low" ? issue.severity : "normal",
      anchorMessageId: issue.anchorMessageId,
      evidenceMessageIds,
      doubt: false,
    });
  }
  const sameAs = ((record.sameAs ?? []) as unknown[]).flatMap((entry) => {
    if (typeof entry !== "object" || entry === null) return [];
    const candidate = entry as Record<string, unknown>;
    return typeof candidate.index === "number" && typeof candidate.existingIssueId === "string"
      ? [{ index: candidate.index, existingIssueId: candidate.existingIssueId }]
      : [];
  });
  return { issues, sameAs };
}

/**
 * Split parsed drafts into new issues and merges against open issues. The
 * model's explicit `sameAs` wins when it names a real open issue; otherwise a
 * same-type title with similarity >= 0.4 reuses that open issue; otherwise the
 * draft creates a new issue. Output order follows the drafts.
 */
export function mergeExtraction(input: {
  output: ExtractionOutput;
  openIssues: OpenIssueRef[];
}): MergeResult {
  const byId = new Map(input.openIssues.map((issue) => [issue.id, issue]));
  const merge: MergeResult["merge"] = [];
  const create: DraftIssue[] = [];
  input.output.issues.forEach((draft, index) => {
    const pointed = input.output.sameAs.find((entry) => entry.index === index)?.existingIssueId;
    if (pointed !== undefined && byId.has(pointed)) {
      merge.push({ issueId: pointed, draft });
      return;
    }
    const similar = input.openIssues.find(
      (issue) => issue.type === draft.type && titleSimilarity(issue.title, draft.title) >= 0.4,
    );
    if (similar !== undefined) {
      merge.push({ issueId: similar.id, draft });
      return;
    }
    create.push(draft);
  });
  return { create, merge };
}
