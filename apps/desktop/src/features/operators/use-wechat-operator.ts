/**
 * Renderer-side operator shift store (Phase A identity).
 *
 * Main owns the truth: the directory lives in host-core, the on-shift session,
 * the idle window, and the unlocked-admin window are decided in Electron Main,
 * and every action below is one sender-asserted IPC call. The store keeps the
 * presentation state — which screen the gate shows, the directory it drew, the
 * last stable error code — and never decides a role or a deadline itself.
 *
 * What the renderer does own is presentation timing: the local lock timer reads
 * `session.expiresAt` so the gate reappears the moment the idle window lapses,
 * and activity listeners ask Main to extend the window at most once a minute.
 * Both are presentation only; a stale local view can never extend a Main
 * session, because Main re-checks the deadline on every call.
 *
 * Only the last operator id is remembered on this workstation (chosen PINs are
 * never stored here): the next boot preselects that operator. PINs travel in
 * one IPC request and are never kept in renderer state, storage, logs, or an
 * error message.
 */
import { useEffect } from "react";
import { create } from "zustand";
import {
  IPC,
  type WechatOperatorList,
  type WechatOperatorRole,
  type WechatOperatorSession,
  type WechatOperatorSummary,
} from "@pi-desktop/shared";
import { invokeWechat, readWechatErrorCode } from "../wechat/wechat-api";

export type WechatOperatorStatus = "loading" | "setup" | "locked" | "active";

/** Why the workstation left an active shift; shapes the gate's copy. */
export type WechatOperatorLockReason = "idle" | "switch";

export type WechatOperatorCreateInput = {
  name: string;
  role: WechatOperatorRole;
  /** Required for administrators; optional for operators. */
  pin?: string;
};

export type WechatOperatorUpdateInput = {
  id: string;
  name?: string;
  role?: WechatOperatorRole;
  disabled?: boolean;
  /** Consumed only when the update promotes a PIN-less operator to admin. */
  pin?: string;
};

export type WechatOperatorState = {
  status: WechatOperatorStatus;
  operators: WechatOperatorSummary[];
  /** The Main-owned session; null while the gate is up. */
  session: WechatOperatorSession | null;
  /** Stable error code from the last failed action; never a PIN. */
  error: string | null;
  /** True while one write (verify/create/update/unlock) is in flight. */
  busy: boolean;
  lockReason: WechatOperatorLockReason | null;
  /** The operator this workstation used last; preselected at boot. */
  lastOperatorId: string | null;
};

export type WechatOperatorStore = WechatOperatorState & {
  /** Read the directory and the current session (the gate's one read). */
  refresh(): Promise<void>;
  /** Start or replace the shift; the PIN is only sent when the row has one. */
  verify(operatorId: string, pin?: string): Promise<boolean>;
  /** Activity from this workstation extends the Main idle window. */
  touch(): Promise<void>;
  lock(reason?: WechatOperatorLockReason): Promise<void>;
  create(input: WechatOperatorCreateInput): Promise<WechatOperatorSummary | null>;
  update(input: WechatOperatorUpdateInput): Promise<boolean>;
  /** Re-enter the current administrator's PIN to unlock admin actions. */
  adminUnlock(pin: string): Promise<boolean>;
  clearError(): void;
};

/** The IPC surface the store drives; a test double stands in for it. */
export type WechatOperatorApi = {
  list(): Promise<WechatOperatorList>;
  verify(input: { operatorId: string; pin?: string }): Promise<WechatOperatorSession>;
  touch(): Promise<WechatOperatorSession>;
  lock(input: { reason: WechatOperatorLockReason }): Promise<unknown>;
  create(input: WechatOperatorCreateInput): Promise<{ operator: WechatOperatorSummary }>;
  update(input: WechatOperatorUpdateInput): Promise<{ operator: WechatOperatorSummary }>;
  adminUnlock(input: { pin: string }): Promise<WechatOperatorSession>;
};

