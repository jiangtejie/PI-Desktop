/**
 * Conversations re-reads when the Settings overlay closes.
 *
 * Settings is a modal overlay that keeps Conversations mounted, so a connect
 * or disconnect performed in Settings -> WeChat would leave the surface on the
 * snapshot it read at mount. The transition hook runs the flow's passive
 * `sync` exactly on a true -> false `settingsOpen` edge; this suite drives the
 * real hook through the minimal React runtime, without a renderer or the
 * preload bridge.
 */
import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";

register(new URL("./helpers/react-alias-hooks.mjs", import.meta.url));
register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));

const { useSettingsCloseRefresh } = await import(
  "../src/features/wechat/conversations/use-settings-close-refresh.ts"
);
const stub = await import("./helpers/react-hook-stub.mjs");

function recordingFlow() {
  const reads = [];
  return {
    reads,
    flow: {
      sync: async () => {
        reads.push("sync");
      },
    },
  };
}

test("only the true -> false settings edge re-reads the snapshot", () => {
  const { flow, reads } = recordingFlow();
  stub.__mount(() => useSettingsCloseRefresh(flow, false));
  assert.deepEqual(reads, [], "a normal mount does not re-read");

  stub.__render(() => useSettingsCloseRefresh(flow, true));
  assert.deepEqual(reads, [], "opening the overlay does not re-read");

  stub.__render(() => useSettingsCloseRefresh(flow, true));
  assert.deepEqual(reads, [], "a re-render while the overlay stays open does not re-read");

  stub.__render(() => useSettingsCloseRefresh(flow, false));
  assert.deepEqual(reads, ["sync"], "closing the overlay re-reads the connection snapshot");

  stub.__render(() => useSettingsCloseRefresh(flow, false));
  assert.deepEqual(reads, ["sync"], "staying closed does not re-read again");
});

test("a surface mounted under the open overlay re-reads when it closes", () => {
  const { flow, reads } = recordingFlow();
  stub.__mount(() => useSettingsCloseRefresh(flow, true));
  assert.deepEqual(reads, []);

  stub.__render(() => useSettingsCloseRefresh(flow, true));
  stub.__render(() => useSettingsCloseRefresh(flow, false));
  assert.deepEqual(reads, ["sync"]);
});

test("each open/close cycle re-reads once", () => {
  const { flow, reads } = recordingFlow();
  stub.__mount(() => useSettingsCloseRefresh(flow, false));
  stub.__render(() => useSettingsCloseRefresh(flow, true));
  stub.__render(() => useSettingsCloseRefresh(flow, false));
  stub.__render(() => useSettingsCloseRefresh(flow, true));
  stub.__render(() => useSettingsCloseRefresh(flow, false));
  assert.deepEqual(reads, ["sync", "sync"]);
});
