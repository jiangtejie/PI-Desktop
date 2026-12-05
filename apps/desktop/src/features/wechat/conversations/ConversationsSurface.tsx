import { useTranslation } from "react-i18next";
import { WechatActionErrorNotice } from "../WechatActionErrorNotice";
import { useWechatConnectionFlow } from "../use-wechat-connection-flow";
import type { WechatConnectionFlowState } from "../wechat-connection-flow";
import { ConversationsOnboarding } from "./ConversationsOnboarding";
import { ConversationsReadyPlaceholder } from "./ConversationsReadyPlaceholder";
import { useSettingsCloseRefresh } from "./use-settings-close-refresh";

/**
 * Which body the Conversations surface shows for one flow snapshot.
 *
 * A pure selector so the branch is testable without the preload bridge: the
 * first status read and any refresh own the frame, an unconfigured account
 * (including a failed first connect) gets the onboarding, and a configured one
 * gets whatever P1-B-2 replaces the placeholder with.
 */
export type ConversationsSurfaceView = "loading" | "onboarding" | "ready";

export function conversationsSurfaceView(
  state: WechatConnectionFlowState,
): ConversationsSurfaceView {
  if (state.status === null || state.loading) return "loading";
  return state.status.configured ? "ready" : "onboarding";
}

export type ConversationsSurfaceProps = {
  /** Whether the Settings overlay currently covers this surface. */
  settingsOpen?: boolean;
};

/**
 * The Conversations product page (P1-B-1 scope: onboarding and the connected
 * placeholder). It owns the connection-flow hook; the shell only routes to it
 * and reports whether the Settings overlay is up, because that overlay keeps
 * this surface mounted while Settings -> WeChat changes the connection.
 */
export function ConversationsSurface({ settingsOpen = false }: ConversationsSurfaceProps) {
  const { t } = useTranslation();
  const { flow, state } = useWechatConnectionFlow();
  useSettingsCloseRefresh(flow, settingsOpen);
  const view = conversationsSurfaceView(state);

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
      {view === "onboarding" ? (
        <ConversationsOnboarding state={state} flow={flow} />
      ) : (
        <ConversationsReadyPlaceholder />
      )}
    </div>
  );
}
