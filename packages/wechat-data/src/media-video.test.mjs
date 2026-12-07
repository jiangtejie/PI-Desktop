import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const REAL_MODULE = require.resolve("./real.cjs");
const { videoCandidate, VIDEO_MAX_BYTES, VIDEO_POSTER_MAX_BYTES } = require("./real.cjs");

// Synthetic 64-hex value only; no real account key.
const KEY_A = "1".repeat(64);
const MD5_A = "abcdef0123456789abcdef0123456789";
const MD5_B = "bcdefa0123456789abcdef0123456789";
const MD5_C = "cdefab0123456789abcdef0123456789";
const MD5_D = "defabc0123456789abcdef0123456789";
const MD5_E = "efabcd0123456789abcdef0123456789";

/** A fresh adapter instance so cached options and the media index do not leak. */
function freshReal() {
  delete require.cache[REAL_MODULE];
  return require(REAL_MODULE);
}

/** Configure a fresh adapter against the synthetic account tree. */
function connect(real, accountRoot) {
  real.configure({
    dataRoot: accountRoot,
    keyRing: { version: 1, keys: { "session/session.db": KEY_A } },
  });
}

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

test("rejects a junction directory inside msg/video that escapes the cache", (t) => {
  const { base, accountRoot } = makeAccount(t);
  const outsideDir = path.join(base, "outside");
  fs.mkdirSync(outsideDir, { recursive: true });
  fs.writeFileSync(path.join(outsideDir, "escape.mp4"), "outside-bytes");
  const junction = path.join(accountRoot, "msg", "video", "escape");
  try {
    // Directory junctions are creatable without admin rights on Windows; most
    // POSIX hosts treat the type argument as a plain directory symlink.
    fs.symlinkSync(outsideDir, junction, "junction");
  } catch (error) {
    if (
      error?.code === "EPERM" ||
      error?.code === "EACCES" ||
      error?.code === "EINVAL" ||
      error?.code === "ENOTSUP"
    ) {
      t.skip("junction creation is not available on this host");
      return;
    }
    throw error;
  }
  expectCode(
    () => videoCandidate(accountRoot, path.join(junction, "escape.mp4")),
    "WECHAT_PERMISSION_DENIED",
  );
});

test("rejects a zero-byte cached video", async (t) => {
  const { accountRoot } = makeAccount(t);
  const empty = path.join(accountRoot, "msg", "video", "2026-01", `${MD5_E}.mp4`);
  fs.writeFileSync(empty, "");
  expectCode(() => videoCandidate(accountRoot, empty), "WECHAT_MEDIA_UNAVAILABLE");

  const real = freshReal();
  connect(real, accountRoot);
  await assert.rejects(
    real.mediaVideo({ content: MD5_E }),
    (error) => error?.code === "WECHAT_MEDIA_UNAVAILABLE",
  );
});

test("reports a missing cached file", (t) => {
  const { accountRoot } = makeAccount(t);
  const missing = path.join(accountRoot, "msg", "video", "2026-01", `${"c".repeat(32)}.mp4`);
  expectCode(() => videoCandidate(accountRoot, missing), "WECHAT_MEDIA_UNAVAILABLE");
});

test("skips an attach MP4 that matches the hint before the cached video", async (t) => {
  const { accountRoot } = makeAccount(t);
  // Same MD5 under msg/attach is indexed before msg/video; taking the first
  // candidate blindly would misreport the cached video as an escape.
  const decoy = path.join(accountRoot, "msg", "attach", `${MD5_A}.mp4`);
  fs.writeFileSync(decoy, "attach-decoy");
  expectCode(() => videoCandidate(accountRoot, decoy), "WECHAT_PERMISSION_DENIED");

  const real = freshReal();
  connect(real, accountRoot);
  const descriptor = await real.mediaVideo({ content: MD5_A });
  assert.equal(descriptor.relativePath, `msg/video/2026-01/${MD5_A}.mp4`);
  assert.equal(descriptor.accountRoot, fs.realpathSync(accountRoot));
});

test("reports UNAVAILABLE when every candidate is outside msg/video", async (t) => {
  const { accountRoot } = makeAccount(t);
  const decoy = path.join(accountRoot, "msg", "attach", `${MD5_E}.mp4`);
  fs.writeFileSync(decoy, "attach-only");

  const real = freshReal();
  connect(real, accountRoot);
  // The renderer only distinguishes "no cached video"; the specific
  // permission verdict stays on `videoCandidate` for direct checks.
  expectCode(() => videoCandidate(accountRoot, decoy), "WECHAT_PERMISSION_DENIED");
  await assert.rejects(
    real.mediaVideo({ content: MD5_E }),
    (error) => error?.code === "WECHAT_MEDIA_UNAVAILABLE",
  );
});

