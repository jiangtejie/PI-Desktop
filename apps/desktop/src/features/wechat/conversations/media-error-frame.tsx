/**
 * The stable media failure frame shared by the image/voice and video rows.
 *
 * Both rows answer a failed read — and a video that fails to play — with the
 * same compact markup: the WeChat copy for the stable code, then the shared
 * Retry action. The raw code stays available as the frame's tooltip for
 * diagnostics instead of occupying the message body. One module keeps the two
 * rows from drifting on the accessibility role or the copy path. The frame
 * never carries a media source; recovering is the caller's retry edge.
 */
import { useTranslation } from "react-i18next";
import { Button } from "../../../components/ui";
import { wechatErrorCopyKey } from "../wechat-api";

export type MediaErrorFrameProps = {
  code: string;
  onRetry: () => void;
};

export function MediaErrorFrame({ code, onRetry }: MediaErrorFrameProps) {
  const { t } = useTranslation();
  const hintKey =
    code === "WECHAT_MEDIA_UNAVAILABLE"
      ? "privateDomain.conversations.mediaMissingHint"
      : code === "WECHAT_IMAGE_KEY_REQUIRED"
        ? "privateDomain.conversations.mediaKeyHint"
        : code === "WECHAT_KEY_INVALID" || code === "WECHAT_KEY_PARTIAL"
          ? "privateDomain.conversations.mediaDbKeyHint"
          : null;
  return (
    <div className="wechat-media-error" role="alert" title={code}>
      <p>{t(wechatErrorCopyKey(code))}</p>
      <Button size="sm" variant="secondary" onClick={onRetry}>
        {t("privateDomain.conversations.mediaRetry")}
      </Button>
      {hintKey === null ? null : (
        <p className="wechat-media-error-hint">{t(hintKey)}</p>
      )}
    </div>
  );
}
