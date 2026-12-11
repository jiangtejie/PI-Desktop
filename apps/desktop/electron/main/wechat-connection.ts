import { randomUUID as createRandomUUID } from "node:crypto";
import type {
  WechatConnectionConfig,
  WechatConnectionState,
  WechatConnectionStatus,
  WechatKeyAcquisitionMeta,
  WechatKeyCoverage,
  WechatKeyImportMeta,
  WechatRootList,
  WechatToolErrorCode,
} from "@pi-desktop/shared";
import {
  candidateErrorCode,
  controllerError,
  coverageRequired,
  isRecord,
  parseImageKeys,
  parseKeyRing,
  readConnectionConfig,
  readCoverage,
  readKeyAcquisition,
  toolErrorCode,
  WECHAT_IMAGE_KEYS_MAX_BYTES,
  WECHAT_IMAGE_KEYS_SECRET_REF_PREFIX,
  WECHAT_KEY_RING_MAX_BYTES,
  WECHAT_KEY_RING_SECRET_REF_PREFIX,
  WECHAT_SECRET_BACKEND,
  type WechatConnectionController,
  type WechatConnectionControllerDeps,
  type WechatImageKeys,
  type WechatKeyRing,
  type WechatRootSelection,
  type WechatImportResult,
} from "./wechat-connection-contract";

export * from "./wechat-connection-contract";

/** Crash recovery: three attempts, then the normal status/tool path retries. */
const RESTART_DELAYS_MS = [2_000, 10_000, 30_000] as const;

/**
 * Main-owned WeChat connection controller.
 *
 * The renderer never supplies a filesystem path or key value: roots and keys
 * are picked and read inside Main and staged in memory until `connect`. The
 * controller is dependency-injected on purpose — dialogs, filesystem reads,
 * host RPC, the service supervisor, and the generation id are all seams, so
 * every branch below runs in `node --test` without Electron or real keys.
 *
 * Invariants:
 * - verification runs in a non-live candidate before any secret or config
 *   write; a failed verification touches neither the old connection nor the
 *   old secret refs.
 * - secret refs are per-generation, so a failed switch can never overwrite
 *   the live connection's secrets.
 * - no key value or file content is returned to the renderer or logged; the
 *   status surface carries metadata only.
 * - `status()`/`ensureConnected()` lazily start a stored, already-consented
 *   connection and never show the consent dialog again.
 */

type StagedConnection = {
  dataRoot: string | null;
  keyRing: WechatKeyRing | null;
  imageKeys: WechatImageKeys | null;
};

type CandidateInput = {
  dataRoot: string;
  keyRing: WechatKeyRing;
  imageKeys: WechatImageKeys | null;
};

