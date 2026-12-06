/**
 * Issue-engine orchestration: the extraction and settlement passes plus the
 * runner that serialises extraction and owns the manual entry point.
 *
 * Pure by design — no Electron, no timers, no provider SDKs, no clock reads.
 * The caller injects the store, the read, the model, the clock, and the
 * logger, so every ruled behaviour is unit-testable with fakes and the wiring
 * in `index.ts` only has to adapt the real edges.
 */
import type { WechatMessageSummary, WechatWatchSession } from "@pi-desktop/shared";
import type { DraftIssue, OpenIssueRef } from "./extract.js";
import { mergeExtraction, parseExtractionOutput } from "./extract.js";
import { buildExtractionPrompt } from "./prompt.js";
import { ruleExtraction } from "./rules.js";
import { mergeSeenIds, nextWatermark, segmentMessages } from "./segments.js";
import { settleIssues } from "./settle.js";
import type { SettleCandidate } from "./types.js";

/** Re-read window before the watermark; the seen-id set filters the overlap. */
export const WATERMARK_OVERLAP_MS = 5 * 60 * 1000;

/** Extraction batches per pass; leftover rows continue next cycle. */
export const MAX_EXTRACTION_BATCHES = 3;

/** Watched sessions analysed per timer tick; the rest wait for later ticks. */
export const WATCHED_SESSIONS_PER_PASS = 3;

/** Rows per extraction read and per analysis batch. */
export const MESSAGE_PAGE_LIMIT = 200;

/** Per-call model ceiling; a hung provider must not wedge the pass slot. */
export const DEFAULT_MODEL_TIMEOUT_MS = 120_000;

/** Settlement defaults when the caller supplies no normalized thresholds. */
export const DEFAULT_AUTO_CLOSE_HOURS = 72;
export const DEFAULT_STALLED_DAYS = 14;

/**
 * The watch row plus the bounded seen-id list the host stores beside it. The
 * shared view type omits the internal ids because no renderer reads them.
 */
export type EngineWatchSession = WechatWatchSession & { watermarkIds?: string[] };

/**
 * Persistence surface the engine owns. Production is the host RPC client in
 * `index.ts`; tests inject an in-memory fake.
 */
export type EngineStore = {
  listWatched(): Promise<EngineWatchSession[]>;
  getState(sessionId: string): Promise<EngineWatchSession | null>;
  setState(
    sessionId: string,
    sessionTitle: string,
    state: {
      watermarkMs: number;
      ids: string[];
      analyzedAt: number;
      method: "llm" | "rule" | null;
      error: string | null;
      coverage: "truncated" | null;
    },
  ): Promise<void>;
  /** Open issues of one session only; settlement candidates are read separately. */
  listOpenIssues(sessionId: string): Promise<OpenIssueRef[]>;
  upsertIssue(input: {
    draft: DraftIssue;
    sessionId: string;
    sessionTitle: string;
    existingIssueId?: string;
    messages: WechatMessageSummary[];
  }): Promise<string>;
  listSettleCandidates(): Promise<SettleCandidate[]>;
  /**
   * Write one status transition. Resolves `true` when the row actually moved:
   * `extra.expectedStatus` is the engine settle precondition, and the host
   * no-ops (resolves `false`) when the stored status no longer matches it.
   */
  setIssueStatus(
    issueId: string,
    status: "open" | "done" | "stalled",
    extra: {
      autoDone: boolean;
      followUp: boolean;
      followUpAt?: number;
      expectedStatus?: "open" | "done" | "stalled" | "archived";
    },
  ): Promise<boolean>;
};

export type EngineDeps = {
  store: EngineStore;
  read(
    sessionId: string,
    sinceMs: number,
    limit: number,
  ): Promise<{ messages: WechatMessageSummary[]; truncated: boolean }>;
  /**
   * One model call. `signal` aborts the request when the call exceeds the
   * engine's per-call deadline (or the engine stops), so the implementation
   * must forward it to the provider.
   */
  model(input: { system: string; user: string; signal?: AbortSignal }): Promise<string>;
  now(): number;
  log(message: string, data?: unknown): void;
};

