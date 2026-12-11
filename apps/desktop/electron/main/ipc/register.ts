import { join } from "node:path";
import { app, dialog, shell, type BrowserWindow, type IpcMain, type IpcMainInvokeEvent } from "electron";
import {
  err,
  ErrorCodes,
  IPC,
  normalizeWechatIssueSettings,
  ok,
  type CommandShellCatalog,
  type LifecycleDialogChoice,
  type ModelInfo,
  type Result,
  type WechatIssue,
} from "@pi-desktop/shared";
import type { RuntimeProviderConfig } from "@pi-desktop/agent-runtime";
import type { AgentHostBridge } from "../agent-host-bridge";
import type { AgentSidecar } from "../agent-sidecar";
import type { HostProcess } from "../host-process";
import { resolveComputerUseProvider } from "../computer-use/provider";
import { ROUTE_LOCAL, type BackendRouter } from "../remote/backend-router";
import { registerAgentExtensionIpc } from "../agent-extensions-ipc";
import { readNpmPath, writeNpmPath } from "../npm-preferences";
import { registerAgentIpc } from "./agent-ipc";
import { registerAppIpc } from "./app-ipc";
import { installWechatConnectionController } from "../wechat-connection";
import { createElectronWechatConnectionController } from "../wechat-connection-electron";
import { wechatAccountKey } from "../wechat-issues-account";
import { registerWechatIpc } from "./wechat-ipc";
import { registerWechatIssuesIpc } from "./wechat-issues-ipc";
import { registerWechatOperatorsIpc } from "./wechat-operators-ipc";
import { registerWechatSendIpc } from "./wechat-send-ipc";
import { createWechatSendService } from "../wechat-send-service";
import { createWechatInjector } from "../wechat-injector";
import { wechatMessagesList, wechatSessionsList } from "../wechat-service";
import { createWechatOperatorSession } from "../wechat-operator-session";
import {
  createWechatReplySuggestManager,
  type ReplySuggestIssue,
} from "../runtime/wechat-reply-suggest";
import type { ReplySuggestEventObserver } from "../runtime/sidecar";
import { registerDiagnosticsIpc } from "./diagnostics-ipc";
import { registerStartupAnimationIpc } from "./startup-animation-ipc";
import { registerMarketIpc } from "./market-ipc";
import { registerMcpIpc } from "./mcp-ipc";
import type { McpOAuthManager } from "../mcp-oauth";
import { searchMcpMarket } from "../mcp-registry-catalog";
import { registerNotificationIpc } from "./notification-ipc";
import { registerPluginIpc } from "./plugin-ipc";
import { registerPluginUiIpc } from "./plugin-ui-ipc";
import { registerPluginLauncherIpc } from "./plugin-launcher-ipc";
import { registerComputerIpc } from "./computer-ipc";
import { registerJevIpc } from "./jev-ipc";
import { registerModesIpc } from "./modes-ipc";
import type { ModeServices } from "../runtime/mode-services";
import { enabledModeSkills } from "../runtime/mode-skills";
import { getWechatIssueEngine } from "../runtime/wechat-issue-engine";
import { registerProviderIpc } from "./provider-ipc";
import { registerScheduledIpc } from "./scheduled-ipc";
import { registerSessionIpc } from "./session-ipc";
import { registerSettingsIpc } from "./settings-ipc";
import { registerSidebarCollaborationIpc } from "./sidebar-collaboration-ipc";
import { registerStorageIpc } from "../storage/ipc";
import { registerConfigSyncIpc } from "./config-sync-ipc";
import { registerBackgroundTasksIpc } from "./background-tasks-ipc";
import { registerSkillsIpc } from "./skills-ipc";
import { registerAgentImportIpc } from "./agent-import-ipc";
import { registerRemoteHostIpc } from "./remote-host-ipc";
import { fetchSkillMarketDocument, searchSkillMarket } from "../skill-market-catalog";
import { registerWindowIpc } from "./window-ipc";
import { registerWorktreeIpc } from "./worktree-ipc";
import { createComposerTemplateLoader, registerWorkspaceIpc } from "./workspace-ipc";
import { registerComposerIpc } from "./composer-ipc";
import { registerSpeechIpc } from "./speech-ipc";
import { registerVoiceIpc } from "./voice-ipc";
import { registerLiveVoiceIpc } from "./live-voice-ipc";
import type { LiveCallService } from "../live-voice/call-service";
import type { ComposerSuggestionAnswer } from "../services/composer-suggestion";
import type { LiveVoiceWidget } from "../live-voice/widget-window";
import type { IpcRegistrar } from "./types";
import type { createTraySessions } from "../tray-sessions";

