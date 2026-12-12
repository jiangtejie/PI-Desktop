import { useTranslation } from "react-i18next";
import type {
  WechatConnectionState,
  WechatConnectionStatus,
  WechatDataDiagnostics,
} from "@pi-desktop/shared";
import { Button } from "../../components/ui";
import { useAppStore } from "../../stores/app-store";
import { SettingsCard } from "../settings/primitives";
import {
  buildWechatDiagnostics,
  formatWechatDiagnosticReport,
  type WechatDiagnosticCheck,
  type WechatDiagnosticCheckId,
  type WechatDiagnosticLevel,
} from "./wechat-diagnostics";

const CHECK_LABEL_KEYS: Record<WechatDiagnosticCheckId, string> = {
  connection: "wechat.diagnostics.check.connection",
  platform: "wechat.diagnostics.check.platform",
  configured: "wechat.diagnostics.check.configured",
  keys: "wechat.diagnostics.check.keys",
  imageKeys: "wechat.diagnostics.check.imageKeys",
  fts: "wechat.diagnostics.check.fts",
  media: "wechat.diagnostics.check.media",
  ffmpeg: "wechat.diagnostics.check.ffmpeg",
  secretBackend: "wechat.diagnostics.check.secretBackend",
  lastError: "wechat.diagnostics.check.lastError",
};

const LEVEL_LABEL_KEYS: Record<WechatDiagnosticLevel, string> = {
  ok: "wechat.diagnostics.level.ok",
  warn: "wechat.diagnostics.level.warn",
  error: "wechat.diagnostics.level.error",
};

const STATE_LABEL_KEYS: Record<WechatConnectionState, string> = {
  disconnected: "wechat.status.disconnected",
  verifying: "wechat.status.verifying",
  connected: "wechat.status.connected",
  error: "wechat.status.error",
};

export type WechatDiagnosticsCardProps = {
  status: WechatConnectionStatus;
  appVersion?: string;
  busy?: boolean;
  /** Data-service capability booleans from the admin diagnostics channel. */
  dataChecks?: WechatDataDiagnostics | null;
  /** Re-reads the connection status and the data-service checks. */
  onRefresh: () => void;
};

/**
 * Settings -> WeChat self-check.
 *
 * The connection checks project the status the connection card already
 * shows; the data-service checks come from the admin diagnostics channel as
 * booleans only. No network access runs here. The copied report is a stable
 * English support text with no data-root path, account id, key value, message
 * body, or remote URL.
 */
export function WechatDiagnosticsCard({
  status,
  appVersion,
  busy = false,
  dataChecks = null,
  onRefresh,
}: WechatDiagnosticsCardProps) {
  const { t } = useTranslation();
  const showToast = useAppStore((store) => store.showToast);
  const summary = buildWechatDiagnostics(status, dataChecks);

  const describe = (check: WechatDiagnosticCheck): string => {
    switch (check.id) {
      case "connection":
        return t(STATE_LABEL_KEYS[status.state]);
      case "platform":
        return t(
          status.platformSupported
            ? "wechat.diagnostics.supported"
            : "wechat.diagnostics.unsupported",
        );
      case "configured":
        return t(
          status.configured
            ? "wechat.diagnostics.configOn"
            : "wechat.diagnostics.configOff",
        );
      case "keys": {
        const coverage = status.coverage;
        if (!coverage) return t("wechat.diagnostics.notVerified");
        const parts = [
          t("wechat.diagnostics.coverage", {
            matched: coverage.matched,
            total: coverage.total,
          }),
        ];
        if (coverage.missing.length > 0) {
          parts.push(
            t("wechat.diagnostics.missingCount", {
              count: coverage.missing.length,
            }),
          );
        }
        if (coverage.invalid.length > 0) {
          parts.push(
            t("wechat.diagnostics.invalidCount", {
              count: coverage.invalid.length,
            }),
          );
        }
        return parts.join(" · ");
      }
      case "imageKeys":
        return t(
          status.hasImageKeys === true
            ? "wechat.connection.imageKeysImported"
            : "wechat.connection.imageKeysMissing",
        );
      case "fts":
        return t(
          dataChecks?.fts === true
            ? "wechat.diagnostics.ftsAvailable"
            : dataChecks?.fts === false
              ? "wechat.diagnostics.ftsMissing"
              : "wechat.diagnostics.notVerified",
        );
      case "media":
        return t(
          dataChecks?.mediaRoot === true
            ? "wechat.diagnostics.mediaAvailable"
            : dataChecks?.mediaRoot === false
              ? "wechat.diagnostics.mediaMissing"
              : "wechat.diagnostics.notVerified",
        );
      case "ffmpeg":
        return t(
          dataChecks?.ffmpeg === true
            ? "wechat.diagnostics.ffmpegAvailable"
            : dataChecks?.ffmpeg === false
              ? "wechat.diagnostics.ffmpegMissing"
              : "wechat.diagnostics.notVerified",
        );
      case "secretBackend":
        return t(
          status.secretBackend === "file_fallback"
            ? "wechat.diagnostics.secretFile"
            : "wechat.diagnostics.secretNone",
        );
      case "lastError":
        return status.errorCode ?? t("wechat.diagnostics.noError");
    }
  };

  const copyReport = () => {
    const report = formatWechatDiagnosticReport(status, summary, {
      appVersion,
      generatedAt: Date.now(),
      dataChecks,
    });
    void navigator.clipboard.writeText(report).then(
      () => showToast(t("wechat.diagnostics.copied"), { variant: "success" }),
      () => undefined,
    );
  };

  return (
    <SettingsCard
      title={t("wechat.diagnostics.title")}
      description={t("wechat.diagnostics.description")}
    >
      <div className="wechat-diagnostics">
        <div className="wechat-diagnostics-head">
          <span
            className={`wechat-diagnostics-overall is-${summary.level}`}
            role="status"
          >
            {t("wechat.diagnostics.overall")}:{" "}
            {t(LEVEL_LABEL_KEYS[summary.level])}
          </span>
          <div className="wechat-diagnostics-actions">
            <Button
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={onRefresh}
            >
              {t("wechat.diagnostics.run")}
            </Button>
            <Button size="sm" variant="secondary" onClick={copyReport}>
              {t("wechat.diagnostics.copy")}
            </Button>
          </div>
        </div>
        <ul className="wechat-diagnostics-checks">
          {summary.checks.map((check) => (
            <li
              key={check.id}
              className={`wechat-diagnostics-check is-${check.level}`}
            >
              <span className="wechat-diagnostics-check-label">
                {t(CHECK_LABEL_KEYS[check.id])}
              </span>
              <span className="wechat-diagnostics-check-detail">
                {describe(check)}
              </span>
              <span
                className={`wechat-diagnostics-level is-${check.level}`}
              >
                {t(LEVEL_LABEL_KEYS[check.level])}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </SettingsCard>
  );
}
