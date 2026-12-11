/**
 * Hidden reply-suggest session manager (B3).
 *
 * Drives at most one bounded, hidden agent session per suggestion: creates a
 * hidden transcript through the host, prompts the sidecar with the Main-only
 * tool policy, collects the final assistant text from `agent.event`
 * envelopes, enforces the wall-clock deadline, and removes the hidden session
 * on every exit path. Cleanup drops the persistence outbox's queued appends
 * for the deleted row, mirroring the renderer session-delete contract, so an
 * in-flight flush cannot recreate a visible "Recovered session" from hidden
 * tool rows or customer content. Cleanup never replaces the run's outcome; a
 * leftover transcript is swept by `reapStale` on the next startup.
 *
 * `abortActive` ends the live run (or supersedes one still in setup) when the
 * app quits or the WeChat account disconnects. Cancel and the 60 s deadline
 * cover the setup phase too: the request is registered before its first I/O,
 * so a request still resolving the provider, the connection, the title, the
 * shell, or session creation settles `WECHAT_SUGGEST_CANCELLED` (or
 * `WECHAT_SUGGEST_TIMEOUT`), and any hidden session it managed to create is
 * removed. One fixed diagnostics record per request carries identifiers,
 * counters, and the outcome — never message content.
 *
 * All I/O edges — host, sidecar, provider resolution, issue summaries,
 * connection state, clock, timers, logging — are injected, so the whole flow
 * is unit testable. Task 7b wires the real sidecar observer, register, and
 * startup sweep. Hidden sessions and their ids stay Main-only.
 */
import { randomUUID } from "node:crypto";
import type { RuntimeProviderConfig } from "@pi-desktop/agent-runtime";
import type { AgentEventEnvelope, CommandShellOption } from "@pi-desktop/shared";
import {
  buildReplySuggestPrompt,
  WECHAT_REPLY_SUGGEST_TOOL_ALLOWLIST,
  type ReplySuggestIssue,
} from "./prompt";
import { cleanReplyDraft } from "./result";

export type { ReplySuggestIssue } from "./prompt";

/** A suggestion request is bounded end to end, setup included. */
export const REPLY_SUGGEST_TIMEOUT_MS = 60_000;

/** Crash-leftover hidden transcripts older than this are swept at startup. */
export const REPLY_SUGGEST_STALE_AFTER_MS = 24 * 60 * 60 * 1000;

/** The hidden turn may make at most this many tool calls (design §5.2). */
const REPLY_SUGGEST_MAX_TOOL_CALLS = 4;

/** The reply is short; the cap keeps a runaway generation cheap. */
const REPLY_SUGGEST_MAX_OUTPUT_TOKENS = 1200;

/** Hidden session title prefix; the row is never listed, so this is diagnostics only. */
const HIDDEN_TITLE_PREFIX = "Reply suggestion · ";

/** Host sessions bound titles at 80 code points (`MAX_SESSION_TITLE_CHARS`). */
const HIDDEN_TITLE_MAX_CHARS = 80;

/** Every typed failure a suggestion can resolve with (design §5.4). */
export type ReplySuggestErrorCode =
  | "WECHAT_SUGGEST_UNAVAILABLE"
  | "WECHAT_SUGGEST_CANCELLED"
  | "WECHAT_SUGGEST_TIMEOUT"
  | "WECHAT_SUGGEST_LIMIT"
  | "WECHAT_SUGGEST_EMPTY"
  | "WECHAT_SUGGEST_TOO_LONG"
  | "WECHAT_SUGGEST_FAILED"
  | "WECHAT_NOT_CONNECTED"
  | "WECHAT_RESTARTING";

export type ReplySuggestError = {
  errorCode: ReplySuggestErrorCode;
  /** Stable English fallback; the renderer maps `errorCode` to i18n copy. */
  message: string;
};

export type ReplySuggestResult = {
  draft: string;
  providerId: string;
  modelId: string;
  toolCalls: number;
};

/**
 * One fixed diagnostics record per suggestion request. It carries identifiers,
 * counters, and the outcome only — never the target conversation, the draft,
 * or any message content.
 */
