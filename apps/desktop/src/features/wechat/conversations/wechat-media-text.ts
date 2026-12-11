import type { WechatMessageKind } from "@pi-desktop/shared";

/**
 * WeChat stores a media message's fallback text as a label plus the cached
 * file name (`[图片] bd3f…`, `[语音] 0:12`, …). The bubble renders the media
 * itself, so that fallback must not reach the conversation; a real caption
 * (ordinary prose) still does.
 */
const MEDIA_LABELS: Partial<Record<WechatMessageKind, string>> = {
  image: "[图片]",
  voice: "[语音]",
  video: "[视频]",
  file: "[文件]",
};

// WeChat media names are hashes or filenames with a media extension.
const MEDIA_FILE_NAME =
  /^(?:[0-9a-f-]{16,64}|[^\s]+)\.(?:dat|jpg|jpeg|png|gif|webp|heic|bmp|mp4|mov|silk|amr)$/i;
const MEDIA_HASH = /^[0-9a-f]{16,64}$/i;
const MEDIA_LABEL_ONLY = /^\[(?:图片|语音|视频|文件|动画表情)\]$/;
const VOICE_DURATION = /^\d{1,2}:\d{2}$/;

export function isMediaPlaceholderText(
  text: string,
  kind: WechatMessageKind,
): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0) return true;
  // A parsed file card renders its own name and never calls this helper; a
  // file row without metadata keeps its fallback name next to the placeholder.
  if (kind === "file") return false;
  if (MEDIA_LABEL_ONLY.test(trimmed)) return true;
  const label = MEDIA_LABELS[kind];
  const rest = label && trimmed.startsWith(label)
    ? trimmed.slice(label.length).trim()
    : trimmed;
  if (rest.length === 0) return true;
  if (MEDIA_HASH.test(rest) || MEDIA_FILE_NAME.test(rest)) return true;
  if ((kind === "voice" || kind === "video") && VOICE_DURATION.test(rest)) {
    return true;
  }
  return false;
}
