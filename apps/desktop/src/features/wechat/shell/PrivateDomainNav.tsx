import { useTranslation } from "react-i18next";
import type { WechatOperatorSession } from "@pi-desktop/shared";
import {
  IconChat,
  IconDatabase,
  IconMonitor,
  IconSettings,
  IconUser,
} from "../../../components/icons";
import { BrandLogo } from "../../../components/BrandLogo";
import { TooltipButton } from "../../../components/ui";
import {
  type PrivateDomainPage,
  isPrivateDomainPage,
} from "../../../lib/private-domain-pages";
import { operatorInitials } from "../../operators/use-wechat-operator";
import type { AppState } from "../../../stores/app-state";

export type PrivateDomainNavProps = {
  page: AppState["page"];
  /** Product destinations and the PI Assistant shell. */
  onNavigate: (page: PrivateDomainPage | "chat") => void;
  onOpenSettings: () => void;
  /**
   * The operator on shift. Rendered as the rail's identity chip above the
   * settings gear; null while the gate covers the shell, so the footer never
   * shows an identity nobody verified.
   */
  operator?: WechatOperatorSession | null;
  /** Reopen the gate for a shift switch (lock, then operator selection). */
  onSwitchOperator?: () => void;
};

const items = [
  { page: "conversations", label: "privateDomain.nav.conversations", Icon: IconChat },
  { page: "monitor", label: "privateDomain.nav.monitor", Icon: IconMonitor },
  { page: "customers", label: "privateDomain.nav.customers", Icon: IconUser },
  { page: "data", label: "privateDomain.nav.data", Icon: IconDatabase },
] as const;

export function PrivateDomainNav({
  page,
  onNavigate,
  onOpenSettings,
  operator = null,
  onSwitchOperator,
}: PrivateDomainNavProps) {
  const { t } = useTranslation();
  const operatorRole =
    operator === null
      ? ""
      : operator.role === "admin"
        ? t("settings.teamRoleAdmin")
        : t("settings.teamRoleOperator");
  return (
    <nav className="private-domain-nav" aria-label={t("privateDomain.nav.label")}>
      {/* The brand is the return path to the PI Assistant shell. The
          conversation workbench's own assistant lives in its reading-pane
          head, so the rail no longer carries a second assistant icon. */}
      <TooltipButton
        type="button"
        className="private-domain-brand"
        tooltip={t("privateDomain.more.assistant")}
        ariaLabel={t("privateDomain.more.assistant")}
        onClick={() => onNavigate("chat")}
      >
        <BrandLogo size={22} />
        <span>{t("app.shellName")}</span>
      </TooltipButton>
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
        {/* The on-shift operator, above the gear: identity before settings. */}
        {operator !== null && onSwitchOperator !== undefined ? (
          <TooltipButton
            type="button"
            className="private-domain-operator"
            tooltip={`${operator.name} · ${operatorRole}`}
            data-nav="operator-shift"
            onClick={onSwitchOperator}
          >
            <span className="operator-gate-initials" aria-hidden>
              {operatorInitials(operator.name)}
            </span>
          </TooltipButton>
        ) : null}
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
