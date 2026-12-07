import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { register } from "node:module";
import test from "node:test";
import { pathToFileURL } from "node:url";

register(pathToFileURL(join(import.meta.dirname, "helpers/ts-import-hooks.mjs")));
const { discoverWechatRoots } = await import("../electron/main/wechat-data-roots.ts");

test("discovers only account folders that carry db_storage", () => {
  const root = mkdtempSync(join(tmpdir(), "pi-wechat-roots-"));
  try {
    const base = join(root, "xwechat_files");
    for (const [name, marker] of [
      ["wxid_beta", "db_storage"],
      ["wxid_alpha", "db_storage"],
      ["cache", null],
      ["wxid_no_db", "msg"],
    ]) {
      mkdirSync(join(base, name), { recursive: true });
      if (marker) mkdirSync(join(base, name, marker));
    }
    const list = discoverWechatRoots(root);
    assert.equal(list.baseRoot, base);
    assert.deepEqual(
      list.roots.map((entry) => entry.id),
      ["wxid_alpha", "wxid_beta"],
      "accounts sort by their label and cache/db-less folders are omitted",
    );
    assert.equal(list.roots[0].label, "wxid_alpha");
    assert.equal(list.roots[0].path, join(base, "wxid_alpha"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a missing xwechat_files folder is an empty list, not an error", () => {
  const root = mkdtempSync(join(tmpdir(), "pi-wechat-roots-"));
  try {
    assert.deepEqual(discoverWechatRoots(root), { baseRoot: null, roots: [] });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
