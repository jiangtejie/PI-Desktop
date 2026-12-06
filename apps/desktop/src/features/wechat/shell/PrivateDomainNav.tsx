import { useTranslation } from "react-i18next";
import {
  IconChat,
  IconDatabase,
  IconMonitor,
  IconMore,
  IconSettings,
  IconSparkles,
  IconUser,
} from "../../../components/icons";
import { BrandLogo } from "../../../components/BrandLogo";
import { TooltipButton } from "../../../components/ui";
import {
  type PrivateDomainPage,
  isPrivateDomainPage,
} from "../../../lib/private-domain-pages";
import type { AppState } from "../../../stores/app-state";

export type PrivateDomainNavProps = {
  page: AppState["page"];
  /** Whether the More popover is open, so the trigger can expose its state. */
  moreOpen: boolean;
  /** Product destinations and the PI Assistant shell. */
  onNavigate: (page: PrivateDomainPage | "chat") => void;
  onMore: () => void;
  onOpenSettings: () => void;
};

const items = [
  { page: "conversations", label: "privateDomain.nav.conversations", Icon: IconChat },
  { page: "monitor", label: "privateDomain.nav.monitor", Icon: IconMonitor },
  { page: "customers", label: "privateDomain.nav.customers", Icon: IconUser },
  { page: "data", label: "privateDomain.nav.data", Icon: IconDatabase },
] as const;

export function PrivateDomainNav({
  page,
  moreOpen,
  onNavigate,
  onMore,
  onOpenSettings,
}: PrivateDomainNavProps) {
  const { t } = useTranslation();
  return (
    <nav className="private-domain-nav" aria-label={t("privateDomain.nav.label")}>
      <div className="private-domain-brand">
        <BrandLogo size={22} />
        <span>{t("app.shellName")}</span>
      </div>
      <div className="private-domain-items">
        {items.map(({ page: target, label, Icon }) => {
          const active = isPrivateDomainPage(page) && page === target;
          return (
            <TooltipButton
              key={target}
              type="button"
              className={active ? "active" : undefined}
              tooltip={t(label)}
              ariaLabel={t(label)}
              aria-current={active ? "page" : undefined}
              data-nav={target}
              onClick={() => onNavigate(target)}
            >
              <Icon size={20} aria-hidden />
            </TooltipButton>
          );
        })}
      </div>
      <div className="private-domain-footer">
        {/* The PI Assistant is a first-class entry: it no longer lives behind
            More, so the default product page cannot hide it. Activating it
            replaces this rail with the PI session sidebar, so it is a shell
            switch rather than a current destination on this rail. */}
        <TooltipButton
          type="button"
          tooltip={t("privateDomain.more.assistant")}
          ariaLabel={t("privateDomain.more.assistant")}
          data-nav="assistant"
          onClick={() => onNavigate("chat")}
        >
          <IconSparkles size={20} aria-hidden />
        </TooltipButton>
        <TooltipButton
          type="button"
          tooltip={t("privateDomain.nav.more")}
          ariaLabel={t("privateDomain.nav.more")}
          aria-haspopup="menu"
          aria-expanded={moreOpen}
          data-nav="more"
          onClick={onMore}
        >
          <IconMore size={20} aria-hidden />
        </TooltipButton>
        <TooltipButton
          type="button"
          tooltip={t("nav.settings")}
          ariaLabel={t("nav.settings")}
          data-nav="settings"
          onClick={onOpenSettings}
        >
          <IconSettings size={20} aria-hidden />
        </TooltipButton>
      </div>
    </nav>
  );
}
