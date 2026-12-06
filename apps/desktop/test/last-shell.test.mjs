import assert from "node:assert/strict";
import { register } from "node:module";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

register(pathToFileURL(join(import.meta.dirname, "helpers/ts-import-hooks.mjs")));

const {
  LAST_SHELL_STORAGE_KEY,
  lastShellForPage,
  readLastShell,
  writeLastShell,
} = await import("../src/lib/last-shell.ts");

function memoryStorage() {
  const values = new Map();
  return {
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => values.set(key, String(value)),
    values,
  };
}

test("only the two shell destinations produce a remembered shell", () => {
  assert.equal(lastShellForPage("chat"), "chat");
  assert.equal(lastShellForPage("conversations"), "conversations");
  assert.equal(lastShellForPage("customers"), "conversations");
  assert.equal(lastShellForPage("monitor"), "conversations");
  assert.equal(lastShellForPage("data"), "conversations");
  assert.equal(lastShellForPage("scheduled"), null);
  assert.equal(lastShellForPage("plugins"), null);
  assert.equal(lastShellForPage("pluginView"), null);
});

test("a written shell round-trips through the store", () => {
  const storage = memoryStorage();
  assert.equal(readLastShell(storage), null);
  writeLastShell("chat", storage);
  assert.equal(storage.values.get(LAST_SHELL_STORAGE_KEY), "chat");
  assert.equal(readLastShell(storage), "chat");
});

test("unknown, corrupt, or absent values fall back to the product home", () => {
  const storage = memoryStorage();
  storage.setItem(LAST_SHELL_STORAGE_KEY, "monitor");
  assert.equal(readLastShell(storage), null);
  storage.setItem(LAST_SHELL_STORAGE_KEY, "  chat  ");
  assert.equal(readLastShell(storage), null);
  assert.equal(readLastShell(null), null);
});

test("a blocked store never throws", () => {
  const blocked = {
    getItem: () => {
      throw new Error("blocked");
    },
    setItem: () => {
      throw new Error("blocked");
    },
  };
  assert.equal(readLastShell(blocked), null);
  assert.doesNotThrow(() => writeLastShell("chat", blocked));
});
