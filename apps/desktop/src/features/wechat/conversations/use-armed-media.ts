/**
 * Visibility-armed media load shared by the image/voice and video rows.
 *
 * A message page can mount up to a hundred media rows, so a row must not read
 * its payload — or mint a video stream — before it is near the viewport. The
 * hook creates one generic controller per media id behind the shared bounded
 * queue, arms the row from an IntersectionObserver with a 200px root margin
 * (immediately when the observer API is unavailable), starts the read only
 * after arming, and disposes the controller on unmount so an answer that lands
 * after the row left the screen (message page or session change) is ignored
 * instead of publishing.
 *
 * `load` is expected to be a module-level function: the controller memo keys on
 * it, so a loader rebuilt on every render would mint a new controller — and
 * repeat the host read — on every render. Disposal is not terminal: React
 * StrictMode replays setup→cleanup→setup with the same memoized controller, so
 * the start-after-armed effect revives a row that was still loading (or
 * failed) while a row that already reached `ready` keeps its result.
 */
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import {
  createMediaController,
  type MediaState,
} from "./wechat-media-controller";
import { wechatMediaRequestQueue } from "./wechat-media-queue";

export type ArmedMedia<T> = {
  /** Attach to the row's container; the observer watches this node. */
  hostRef: RefObject<HTMLDivElement | null>;
  state: MediaState<T>;
  /** Stable retry edge; a retry re-runs the loader in a fresh generation. */
  retry: () => void;
};

export function useArmedMedia<T>(
  mediaId: string,
  load: (mediaId: string) => Promise<T>,
): ArmedMedia<T> {
  const controller = useMemo(
    () => createMediaController<T>(mediaId, load, wechatMediaRequestQueue),
    [mediaId, load],
  );
  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getState,
    controller.getState,
  );
  const [armed, setArmed] = useState(false);
  const hostRef = useRef<HTMLDivElement>(null);

  useEffect(() => () => controller.dispose(), [controller]);
  useEffect(() => {
    if (armed) return;
    const node = hostRef.current;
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

  return { hostRef, state, retry: controller.retry };
}