export const wechatOperatorApi: WechatOperatorApi = {
  list: () => invokeWechat(IPC.invoke.wechatOperatorsList),
  verify: (input) =>
    input.pin === undefined
      ? invokeWechat(IPC.invoke.wechatOperatorsVerify, { operatorId: input.operatorId })
      : invokeWechat(IPC.invoke.wechatOperatorsVerify, input),
  touch: () => invokeWechat(IPC.invoke.wechatOperatorsTouch),
  lock: (input) => invokeWechat(IPC.invoke.wechatOperatorsLock, input),
  create: (input) => invokeWechat(IPC.invoke.wechatOperatorsCreate, input),
  update: (input) => invokeWechat(IPC.invoke.wechatOperatorsUpdate, input),
  adminUnlock: (input) => invokeWechat(IPC.invoke.wechatOperatorsAdminUnlock, input),
};

export const LAST_OPERATOR_STORAGE_KEY = "pi.desktop.lastOperator.v1";

/** Activity touches Main at most once a minute; the idle window is 10. */
export const TOUCH_INTERVAL_MS = 60_000;

const MIN_PIN_LENGTH = 4;
/** Mirrors Main's bound; anything longer is refused there anyway. */
const MAX_PIN_LENGTH = 64;
const MAX_OPERATOR_ID_LENGTH = 64;

type OperatorStorage = Pick<Storage, "getItem" | "setItem">;

function defaultStorage(): OperatorStorage | null {
  try {
    return typeof globalThis !== "undefined" && "localStorage" in globalThis
      ? globalThis.localStorage
      : null;
  } catch {
    return null;
  }
}

/** The remembered operator id, or null when this workstation has none. */
export function readLastOperatorId(
  storage: OperatorStorage | null = defaultStorage(),
): string | null {
  try {
    const raw = storage?.getItem(LAST_OPERATOR_STORAGE_KEY);
    return typeof raw === "string" && raw.length > 0 && raw.length <= MAX_OPERATOR_ID_LENGTH
      ? raw
      : null;
  } catch {
    return null;
  }
}

/** Remembers the operator for the next boot; never a PIN. */
export function writeLastOperatorId(
  operatorId: string,
  storage: OperatorStorage | null = defaultStorage(),
): void {
  try {
    storage?.setItem(LAST_OPERATOR_STORAGE_KEY, operatorId);
  } catch {
    // A blocked store only means the next boot preselects nothing.
  }
}

/** A PIN the gate may submit: Main refuses anything below four characters. */
export function pinReady(pin: string): boolean {
  return pin.length >= MIN_PIN_LENGTH && pin.length <= MAX_PIN_LENGTH;
}

/** The first-administrator form: a name, a valid PIN, and the same confirm. */
export function firstAdminReady(input: {
  name: string;
  pin: string;
  confirmPin: string;
}): boolean {
  return input.name.trim() !== "" && pinReady(input.pin) && input.pin === input.confirmPin;
}

/** True once the Main-authoritative idle deadline has passed. */
export function sessionExpired(
  session: Pick<WechatOperatorSession, "expiresAt"> | null,
  now: number,
): boolean {
  return session !== null && session.expiresAt <= now;
}

/**
 * True while the workstation gate covers the shell. Every status but `active`
 * — the boot read, first-admin setup, and both lock reasons — demands
 * re-entry, so global shortcuts, menu commands, and the covered shell body
 * all fail closed on this one predicate.
 */
export function operatorGateUp(status: WechatOperatorStatus): boolean {
  return status !== "active";
}

/**
 * Two initials for the rail chip and the operator cards: the first glyph of
 * the first two words, or the first two glyphs of a single-word name (CJK
 * names are one word and read correctly this way).
 */
export function operatorInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return Array.from(parts[0]).slice(0, 2).join("").toUpperCase();
  return (Array.from(parts[0])[0] + Array.from(parts[1])[0]).toUpperCase();
}

