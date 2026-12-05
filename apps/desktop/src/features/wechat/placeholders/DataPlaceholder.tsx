import { useTranslation } from "react-i18next";
import { ProductPlaceholder } from "./ProductPlaceholder";

/** Data has no surface yet; it shows the shared "later phase" card. */
export function DataPlaceholder() {
  const { t } = useTranslation();
  return (
    <ProductPlaceholder
      title={t("privateDomain.placeholders.dataTitle")}
      body={t("privateDomain.placeholders.dataBody")}
    />
  );
}
