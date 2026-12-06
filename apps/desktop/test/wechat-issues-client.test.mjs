import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("the typed client uses only the issue channels through invokeWechat", async () => {
  const api = await readFile(new URL("../src/features/wechat/issues/wechat-issues-api.ts", import.meta.url), "utf8");
  for (const channel of ["wechatIssuesList", "wechatIssuesWatchList", "wechatIssuesWatchSet", "wechatIssuesSetStatus", "wechatIssuesAnalyze"]) {
    assert.match(api, new RegExp(channel), channel);
  }
  assert.match(api, /invokeWechat\(/);
  assert.doesNotMatch(api, /window\.piDesktop/);
});

test("the hook polls with cleanup and guards stale answers", async () => {
  const hook = await readFile(new URL("../src/features/wechat/issues/use-wechat-issues.ts", import.meta.url), "utf8");
  assert.match(hook, /setInterval\(refresh, refreshMs \?\? 60_000\)/);
  assert.match(hook, /clearInterval\(handle\)/);
  assert.match(hook, /generation/, "stale answers are dropped by generation");
});
