/**
 * Smart-issue engine wiring: the real edges behind the pure cycle orchestration.
 *
 * Everything here is adaptation — host RPC for the issue store, the WeChat
 * data service for reads, `completeOneShot` for the model, the connection
 * controller for the account key — plus the lifecycle the bootstrap owns:
 * two timers, an abort on stop, and the module-level accessor the renderer IPC
 * registration reads. The cycle logic itself stays in `cycle.ts` so it can be
 * tested without Electron.
 */
import { completeOneShot, type RuntimeProviderConfig } from "@pi-desktop/agent-runtime";
import {
  normalizeWechatIssueSettings,
  type WechatIssue,
  type WechatMessageSummary,
  type WechatMessagesSincePage,
} from "@pi-desktop/shared";
import { resolveComputerUseProvider } from "../../computer-use/provider";
import type { HostProcess } from "../../host-process";
import type { WechatConnectionController } from "../../wechat-connection-contract";
import { wechatAccountKey } from "../../wechat-issues-account";
import { wechatMessagesSince } from "../../wechat-service";
import {
  createWechatIssueCycleRunner,
  DEFAULT_AUTO_CLOSE_HOURS,
  DEFAULT_STALLED_DAYS,
  type EngineDeps,
  type EnginePassContext,
  type EngineStore,
  type EngineWatchSession,
  type ExtractionCycleResult,
} from "./cycle.js";
import type { DraftIssue } from "./extract.js";
import type { SettleCandidate } from "./types.js";

/** The host call surface the engine needs; `HostProcess` satisfies it. */
export type WechatIssueEngineHost = Pick<HostProcess, "call">;

export type WechatIssueEngineWiring = {
  /** Live host handle; null while the backend is down or restarting. */
  getHost: () => WechatIssueEngineHost | null;
  /** The installed connection controller; `get()` never starts the service. */
  controller: Pick<WechatConnectionController, "get">;
  /** Vendor OAuth request auth for an OAuth-bound provider, when available. */
  resolveAuth?: (providerId: string) => Promise<unknown>;
  log: (message: string, data?: unknown) => void;
  now?: () => number;
  extractionIntervalMs?: number;
  settleIntervalMs?: number;
};

export type WechatIssueEngineState = {
  running: boolean;
  extractionBusy: boolean;
  settleBusy: boolean;
};

export type WechatIssueEngine = {
  start(): void;
  stop(): void;
  analyzeNow(sessionId: string, sessionTitle: string): Promise<ExtractionCycleResult>;
  getState(): WechatIssueEngineState;
};

/** Fixed cadence for L1 (spec §9); an idle watchlist costs no model calls. */
export const EXTRACTION_INTERVAL_MS = 60_000;
export const SETTLE_INTERVAL_MS = 120_000;
/** Extraction replies are strict JSON with bounded fields. */
const MAX_OUTPUT_TOKENS = 2048;
/** Conversation id forwarded to OpenCode as the engine's stable session. */
const ENGINE_MODEL_SESSION_ID = "wechat-issue-engine";
/** Host list ceilings: open issues per session and settle candidates overall. */
const OPEN_ISSUES_LIMIT = 100;
const SETTLE_CANDIDATES_LIMIT = 500;
/** Evidence text bounds mirroring the host's upsert validation. */
const EVIDENCE_SENDER_LIMIT = 100;
const EVIDENCE_SNIPPET_LIMIT = 400;

type EngineSettingsSnapshot = {
  wechatIssues?: unknown;
  defaultProviderId?: string;
  defaultModelId?: string;
};

type EvidenceRow = {
  messageId: string;
  role: "anchor" | "evidence";
  sender: string;
  snippet: string;
  createdAt: number;
};

/**
 * The model binding resolved to a stable stamp when it cannot run. The thrown
 * code travels through the cycle's batch-failure path, so the session keeps
 * its watermark and records `MODEL_UNAVAILABLE` instead of calling the model.
 */
function unavailableModel(code: string): EngineDeps["model"] {
  return async () => {
    throw Object.assign(new Error(code), { errorCode: code });
  };
}

function createModelCaller(
  provider: RuntimeProviderConfig,
  signal: AbortSignal,
): EngineDeps["model"] {
  return async ({ system, user, signal: callSignal }) => {
    // The per-call deadline signal and the engine stop signal both abort the
    // request; composing them keeps a stop working during a bounded call.
    const abortSignal = callSignal ? AbortSignal.any([signal, callSignal]) : signal;
    const { text } = await completeOneShot(
      provider,
      {
        systemPrompt: system,
        messages: [{ role: "user", content: user, timestamp: Date.now() }],
      },
      "off",
      {
        sessionId: ENGINE_MODEL_SESSION_ID,
        signal: abortSignal,
        maxOutputTokens: MAX_OUTPUT_TOKENS,
      },
    );
    return text;
  };
}

/**
 * Resolve the draft's evidence against the analyzed batch: the anchor row is
 * always present (the parser and the rule fallback both anchor inside the
 * batch), and supporting rows keep the batch's sender, text, and moment.
 */
