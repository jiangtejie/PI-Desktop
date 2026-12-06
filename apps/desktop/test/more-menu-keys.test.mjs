import assert from "node:assert/strict";
import test from "node:test";
import { nextMenuItemIndex } from "../src/features/wechat/shell/more-menu-keys.ts";

test("ArrowDown and ArrowUp wrap across the menu", () => {
  assert.equal(nextMenuItemIndex(0, 3, "ArrowDown"), 1);
  assert.equal(nextMenuItemIndex(2, 3, "ArrowDown"), 0);
  assert.equal(nextMenuItemIndex(0, 3, "ArrowUp"), 2);
  assert.equal(nextMenuItemIndex(2, 3, "ArrowUp"), 1);
});

test("Home and End jump to the menu edges", () => {
  assert.equal(nextMenuItemIndex(1, 3, "Home"), 0);
  assert.equal(nextMenuItemIndex(1, 3, "End"), 2);
});

test("no focus starts at the first or last item by direction", () => {
  assert.equal(nextMenuItemIndex(-1, 3, "ArrowDown"), 0);
  assert.equal(nextMenuItemIndex(-1, 3, "ArrowUp"), 2);
});

test("non-navigation keys and empty menus do nothing", () => {
  assert.equal(nextMenuItemIndex(0, 3, "Tab"), null);
  assert.equal(nextMenuItemIndex(0, 3, "Enter"), null);
  assert.equal(nextMenuItemIndex(0, 0, "ArrowDown"), null);
});
