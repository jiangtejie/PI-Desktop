import type {
  WechatConnectionStatus,
  WechatKeyAcquisitionMeta,
} from "@pi-desktop/shared";
import {
  EMPTY_WECHAT_STAGED,
  readWechatErrorCode,
  type WechatConnectionApi,
  type WechatStagedSelection,
} from "./wechat-api";

/**
 * Settings -> WeChat connection workflow.
 *
 * The page is a container that renders this flow's snapshot and forwards user
 * intent; the card stays presentational. Keeping the workflow free of React,
 * the DOM, and the preload bridge makes its ordering guarantees testable
 * against a fake API:
 *
 * - a connect never runs without a staged folder and key ring;
 * - a failed action stays visible through the follow-up status re-read;
 * - a stale status answer is dropped, and the newest answer wins;
 * - Replace clears Main's staged memory before asking for new keys;
 * - a disposed flow never publishes an in-flight answer.
 *
 * Main's native consent dialog remains authoritative. The renderer checkbox is
 * only a review affordance, and no key value, key-ring content, image-key
 * content, or renderer-supplied path crosses this boundary.
 */
export type WechatConnectionBusy =
  | "load"
  | "refresh"
  | "sync"
  | "chooseRoot"
  | "importKeyRing"
  | "importImageKeys"
  | "acquireKeys"
  | "connect"
  | "cancel"
  | "disconnect";

export type WechatConnectionFlowState = {
  /** Last status Main confirmed; `null` until the first read answers. */
  status: WechatConnectionStatus | null;
  loading: boolean;
  busy: WechatConnectionBusy | null;
  /** Stable WeChat error code from a failed status read or action. */
  actionError: string | null;
  staged: WechatStagedSelection;
  /** Keys read from the running WeChat process, metadata only. */
  acquisition: WechatKeyAcquisitionMeta | null;
  /** Presentation-only review; Main asks for consent itself on connect. */
  consentChecked: boolean;
  /** A replacement is being staged while the live connection stays up. */
  replacing: boolean;
};

export type WechatConnectionFlow = {
  subscribe(listener: () => void): () => void;
  getState(): WechatConnectionFlowState;
  /** Passive stored-state read (`get`): never starts the data service. */
  load(): Promise<void>;
  /** Explicit Refresh/Retry (`status`): Settings is an allowed lazy start. */
  refresh(): Promise<void>;
  /** Passive re-read when the surface becomes visible again; never starts the service. */
  sync(): Promise<void>;
  setConsent(checked: boolean): void;
  chooseRoot(): Promise<void>;
  selectRoot(rootId: string): Promise<void>;
  importKeyRing(): Promise<void>;
  importImageKeys(): Promise<void>;
  acquireKeys(): Promise<void>;
  connect(): Promise<void>;
  cancel(): Promise<void>;
  disconnect(): Promise<void>;
  /** Clear Main's staged values, then stage a replacement without dropping the live connection. */
  replace(): Promise<void>;
  /** Fire-and-forget release for an unmounting page: never blocks teardown. */
  discardStaged(): void;
  dispose(): void;
};

const FALLBACK_ERROR_CODE = "WECHAT_CONNECTION_INVALID";

const READ_OPERATIONS: ReadonlySet<WechatConnectionBusy> = new Set([
  "load",
  "refresh",
  "sync",
]);

function initialFlowState(): WechatConnectionFlowState {
  return {
    status: null,
    loading: true,
    busy: null,
    actionError: null,
    staged: EMPTY_WECHAT_STAGED,
    acquisition: null,
    consentChecked: false,
    replacing: false,
  };
}

/**
 * The live connection ends staging only when a connect really succeeded. A
 * failed reimport keeps the old service live and reports its error code on a
 * connected status; that answer must not discard the new selection, or the
 * user would have to re-import the folder and keys to retry.
 */
function statusPatch(next: WechatConnectionStatus): Partial<WechatConnectionFlowState> {
  return next.state === "connected" && !next.errorCode
    ? { status: next, staged: EMPTY_WECHAT_STAGED, acquisition: null, replacing: false }
    : { status: next };
}

function errorCode(error: unknown): string {
  return readWechatErrorCode(error) ?? FALLBACK_ERROR_CODE;
}

