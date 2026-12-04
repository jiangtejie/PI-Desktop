import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import scope from "./scope.cjs";

const { MAX_READ_BYTES, readFileInRoot, resolveInRoot } = scope;

function makeFixture() {
  const base = mkdtempSync(path.join(os.tmpdir(), "wechat-scope-"));
  const root = path.join(base, "root");
  const outside = path.join(base, "outside");
  mkdirSync(path.join(root, "sub"), { recursive: true });
  mkdirSync(outside, { recursive: true });
  writeFileSync(path.join(root, "fixture.txt"), "fixture");
  writeFileSync(path.join(root, "sub", "nested.txt"), "nested");
  writeFileSync(path.join(root, "large.txt"), "x".repeat(MAX_READ_BYTES + 1));
  writeFileSync(path.join(outside, "outside.txt"), "outside");

  let symlinkCreated = false;
  try {
    symlinkSync(
      path.join(outside, "outside.txt"),
      path.join(root, "link-outside.txt"),
      "file",
    );
    symlinkCreated = true;
  } catch {
    // Windows without Developer Mode cannot create symlinks.
  }

  return { base, root, outside, symlinkCreated };
}

function expectCode(fn, code) {
  assert.throws(fn, (error) => error && error.code === code);
}

test("reads a file inside the selected root", () => {
  const fixture = makeFixture();
  try {
    const result = readFileInRoot(fixture.root, "fixture.txt");
    assert.equal(result.content, "fixture");
  } finally {
    rmSync(fixture.base, { recursive: true, force: true });
  }
});

test("reads a nested file inside the selected root", () => {
  const fixture = makeFixture();
  try {
    const result = readFileInRoot(fixture.root, "sub/nested.txt");
    assert.equal(result.content, "nested");
  } finally {
    rmSync(fixture.base, { recursive: true, force: true });
  }
});

test("rejects a missing root", () => {
  expectCode(() => resolveInRoot("", "fixture.txt"), "WECHAT_PERMISSION_DENIED");
});

test("rejects lexical traversal", () => {
  const fixture = makeFixture();
  try {
    expectCode(
      () => resolveInRoot(fixture.root, "../outside/outside.txt"),
      "WECHAT_PERMISSION_DENIED",
    );
  } finally {
    rmSync(fixture.base, { recursive: true, force: true });
  }
});

test("rejects an absolute path", () => {
  const fixture = makeFixture();
  try {
    expectCode(
      () => resolveInRoot(fixture.root, realpathSync(path.join(fixture.outside, "outside.txt"))),
      "WECHAT_PERMISSION_DENIED",
    );
  } finally {
    rmSync(fixture.base, { recursive: true, force: true });
  }
});

test("reports a missing file", () => {
  const fixture = makeFixture();
  try {
    expectCode(() => resolveInRoot(fixture.root, "missing.txt"), "WECHAT_FILE_NOT_FOUND");
  } finally {
    rmSync(fixture.base, { recursive: true, force: true });
  }
});

test("rejects a file above the read limit", () => {
  const fixture = makeFixture();
  try {
    expectCode(() => resolveInRoot(fixture.root, "large.txt"), "WECHAT_FILE_TOO_LARGE");
  } finally {
    rmSync(fixture.base, { recursive: true, force: true });
  }
});

test("rejects a symlink that escapes the root", (t) => {
  const fixture = makeFixture();
  try {
    if (!fixture.symlinkCreated) {
      t.skip("symlink creation is unavailable on this host");
      return;
    }
    expectCode(
      () => resolveInRoot(fixture.root, "link-outside.txt"),
      "WECHAT_PERMISSION_DENIED",
    );
  } finally {
    rmSync(fixture.base, { recursive: true, force: true });
  }
});
