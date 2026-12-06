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
const inFlight = new Map<string, Promise<WechatContactAvatar | null>>();
const pending: Array<() => void> = [];
let activeLoads = 0;

/** At most four avatar reads at once; a directory scroll cannot flood the DB. */
function runLimited<T>(task: () => Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const run = () => {
      activeLoads += 1;
      task()
        .then(resolve, reject)
        .finally(() => {
          activeLoads -= 1;
          pending.shift()?.();
        });
    };
    if (activeLoads < 4) run();
    else pending.push(run);
  });
}

function loadAvatar(
  username: string,
  api: WechatDataApi,
): Promise<WechatContactAvatar | null> {
  if (cache.has(username)) return Promise.resolve(cache.get(username) ?? null);
  const existing = inFlight.get(username);
  if (existing) return existing;
  const promise = runLimited(() => api.contactAvatar({ username }))
    .then((avatar) => {
      const safe = isRenderableContactAvatar(avatar) ? avatar : null;
      cache.set(username, safe);
      return safe;
    })
    .catch(() => {
      cache.set(username, null);
      return null;
    })
    .finally(() => {
      inFlight.delete(username);
    });
  inFlight.set(username, promise);
  return promise;
}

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
    void loadAvatar(username, api).then((avatar) => {
      if (active) setState({ key: username, avatar });
    });
    return () => {
      active = false;
    };
  }, [username, api]);

  return state.key === username ? state.avatar : null;
}