/**
 * i18n key for one stable operator error code. Literal keys (not a template)
 * so the catalog scan can prove every code has copy in every locale.
 */
export function operatorErrorCopyKey(code: string | null | undefined): string | null {
  switch (code) {
    case null:
    case undefined:
      return null;
    case "WECHAT_AUTH_FAILED":
      return "operators.wrongPin";
    case "WECHAT_AUTH_REQUIRED":
      return "operators.errorAuthRequired";
    case "WECHAT_FORBIDDEN":
      return "operators.errorForbidden";
    default:
      return "operators.errorUnknown";
  }
}

export type WechatOperatorStoreOptions = {
  /** IPC surface; production uses the sender-asserted operator channels. */
  api?: WechatOperatorApi;
  /** Renderer-local selection memory; defaults to localStorage. */
  storage?: OperatorStorage | null;
  /** Injected clock so the local idle check is testable. */
  now?: () => number;
};

export function createWechatOperatorStore(options: WechatOperatorStoreOptions = {}) {
  const api = options.api ?? wechatOperatorApi;
  const now = options.now ?? Date.now;
  const storage = options.storage;
  const resolveStorage = (): OperatorStorage | null =>
    storage === undefined ? defaultStorage() : storage;

  return create<WechatOperatorStore>()((set, get) => ({
    status: "loading",
    operators: [],
    session: null,
    error: null,
    busy: false,
    lockReason: null,
    lastOperatorId: readLastOperatorId(resolveStorage()),

    async refresh() {
      try {
        const list = await api.list();
        const expired = sessionExpired(list.session, now());
        const status: WechatOperatorStatus =
          list.operators.length === 0
            ? "setup"
            : expired || list.session === null
              ? "locked"
              : "active";
        set({
          operators: list.operators,
          session: expired ? null : list.session,
          status,
          error: null,
          lockReason: expired
            ? "idle"
            : list.session === null
              ? get().lockReason
              : null,
        });
        // Main only observes the deadline lazily; the first presentation-side
        // read closes the lapsed shift through the same channel a lock uses.
        if (expired) await get().lock("idle");
      } catch (error) {
        set({ error: readWechatErrorCode(error) ?? "WECHAT_RESTARTING" });
      }
    },

    async verify(operatorId, pin) {
      set({ busy: true, error: null });
      try {
        const session = await api.verify(
          pin === undefined || pin === ""
            ? { operatorId }
            : { operatorId, pin },
        );
        writeLastOperatorId(session.operatorId, resolveStorage());
        set({
          busy: false,
          session,
          status: "active",
          lockReason: null,
          lastOperatorId: session.operatorId,
          error: null,
        });
        return true;
      } catch (error) {
        set({ busy: false, error: readWechatErrorCode(error) ?? "WECHAT_RESTARTING" });
        return false;
      }
    },

    async touch() {
      if (get().status !== "active") return;
      try {
        const session = await api.touch();
        set({ session });
      } catch (error) {
        const code = readWechatErrorCode(error) ?? "WECHAT_RESTARTING";
        if (code === "WECHAT_AUTH_REQUIRED") {
          set({ session: null, status: "locked", lockReason: "idle", error: null });
          return;
        }
        set({ error: code });
      }
    },

    async lock(reason = "switch") {
      // Fail closed in presentation first: the workstation is locked even if
      // the Main call below cannot be delivered.
      set({ session: null, status: "locked", lockReason: reason, error: null, busy: false });
      try {
        await api.lock({ reason });
      } catch (error) {
        set({ error: readWechatErrorCode(error) ?? "WECHAT_RESTARTING" });
      }
    },

    async create(input) {
      set({ busy: true, error: null });
      try {
        const result = await api.create(input);
        const operator = result?.operator;
        if (!operator) {
          set({ busy: false, error: "WECHAT_RESTARTING" });
          return null;
        }
        set((state) => ({
          busy: false,
          operators: [...state.operators.filter((row) => row.id !== operator.id), operator],
          // The first administrator turns the setup screen into selection.
          status: state.status === "setup" ? "locked" : state.status,
        }));
        return operator;
      } catch (error) {
        const code = readWechatErrorCode(error) ?? "WECHAT_RESTARTING";
        set({ busy: false, error: code });
        // The five-minute admin window can lapse while the page sits open.
        // Main refuses the write; re-reading the session turns the stale
        // controls back into the unlock prompt instead of a dead end.
        if (code === "WECHAT_AUTH_REQUIRED") await get().refresh();
        return null;
      }
    },

    async update(input) {
      set({ busy: true, error: null });
      try {
        await api.update(input);
        set({ busy: false, error: null });
        // Rows, the session role, and the admin window are Main-side truth:
        // resync them instead of patching a local copy.
        await get().refresh();
        return true;
      } catch (error) {
        const code = readWechatErrorCode(error) ?? "WECHAT_RESTARTING";
        set({ busy: false, error: code });
        if (code === "WECHAT_AUTH_REQUIRED") await get().refresh();
        return false;
      }
    },

    async adminUnlock(pin) {
      set({ busy: true, error: null });
      try {
        const session = await api.adminUnlock({ pin });
        set({ busy: false, session, error: null });
        return true;
      } catch (error) {
        const code = readWechatErrorCode(error) ?? "WECHAT_RESTARTING";
        // No active shift: Main already closed it, so the gate takes over
        // instead of leaving a stale session behind the settings page.
        if (code === "WECHAT_AUTH_REQUIRED") {
          await get().lock("idle");
          return false;
        }
        set({ busy: false, error: code });
        return false;
      }
    },

    clearError() {
      set({ error: null });
    },
  }));
}

