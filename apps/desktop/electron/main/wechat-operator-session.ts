import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import type {
  WechatOperatorList,
  WechatOperatorRole,
  WechatOperatorSession,
  WechatOperatorSummary,
} from "@pi-desktop/shared";

/**
 * Main-authoritative operator session (Phase A identity).
 *
 * Electron Main is the only place a role is decided. This module owns the
 * on-shift operator, the idle window (10 minutes) and the unlocked-admin
 * window (5 minutes), PIN verification, and the shift/audit boundaries the
 * host stores. Phase A fixes both durations as constants: the settings row
 * the Team page shows is display-only until the policy settings land.
 *
 * Verification never sends a PIN to the host. Main fetches the salted hash
 * through `wechat.operators.secret` (the trusted Main-only boundary),
 * computes scrypt over the submitted PIN, and compares in constant time.
 * The PIN and the hash are dropped immediately: they never enter a log, an
 * audit row, an error message, or a renderer answer.
 */

const SESSION_IDLE_MS = 10 * 60 * 1000;
const ADMIN_IDLE_MS = 5 * 60 * 1000;

/** Renderer-supplied PINs are bounded before they reach scrypt. */
export const WECHAT_MAX_PIN_LENGTH = 64;

const PIN_SALT_BYTES = 16;

export type WechatShiftEndReason = "switch" | "idle" | "quit";

/** The stable codes a session operation can fail with. */
export type WechatOperatorErrorCode =
  | "WECHAT_AUTH_REQUIRED"
  | "WECHAT_FORBIDDEN"
  | "WECHAT_AUTH_FAILED"
  | "WECHAT_RESTARTING";

export type WechatOperatorError = Error & {
  errorCode: WechatOperatorErrorCode;
  code: WechatOperatorErrorCode;
};

export function operatorError(
  errorCode: WechatOperatorErrorCode,
  message: string = errorCode,
): WechatOperatorError {
  return Object.assign(new Error(message), { errorCode, code: errorCode });
}

/** The host surface this module drives; the operator families stay Main-only. */
export type WechatOperatorHost = {
  call<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T>;
};

export type WechatOperatorSessionDeps = {
  getHost: () => WechatOperatorHost | null;
  /** Injected clock so idle/admin expiry is testable without sleeping. */
  now?: () => number;
};

export type WechatOperatorSessionManager = {
  /** Directory plus the current session; the boot gate's single read. */
  list(): Promise<WechatOperatorList>;
  verify(operatorId: string, pin?: string): Promise<WechatOperatorSession>;
  /** Activity from the renderer extends the idle window (and an open admin window). */
  touch(): Promise<WechatOperatorSession>;
  /** Close the shift and drop the session. A duplicate lock is a no-op. */
  lock(reason?: WechatShiftEndReason): Promise<void>;
  adminUnlock(pin: string): Promise<WechatOperatorSession>;
  /** Every admin channel calls this on entry; never trust the renderer's view. */
  requireAdmin(): Promise<WechatOperatorSession>;
  /** Session check for non-admin channels (touch, lock, audit read). */
  requireSession(): Promise<WechatOperatorSession>;
  snapshot(): WechatOperatorSession | null;
  /** Append one identity audit row on the session clock (admin channels). */
  audit(entry: WechatAuditEntry): Promise<void>;
};

/** The identity audit payload: identifiers, a status, and a reason code only. */
export type WechatAuditEntry = {
  kind: string;
  operatorId?: string;
  status: string;
  reasonCode?: string;
};

type ActiveOperatorSession = {
  operatorId: string;
  name: string;
  role: WechatOperatorRole;
  shiftId: number;
  lastAt: number;
  /** Epoch ms the admin window ends; null while admin actions are locked. */
  adminUntil: number | null;
};

function scryptHash(pin: string, salt: string): string {
  return scryptSync(pin, salt, 32, { N: 16384, r: 8, p: 1 }).toString("hex");
}

/** A fresh 16-byte salt and the derived 32-byte hash, both as hex text. */
export function createPinSecret(pin: string): { pinHash: string; pinSalt: string } {
  const pinSalt = randomBytes(PIN_SALT_BYTES).toString("hex");
  return { pinHash: scryptHash(pin, pinSalt), pinSalt };
}

/** Constant-time comparison over the decoded hex digests. */
function pinMatches(storedHash: string, measuredHash: string): boolean {
  const stored = Buffer.from(storedHash, "hex");
  const measured = Buffer.from(measuredHash, "hex");
  if (stored.length === 0 || stored.length !== measured.length) return false;
  return timingSafeEqual(stored, measured);
}

function readErrorCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null) return null;
  const candidate = error as { errorCode?: unknown; data?: { errorCode?: unknown } };
  if (typeof candidate.errorCode === "string") return candidate.errorCode;
  if (typeof candidate.data?.errorCode === "string") return candidate.data.errorCode;
  return null;
}

/**
 * One sanitized directory row. The host already omits hash material; mapping
 * explicitly keeps the renderer contract independent from whatever fields a
 * later host build adds.
 */
function asOperatorSummary(value: unknown): WechatOperatorSummary {
  if (typeof value !== "object" || value === null) {
    throw operatorError("WECHAT_RESTARTING", "host returned an invalid operator row");
  }
  const row = value as Record<string, unknown>;
  const role = row.role === "admin" ? "admin" : row.role === "operator" ? "operator" : null;
  if (
    typeof row.id !== "string" ||
    row.id === "" ||
    typeof row.name !== "string" ||
    role === null ||
    typeof row.disabled !== "boolean" ||
    typeof row.hasPin !== "boolean"
  ) {
    throw operatorError("WECHAT_RESTARTING", "host returned an invalid operator row");
  }
  return { id: row.id, name: row.name, role, disabled: row.disabled, hasPin: row.hasPin };
}

export function createWechatOperatorSession({
  getHost,
  now = Date.now,
}: WechatOperatorSessionDeps): WechatOperatorSessionManager {
  let current: ActiveOperatorSession | null = null;

  function requireHost(): WechatOperatorHost {
    const host = getHost();
    if (!host) throw operatorError("WECHAT_RESTARTING", "host unavailable");
    return host;
  }

  function freezeSession(active: ActiveOperatorSession): WechatOperatorSession {
    return {
      operatorId: active.operatorId,
      name: active.name,
      role: active.role,
      adminUnlocked: active.adminUntil !== null && now() <= active.adminUntil,
      // The renderer schedules its local lock from this; the admin window
      // never locks the workstation, so it is not part of the answer.
      expiresAt: active.lastAt + SESSION_IDLE_MS,
    };
  }

  async function appendAudit(entry: {
    kind: string;
    operatorId?: string;
    status: string;
    reasonCode?: string;
    at: number;
  }): Promise<void> {
    const params: Record<string, unknown> = { kind: entry.kind, status: entry.status, at: entry.at };
    if (entry.operatorId !== undefined) params.operatorId = entry.operatorId;
    if (entry.reasonCode !== undefined) params.reasonCode = entry.reasonCode;
    // Only identifiers, the status and the reason code are sent: a PIN, a
    // hash, or any other secret must never be able to reach the ledger.
    await requireHost().call("wechat.audit.append", params);
  }

  async function releaseShift(active: ActiveOperatorSession, reason: WechatShiftEndReason): Promise<void> {
    const at = now();
    await requireHost().call("wechat.shift.end", { at, reason });
    await appendAudit({ kind: "shift", operatorId: active.operatorId, status: "ok", reasonCode: reason, at });
  }

  /**
   * Audit the refused attempt and answer with the one stable failure. The
   * ledger write must not change the answer the boot screen sees, so an audit
   * failure is dropped here in favour of the auth result.
   */
  async function failLogin(kind: "shift" | "admin_unlock", operatorId: string): Promise<never> {
    const at = now();
    await appendAudit({
      kind,
      operatorId,
      status: "login_failed",
      reasonCode: "WECHAT_AUTH_FAILED",
      at,
    }).catch(() => undefined);
    throw operatorError("WECHAT_AUTH_FAILED", "operator PIN did not match");
  }

  /** Fetch a PIN material pair; null when the host refuses (missing/disabled). */
  async function fetchPinSecret(
    host: WechatOperatorHost,
    operatorId: string,
  ): Promise<{ pinHash: string; pinSalt: string } | null> {
    let secret: { pinHash?: unknown; pinSalt?: unknown };
    try {
      secret = await host.call("wechat.operators.secret", { id: operatorId });
    } catch (error) {
      if (readErrorCode(error) === "WECHAT_AUTH_FAILED") return null;
      // Anything else (host down, store failure) stays observable.
      throw error;
    }
    if (typeof secret?.pinHash !== "string" || typeof secret?.pinSalt !== "string") {
      throw operatorError("WECHAT_RESTARTING", "host returned an invalid operator secret");
    }
    return { pinHash: secret.pinHash, pinSalt: secret.pinSalt };
  }

  async function requireActive(): Promise<ActiveOperatorSession> {
    if (!current) throw operatorError("WECHAT_AUTH_REQUIRED", "no operator is on shift");
    if (now() - current.lastAt > SESSION_IDLE_MS) {
      const expired = current;
      // Fail closed before any await: a concurrent caller must observe the
      // locked state, not a second close of the same shift.
      current = null;
      await releaseShift(expired, "idle");
      throw operatorError("WECHAT_AUTH_REQUIRED", "the operator session expired");
    }
    return current;
  }

  /** The sanitized directory read both `list` and `verify` start from. */
  async function readDirectory(host: WechatOperatorHost): Promise<WechatOperatorSummary[]> {
    const result = await host.call<{ operators?: unknown }>("wechat.operators.list", {});
    return Array.isArray(result?.operators) ? result.operators.map(asOperatorSummary) : [];
  }

  async function list(): Promise<WechatOperatorList> {
    const host = requireHost();
    return { operators: await readDirectory(host), session: current ? freezeSession(current) : null };
  }

  async function verify(operatorId: string, pin?: string): Promise<WechatOperatorSession> {
    const host = requireHost();
    const operator = (await readDirectory(host)).find((row) => row.id === operatorId);
    if (!operator || operator.disabled) return failLogin("shift", operatorId);
    if (operator.hasPin) {
      if (pin === undefined || pin.length === 0 || pin.length > WECHAT_MAX_PIN_LENGTH) {
        return failLogin("shift", operatorId);
      }
      const secret = await fetchPinSecret(host, operatorId);
      if (!secret || !pinMatches(secret.pinHash, scryptHash(pin, secret.pinSalt))) {
        return failLogin("shift", operatorId);
      }
    }
    // A switch while someone is on shift closes the previous shift with the
    // host's own reason, and Main records the boundary for both operators.
    const previous = current;
    if (previous) {
      // Fail closed before the switch: if any step below fails, no operator
      // is on shift rather than a session pointing at a closed shift row.
      current = null;
      await releaseShift(previous, "switch");
    }
    const at = now();
    const { shift } = await host.call<{ shift?: { id?: unknown } }>("wechat.shift.start", {
      operatorId: operator.id,
      at,
    });
    if (!shift || typeof shift.id !== "number") {
      throw operatorError("WECHAT_RESTARTING", "host returned an invalid shift");
    }
    current = {
      operatorId: operator.id,
      name: operator.name,
      role: operator.role,
      shiftId: shift.id,
      lastAt: at,
      adminUntil: null,
    };
    await appendAudit({ kind: "shift", operatorId: operator.id, status: "ok", at });
    return freezeSession(current);
  }

  async function touch(): Promise<WechatOperatorSession> {
    const active = await requireActive();
    const at = now();
    active.lastAt = at;
    if (active.adminUntil !== null) {
      // Only a still-open admin window follows activity; a lapsed window
      // stays lapsed until the operator re-enters the admin PIN.
      active.adminUntil = at <= active.adminUntil ? at + ADMIN_IDLE_MS : null;
    }
    return freezeSession(active);
  }

  async function lock(reason: WechatShiftEndReason = "switch"): Promise<void> {
    const active = current;
    if (!active) return;
    // Fail closed even if the host call below fails: the workstation locks.
    current = null;
    await releaseShift(active, reason);
  }

  async function adminUnlock(pin: string): Promise<WechatOperatorSession> {
    const active = await requireActive();
    if (active.role !== "admin") {
      throw operatorError("WECHAT_FORBIDDEN", "admin actions require an administrator");
    }
    if (pin.length === 0 || pin.length > WECHAT_MAX_PIN_LENGTH) {
      return failLogin("admin_unlock", active.operatorId);
    }
    const secret = await fetchPinSecret(requireHost(), active.operatorId);
    if (!secret || !pinMatches(secret.pinHash, scryptHash(pin, secret.pinSalt))) {
      return failLogin("admin_unlock", active.operatorId);
    }
    const at = now();
    active.lastAt = at;
    active.adminUntil = at + ADMIN_IDLE_MS;
    await appendAudit({ kind: "admin_unlock", operatorId: active.operatorId, status: "ok", at });
    return freezeSession(active);
  }

  async function requireSession(): Promise<WechatOperatorSession> {
    return freezeSession(await requireActive());
  }

  async function requireAdmin(): Promise<WechatOperatorSession> {
    const active = await requireActive();
    if (active.role !== "admin") {
      throw operatorError("WECHAT_FORBIDDEN", "admin actions require an administrator");
    }
    if (active.adminUntil === null || now() > active.adminUntil) {
      active.adminUntil = null;
      throw operatorError("WECHAT_AUTH_REQUIRED", "enter the admin PIN to unlock admin actions");
    }
    return freezeSession(active);
  }

  function snapshot(): WechatOperatorSession | null {
    return current ? freezeSession(current) : null;
  }

  async function audit(entry: WechatAuditEntry): Promise<void> {
    await appendAudit({ ...entry, at: now() });
  }

  return {
    list,
    verify,
    touch,
    lock,
    adminUnlock,
    requireAdmin,
    requireSession,
    snapshot,
    audit,
  };
}
