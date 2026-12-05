import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../../components/ui";
import type { AppState } from "../../../stores/app-state";

/**
 * The More popover: the PI destinations that live outside the four product
 * pages. Picking one leaves the private-domain shell; Settings opens as the
 * modal the sidebar footer reaches from the same menu.
 */
export function MoreMenu({
  onNavigate,
  onOpenSettings,
  onClose,
}: {
  onNavigate: (page: AppState["page"]) => void;
  onOpenSettings: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const menuRef = useRef<HTMLDivElement | null>(null);

  // A keyboard-opened popover must own the keys: the first item takes focus,
  // Escape closes wherever focus sits, and a pointer anywhere else dismisses
  // the menu before it can cover the page the user moved to.
  useEffect(() => {
    menuRef.current
      ?.querySelector<HTMLButtonElement>('[role="menuitem"]')
      ?.focus();
    const onPointerDown = (event: PointerEvent) => {
      if (menuRef.current?.contains(event.target as Node)) return;
      // The rail's own trigger toggles the popover; a second press on it must
      // close the open menu instead of closing it and reopening on release.
      if ((event.target as Element | null)?.closest?.('[data-nav="more"]')) return;
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [onClose]);

  const go = (page: AppState["page"]) => {
    onNavigate(page);
    onClose();
  };

  return (
    <div
      ref={menuRef}
      className="private-domain-more-menu"
      role="menu"
      aria-label={t("privateDomain.nav.more")}
    >
      <Button variant="ghost" size="sm" role="menuitem" onClick={() => go("chat")}>
        {t("privateDomain.more.assistant")}
      </Button>
      <Button variant="ghost" size="sm" role="menuitem" onClick={() => go("scheduled")}>
        {t("privateDomain.more.scheduled")}
      </Button>
      <Button variant="ghost" size="sm" role="menuitem" onClick={() => go("plugins")}>
        {t("privateDomain.more.plugins")}
      </Button>
      <Button
        variant="ghost"
        size="sm"
        role="menuitem"
        onClick={() => {
          onClose();
          onOpenSettings();
        }}
      >
        {t("nav.settings")}
      </Button>
    </div>
  );
}