test("reports UNAVAILABLE when no cached MP4 matches the hint", async (t) => {
  const { accountRoot } = makeAccount(t);
  const real = freshReal();
  connect(real, accountRoot);

  await assert.rejects(
    real.mediaVideo({ content: MD5_D }),
    (error) => error?.code === "WECHAT_MEDIA_UNAVAILABLE",
  );
  await assert.rejects(
    real.mediaVideo({ content: "no media hint here" }),
    (error) => error?.code === "WECHAT_MEDIA_UNAVAILABLE",
  );

  const oversized = path.join(accountRoot, "msg", "video", "2026-01", `${"f".repeat(32)}.mp4`);
  fs.writeFileSync(oversized, "");
  fs.truncateSync(oversized, VIDEO_MAX_BYTES + 1);
  await assert.rejects(
    real.mediaVideo({ content: "f".repeat(32) }),
    (error) => error?.code === "WECHAT_MEDIA_UNAVAILABLE",
  );
});

test("finds a video cached after the media index was built", async (t) => {
  const { accountRoot } = makeAccount(t);
  const real = freshReal();
  connect(real, accountRoot);
  // Warm the index with the existing video so the next lookup reads the cache.
  await real.mediaVideo({ content: MD5_A });

  const late = path.join(accountRoot, "msg", "video", "2026-01", `${MD5_C}.mp4`);
  fs.writeFileSync(late, "late-bytes");
  const descriptor = await real.mediaVideo({ content: MD5_C });
  assert.equal(descriptor.relativePath, `msg/video/2026-01/${MD5_C}.mp4`);
});

test("a miss refreshes the index so a later cached video is visible", async (t) => {
  const { accountRoot } = makeAccount(t);
  const real = freshReal();
  connect(real, accountRoot);
  await real.mediaVideo({ content: MD5_A });

  await assert.rejects(
    real.mediaVideo({ content: MD5_D }),
    (error) => error?.code === "WECHAT_MEDIA_UNAVAILABLE",
  );
  const late = path.join(accountRoot, "msg", "video", "2026-01", `${MD5_D}.mp4`);
  fs.writeFileSync(late, "late-bytes");
  const descriptor = await real.mediaVideo({ content: MD5_D });
  assert.equal(descriptor.relativePath, `msg/video/2026-01/${MD5_D}.mp4`);
});

/** Synthetic JPEG magic bytes only; never a real thumbnail. */
function jpegBytes(size = 32) {
  const header = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
  const body = Buffer.alloc(Math.max(0, size - header.length), 0x20);
  return Buffer.concat([header, body]);
}

function videoDescriptor(hint) {
  return {
    packedInfoBase64: Buffer.from(`${hint}.dat`).toString("base64"),
    content: "",
  };
}

test("a cached plain thumbnail beside the video becomes the poster", async (t) => {
  const { accountRoot } = makeAccount(t);
  fs.writeFileSync(
    path.join(accountRoot, "msg", "attach", `${MD5_A}_thumb.jpg`),
    jpegBytes(),
  );
  const real = freshReal();
  connect(real, accountRoot);
  const result = await real.mediaVideo(videoDescriptor(MD5_A));
  assert.equal(result.kind, "video");
  assert.match(result.relativePath, /\.mp4$/);
  assert.equal(result.poster.mime, "image/jpeg");
  assert.match(result.poster.dataUrl, /^data:image\/jpeg;base64,/);
});

test("without a thumbnail the descriptor carries no poster", async (t) => {
  const { accountRoot } = makeAccount(t);
  const real = freshReal();
  connect(real, accountRoot);
  const result = await real.mediaVideo(videoDescriptor(MD5_A));
  assert.equal(result.kind, "video");
  assert.equal(result.poster, undefined);
});

test("an oversized or unrecognizable thumbnail is ignored", async (t) => {
  const { accountRoot } = makeAccount(t);
  fs.writeFileSync(
    path.join(accountRoot, "msg", "attach", `${MD5_A}_thumb.jpg`),
    Buffer.alloc(VIDEO_POSTER_MAX_BYTES + 1, 0xff),
  );
  fs.writeFileSync(
    path.join(accountRoot, "msg", "attach", `${MD5_A}_flat.jpg`),
    Buffer.alloc(64, 0x20),
  );
  const real = freshReal();
  connect(real, accountRoot);
  const result = await real.mediaVideo(videoDescriptor(MD5_A));
  assert.equal(result.kind, "video");
  assert.equal(result.poster, undefined);
});
