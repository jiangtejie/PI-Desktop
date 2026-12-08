import {
  type CSSProperties,
  lazy,
  type ReactNode,
  Suspense,
  useEffect,
  useState,
} from "react";
import { BrandLogo } from "../../components/BrandLogo";
import { ConversationTopbar } from "../../components/ConversationTopbar";
import { ExtensionPromptHost } from "../../components/ExtensionPromptDialog";
import { PluginRendererHost } from "../../plugins/renderer-host/PluginRendererHost";
import {
  IconNewSession,
  IconPanel,
  IconPanelOpen,
} from "../../components/icons";
import { LifecycleConfirmationDialog } from "../../components/LifecycleConfirmationDialog";
import { ProjectCreateDialog } from "../../components/ProjectCreateDialog";
import { SearchDialog } from "../../components/SearchDialog";
import { Sidebar } from "../../components/Sidebar";
import { StartupRecovery } from "../../components/StartupRecovery";
import { ToastHost } from "../../components/Toast";
import { UpdateBanner } from "../../components/UpdateBanner";
import { cx, TooltipButton } from "../../components/ui";
import { WindowControls } from "../../components/WindowControls";
import { useCopyTex } from "../../hooks/use-copy-tex";
import { api } from "../../lib/api";
import { lastShellForPage, writeLastShell } from "../../lib/last-shell";
import { isPrivateDomainPage } from "../../lib/private-domain-pages";
import { workPanelLayout } from "../../lib/work-panel-resize";
import { useAppStore } from "../../stores/app-store";
import { LiveVoiceStatusHost } from "../voice/live/LiveVoiceStatusHost";
import { OperatorGate } from "../operators/OperatorGate";
import { OperatorGateCover } from "../operators/OperatorGateCover";
import {
  operatorGateUp,
  useWechatOperator,
  useWechatOperatorRuntime,
} from "../operators/use-wechat-operator";
import { AppOverlayHost } from "../startup/AppOverlayHost";
import { ConversationsSurface } from "../wechat/conversations/ConversationsSurface";
import { CustomersSurface } from "../wechat/customers/CustomersSurface";
import { DataPlaceholder } from "../wechat/placeholders/DataPlaceholder";
import { MonitorPlaceholder } from "../wechat/placeholders/MonitorPlaceholder";
import { PrivateDomainNav } from "../wechat/shell/PrivateDomainNav";
import { ProductTitlebar } from "../wechat/shell/ProductTitlebar";
import { CollapsedTitlebarActions, RoutePending } from "./chrome";
import { useAppShellRuntime } from "./useAppShellRuntime";

const ScheduledPage = lazy(() =>
  import("../../pages/ScheduledPage").then((module) => ({
    default: module.ScheduledPage,
  })),
);
const PluginPage = lazy(() =>
  import("../plugin-pages/PluginPage").then((module) => ({
    default: module.PluginPage,
  })),
);
const PluginsPage = lazy(() =>
  import("../../pages/PluginsPage").then((module) => ({
    default: module.PluginsPage,
  })),
);
const loadChatSurface = () => import("../../components/ChatSurface");
const ChatSurface = lazy(() =>
  loadChatSurface().then((module) => ({
    default: module.ChatSurface,
  })),
);
const loadWorkPanel = () => import("../../components/workpanel/WorkPanel");
const WorkPanel = lazy(() =>
  loadWorkPanel().then((module) => ({ default: module.WorkPanel })),
);