function buildEvidence(
  draft: DraftIssue,
  messages: WechatMessageSummary[],
): { anchorAt: number; evidence: EvidenceRow[] } {
  const byId = new Map(messages.map((message) => [message.id, message]));
  const anchor = byId.get(draft.anchorMessageId);
  const evidence: EvidenceRow[] = [];
  const push = (message: WechatMessageSummary, role: EvidenceRow["role"]): void => {
    evidence.push({
      messageId: message.id,
      role,
      sender: message.sender.slice(0, EVIDENCE_SENDER_LIMIT),
      snippet: message.text.slice(0, EVIDENCE_SNIPPET_LIMIT),
      createdAt: message.createdAt,
    });
  };
  if (anchor) push(anchor, "anchor");
  for (const id of draft.evidenceMessageIds) {
    if (id === draft.anchorMessageId) continue;
    const message = byId.get(id);
    if (message) push(message, "evidence");
  }
  return {
    anchorAt: anchor?.createdAt ?? messages[0]?.createdAt ?? 0,
    evidence,
  };
}

/** Host-RPC adapter for the engine store, scoped to one connected account. */
function createHostStore(host: WechatIssueEngineHost, accountKey: string): EngineStore {
  const call = <T>(method: string, params: Record<string, unknown>): Promise<T> =>
    host.call<T>(method, params);

  return {
    async listWatched() {
      const result = await call<{ sessions?: EngineWatchSession[] }>("wechat.issues.watch.list", {
        accountKey,
      });
      return (result.sessions ?? []).filter((row) => row.watched === true);
    },
    async getState(sessionId) {
      const result = await call<{ state?: EngineWatchSession | null }>("wechat.issues.state.get", {
        accountKey,
        sessionId,
      });
      return result.state ?? null;
    },
    async setState(sessionId, sessionTitle, state) {
      await call("wechat.issues.state.set", {
        accountKey,
        sessionId,
        sessionTitle,
        watermarkMs: state.watermarkMs,
        watermarkIds: state.ids,
        lastAnalyzedAt: state.analyzedAt,
        lastMethod: state.method,
        lastError: state.error,
        lastCoverage: state.coverage,
      });
    },
    async listOpenIssues(sessionId) {
      // Open only: a merge must never target an archived (or otherwise
      // closed) row, so the engine never sees those ids at all.
      const result = await call<{ issues?: WechatIssue[] }>("wechat.issues.list", {
        accountKey,
        sessionId,
        statuses: ["open"],
        limit: OPEN_ISSUES_LIMIT,
      });
      return (result.issues ?? []).map((issue) => ({
        id: issue.id,
        type: issue.type,
        title: issue.title,
        anchorMessageId: issue.anchorMessageId,
      }));
    },
    async upsertIssue(input) {
      const { anchorAt, evidence } = buildEvidence(input.draft, input.messages);
      const result = await call<{ issue?: { id: string } }>("wechat.issues.upsert", {
        accountKey,
        sessionId: input.sessionId,
        sessionTitle: input.sessionTitle,
        type: input.draft.type,
        title: input.draft.title,
        summary: input.draft.summary,
        ...(input.draft.severity ? { severity: input.draft.severity } : {}),
        customers: input.draft.customers,
        anchorMessageId: input.draft.anchorMessageId,
        anchorAt,
        doubt: input.draft.doubt,
        ...(input.existingIssueId ? { existingIssueId: input.existingIssueId } : {}),
        evidence,
      });
      return result.issue?.id ?? "";
    },
    async listSettleCandidates() {
      const result = await call<{ issues?: WechatIssue[] }>("wechat.issues.list", {
        accountKey,
        statuses: ["open"],
        limit: SETTLE_CANDIDATES_LIMIT,
      });
      return (result.issues ?? []).map(
        (issue): SettleCandidate => ({
          id: issue.id,
          sessionId: issue.sessionId,
          status: issue.status,
          anchorAt: issue.anchorAt,
          customers: issue.customers,
          followUp: issue.followUp === true,
          ...(typeof issue.followUpAt === "number" ? { followUpAt: issue.followUpAt } : {}),
          autoDone: issue.autoDone === true,
        }),
      );
    },
    async setIssueStatus(issueId, status, extra) {
      // `expectedStatus` is the settle precondition: the host turns the write
      // into a no-op (`issue: null`) when the operator already changed the
      // status, and this adapter reports that as `false`.
      const result = await call<{ issue?: { id: string } | null }>("wechat.issues.setStatus", {
        accountKey,
        issueId,
        status,
        autoDone: extra.autoDone,
        followUp: extra.followUp,
        ...(extra.followUpAt !== undefined ? { followUpAt: extra.followUpAt } : {}),
        ...(extra.expectedStatus ? { expectedStatus: extra.expectedStatus } : {}),
      });
      return (result.issue ?? null) !== null;
    },
  };
}

/** The bounded unseen read through the WeChat data service. */
async function readNewMessages(
  sessionId: string,
  sinceMs: number,
  limit: number,
): Promise<{ messages: WechatMessageSummary[]; truncated: boolean }> {
  const page = (await wechatMessagesSince({ sessionId, sinceMs, limit })) as
    | WechatMessagesSincePage
    | null;
  return {
    messages: Array.isArray(page?.messages) ? page.messages : [],
    truncated: page?.truncated === true,
  };
}

