import { useTranslation } from "react-i18next";
import type {
  WechatConnectionState,
  WechatConnectionStatus,
  WechatKeyAcquisitionMeta,
  WechatKeyCoverage,
  WechatRootOption,
} from "@pi-desktop/shared";
import { Badge, Button, Checkbox, Select } from "../../components/ui";
import { IconRefresh, IconTriangleAlert } from "../../components/icons";
import { SettingsCard, SettingsRow } from "../settings/primitives";
import {
  EMPTY_WECHAT_STAGED,
  wechatErrorCopyKey,
  type WechatStagedSelection,
} from "./wechat-api";

/**
 * The WeChat connection card.
 *
 * Presentational on purpose: it renders one `WechatConnectionStatus` and calls
 * the optional action callbacks it is given. `WechatSettingsPage` owns the IPC
 * workflow, the staged selection, and the consent checkbox; the card never
 * talks to the preload bridge and never receives key material. Every string,
 * including labels and hints, comes from the same `wechat.*` catalog keys the
 * Main native dialogs resolve.
 */
export type WechatConnectionCardProps = {
  status: WechatConnectionStatus;
  /** What Main currently holds in memory for the next connect. */
  staged?: WechatStagedSelection;
  /** Metadata from a successful in-app key scan; never key material. */
  acquisition?: WechatKeyAcquisitionMeta | null;
  /** Presentation-only consent review; Main's native dialog is authoritative. */
  consentChecked?: boolean;
  onConsentChange?: (checked: boolean) => void;
  busy?: boolean;
  /** The in-app key scan is running; show its indeterminate progress. */
  acquiring?: boolean;
  /** The page is staging a replacement while the live connection stays up. */
  replacing?: boolean;
  /** Discovered account folders under the default xwechat_files root. */
  rootOptions?: WechatRootOption[];
  onSelectRoot?: (rootId: string) => void;
  onChooseRoot?: () => void;
  onImportKeyRing?: () => void;
  onImportImageKeys?: () => void;
  onAcquireKeys?: () => void;
  onConnect?: () => void;
  onCancel?: () => void;
  onDisconnect?: () => void;
  onReplaceKeys?: () => void;
  onRefresh?: () => void;
  onRetry?: () => void;
};

const NOOP = () => undefined;

const STATE_LABEL_KEY: Record<WechatConnectionState, string> = {
  disconnected: "wechat.status.disconnected",
  verifying: "wechat.status.verifying",
  connected: "wechat.status.connected",
  error: "wechat.status.error",
};

const STATE_TONE: Record<
  WechatConnectionState,
  "neutral" | "success" | "warning" | "error"
> = {
  disconnected: "neutral",
  verifying: "warning",
  connected: "success",
  error: "error",
};

/** Literal keys (not a template) so the catalog scan can prove they exist. */

