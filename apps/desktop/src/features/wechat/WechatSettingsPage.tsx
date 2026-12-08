import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { AppSettings, ProviderPublic } from "@pi-desktop/shared";
import { IconRefresh } from "../../components/icons";
import { api } from "../../lib/api";
import { SettingsCard, SettingsRow } from "../settings/primitives";
import { WechatIssueSettings } from "../settings/wechat-issues/WechatIssueSettings";
import { useWechatConnectionFlow } from "./use-wechat-connection-flow";
import { WechatActionErrorNotice } from "./WechatActionErrorNotice";
import { Button, Input, SettingsToggle } from "../../components/ui";
import { WechatConnectionCard } from "./WechatConnectionCard";
import { WechatSettingsGateView } from "./WechatSettingsGate";
import { useWechatOperator } from "../operators/use-wechat-operator";
import { useWechatRoots } from "./use-wechat-roots";

/**
 * Settings -> WeChat.
 *
 * A thin container: the shared `useWechatConnectionFlow` hook owns the flow
 * lifecycle and `wechat-connection-flow` owns the async workflow and the state
 * transitions, and the card below renders one snapshot. Main's native consent
 * dialog stays authoritative; the card checkbox is only a review affordance.
 * No key value, key-ring content, image-key content, or renderer-supplied path
 * crosses this boundary.
 *
 * Below the connection card, Smart issues renders from the app settings
 * snapshot. Its model options come from the same provider catalog the
 * Computer-use settings resolve (enabled providers only), so a stopped
 * provider never offers itself for analysis.
 */
export function WechatSettingsPage({
  settings,
  saveSettings,
}: {
  settings: AppSettings;
  saveSettings: (patch: Partial<AppSettings>) => Promise<void>;
}) {
  const { t } = useTranslation();
  const session = useWechatOperator((store) => store.session);
  const busy = useWechatOperator((store) => store.busy);
  const error = useWechatOperator((store) => store.error);
  const adminUnlock = useWechatOperator((store) => store.adminUnlock);
  const adminUnlocked = session?.role === "admin" && session.adminUnlocked === true;
  if (!adminUnlocked) {
    return (
      <WechatSettingsGateView
        isAdmin={session?.role === "admin"}
        busy={busy}
        error={error}
        onUnlock={(pin) => void adminUnlock(pin)}
      />
    );
  }
  return <WechatSettingsContent settings={settings} saveSettings={saveSettings} />;
}

function WechatSettingsContent({
  settings,
  saveSettings,
}: {
  settings: AppSettings;
  saveSettings: (patch: Partial<AppSettings>) => Promise<void>;
}) {
  const { t } = useTranslation();
  const { flow, state } = useWechatConnectionFlow();
  const roots = useWechatRoots();
  const [providers, setProviders] = useState<ProviderPublic[]>([]);
  const [catalogError, setCatalogError] = useState(false);
  const [catalogAttempt, setCatalogAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setCatalogError(false);
    void api
      .listProviders()
      .then((result) => {
        if (!cancelled) setProviders(result.providers.filter((provider) => provider.enabled));
      })
      .catch(() => {
        if (cancelled) return;
        setProviders([]);
        setCatalogError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [catalogAttempt]);

  const retryCatalog = () => setCatalogAttempt((attempt) => attempt + 1);

  const modelOptions = useMemo(() => {
    const options = [{ id: "", label: t("wechat.issuesSettings.chooseModel") }];
    for (const provider of providers) {
      for (const model of provider.models ?? []) {
        options.push({ id: `${provider.id}:${model.id}`, label: `${provider.name} · ${model.id}` });
      }
    }
    return options;
  }, [providers, t]);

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

  const sendSettings = (
    <SettingsCard title={t("wechat.sendSettings.title")}>
      <SettingsRow
        title={t("wechat.sendSettings.enable")}
        description={t("wechat.sendSettings.enableHint")}
      >
        <SettingsToggle
          checked={settings.wechatSendEnabled === true}
          label={t("wechat.sendSettings.enable")}
          onChange={() =>
            void saveSettings({
              wechatSendEnabled: settings.wechatSendEnabled !== true,
            })
          }
        />
      </SettingsRow>
      <SettingsRow
        title={t("wechat.sendSettings.pause")}
        description={t("wechat.sendSettings.pauseHint")}
      >
        <SettingsToggle
          checked={settings.wechatSendPaused === true}
          label={t("wechat.sendSettings.pause")}
          onChange={() =>
            void saveSettings({
              wechatSendPaused: settings.wechatSendPaused !== true,
            })
          }
        />
      </SettingsRow>
      <SettingsRow title={t("wechat.sendSettings.dailyLimit")}>
        <Input
          type="number"
          min={1}
          inputMode="numeric"
          aria-label={t("wechat.sendSettings.dailyLimit")}
          defaultValue={settings.wechatSendDailyLimit ?? 200}
          onBlur={(event) => {
            const value = Number(event.target.value);
            void saveSettings({ wechatSendDailyLimit: Number.isFinite(value) && value > 0 ? Math.floor(value) : undefined });
          }}
        />
      </SettingsRow>
      <SettingsRow title={t("wechat.sendSettings.burstMax")}>
        <Input
          type="number"
          min={1}
          inputMode="numeric"
          aria-label={t("wechat.sendSettings.burstMax")}
          defaultValue={settings.wechatSendBurstMax ?? 3}
          onBlur={(event) => {
            const value = Number(event.target.value);
            void saveSettings({ wechatSendBurstMax: Number.isFinite(value) && value > 0 ? Math.floor(value) : undefined });
          }}
        />
      </SettingsRow>
      <SettingsRow title={t("wechat.sendSettings.dupMax")}>
        <Input
          type="number"
          min={1}
          inputMode="numeric"
          aria-label={t("wechat.sendSettings.dupMax")}
          defaultValue={settings.wechatSendDupMax ?? 20}
          onBlur={(event) => {
            const value = Number(event.target.value);
            void saveSettings({ wechatSendDupMax: Number.isFinite(value) && value > 0 ? Math.floor(value) : undefined });
          }}
        />
      </SettingsRow>
      <SettingsRow title={t("wechat.sendSettings.breakerReset")}>
        <Button
          variant="secondary"
          onClick={() => void saveSettings({ wechatSendBreakerResetAt: Date.now() })}
        >
          {t("wechat.sendSettings.breakerResetAction")}
        </Button>
      </SettingsRow>
    </SettingsCard>
  );

  const issueSettings = (
    <>
      {sendSettings}
      <WechatIssueSettings
      settings={settings}
      modelOptions={modelOptions}
      saveSettings={saveSettings}
      catalogError={catalogError}
        onRetryCatalog={retryCatalog}
      />
    </>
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
        {issueSettings}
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
        onDisconnect={disconnect}
        onReplaceKeys={() => void flow.replace()}
        onRefresh={() => void flow.refresh()}
        onRetry={() => void flow.refresh()}
      />
      {issueSettings}
    </div>
  );
}
