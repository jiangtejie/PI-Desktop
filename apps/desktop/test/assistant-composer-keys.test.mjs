import assert from "node:assert/strict";
import test from "node:test";
import { assistantComposerSubmits } from "../src/features/wechat/conversations/assistant-composer-keys.ts";

const enter = (overrides = {}) => ({
  key: "Enter",
  shiftKey: false,
  metaKey: false,
  ctrlKey: false,
  ...overrides,
});

test("Enter-to-send on submits on a plain Enter", () => {
  assert.equal(assistantComposerSubmits(enter(), true), true);
});

test("Enter-to-send off keeps a plain Enter as a newline", () => {
  assert.equal(assistantComposerSubmits(enter(), false), false);
});

test("Enter-to-send off still submits on Cmd+Enter and Ctrl+Enter", () => {
  assert.equal(assistantComposerSubmits(enter({ metaKey: true }), false), true);
  assert.equal(assistantComposerSubmits(enter({ ctrlKey: true }), false), true);
});

test("Shift+Enter always inserts a newline", () => {
  assert.equal(assistantComposerSubmits(enter({ shiftKey: true }), true), false);
  assert.equal(assistantComposerSubmits(enter({ shiftKey: true }), false), false);
});

test("other keys never submit", () => {
  assert.equal(assistantComposerSubmits({ key: "a" }, true), false);
  assert.equal(assistantComposerSubmits({ key: "Escape" }, true), false);
});
