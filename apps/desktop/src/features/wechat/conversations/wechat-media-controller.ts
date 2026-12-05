/**
 * Framework-free state for one message row's media load.
 *
 * The Conversations workbench renders images, voice notes, and cached videos
 * per row, and each row owns exactly one media read: the controller starts
 * idle, loads once on the row's first request, and keeps a stable failure code
 * so the row can show the same copy the rest of the WeChat surface uses. The
 * controller is generic over the payload type (an image/voice decode result or
 * a video stream descriptor) so both rows share one load/retry/dispose state
 * machine instead of a second parallel implementation. A generation counter
 * makes every in-flight answer stale the moment a newer attempt starts, so a
 * slow earlier request can never overwrite a retry's outcome. Disposing (the
 * row unmounted because the session or message page changed) drops every
 * listener and makes the current attempt stale, but it is not terminal: React
 * StrictMode replays setup→cleanup→setup with the same memoized controller, so
 * `start` revives a row that was still loading (or failed) by starting a fresh
 * generation, while a row that already reached `ready` keeps its result and is
 * not refetched.
 *
 * `load` is injected so the controller stays free of the data API and of
 * React, and it runs through an injected `MediaRequestScheduler`. The default
 * scheduler is the immediate one — a single promise hop that contains a
 * synchronous throw and lands it on the same error path as a rejection instead
 * of escaping the caller still showing `loading`; the workbench passes its
 * shared bounded queue instead, so a page of newly visible rows cannot flood
 * the host with reads. Because a queued read can wait behind other rows, the
 * scheduled task re-checks the disposal/generation guard immediately before
 * calling `load`: a row that unmounted while queued issues no host read, and
 * its task resolves to `null`, which the controller ignores rather than
 * publishing as ready.
 *
 * A failure publishes a stable code only when the rejection actually carries a
 * WeChat code (`WECHAT_*`). Any other rejection — for example a host contract
 * error such as `INVALID_ARGUMENT` or `NOT_FOUND` — is normalized to
 * `WECHAT_MEDIA_UNAVAILABLE`, so the row never renders an unmapped code.
 */
import type { WechatMediaResult } from "@pi-desktop/shared";
import { readWechatErrorCode } from "../wechat-api";
import type { MediaRequestScheduler } from "./wechat-media-queue";

export type MediaState<T> = {
  phase: "idle" | "loading" | "ready" | "error";
  result: T | null;
  errorCode: string | null;
};

export type MediaController<T> = {
  subscribe(listener: () => void): () => void;
  getState(): MediaState<T>;
  start(): void;
  retry(): void;
  dispose(): void;
};

/** Image and voice rows keep their historical names as type aliases. */
export type WechatMediaState = MediaState<WechatMediaResult>;
export type WechatMediaController = MediaController<WechatMediaResult>;

/** One promise hop: schedules the task out of the caller's stack. */
const immediateMediaScheduler: MediaRequestScheduler = (task) =>
  Promise.resolve().then(task);

export function createMediaController<T>(
  mediaId: string,
  load: (mediaId: string) => Promise<T>,
  schedule: MediaRequestScheduler = immediateMediaScheduler,
): MediaController<T> {
  let state: MediaState<T> = { phase: "idle", result: null, errorCode: null };
  let generation = 0;
  let disposed = false;
  const listeners = new Set<() => void>();
  const publish = (next: MediaState<T>) => {
    if (disposed) return;
    state = next;
    for (const listener of listeners) listener();
  };
  const run = () => {
    // A revival restarts from a clean generation: the disposal that preceded
    // it already invalidated the old attempt, and the new token invalidates
    // every answer the pre-dispose load could still deliver.
    disposed = false;
    const token = ++generation;
    publish({ phase: "loading", result: null, errorCode: null });
    void schedule(async () => {
      // A queued read reaches its turn only after the row unmounted or a
      // newer attempt superseded it; issuing `load` then would spend a host
      // decode on a row that can no longer show it, so the task stays a
      // silent `null` instead.
      if (disposed || token !== generation) return null;
      return load(mediaId);
    })
      .then((result) => {
        if (disposed || token !== generation) return;
        if (result === null) return;
        publish({ phase: "ready", result, errorCode: null });
      })
      .catch((error: unknown) => {
        if (disposed || token !== generation) return;
        const code = readWechatErrorCode(error);
        publish({
          phase: "error",
          result: null,
          errorCode:
            code !== null && code.startsWith("WECHAT_")
              ? code
              : "WECHAT_MEDIA_UNAVAILABLE",
        });
      });
  };
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getState: () => state,
    start() {
      if (disposed) {
        disposed = false;
        if (state.phase !== "ready") run();
        return;
      }
      if (state.phase === "idle") run();
    },
    retry() {
      disposed = false;
      run();
    },
    dispose() {
      disposed = true;
      listeners.clear();
      generation += 1;
    },
  };
}

/** Thin alias so existing image/voice call sites and tests are unchanged. */
export function createWechatMediaController(
  mediaId: string,
  load: (mediaId: string) => Promise<WechatMediaResult>,
  schedule?: MediaRequestScheduler,
): WechatMediaController {
  return createMediaController(mediaId, load, schedule);
}
