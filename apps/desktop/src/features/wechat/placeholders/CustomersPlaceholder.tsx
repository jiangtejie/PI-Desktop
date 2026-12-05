import { useTranslation } from "react-i18next";
import { ProductPlaceholder } from "./ProductPlaceholder";

/** Customers has no surface yet; it shows the shared "later phase" card. */
export function CustomersPlaceholder() {
  const { t } = useTranslation();
  return (
    <ProductPlaceholder
      title={t("privateDomain.placeholders.customersTitle")}
      body={t("privateDomain.placeholders.customersBody")}
    />
  );
}
