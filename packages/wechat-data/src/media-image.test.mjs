/**
 * Image lookup freshness: the media index is built once per account, so an
 * image DAT cached after that build (the normal case for live traffic) must
 * still be found. Synthetic account trees only; no real account data or bytes.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const REAL_MODULE = require.resolve("./real.cjs");

// Synthetic 64-hex value only; no real account key.
const KEY_A = "1".repeat(64);
const MD5_A = "abcdef0123456789abcdef0123456789";
const MD5_B = "bcdefa0123456789abcdef0123456789";
const MD5_C = "cdefab0123456789abcdef0123456789";

/** A fresh adapter instance so cached options and the media index do not leak. */
function freshReal() {
  delete require.cache[REAL_MODULE];
  return require(REAL_MODULE);
}

function connect(real, accountRoot) {
  real.configure({
    dataRoot: accountRoot,
    keyRing: { version: 1, keys: { "session/session.db": KEY_A } },
    imageKeys: { xorKey: 18, aesKey: "0123456789abcdef" },
  });
}

/** Synthetic JPEG magic bytes; the v3 plain path returns them unchanged. */
function jpegBytes(size = 64) {
  const header = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
  return Buffer.concat([header, Buffer.alloc(Math.max(0, size - header.length), 0x20)]);
}

function makeAccount(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "wechat-image-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const accountRoot = path.join(base, "wxid_synthetic");
  const imageDir = path.join(accountRoot, "msg", "attach", "chat", "2026-12", "Img");
  fs.mkdirSync(path.join(accountRoot, "db_storage"), { recursive: true });
  fs.mkdirSync(imageDir, { recursive: true });
  return { accountRoot, imageDir };
}

function writeImage(imageDir, md5) {
  fs.writeFileSync(path.join(imageDir, `${md5}.dat`), jpegBytes());
}

test("finds an image cached after the media index was built", (t) => {
  const { accountRoot, imageDir } = makeAccount(t);
  writeImage(imageDir, MD5_A);
  const real = freshReal();
  connect(real, accountRoot);
  // Warm the index with the existing image so the next lookup reads the cache.
  real.mediaImage({ content: MD5_A });

  writeImage(imageDir, MD5_B);
  const result = real.mediaImage({ content: MD5_B });
  assert.equal(result.kind, "image");
  assert.equal(result.mime, "image/jpeg");
  assert.equal(result.tier, "orig");
});

test("a miss refreshes the index so a later cached image is visible", (t) => {
  const { accountRoot, imageDir } = makeAccount(t);
  writeImage(imageDir, MD5_A);
  const real = freshReal();
  connect(real, accountRoot);
  real.mediaImage({ content: MD5_A });

  assert.throws(
    () => real.mediaImage({ content: MD5_C }),
    (error) => error?.code === "WECHAT_MEDIA_UNAVAILABLE",
  );
  writeImage(imageDir, MD5_C);
  const result = real.mediaImage({ content: MD5_C });
  assert.equal(result.kind, "image");
  assert.equal(result.tier, "orig");
});
