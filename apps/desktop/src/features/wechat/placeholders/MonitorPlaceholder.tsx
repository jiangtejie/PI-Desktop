import { useTranslation } from "react-i18next";
import { ProductPlaceholder } from "./ProductPlaceholder";

/** Monitor has no surface yet; it shows the shared "later phase" card. */
export function MonitorPlaceholder() {
  const { t } = useTranslation();
  return (
    <ProductPlaceholder
      title={t("privateDomain.placeholders.monitorTitle")}
      body={t("privateDomain.placeholders.monitorBody")}
    />
  );
}