export function createWechatConnectionFlow(api: WechatConnectionApi): WechatConnectionFlow {
  let state = initialFlowState();
  let disposed = false;
  let generation = 0;
  const listeners = new Set<() => void>();

  const publish = (patch: Partial<WechatConnectionFlowState>) => {
    if (disposed) return;
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  };
  const current = (token: number) => !disposed && token === generation;
  /** A mutation owns the flow while it runs; reads may only supersede reads. */
  const mutationInFlight = () => state.busy !== null && !READ_OPERATIONS.has(state.busy);

  /**
   * The newest status read wins: starting another read (or an action) bumps the
   * generation, and an older answer can no longer apply its status or clear
   * `busy`.
   *
   * Only the explicit Refresh/Retry asks Main for `status`, which is the
   * lazy-start entry. The mount load and the visibility re-read are passive:
   * they read the stored snapshot (`get`) so opening the app never starts the
   * data service (P1-A §4.4).
   */
  const readStatus = async (operation: "load" | "refresh" | "sync") => {
    if (disposed || mutationInFlight()) return;
    const token = ++generation;
    publish({ busy: operation, ...(operation === "load" ? { loading: true } : {}) });
    try {
      const next = operation === "refresh" ? await api.status() : await api.get();
      if (!current(token)) return;
      publish({
        ...statusPatch(next),
        // An explicit Refresh/Retry accepts the stored state as the answer to
        // the failure it was showing; the automatic re-read after a failed
        // action does not clear the error, and neither does a passive sync.
        ...(operation === "refresh" ? { actionError: null } : {}),
      });
    } catch (error) {
      if (!current(token)) return;
      publish({ actionError: errorCode(error) });
    } finally {
      if (current(token)) publish({ busy: null, loading: false });
    }
  };

  /**
   * After a failed action re-read the stored state, but keep the failure on
   * screen. A read error here must not replace a more specific action error;
   * the next explicit refresh reports status-read failures.
   */
  const readStatusAfterFailure = async (token: number) => {
    try {
      const next = await api.status();
      if (current(token)) publish(statusPatch(next));
    } catch {
      // The action failure is already visible; Retry performs a real read.
    }
  };

  const startMutation = (operation: WechatConnectionBusy): number | null => {
    if (disposed || state.busy !== null) return null;
    const token = ++generation;
    publish({ busy: operation, actionError: null });
    return token;
  };
  const settle = (token: number) => {
    if (current(token)) publish({ busy: null });
  };

  const chooseRoot = async () => {
    const token = startMutation("chooseRoot");
    if (token === null) return;
    try {
      const selection = await api.chooseRoot();
      if (!current(token) || "canceled" in selection) return;
      publish({
        staged: { root: selection.path, keyRing: null, imageKeys: false },
        acquisition: null,
      });
    } catch (error) {
      if (!current(token)) return;
      publish({ actionError: errorCode(error) });
    } finally {
      settle(token);
    }
  };

  const selectRoot = async (rootId: string) => {
    const token = startMutation("chooseRoot");
    if (token === null) return;
    try {
      const selection = await api.selectRoot(rootId);
      if (!current(token) || "canceled" in selection) return;
      publish({
        staged: { root: selection.path, keyRing: null, imageKeys: false },
        acquisition: null,
      });
    } catch (error) {
      if (!current(token)) return;
      publish({ actionError: errorCode(error) });
    } finally {
      settle(token);
    }
  };

  const importKeyRing = async () => {
    const token = startMutation("importKeyRing");
    if (token === null) return;
    try {
      const selection = await api.importKeyRing();
      if (!current(token) || "canceled" in selection) return;
      publish({
        staged: { ...state.staged, keyRing: selection },
        acquisition: null,
      });
    } catch (error) {
      if (!current(token)) return;
      publish({ actionError: errorCode(error) });
    } finally {
      settle(token);
    }
  };

  const importImageKeys = async () => {
    const token = startMutation("importImageKeys");
    if (token === null) return;
    try {
      const selection = await api.importImageKeys();
      if (!current(token) || "canceled" in selection) return;
      publish({ staged: { ...state.staged, imageKeys: true } });
    } catch (error) {
      if (!current(token)) return;
      publish({ actionError: errorCode(error) });
    } finally {
      settle(token);
    }
  };

  const acquireKeys = async () => {
    if (state.staged.root === null) return;
    const token = startMutation("acquireKeys");
    if (token === null) return;
    try {
      const meta = await api.acquireKeys();
      if (!current(token)) return;
      publish({
        staged: {
          ...state.staged,
          keyRing: { version: meta.version, keyCount: meta.keyCount },
          imageKeys: meta.imageKeys === true ? true : state.staged.imageKeys,
        },
        acquisition: meta,
      });
    } catch (error) {
      if (!current(token)) return;
      publish({ actionError: errorCode(error) });
    } finally {
      settle(token);
    }
  };

  /** Staging in Main is a precondition: the card disables Connect, and so does the flow. */
  const connect = async () => {
    if (state.staged.root === null || state.staged.keyRing === null) return;
    const token = startMutation("connect");
    if (token === null) return;
    try {
      const next = await api.connect();
      if (!current(token)) return;
      publish({
        ...statusPatch(next),
        // A failed reimport answers with the still-live status plus the stable
        // code; the failure belongs in the page alert, not as a success.
        ...(next.errorCode ? { actionError: next.errorCode } : {}),
      });
    } catch (error) {
      if (!current(token)) return;
      publish({ actionError: errorCode(error) });
      await readStatusAfterFailure(token);
    } finally {
      settle(token);
    }
  };

  const cancel = async () => {
    // Cancel is the user's escape hatch and must never be a dead affordance:
    // the connect ahead of it may be waiting on Main's candidate, and a
    // verifying snapshot may still be on screen while a load/refresh is in
    // flight. It always wins, because it bumps the generation below.
    if (disposed) return;
    const token = ++generation;
    publish({ busy: "cancel", actionError: null });
    try {
      // Main clears its staged selection here too and kills the candidate; a
      // cancel with no candidate only returns the current snapshot.
      const next = await api.cancel();
      if (!current(token)) return;
      publish({
        status: next,
        staged: EMPTY_WECHAT_STAGED,
        acquisition: null,
        replacing: false,
        consentChecked: false,
      });
    } catch (error) {
      if (!current(token)) return;
      publish({ actionError: errorCode(error) });
    } finally {
      // A cancelled initial load must not leave the page stuck loading; the
      // superseded read's own `finally` no longer runs.
      if (current(token)) publish({ busy: null, loading: false });
    }
  };

  const disconnect = async () => {
    const token = startMutation("disconnect");
    if (token === null) return;
    try {
      const next = await api.disconnect();
      if (!current(token)) return;
      publish(statusPatch(next));
    } catch (error) {
      if (!current(token)) return;
      publish({ actionError: errorCode(error) });
      await readStatusAfterFailure(token);
    } finally {
      if (current(token)) {
        publish({
          busy: null,
          staged: EMPTY_WECHAT_STAGED,
          acquisition: null,
          replacing: false,
          consentChecked: false,
        });
      }
    }
  };

  const replace = async () => {
    // Clear Main's staged memory before a new import, so a later connect can
    // never reuse a folder or keys left over from an abandoned attempt.
    const token = startMutation("cancel");
    if (token === null) return;
    try {
      const next = await api.cancel();
      if (!current(token)) return;
      publish({
        status: next,
        staged: EMPTY_WECHAT_STAGED,
        acquisition: null,
        consentChecked: false,
        replacing: true,
      });
    } catch (error) {
      if (!current(token)) return;
      publish({ actionError: errorCode(error) });
    } finally {
      settle(token);
    }
  };

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getState: () => state,
    load: async () => {
      // A fresh mount after a disposed one reuses the same flow; the page's
      // effect calls `load` again, so a dispose must not be terminal.
      disposed = false;
      await readStatus("load");
    },
    refresh: () => readStatus("refresh"),
    sync: () => readStatus("sync"),
    setConsent: (checked: boolean) => publish({ consentChecked: checked }),
    chooseRoot,
    selectRoot,
    importKeyRing,
    importImageKeys,
    acquireKeys,
    connect,
    cancel,
    disconnect,
    replace,
    discardStaged: () => {
      if (disposed) return;
      // Leaving the surface must release what this flow itself started: a
      // renderer connect still in flight, or a staged selection. A candidate
      // this flow only observed as `verifying` belongs to the surface or tool
      // call that started it; cancelling it here would abort a connect the
      // user began in Conversations and merely watched from Settings. The
      // page is unmounting, so the release is fire-and-forget; `dispose` drops
      // any late publication.
      const ownConnect = state.busy === "connect";
      const staged =
        state.replacing ||
        state.staged.root !== null ||
        state.staged.keyRing !== null ||
        state.staged.imageKeys;
      if (!ownConnect && !staged) return;
      void api.cancel().catch(() => undefined);
    },
    dispose: () => {
      disposed = true;
      generation += 1;
      listeners.clear();
    },
  };
}
