import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

register(pathToFileURL(join(import.meta.dirname, "helpers/ts-import-hooks.mjs")));

// The store slices read renderer preferences through `localStorage` both at
// import time and during bootstrap; install the same in-memory shim the other
// store tests use so the bootstrap state is deterministic.
const previousLocalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
const storedValues = new Map();
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  writable: true,
  value: {
    getItem: (key) => (storedValues.has(key) ? storedValues.get(key) : null),
    setItem: (key, value) => storedValues.set(key, String(value)),
  },
});
test.after(() => {
  if (previousLocalStorage) {
    Object.defineProperty(globalThis, "localStorage", previousLocalStorage);
  } else {
    delete globalThis.localStorage;
  }
});

const {
  DEFAULT_PRIVATE_DOMAIN_PAGE,
  PRIVATE_DOMAIN_PAGES,
  isPrivateDomainPage,
} = await import("../src/lib/private-domain-pages.ts");
const { createInitialState } = await import("../src/stores/slices/initial-state.ts");

test("private-domain page guard accepts exactly the product destinations", () => {
  for (const page of PRIVATE_DOMAIN_PAGES) assert.equal(isPrivateDomainPage(page), true);
  for (const page of ["chat", "scheduled", "plugins", "pluginView", "more", ""]) {
    assert.equal(isPrivateDomainPage(page), false);
  }
});

test("the product opens on Conversations", () => {
  assert.equal(DEFAULT_PRIVATE_DOMAIN_PAGE, "conversations");
});

test("the bootstrap state opens on Conversations", () => {
  const state = createInitialState();
  assert.equal(state.page, "conversations");
  assert.equal(state.navStack.length, 1);
  assert.equal(state.navStack[0].page, "conversations");
  assert.equal(state.navIndex, 0);
});
