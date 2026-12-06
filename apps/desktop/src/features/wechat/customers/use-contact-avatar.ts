import { useEffect, useState } from "react";
import type { WechatContactAvatar } from "@pi-desktop/shared";
import { wechatDataApi, type WechatDataApi } from "../wechat-data-api";

const AVATAR_MAX_BYTES = 512 * 1024;
const AVATAR_MIMES = new Set([
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
]);

/**
 * Re-check the avatar payload at the renderer boundary. The service already
 * bounds it, but it crosses untyped IPC data and becomes an `<img>` source:
 * only a data URL with an allowed image MIME and a bounded byte count may pass.
 */
export function isRenderableContactAvatar(
  avatar: WechatContactAvatar | null | undefined,
): avatar is WechatContactAvatar {
  if (!avatar) return false;
  if (!AVATAR_MIMES.has(avatar.mime)) return false;
  if (!Number.isFinite(avatar.bytes) || avatar.bytes <= 0 || avatar.bytes > AVATAR_MAX_BYTES) {
    return false;
  }
  return typeof avatar.dataUrl === "string" && avatar.dataUrl.startsWith("data:image/");
}

const cache = new Map<string, WechatContactAvatar | null>();

/**
 * The selected contact's local avatar, cached for the renderer session.
 *
 * The detail pane asks for one avatar at a time; a null answer (no local
 * head_image row, missing key, or unsupported image) is cached so switching
 * back does not re-read it. A stale answer from a previously selected contact
 * never reaches the new selection.
 */
export function useContactAvatar(
  username: string | null,
  api: WechatDataApi = wechatDataApi,
): WechatContactAvatar | null {
  const [state, setState] = useState<{
    key: string | null;
    avatar: WechatContactAvatar | null;
  }>({ key: null, avatar: null });

  useEffect(() => {
    if (!username) {
      setState({ key: null, avatar: null });
      return;
    }
    if (cache.has(username)) {
      setState({ key: username, avatar: cache.get(username) ?? null });
      return;
    }
    let active = true;
    setState({ key: username, avatar: null });
    void api
      .contactAvatar({ username })
      .then((avatar) => {
        const safe = isRenderableContactAvatar(avatar) ? avatar : null;
        cache.set(username, safe);
        if (active) setState({ key: username, avatar: safe });
      })
      .catch(() => {
        cache.set(username, null);
        if (active) setState({ key: username, avatar: null });
      });
    return () => {
      active = false;
    };
  }, [username, api]);

  return state.key === username ? state.avatar : null;
}
