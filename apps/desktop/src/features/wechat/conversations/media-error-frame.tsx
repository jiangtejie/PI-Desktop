/**
 * The stable media failure frame shared by the image/voice and video rows.
 *
 * Both rows answer a failed read — and a video that fails to play — with the
 * same markup: the WeChat copy for the stable code, the code itself, and the
 * shared Retry copy. One module keeps the two rows from drifting on the
 * accessibility role or the copy path. The frame never carries a media source;
 * recovering is the caller's retry edge.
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
  return (
    <div className="wechat-media-error" role="alert">
      <p>
        {t(wechatErrorCopyKey(code))} <code>{code}</code>
      </p>
      <Button size="sm" variant="secondary" onClick={onRetry}>
        {t("privateDomain.conversations.mediaRetry")}
      </Button>
    </div>
  );
}
