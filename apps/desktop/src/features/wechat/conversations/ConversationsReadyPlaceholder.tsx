import { useTranslation } from "react-i18next";
import { SettingsCard } from "../../settings/primitives";

/**
 * What Conversations shows once an account is connected.
 *
 * Deliberately its own file: P1-B-2 replaces this placeholder with the
 * conversation list without touching the onboarding container or the surface
 * that chooses between them.
 */
export function ConversationsReadyPlaceholder() {
  const { t } = useTranslation();
  return (
    <div className="conversations-ready-placeholder" role="status">
      <SettingsCard title={t("privateDomain.placeholders.conversationsReadyTitle")}>
        <p>{t("privateDomain.placeholders.conversationsReadyBody")}</p>
      </SettingsCard>
    </div>
  );
}
