import { useTranslation } from "react-i18next";
import type { WechatConnectionStatus } from "@pi-desktop/shared";
import { WechatActionErrorNotice } from "../WechatActionErrorNotice";
import { useWechatConnectionFlow } from "../use-wechat-connection-flow";
import type { WechatConnectionFlowState } from "../wechat-connection-flow";
import { ConversationsOnboarding } from "./ConversationsOnboarding";
import { ConversationsWorkbench } from "./ConversationsWorkbench";
import { useSettingsCloseRefresh } from "./use-settings-close-refresh";

/**
 * Which body the Conversations surface shows for one flow snapshot.
 *
 * A pure selector so the branch is testable without the preload bridge: the
 * first status read and any refresh own the frame, an unconfigured account
 * (including a failed first connect) gets the onboarding, and a configured one
 * gets the conversations workbench.
 */
export type ConversationsSurfaceView = "loading" | "onboarding" | "ready";

export function conversationsSurfaceView(
  state: WechatConnectionFlowState,
): ConversationsSurfaceView {
  if (state.status === null || state.loading) return "loading";
  return state.status.configured ? "ready" : "onboarding";
}

/**
 * Stable identity of one WeChat connection for the workbench's mount lifetime.
 *
 * A Settings reconnect or key replacement changes the consent moment or the
 * key-ring version; keying the workbench on them remounts it, so the sessions
 * reload instead of the previous connection's threads staying on screen.
 */
export function conversationsConnectionKey(status: WechatConnectionStatus): string {
  return `${status.consentedAt ?? ""}:${status.keyRingVersion ?? 0}`;
}

export type ConversationsSurfaceProps = {
  /** Whether the Settings overlay currently covers this surface. */
  settingsOpen?: boolean;
};

/**
 * The Conversations product page: onboarding until an account is configured,
 * then the two-pane workbench. It owns the connection-flow hook; the shell only
 * routes to it and reports whether the Settings overlay is up, because that
 * overlay keeps this surface mounted while Settings -> WeChat changes the
 * connection. Closing it re-reads the snapshot, and a changed connection
 * identity remounts the workbench so its data is never stale.
 */
export function ConversationsSurface({ settingsOpen = false }: ConversationsSurfaceProps) {
  const { t } = useTranslation();
  const { flow, state } = useWechatConnectionFlow();
  useSettingsCloseRefresh(flow, settingsOpen);
  const view = conversationsSurfaceView(state);
  const status = state.status;

  if (view === "loading") {
    return (
      <div className="conversations-surface">
        {state.actionError !== null && !state.loading ? (
          // The first status read failed: keep the stable code and Retry in
          // place instead of a loading frame that never resolves.
          <div className="conversations-onboarding">
            <WechatActionErrorNotice
              actionError={state.actionError}
              busy={state.busy !== null}
              onRetry={() => void flow.refresh()}
            />
          </div>
        ) : (
          <div className="private-domain-loading" role="status">
            {t("common.loading")}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="conversations-surface">
      {view === "onboarding" || status === null ? (
        <ConversationsOnboarding state={state} flow={flow} />
      ) : (
        <ConversationsWorkbench
          key={conversationsConnectionKey(status)}
          connectionKey={conversationsConnectionKey(status)}
        />
      )}
    </div>
  );
}