import { registerLanWebUiIpc } from "../lan-webui/ipc";

export type RegisterIpcDependencies = {
  isQuitting: () => boolean;
  ipcMain: IpcMain;
  getMainWindow: () => BrowserWindow | null;
  getHost: () => HostProcess | null;
  /** Push the live computer-use grant to the renderer's indicator. */
  publishComputerGrant: (grant: import("@pi-desktop/shared").ComputerGrantView | null) => void;
  traySessions: ReturnType<typeof createTraySessions>;
  getSidecar: () => AgentSidecar | null;
  getAgentHostBridge: () => AgentHostBridge | null;
  /**
   * Installs the hidden reply-suggest manager's sidecar observer. The observer
   * answers whether each envelope belongs to a hidden suggestion session so
   * the sidecar can skip its renderer/LAN fan-out.
   */
  setReplySuggestObserver: (observer: ReplySuggestEventObserver | undefined) => void;
  /**
   * Resolves the remote backend router once it exists. Renderer IPC calls whose
   * session is owned by a paired remote host are forwarded through it; every
   * other call — including all internal invokes — runs the local handler
   * unchanged. Null until the router is wired (and in tests).
   */
  getBackendRouter?: () => BackendRouter | null;
  getNotificationViewingSessionId: () => string | null;
  setNotificationViewingSessionId: (sessionId: string | null) => void;
  setCacheWarmingViewingSession: (sessionId: string | null) => void;
  applyForegroundCacheWarming: (settings?: { foregroundCacheWarmingEnabled?: unknown } | null) => void;
  /** The session on screen, as the shell reported it (plugin `session:activated`). */
  setActivePluginSession: (
    next: { sessionId: string; projectPath: string | null } | null,
  ) => void;
  /** The shell's answer to a composer suggestion it was offered (ADR 0333). */
  settleComposerSuggestion: (answer: ComposerSuggestionAnswer) => boolean;
  dropPluginFile: (payload: unknown) => Promise<import("@pi-desktop/shared").ComposerPastedFile | null>;
  activeUserSubagentDocuments: (...args: any[]) => Promise<any>;
  disabledBuiltinSubagents: () => Promise<string[]>;
  disabledBuiltinSkills: () => Promise<string[]>;
  /** Host activation plus the inline-visualization switch, for runtime consumers. */
  runtimeDisabledBuiltinSkills: () => Promise<string[]>;
  completionNoticeTurns: Set<string>;
  /** Mode definition catalog and staged run coordination (ADR mode-definitions). */
  modeServices: ModeServices;
  liveCallService?: LiveCallService;
  liveVoiceWidget?: LiveVoiceWidget;
  restartForStorage: () => void;
  mcpOAuth?: McpOAuthManager;
  markLifecycleDialogRendererReady: (window: BrowserWindow) => boolean;
  respondLifecycleDialog: (senderWindowId: number, requestId: unknown, choice: LifecycleDialogChoice) => boolean;
  [name: string]: any;
};

function wrap<T>(fn: () => Promise<T>): Promise<Result<T>> {
  return fn()
    .then((data) => ok(data))
    .catch((e: any) =>
      err(
        e?.data?.errorCode || e?.errorCode || ErrorCodes.INTERNAL,
        e instanceof Error ? e.message : String(e),
        { retriable: e?.data?.retriable === true, details: e?.data },
      ),
    );
}

