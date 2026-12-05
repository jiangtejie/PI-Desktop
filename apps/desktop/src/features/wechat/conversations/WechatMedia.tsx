import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import type { WechatMessageSummary } from "@pi-desktop/shared";
import { Button } from "../../../components/ui";
import { wechatErrorCopyKey } from "../wechat-api";
import { wechatDataApi } from "../wechat-data-api";
import {
  createWechatMediaController,
  type WechatMediaState,
} from "./wechat-media-controller";

/**
 * One image or voice row in the conversation thread.
 *
 * The view is the SSR seam: it renders a single controller snapshot, so the
 * loading, ready, and failed frames are reachable without the preload bridge
 * or a real decode. The container owns the controller and the visibility
 * arming: a 100-message page must not decode every image at once, so the read
 * starts only after an IntersectionObserver reports the row near the viewport
 * (immediately when the observer API is missing), and the timer-free observer
 * is disconnected on cleanup. The controller is created per media id and
 * disposed on unmount, so an answer that lands after the row left the screen
 * (message page or session change) is ignored instead of publishing.
 *
 * The row is strict: the thread renders this container only for image or
 * voice messages that carry a media id, and file/video rows keep the pending
 * placeholder. A failed read shows the stable WeChat code and the shared retry
 * copy, never a `src`; the payload is only ever the service's bounded data URL
 * on `<img>`/`<audio>`, so no message field is an HTML injection path.
 */
export type WechatMediaViewProps = {
  kind: "image" | "voice";
  sender: string;
  state: WechatMediaState;
  onRetry: () => void;
};

export function WechatMediaView({ kind, sender, state, onRetry }: WechatMediaViewProps) {
  const { t } = useTranslation();
  if (state.phase !== "ready" || !state.result) {
    if (state.phase !== "error") {
      return (
        <p className="wechat-media-loading" role="status">
          {kind === "image"
            ? t("privateDomain.conversations.mediaLoadingImage")
            : t("privateDomain.conversations.mediaLoadingVoice")}
        </p>
      );
    }
    const code = state.errorCode ?? "WECHAT_MEDIA_UNAVAILABLE";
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
  if (kind === "image") {
    return (
      <img
        className="wechat-media-image"
        src={state.result.dataUrl}
        alt={t("privateDomain.conversations.mediaImageAlt", { sender })}
        loading="lazy"
        decoding="async"
      />
    );
  }
  return (
    <audio
      className="wechat-media-voice"
      src={state.result.dataUrl}
      controls
      preload="metadata"
      aria-label={t("privateDomain.conversations.mediaVoiceLabel", { sender })}
    />
  );
}

export type WechatMediaProps = {
  message: WechatMessageSummary;
};

/** The controller names one media id; the data client takes the typed query. */
function loadWechatMedia(mediaId: string) {
  return wechatDataApi.media({ mediaId });
}

export function WechatMedia({ message }: WechatMediaProps) {
  const mediaId = message.mediaId ?? "";
  const kind = message.kind === "image" ? "image" : "voice";
  const controller = useMemo(
    () => createWechatMediaController(mediaId, loadWechatMedia),
    [mediaId],
  );
  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getState,
    controller.getState,
  );
  const [armed, setArmed] = useState(false);
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => () => controller.dispose(), [controller]);
  useEffect(() => {
    if (armed) return;
    const node = host.current;
    if (!node || typeof IntersectionObserver === "undefined") {
      setArmed(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        setArmed(true);
        observer.disconnect();
      },
      { rootMargin: "200px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [armed]);
  useEffect(() => {
    if (armed) controller.start();
  }, [armed, controller]);

  return (
    <div ref={host} className="wechat-media" data-media-kind={kind}>
      <WechatMediaView
        kind={kind}
        sender={message.sender}
        state={state}
        onRetry={controller.retry}
      />
    </div>
  );
}