export type ReplySuggestRunDiagnostics = {
  requestId: string;
  operatorId: string;
  providerId: string;
  modelId: string;
  toolCalls: number;
  toolFailures: number;
  durationMs: number;
  outcome: "ok" | ReplySuggestErrorCode;
  /** Present only when a lifecycle event (quit, disconnect) aborted the run. */
  abortReason?: string;
};

/** The host RPC surface the manager needs; `HostProcess` satisfies it. */
export type HostLike = {
  call<T = unknown>(method: string, params?: unknown): Promise<T>;
};

/** The agent-sidecar RPC surface; `AgentSidecar` satisfies it. */
export type SidecarLike = {
  call<T = unknown>(method: string, params?: unknown): Promise<T>;
};

export type WechatReplySuggestManagerDeps = {
  /** Live host handle; null while the backend is down or restarting. */
  host: () => HostLike | null;
  /** Live sidecar handle; null while the agent runtime is down or restarting. */
  sidecar: () => SidecarLike | null;
  /** Resolve the model binding; null when nothing is configured or bound. */
  resolveProvider: () => Promise<RuntimeProviderConfig | null>;
  /**
   * The active command shell; the sidecar launch contract requires it. The
   * host resolves it asynchronously, so a promise is accepted.
   */
  commandShell: () => CommandShellOption | Promise<CommandShellOption>;
  /** Open issue summaries for the target conversation, newest first. */
  readIssues: (sessionId: string) => Promise<ReplySuggestIssue[]>;
  /** Whether the WeChat service is connected for the acting account. */
  ensureConnected: () => Promise<boolean>;
  /**
   * Drop queued transcript appends for a deleted session (the renderer's
   * session-delete contract, D318). Without it a flush that lands after the
   * hidden row is deleted recreates a visible `normal` session that carries
   * hidden tool rows and customer content.
   */
  dropSession: (sessionId: string) => Promise<void>;
  /**
   * Register the hidden turn in Main's dispatch guard before the sidecar
   * starts it. The hidden path bypasses the renderer prompt lifecycle, so
   * without this the WeChat tools are refused as no-longer-dispatchable.
   */
  setActiveTurn: (sessionId: string, turnId: string) => void;
  /** Release the hidden turn after settlement (value-guarded by the caller). */
  clearActiveTurn: (sessionId: string, turnId: string) => void;
  /** One fixed, content-free diagnostics record per suggestion request. */
  log?: (record: ReplySuggestRunDiagnostics) => void;
  /** Clock for sweep arithmetic and run durations (injectable for tests). */
  now: () => number;
  setTimeout: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
  clearTimeout: (handle: ReturnType<typeof setTimeout>) => void;
};

export type WechatReplySuggestManager = {
  suggest(input: {
    sessionId: string;
    operatorId: string;
    /**
     * The renderer-visible conversation title. It is only a display name for
     * the hidden row and the prompt's target line; the id stays authoritative.
     * When absent, the manager probes the transcript for a title instead.
     */
    sessionTitle?: string;
  }): Promise<ReplySuggestResult | ReplySuggestError>;
  /**
   * End one conversation's suggestion whether it is driving a hidden turn or
   * still in setup: a request cancelled before its hidden session exists can
   * neither create one nor start a turn afterwards.
   */
  cancel(sessionId: string): void;
  /**
   * End the live suggestion, or supersede one still in setup so it can never
   * register a turn, then clean up. `reason` lands in the run's diagnostics
   * record; it is a fixed token such as "app-quit", never content.
   */
  abortActive(reason?: string): Promise<void>;
  /**
   * Sweep crash-leftover hidden transcripts. Reports whether the sweep
   * actually reached the host so the startup caller can retry a failed or
   * not-yet-booted attempt instead of losing the only sweep of the launch.
   */
  reapStale(): Promise<boolean>;
  /**
   * Hand one sidecar envelope to the manager and report whether it belongs to
   * a hidden suggestion session. The sidecar uses that answer to skip its
   * renderer/LAN fan-out while transcript persistence still runs.
   */
  observe(envelope: AgentEventEnvelope): boolean;
  /** Whether this session id is a known hidden suggestion session. */
  isHiddenSession(sessionId: string): boolean;
};

