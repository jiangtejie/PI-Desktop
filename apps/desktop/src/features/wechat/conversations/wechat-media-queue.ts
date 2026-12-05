/**
 * Bounded FIFO scheduler for per-row WeChat media reads.
 *
 * A bounded message page can mount up to a hundred media rows, and a fast
 * scroll can arm many of them in the same frame. Each armed row submits
 * exactly one host read, so without a shared bound the renderer would burst
 * the whole page at the data service. The queue keeps at most `maxConcurrent`
 * tasks running and starts the rest in submission order.
 *
 * Slots are released whenever the task settles — a resolution, a rejection,
 * or a synchronous throw — so one failed read can never wedge the queue.
 * `Promise.resolve().then(task)` gives every task its own promise hop, which
 * contains synchronous throws as rejections instead of letting them escape
 * the caller.
 */

/** The seam the controller uses; the default is the immediate scheduler. */
export type MediaRequestScheduler = <T>(task: () => Promise<T>) => Promise<T>;

/** Concurrent media reads allowed across the whole Conversations surface. */
export const WECHAT_MEDIA_MAX_CONCURRENT_READS = 4;

export function createMediaRequestQueue(
  maxConcurrent = WECHAT_MEDIA_MAX_CONCURRENT_READS,
): MediaRequestScheduler {
  const limit = Number.isFinite(maxConcurrent)
    ? Math.max(1, Math.floor(maxConcurrent))
    : WECHAT_MEDIA_MAX_CONCURRENT_READS;
  let running = 0;
  const waiting: Array<() => void> = [];
  const pump = () => {
    while (running < limit && waiting.length > 0) {
      const start = waiting.shift();
      start?.();
    }
  };
  return <T>(task: () => Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const run = () => {
        running += 1;
        Promise.resolve()
          .then(task)
          .then(resolve, reject)
          .finally(() => {
            running -= 1;
            pump();
          });
      };
      waiting.push(run);
      pump();
    });
}

/** The queue shared by every media row in the Conversations workbench. */
export const wechatMediaRequestQueue: MediaRequestScheduler =
  createMediaRequestQueue();
