import { useTranslation } from "react-i18next";
import { BrandLogo } from "../../../components/BrandLogo";
import { TooltipButton } from "../../../components/ui";
import type { AppState } from "../../../stores/app-state";

const TITLE_KEYS: Partial<Record<AppState["page"], string>> = {
  conversations: "privateDomain.nav.conversations",
  monitor: "privateDomain.nav.monitor",
  customers: "privateDomain.nav.customers",
  data: "privateDomain.nav.data",
};

/**
 * Titlebar for the product pages: the current page's label, the drag band the
 * legacy `main-titlebar` provides, and the brand return to Conversations.
 *
 * The rail's brand lockup is static, so this logo button is the product-page
 * way back from Monitor, Customers, or Data. Window controls stay in
 * `WindowControls`; this bar never paints them again.
 */
export function ProductTitlebar({
  page,
  onReturnToConversations,
}: {
  page: AppState["page"];
  onReturnToConversations: () => void;
}) {
  const { t } = useTranslation();
  const titleKey = TITLE_KEYS[page];
  return (
    <div className="main-titlebar product-titlebar">
      <TooltipButton
        type="button"
        className="product-titlebar-brand title-nav-btn no-drag"
        data-nav="product-home"
        tooltip={t("privateDomain.nav.conversations")}
        ariaLabel={t("privateDomain.nav.conversations")}
        onClick={onReturnToConversations}
      >
        <BrandLogo size={16} />
      </TooltipButton>
      <span className="product-titlebar-title">
        {titleKey ? t(titleKey) : t("app.shellName")}
      </span>
      <div className="window-chrome-drag" aria-hidden />
    </div>
  );
}
