import { useTranslation } from "react-i18next";
import type {
  WechatMediaResult,
  WechatMessageSummary,
} from "@pi-desktop/shared";
import { wechatDataApi } from "../wechat-data-api";
import { MediaErrorFrame } from "./media-error-frame";
import { useArmedMedia } from "./use-armed-media";
import { WechatImage } from "./WechatImage";
import { WechatVoice } from "./WechatVoice";
import type { WechatMediaState } from "./wechat-media-controller";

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

/**
 * One image or voice row in the conversation thread.
 *
 * The view is the SSR seam: it renders a single controller snapshot, so the
 * loading, ready, unsupported, and failed frames are reachable without the
 * preload bridge or a real decode. A ready image frame renders a bounded
 * thumbnail button whose local lightbox reuses the same data URL; a ready
 * voice frame renders its audio player. A payload renders only when
 * `isRenderableMediaResult` accepts it; anything else shows the
 * `WECHAT_MEDIA_UNSUPPORTED` fallback with the shared Retry copy and no `src`.
 * The container defers the read to the shared armed-media hook: a 100-message
 * page must not decode every image at once, so the read starts only after an
 * IntersectionObserver reports the row near the viewport (immediately when the
 * observer API is missing), and the controller is created per media id and
 * disposed on unmount so an answer that lands after the row left the screen is
 * ignored. Reads go through the shared bounded queue, so at most four rows
 * decode at the same time and a row that unmounts while queued never issues
 * its read.
 *
 * The row is strict: the thread renders this container only for image or
 * voice messages that carry a media id, and file/video rows keep the pending
 * placeholder. A failed read shows the stable WeChat code and the shared retry
 * copy through the shared media error frame, never a `src`; the payload is only
 * ever the service's bounded data URL on `<img>`/`<audio>`, so no message field
 * is an HTML injection path.
 */
export type WechatMediaViewProps = {
  kind: "image" | "voice";
  /** The row id; seeds the voice bubble's deterministic waveform. */
  messageId: string;
  sender: string;
  state: WechatMediaState;
  onRetry: () => void;
};

export function WechatMediaView({
  kind,
  messageId,
  sender,
  state,
  onRetry,
}: WechatMediaViewProps) {
  const { t } = useTranslation();
  if (state.phase === "ready" && state.result) {
    if (!isRenderableMediaResult(state.result, kind)) {
      return <MediaErrorFrame code="WECHAT_MEDIA_UNSUPPORTED" onRetry={onRetry} />;
    }
    if (kind === "image") {
      const tier =
        state.result.tier === "hd" ||
        state.result.tier === "orig" ||
        state.result.tier === "thumb"
          ? state.result.tier
          : undefined;
      const degradedReason =
        state.result.degradedReason === "ffmpeg-missing" ||
        state.result.degradedReason === "hevc-decode-failed"
          ? state.result.degradedReason
          : undefined;
      return (
        <WechatImage
          src={state.result.dataUrl}
          sender={sender}
          tier={tier}
          degradedReason={degradedReason}
        />
      );
    }
    return (
      <WechatVoice
        messageId={messageId}
        sender={sender}
        src={state.result.dataUrl}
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

/**
 * Module-level loader: the armed-media hook keys its controller memo on it, so
 * it keeps one stable identity across renders. The controller names one media
 * id; the data client takes the typed query.
 */
function loadImageMedia(mediaId: string) {
  return wechatDataApi.media({ mediaId });
}

export function WechatMedia({ message }: WechatMediaProps) {
  const mediaId = message.mediaId ?? "";
  const kind = message.kind === "image" ? "image" : "voice";
  const { hostRef, state, retry } = useArmedMedia(mediaId, loadImageMedia);

  return (
    <div ref={hostRef} className="wechat-media" data-media-kind={kind}>
      <WechatMediaView
        kind={kind}
        messageId={message.id}
        sender={message.sender}
        state={state}
        onRetry={retry}
      />
    </div>
  );
}
