import { useTranslation } from "react-i18next";
import type { AppState } from "../../../stores/app-state";

const TITLE_KEYS: Partial<Record<AppState["page"], string>> = {
  conversations: "privateDomain.nav.conversations",
  monitor: "privateDomain.nav.monitor",
  customers: "privateDomain.nav.customers",
  data: "privateDomain.nav.data",
};

/**
 * Titlebar for the product pages: one drag band carrying the current page
 * label. The rail already owns the destinations (its Conversations icon is
 * the way back), so the bar carries no second brand or home button; window
 * controls stay in `WindowControls`.
 */
export function ProductTitlebar({ page }: { page: AppState["page"] }) {
  const { t } = useTranslation();
  const titleKey = TITLE_KEYS[page];
  return (
    <div className="main-titlebar product-titlebar">
      <span className="product-titlebar-title">
        {titleKey ? t(titleKey) : t("app.shellName")}
      </span>
      <div className="window-chrome-drag" aria-hidden />
    </div>
  );
}