export function AppShell() {
  const {
    t,
    ready,
    page,
    activeSessionId,
    workPanelOpen,
    searchOpen,
    setSearchOpen,
    sidebarCollapsed,
    sidebarEntering,
    sidebarExiting,
    sidebarWidth,
    sidebarWidthMax,
    handleSidebarWidthChange,
    handleSidebarWidthCommit,
    handleSidebarResizeCollapse,
    toggleSidebar,
    reopenSidebar,
    autoCollapseSidebar,
    appShellRef,
    shellWidth,
    runMenuCommand,
    handleSidebarAnimationEnd,
    presentedWorkPanelOpen,
    workPanelExiting,
    workPanelExitGeneration,
    finishWorkPanelExit,
    togglePresentedWorkPanel,
    workPanelMaximized,
    toggleWorkPanelMaximize,
    backendDown,
    archMismatch,
    setArchMismatch,
    showSplash,
    splash,
    startupPhase,
    startupWaitedMs,
    retryStartup,
    startupRetrying,
    sidebarToggleShortcut,
    workPanelToggleTooltip,
    requestedWorkPanelWidth,
  } = useAppShellRuntime();
  const pluginViewRef = useAppStore((s) => s.pluginViewRef);
  const settingsOpen = useAppStore((s) => s.settingsOpen);
  const setPage = useAppStore((s) => s.setPage);
  const openSettings = useAppStore((s) => s.openSettings);
  // The workstation's on-shift operator: Main owns the session, idle window,
  // and admin window; the runtime only forwards activity and presents the
  // local lock. The gate overlays the shell without unmounting anything below.
  const operator = useWechatOperatorRuntime({ ready });
  const lockOperatorShift = useWechatOperator((s) => s.lock);
  const [toastAnchor, setToastAnchor] = useState<HTMLElement | null>(null);
  useCopyTex();

  // Product pages own the rail and the PI routes own the session sidebar; the
  // two navigation surfaces are alternatives, never mounted together.
  const productPage = isPrivateDomainPage(page);
  // Remember which shell the user last used, so the next launch can reopen
  // the Assistant instead of always dropping a returning agent user back on
  // the product home. This writes only after bootstrap has chosen the landing
  // page, never during the boot frame itself.
  const lastShell = lastShellForPage(page);

  useEffect(() => {
    if (!ready || lastShell === null) return;
    writeLastShell(lastShell);
  }, [ready, lastShell]);

  useEffect(() => {
    void loadChatSurface().catch((error: unknown) => {
      console.error("Failed to preload the chat surface", error);
    });
  }, []);

  useEffect(() => {
    if (!ready || page !== "chat" || !workPanelOpen) return;
    void loadWorkPanel().catch((error: unknown) => {
      console.error("Failed to preload the work panel", error);
    });
  }, [page, ready, workPanelOpen]);

  const pendingWorkPanelWidth = workPanelLayout({
    containerWidth: shellWidth,
    sidebarWidth,
    sidebarCollapsed,
    requestedPanelWidth: requestedWorkPanelWidth,
    maximized: workPanelMaximized,
  }).panelWidth;

  // A boot that never reaches the shell gets a surface it can act on instead of
  // a window that only knows how to wait (issue #831). Rendered as a direct child
  // of the shell so it can layer above the splash and below the window controls.
  const startupRecovery =
    startupPhase === "starting" ? null : (
      <StartupRecovery
        phase={startupPhase}
        waitedMs={startupWaitedMs}
        onRetry={retryStartup}
        retrying={startupRetrying}
        down={backendDown}
      />
    );

  let shell: ReactNode = null;
  if (ready) {
    // Whether the workstation gate covers the shell. The covered body goes
    // inert so covered content cannot take focus or reach assistive tech.
    const gateUp = operatorGateUp(operator.status);
    shell = (
      <>
        <OperatorGateCover
          status={operator.status}
          className={cx(
            "app-chat-shell",
            productPage && "product-surface",
          )}
        >
          {productPage ? (
            <PrivateDomainNav
              page={page}
              onNavigate={(target) => setPage(target)}
              onOpenSettings={openSettings}
              operator={operator.session}
              onSwitchOperator={() => void lockOperatorShift("switch")}
            />
          ) : null}
          {!productPage && (!sidebarCollapsed || sidebarExiting) ? (
            <Sidebar
              className={cx(sidebarEntering && "is-entering", sidebarExiting && "is-exiting")}
              onAnimationEnd={handleSidebarAnimationEnd}
              onToggleSidebar={toggleSidebar}
              onNewTask={() => void runMenuCommand("newTask")}
              sidebarToggleShortcut={sidebarToggleShortcut}
              sidebarWidth={sidebarWidth}
              widthMax={sidebarWidthMax}
              onWidthChange={handleSidebarWidthChange}
              onWidthCommit={handleSidebarWidthCommit}
              onResizeCollapse={handleSidebarResizeCollapse}
            />
          ) : null}

          {workPanelMaximized && (
            /* MainChat is absent; the panel header owns dragging while this
               pass-through row keeps the shell controls available. */
            <div
              className={cx(
                "window-chrome-row",
                !sidebarCollapsed && "sidebar-expanded",
              )}
            >
              {sidebarCollapsed && (
                <CollapsedTitlebarActions
                  onToggleSidebar={toggleSidebar}
                  onNewTask={() => void runMenuCommand("newTask")}
                  sidebarToggleShortcut={sidebarToggleShortcut}
                />
              )}
              {!sidebarCollapsed && (
                <TooltipButton
                  type="button"
                  className="title-nav-btn"
                  tooltip={t("nav.newTask")}
                  ariaLabel={t("nav.newTask")}
                  data-nav="new-task"
                  onClick={() => void runMenuCommand("newTask")}
                >
                  <IconNewSession size={15} />
                </TooltipButton>
              )}
              <div className="window-chrome-drag" aria-hidden />
            </div>
          )}

          {!workPanelMaximized && (
            <section ref={setToastAnchor} className="main-pane">
              {productPage ? (
                <ProductTitlebar page={page} />
              ) : page === "chat" ? (
                <ConversationTopbar
                  sidebarCollapsed={sidebarCollapsed}
                  onToggleSidebar={toggleSidebar}
                  onNewTask={() => void runMenuCommand("newTask")}
                  onOpenSearch={() => setSearchOpen(true)}
                />
              ) : (
                <div
                  className={cx(
                    "main-titlebar",
                    presentedWorkPanelOpen && "work-panel-open",
                  )}
                >
                  {/*
                    The PI routes are More destinations outside the product
                    rail, and macOS hides the sidebar brand, so this route
                    band is the always-visible way back to Conversations.
                  */}
                  <div className="main-titlebar-left no-drag">
                    <TooltipButton
                      type="button"
                      className="titlebar-brand-return"
                      tooltip={t("privateDomain.nav.conversations")}
                      ariaLabel={t("privateDomain.nav.conversations")}
                      data-nav="product-home"
                      onClick={() => setPage("conversations")}
                    >
                      <BrandLogo size={16} />
                    </TooltipButton>
                    {sidebarCollapsed && (
                      <CollapsedTitlebarActions
                        onToggleSidebar={reopenSidebar}
                        onNewTask={() => void runMenuCommand("newTask")}
                        sidebarToggleShortcut={sidebarToggleShortcut}
                      />
                    )}
                  </div>
                </div>
              )}
              <UpdateBanner />

              {backendDown && (
                <div
                  className={`backend-banner no-drag ${backendDown.fatal ? "fatal" : "warn"}`}
                  role="status"
                >
                  <span className="backend-dot" aria-hidden />
                  <span>
                    {backendDown.fatal
                      ? backendDown.message === "GLIBC_UNSUPPORTED"
                        ? t("status.unsupportedGlibc")
                        : backendDown.message === "DB_SCHEMA_TOO_NEW"
                          ? t("status.dbSchemaTooNew", {
                              found: backendDown.schema?.found ?? "?",
                              supported: backendDown.schema?.supported ?? "?",
                            })
                          : t("status.fatal")
                      : t("status.restarting")}
                  </span>
                  {backendDown.fatal && (
                    <button
                      type="button"
                      className="backend-action"
                      onClick={() => void api.openLogs()}
                    >
                      {t("status.openLogs")}
                    </button>
                  )}
                </div>
              )}

              {archMismatch && (
                <div className="backend-banner no-drag warn" role="status">
                  <span className="backend-dot" aria-hidden />
                  <span>
                    {t("status.archMismatch", {
                      buildArch: t(
                        `status.archNames.${archMismatch.platform}.${archMismatch.processArch}`,
                        { defaultValue: archMismatch.processArch },
                      ),
                      machineArch: t(
                        `status.archNames.${archMismatch.platform}.${archMismatch.machineArch}`,
                        { defaultValue: archMismatch.machineArch },
                      ),
                    })}
                  </span>
                  <button
                    type="button"
                    className="backend-action"
                    onClick={() => setArchMismatch(null)}
                  >
                    {t("status.dismissArchMismatch")}
                  </button>
                </div>
              )}

              <Suspense fallback={<RoutePending />}>
                {page === "scheduled" ? (
                  <div className="route-surface route-page">
                    <ScheduledPage />
                  </div>
                ) : page === "plugins" ? (
                  <div className="route-surface route-page">
                    <PluginsPage />
                  </div>
                ) : page === "pluginView" ? (
                  <div className="route-surface route-page">
                    <PluginPage viewRef={pluginViewRef} searchOpen={searchOpen} />
                  </div>
                ) : productPage ? (
                  page === "conversations" ? (
                    <ConversationsSurface settingsOpen={settingsOpen} />
                  ) : page === "monitor" ? (
                    <MonitorPlaceholder />
                  ) : page === "customers" ? (
                    <CustomersSurface settingsOpen={settingsOpen} />
                  ) : (
                    <DataPlaceholder />
                  )
                ) : (
                  <ChatSurface visible={page === "chat"} />
                )}
              </Suspense>
            </section>
          )}

          {(presentedWorkPanelOpen || workPanelExiting) && (
            <Suspense
              fallback={
                <aside
                  className="work-panel work-panel-pending"
                  role="status"
                  aria-label={t("app.loadingView")}
                  style={
                    {
                      "--work-panel-width": `${pendingWorkPanelWidth}px`,
                    } as CSSProperties
                  }
                >
                  <span className="route-pending-indicator" aria-hidden />
                </aside>
              }
            >
              <WorkPanel
                panelBlocked={searchOpen}
                exiting={workPanelExiting}
                onExitAnimationEnd={() =>
                  finishWorkPanelExit(workPanelExitGeneration.current)
                }
                containerWidth={shellWidth}
                sidebarWidth={sidebarWidth}
                sidebarCollapsed={sidebarCollapsed}
                sidebarExiting={sidebarExiting}
                onAutoCollapseSidebar={autoCollapseSidebar}
                maximized={workPanelMaximized}
                onToggleMaximize={toggleWorkPanelMaximize}
              />
            </Suspense>
          )}

          {/*
            The work panel is chat chrome: product pages hide the toggle while
            it is closed, and keep it only while an already-open panel still
            needs its close control.
          */}
          {(!productPage || presentedWorkPanelOpen || workPanelExiting) && (
            <TooltipButton
              type="button"
              className="app-work-panel-toggle no-drag"
              tooltip={workPanelToggleTooltip}
              ariaLabel={workPanelToggleTooltip}
              aria-pressed={workPanelOpen || presentedWorkPanelOpen}
              disabled={!activeSessionId && !presentedWorkPanelOpen && !workPanelExiting}
              onClick={togglePresentedWorkPanel}
            >
              <span className="app-work-panel-toggle-icon" aria-hidden>
                <IconPanel size={15} />
                <IconPanelOpen size={15} />
              </span>
            </TooltipButton>
          )}
          <LiveVoiceStatusHost />
        </OperatorGateCover>
        <AppOverlayHost active={!showSplash} />
        {gateUp ? <OperatorGate /> : null}
        <SearchDialog open={searchOpen} inert={gateUp} onClose={() => setSearchOpen(false)} />
        <ToastHost anchorElement={toastAnchor} />
        <PluginRendererHost />
        <ExtensionPromptHost />
      </>
    );
  }

  return (
    <div
      ref={appShellRef}
      className={cx(
        "app-shell",
        !ready && "app-shell-boot",
        sidebarCollapsed && "sidebar-collapsed",
        workPanelMaximized && "work-panel-maximized",
        showSplash && "is-booting",
      )}
      style={{ "--ds-sidebar-width": `${sidebarWidth}px` } as CSSProperties}
    >
      <div className="app-scenic-backdrop" aria-hidden />
      {shell}
      {/* Outside pane stacking; skip splash so the band cannot cover boot chrome. */}
      {/* `showSplash` stays true for as long as the shell is not ready, so a
          bare `!showSplash` test would leave the recovery surface without any
          window controls — the only ones a frameless Windows/Linux window has.
          The controls therefore follow the boot surface that is actually up. */}
      {(ready && !showSplash) || startupPhase !== "starting" ? (
        <WindowControls />
      ) : null}
      <ProjectCreateDialog />
      <LifecycleConfirmationDialog />
      {splash}
      {startupRecovery}
    </div>
  );
}
