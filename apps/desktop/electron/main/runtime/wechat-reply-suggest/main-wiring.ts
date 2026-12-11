/**
 * Main-process composition for the hidden reply-suggest manager (B3).
 *
 * Owns the real edges the manager needs — live host/sidecar handles, the model
 * binding fallback that mirrors the smart-issue engine, the account-scoped
 * issue read, the effective command shell, the session-delete outbox drop, the
 * sidecar observer install, the startup transcript sweep, and the committed-
 * quit abort — so `ipc/register.ts` stays a thin registration surface.
 *
 * This module is deliberately Electron-free: every native edge arrives as an
 * injected dependency, which keeps the startup sweep and the install contract
 * testable under plain `node --test`.
 */
import type { RuntimeProviderConfig } from "@pi-desktop/agent-runtime";
import {
  ErrorCodes,
  normalizeWechatIssueSettings,
  type CommandShellCatalog,
  type CommandShellOption,
  type WechatConnectionStatus,
  type WechatIssue,
} from "@pi-desktop/shared";
import type { AgentSidecar } from "../../agent-sidecar";
import { onConfirmedQuit } from "../../bootstrap/confirmed-quit";
import { resolveComputerUseProvider } from "../../computer-use/provider";
import type { HostProcess } from "../../host-process";
import type { Logger } from "../../logger";
import { wechatAccountKey } from "../../wechat-issues-account";
import type { ReplySuggestEventObserver } from "../sidecar";
import {
  createWechatReplySuggestManager,
  type ReplySuggestIssue,
  type WechatReplySuggestManager,
} from "./index";

/** Boot window for the startup sweep: ~5 minutes at one attempt per second. */
const STARTUP_SWEEP_MAX_ATTEMPTS = 300;

const STARTUP_SWEEP_INTERVAL_MS = 1_000;

/** At most this many open issue summaries enrich the prompt. */
const MAX_ISSUES = 5;

export type ReplySuggestStartupSweepDeps = {
  /** One sweep attempt; `false` means the host was down or the RPC failed. */
  reap: () => Promise<boolean>;
  /** Fixed diagnostics fields only: the attempt number and its outcome. */
  log: (fields: { attempt: number; outcome: "ok" | "failed" }) => void;
  setTimeout: (callback: () => void, delayMs: number) => { unref?: () => void };
  /** Attempt budget; the sweep defers to the next launch after this. */
  maxAttempts?: number;
  intervalMs?: number;
};

/**
 * Run the startup sweep until one attempt succeeds or the boot window closes.
 *
 * The sweep must not stop at the first truthy host handle: a sweep that fails
 * against a live-but-not-ready host would otherwise be lost for the whole
 * launch. Each attempt logs its number and outcome, never any content.
 */
export function startReplySuggestStartupSweep({
  reap,
  log,
  setTimeout: schedule,
  maxAttempts = STARTUP_SWEEP_MAX_ATTEMPTS,
  intervalMs = STARTUP_SWEEP_INTERVAL_MS,
}: ReplySuggestStartupSweepDeps): void {
  let attempt = 0;
  const runAttempt = (): void => {
    attempt += 1;
    const current = attempt;
    void Promise.resolve()
      .then(reap)
      .then(
        (ok) => ok === true,
        () => false,
      )
      .then((ok) => {
        log({ attempt: current, outcome: ok ? "ok" : "failed" });
        if (ok || current >= maxAttempts) return;
        schedule(runAttempt, intervalMs)?.unref?.();
      });
  };
  runAttempt();
}

export type WechatReplySuggestWiringDeps = {
  /** Live host handle; null while the backend is down or restarting. */
  getHost: () => HostProcess | null;
  /** Live agent-sidecar handle; null while the runtime is down or restarting. */
  getSidecar: () => AgentSidecar | null;
  /** Current WeChat connection status; scopes the issue read to one account. */
  getConnection: () => Promise<WechatConnectionStatus>;
  /** Whether the WeChat service is connected for the acting account. */
  ensureConnected: () => Promise<boolean>;
  /** The host-resolved command-shell catalog the sidecar launch requires. */
  resolveCommandShell: () => Promise<CommandShellCatalog>;
  /** Provider auth lookup for OAuth-backed models. */
  resolveAuth: (providerId: string) => Promise<unknown>;
  /** Delete-time outbox drop; mirrors the renderer session-delete contract. */
  dropSession: (sessionId: string) => Promise<void>;
  /** Register the hidden turn in Main's dispatch guard before the prompt. */
  setActiveTurn: (sessionId: string, turnId: string) => void;
  /** Release the hidden turn after settlement. */
  clearActiveTurn: (sessionId: string, turnId: string) => void;
  /** Installs the sidecar observer that suppresses hidden envelope fan-out. */
  setObserver: (observer: ReplySuggestEventObserver | undefined) => void;
  logger: Pick<Logger, "app">;
  /** Startup-sweep seams for tests. */
  setTimeout?: ReplySuggestStartupSweepDeps["setTimeout"];
  maxSweepAttempts?: number;
};

let installedManager: WechatReplySuggestManager | null = null;