export function WechatConnectionCard({
  status,
  staged = EMPTY_WECHAT_STAGED,
  acquisition = null,
  consentChecked = false,
  onConsentChange,
  busy = false,
  acquiring = false,
  replacing = false,
  rootOptions = [],
  onSelectRoot,
  onChooseRoot,
  onImportKeyRing,
  onImportImageKeys,
  onAcquireKeys,
  onConnect,
  onCancel,
  onDisconnect,
  onReplaceKeys,
  onRefresh,
  onRetry,
}: WechatConnectionCardProps) {
  const { t } = useTranslation();
  const unsupported = status.platformSupported === false;
  const disabled = busy || unsupported;
  const verifying = status.state === "verifying";
  const failed = status.state === "error";
  const staging = replacing || !status.configured;
  const showDetails = !unsupported && status.configured && !staging;
  const showStaging = staging;
  const coverage: WechatKeyCoverage | undefined = status.coverage;
  const connectReady =
    staged.root !== null && staged.keyRing !== null && consentChecked;

  const layerLabel = (value: WechatKeyCoverage["layer"]): string => {
    if (value === "passphrase") return t("wechat.connection.layerPassphrase");
    if (value === "db-keys") return t("wechat.connection.layerDbKeys");
    return t("wechat.connection.layerNone");
  };

  return (
    <div className="settings-stack" aria-busy={busy || undefined}>
      <SettingsCard title={t("wechat.connection.title")}>
        <SettingsRow
          title={t("wechat.connection.state")}
          description={t("wechat.connection.stateDescription")}
        >
          <Badge tone={unsupported ? "warning" : STATE_TONE[status.state]}>
            {t(unsupported ? "wechat.status.unsupported" : STATE_LABEL_KEY[status.state])}
          </Badge>
        </SettingsRow>

        {unsupported ? (
          <p className="settings-config-sync-note" role="status">
            {t("wechat.unsupported.detail")}
          </p>
        ) : null}

        {failed && status.errorCode ? (
          <div className="settings-config-sync-alert" role="alert">
            <IconTriangleAlert aria-hidden className="settings-config-sync-alert-icon" size={16} />
            <div className="settings-config-sync-alert-copy">
              <p className="settings-config-sync-alert-title">{t("wechat.error.title")}</p>
              <p className="settings-config-sync-alert-text">
                {t(wechatErrorCopyKey(status.errorCode))} <code>{status.errorCode}</code>
              </p>
              <div className="settings-config-sync-actions">
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={disabled}
                  onClick={onRetry ?? onRefresh ?? NOOP}
                >
                  <IconRefresh size={14} />
                  {t("wechat.error.retry")}
                </Button>
              </div>
            </div>
          </div>
        ) : null}

        {showDetails ? (
          <>
            <SettingsRow title={t("wechat.connection.dataRoot")} detail={status.dataRoot}>
              <Button
                variant="secondary"
                disabled={disabled}
                onClick={onReplaceKeys ?? NOOP}
              >
                {t("wechat.connection.changeRoot")}
              </Button>
            </SettingsRow>

            {coverage ? (
              <SettingsRow
                title={t("wechat.connection.coverage")}
                detail={t("wechat.connection.coverageValue", {
                  matched: coverage.matched,
                  total: coverage.total,
                })}
              >
                <Badge tone={coverage.ok && !coverage.partial ? "success" : "warning"}>
                  {layerLabel(coverage.layer)}
                </Badge>
              </SettingsRow>
            ) : null}

            <SettingsRow title={t("wechat.connection.imageKeyStatus")}>
              <Badge tone={status.hasImageKeys ? "success" : "neutral"}>
                {t(
                  status.hasImageKeys
                    ? "wechat.connection.imageKeysImported"
                    : "wechat.connection.imageKeysMissing",
                )}
              </Badge>
            </SettingsRow>

            {coverage && (!coverage.ok || coverage.partial) ? (
              <p className="settings-config-sync-note">{t("wechat.connection.coverageWarning")}</p>
            ) : null}

            {status.secretBackend === "file_fallback" ? (
              <p className="settings-config-sync-note">{t("wechat.connection.fileFallbackWarning")}</p>
            ) : null}

            {verifying ? (
              <p className="settings-config-sync-note" role="status">
                {t("wechat.connection.verifyingDetail")}
              </p>
            ) : null}

            <div className="settings-config-sync-actions settings-config-sync-form-actions">
              {verifying ? (
                // Verification is exactly when Cancel must stay reachable:
                // busy disables the other actions, not this escape hatch.
                <Button variant="secondary" disabled={unsupported} onClick={onCancel ?? NOOP}>
                  {t("wechat.connection.cancel")}
                </Button>
              ) : (
                <>
                  <Button variant="secondary" disabled={disabled} onClick={onRefresh ?? NOOP}>
                    <IconRefresh size={14} />
                    {t("wechat.connection.refresh")}
                  </Button>
                  <Button variant="secondary" disabled={disabled} onClick={onReplaceKeys ?? NOOP}>
                    {t("wechat.connection.replaceKeys")}
                  </Button>
                  <Button variant="ghost" disabled={disabled} onClick={onDisconnect ?? NOOP}>
                    {t("wechat.connection.disconnect")}
                  </Button>
                </>
              )}
            </div>
          </>
        ) : null}

        {showStaging ? (
          <>
            {replacing && status.configured ? (
              <p className="settings-config-sync-note" role="status">
                {t("wechat.connection.replaceKeptLive")}
              </p>
            ) : null}
            {rootOptions.length > 0 ? (
              <SettingsRow title={t("wechat.connection.discoveredAccount")}>
                <Select
                  className="wechat-root-select"
                  aria-label={t("wechat.connection.chooseAccount")}
                  disabled={disabled}
                  value={
                    rootOptions.find((root) => root.path === staged.root)?.id ?? ""
                  }
                  onChange={(event) => {
                    const rootId = event.target.value;
                    if (rootId) onSelectRoot?.(rootId);
                  }}
                >
                  <option value="">{t("wechat.connection.chooseAccount")}</option>
                  {rootOptions.map((root) => (
                    <option key={root.id} value={root.id}>
                      {root.label}
                    </option>
                  ))}
                </Select>
              </SettingsRow>
            ) : null}
            <SettingsRow
              title={t("wechat.connection.dataRoot")}
              detail={
                staged.root ? (
                  <span className="wechat-root-path">{staged.root}</span>
                ) : undefined
              }
            >
              <Button variant="secondary" disabled={disabled} onClick={onChooseRoot ?? NOOP}>
                {t("wechat.connection.chooseRoot")}
              </Button>
            </SettingsRow>

            <SettingsRow
              title={t("wechat.connection.acquireKeys")}
              detail={
                acquiring
                  ? t("wechat.connection.acquiringKeys")
                  : acquisition
                    ? t("wechat.connection.acquireSummary", {
                        count: acquisition.keyCount,
                        provider: acquisition.provider.id,
                        matched: acquisition.coverage.matched,
                        total: acquisition.coverage.total,
                      })
                    : t("wechat.connection.acquireHint")
              }
            >
              <Button
                variant="secondary"
                disabled={disabled || staged.root === null}
                onClick={onAcquireKeys ?? NOOP}
              >
                {t(
                  acquiring
                    ? "wechat.connection.acquiringKeys"
                    : acquisition
                      ? "wechat.connection.acquireAgain"
                      : "wechat.connection.acquireKeys",
                )}
              </Button>
            </SettingsRow>
            {acquiring ? (
              <div className="wechat-acquire-progress">
                <div
                  className="wechat-acquire-progress-track"
                  role="progressbar"
                  aria-label={t("wechat.connection.acquiringKeys")}
                >
                  <span className="wechat-acquire-progress-indicator" />
                </div>
                <p role="status">{t("wechat.connection.acquireProgressHint")}</p>
              </div>
            ) : null}
            {acquisition?.versionUnknown ? (
              <p className="settings-config-sync-note">
                {t("wechat.connection.acquireVersionUnknown")}
              </p>
            ) : null}

            <SettingsRow
              title={t("wechat.connection.keyRing")}
              detail={
                staged.keyRing
                  ? acquisition
                    ? t("wechat.connection.keyRingAcquired", {
                        count: acquisition.keyCount,
                      })
                    : t("wechat.connection.keyRingImported", {
                        count: staged.keyRing.keyCount,
                        version: staged.keyRing.version,
                      })
                  : t("wechat.connection.keyRingMissing")
              }
            >
              <Button variant="secondary" disabled={disabled} onClick={onImportKeyRing ?? NOOP}>
                {t("wechat.connection.importKeyRing")}
              </Button>
            </SettingsRow>

            <SettingsRow
              title={t("wechat.connection.imageKeys")}
              detail={t(
                staged.imageKeys
                  ? "wechat.connection.imageKeysImported"
                  : "wechat.connection.imageKeysMissing",
              )}
            >
              <Button variant="secondary" disabled={disabled} onClick={onImportImageKeys ?? NOOP}>
                {t("wechat.connection.importImageKeys")}
              </Button>
            </SettingsRow>
            {acquisition && acquisition.imageKeys !== true && !staged.imageKeys ? (
              <p className="settings-config-sync-note wechat-image-keys-note">
                {t("wechat.connection.imageKeysNotAcquired")}
              </p>
            ) : null}

            <SettingsRow title={t("wechat.connection.consentLabel")}>
              <Checkbox
                aria-label={t("wechat.connection.consentLabel")}
                checked={consentChecked}
                disabled={disabled || !onConsentChange}
                onChange={(event) => onConsentChange?.(event.target.checked)}
                label=""
              />
            </SettingsRow>
            <p className="settings-config-sync-note">{t("wechat.consent.detail")}</p>
            <p className="settings-config-sync-note">{t("wechat.connection.consentNative")}</p>

            <div className="settings-config-sync-actions settings-config-sync-form-actions">
              {verifying ? (
                <Button variant="secondary" disabled={unsupported} onClick={onCancel ?? NOOP}>
                  {t("wechat.connection.cancel")}
                </Button>
              ) : (
                <>
                  <Button
                    variant="primary"
                    disabled={disabled || !connectReady}
                    onClick={onConnect ?? NOOP}
                  >
                    {t("wechat.connection.connect")}
                  </Button>
                  {replacing ||
                  staged.root !== null ||
                  staged.keyRing !== null ||
                  staged.imageKeys ? (
                    // The same escape hatch as the verifying branch: a connect
                    // in flight may still be showing the previous snapshot, so
                    // busy must not disable Cancel here either.
                    <Button variant="ghost" disabled={unsupported} onClick={onCancel ?? NOOP}>
                      {t("wechat.connection.cancel")}
                    </Button>
                  ) : null}
                </>
              )}
            </div>
            <p className="settings-config-sync-note">{t("wechat.connection.connectHint")}</p>
          </>
        ) : null}
      </SettingsCard>
    </div>
  );
}
