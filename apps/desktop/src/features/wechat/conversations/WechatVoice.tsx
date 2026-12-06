import {
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import { useTranslation } from "react-i18next";
import { wechatVoiceBars } from "./wechat-voice-bars";

/**
 * The voice bubble: one round play/pause button, a deterministic waveform
 * whose played portion doubles as the seek bar, and the duration.
 *
 * The decoded WAV payload is the same bounded data URL the previous native
 * `<audio controls>` consumed; the element itself stays hidden and this
 * surface owns the controls, so the bubble matches the thread's language
 * instead of the platform's media chrome. The waveform heights derive from
 * the message id (see `wechatVoiceBars`), so a row paints identically on
 * every render without storing waveform data.
 */
export type WechatVoiceProps = {
  messageId: string;
  sender: string;
  src: string;
};

function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "--:--";
  const total = Math.floor(seconds);
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return `${minutes}:${String(rest).padStart(2, "0")}`;
}

export function WechatVoice({ messageId, sender, src }: WechatVoiceProps) {
  const { t } = useTranslation();
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [duration, setDuration] = useState<number | null>(null);
  const [position, setPosition] = useState(0);
  const bars = useMemo(() => wechatVoiceBars(messageId), [messageId]);
  const ratio =
    duration !== null && duration > 0 ? Math.min(1, position / duration) : 0;

  const toggle = () => {
    const audio = audioRef.current;
    if (audio === null) return;
    if (audio.paused) {
      void audio.play().catch(() => setPlaying(false));
    } else {
      audio.pause();
    }
  };

  const seekTo = (seconds: number) => {
    const audio = audioRef.current;
    if (audio === null || duration === null) return;
    audio.currentTime = Math.max(0, Math.min(duration, seconds));
  };

  const handleWaveClick = (event: MouseEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || duration === null) return;
    seekTo(((event.clientX - rect.left) / rect.width) * duration);
  };

  const handleWaveKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (duration === null) return;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      seekTo(position - 5);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      seekTo(position + 5);
    } else if (event.key === "Home") {
      event.preventDefault();
      seekTo(0);
    } else if (event.key === "End") {
      event.preventDefault();
      seekTo(duration);
    }
  };

  const playedBars = Math.round(ratio * bars.length);

  return (
    <div className="wechat-voice">
      <button
        type="button"
        className={playing ? "wechat-voice-play is-playing" : "wechat-voice-play"}
        aria-label={t(
          playing
            ? "privateDomain.conversations.voicePause"
            : "privateDomain.conversations.voicePlay",
          { sender },
        )}
        onClick={toggle}
      >
        {playing ? (
          <svg viewBox="0 0 10 12" width="10" height="12" aria-hidden="true">
            <rect x="1" y="1" width="3" height="10" rx="1" fill="currentColor" />
            <rect x="6" y="1" width="3" height="10" rx="1" fill="currentColor" />
          </svg>
        ) : (
          <svg viewBox="0 0 10 12" width="10" height="12" aria-hidden="true">
            <path d="M1 0l9 6-9 6z" fill="currentColor" />
          </svg>
        )}
      </button>
      <div
        className="wechat-voice-wave"
        role="slider"
        tabIndex={0}
        aria-label={t("privateDomain.conversations.mediaVoiceLabel", { sender })}
        aria-valuemin={0}
        aria-valuemax={duration === null ? 0 : Math.round(duration)}
        aria-valuenow={Math.round(position)}
        aria-valuetext={formatClock(position)}
        onClick={handleWaveClick}
        onKeyDown={handleWaveKeyDown}
      >
        {bars.map((height, index) => (
          <i
            key={index}
            className={index < playedBars ? "is-played" : undefined}
            style={{ height: `${height}px` }}
            aria-hidden="true"
          />
        ))}
      </div>
      <span className="wechat-voice-duration" aria-hidden="true">
        {duration === null ? "--:--" : formatClock(duration)}
      </span>
      <audio
        ref={audioRef}
        className="wechat-voice-audio"
        src={src}
        preload="metadata"
        onLoadedMetadata={(event) => setDuration(event.currentTarget.duration)}
        onDurationChange={(event) => setDuration(event.currentTarget.duration)}
        onTimeUpdate={(event) => setPosition(event.currentTarget.currentTime)}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          setPlaying(false);
          setPosition(0);
        }}
        onError={() => setPlaying(false)}
      />
    </div>
  );
}
