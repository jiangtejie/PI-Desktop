/**
 * Framework-free state for one message row's media load.
 *
 * The Conversations workbench renders images and voice notes per row, and each
 * row owns exactly one media read: the controller starts idle, loads once on
 * the row's first request, and keeps a stable failure code so the row can show
 * the same copy the rest of the WeChat surface uses. A generation counter makes
 * every in-flight answer stale the moment a newer attempt starts, so a slow
 * earlier request can never overwrite a retry's outcome. Disposing (the row
 * unmounted because the session or message page changed) drops every listener
 * and makes the current attempt stale, but it is not terminal: React
 * StrictMode replays setup→cleanup→setup with the same memoized controller, so
 * `start` revives a row that was still loading (or failed) by starting a fresh
 * generation, while a row that already reached `ready` keeps its result and is
 * not refetched. `load` is injected so the controller stays free of the data
 * API and of React, and it is invoked
 * through a promise hop so a synchronous throw is contained and lands on the
 * same error path as a rejection instead of escaping the caller still showing
 * `loading`.
 */
import type { WechatMediaResult } from "@pi-desktop/shared";
import { readWechatErrorCode } from "../wechat-api";

export type WechatMediaState = {
  phase: "idle" | "loading" | "ready" | "error";
  result: WechatMediaResult | null;
  errorCode: string | null;
};

export type WechatMediaController = {
  subscribe(listener: () => void): () => void;
  getState(): WechatMediaState;
  start(): void;
  retry(): void;
  dispose(): void;
};

export function createWechatMediaController(
  mediaId: string,
  load: (mediaId: string) => Promise<WechatMediaResult>,
): WechatMediaController {
  let state: WechatMediaState = { phase: "idle", result: null, errorCode: null };
  let generation = 0;
  let disposed = false;
  const listeners = new Set<() => void>();
  const publish = (next: WechatMediaState) => {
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
    void Promise.resolve()
      .then(() => load(mediaId))
      .then((result) => {
        if (disposed || token !== generation) return;
        publish({ phase: "ready", result, errorCode: null });
      })
      .catch((error: unknown) => {
        if (disposed || token !== generation) return;
        publish({
          phase: "error",
          result: null,
          errorCode: readWechatErrorCode(error) ?? "WECHAT_MEDIA_UNAVAILABLE",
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
