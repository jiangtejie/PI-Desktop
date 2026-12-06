import { useEffect, useRef } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../../components/ui";
import type { AppState } from "../../../stores/app-state";
import { nextMenuItemIndex } from "./more-menu-keys";

/**
 * The popover's anchor is the rail's More trigger. The rail only exists while
 * a product page is active; a destination that leaves the product shell
 * therefore focuses nothing and the browser falls back to the document.
 */
function returnFocusToTrigger() {
  document.querySelector<HTMLElement>('[data-nav="more"]')?.focus();
}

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
      // Escape dismisses without a pointer, so focus returns to the control
      // that opened the popover instead of dropping to the document.
      returnFocusToTrigger();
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
    returnFocusToTrigger();
  };

  const onMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const items = [
      ...(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []),
    ];
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = nextMenuItemIndex(current, items.length, event.key);
    if (next === null) return;
    event.preventDefault();
    items[next]?.focus();
  };

  return (
    <div
      ref={menuRef}
      className="private-domain-more-menu"
      role="menu"
      aria-label={t("privateDomain.nav.more")}
      onKeyDown={onMenuKeyDown}
    >
      <Button
        variant="ghost"
        size="sm"
        role="menuitem"
        data-nav="more-scheduled"
        onClick={() => go("scheduled")}
      >
        {t("privateDomain.more.scheduled")}
      </Button>
      <Button
        variant="ghost"
        size="sm"
        role="menuitem"
        data-nav="more-plugins"
        onClick={() => go("plugins")}
      >
        {t("privateDomain.more.plugins")}
      </Button>
      <Button
        variant="ghost"
        size="sm"
        role="menuitem"
        data-nav="more-settings"
        onClick={() => {
          onOpenSettings();
          onClose();
          // Settings restores focus to whatever was focused when it opened;
          // returning it to the trigger keeps the rail cycle intact.
          returnFocusToTrigger();
        }}
      >
        {t("nav.settings")}
      </Button>
    </div>
  );
}
