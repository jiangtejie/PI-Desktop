import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const rust = readFileSync(
  new URL("../../../crates/host-core/src/rpc/wechat_tools.rs", import.meta.url),
  "utf8",
);
const ts = readFileSync(
  new URL("../../../packages/agent-runtime/src/wechat-tools.ts", import.meta.url),
  "utf8",
);

test("Rust and TypeScript declare the same WeChat tools", () => {
  for (const name of [
    "wechat_list_sessions",
    "wechat_get_messages",
    "wechat_get_media",
  ]) {
    assert.match(rust, new RegExp(`"${name}"`));
    assert.match(ts, new RegExp(`"${name}"`));
  }
  assert.match(ts, /sessionId: Type\.String/);
  assert.match(ts, /mediaId: Type\.String/);
  assert.match(rust, /"required": \["sessionId"\]/);
  assert.match(rust, /"required": \["mediaId"\]/);
  assert.match(rust, /"risk": "medium"/);
});
