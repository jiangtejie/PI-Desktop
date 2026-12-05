import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import type { WechatMessageSummary, WechatVideoResult } from "@pi-desktop/shared";
import { Button } from "../../../components/ui";
import { wechatErrorCopyKey } from "../wechat-api";
import { wechatDataApi } from "../wechat-data-api";
import {
  createMediaController,
  type MediaState,
} from "./wechat-media-controller";
import { wechatMediaRequestQueue } from "./wechat-media-queue";

/**
 * The only URL shape a cached video may play through (ADR 0350): the host-owned
 * token scheme with the 32-lowercase-hex token as authority. Nothing else is a
 * video source the renderer may hand Chromium.
 */
const VIDEO_URL_PATTERN = /^pi-wechat-media:\/\/[0-9a-f]{32}$/;

/**
 * Whether a ready payload can be handed to `<video>` for this row.
 *
 * The typed channel already returns `WechatVideoResult`, but it crosses untyped
 * IPC data, so the view checks it again: the payload must be a video, carry the
 * service's MP4 MIME, and point at a minted token URL. A payload that fails
 * falls back to the stable unsupported copy instead of a video element that
 * would attempt a foreign scheme or path.
 */
export function isRenderableVideoResult(result: WechatVideoResult): boolean {
  if (result.kind !== "video") return false;
  if (typeof result.mime !== "string" || result.mime.toLowerCase() !== "video/mp4") {
    return false;
  }
  return typeof result.url === "string" && VIDEO_URL_PATTERN.test(result.url);
}

function VideoErrorFrame({ code, onRetry }: { code: string; onRetry: () => void }) {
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

/**
 * One cached-video row in the conversation thread.
 *
 * The view is the SSR seam: it renders a single controller snapshot, so the
 * loading, ready, unsupported, and failed frames are reachable without the
 * preload bridge or a real decode. A ready frame renders the player only when
 * `isRenderableVideoResult` accepts the payload; anything else shows the
 * `WECHAT_MEDIA_UNSUPPORTED` fallback with the shared Retry copy and no `src`.
 * The player is explicitly user-started (`preload="metadata"`, no autoplay) and
 * carries the sender in its accessible name.
 *
 * The container owns the controller and the visibility arming, exactly like the
 * image/voice row: a page of video rows must not mint and open every stream at
 * once, so the read starts only after an IntersectionObserver reports the row
 * near the viewport (immediately when the observer API is missing), and the
 * timer-free observer is disconnected on cleanup. The controller is created per
 * media id through the shared generic state machine and disposed on unmount, so
 * an answer that lands after the row left the screen is ignored instead of
 * publishing. Reads go through the shared bounded queue, so video streams
 * cannot starve image/voice decodes and a row that unmounts while queued never
 * issues its read. The thread renders this container only for video messages
 * that carry a media id; a video without one keeps the pending placeholder.
 */
export type WechatVideoViewProps = {
  sender: string;
  state: MediaState<WechatVideoResult>;
  onRetry: () => void;
};

export function WechatVideoView({ sender, state, onRetry }: WechatVideoViewProps) {
  const { t } = useTranslation();
  if (state.phase === "ready" && state.result) {
    if (!isRenderableVideoResult(state.result)) {
      return <VideoErrorFrame code="WECHAT_MEDIA_UNSUPPORTED" onRetry={onRetry} />;
    }
    return (
      <video
        className="wechat-media-video"
        src={state.result.url}
        controls
        preload="metadata"
        aria-label={t("privateDomain.conversations.mediaVideoLabel", { sender })}
      />
    );
  }
  if (state.phase === "error") {
    return (
      <VideoErrorFrame
        code={state.errorCode ?? "WECHAT_MEDIA_UNAVAILABLE"}
        onRetry={onRetry}
      />
    );
  }
  return (
    <p className="wechat-media-loading" role="status">
      {t("privateDomain.conversations.mediaLoadingVideo")}
    </p>
  );
}

export type WechatVideoProps = {
  message: WechatMessageSummary;
};

/** The controller names one media id; the data client takes the typed query. */
function loadWechatVideo(mediaId: string) {
  return wechatDataApi.video({ mediaId });
}

export function WechatVideo({ message }: WechatVideoProps) {
  const mediaId = message.mediaId ?? "";
  const controller = useMemo(
    () =>
      createMediaController<WechatVideoResult>(
        mediaId,
        loadWechatVideo,
        wechatMediaRequestQueue,
      ),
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
    <div ref={host} className="wechat-media" data-media-kind="video">
      <WechatVideoView
        sender={message.sender}
        state={state}
        onRetry={controller.retry}
      />
    </div>
  );
}