/** Developer-facing fallbacks only; the renderer maps the codes to i18n. */
const SUGGEST_ERROR_MESSAGES: Record<ReplySuggestErrorCode, string> = {
  WECHAT_SUGGEST_UNAVAILABLE: "No reply-suggest model is configured",
  WECHAT_SUGGEST_CANCELLED: "The reply suggestion was cancelled",
  WECHAT_SUGGEST_TIMEOUT: "The reply suggestion timed out",
  WECHAT_SUGGEST_LIMIT: "The reply suggestion reached its tool budget",
  WECHAT_SUGGEST_EMPTY: "The model returned an empty reply",
  WECHAT_SUGGEST_TOO_LONG: "The model reply was too long",
  WECHAT_SUGGEST_FAILED: "The reply suggestion failed",
  WECHAT_NOT_CONNECTED: "WeChat is not connected",
  WECHAT_RESTARTING: "The agent backend is restarting",
};

type ReplySuggestOutcome = ReplySuggestResult | ReplySuggestError;

/**
 * Per-request diagnostic fields, shared between the request flow and the
 * registered run so the one record emitted at settlement sees the final
 * counters and provider binding.
 */
type RunStats = {
  requestId: string;
  operatorId: string;
  startedAt: number;
  providerId: string;
  modelId: string;
  toolCalls: number;
  toolFailures: number;
  abortReason: string | undefined;
};

/** One in-flight suggestion; the manager holds at most one active and one pending. */
type ActiveRun = {
  /** The WeChat conversation this run belongs to (the renderer-facing id). */
  requestSessionId: string;
  /** Hidden transcript id; Main-only. Null until `session.create` returns. */
  hiddenId: string | null;
  /** Turn id registered in Main's dispatch guard; null until the prompt starts. */
  turnId: string | null;
  stats: RunStats;
  latestAssistantText: string;
  timer: ReturnType<typeof setTimeout> | undefined;
  /** Set synchronously on settlement; later terminal events are ignored. */
  settled: boolean;
  resolve: (outcome: ReplySuggestOutcome) => void;
};

function failure(
  errorCode: ReplySuggestErrorCode,
  message?: string,
): ReplySuggestError {
  return { errorCode, message: message ?? SUGGEST_ERROR_MESSAGES[errorCode] };
}

/**
 * Assistant text carried by one `message_end` payload. Persisted rows carry a
 * string; raw provider streams can deliver text blocks, so both shapes are
 * accepted. A non-assistant message yields `null` and must not clear the
 * text captured from an earlier assistant message.
 */
function assistantMessageText(message: unknown): string | null {
  if (!message || typeof message !== "object") return null;
  const candidate = message as { role?: unknown; content?: unknown };
  if (candidate.role !== "assistant") return null;
  const content = candidate.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  let text = "";
  for (const block of content) {
    if (
      block &&
      typeof block === "object" &&
      (block as { type?: unknown }).type === "text" &&
      typeof (block as { text?: unknown }).text === "string"
    ) {
      text += (block as { text: string }).text;
    }
  }
  return text;
}

/** Host sessions bound titles at 80 code points; count code points, not UTF-16 units. */
function hiddenSessionTitle(title: string): string {
  return Array.from(`${HIDDEN_TITLE_PREFIX}${title}`)
    .slice(0, HIDDEN_TITLE_MAX_CHARS)
    .join("");
}

/** Resolve one promise from outside its executor without a non-null assertion. */
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolveFn: ((value: T) => void) | undefined;
  const promise = new Promise<T>((resolve) => {
    resolveFn = resolve;
  });
  return {
    promise,
    resolve: (value: T) => resolveFn?.(value),
  };
}

