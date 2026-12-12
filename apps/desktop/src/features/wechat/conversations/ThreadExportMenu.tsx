import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { WechatExportFormat } from "@pi-desktop/shared";
import { Button } from "../../../components/ui";
import { IconDownload } from "../../../components/icons";

/** Text formats, the P3 HTML archive, and its quick text-only preset. */
export type ConversationExportChoice =
  | WechatExportFormat
  | "archive"
  | "archive-text";

/** Literal catalog keys per choice, so the parity scan sees every key. */
const FORMAT_LABEL_KEYS: Record<ConversationExportChoice, string> = {
  markdown: "privateDomain.export.markdown",
  json: "privateDomain.export.json",
  csv: "privateDomain.export.csv",
  archive: "privateDomain.export.archive",
  "archive-text": "privateDomain.export.archiveText",
};

/**
 * The thread head's admin-only audit export menu.
 *
 * The parent only wires this for an on-shift administrator; Main re-checks
 * the unlocked-admin window on the export call. The menu is a small
 * composition of the shared Button primitive: choosing a format closes it and
 * forwards the intent, while the trigger reports the in-flight state.
 */
export function ThreadExportMenu({
  busy,
  onExport,
}: {
  busy: boolean;
  onExport: (choice: ConversationExportChoice) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const closeOnPointer = (event: PointerEvent) => {
      const root = rootRef.current;
      if (root !== null && !root.contains(event.target as Node)) setOpen(false);
    };
    const closeOnKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      // The menu item unmounts with the menu; Escape returns the operator to
      // the control that opened it instead of dropping focus to the page.
      triggerRef.current?.focus();
    };
    document.addEventListener("pointerdown", closeOnPointer);
    document.addEventListener("keydown", closeOnKey);
    return () => {
      document.removeEventListener("pointerdown", closeOnPointer);
      document.removeEventListener("keydown", closeOnKey);
    };
  }, [open]);

  const choose = (choice: ConversationExportChoice) => {
    setOpen(false);
    onExport(choice);
  };

  return (
    <div className="conversation-thread-export" ref={rootRef}>
      <Button
        ref={triggerRef}
        type="button"
        size="sm"
        variant="ghost"
        className="conversation-thread-export-trigger"
        title={t("privateDomain.export.action")}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={busy}
        onClick={() => setOpen((value) => !value)}
      >
        <IconDownload size={14} aria-hidden />
        {busy
          ? t("privateDomain.export.busy")
          : t("privateDomain.export.action")}
      </Button>
      {open ? (
        <div
          className="conversation-thread-export-menu"
          role="menu"
          aria-label={t("privateDomain.export.action")}
        >
          <Button
            type="button"
            role="menuitem"
            size="sm"
            variant="ghost"
            onClick={() => choose("markdown")}
          >
            {t(FORMAT_LABEL_KEYS.markdown)}
          </Button>
          <Button
            type="button"
            role="menuitem"
            size="sm"
            variant="ghost"
            onClick={() => choose("json")}
          >
            {t(FORMAT_LABEL_KEYS.json)}
          </Button>
          <Button
            type="button"
            role="menuitem"
            size="sm"
            variant="ghost"
            onClick={() => choose("csv")}
          >
            {t(FORMAT_LABEL_KEYS.csv)}
          </Button>
          <Button
            type="button"
            role="menuitem"
            size="sm"
            variant="ghost"
            onClick={() => choose("archive")}
          >
            {t(FORMAT_LABEL_KEYS.archive)}
          </Button>
          <Button
            type="button"
            role="menuitem"
            size="sm"
            variant="ghost"
            onClick={() => choose("archive-text")}
          >
            {t(FORMAT_LABEL_KEYS["archive-text"])}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