export function createWechatConnectionController(
  deps: WechatConnectionControllerDeps,
): WechatConnectionController {
  const supported = deps.platform === "win32";
  const generateId = deps.randomUUID ?? (() => createRandomUUID());
  const now = deps.now ?? (() => new Date());

  let staged: StagedConnection = { dataRoot: null, keyRing: null, imageKeys: null };
  let lastCoverage: WechatKeyCoverage | null = null;
  let keyRingVersion: number | undefined;
  let inFlight: Promise<WechatConnectionStatus> | null = null;
  /** Incremented by `cancel`; an older connect must not persist or promote. */
  let cancelEpoch = 0;
  /** Incremented by `disconnect`; a racing start must never persist or promote. */
  let disconnectEpoch = 0;
  /** Set while `disconnect` runs; racing starts wait for it and fail closed. */
  let disconnectInFlight: Promise<WechatConnectionStatus> | null = null;
  /** Bounded auto-recovery after an unexpected live service exit. */
  let restartTimer: ReturnType<typeof setTimeout> | null = null;
  let restartAttempt = 0;

  function clearStaged(): void {
    staged = { dataRoot: null, keyRing: null, imageKeys: null };
  }

  function makeStatus(
    config: WechatConnectionConfig | null,
    state: WechatConnectionState,
    extra: { errorCode?: WechatToolErrorCode; coverage?: WechatKeyCoverage | null } = {},
  ): WechatConnectionStatus {
    const status: WechatConnectionStatus = {
      state,
      configured: config !== null,
      platformSupported: supported,
    };
    if (config) {
      status.dataRoot = config.dataRoot;
      status.consentedAt = config.consentedAt;
      status.secretBackend = config.secretBackend;
      status.hasImageKeys = config.imageKeysSecretRef !== null;
    }
    if (keyRingVersion !== undefined) status.keyRingVersion = keyRingVersion;
    const coverage = extra.coverage !== undefined ? extra.coverage : lastCoverage;
    if (coverage) status.coverage = coverage;
    if (extra.errorCode) status.errorCode = extra.errorCode;
    return status;
  }

  function unsupportedStatus(): WechatConnectionStatus {
    return {
      state: "disconnected",
      configured: false,
      platformSupported: false,
      errorCode: "WECHAT_UNSUPPORTED",
    };
  }

  async function hostCall<T>(method: string, params?: unknown): Promise<T> {
    return (await deps.hostCall(method, params)) as T;
  }

  async function readConfigOnce(): Promise<WechatConnectionConfig | null> {
    const response = await hostCall<unknown>("wechat.connection.get", {});
    if (!isRecord(response)) {
      throw controllerError("WECHAT_CONNECTION_INVALID", "invalid connection record response");
    }
    if (response.connection === null || response.connection === undefined) return null;
    const config = readConnectionConfig(response.connection);
    if (!config) {
      throw controllerError("WECHAT_CONNECTION_INVALID", "stored WeChat connection is invalid");
    }
    return config;
  }

  /** A failed or undecryptable secret read is indistinguishable from missing. */
  async function readSecret(secretRef: string): Promise<string | null> {
    try {
      const response = await hostCall<unknown>("secrets.getForRuntime", { secretRef });
      if (!isRecord(response)) return null;
      return typeof response.value === "string" && response.value.length > 0
        ? response.value
        : null;
    } catch {
      return null;
    }
  }

  async function writeSecret(secretRef: string, value: string): Promise<void> {
    const response = await deps.hostCall("secrets.set", { secretRef, value });
    if (
      !isRecord(response) ||
      response.ok !== true ||
      response.backend !== WECHAT_SECRET_BACKEND
    ) {
      throw controllerError("WECHAT_SECRET_UNAVAILABLE", "secret storage is unavailable");
    }
  }

  /** Best-effort ref cleanup; orphaned encrypted values are never read. */
  async function deleteRefs(secretRefs: readonly string[]): Promise<void> {
    for (const secretRef of secretRefs) {
      try {
        await deps.hostCall("secrets.delete", { secretRef });
      } catch {
        // The next successful connection retries refs it still knows about.
      }
    }
  }

  /** Puts the stored record back after a failed or fenced switch. */
  async function restoreRecord(previous: WechatConnectionConfig | null): Promise<boolean> {
    try {
      if (previous) {
        await deps.hostCall("wechat.connection.set", previous);
      } else {
        await deps.hostCall("wechat.connection.clear", {});
      }
      return true;
    } catch {
      return false;
    }
  }

  async function snapshot(errorCode?: WechatToolErrorCode): Promise<WechatConnectionStatus> {
    if (!supported) return unsupportedStatus();
    let config: WechatConnectionConfig | null = null;
    let readError: WechatToolErrorCode | undefined;
    try {
      config = await readConfigOnce();
    } catch (error) {
      readError = toolErrorCode(error, "WECHAT_CONNECTION_INVALID");
    }
    const service = deps.supervisor.status();
    // The supervisor reports `error` for an unpromoted candidate; that is a
    // verification in progress unless this call carries a real failure.
    const state: WechatConnectionState =
      service.state === "connected"
        ? "connected"
        : errorCode || readError
          ? "error"
          : service.state === "error"
            ? "verifying"
            : "disconnected";
    return makeStatus(config, state, { errorCode: errorCode ?? readError });
  }

  function shareInFlight(
    run: () => Promise<WechatConnectionStatus>,
  ): Promise<WechatConnectionStatus> {
    if (inFlight) return inFlight;
    const promise = run();
    inFlight = promise;
    const settle = () => {
      if (inFlight === promise) inFlight = null;
    };
    void promise.then(settle, settle);
    return promise;
  }

  /**
   * Starts must never run under a disconnect: the record and secrets they
   * would read are being removed, and a late candidate could otherwise
   * promote after the user already stopped the service. Serializing here —
   * rather than only awaiting `inFlight` — also covers a lazy start that
   * begins while `disconnect` is still awaiting host calls.
   */
  async function waitForDisconnect(): Promise<void> {
    while (disconnectInFlight) {
      await disconnectInFlight.catch(() => undefined);
    }
  }

  /**
   * Recovery after a crash: the workbench poll owns the steady state, so a
   * lost live service is retried three times with backoff while the app is
   * idle, then handed back to the normal status/tool calls. A requested
   * disconnect clears the timer and never restarts.
   */
  function clearRestart(): void {
    if (restartTimer !== null) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }
    restartAttempt = 0;
  }

  function scheduleRestart(): void {
    if (restartTimer !== null || disconnectInFlight !== null) return;
    if (restartAttempt >= RESTART_DELAYS_MS.length) return;
    const delay = RESTART_DELAYS_MS[restartAttempt];
    restartAttempt += 1;
    restartTimer = setTimeout(() => {
      restartTimer = null;
      void ensureConnected().then(
        (status) => {
          if (status.state === "connected") {
            restartAttempt = 0;
            return;
          }
          if (!status.configured) return;
          scheduleRestart();
        },
        () => scheduleRestart(),
      );
    }, delay);
  }

  async function pickFile(
    title: string,
    extensions: string[],
    filterName: string,
  ): Promise<string | null> {
    const result = await deps.showOpenDialog({ title, mode: "file", extensions, filterName });
    if (result.canceled) return null;
    const picked = result.filePaths.find(
      (entry) => typeof entry === "string" && entry.trim().length > 0,
    );
    return picked ?? null;
  }

  function discoveredRoots(): WechatRootList {
    return deps.listRoots?.() ?? { baseRoot: null, roots: [] };
  }

  async function listRoots(): Promise<WechatRootList> {
    return supported ? discoveredRoots() : { baseRoot: null, roots: [] };
  }

  /**
   * Stage a folder discovered under the default root. The renderer sends the
   * folder-name id; Main resolves it against a fresh discovery, so it cannot
   * supply an arbitrary path.
   */
  async function selectRoot(rootId: string): Promise<WechatRootSelection> {
    if (!supported) {
      throw controllerError("WECHAT_UNSUPPORTED", "WeChat data access is only available on Windows");
    }
    const found = discoveredRoots().roots.find((root) => root.id === rootId);
    if (!found) {
      throw controllerError("WECHAT_CONNECTION_INVALID", "the account folder was not discovered");
    }
    staged.dataRoot = found.path;
    return { path: found.path };
  }

  async function chooseRoot(): Promise<WechatRootSelection> {
    if (!supported) {
      throw controllerError("WECHAT_UNSUPPORTED", "WeChat data access is only available on Windows");
    }
    const roots = discoveredRoots();
    const result = await deps.showOpenDialog({
      title: deps.dialogLabels().chooseRootTitle,
      mode: "directory",
      ...(roots.baseRoot ? { defaultPath: roots.baseRoot } : {}),
    });
    if (result.canceled) return { canceled: true };
    const path = result.filePaths.find(
      (entry) => typeof entry === "string" && entry.trim().length > 0,
    );
    if (!path) return { canceled: true };
    staged.dataRoot = path;
    return { path };
  }

  async function importKeyRing(): Promise<WechatImportResult<WechatKeyImportMeta>> {
    if (!supported) {
      throw controllerError("WECHAT_UNSUPPORTED", "WeChat data access is only available on Windows");
    }
    const labels = deps.dialogLabels();
    const picked = await pickFile(labels.importKeyRingTitle, ["json"], labels.jsonFilesFilterName);
    if (!picked) return { canceled: true };
    let text: string;
    try {
      text = await deps.readFile(picked, WECHAT_KEY_RING_MAX_BYTES);
    } catch (error) {
      throw controllerError(
        toolErrorCode(error, "WECHAT_PERMISSION_DENIED"),
        "the selected key-ring file could not be read",
      );
    }
    if (Buffer.byteLength(text, "utf8") > WECHAT_KEY_RING_MAX_BYTES) {
      throw controllerError("WECHAT_CONNECTION_INVALID", "the key-ring file is too large");
    }
    const keyRing = parseKeyRing(text);
    if (!keyRing) {
      throw controllerError("WECHAT_CONNECTION_INVALID", "the key-ring file is invalid");
    }
    staged.keyRing = keyRing;
    return { version: keyRing.version, keyCount: Object.keys(keyRing.keys).length };
  }

  async function importImageKeys(): Promise<WechatImportResult<{ configured: true }>> {
    if (!supported) {
      throw controllerError("WECHAT_UNSUPPORTED", "WeChat data access is only available on Windows");
    }
    const labels = deps.dialogLabels();
    const picked = await pickFile(labels.importImageKeysTitle, ["json"], labels.jsonFilesFilterName);
    if (!picked) return { canceled: true };
    let text: string;
    try {
      text = await deps.readFile(picked, WECHAT_IMAGE_KEYS_MAX_BYTES);
    } catch (error) {
      throw controllerError(
        toolErrorCode(error, "WECHAT_PERMISSION_DENIED"),
        "the selected image-keys file could not be read",
      );
    }
    if (Buffer.byteLength(text, "utf8") > WECHAT_IMAGE_KEYS_MAX_BYTES) {
      throw controllerError("WECHAT_CONNECTION_INVALID", "the image-keys file is too large");
    }
    const imageKeys = parseImageKeys(text);
    if (!imageKeys) {
      throw controllerError("WECHAT_CONNECTION_INVALID", "the image-keys file is invalid");
    }
    staged.imageKeys = imageKeys;
    return { configured: true };
  }

  async function acquireKeys(): Promise<WechatKeyAcquisitionMeta> {
    if (!supported) {
      throw controllerError(
        "WECHAT_UNSUPPORTED",
        "WeChat key discovery is only available on Windows",
      );
    }
    if (!deps.acquireKeys || !deps.showAcquireConsent) {
      throw controllerError(
        "WECHAT_UNSUPPORTED",
        "WeChat key discovery is not configured",
      );
    }
    const dataRoot = staged.dataRoot?.trim() ?? "";
    if (!dataRoot) {
      throw controllerError("WECHAT_CONNECTION_INVALID", "select a data folder first");
    }
    // Never overlap a connect or a disconnect: the acquired ring is staged for
    // the same explicit Connect/consent path as an imported ring.
    if (inFlight) await inFlight.catch(() => undefined);
    await waitForDisconnect();
    const fence = disconnectEpoch;
    const epoch = cancelEpoch;
    const consented = await deps.showAcquireConsent(
      deps.dialogLabels().acquireConsent,
    );
    if (!consented) {
      throw controllerError("WECHAT_PERMISSION_DENIED", "key discovery was denied");
    }
    if (cancelEpoch !== epoch || disconnectEpoch !== fence) {
      throw controllerError("WECHAT_RESTARTING", "key discovery was cancelled");
    }
    let raw: unknown;
    try {
      raw = await deps.acquireKeys({ accountDir: dataRoot });
    } catch (error) {
      throw controllerError(
        toolErrorCode(error, "KEY_PROVIDER_ACQUIRE_FAILED"),
        "WeChat key discovery failed",
      );
    }
    if (cancelEpoch !== epoch || disconnectEpoch !== fence) {
      throw controllerError("WECHAT_RESTARTING", "key discovery was cancelled");
    }
    const parsed = readKeyAcquisition(raw);
    if (!parsed) {
      throw controllerError(
        "WECHAT_CONNECTION_INVALID",
        "the key-discovery result was invalid",
      );
    }
    staged.keyRing = parsed.keyRing;
    if (deps.acquireImageKeys) {
      try {
        const imageKeys = await deps.acquireImageKeys({ accountDir: dataRoot });
        if (cancelEpoch !== epoch || disconnectEpoch !== fence) {
          throw controllerError("WECHAT_RESTARTING", "key discovery was cancelled");
        }
        if (imageKeys) staged.imageKeys = imageKeys;
      } catch {
        if (cancelEpoch !== epoch || disconnectEpoch !== fence) {
          throw controllerError("WECHAT_RESTARTING", "key discovery was cancelled");
        }
        // Image keys are optional; a missing helper or a failed helper must
        // not discard verified database keys.
      }
    }
    return { ...parsed.meta, imageKeys: staged.imageKeys !== null };
  }

  async function startCandidate(
    input: CandidateInput,
  ): Promise<{ coverage: WechatKeyCoverage } | WechatConnectionStatus> {
    let verification: unknown;
    try {
      verification = await deps.supervisor.startCandidate({
        dataRoot: input.dataRoot,
        keyRing: input.keyRing,
        imageKeys: input.imageKeys ?? undefined,
      });
    } catch (error) {
      deps.supervisor.cancelCandidate();
      return snapshot(candidateErrorCode(error));
    }
    const coverage = readCoverage(isRecord(verification) ? verification.coverage : null);
    if (!coverageRequired(coverage)) {
      deps.supervisor.cancelCandidate();
      return snapshot("WECHAT_KEY_INVALID");
    }
    return { coverage };
  }

  async function startAndPersist(
    input: CandidateInput,
    epoch: number,
    fence: number,
  ): Promise<WechatConnectionStatus> {
    // `cancel` and `disconnect` both fence an older start: once either runs,
    // this attempt must not write secrets, rewrite the record, or promote.
    const fenced = () => cancelEpoch !== epoch || disconnectEpoch !== fence;

    const verified = await startCandidate(input);
    if ("state" in verified) return verified;
    if (fenced()) {
      // The user cancelled or disconnected while verification was running:
      // never persist.
      deps.supervisor.cancelCandidate();
      return snapshot();
    }
    const coverage = verified.coverage;

    let previous: WechatConnectionConfig | null;
    try {
      previous = await readConfigOnce();
    } catch (error) {
      deps.supervisor.cancelCandidate();
      return snapshot(toolErrorCode(error, "WECHAT_CONNECTION_INVALID"));
    }
    if (fenced()) {
      deps.supervisor.cancelCandidate();
      return snapshot();
    }

    // One generation id per switch: a failed config/promotion never touches
    // the live connection's refs.
    const generation = generateId();
    const keyRingSecretRef = `${WECHAT_KEY_RING_SECRET_REF_PREFIX}${generation}`;
    const imageKeysSecretRef = input.imageKeys
      ? `${WECHAT_IMAGE_KEYS_SECRET_REF_PREFIX}${generation}`
      : null;
    const newRefs = imageKeysSecretRef
      ? [keyRingSecretRef, imageKeysSecretRef]
      : [keyRingSecretRef];

    try {
      await writeSecret(keyRingSecretRef, JSON.stringify(input.keyRing));
      if (imageKeysSecretRef && input.imageKeys) {
        await writeSecret(imageKeysSecretRef, JSON.stringify(input.imageKeys));
      }
    } catch (error) {
      await deleteRefs(newRefs);
      deps.supervisor.cancelCandidate();
      return snapshot(toolErrorCode(error, "WECHAT_SECRET_UNAVAILABLE"));
    }
    if (fenced()) {
      await deleteRefs(newRefs);
      deps.supervisor.cancelCandidate();
      return snapshot();
    }

    const config: WechatConnectionConfig = {
      version: 1,
      dataRoot: input.dataRoot,
      consentedAt: now().toISOString(),
      keyRingSecretRef,
      imageKeysSecretRef,
      secretBackend: WECHAT_SECRET_BACKEND,
    };
    try {
      await deps.hostCall("wechat.connection.set", config);
    } catch {
      await deleteRefs(newRefs);
      deps.supervisor.cancelCandidate();
      return snapshot("WECHAT_CONNECTION_INVALID");
    }
    if (fenced()) {
      // The record is written but the user already stopped or cancelled:
      // restore it and drop only the new refs before the candidate can
      // become live.
      deps.supervisor.cancelCandidate();
      if (!(await restoreRecord(previous))) {
        return snapshot("WECHAT_CONNECTION_INVALID");
      }
      await deleteRefs(newRefs);
      return snapshot();
    }

    try {
      deps.supervisor.promoteCandidate();
    } catch {
      // The previous generation is still live. Stop the unpromoted candidate,
      // then restore the previous record before deleting refs the restored
      // record never referenced; if the restore fails, keep record and refs
      // consistent.
      deps.supervisor.cancelCandidate();
      if (!(await restoreRecord(previous))) {
        return snapshot("WECHAT_CONNECTION_INVALID");
      }
      await deleteRefs(newRefs);
      return snapshot("WECHAT_RESTARTING");
    }

    keyRingVersion = input.keyRing.version;
    lastCoverage = coverage;
    clearStaged();
    clearRestart();

    if (previous) {
      const previousRefs = [previous.keyRingSecretRef, previous.imageKeysSecretRef].filter(
        (ref): ref is string =>
          typeof ref === "string" && ref !== keyRingSecretRef && ref !== imageKeysSecretRef,
      );
      await deleteRefs(previousRefs);
    }

    return makeStatus(config, "connected");
  }

  async function connect(): Promise<WechatConnectionStatus> {
    if (!supported) return unsupportedStatus();
    // The fence is captured before any await: a cancel or disconnect that
    // happens later in this flow must abort the attempt.
    const fence = disconnectEpoch;
    // Do not race a lazy start: the explicit user flow owns the next candidate.
    if (inFlight) await inFlight.catch(() => undefined);
    // Do not race a disconnect either: it clears the staged values, so this
    // connect fails closed instead of resurrecting a stopped connection.
    await waitForDisconnect();
    const dataRoot = staged.dataRoot?.trim() ?? "";
    const keyRing = staged.keyRing;
    const imageKeys = staged.imageKeys;
    if (!dataRoot || !keyRing) {
      return snapshot("WECHAT_CONNECTION_INVALID");
    }
    const epoch = cancelEpoch;
    return shareInFlight(async () => {
      const consented = await deps.showConsent(deps.dialogLabels().consent);
      if (!consented) return snapshot("WECHAT_PERMISSION_DENIED");
      if (cancelEpoch !== epoch || disconnectEpoch !== fence) {
        return snapshot();
      }
      return startAndPersist({ dataRoot, keyRing, imageKeys }, epoch, fence);
    });
  }

  async function cancel(): Promise<WechatConnectionStatus> {
    // Cancel acts on the candidate immediately rather than waiting for an
    // older connect to finish, so a verified candidate cannot be promoted
    // after the user cancelled the settings flow.
    cancelEpoch += 1;
    deps.supervisor.cancelCandidate();
    clearStaged();
    return snapshot();
  }

  async function runDisconnect(): Promise<WechatConnectionStatus> {
    if (inFlight) await inFlight.catch(() => undefined);
    let config: WechatConnectionConfig | null = null;
    try {
      config = await readConfigOnce();
    } catch {
      // Unknown record: still stop the service and clear whatever remains.
    }
    deps.supervisor.disconnect();
    clearStaged();
    lastCoverage = null;
    keyRingVersion = undefined;
    if (config) {
      const refs = [config.keyRingSecretRef, config.imageKeysSecretRef].filter(
        (ref): ref is string => typeof ref === "string",
      );
      await deleteRefs(refs);
    }
    try {
      await deps.hostCall("wechat.connection.clear", {});
    } catch {
      return makeStatus(null, "disconnected", { errorCode: "WECHAT_CONNECTION_INVALID" });
    }
    return makeStatus(null, "disconnected");
  }

  async function disconnect(): Promise<WechatConnectionStatus> {
    if (disconnectInFlight) return disconnectInFlight;
    // A requested disconnect ends any pending crash recovery too.
    clearRestart();
    // Synchronous fence: every start that already passed `waitForDisconnect`
    // is aborted at its next commit point instead of promoting afterwards.
    disconnectEpoch += 1;
    const promise = runDisconnect();
    disconnectInFlight = promise;
    try {
      return await promise;
    } finally {
      if (disconnectInFlight === promise) disconnectInFlight = null;
    }
  }

  async function get(): Promise<WechatConnectionStatus> {
    return snapshot();
  }

  async function startFromStoredConfig(): Promise<WechatConnectionStatus> {
    // A lazy start must not run under a disconnect: it may have been invoked
    // by a status/tool call before the record is cleared, and the supervisor
    // it starts could otherwise be promoted after the user disconnected.
    const fence = disconnectEpoch;
    await waitForDisconnect();
    const epoch = cancelEpoch;
    let config: WechatConnectionConfig | null;
    try {
      config = await readConfigOnce();
    } catch (error) {
      return makeStatus(null, "disconnected", {
        errorCode: toolErrorCode(error, "WECHAT_CONNECTION_INVALID"),
      });
    }
    if (!config) {
      // No stored connection: never spawn a process.
      return makeStatus(null, "disconnected");
    }
    const keyRingText = await readSecret(config.keyRingSecretRef);
    const keyRing = keyRingText ? parseKeyRing(keyRingText) : null;
    if (!keyRing) {
      return makeStatus(config, "error", { errorCode: "WECHAT_SECRET_UNAVAILABLE" });
    }
    let imageKeys: WechatImageKeys | null = null;
    if (config.imageKeysSecretRef) {
      const imageKeysText = await readSecret(config.imageKeysSecretRef);
      const parsed = imageKeysText ? parseImageKeys(imageKeysText) : null;
      if (!parsed) {
        return makeStatus(config, "error", { errorCode: "WECHAT_SECRET_UNAVAILABLE" });
      }
      imageKeys = parsed;
    }
    if (disconnectEpoch !== fence) {
      // A disconnect began while the secrets were being read: do not spawn.
      return snapshot();
    }
    const verified = await startCandidate({ dataRoot: config.dataRoot, keyRing, imageKeys });
    if ("state" in verified) return verified;
    if (cancelEpoch !== epoch || disconnectEpoch !== fence) {
      deps.supervisor.cancelCandidate();
      return snapshot();
    }
    try {
      deps.supervisor.promoteCandidate();
    } catch {
      deps.supervisor.cancelCandidate();
      return makeStatus(config, "error", { errorCode: "WECHAT_RESTARTING" });
    }
    keyRingVersion = keyRing.version;
    lastCoverage = verified.coverage;
    clearRestart();
    return makeStatus(config, "connected");
  }

  async function ensureConnected(): Promise<WechatConnectionStatus> {
    if (!supported) return unsupportedStatus();
    // A live generation answers first: a reimport or a first connect waiting
    // for consent must not hold a tool call away from the service that is
    // already serving the old connection.
    if (deps.supervisor.status().state === "connected") {
      let config: WechatConnectionConfig | null = null;
      try {
        config = await readConfigOnce();
      } catch (error) {
        return makeStatus(null, "connected", {
          errorCode: toolErrorCode(error, "WECHAT_CONNECTION_INVALID"),
        });
      }
      return makeStatus(config, "connected");
    }
    if (inFlight) return inFlight;
    return shareInFlight(startFromStoredConfig);
  }

  async function status(): Promise<WechatConnectionStatus> {
    if (!supported) return unsupportedStatus();
    let config: WechatConnectionConfig | null;
    try {
      config = await readConfigOnce();
    } catch (error) {
      return makeStatus(null, "disconnected", {
        errorCode: toolErrorCode(error, "WECHAT_CONNECTION_INVALID"),
      });
    }
    if (!config) {
      // No stored connection: Settings shows a disconnected state without
      // spawning a service.
      return makeStatus(null, "disconnected");
    }
    if (deps.supervisor.status().state === "connected") {
      return makeStatus(config, "connected");
    }
    // Settings is an allowed entry point for the lazy start (§4.4).
    return ensureConnected();
  }

  const unsubscribeLiveExit = deps.supervisor.subscribeLiveExit?.(() => {
    if (disconnectInFlight !== null) return;
    scheduleRestart();
  });

  return {
    listRoots,
    selectRoot,
    chooseRoot,
    importKeyRing,
    importImageKeys,
    acquireKeys,
    connect,
    cancel,
    disconnect,
    get,
    status,
    ensureConnected,
    shutdown() {
      clearRestart();
      unsubscribeLiveExit?.();
    },
  };
}

/**
 * The single controller instance for the Main process. `register.ts` installs
 * it once; the Task 10 tool executor reads it instead of creating a second
 * start path or supervisor.
 */
let installedController: WechatConnectionController | null = null;

export function installWechatConnectionController(
  controller: WechatConnectionController,
): void {
  installedController = controller;
}

/** Quit hook: cancel crash recovery; the stored connection stays untouched. */
export function shutdownInstalledWechatConnectionController(): void {
  installedController?.shutdown();
}

export function getWechatConnectionController(): WechatConnectionController {
  if (!installedController) {
    throw controllerError("WECHAT_NOT_CONNECTED", "WeChat connection controller is not installed");
  }
  return installedController;
}