export function createWechatReplySuggestManager(
  deps: WechatReplySuggestManagerDeps,
): WechatReplySuggestManager {
  // One registered run driving a hidden turn; at most one at a time.
  let activeRun: ActiveRun | null = null;
  // One request still in setup (no hidden session yet). It can coexist with
  // `activeRun` until it supersedes the older run; registration happens
  // before the first I/O so Cancel and the deadline can end it.
  let pendingRun: ActiveRun | null = null;
  // Monotonic request token; a request that loses the race settles CANCELLED
  // instead of creating a second hidden session. `abortActive` bumps it too,
  // so a request still resolving provider/title/shell/creation never registers.
  let requestToken = 0;
  // Diagnostics correlation only; never a session or conversation id.
  let requestSeq = 0;
  // Hidden transcript ids that still exist. The id leaves the set with the
  // transcript, so late envelopes of a deleted session are not reported hidden.
  const hiddenIds = new Set<string>();

  /**
   * Read the target conversation's title for the hidden row and the prompt.
   * The conversation may not be a Desktop session at all; either way the id
   * stays authoritative inside the prompt, so a failed read never blocks the
   * suggestion.
   */
  const readSessionTitle = async (host: HostLike, sessionId: string): Promise<string> => {
    try {
      const result = await host.call<{ session?: { title?: unknown } | null }>("session.get", {
        id: sessionId,
        messageLimit: 1,
      });
      const title = typeof result?.session?.title === "string" ? result.session.title.trim() : "";
      return title || sessionId;
    } catch {
      return sessionId;
    }
  };

  /** Issue summaries enrich the prompt; a failed read falls back to none. */
  const readIssuesSafe = async (sessionId: string): Promise<ReplySuggestIssue[]> => {
    try {
      const issues = await deps.readIssues(sessionId);
      return Array.isArray(issues) ? issues : [];
    } catch {
      return [];
    }
  };

  /**
   * Remove one hidden session. Failures are swallowed on purpose: a missed
   * dispose leaves a runtime that the next prompt rebuilds, a missed delete is
   * a hidden transcript the startup sweep reaps, and a missed outbox drop is
   * covered by the same sweep, so none may replace the run's outcome.
   */
  const cleanupHiddenSession = async (hiddenId: string, abort: boolean): Promise<void> => {
    try {
      const sidecar = deps.sidecar();
      const host = deps.host();
      if (abort && sidecar) {
        await sidecar.call("agent.abort", { sessionId: hiddenId }).catch(() => undefined);
      }
      if (sidecar) {
        await sidecar.call("agent.disposeSession", { sessionId: hiddenId }).catch(() => undefined);
      }
      if (host) {
        await host.call("session.delete", { id: hiddenId }).catch(() => undefined);
      }
      // Mirror the renderer session-delete contract (session-ipc.ts): after the
      // row is gone, drop every queued append for it. A transcript append that
      // flushed after the delete would otherwise recreate a visible `normal`
      // "Recovered session" carrying hidden tool rows and customer content.
      try {
        await deps.dropSession(hiddenId);
      } catch {
        // A missed drop is covered by the startup sweep, like a missed delete.
      }
    } finally {
      // Late envelopes of the deleted session arrive after this point and are
      // classified visible again: the transcript row is already gone (or will
      // be swept), so that one-hop window cannot reopen it for the user.
      hiddenIds.delete(hiddenId);
    }
  };

  /**
   * Settle a run exactly once: stop the deadline, drop the active slot,
   * clean up the hidden session, then resolve the waiting `suggest`.
   */
  const finishRun = async (
    run: ActiveRun,
    outcome: ReplySuggestOutcome,
    options: { abort?: boolean; reason?: string } = {},
  ): Promise<void> => {
    if (run.settled) return;
    run.settled = true;
    if (activeRun === run) activeRun = null;
    if (pendingRun === run) pendingRun = null;
    if (run.timer !== undefined) deps.clearTimeout(run.timer);
    if (options.reason !== undefined) run.stats.abortReason = options.reason;
    if (run.hiddenId !== null && run.turnId !== null) {
      deps.clearActiveTurn(run.hiddenId, run.turnId);
    }
    if (run.hiddenId !== null) {
      await cleanupHiddenSession(run.hiddenId, options.abort === true);
    }
    run.resolve(outcome);
  };

  /** Turn the captured text into the typed draft or cleanup failure. */
  const draftOutcome = (run: ActiveRun): ReplySuggestOutcome => {
    if (run.stats.toolCalls > 0 && run.stats.toolFailures >= run.stats.toolCalls) {
      // Every tool call failed; the final text is the model explaining the
      // failure, not a grounded draft. Return the typed failure instead.
      return failure("WECHAT_SUGGEST_FAILED");
    }
    const cleaned = cleanReplyDraft(run.latestAssistantText);
    if (!cleaned.ok) return failure(cleaned.errorCode);
    return {
      draft: cleaned.draft,
      providerId: run.stats.providerId,
      modelId: run.stats.modelId,
      toolCalls: run.stats.toolCalls,
    };
  };

  const observe = (envelope: AgentEventEnvelope): boolean => {
    const hidden = hiddenIds.has(envelope.sessionId);
    const run = activeRun;
    if (!run || run.settled || envelope.sessionId !== run.hiddenId) return hidden;
    const event = envelope.event;
    if (event.type === "message_end") {
      const text = assistantMessageText(event.message);
      if (text !== null) run.latestAssistantText = text;
      return hidden;
    }
    if (event.type === "tool_start") {
      run.stats.toolCalls += 1;
      return hidden;
    }
    if (event.type === "tool_end") {
      if (event.isError) run.stats.toolFailures += 1;
      return hidden;
    }
    if (event.type === "agent_end") {
      void finishRun(run, draftOutcome(run));
      return hidden;
    }
    if (event.type === "error") {
      // The runtime's classified error can quote provider diagnostics; the
      // fixed message keeps content out of the renderer's fallback text.
      void finishRun(run, failure("WECHAT_SUGGEST_FAILED"));
    }
    return hidden;
  };

  const cancel = (sessionId: string): void => {
    // A request still in setup is reachable only through `pendingRun`; bump
    // the token so a checkpoint it has not passed yet cannot create a session
    // or start a turn after the cancel.
    const pending = pendingRun;
    if (pending && pending.requestSessionId === sessionId) {
      requestToken += 1;
      void finishRun(pending, failure("WECHAT_SUGGEST_CANCELLED"), { abort: true });
    }
    // A registered run has no setup checkpoint left, so it must not bump the
    // token: that would fail an unrelated request still in setup.
    const run = activeRun;
    if (run && run.requestSessionId === sessionId) {
      void finishRun(run, failure("WECHAT_SUGGEST_CANCELLED"), { abort: true });
    }
  };

  /**
   * End the live suggestion, or supersede one still in setup so it can never
   * register a turn, then clean up. A pending setup request can coexist with
   * a registered run (the newer request registered while the older turn was
   * still running), so both slots end. `reason` lands in the run's
   * diagnostics record; it is a fixed token such as "app-quit", never content.
   */
  const abortActive = async (reason?: string): Promise<void> => {
    requestToken += 1;
    const active = activeRun;
    if (active) {
      await finishRun(active, failure("WECHAT_SUGGEST_CANCELLED"), { abort: true, reason });
    }
    const pending = pendingRun;
    if (pending) {
      await finishRun(pending, failure("WECHAT_SUGGEST_CANCELLED"), { abort: true, reason });
    }
  };

  /**
   * Sweep crash-leftover hidden transcripts. Returns whether the sweep reached
   * the host so the startup caller can retry a failed or not-yet-booted
   * attempt; a missed sweep only defers to the next launch.
   */
  const reapStale = async (): Promise<boolean> => {
    const host = deps.host();
    if (!host) return false;
    try {
      await host.call("session.reapStale", {
        kind: "reply_suggest",
        beforeMs: deps.now() - REPLY_SUGGEST_STALE_AFTER_MS,
      });
      return true;
    } catch {
      return false;
    }
  };

  /** One fixed diagnostics record per request; a throwing logger never fails it. */
  const logRun = (stats: RunStats, outcome: ReplySuggestOutcome): void => {
    if (!deps.log) return;
    const record: ReplySuggestRunDiagnostics = {
      requestId: stats.requestId,
      operatorId: stats.operatorId,
      providerId: stats.providerId,
      modelId: stats.modelId,
      toolCalls: stats.toolCalls,
      toolFailures: stats.toolFailures,
      durationMs: Math.max(0, deps.now() - stats.startedAt),
      outcome: "errorCode" in outcome ? outcome.errorCode : "ok",
      ...(stats.abortReason === undefined ? {} : { abortReason: stats.abortReason }),
    };
    try {
      deps.log(record);
    } catch {
      // Diagnostics are best-effort; they must not change the user's outcome.
    }
  };

  /**
   * Continue one registered request through setup: provider, connection,
   * backend, the older run, title/issues, the command shell, and hidden
   * session creation, then hand the run to `activeRun` and start the turn.
   * Every exit settles the run; the caller holds the deferred outcome rather
   * than this setup, so Cancel, a lifecycle abort, or the deadline resolves
   * the request even while one of these awaits is still pending.
   */
  const prepareRun = async (
    run: ActiveRun,
    token: number,
    input: { sessionId: string; operatorId: string; sessionTitle?: string },
    target: string,
  ): Promise<void> => {
    try {
      let provider: RuntimeProviderConfig | null = null;
      try {
        provider = await deps.resolveProvider();
      } catch {
        provider = null;
      }
      if (token !== requestToken) {
        return finishRun(run, failure("WECHAT_SUGGEST_CANCELLED"));
      }
      if (!provider) return finishRun(run, failure("WECHAT_SUGGEST_UNAVAILABLE"));
      run.stats.providerId = provider.id;
      run.stats.modelId = provider.modelId;

      let connected = false;
      try {
        connected = await deps.ensureConnected();
      } catch {
        connected = false;
      }
      if (token !== requestToken) {
        return finishRun(run, failure("WECHAT_SUGGEST_CANCELLED"));
      }
      if (!connected) return finishRun(run, failure("WECHAT_NOT_CONNECTED"));

      const host = deps.host();
      const sidecar = deps.sidecar();
      if (!host || !sidecar) return finishRun(run, failure("WECHAT_RESTARTING"));

      // One global run: the previous suggestion ends before this one starts, so
      // at most one hidden session is ever live.
      const previous = activeRun;
      if (previous) {
        await finishRun(previous, failure("WECHAT_SUGGEST_CANCELLED"), { abort: true });
        if (token !== requestToken) {
          return finishRun(run, failure("WECHAT_SUGGEST_CANCELLED"));
        }
      }

      // A title supplied by the renderer is the conversation's display name and
      // skips the probe; the probe is only the fallback for callers that have no
      // title (it names the hidden row and the prompt's target line).
      const suppliedTitle =
        typeof input?.sessionTitle === "string" ? input.sessionTitle.trim() : "";
      const [sessionTitle, issues] = await Promise.all([
        suppliedTitle !== "" ? Promise.resolve(suppliedTitle) : readSessionTitle(host, target),
        readIssuesSafe(target),
      ]);
      if (token !== requestToken) {
        return finishRun(run, failure("WECHAT_SUGGEST_CANCELLED"));
      }

      const { systemPrompt, userMessage } = buildReplySuggestPrompt({
        sessionId: target,
        sessionTitle,
        issues,
      });

      let commandShell: CommandShellOption;
      try {
        commandShell = await deps.commandShell();
      } catch {
        return finishRun(run, failure("WECHAT_SUGGEST_FAILED"));
      }
      if (token !== requestToken) {
        return finishRun(run, failure("WECHAT_SUGGEST_CANCELLED"));
      }

      let hiddenId: string;
      try {
        const created = await host.call<{ session?: { id?: unknown } | null }>("session.create", {
          title: hiddenSessionTitle(sessionTitle),
          mode: "agent",
          providerId: provider.id,
          modelId: provider.modelId,
          kind: "reply_suggest",
        });
        const id = typeof created?.session?.id === "string" ? created.session.id : "";
        if (!id) return finishRun(run, failure("WECHAT_SUGGEST_FAILED"));
        hiddenId = id;
        hiddenIds.add(hiddenId);
      } catch {
        return finishRun(run, failure("WECHAT_SUGGEST_FAILED"));
      }
      if (token !== requestToken) {
        // A newer request, Cancel, or the deadline won while this one was
        // creating its session: remove the orphan instead of starting a turn
        // nobody waits for. When Cancel or the deadline settled the request
        // before the row existed, this is the only cleanup it can get.
        await cleanupHiddenSession(hiddenId, false);
        return finishRun(run, failure("WECHAT_SUGGEST_CANCELLED"));
      }

      if (pendingRun === run) pendingRun = null;
      run.hiddenId = hiddenId;
      activeRun = run;

      // The hidden path bypasses the renderer prompt lifecycle: generate the
      // turn identity here, register it in Main's dispatch guard, and hand it
      // to the sidecar so tool requests carry the same id.
      const turnId = randomUUID();
      run.turnId = turnId;
      deps.setActiveTurn(hiddenId, turnId);

      try {
        await sidecar.call("agent.prompt", {
          sessionId: hiddenId,
          turnId,
          content: userMessage,
          toolAllowlist: WECHAT_REPLY_SUGGEST_TOOL_ALLOWLIST,
          maxToolCalls: REPLY_SUGGEST_MAX_TOOL_CALLS,
          maxOutputTokens: REPLY_SUGGEST_MAX_OUTPUT_TOKENS,
          systemPrompt,
          provider,
          commandShell,
        });
      } catch {
        // The turn never started (validation or transport failure); a terminal
        // event that raced ahead has already settled the run.
        await finishRun(run, failure("WECHAT_SUGGEST_FAILED"));
      }
    } catch {
      // Every expected failure is typed; this only keeps an unforeseen throw
      // from rejecting the detached request promise.
      await finishRun(run, failure("WECHAT_SUGGEST_FAILED"));
    }
  };

  /**
   * Register one request and start its setup, returning the deferred outcome.
   * Registration happens before the first I/O so Cancel and the deadline can
   * end the request while setup is still awaiting provider, connection,
   * title, shell, or session creation.
   */
  const runSuggest = (
    input: { sessionId: string; operatorId: string; sessionTitle?: string },
    stats: RunStats,
  ): Promise<ReplySuggestOutcome> => {
    const target =
      typeof input?.sessionId === "string" ? input.sessionId.trim() : "";
    if (!target) {
      return Promise.resolve(
        failure("WECHAT_SUGGEST_FAILED", "A target conversation is required"),
      );
    }
    const token = ++requestToken;

    const outcome = deferred<ReplySuggestOutcome>();
    const run: ActiveRun = {
      requestSessionId: target,
      hiddenId: null,
      turnId: null,
      stats,
      latestAssistantText: "",
      timer: undefined,
      settled: false,
      resolve: outcome.resolve,
    };
    pendingRun = run;
    run.timer = deps.setTimeout(() => {
      // A request still in setup must not create a session or start a turn
      // after the deadline: the token bump fails its next checkpoint and the
      // post-create check removes any orphan row. A request that a newer one
      // already superseded settles CANCELLED, not TIMEOUT, and must not bump
      // the token, which belongs to that newer request.
      const superseded = token !== requestToken;
      if (!superseded) requestToken += 1;
      void finishRun(
        run,
        failure(superseded ? "WECHAT_SUGGEST_CANCELLED" : "WECHAT_SUGGEST_TIMEOUT"),
        { abort: true },
      );
    }, REPLY_SUGGEST_TIMEOUT_MS);

    void prepareRun(run, token, input, target);
    return outcome.promise;
  };

  const suggest = async (input: {
    sessionId: string;
    operatorId: string;
    sessionTitle?: string;
  }): Promise<ReplySuggestOutcome> => {
    const stats: RunStats = {
      requestId: `reply-suggest-${++requestSeq}`,
      operatorId: typeof input?.operatorId === "string" ? input.operatorId : "",
      startedAt: deps.now(),
      providerId: "",
      modelId: "",
      toolCalls: 0,
      toolFailures: 0,
      abortReason: undefined,
    };
    let outcome: ReplySuggestOutcome;
    try {
      outcome = await runSuggest(input, stats);
    } catch {
      // Every expected failure is typed; this only keeps an unforeseen throw
      // from rejecting the renderer-facing request.
      outcome = failure("WECHAT_SUGGEST_FAILED");
    }
    logRun(stats, outcome);
    return outcome;
  };

  return {
    suggest,
    cancel,
    abortActive,
    reapStale,
    observe,
    isHiddenSession: (sessionId: string) => hiddenIds.has(sessionId),
  };
}
