import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/ui";
import { IconRefresh, IconTriangleAlert } from "../../components/icons";
import { SettingsCard } from "../settings/primitives";
import { WechatConnectionCard } from "./WechatConnectionCard";
import { wechatApi, wechatErrorCopyKey } from "./wechat-api";
import { createWechatConnectionFlow } from "./wechat-connection-flow";

/**
 * Settings -> WeChat.
 *
 * A thin container: `wechat-connection-flow` owns the async workflow and the
 * state transitions, and the card below renders one snapshot. Main's native
 * consent dialog stays authoritative; the card checkbox is only a review
 * affordance. No key value, key-ring content, image-key content, or
 * renderer-supplied path crosses this boundary.
 */
export function WechatSettingsPage() {
  const { t } = useTranslation();
  const flow = useMemo(() => createWechatConnectionFlow(wechatApi), []);
  const state = useSyncExternalStore(flow.subscribe, flow.getState, flow.getState);

  useEffect(() => {
    void flow.load();
    return () => {
      // Leaving Settings while a candidate verifies or a selection is staged
      // must not leave it behind; the release is best-effort and never blocks
      // unmount, and dispose drops any late answer.
      flow.discardStaged();
      flow.dispose();
    };
  }, [flow]);

  const busy = state.busy !== null;

  const disconnect = () => {
    if (!window.confirm(t("wechat.connection.disconnectConfirm"))) return;
    void flow.disconnect();
  };

  const actionErrorNotice =
    state.actionError === null ? null : (
      <div className="settings-config-sync-alert" role="alert">
        <IconTriangleAlert aria-hidden className="settings-config-sync-alert-icon" size={16} />
        <div className="settings-config-sync-alert-copy">
          <p className="settings-config-sync-alert-title">{t("wechat.error.title")}</p>
          <p className="settings-config-sync-alert-text">
            {t(wechatErrorCopyKey(state.actionError))} <code>{state.actionError}</code>
          </p>
          <div className="settings-config-sync-actions">
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => void flow.refresh()}>
              <IconRefresh size={14} />
              {t("wechat.error.retry")}
            </Button>
          </div>
        </div>
      </div>
    );

  if (state.status === null) {
    return (
      <div className="settings-stack" aria-busy={state.loading || undefined}>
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
    <div className="settings-stack">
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