export function registerIpcHandlers(dependencies: RegisterIpcDependencies) {
  const {
    ipcMain,
    getMainWindow,
    getHost,
    publishComputerGrant,
    getSidecar,
    getAgentHostBridge,
    setReplySuggestObserver,
    getBackendRouter,
    getNotificationViewingSessionId,
    setNotificationViewingSessionId,
    setCacheWarmingViewingSession,
    setActivePluginSession,
    settleComposerSuggestion,
    dropPluginFile,
    getPluginLauncherWindow,
    togglePluginLauncher,
    openPluginMarket,
    safeOpenExternal,
    updater,
    dataDir,
    activeTurns,
    completionNoticeTurns,
    isTurnDispatchable,
    sessionProjects,
    persistenceOutbox,
    logger,
    plugins,
    localApps,
    speech,
    sessionCapabilityContext,
    enrichSession,
    acquireSessionOperation,
    beginTranscriptRewrite,
    forgetTranscriptRewriteHistory,
    recordTurnStart,
    stripWinLongPrefix,
    normalizeSettings,
    validateSettingsWrite,
    testNetworkProxy,
    applyNetworkProxyFromAppSettings,
    currentNetworkProxy,
    applyApplicationMenuSettings,
    applyDeveloperMode,
    applyPreventScreenSleep,
    applyKeepAwakeWhileRunning,
    applyForegroundCacheWarming,
    resolveEffectiveCommandShell,
    modelsDevCatalog,
    vendorOAuth,
    enrichProvider,
    listRuntimeProviders,
    enrichProviderList,
    bindingForModel,
    agentExtensions,
    activeUserSkills,
    activeUserSubagentDocuments,
    disabledBuiltinSubagents,
    disabledBuiltinSkills,
    runtimeDisabledBuiltinSkills,
    pluginActiveInProject,
    getWorkPanelReservationWidth,
    setWorkPanelReservationWidth,
    setWorkPanelReservation,
    getWorkPanelChatWidthSetter,
    applyCloseBehavior,
    getCloseBehavior,
    isMacosWindowTranslucent,
    markMenuRendererReady,
    markLifecycleDialogRendererReady,
    respondLifecycleDialog,
    traySessions,
    executeNativeMenuAction,
    scheduledRunsBySession,
    isDevelopmentBuild,
    browserHost,
    clipboardHistory,
    recordPastedClipboardFiles,
    currentWorkspacePath,
    setCurrentWorkspacePath,
    withGitBranch,
    activeTurnUsages,
    approvedExecutionIdsBySession,
    claimedExecutionSessions,
    resolveAgentRuntimeLaunch,
    finishTurn,
    lockAbortReason,
    finishApprovedExecution,
    dispatchApprovedPlan,
    dispatchExecutionForProposal,
    emitAgentEvent,
    userMcp,
    mcpOAuth,
    refreshUserMcp,
    describeError,
    pluginViews,
    pluginScopes,
    rememberPluginScopes,
    pluginPanels,
    getUpdaterLocale,
    getPluginPanelTheme,
    isDeveloperMode,
    sendToRenderer,
    voiceService,
    liveCallService,
    liveVoiceWidget,
  } = dependencies;


  const ipcHandlers = new Map<string, (...args: any[]) => Promise<any>>();
  const handle = (channel: string, fn: (...args: any[]) => Promise<any>) => {
    const handler = async (...args: any[]) => {
      const result = await fn(...args);
      traySessions.observeInvoke(channel);
      return result;
    };
    ipcHandlers.set(channel, handler);
    // The interception seam for remote-host routing: a renderer call whose
    // session is owned by a paired remote host is served over RACP-WS; every
    // other call (and every internal invoke, which never reaches this wrapper)
    // runs the existing local handler byte-for-byte unchanged.
    ipcMain.handle(channel, async (_event, ...args) =>
      wrap(async () => {
        const router = getBackendRouter?.();
        if (router) {
          const outcome = await router.route(channel, args);
          if (outcome !== ROUTE_LOCAL) return outcome.value;
        }
        return handler(...args);
      }),
    );
  };
  const handleWithEvent = (
    channel: string,
    fn: (event: IpcMainInvokeEvent, ...args: any[]) => Promise<any>,
  ) => {
    ipcMain.handle(channel, async (event, ...args) =>
      wrap(() => fn(event, ...args)),
    );
  };
  const assertMainWindowSender = (event: IpcMainInvokeEvent): void => {
    if (event.sender.id !== getMainWindow()?.webContents.id) {
      throw Object.assign(new Error("renderer is not the main window"), {
        errorCode: "PERMISSION_DENIED",
      });
    }
  };

  const optionalWorkspaceRoot = async (): Promise<string | null> => {
    const currentHost = getHost();
    if (!currentHost) return null;
    try {
      const result = (await currentHost.call("workspace.get")) as {
        workspace: { path?: string } | null;
      };
      return result.workspace?.path ?? null;
    } catch {
      return null;
    }
  };

  const registrar: IpcRegistrar = {
    ipcMain,
    handle,
    handleWithEvent,
    assertMainWindowSender,
  };

  registerAppIpc({
    registrar,
    getHost,
    getPluginLauncherWindow,
    togglePluginLauncher,
    safeOpenExternal,
    updater,
  });
  const wechatConnectionController = createElectronWechatConnectionController({
    getMainWindow,
    getHost,
    getLocale: getUpdaterLocale,
  });
  installWechatConnectionController(wechatConnectionController);
  // Hidden reply-suggest sessions (Reply Suggestions, stage B3): one Main-owned
  // manager drives at most one bounded hidden agent turn per request. Its
  // observer is installed on the agent sidecar runtime so those sessions are
  // persisted to their transcript but never fan out to the renderer or the LAN
  // WebUI. The model binding mirrors the smart-issue engine — the chosen issue
  // model, then the app-wide default model.
  const readReplySuggestIssues = async (sessionId: string): Promise<ReplySuggestIssue[]> => {
    const currentHost = getHost();
    if (!currentHost) return [];
    let accountKey: string | null;
    try {
      accountKey = wechatAccountKey(await wechatConnectionController.get());
    } catch {
      return [];
    }
    if (!accountKey) return [];
    const result = await currentHost.call<{ issues?: WechatIssue[] }>("wechat.issues.list", {
      accountKey,
      sessionId,
      statuses: ["open"],
      limit: 5,
      includeEvidence: false,
    });
    // Newest first as the host orders it (updated_at DESC); titles stay whole,
    // the summary rides along as the bounded prompt snippet.
    return (result.issues ?? []).slice(0, 5).map((issue) => ({
      title: issue.title,
      ...(typeof issue.summary === "string" && issue.summary.trim() !== ""
        ? { snippet: issue.summary }
        : {}),
    }));
  };

  const resolveReplySuggestProvider = async (): Promise<RuntimeProviderConfig | null> => {
    const currentHost = getHost();
    if (!currentHost) return null;
    let settings: {
      wechatIssues?: unknown;
      defaultProviderId?: unknown;
      defaultModelId?: unknown;
    } | null;
    try {
      settings = await currentHost.call("settings.get");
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
        host: currentHost,
        binding: { providerId, modelId },
        resolveAuth: (providerId) => vendorOAuth.resolveAuth(providerId),
      });
    } catch {
      return null;
    }
  };

  const wechatReplySuggestManager = createWechatReplySuggestManager({
    host: getHost,
    sidecar: getSidecar,
    resolveProvider: resolveReplySuggestProvider,
    // The sidecar launch contract requires an available shell; the host
    // resolves the effective one, and a missing shell fails the suggestion
    // before any hidden session is created.
    commandShell: async () => {
      const catalog = (await resolveEffectiveCommandShell()) as CommandShellCatalog;
      if (!catalog?.effective) {
        throw Object.assign(new Error("No available command shell is configured"), {
          errorCode: ErrorCodes.SHELL_NOT_FOUND,
        });
      }
      return catalog.effective;
    },
    readIssues: readReplySuggestIssues,
    ensureConnected: async () =>
      (await wechatConnectionController.ensureConnected()).state === "connected",
    now: () => Date.now(),
    setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
    clearTimeout: (handle) => clearTimeout(handle),
  });
  setReplySuggestObserver(wechatReplySuggestManager.observe);
  // Sweep crash-leftover hidden transcripts once per launch. IPC registration
  // precedes the backend boot, so the first live host handle is awaited inside
  // the boot window instead of racing a null getter and silently skipping.
  let replySuggestSweepAttempts = 0;
  const sweepReplySuggestSessions = (): void => {
    if (getHost()) {
      void wechatReplySuggestManager.reapStale().catch(() => {
        logger.app("runtime", "warn", "reply-suggest startup sweep failed");
      });
      return;
    }
    replySuggestSweepAttempts += 1;
    // ~5 minutes of boot window; a missed sweep only defers to the next
    // launch and never blocks startup.
    if (replySuggestSweepAttempts >= 300) return;
    setTimeout(sweepReplySuggestSessions, 1_000).unref();
  };
  sweepReplySuggestSessions();
  // The operator session singleton sits next to the connection controller:
  // it is the workstation's on-shift operator and idle/admin windows, owned
  // by Main for the lifetime of these registrations. The connection/key
  // channels consult it so only an unlocked administrator can change them.
  const wechatOperatorSession = createWechatOperatorSession({ getHost });
  registerWechatIpc({
    registrar,
    getMainWindow,
    controller: wechatConnectionController,
    requireAdmin: () => wechatOperatorSession.requireAdmin(),
  });
  registerWechatIssuesIpc({
    registrar,
    getMainWindow,
    controller: wechatConnectionController,
    getHost,
    // The engine is created and started by the application bootstrap
    // (bootstrap/startup.ts); until then `analyze` fails closed.
    getEngine: getWechatIssueEngine,
  });
  registerWechatOperatorsIpc({
    registrar,
    getMainWindow,
    getHost,
    session: wechatOperatorSession,
  });
  const wechatSendScript = app.isPackaged
    ? join(process.resourcesPath, "ps", "wechat-send.ps1")
    : join(app.getAppPath(), "resources", "ps", "wechat-send.ps1");
  const wechatSendService = createWechatSendService({
    listSessions: (params) => wechatSessionsList(params),
    listMessages: (params) => wechatMessagesList(params),
    inject: createWechatInjector(wechatSendScript),
  });
  registerWechatSendIpc({
    registrar,
    getMainWindow,
    getHost,
    session: wechatOperatorSession,
    send: (request) => wechatSendService.send(request),
  });
  registerStorageIpc({ registrar, getMainWindow, restart: dependencies.restartForStorage });
  registerNotificationIpc({
    registrar,
    getHost,
    getMainWindow,
    getViewingSessionId: getNotificationViewingSessionId,
    setViewingSessionId: (id, cacheWarming) => {
      setNotificationViewingSessionId(id);
      setCacheWarmingViewingSession(cacheWarming ? id : null);
    },
    sendToRenderer,
  });
  registerSidebarCollaborationIpc(registrar, getHost);
  registerSessionIpc({
    registrar,
    getHost,
    getSidecar,
    dataDir,
    activeTurns,
    sessionProjects,
    persistenceOutbox,
    logger,
    plugins,
    sessionCapabilityContext,
    enrichSession,
    acquireSessionOperation,
    beginTranscriptRewrite,
    forgetTranscriptRewriteHistory,
    stripWinLongPrefix,
    modeCatalog: dependencies.modeServices.catalog,
    onSessionDeleted: (sessionId) => pluginViews.closeContext({ sessionId }),
  });
  registerSettingsIpc({
    registrar,
    sendToRenderer,
    getHost,
    getSidecar,
    dataDir,
    normalizeSettings,
    validateSettingsWrite,
    testNetworkProxy,
    applyNetworkProxyFromAppSettings,
    currentNetworkProxy,
    applyApplicationMenuSettings,
    applyDeveloperMode,
    applyPreventScreenSleep,
    applyKeepAwakeWhileRunning,
    applyForegroundCacheWarming,
    applyUpdatePreference: (preference) => updater.setPreference(preference),
    resolveEffectiveCommandShell,
    liveCallService,
  });
  registerConfigSyncIpc({
    registrar,
    getHost,
    sendToRenderer,
  });
  registerBackgroundTasksIpc({
    registrar,
    getHost,
  });
  const invalidateCacheWarming = async () => {
    await getSidecar()?.call("agent.invalidateCacheWarming", { all: true }).catch(() => undefined);
  };
  registerProviderIpc({
    registrar,
    invalidateCacheWarming,
    getHost,
    modelsDevCatalog,
    vendorOAuth,
    logger,
    enrichProvider,
    listRuntimeProviders,
    enrichProviderList,
    bindingForModel,
    onProviderInvalidated: async (providerId) => {
      await getSidecar()?.call("agent.invalidateCacheWarming", { providerId }).catch(() => undefined);
      await liveCallService?.invalidateProvider(providerId);
    },
  });
  registerJevIpc({ registrar, logger });
  registerModesIpc({
    registrar,
    invalidateCacheWarming,
    catalog: dependencies.modeServices.catalog,
    runs: dependencies.modeServices.runs,
    // Opening a mode's `skills/` folder is the only path this feature hands to
    // the OS, and the path is the one the catalog derived for that mode id.
    openPath: (path) => shell.openPath(stripWinLongPrefix(path)),
  });
  registerComputerIpc({ registrar, getHost, publishGrant: publishComputerGrant });
  registerWorktreeIpc({
    registrar,
    getHost,
    logger,
    openPath: (path) => shell.openPath(path),
    stripWinLongPrefix,
  });
  const loadComposerTemplatesCached = createComposerTemplateLoader(logger);
  const composerCommandService = registerComposerIpc({
    registrar,
    userMcp,
    refreshUserMcp,
    plugins,
    agentExtensions,
    optionalWorkspaceRoot,
    activeUserSkills,
    disabledBuiltinSkills: runtimeDisabledBuiltinSkills,
    modeSkills: (mode) => enabledModeSkills(dependencies.modeServices.catalog, mode).catch(() => []),
    pluginActiveInProject,
    loadComposerTemplatesCached,
  });
  registerWindowIpc({
    setTraySessionPreferences: traySessions.setPreferences,
    registrar,
    getMainWindow,
    getWorkPanelReservationWidth,
    setWorkPanelReservationWidth,
    setWorkPanelReservation,
    getWorkPanelChatWidthSetter,
    applyCloseBehavior,
    getCloseBehavior,
    isMacosWindowTranslucent,
    markMenuRendererReady,
    markLifecycleDialogRendererReady,
    respondLifecycleDialog,
    executeNativeMenuAction,
  });
  registerScheduledIpc({
    registrar,
    getHost,
    scheduledRunsBySession,
    isQuitting: dependencies.isQuitting,
    invoke: async (channel, args) => {
      const handler = ipcHandlers.get(channel);
      if (!handler) throw new Error("scheduled prompt handler unavailable");
      return handler(...args);
    },
  });
  registerWorkspaceIpc({
    registrar,
    getMainWindow,
    getHost,
    getSidecar,
    dataDir,
    isDevelopmentBuild,
    plugins,
    browserHost,
    clipboardHistory,
    recordPastedClipboardFiles,
    currentWorkspacePath,
    setCurrentWorkspacePath,
    withGitBranch,
    stripWinLongPrefix,
    onProjectRemoved: (projectPath) => pluginViews.closeContext({ projectPath }),
  });

  registerAgentExtensionIpc({
    handle,
    bridge: agentExtensions,
    window: getMainWindow,
    dialogs: dialog,
    getLocale: getUpdaterLocale,
    getNpmPath: () => readNpmPath(dataDir),
    setNpmPath: (path) => writeNpmPath(dataDir, path),
    importRoot: join(dataDir, "plugins", "imported"),
    loadDevPlugin: async (path) => {
      const currentHost = getHost();
      if (!currentHost) throw new Error("host unavailable");
      const loaded = await currentHost.call<{ plugin: any }>("plugins.loadDev", { path });
      await plugins.loadFromPath(path, loaded.plugin?.permissions ?? [], { development: true });
      if (loaded.plugin?.id) plugins.watchDevPlugin(loaded.plugin.id);
      sendToRenderer(IPC.event.pluginChanged, { reason: "importExtension", pluginId: loaded.plugin?.id });
      return loaded;
    },
    runCommand: async (input) => {
      const currentSidecar = getSidecar();
      if (!currentSidecar) throw new Error("agent sidecar unavailable");
      return currentSidecar.call<{ handled: boolean }>("extensions.command.run", input);
    },
  });
  registerAgentIpc({
    registrar,
    getHost,
    getSidecar,
    getAgentHostBridge,
    cancelSessionTools: (sessionId: string, reason?: string) => {
      plugins.cancelSessionTools(sessionId, reason);
      userMcp.cancelSessionCalls(sessionId);
    },
    logger,
    agentExtensions,
    persistenceOutbox,
    dataDir,
    activeTurns,
    completionNoticeTurns,
    recordTurnStart,
    observePersistedUserMessage: dependencies.observePersistedUserMessage,
    scheduledRunsBySession,
    isTurnDispatchable,
    activeTurnUsages,
    approvedExecutionIdsBySession,
    claimedExecutionSessions,
    resolveAgentRuntimeLaunch,
    acquireSessionOperation,
    finishTurn,
    lockAbortReason,
    finishApprovedExecution,
    dispatchApprovedPlan,
    dispatchExecutionForProposal,
    emitAgentEvent,
    setNotificationViewingSessionId,
    optionalWorkspaceRoot,
    composerCommandService,
    loadComposerTemplatesCached,
    modeRuns: dependencies.modeServices.runs,
  });

  registerPluginIpc({
    registrar,
    getHost,
    plugins,
    agentExtensions,
    browserHost,
    pluginViews,
    pluginScopes,
    rememberPluginScopes,
    sendToRenderer,
    logger,
  });


  registerMcpIpc({
    registrar,
    getHost,
    invalidateCacheWarming,
    userMcp,
    oauth: mcpOAuth,
    currentWorkspacePath,
    refreshUserMcp,
    describeError,
    sendToRenderer,
    searchMcpMarket,
  });


  registerSkillsIpc({
    modeCatalog: dependencies.modeServices.catalog,
    registrar,
    getHost,
    searchSkillMarket,
    fetchSkillMarketDocument,
    optionalWorkspaceRoot,
    activeUserSubagentDocuments,
    disabledBuiltinSubagents,
    disabledBuiltinSkills,
    stripWinLongPrefix,
    sendToRenderer,
    logger,
  });


  registerAgentImportIpc({
    registrar,
    getHost,
    invalidateCacheWarming,
    sendToRenderer,
    refreshUserMcp,
    currentWorkspacePath,
  });

  registerPluginUiIpc({
    registrar,
    plugins,
    browserHost,
    pluginViews,
    pluginPanels,
    pluginActiveInProject,
    currentWorkspacePath,
    getUpdaterLocale,
    getPluginPanelTheme,
    setActivePluginSession,
    settleComposerSuggestion,
    dropPluginFile,
  });
  registerPluginLauncherIpc({
    registrar,
    getHost,
    getPluginLauncherWindow,
    plugins,
    localApps,
    getLocale: getUpdaterLocale,
    openPluginMarket,
  });
  registerSpeechIpc({ registrar, speech });

  if (voiceService) {
    registerVoiceIpc({ registrar, voiceService });
  }
  if (liveCallService && liveVoiceWidget) {
    registerLiveVoiceIpc({ registrar, service: liveCallService, getMainWindow, widget: liveVoiceWidget });
  }

  registerRemoteHostIpc({ registrar });

  registerMarketIpc({
    registrar,
    getHost,
    plugins,
    agentExtensions,
    optionalWorkspaceRoot,
    pluginActiveInProject,
    sendToRenderer,
  });


  registerDiagnosticsIpc({
    registrar,
    dataDir,
    stripWinLongPrefix,
    isDeveloperMode,
    getMainWindow,
  });

  registerStartupAnimationIpc({ registrar, dataDir, stripWinLongPrefix });
  const invokeInternal = async (channel: string, args: readonly unknown[] = []) => {
    const handler = ipcHandlers.get(channel);
    if (!handler) {
      throw Object.assign(new Error(`IPC channel is not available to external agents: ${channel}`), {
        errorCode: ErrorCodes.NOT_FOUND,
      });
    }
    return handler(...args);
  };

  registerLanWebUiIpc({
    registrar,
    dataDir,
    sendToRenderer,
    log: (level, message, data) => logger.app("runtime", level, message, data === undefined ? undefined : { data }),
    workspace: {
      getHost,
      getBridge: () => getAgentHostBridge(),
      invoke: (channel, args) => invokeInternal(channel, args),
      acquireSessionOperation,
      readCachedModels: async (providerId) => {
        const result: { models: ModelInfo[] } = await invokeInternal(IPC.invoke.providersListModels, [{ providerId, source: "cache" }]);
        return result.models;
      },
      channels: {
        sessionCreate: IPC.invoke.sessionCreate,
        sessionConfigure: IPC.invoke.sessionConfigure,
        sessionRename: IPC.invoke.sessionRename,
        projectGroupRename: IPC.invoke.projectGroupRename,
        agentAbort: IPC.invoke.agentAbort,
        toolResolvePermission: IPC.invoke.toolResolvePermission,
      },
      activeTurns,
      isTurnDispatchable,
    },
  });

  return invokeInternal;
}
