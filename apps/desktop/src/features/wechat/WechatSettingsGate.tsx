import { useTranslation } from "react-i18next";
import { AdminUnlockCard } from "../settings/team/AdminUnlockCard";
import { useWechatOperator } from "../operators/use-wechat-operator";

/**
 * The WeChat settings page behind the unlocked-admin window.
 *
 * Connection, key, and data-folder management are administrator capabilities
 * (spec 06 §3.1); Main enforces the same gate on the IPC channels, so this is
 * presentation only. An operator sees the forbidden notice; a locked
 * administrator gets the shared unlock card. The view is the SSR seam; the
 * container binds it to the operator store.
 */
export function WechatSettingsGateView({
  isAdmin,
  busy,
  error,
  onUnlock,
}: {
  isAdmin: boolean;
  busy: boolean;
  error: string | null;
  onUnlock: (pin: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="settings-stack wechat-settings">
      {isAdmin ? (
        <AdminUnlockCard
          title={t("settings.wechatLockTitle")}
          caption={t("settings.wechatLockBody")}
          busy={busy}
          error={error}
          onAdminUnlock={onUnlock}
        />
      ) : (
        <p className="team-settings-notice">{t("operators.errorForbidden")}</p>
      )}
    </div>
  );
}

export function WechatSettingsGate() {
  const session = useWechatOperator((state) => state.session);
  const busy = useWechatOperator((state) => state.busy);
  const error = useWechatOperator((state) => state.error);
  const adminUnlock = useWechatOperator((state) => state.adminUnlock);
  return (
    <WechatSettingsGateView
      isAdmin={session?.role === "admin"}
      busy={busy}
      error={error}
      onUnlock={(pin) => void adminUnlock(pin)}
    />
  );
}
