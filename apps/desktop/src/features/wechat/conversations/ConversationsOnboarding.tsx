import { useTranslation } from "react-i18next";
import { WechatActionErrorNotice } from "../WechatActionErrorNotice";
import { WechatConnectionCard } from "../WechatConnectionCard";
import { useWechatRoots } from "../use-wechat-roots";
import type {
  WechatConnectionFlow,
  WechatConnectionFlowState,
} from "../wechat-connection-flow";

export type ConversationsOnboardingProps = {
  state: WechatConnectionFlowState;
  flow: WechatConnectionFlow;
};

/**
 * First-run connection flow inside Conversations.
 *
 * The product opens here, so the welcome copy and the shared connection card
 * are one surface: `wechat-connection-flow` owns every transition and this
 * component only renders the current snapshot and forwards user intent. A
 * failed action keeps its stable code and Retry above the card, exactly as the
 * Settings -> WeChat page does.
 */
export function ConversationsOnboarding({ state, flow }: ConversationsOnboardingProps) {
  const { t } = useTranslation();
  const roots = useWechatRoots();
  if (state.status === null) {
    return (
      <div className="conversations-onboarding">
        <div className="private-domain-loading" role="status">
          {t("common.loading")}
        </div>
      </div>
    );
  }
  return (
    <div className="conversations-onboarding">
      <header className="conversations-onboarding-intro">
        <h1>{t("privateDomain.onboarding.title")}</h1>
        <p>{t("privateDomain.onboarding.body")}</p>
      </header>
      {state.actionError === null ? null : (
        <WechatActionErrorNotice
          actionError={state.actionError}
          busy={state.busy !== null}
          onRetry={() => void flow.refresh()}
        />
      )}
      <WechatConnectionCard
        status={state.status}
        staged={state.staged}
        acquisition={state.acquisition}
        consentChecked={state.consentChecked}
        onConsentChange={flow.setConsent}
        busy={state.busy !== null}
        acquiring={state.busy === "acquireKeys"}
        replacing={state.replacing}
        rootOptions={roots.roots}
        onSelectRoot={(rootId) => void flow.selectRoot(rootId)}
        onChooseRoot={() => void flow.chooseRoot()}
        onImportKeyRing={() => void flow.importKeyRing()}
        onImportImageKeys={() => void flow.importImageKeys()}
        onAcquireKeys={() => void flow.acquireKeys()}
        onConnect={() => void flow.connect()}
        onCancel={() => void flow.cancel()}
        onDisconnect={() => void flow.disconnect()}
        onReplaceKeys={() => void flow.replace()}
        onRefresh={() => void flow.refresh()}
        onRetry={() => void flow.refresh()}
      />
    </div>
  );
}
