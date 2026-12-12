import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  AppSettings,
  ProviderPublic,
  WechatDataDiagnostics,
} from "@pi-desktop/shared";
import { WECHAT_SEND_POLICY_DEFAULTS } from "@pi-desktop/shared";
import { IconRefresh } from "../../components/icons";
import { api } from "../../lib/api";
import { SettingsCard, SettingsRow } from "../settings/primitives";
import { WechatIssueSettings } from "../settings/wechat-issues/WechatIssueSettings";
import { useWechatConnectionFlow } from "./use-wechat-connection-flow";
import { WechatActionErrorNotice } from "./WechatActionErrorNotice";
import { Button, Input, SettingsToggle } from "../../components/ui";
import { WechatConnectionCard } from "./WechatConnectionCard";
import { WechatDiagnosticsCard } from "./WechatDiagnosticsCard";
import { readWechatDataDiagnostics } from "./wechat-diagnostics-api";
import { WechatSettingsGateView } from "./WechatSettingsGate";
import { useWechatOperator } from "../operators/use-wechat-operator";
import { useWechatRoots } from "./use-wechat-roots";
import { useAppStore } from "../../stores/app-store";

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

/**
 * Parse one typed guard limit, or null when it is not a usable number.
 * Empty and non-numeric drafts revert instead of writing NaN; fractions floor
 * and anything below one clamps up, matching what the guard evaluates.
 */
function clampSendLimit(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return null;
  return Math.max(1, Math.floor(parsed));
}

/**
 * One numeric guard limit. The row keeps a draft and commits on blur or Enter,
 * so half-typed input never reaches the settings write, and a failed save
 * restores the stored value.
 */
function SendLimitRow({
  title,
  description,
  value,
  fallback,
  onSave,
}: {
  title: string;
  description: string;
  value: number | undefined;
  fallback: number;
  onSave: (next: number) => Promise<void>;
}) {
  const current = value ?? fallback;
  const [draft, setDraft] = useState(String(current));

  useEffect(() => {
    setDraft(String(current));
  }, [current]);

  const commit = () => {
    const next = clampSendLimit(draft);
    if (next === null) {
      setDraft(String(current));
      return;
    }
    setDraft(String(next));
    if (next === current) return;
    void onSave(next).catch(() => setDraft(String(current)));
  };

  return (
    <SettingsRow title={title} description={description}>
      <div className="settings-number-control">
        <Input
          type="number"
          min={1}
          step={1}
          inputMode="numeric"
          aria-label={title}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              event.currentTarget.blur();
            }
          }}
        />
      </div>
    </SettingsRow>
  );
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
  const showToast = useAppStore((store) => store.showToast);
  const appVersion = useAppStore((store) => store.version?.version);
  const [providers, setProviders] = useState<ProviderPublic[]>([]);
  const [catalogError, setCatalogError] = useState(false);
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const [dataChecks, setDataChecks] = useState<WechatDataDiagnostics | null>(
    null,
  );
  const [diagnosticsBusy, setDiagnosticsBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setDiagnosticsBusy(true);
    void readWechatDataDiagnostics()
      .then((checks) => {
        if (!cancelled) setDataChecks(checks);
      })
      .catch(() => {
        if (!cancelled) setDataChecks(null);
      })
      .finally(() => {
        if (!cancelled) setDiagnosticsBusy(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const refreshDiagnostics = () => {
    setDiagnosticsBusy(true);
    void readWechatDataDiagnostics()
      .then((checks) => setDataChecks(checks))
      .catch(() => setDataChecks(null))
      .finally(() => setDiagnosticsBusy(false));
  };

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

  const saveSendLimit = async (patch: Partial<AppSettings>) => {
    try {
      await saveSettings(patch);
    } catch (error) {
      showToast(t("wechat.sendSettings.saveError"), { variant: "error" });
      throw error;
    }
  };

  const resetBreaker = () => {
    void saveSendLimit({ wechatSendBreakerResetAt: Date.now() })
      .then(() =>
        showToast(t("wechat.sendSettings.breakerResetDone"), { variant: "success" }),
      )
      .catch(() => undefined);
  };

  const sendSettings = (
    <>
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
      </SettingsCard>
      <SettingsCard title={t("wechat.sendSettings.guardTitle")}>
        <SendLimitRow
          title={t("wechat.sendSettings.dailyLimit")}
          description={t("wechat.sendSettings.dailyLimitHint")}
          value={settings.wechatSendDailyLimit}
          fallback={WECHAT_SEND_POLICY_DEFAULTS.dailyLimit}
          onSave={(next) => saveSendLimit({ wechatSendDailyLimit: next })}
        />
        <SendLimitRow
          title={t("wechat.sendSettings.burstMax")}
          description={t("wechat.sendSettings.burstMaxHint")}
          value={settings.wechatSendBurstMax}
          fallback={WECHAT_SEND_POLICY_DEFAULTS.burstMax}
          onSave={(next) => saveSendLimit({ wechatSendBurstMax: next })}
        />
        <SendLimitRow
          title={t("wechat.sendSettings.dupMax")}
          description={t("wechat.sendSettings.dupMaxHint")}
          value={settings.wechatSendDupMax}
          fallback={WECHAT_SEND_POLICY_DEFAULTS.duplicateMax}
          onSave={(next) => saveSendLimit({ wechatSendDupMax: next })}
        />
        <SettingsRow
          title={t("wechat.sendSettings.breakerReset")}
          description={t("wechat.sendSettings.breakerResetHint")}
        >
          <Button variant="secondary" onClick={resetBreaker}>
            {t("wechat.sendSettings.breakerResetAction")}
          </Button>
        </SettingsRow>
      </SettingsCard>
    </>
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
      <WechatDiagnosticsCard
        status={state.status}
        appVersion={appVersion}
        busy={busy || diagnosticsBusy}
        dataChecks={dataChecks}
        onRefresh={() => {
          void flow.refresh();
          refreshDiagnostics();
        }}
      />
      {issueSettings}
    </div>
  );
}
