import { useTranslation } from "react-i18next";
import { IconRefresh } from "../../components/icons";
import { SettingsCard } from "../settings/primitives";
import { useWechatConnectionFlow } from "./use-wechat-connection-flow";
import { WechatActionErrorNotice } from "./WechatActionErrorNotice";
import { WechatConnectionCard } from "./WechatConnectionCard";

/**
 * Settings -> WeChat.
 *
 * A thin container: the shared `useWechatConnectionFlow` hook owns the flow
 * lifecycle and `wechat-connection-flow` owns the async workflow and the state
 * transitions, and the card below renders one snapshot. Main's native consent
 * dialog stays authoritative; the card checkbox is only a review affordance.
 * No key value, key-ring content, image-key content, or renderer-supplied path
 * crosses this boundary.
 */
export function WechatSettingsPage() {
  const { t } = useTranslation();
  const { flow, state } = useWechatConnectionFlow();

  const busy = state.busy !== null;

  const disconnect = () => {
    if (!window.confirm(t("wechat.connection.disconnectConfirm"))) return;
    void flow.disconnect();
  };

  const actionErrorNotice =
    state.actionError === null ? null : (
      <WechatActionErrorNotice
        actionError={state.actionError}
        busy={busy}
        onRetry={() => void flow.refresh()}
      />
    );

  if (state.status === null) {
    return (
      <div className="settings-stack wechat-settings" aria-busy={state.loading || undefined}>
        {actionErrorNotice ?? (
          <SettingsCard title={t("wechat.connection.title")}>
            <div className="settings-config-sync-refresh" role="status">
              <IconRefresh size={14} />
              {t("common.loading")}
            </div>
          </SettingsCard>
        )}
      </div>
    );
  }

  return (
    <div className="settings-stack wechat-settings">
      {actionErrorNotice}
      <WechatConnectionCard
        status={state.status}
        staged={state.staged}
        acquisition={state.acquisition}
        consentChecked={state.consentChecked}
        onConsentChange={flow.setConsent}
        busy={busy}
        replacing={state.replacing}
        onChooseRoot={() => void flow.chooseRoot()}
        onImportKeyRing={() => void flow.importKeyRing()}
        onImportImageKeys={() => void flow.importImageKeys()}
        onAcquireKeys={() => void flow.acquireKeys()}
        onConnect={() => void flow.connect()}
        onCancel={() => void flow.cancel()}
        onDisconnect={disconnect}
        onReplaceKeys={() => void flow.replace()}
        onRefresh={() => void flow.refresh()}
        onRetry={() => void flow.refresh()}
      />
    </div>
  );
}