/** The workstation's single operator store; AppShell mounts the runtime. */
export const useWechatOperator = createWechatOperatorStore();

/**
 * Boot read, activity forwarding, and the presentation-side idle lock.
 *
 * Mounted once by AppShell, above the gate, so the listeners and the timer
 * live exactly as long as the shell does — not as long as the gate is up.
 * While a shift is active, pointer and keyboard activity asks Main to extend
 * the idle window at most once a minute (`TOUCH_INTERVAL_MS`), and a local
 * timer flips to the locked presentation when `session.expiresAt` passes.
 * Both are presentation only: Main re-checks its own deadline on every call.
 */
export function useWechatOperatorRuntime(options: { ready?: boolean } = {}) {
  const ready = options.ready ?? true;
  const status = useWechatOperator((state) => state.status);
  const session = useWechatOperator((state) => state.session);
  const operatorId = session?.operatorId ?? null;
  const expiresAt = session?.expiresAt ?? 0;

  // The first directory read waits for the shell so the host is up; the
  // loading state's retry covers a service that was still starting.
  useEffect(() => {
    if (!ready) return;
    const store = useWechatOperator.getState();
    if (store.status !== "loading") return;
    void store.refresh();
  }, [ready]);

  useEffect(() => {
    if (status !== "active" || operatorId === null) return;
    let lastTouch = 0;
    const markActive = () => {
      const at = Date.now();
      if (at - lastTouch < TOUCH_INTERVAL_MS) return;
      lastTouch = at;
      void useWechatOperator.getState().touch();
    };
    window.addEventListener("pointerdown", markActive);
    window.addEventListener("keydown", markActive);
    return () => {
      window.removeEventListener("pointerdown", markActive);
      window.removeEventListener("keydown", markActive);
    };
  }, [status, operatorId]);

  useEffect(() => {
    if (status !== "active" || expiresAt === 0) return;
    const remaining = expiresAt - Date.now();
    if (remaining <= 0) {
      void useWechatOperator.getState().lock("idle");
      return;
    }
    const handle = window.setTimeout(() => {
      void useWechatOperator.getState().lock("idle");
    }, remaining);
    return () => window.clearTimeout(handle);
  }, [status, expiresAt]);

  return { status, session };
}
