/**
 * The bounded media request queue: concurrency cap, FIFO start order, and slot
 * release on every settlement path (resolution, rejection, synchronous throw).
 *
 * The queue is framework-free and timer-free; synchronization uses deferred
 * promises and explicit microtask drains (setImmediate), never sleeps. Only
 * synthetic task labels appear here.
 */
import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

register(pathToFileURL(join(import.meta.dirname, "helpers/ts-import-hooks.mjs")));
const { createMediaRequestQueue, wechatMediaRequestQueue } = await import(
  "../src/features/wechat/conversations/wechat-media-queue.ts"
);

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Drain every queued microtask so started and settled tasks are observed. */
const flush = () => new Promise((resolve) => setImmediate(resolve));

test("a queue runs at most maxConcurrent tasks and starts the rest in submission order", async () => {
  const queue = createMediaRequestQueue(2);
  const gates = [];
  const started = [];
  const tasks = Array.from({ length: 4 }, (_, index) => {
    const gate = deferred();
    gates.push(gate);
    return queue(() => {
      started.push(index);
      return gate.promise;
    });
  });
  await flush();
  assert.deepEqual(started, [0, 1], "only two tasks may run at once");
  gates[0].resolve("first");
  await flush();
  assert.deepEqual(started, [0, 1, 2], "a freed slot starts the next task in order");
  gates[1].resolve("second");
  await flush();
  assert.deepEqual(started, [0, 1, 2, 3]);
  gates[2].resolve("third");
  gates[3].resolve("fourth");
  assert.deepEqual(await Promise.all(tasks), [
    "first",
    "second",
    "third",
    "fourth",
  ]);
});

test("a rejected task releases its slot for the next queued task", async () => {
  const queue = createMediaRequestQueue(1);
  const started = [];
  const failing = queue(() => {
    started.push("failing");
    return Promise.reject(new Error("synthetic failure"));
  });
  const next = queue(() => {
    started.push("next");
    return Promise.resolve("ok");
  });
  await assert.rejects(failing, /synthetic failure/);
  assert.equal(await next, "ok");
  assert.deepEqual(started, ["failing", "next"]);
});

test("a synchronous throw is contained in the task promise and releases its slot", async () => {
  const queue = createMediaRequestQueue(1);
  const started = [];
  let throwing;
  assert.doesNotThrow(() => {
    throwing = queue(() => {
      started.push("throwing");
      throw new Error("synchronous boom");
    });
  }, "a synchronous throw must not escape the scheduler");
  const next = queue(() => {
    started.push("next");
    return Promise.resolve("ok");
  });
  await assert.rejects(throwing, /synchronous boom/);
  assert.equal(await next, "ok");
  assert.deepEqual(started, ["throwing", "next"]);
});

test("the shared workbench queue caps concurrent reads at four", async () => {
  const gates = [];
  const started = [];
  let running = 0;
  let peak = 0;
  const tasks = Array.from({ length: 6 }, (_, index) => {
    const gate = deferred();
    gates.push(gate);
    return wechatMediaRequestQueue(() => {
      started.push(index);
      running += 1;
      peak = Math.max(peak, running);
      return gate.promise.finally(() => {
        running -= 1;
      });
    });
  });
  await flush();
  assert.deepEqual(started, [0, 1, 2, 3], "four reads may run at once");
  gates[0].resolve("0");
  await flush();
  assert.deepEqual(started, [0, 1, 2, 3, 4], "the fifth read waits for a slot");
  gates[1].resolve("1");
  await flush();
  assert.deepEqual(started, [0, 1, 2, 3, 4, 5]);
  gates[2].resolve("2");
  gates[3].resolve("3");
  gates[4].resolve("4");
  gates[5].resolve("5");
  assert.deepEqual(await Promise.all(tasks), ["0", "1", "2", "3", "4", "5"]);
  assert.equal(peak, 4, "the shared queue never exceeds four concurrent reads");
});
