import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import type {
  WechatMediaResult,
  WechatMessageSummary,
} from "@pi-desktop/shared";
import { Button } from "../../../components/ui";
import { wechatErrorCopyKey } from "../wechat-api";
import { wechatDataApi } from "../wechat-data-api";
import {
  createWechatMediaController,
  type WechatMediaState,
} from "./wechat-media-controller";
import { wechatMediaRequestQueue } from "./wechat-media-queue";

/** Image MIME types a data-URL `<img>` is expected to decode. */
const IMAGE_MEDIA_MIMES: ReadonlySet<string> = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
]);

/** Voice rows only play the service's decoded WAV payload. */
const VOICE_MEDIA_MIMES: ReadonlySet<string> = new Set(["audio/wav"]);

/**
 * Whether a ready payload can be handed to `<img>`/`<audio>` for this row.
 *
 * The service contract already narrows the result, but it crosses untyped IPC
 * data, so the view checks it again: the payload must belong to the row's kind,
 * carry a `data:` URL, and use a MIME type the element can actually decode.
 * A payload that fails falls back to the stable unsupported copy instead of a
 * broken media element.
 */
export function isRenderableMediaResult(
  result: WechatMediaResult,
  kind: "image" | "voice",
): boolean {
  if (result.kind !== kind) return false;
  if (typeof result.dataUrl !== "string" || !result.dataUrl.startsWith("data:")) {
    return false;
  }
  if (typeof result.mime !== "string") return false;
  const mime = result.mime.toLowerCase();
  return kind === "image"
    ? IMAGE_MEDIA_MIMES.has(mime)
    : VOICE_MEDIA_MIMES.has(mime);
}

function MediaErrorFrame({ code, onRetry }: { code: string; onRetry: () => void }) {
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
 * One image or voice row in the conversation thread.
 *
 * The view is the SSR seam: it renders a single controller snapshot, so the
 * loading, ready, unsupported, and failed frames are reachable without the
 * preload bridge or a real decode. A ready frame renders the payload only when
 * `isRenderableMediaResult` accepts it; anything else shows the
 * `WECHAT_MEDIA_UNSUPPORTED` fallback with the shared Retry copy and no `src`.
 * The container owns the controller and the visibility arming: a 100-message
 * page must not decode every image at once, so the read starts only after an
 * IntersectionObserver reports the row near the viewport (immediately when the
 * observer API is missing), and the timer-free observer is disconnected on
 * cleanup. The controller is created per media id and disposed on unmount, so
 * an answer that lands after the row left the screen (message page or session
 * change) is ignored instead of publishing. Reads go through the shared
 * bounded queue, so at most four rows decode at the same time and a row that
 * unmounts while queued never issues its read.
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
  if (state.phase === "ready" && state.result) {
    if (!isRenderableMediaResult(state.result, kind)) {
      return <MediaErrorFrame code="WECHAT_MEDIA_UNSUPPORTED" onRetry={onRetry} />;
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
  if (state.phase === "error") {
    return (
      <MediaErrorFrame
        code={state.errorCode ?? "WECHAT_MEDIA_UNAVAILABLE"}
        onRetry={onRetry}
      />
    );
  }
  return (
    <p className="wechat-media-loading" role="status">
      {kind === "image"
        ? t("privateDomain.conversations.mediaLoadingImage")
        : t("privateDomain.conversations.mediaLoadingVoice")}
    </p>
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
    () => createWechatMediaController(mediaId, loadWechatMedia, wechatMediaRequestQueue),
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
