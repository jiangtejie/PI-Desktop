import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { videoCandidate } = require("./real.cjs");

// Mirrors the service cap; synthetic sparse files keep the fixture cheap.
const VIDEO_MAX_BYTES = 512 * 1024 * 1024;
const MD5_A = "abcdef0123456789abcdef0123456789";
const MD5_B = "bcdefa0123456789abcdef0123456789";

/** Synthetic account tree only; never a real account directory or video. */
function makeAccount(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "wechat-video-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const accountRoot = path.join(base, "wxid_synthetic");
  fs.mkdirSync(path.join(accountRoot, "db_storage"), { recursive: true });
  fs.mkdirSync(path.join(accountRoot, "msg", "video", "2026-01"), { recursive: true });
  fs.mkdirSync(path.join(accountRoot, "msg", "attach"), { recursive: true });
  const cached = path.join(accountRoot, "msg", "video", "2026-01", `${MD5_A}.mp4`);
  fs.writeFileSync(cached, "synthetic-video-bytes");
  fs.writeFileSync(path.join(accountRoot, "msg", "attach", `${MD5_B}.mp4`), "attach-bytes");
  fs.writeFileSync(path.join(base, "outside.mp4"), "outside-bytes");
  return { base, accountRoot, cached };
}

function expectCode(fn, code) {
  assert.throws(fn, (error) => error?.code === code);
}

test("accepts a cached MP4 under msg/video with a relative descriptor", (t) => {
  const { accountRoot, cached } = makeAccount(t);
  const stat = fs.statSync(cached);
  const descriptor = videoCandidate(accountRoot, cached);
  assert.deepEqual(descriptor, {
    kind: "video",
    accountRoot: fs.realpathSync(accountRoot),
    relativePath: `msg/video/2026-01/${MD5_A}.mp4`,
    mime: "video/mp4",
    bytes: stat.size,
    mtimeMs: stat.mtimeMs,
  });
  assert.equal(descriptor.relativePath.includes("\\"), false, "posix separators only");
  assert.equal(
    JSON.stringify(descriptor).includes(JSON.stringify(cached)),
    false,
    "no absolute file path",
  );
});

test("rejects MP4 files outside msg/video", (t) => {
  const { base, accountRoot } = makeAccount(t);
  expectCode(
    () => videoCandidate(accountRoot, path.join(base, "outside.mp4")),
    "WECHAT_PERMISSION_DENIED",
  );
  expectCode(
    () => videoCandidate(accountRoot, path.join(accountRoot, "msg", "attach", `${MD5_B}.mp4`)),
    "WECHAT_PERMISSION_DENIED",
  );
});

test("accepts only the MP4 extension", (t) => {
  const { accountRoot } = makeAccount(t);
  const dir = path.join(accountRoot, "msg", "video", "2026-01");
  const datFile = path.join(dir, `${MD5_A}.dat`);
  fs.writeFileSync(datFile, "not-a-video");
  expectCode(() => videoCandidate(accountRoot, datFile), "WECHAT_MEDIA_UNSUPPORTED");

  const upper = path.join(dir, `${MD5_B}.MP4`);
  fs.writeFileSync(upper, "uppercase-extension");
  assert.equal(videoCandidate(accountRoot, upper).relativePath, `msg/video/2026-01/${MD5_B}.MP4`);
});

test("enforces the 512 MiB cap on cached video", (t) => {
  const { accountRoot } = makeAccount(t);
  const dir = path.join(accountRoot, "msg", "video", "2026-01");
  const oversized = path.join(dir, "oversized.mp4");
  fs.writeFileSync(oversized, "");
  fs.truncateSync(oversized, VIDEO_MAX_BYTES + 1);
  expectCode(() => videoCandidate(accountRoot, oversized), "WECHAT_MEDIA_UNAVAILABLE");

  const boundary = path.join(dir, "boundary.mp4");
  fs.writeFileSync(boundary, "");
  fs.truncateSync(boundary, VIDEO_MAX_BYTES);
  assert.equal(videoCandidate(accountRoot, boundary).bytes, VIDEO_MAX_BYTES);
});

test("rejects a symlink inside msg/video that escapes the cache", (t) => {
  const { base, accountRoot } = makeAccount(t);
  const link = path.join(accountRoot, "msg", "video", "2026-01", "escape.mp4");
  try {
    fs.symlinkSync(path.join(base, "outside.mp4"), link, "file");
  } catch (error) {
    if (error?.code === "EPERM") {
      t.skip("symlink creation requires privileges on this host");
      return;
    }
    throw error;
  }
  expectCode(() => videoCandidate(accountRoot, link), "WECHAT_PERMISSION_DENIED");
});

test("reports a missing cached file", (t) => {
  const { accountRoot } = makeAccount(t);
  const missing = path.join(accountRoot, "msg", "video", "2026-01", `${"c".repeat(32)}.mp4`);
  expectCode(() => videoCandidate(accountRoot, missing), "WECHAT_MEDIA_UNAVAILABLE");
});
