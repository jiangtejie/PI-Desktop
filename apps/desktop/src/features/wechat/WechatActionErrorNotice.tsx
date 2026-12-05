import { useTranslation } from "react-i18next";
import { Button } from "../../components/ui";
import { IconRefresh, IconTriangleAlert } from "../../components/icons";
import { wechatErrorCopyKey } from "./wechat-api";

/**
 * The failure a connection action left behind, kept on screen.
 *
 * `wechat-connection-flow` stores the stable WeChat code and re-reads the
 * stored state after a failed action; both surfaces that render the card show
 * this notice above it so the code and a Retry action stay in place instead of
 * the failure disappearing with the dialog that raised it.
 */
export type WechatActionErrorNoticeProps = {
  /** Stable WeChat error code from the failed action. */
  actionError: string;
  /** The flow is already running another action; Retry waits for it. */
  busy: boolean;
  onRetry: () => void;
};

export function WechatActionErrorNotice({
  actionError,
  busy,
  onRetry,
}: WechatActionErrorNoticeProps) {
  const { t } = useTranslation();
  return (
    <div className="settings-config-sync-alert" role="alert">
      <IconTriangleAlert aria-hidden className="settings-config-sync-alert-icon" size={16} />
      <div className="settings-config-sync-alert-copy">
        <p className="settings-config-sync-alert-title">{t("wechat.error.title")}</p>
        <p className="settings-config-sync-alert-text">
          {t(wechatErrorCopyKey(actionError))} <code>{actionError}</code>
        </p>
        <div className="settings-config-sync-actions">
          <Button size="sm" variant="secondary" disabled={busy} onClick={onRetry}>
            <IconRefresh size={14} />
            {t("wechat.error.retry")}
          </Button>
        </div>
      </div>
    </div>
  );
}