/**
 * The manager installed by this process. Task 8's renderer IPC resolves it
 * here instead of threading the handle through register's dependency bag.
 */
export function getInstalledWechatReplySuggestManager(): WechatReplySuggestManager | null {
  return installedManager;
}

/**
 * Build and install the hidden reply-suggest manager: the sidecar observer,
 * the startup sweep, and the committed-quit abort. Returns the manager for
 * callers that invoke it directly (disconnect handling, Task 8 IPC).
 */
export function installWechatReplySuggestManager(
  deps: WechatReplySuggestWiringDeps,
): WechatReplySuggestManager {
  /**
   * Open issue summaries for the target conversation, newest first. The read
   * is account-scoped; a missing connection or host yields no summaries
   * rather than failing the suggestion.
   */
  const readIssues = async (sessionId: string): Promise<ReplySuggestIssue[]> => {
    const host = deps.getHost();
    if (!host) return [];
    let accountKey: string | null;
    try {
      accountKey = wechatAccountKey(await deps.getConnection());
    } catch {
      return [];
    }
    if (!accountKey) return [];
    const result = await host.call<{ issues?: WechatIssue[] }>("wechat.issues.list", {
      accountKey,
      sessionId,
      statuses: ["open"],
      limit: MAX_ISSUES,
      includeEvidence: false,
    });
    // Newest first as the host orders it (updated_at DESC); titles stay whole,
    // the summary rides along as the bounded prompt snippet.
    return (result.issues ?? []).slice(0, MAX_ISSUES).map((issue) => ({
      title: issue.title,
      ...(typeof issue.summary === "string" && issue.summary.trim() !== ""
        ? { snippet: issue.summary }
        : {}),
    }));
  };

  /** Model binding: the chosen issue model, then the app-wide default. */
  const resolveProvider = async (): Promise<RuntimeProviderConfig | null> => {
    const host = deps.getHost();
    if (!host) return null;
    let settings: {
      wechatIssues?: unknown;
      defaultProviderId?: unknown;
      defaultModelId?: unknown;
    } | null;
    try {
      settings = await host.call("settings.get");
    } catch {
      return null;
    }
    const issueSettings = normalizeWechatIssueSettings(settings?.wechatIssues);
    const providerId = issueSettings.providerId ?? settings?.defaultProviderId;
    const modelId = issueSettings.modelId ?? settings?.defaultModelId;
    if (
      typeof providerId !== "string" ||
      providerId.trim() === "" ||
      typeof modelId !== "string" ||
      modelId.trim() === ""
    ) {
      return null;
    }
    try {
      return await resolveComputerUseProvider({
        host,
        binding: { providerId, modelId },
        resolveAuth: deps.resolveAuth,
      });
    } catch {
      return null;
    }
  };

  // The sidecar launch contract requires an available shell; the host resolves
  // the effective one, and a missing shell fails the suggestion before any
  // hidden session is created.
  const commandShell = async (): Promise<CommandShellOption> => {
    const catalog = await deps.resolveCommandShell();
    if (!catalog?.effective) {
      throw Object.assign(new Error("No available command shell is configured"), {
        errorCode: ErrorCodes.SHELL_NOT_FOUND,
      });
    }
    return catalog.effective;
  };

  const manager = createWechatReplySuggestManager({
    host: deps.getHost,
    sidecar: deps.getSidecar,
    resolveProvider,
    commandShell,
    readIssues,
    ensureConnected: deps.ensureConnected,
    dropSession: deps.dropSession,
    setActiveTurn: deps.setActiveTurn,
    clearActiveTurn: deps.clearActiveTurn,
    log: (record) =>
      deps.logger.app("runtime", record.outcome === "ok" ? "info" : "warn", "reply suggestion run", {
        data: record,
      }),
    now: () => Date.now(),
    setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
    clearTimeout: (handle) => clearTimeout(handle),
  });
  deps.setObserver(manager.observe);
  installedManager = manager;
  startReplySuggestStartupSweep({
    reap: () => manager.reapStale(),
    // The first attempt normally runs before the backend boots, so a "failed"
    // outcome is expected at launch; the outcome field carries the signal and
    // the record stays at info to keep real warnings meaningful.
    log: ({ attempt, outcome }) =>
      deps.logger.app("runtime", "info", "reply-suggest startup sweep", {
        data: { attempt, outcome },
      }),
    setTimeout: deps.setTimeout ?? ((callback, delayMs) => setTimeout(callback, delayMs)),
    ...(deps.maxSweepAttempts === undefined ? {} : { maxAttempts: deps.maxSweepAttempts }),
  });
  // A hidden turn must not outlive the process: abort it and delete its row
  // once the quit can no longer be cancelled. The sidecar and host stay alive
  // through the early shutdown steps, so the abort/delete RPCs usually land
  // before disposal; the startup sweep backs up a hidden transcript left by a
  // crash or a failed cleanup RPC.
  onConfirmedQuit(() => {
    void manager.abortActive("app-quit").catch(() => {
      deps.logger.app("runtime", "warn", "reply-suggest abort on quit failed");
    });
  });
  return manager;
}
