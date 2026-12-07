import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { WechatMessageSummary, WechatVideoResult } from "@pi-desktop/shared";
import { IconPlay } from "../../../components/icons";
import { wechatDataApi } from "../wechat-data-api";
import { MediaErrorFrame } from "./media-error-frame";
import { formatMediaDuration } from "./media-duration";
import type { MediaState } from "./wechat-media-controller";
import { useArmedMedia } from "./use-armed-media";

/**
 * The only URL shape a cached video may play through (ADR 0350): the host-owned
 * token scheme with the 32-lowercase-hex token as authority. Nothing else is a
 * video source the renderer may hand Chromium.
 */
const VIDEO_URL_PATTERN = /^pi-wechat-media:\/\/[0-9a-f]{32}$/;

/** Exact minted URL length: 18-character scheme prefix plus 32 hex chars. */
const VIDEO_URL_LENGTH = 50;

/** Bounded poster payload: exactly a base64 jpeg/png/webp data URL. */
const POSTER_URL_PATTERN = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
const POSTER_URL_MAX_LENGTH = 700_000;

/**
 * Whether a ready payload's poster may reach an `<img>`.
 *
 * The typed channel already bounds the poster in Main, but it crosses untyped
 * IPC data, so the view checks the shape again: only a base64 jpeg/png/webp
 * data URL at or under the payload bound becomes a source.
 */
export function isRenderableVideoPoster(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= POSTER_URL_MAX_LENGTH &&
    POSTER_URL_PATTERN.test(value)
  );
}

/**
 * Whether a ready payload can be handed to `<video>` for this row.
 *
 * The typed channel already returns `WechatVideoResult`, but it crosses untyped
 * IPC data, so the view checks it again: the payload must be a video, carry the
 * service's MP4 MIME, and point at a minted token URL. A payload that fails
 * falls back to the stable unsupported copy instead of a video element that
 * would attempt a foreign scheme or path. The URL check demands the exact
 * minted length and no whitespace: JavaScript `$` also matches just before a
 * trailing line terminator, so the pattern alone would accept a token URL with
 * a newline appended.
 */
export function isRenderableVideoResult(result: WechatVideoResult): boolean {
  if (result.kind !== "video") return false;
  if (typeof result.mime !== "string" || result.mime.toLowerCase() !== "video/mp4") {
    return false;
  }
  if (typeof result.url !== "string") return false;
  if (result.url.length !== VIDEO_URL_LENGTH) return false;
  if (/\s/.test(result.url)) return false;
  return VIDEO_URL_PATTERN.test(result.url);
}

/**
 * One cached-video row in the conversation thread.
 *
 * The view is the SSR seam: it renders a single controller snapshot plus the
 * playback flag, so the loading, ready, unsupported, failed, and
 * playback-failed frames are reachable without the preload bridge or a real
 * decode. A ready frame renders the player only when
 * `isRenderableVideoResult` accepts the payload; anything else shows the
 * `WECHAT_MEDIA_UNSUPPORTED` fallback with the shared Retry copy and no `src`.
 * The player is explicitly user-started (`preload="metadata"`, no autoplay) and
 * carries the sender in its accessible name. A player element error — the
 * stream token expired, the host restarted, or the source failed to decode —
 * is a first-class playback failure: the view reports it through
 * `onPlaybackError` and, once the container flags it, replaces the element
 * with the `WECHAT_MEDIA_UNAVAILABLE` frame and the shared Retry, so a dead
 * player never keeps a stale source on screen.
 *
 * The container defers the read to the shared armed-media hook: a page of
 * video rows must not mint and open every stream at once, so the read starts
 * only after an IntersectionObserver reports the row near the viewport
 * (immediately when the observer API is missing), the controller is created
 * per media id through the shared generic state machine and disposed on
 * unmount, and reads go through the shared bounded queue so video streams
 * cannot starve image/voice decodes. The container also owns the playback
 * failure: it resets the flag whenever the result URL changes (a fresh token
 * is a fresh source) and clears it before Retry, whose fresh `video` read
 * re-mints the token. The thread renders this container only for video
 * messages that carry a media id; a video without one keeps the pending
 * placeholder.
 */
