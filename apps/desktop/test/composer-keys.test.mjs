import assert from "node:assert/strict";
import test from "node:test";
import { composerSubmits } from "../src/features/wechat/conversations/composer-keys.ts";

const enter = (overrides = {}) => ({
  key: "Enter",
  shiftKey: false,
  metaKey: false,
  ctrlKey: false,
  ...overrides,
});

test("Enter-to-send on submits on a plain Enter", () => {
  assert.equal(composerSubmits(enter(), true), true);
});

test("Enter-to-send off keeps a plain Enter as a newline", () => {
  assert.equal(composerSubmits(enter(), false), false);
});

test("Enter-to-send off still submits on Cmd+Enter and Ctrl+Enter", () => {
  assert.equal(composerSubmits(enter({ metaKey: true }), false), true);
  assert.equal(composerSubmits(enter({ ctrlKey: true }), false), true);
});

test("Shift+Enter always inserts a newline", () => {
  assert.equal(composerSubmits(enter({ shiftKey: true }), true), false);
  assert.equal(composerSubmits(enter({ shiftKey: true }), false), false);
});

test("other keys never submit", () => {
  assert.equal(composerSubmits({ key: "a" }, true), false);
  assert.equal(composerSubmits({ key: "Escape" }, true), false);
});
