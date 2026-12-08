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
export type WechatImageTierValue = "hd" | "orig" | "thumb";
export type WechatImageDegradedValue = "ffmpeg-missing" | "hevc-decode-failed";

const TIER_LABEL_KEYS: Record<WechatImageTierValue, string> = {
  hd: "privateDomain.conversations.mediaTierHd",
  orig: "privateDomain.conversations.mediaTierOriginal",
  thumb: "privateDomain.conversations.mediaTierThumbnail",
};

/**
 * One ready image message: a bounded thumbnail that opens a full-view
 * lightbox, with the delivered quality tier labelled on both.
 *
 * The service reports which cached copy it decoded (`hd`, `orig`, `thumb`);
 * the label makes a downgraded image honest instead of looking broken, and
 * the preview explains the actionable next step (view the original inside
 * WeChat, or install ffmpeg for HEVC copies). A payload without a tier (older
 * service or a voice row) renders exactly as before.
 */
export function WechatImage({
  src,
  sender,
  tier,
  degradedReason,
}: {
  src: string;
  sender: string;
  tier?: WechatImageTierValue;
  degradedReason?: WechatImageDegradedValue;
}) {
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
        {tier ? (
          <span className={`wechat-media-tier is-${tier}`}>
            {t(TIER_LABEL_KEYS[tier])}
          </span>
        ) : null}
      </button>
      {open ? (
        <WechatImagePreview
          src={src}
          alt={alt}
          tier={tier}
          degradedReason={degradedReason}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

export function WechatImagePreview({
  src,
  alt,
  tier,
  degradedReason,
  onClose,
}: {
  src: string;
  alt: string;
  tier?: WechatImageTierValue;
  degradedReason?: WechatImageDegradedValue;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const hintKey =
    degradedReason === "ffmpeg-missing"
      ? "privateDomain.conversations.mediaDegradedFfmpeg"
      : degradedReason === "hevc-decode-failed"
        ? "privateDomain.conversations.mediaDegradedHevc"
        : tier === "hd"
          ? "privateDomain.conversations.mediaTierHintHd"
          : tier
            ? "privateDomain.conversations.mediaTierHintUpgrade"
            : null;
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
        {tier || hintKey ? (
          <div className="wechat-image-preview-meta">
            {tier ? (
              <span className={`wechat-tier-badge is-${tier}`}>
                {t(TIER_LABEL_KEYS[tier])}
              </span>
            ) : null}
            {hintKey ? (
              <p className="wechat-image-preview-hint">{t(hintKey)}</p>
            ) : null}
          </div>
        ) : null}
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