export type WechatVideoViewProps = {
  sender: string;
  state: MediaState<WechatVideoResult>;
  playbackFailed: boolean;
  /** Declared clip length; the chip stays off without a usable value. */
  durationSec?: number;
  /** The reader started playback from the poster frame. */
  playing: boolean;
  onPlay: () => void;
  /** The poster image failed to decode; the player replaces it. */
  posterFailed: boolean;
  onPosterError: () => void;
  onPlaybackError: () => void;
  onRetry: () => void;
};

export function WechatVideoView({
  sender,
  state,
  playbackFailed,
  durationSec,
  playing,
  onPlay,
  posterFailed,
  onPosterError,
  onPlaybackError,
  onRetry,
}: WechatVideoViewProps) {
  const { t } = useTranslation();
  if (state.phase === "ready" && state.result) {
    if (playbackFailed) {
      return <MediaErrorFrame code="WECHAT_MEDIA_UNAVAILABLE" onRetry={onRetry} />;
    }
    if (!isRenderableVideoResult(state.result)) {
      return <MediaErrorFrame code="WECHAT_MEDIA_UNSUPPORTED" onRetry={onRetry} />;
    }
    const posterDataUrl = isRenderableVideoPoster(state.result.posterDataUrl)
      ? state.result.posterDataUrl
      : undefined;
    const durationLabel = formatMediaDuration(durationSec);
    if (!playing && !posterFailed && posterDataUrl) {
      return (
        <button
          type="button"
          className="wechat-media-poster"
          onClick={onPlay}
          aria-label={t("privateDomain.conversations.mediaVideoPlay", { sender })}
        >
          <img
            className="wechat-media-poster-image"
            src={posterDataUrl}
            alt=""
            draggable={false}
            onError={onPosterError}
          />
          <span className="wechat-media-poster-play" aria-hidden>
            <IconPlay size={18} />
          </span>
          {durationLabel ? (
            <span className="wechat-media-duration">{durationLabel}</span>
          ) : null}
        </button>
      );
    }
    return (
      <video
        className="wechat-media-video"
        src={state.result.url}
        controls
        autoPlay={playing || undefined}
        preload="metadata"
        aria-label={t("privateDomain.conversations.mediaVideoLabel", { sender })}
        onError={onPlaybackError}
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
      {t("privateDomain.conversations.mediaLoadingVideo")}
    </p>
  );
}

export type WechatVideoProps = {
  message: WechatMessageSummary;
};

/**
 * Module-level loader: the armed-media hook keys its controller memo on it, so
 * it keeps one stable identity across renders. A retry runs it again, which is
 * a fresh `video` read — that read re-mints the stream token after a playback
 * failure.
 */
function loadVideoMedia(mediaId: string) {
  return wechatDataApi.video({ mediaId });
}

export function WechatVideo({ message }: WechatVideoProps) {
  const mediaId = message.mediaId ?? "";
  const { hostRef, state, retry } = useArmedMedia(mediaId, loadVideoMedia);
  const [playbackFailed, setPlaybackFailed] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [posterFailed, setPosterFailed] = useState(false);
  // The result URL is the stream identity: a new token (or a cleared result)
  // means a new source, so an earlier element failure and the poster tap must
  // not stick to it.
  const resultUrl =
    state.phase === "ready" && state.result ? state.result.url : null;
  useEffect(() => {
    setPlaybackFailed(false);
    setPlaying(false);
    setPosterFailed(false);
  }, [resultUrl]);
  const handleRetry = () => {
    // Clear the failure before re-reading: the read re-mints the token, and
    // the loading frame must not sit behind a stale unavailable frame.
    setPlaybackFailed(false);
    retry();
  };

  return (
    <div ref={hostRef} className="wechat-media" data-media-kind="video">
      <WechatVideoView
        sender={message.sender}
        state={state}
        playbackFailed={playbackFailed}
        durationSec={message.videoDurationSec}
        playing={playing}
        onPlay={() => setPlaying(true)}
        posterFailed={posterFailed}
        onPosterError={() => setPosterFailed(true)}
        onPlaybackError={() => setPlaybackFailed(true)}
        onRetry={handleRetry}
      />
    </div>
  );
}
