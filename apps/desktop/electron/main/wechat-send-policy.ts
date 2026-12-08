/**
 * Send guards derived from the audit ledger: daily cap, same-conversation
 * burst, duplicate content, and the consecutive-missing breaker. Pure, so the
 * limits are testable without host or UI automation. Defaults follow the spec.
 */
export type SendAuditRow = {
  kind: string;
  status: string;
  conversationId?: string | null;
  createdAt: number;
  textHash?: string | null;
};

export type SendPolicySettings = {
  dailyLimit?: number;
  burstMax?: number;
  burstWindowMs?: number;
  duplicateMax?: number;
  duplicateWindowMs?: number;
  breakerResetAt?: number;
};

export type SendPolicyVerdict =
  | { ok: true }
  | { ok: false; reason: "daily_limit" | "burst" | "duplicate" | "halted" };

const DAY_MS = 24 * 60 * 60 * 1000;

export const SEND_POLICY_DEFAULTS = {
  dailyLimit: 200,
  burstMax: 3,
  burstWindowMs: 90_000,
  duplicateMax: 20,
  duplicateWindowMs: DAY_MS,
} as const;

function sends(rows: ReadonlyArray<SendAuditRow>): SendAuditRow[] {
  return rows.filter((row) => row.kind === "send");
}

export function evaluateSendPolicy({
  now,
  settings = {},
  rows,
  sessionId,
  textHash,
}: {
  now: number;
  settings?: SendPolicySettings;
  rows: ReadonlyArray<SendAuditRow>;
  sessionId: string;
  textHash: string;
}): SendPolicyVerdict {
  const dailyLimit = settings.dailyLimit ?? SEND_POLICY_DEFAULTS.dailyLimit;
  const burstMax = settings.burstMax ?? SEND_POLICY_DEFAULTS.burstMax;
  const burstWindowMs = settings.burstWindowMs ?? SEND_POLICY_DEFAULTS.burstWindowMs;
  const duplicateMax = settings.duplicateMax ?? SEND_POLICY_DEFAULTS.duplicateMax;
  const duplicateWindowMs =
    settings.duplicateWindowMs ?? SEND_POLICY_DEFAULTS.duplicateWindowMs;

  const verified = sends(rows).filter((row) => row.status === "verified");
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  if (verified.filter((row) => row.createdAt >= midnight.getTime()).length >= dailyLimit) {
    return { ok: false, reason: "daily_limit" };
  }
  if (
    verified.filter(
      (row) => row.conversationId === sessionId && row.createdAt > now - burstWindowMs,
    ).length >= burstMax
  ) {
    return { ok: false, reason: "burst" };
  }
  if (
    verified.filter(
      (row) => row.textHash === textHash && row.createdAt > now - duplicateWindowMs,
    ).length >= duplicateMax
  ) {
    return { ok: false, reason: "duplicate" };
  }

  const resetAt = settings.breakerResetAt ?? 0;
  let misses = 0;
  for (const row of [...sends(rows)].sort((a, b) => b.createdAt - a.createdAt)) {
    if (row.createdAt <= resetAt) break;
    if (row.status === "missing") {
      misses += 1;
      if (misses >= 2) return { ok: false, reason: "halted" };
      continue;
    }
    if (row.status === "verified") break;
  }
  return { ok: true };
}
