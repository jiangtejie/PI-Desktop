import { useTranslation } from "react-i18next";
import { ProductPlaceholder } from "../placeholders/ProductPlaceholder";

/**
 * What Conversations shows once an account is connected.
 *
 * Deliberately its own file: P1-B-2 replaces this placeholder with the
 * conversation list without touching the onboarding container or the surface
 * that chooses between them. It composes the shared product placeholder so
 * every not-yet-shipped surface keeps one visual pattern.
 */
export function ConversationsReadyPlaceholder() {
  const { t } = useTranslation();
  return (
    <ProductPlaceholder
      className="conversations-ready-placeholder"
      title={t("privateDomain.placeholders.conversationsReadyTitle")}
      body={t("privateDomain.placeholders.conversationsReadyBody")}
    />
  );
}
