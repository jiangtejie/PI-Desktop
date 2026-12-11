import type { WechatConnectionStatus } from "@pi-desktop/shared";

/** Crash recovery: three attempts, then the normal status/tool path retries. */
const RESTART_DELAYS_MS = [2_000, 10_000, 30_000] as const;

export type WechatRestartRecovery = {
  schedule(): void;
  /** A requested disconnect or quit cancels the pending recovery. */
  clear(): void;
};

/**
 * Bounded retry after an unexpected live service exit. The workbench poll
 * owns the steady state; this bridges the time an idle or hidden window would
 * otherwise spend disconnected. A live success resets the attempt count.
 */
export function createWechatRestartRecovery(deps: {
  ensureConnected: () => Promise<WechatConnectionStatus>;
  canRestart: () => boolean;
}): WechatRestartRecovery {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let attempt = 0;

  const clear = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    attempt = 0;
  };

  const schedule = () => {
    if (timer !== null || !deps.canRestart()) return;
    if (attempt >= RESTART_DELAYS_MS.length) return;
    const delay = RESTART_DELAYS_MS[attempt];
    attempt += 1;
    timer = setTimeout(() => {
      timer = null;
      void deps.ensureConnected().then(
        (status) => {
          if (status.state === "connected") {
            attempt = 0;
            return;
          }
          if (!status.configured) return;
          schedule();
        },
        () => schedule(),
      );
    }, delay);
  };

  return { schedule, clear };
}
