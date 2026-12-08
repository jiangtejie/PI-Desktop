/**
 * Image tier rules. File-name mapping, the best-available order, and the
 * degradation reason are pure, so every branch is reachable with synthetic
 * names; no account data or media bytes are involved.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  tierForFile,
  tierRank,
  orderImageCandidates,
  degradedReasonFor,
} = require("./image-tier.cjs");

test("file suffixes map to wechat's three tiers", () => {
  assert.equal(tierForFile("C:/wx/msg/attach/a/2026-12/Img/abc_h.dat"), "hd");
  assert.equal(tierForFile("C:/wx/msg/attach/a/2026-12/Img/abc_t.dat"), "thumb");
  assert.equal(tierForFile("C:/wx/msg/attach/a/2026-12/Img/abc.dat"), "orig");
  assert.equal(tierForFile("C:/wx/msg/attach/a/2026-12/Img/ABC_H.DAT"), "hd");
  assert.equal(tierForFile(undefined), "orig");
});

test("tiers rank hd over original over thumbnail", () => {
  assert.equal(tierRank("hd"), 0);
  assert.equal(tierRank("orig"), 1);
  assert.equal(tierRank("thumb"), 2);
  assert.equal(tierRank("unknown"), 3, "an unknown tier only ever falls back");
});

test("candidates are tried best-available first, size only breaks ties", () => {
  const ordered = orderImageCandidates([
    { file: "abc_t.dat", size: 900_000 },
    { file: "abc.dat", size: 80_000 },
    { file: "abc_h.dat", size: 3_000_000 },
  ]);
  assert.deepEqual(
    ordered.map((entry) => entry.file),
    ["abc_h.dat", "abc.dat", "abc_t.dat"],
    "a large thumbnail never outranks the default image",
  );
  const sameTier = orderImageCandidates([
    { file: "x.dat", size: 10 },
    { file: "y.dat", size: 20 },
  ]);
  assert.deepEqual(sameTier.map((entry) => entry.file), ["y.dat", "x.dat"]);
});

test("a degradation reason appears only when a better tier existed", () => {
  assert.equal(
    degradedReasonFor({ deliveredTier: "hd", betterTierExisted: false, ffmpegAvailable: true }),
    undefined,
  );
  assert.equal(
    degradedReasonFor({ deliveredTier: "thumb", betterTierExisted: false, ffmpegAvailable: false }),
    undefined,
  );
  assert.equal(
    degradedReasonFor({ deliveredTier: "thumb", betterTierExisted: true, ffmpegAvailable: false }),
    "ffmpeg-missing",
  );
  assert.equal(
    degradedReasonFor({ deliveredTier: "orig", betterTierExisted: true, ffmpegAvailable: true }),
    "hevc-decode-failed",
  );
});