export type ExtractionCycleOptions = {
  maxBatches?: number;
  messageLimit?: number;
  /** Per-call model deadline in milliseconds; non-positive disables it. */
  modelTimeoutMs?: number;
};

export type ExtractionCycleResult = {
  issuesAdded: number;
  merged: number;
  batches: number;
  errorCode: string | null;
};

export type SettleCycleOptions = {
  autoCloseHours?: number;
  stalledDays?: number;
  messageLimit?: number;
};

export type SettleCycleResult = { closed: number; stalled: number };

/** The stable code an injected model or store error carries, when it has one. */
function readErrorCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null) return null;
  const record = error as { errorCode?: unknown; code?: unknown };
  const value = typeof record.errorCode === "string" ? record.errorCode : record.code;
  return typeof value === "string" && value.length > 0 ? value : null;
}

/**
 * Run one model call under the engine's per-call deadline.
 *
 * The call races a timer: when the deadline fires, the call's
 * `AbortController` aborts the in-flight request (so the provider stops
 * spending) and the race rejects with the stable `LLM_TIMEOUT` code, which
 * the batch path treats like any other model failure. Racing — not merely
 * aborting — is what releases the pass slot even when the implementation
 * ignores the signal.
 */
async function callModelWithinDeadline(
  deps: EngineDeps,
  prompt: { system: string; user: string },
  timeoutMs: number,
): Promise<string> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(
        Object.assign(new Error("the model call exceeded its deadline"), {
          errorCode: "LLM_TIMEOUT",
        }),
      );
    }, timeoutMs);
    timer.unref();
  });
  // The async wrapper turns a synchronous throw into a rejection so the
  // deadline below is always cleared and the timer never outlives the call.
  const call = (async () => deps.model({ ...prompt, signal: controller.signal }))();
  try {
    return await Promise.race([call, deadline]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * One extraction pass over one watched session.
 *
 * - The read starts {@link WATERMARK_OVERLAP_MS} before the row's watermark
 *   (clamped to the epoch) and remembered ids are dropped before analysis.
 * - Batches are segmented by conversation pause and capped at `maxBatches`;
 *   every batch goes through the model prompt, strict parse, and dedupe.
 * - A batch failure runs the keyword fallback exactly once, stops the pass,
 *   and keeps the watermark and seen ids unchanged so the next pass retries.
 * - Only a fully successful pass advances the watermark and appends the
 *   processed ids (bounded by {@link mergeSeenIds}).
 */
export async function runExtractionCycle(
  deps: EngineDeps,
  session: EngineWatchSession,
  options: ExtractionCycleOptions = {},
): Promise<ExtractionCycleResult> {
  const maxBatches = options.maxBatches ?? MAX_EXTRACTION_BATCHES;
  const limit = options.messageLimit ?? MESSAGE_PAGE_LIMIT;
  const modelTimeoutMs = options.modelTimeoutMs ?? DEFAULT_MODEL_TIMEOUT_MS;
  const previousIds = session.watermarkIds ?? [];
  let issuesAdded = 0;
  let merged = 0;
  let batches = 0;
  try {
    const sinceMs = Math.max(0, session.watermarkMs - WATERMARK_OVERLAP_MS);
    const page = await deps.read(session.sessionId, sinceMs, limit);
    const seen = new Set(previousIds);
    const fresh = page.messages.filter((message) => !seen.has(message.id));
    if (fresh.length === 0) {
      // Nothing unseen. A truncated window whose whole page is already seen
      // would otherwise be re-read forever, never reaching the older gap: per
      // design §5.1, record the coverage and jump the watermark to the oldest
      // returned row so the next read starts below this window.
      if (page.truncated && page.messages.length > 0) {
        deps.log("issue extraction truncated window fully seen", session.sessionId);
        await deps.store.setState(session.sessionId, session.sessionTitle, {
          watermarkMs: Math.max(session.watermarkMs, page.messages[0].createdAt),
          ids: previousIds,
          analyzedAt: deps.now(),
          method: null,
          error: null,
          coverage: "truncated",
        });
      }
      // Otherwise idle: no store writes and no model calls on an idle session.
      return { issuesAdded: 0, merged: 0, batches: 0, errorCode: null };
    }
    const openIssues = await deps.store.listOpenIssues(session.sessionId);
    const processed: WechatMessageSummary[] = [];
    let failureCode: string | null = null;
    for (const batch of segmentMessages(fresh).slice(0, maxBatches)) {
      batches += 1;
      try {
        const prompt = buildExtractionPrompt({ messages: batch, openIssues });
        const raw =
          modelTimeoutMs > 0
            ? await callModelWithinDeadline(deps, prompt, modelTimeoutMs)
            : await deps.model(prompt);
        const parsed = parseExtractionOutput(raw, batch);
        if (parsed === null) throw new Error("invalid model output");
        const outcome = mergeExtraction({ output: parsed, openIssues });
        for (const draft of outcome.create) {
          await deps.store.upsertIssue({
            draft,
            sessionId: session.sessionId,
            sessionTitle: session.sessionTitle,
            messages: batch,
          });
          issuesAdded += 1;
        }
        for (const entry of outcome.merge) {
          await deps.store.upsertIssue({
            draft: entry.draft,
            sessionId: session.sessionId,
            sessionTitle: session.sessionTitle,
            existingIssueId: entry.issueId,
            messages: batch,
          });
          merged += 1;
        }
        processed.push(...batch);
      } catch (error) {
        failureCode = readErrorCode(error) ?? "LLM_FAILED";
        deps.log("issue extraction batch failed", failureCode);
        for (const draft of ruleExtraction(batch)) {
          await deps.store.upsertIssue({
            draft,
            sessionId: session.sessionId,
            sessionTitle: session.sessionTitle,
            messages: batch,
          });
          issuesAdded += 1;
        }
        // One rule fallback per pass; the watermark stays put for a retry.
        break;
      }
    }
    const advanced = failureCode === null;
    await deps.store.setState(session.sessionId, session.sessionTitle, {
      watermarkMs: advanced
        ? Math.max(session.watermarkMs, nextWatermark(processed).watermarkMs)
        : session.watermarkMs,
      ids: advanced ? mergeSeenIds(previousIds, processed) : previousIds,
      analyzedAt: deps.now(),
      method: advanced ? "llm" : "rule",
      error: failureCode,
      coverage: page.truncated ? "truncated" : null,
    });
    return { issuesAdded, merged, batches, errorCode: failureCode };
  } catch (error) {
    deps.log("issue extraction pass failed", readErrorCode(error) ?? String(error));
    try {
      await deps.store.setState(session.sessionId, session.sessionTitle, {
        watermarkMs: session.watermarkMs,
        ids: previousIds,
        analyzedAt: deps.now(),
        method: null,
        error: "ANALYSIS_FAILED",
        coverage: null,
      });
    } catch (stateError) {
      deps.log("issue analysis state write failed", String(stateError));
    }
    return { issuesAdded, merged, batches, errorCode: "ANALYSIS_FAILED" };
  }
}

/**
 * One rule-only settlement pass over the account's open issues. No model call
 * is possible here: settlement is deterministic and never closes on a guess.
 *
 * Candidates are grouped by session and each session is read once from its
 * earliest anchor (clamped to the epoch). A truncated read means the window
 * cannot prove silence or follow-up, so that session keeps its statuses and
 * is logged; every other session still settles. A settled issue whose
 * follow-up moment changed is refreshed in place (the row stays open).
 * Non-positive thresholds (a settings normalizer can floor a sub-unit value
 * to 0) fall back to defaults so one bad number cannot stall or close
 * everything at once.
 */
export async function runSettleCycle(
  deps: EngineDeps,
  options: SettleCycleOptions = {},
): Promise<SettleCycleResult> {
  const positiveOr = (value: number | undefined, fallback: number): number =>
    typeof value === "number" && value > 0 ? value : fallback;
  const thresholds = {
    autoCloseHours: positiveOr(options.autoCloseHours, DEFAULT_AUTO_CLOSE_HOURS),
    stalledDays: positiveOr(options.stalledDays, DEFAULT_STALLED_DAYS),
  };
  const limit = options.messageLimit ?? MESSAGE_PAGE_LIMIT;
  const candidates = await deps.store.listSettleCandidates();
  const bySession = new Map<string, SettleCandidate[]>();
  for (const candidate of candidates) {
    if (candidate.status !== "open") continue;
    const group = bySession.get(candidate.sessionId);
    if (group) group.push(candidate);
    else bySession.set(candidate.sessionId, [candidate]);
  }
  const messagesBySession = new Map<string, WechatMessageSummary[]>();
  const settled: SettleCandidate[] = [];
  for (const [sessionId, group] of bySession) {
    const sinceMs = Math.max(0, Math.min(...group.map((candidate) => candidate.anchorAt)));
    let page: { messages: WechatMessageSummary[]; truncated: boolean };
    try {
      page = await deps.read(sessionId, sinceMs, limit);
    } catch (error) {
      deps.log("issue settle read failed", String(error));
      continue;
    }
    if (page.truncated) {
      deps.log("issue settle skipped: truncated read", sessionId);
      continue;
    }
    messagesBySession.set(sessionId, page.messages);
    settled.push(...group);
  }
  const updates = settleIssues(settled, messagesBySession, deps.now(), thresholds);
  const candidatesById = new Map(settled.map((candidate) => [candidate.id, candidate]));
  let closed = 0;
  let stalled = 0;
  for (const update of updates) {
    // Every settle write carries `expectedStatus: "open"`: the candidate read
    // happened before this write, so an issue the operator already moved
    // (done, archived, or reopened elsewhere) makes the write a no-op instead
    // of overwriting that decision. A no-op is not an error.
    if (update.status === "done") {
      const applied = await deps.store.setIssueStatus(update.issueId, "done", {
        autoDone: true,
        followUp: update.followUp,
        followUpAt: update.followUpAt,
        expectedStatus: "open",
      });
      if (applied) closed += 1;
    } else if (update.status === "stalled") {
      const applied = await deps.store.setIssueStatus(update.issueId, "stalled", {
        autoDone: false,
        followUp: update.followUp,
        expectedStatus: "open",
      });
      if (applied) stalled += 1;
    } else {
      // The follow-up flag feeds the panel, so a refreshed reply moment must
      // survive the pass. The row is already open, so the host keeps its
      // status and reopen counter; unchanged candidates cost no write.
      const candidate = candidatesById.get(update.issueId);
      if (!candidate) continue;
      if (candidate.followUp === update.followUp && candidate.followUpAt === update.followUpAt) {
        continue;
      }
      await deps.store.setIssueStatus(update.issueId, "open", {
        autoDone: false,
        followUp: update.followUp,
        followUpAt: update.followUpAt,
        expectedStatus: "open",
      });
    }
  }
  return { closed, stalled };
}

/** The per-pass state the wiring resolves (settings, provider, account). */
export type EnginePassContext = {
  /**
   * False while the user's global switch is off. Every pass then does nothing
   * at all: the timer passes exit before any issue read or model call, and
   * manual analysis fails closed with `WECHAT_UNSUPPORTED`.
   */
  enabled: boolean;
  thresholds: { autoCloseHours: number; stalledDays: number };
  deps: EngineDeps;
};

export type EnginePrepareInput = {
  /**
   * Tells the wiring which pass it is preparing. The global-switch gate is
   * the same for both kinds of pass.
   */
  manual: boolean;
};

export type EngineCycleRunnerOptions = {
  /**
   * Resolves one live pass; `null` means it cannot run now (host down, WeChat
   * disconnected, no configured account).
   */
  prepare(input: EnginePrepareInput): Promise<EnginePassContext | null>;
  now(): number;
  log(message: string, data?: unknown): void;
  /** Per-call model deadline forwarded to every extraction pass. */
  modelTimeoutMs?: number;
};

export type EngineCycleRunnerState = {
  extractionBusy: boolean;
  settleBusy: boolean;
};

export type EngineCycleRunner = {
  /**
   * The timer tick body: processes watched sessions, one pass at a time.
   * Takes the round-robin cursor (the last visited session id, `null` on a
   * fresh start) and resolves the cursor for the next tick, so the caller
   * owns the only copy and no rotation state reaches the store.
   */
  runWatchedPass(cursor?: string | null): Promise<string | null>;
  /** The settle tick body: rule-only status transitions for open issues. */
  runSettlePass(): Promise<void>;
  /** The manual entry point: one extraction for the given session. */
  analyzeNow(sessionId: string, sessionTitle: string): Promise<ExtractionCycleResult>;
  getState(): EngineCycleRunnerState;
};

/**
 * Fair initial order: least recently analysed first (a never-analysed row
 * sorts before any analysed one), ties by session id so the order is stable
 * across ticks.
 */
function compareWatchedSessions(left: EngineWatchSession, right: EngineWatchSession): number {
  const leftAt = left.lastAnalyzedAt ?? Number.NEGATIVE_INFINITY;
  const rightAt = right.lastAnalyzedAt ?? Number.NEGATIVE_INFINITY;
  if (leftAt !== rightAt) return leftAt < rightAt ? -1 : 1;
  if (left.sessionId === right.sessionId) return 0;
  return left.sessionId < right.sessionId ? -1 : 1;
}

/**
 * Round-robin selection for one watched tick.
 *
 * A first pass (no cursor) or a lost cursor starts from the fair order above.
 * Every later pass continues after the cursor in session-id order with
 * wraparound, so a pass that writes no state — an idle conversation — still
 * advances the rotation: every watched session is visited within
 * ceil(N / perPass) ticks. Pure selection; the caller keeps the cursor.
 */
export function selectWatchedBatch(
  watched: EngineWatchSession[],
  cursor: string | null = null,
  perPass: number = WATCHED_SESSIONS_PER_PASS,
): { batch: EngineWatchSession[]; nextCursor: string | null } {
  if (watched.length === 0 || perPass < 1) return { batch: [], nextCursor: null };
  const byId = [...watched].sort((left, right) =>
    left.sessionId < right.sessionId ? -1 : left.sessionId > right.sessionId ? 1 : 0,
  );
  // An unwatched or forgotten cursor restarts from the fair order's first row.
  const anchor = cursor === null ? -1 : byId.findIndex((row) => row.sessionId === cursor);
  if (anchor < 0) {
    const batch = [...watched].sort(compareWatchedSessions).slice(0, perPass);
    return { batch, nextCursor: batch[batch.length - 1]?.sessionId ?? null };
  }
  const batch: EngineWatchSession[] = [];
  for (let offset = 1; offset <= Math.min(perPass, byId.length); offset += 1) {
    batch.push(byId[(anchor + offset) % byId.length]);
  }
  return { batch, nextCursor: batch[batch.length - 1]?.sessionId ?? null };
}

/**
 * Serialised engine passes. Exactly one extraction runs at a time: a timer
 * tick while busy is dropped (the next tick catches up), and manual analysis
 * waits for the in-flight pass before taking the slot itself.
 */
export function createWechatIssueCycleRunner(
  options: EngineCycleRunnerOptions,
): EngineCycleRunner {
  let extractionInFlight: Promise<unknown> | null = null;
  let settleBusy = false;
  const extractionOptions: ExtractionCycleOptions | undefined =
    options.modelTimeoutMs === undefined
      ? undefined
      : { modelTimeoutMs: options.modelTimeoutMs };

  function trackExtraction<T>(run: Promise<T>, fallback: T): Promise<T> {
    const tracked: Promise<T> = run
      .catch((error) => {
        options.log("issue extraction pass failed", String(error));
        return fallback;
      })
      .finally(() => {
        if (extractionInFlight === tracked) extractionInFlight = null;
      });
    extractionInFlight = tracked;
    return tracked;
  }

  async function executeWatchedPass(cursor: string | null): Promise<string | null> {
    const context = await options.prepare({ manual: false });
    if (!context || !context.enabled) return cursor;
    const watched = (await context.deps.store.listWatched()).filter(
      (session) => session.watched === true,
    );
    // Cursor-based round-robin (see selectWatchedBatch): each tick visits the
    // next WATCHED_SESSIONS_PER_PASS sessions after the previous tick's last
    // one, so an idle pass — which writes no state — cannot pin the same rows
    // and starve the rest of the watchlist.
    const { batch, nextCursor } = selectWatchedBatch(watched, cursor);
    for (const session of batch) {
      await runExtractionCycle(context.deps, session, extractionOptions);
    }
    return nextCursor;
  }

  function runWatchedPass(cursor: string | null = null): Promise<string | null> {
    // A dropped tick leaves the rotation where it was: the next tick continues
    // from the same cursor instead of skipping a window.
    if (extractionInFlight) return Promise.resolve(cursor);
    return trackExtraction(executeWatchedPass(cursor), cursor);
  }

  async function executeSettlePass(): Promise<void> {
    const context = await options.prepare({ manual: false });
    if (!context || !context.enabled) return;
    const result = await runSettleCycle(context.deps, context.thresholds);
    if (result.closed > 0 || result.stalled > 0) {
      options.log("issue settle pass applied updates", result);
    }
  }

  function runSettlePass(): Promise<void> {
    if (settleBusy) return Promise.resolve();
    settleBusy = true;
    return executeSettlePass()
      .catch((error) => options.log("issue settle pass failed", String(error)))
      .finally(() => {
        settleBusy = false;
      });
  }

  async function executeAnalyze(
    sessionId: string,
    sessionTitle: string,
  ): Promise<ExtractionCycleResult> {
    const context = await options.prepare({ manual: true });
    if (!context) {
      throw Object.assign(new Error("the issue engine is unavailable"), {
        errorCode: "WECHAT_RESTARTING",
      });
    }
    // The global switch off means zero model calls and zero issue reads; a
    // manual request fails closed before it touches the store.
    if (!context.enabled) {
      throw Object.assign(new Error("smart issues are disabled"), {
        errorCode: "WECHAT_UNSUPPORTED",
      });
    }
    let state: EngineWatchSession | null = null;
    try {
      state = await context.deps.store.getState(sessionId);
    } catch (error) {
      // Falling back to a virtual watermark here could move a watched row's
      // watermark backward, so an unreadable state fails the manual request.
      options.log("issue analysis state read failed", String(error));
      throw Object.assign(new Error("the issue analysis state is unreadable"), {
        errorCode: "WECHAT_RESTARTING",
      });
    }
    // An unwatched or never-analysed conversation starts from a virtual
    // watermark of zero; the state write below never flips the watch flag.
    const session: EngineWatchSession = {
      sessionId,
      sessionTitle,
      watched: state?.watched === true,
      watermarkMs: state?.watermarkMs ?? 0,
      watermarkIds: state?.watermarkIds ?? [],
    };
    return runExtractionCycle(context.deps, session, extractionOptions);
  }

  async function analyzeNow(
    sessionId: string,
    sessionTitle: string,
  ): Promise<ExtractionCycleResult> {
    // Ruling: manual analysis awaits the in-flight pass, then takes the slot.
    while (extractionInFlight) await extractionInFlight;
    const run = executeAnalyze(sessionId, sessionTitle);
    const tracked = run
      .then(
        () => undefined,
        () => undefined,
      )
      .finally(() => {
        if (extractionInFlight === tracked) extractionInFlight = null;
      });
    extractionInFlight = tracked;
    return run;
  }

  return {
    runWatchedPass,
    runSettlePass,
    analyzeNow,
    getState: () => ({ extractionBusy: extractionInFlight !== null, settleBusy }),
  };
}
