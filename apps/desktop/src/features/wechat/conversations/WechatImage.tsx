import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { IconClose } from "../../../components/icons";
import { useBlockingOverlay } from "../../../lib/blocking-overlay";
import { portalToBody } from "../../../lib/portal-visibility";

/**
 * One ready image message: a bounded thumbnail that opens a full-view lightbox.
 *
 * The payload is the service's data URL already decoded for the row, so the
 * preview reuses the same URL and never issues another read. The thumbnail is
 * a button (keyboard reachable, sender-named) and the lightbox is a native
 * modal `<dialog>`: focus is trapped while open, Escape and the close button
 * dismiss it, and focus returns to the thumbnail. Clicking the dark area
 * around the image also closes it. No message field is ever HTML.
 */
export function WechatImage({ src, sender }: { src: string; sender: string }) {
  const { t } = useTranslation();
  const alt = t("privateDomain.conversations.mediaImageAlt", { sender });
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="wechat-media-image-button"
        aria-label={alt}
        onClick={() => setOpen(true)}
      >
        <img
          className="wechat-media-image"
          src={src}
          alt={alt}
          loading="lazy"
          decoding="async"
        />
      </button>
      {open ? (
        <WechatImagePreview
          src={src}
          alt={alt}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

export function WechatImagePreview({
  src,
  alt,
  onClose,
}: {
  src: string;
  alt: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  useBlockingOverlay();

  useLayoutEffect(() => {
    const previous = document.activeElement;
    restoreFocusRef.current = previous instanceof HTMLElement ? previous : null;
    const dialog = dialogRef.current!;
    dialog.showModal();
    return () => {
      dialog.close();
      restoreFocusRef.current?.focus();
    };
  }, []);

  return portalToBody(
    <dialog
      ref={dialogRef}
      className="wechat-image-preview"
      aria-label={alt}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <header className="wechat-image-preview-head">
        <button
          type="button"
          className="wechat-image-preview-close"
          autoFocus
          aria-label={t("common.close")}
          title={t("common.close")}
          onClick={onClose}
        >
          <IconClose size={20} />
        </button>
      </header>
      <div
        className="wechat-image-preview-viewport"
        onClick={(event) => {
          if (event.target === event.currentTarget) onClose();
        }}
      >
        <img src={src} alt={alt} draggable={false} />
      </div>
    </dialog>,
  );
}
