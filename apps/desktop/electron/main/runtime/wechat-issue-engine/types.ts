/**
 * Shared types for the WeChat issue engine's pure rule modules.
 *
 * The settlement pass works on the structural minimum of an issue row so it
 * never depends on persistence records or IPC shapes; later stages adapt the
 * stored `WechatIssue` into `SettleCandidate`.
 */
export type SettleCandidate = {
  id: string;
  sessionId: string;
  status: string;
  anchorAt: number;
  customers: string[];
  followUp: boolean;
  followUpAt?: number;
  autoDone: boolean;
};

/**
 * One settlement decision. `status` is present only when the pass transitions
 * the issue; `followUp` reflects the freshest attributed reply moment seen.
 */
export type SettleUpdate = {
  issueId: string;
  status?: "done" | "stalled";
  followUp: boolean;
  followUpAt?: number;
  autoDone: boolean;
  reason: string;
};