/** The engine instance the renderer IPC registration serves `analyze` from. */
let activeEngine: WechatIssueEngine | null = null;

/** Null until the bootstrap creates the engine, and again after it stops. */
export function getWechatIssueEngine(): WechatIssueEngine | null {
  return activeEngine;
}

export function createWechatIssueEngine(wiring: WechatIssueEngineWiring): WechatIssueEngine {
  const now = wiring.now ?? (() => Date.now());
  // One signal for every model call; `stop()` aborts whatever is in flight.
  const abort = new AbortController();

  /**
   * Resolve one pass. Settings are re-read every cycle, so turning the switch
   * off, changing the model, or thresholds all apply on the next tick without
   * a restart. A disabled engine returns a context with `enabled: false` and
   * no model resolution at all: both timer passes exit before any issue read
   * or model call, and the runner refuses manual analysis the same way.
   */
  const prepare = async (): Promise<EnginePassContext | null> => {
    const host = wiring.getHost();
    if (!host) return null;
    let status;
    try {
      status = await wiring.controller.get();
    } catch (error) {
      wiring.log("issue engine connection status failed", String(error));
      return null;
    }
    const accountKey = wechatAccountKey(status);
    // No configured account (or no live service) means nothing to scope to.
    if (!accountKey || status.state !== "connected") return null;
    let settings: EngineSettingsSnapshot | null;
    try {
      settings = await host.call<EngineSettingsSnapshot | null>("settings.get");
    } catch (error) {
      wiring.log("issue engine settings read failed", String(error));
      return null;
    }
    const issueSettings = normalizeWechatIssueSettings(settings?.wechatIssues);
    const enabled = issueSettings.enabled === true;
    const thresholds = {
      autoCloseHours: issueSettings.autoCloseHours ?? DEFAULT_AUTO_CLOSE_HOURS,
      stalledDays: issueSettings.stalledDays ?? DEFAULT_STALLED_DAYS,
    };
    // Unbound, unresolved, or unreachable providers keep this stamping model:
    // every extraction records MODEL_UNAVAILABLE and sends no request.
    let model: EngineDeps["model"] = unavailableModel("MODEL_UNAVAILABLE");
    // The switch off costs no provider resolution: the runner refuses every
    // pass, manual included, before this model would be used.
    if (enabled) {
      const providerId = issueSettings.providerId ?? settings?.defaultProviderId;
      const modelId = issueSettings.modelId ?? settings?.defaultModelId;
      if (
        typeof providerId === "string" &&
        providerId !== "" &&
        typeof modelId === "string" &&
        modelId !== ""
      ) {
        try {
          const provider = await resolveComputerUseProvider({
            host,
            binding: { providerId, modelId },
            ...(wiring.resolveAuth ? { resolveAuth: wiring.resolveAuth } : {}),
          });
          if (provider) model = createModelCaller(provider, abort.signal);
        } catch (error) {
          wiring.log("issue engine provider resolution failed", String(error));
        }
      }
    }
    return {
      enabled,
      thresholds,
      deps: {
        store: createHostStore(host, accountKey),
        read: readNewMessages,
        model,
        now,
        log: wiring.log,
      },
    };
  };

  const runner = createWechatIssueCycleRunner({ prepare, now, log: wiring.log });
  let running = false;
  let stopped = false;
  /**
   * Round-robin cursor across ticks: the last watched session the previous
   * pass visited. In-memory only — the fairness window needs no persisted
   * field, and a fresh start (or a cursor whose session left the watchlist)
   * simply restarts from the fair order inside the runner.
   */
  let watchedCursor: string | null = null;
  let extractionTimer: ReturnType<typeof setInterval> | null = null;
  let settleTimer: ReturnType<typeof setInterval> | null = null;

  const engine: WechatIssueEngine = {
    start() {
      if (running || stopped) return;
      running = true;
      extractionTimer = setInterval(
        () => {
          void runner.runWatchedPass(watchedCursor).then((nextCursor) => {
            watchedCursor = nextCursor;
          });
        },
        wiring.extractionIntervalMs ?? EXTRACTION_INTERVAL_MS,
      );
      extractionTimer.unref();
      settleTimer = setInterval(
        () => void runner.runSettlePass(),
        wiring.settleIntervalMs ?? SETTLE_INTERVAL_MS,
      );
      settleTimer.unref();
    },
    stop() {
      stopped = true;
      running = false;
      if (extractionTimer) clearInterval(extractionTimer);
      if (settleTimer) clearInterval(settleTimer);
      extractionTimer = null;
      settleTimer = null;
      // Abort in-flight model calls so a paid request does not outlive the
      // engine; the cycle's failure path records a stable stamp.
      abort.abort();
      if (activeEngine === engine) activeEngine = null;
    },
    analyzeNow: (sessionId, sessionTitle) => runner.analyzeNow(sessionId, sessionTitle),
    getState: () => ({ running, ...runner.getState() }),
  };
  activeEngine = engine;
  return engine;
}
