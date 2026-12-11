import assert from "node:assert/strict";
import test from "node:test";
import { isMediaPlaceholderText } from "../src/features/wechat/conversations/wechat-media-text.ts";

test("the cached file name and media labels never render as a caption", () => {
  const hash = "bd3f84a751aa8864c5fea0083380e8ea";
  assert.equal(isMediaPlaceholderText(`[图片] ${hash}`, "image"), true);
  assert.equal(isMediaPlaceholderText(hash, "image"), true);
  assert.equal(isMediaPlaceholderText("[图片]", "image"), true);
  assert.equal(isMediaPlaceholderText("photo.jpg", "image"), true);
  assert.equal(isMediaPlaceholderText("[语音] 0:12", "voice"), true);
  assert.equal(isMediaPlaceholderText("[视频] 00:07", "video"), true);
  assert.equal(
    isMediaPlaceholderText("report.pdf", "file"),
    false,
    "a file row without metadata keeps its name",
  );
  assert.equal(isMediaPlaceholderText("   ", "image"), true);
});

test("a real caption still renders", () => {
  assert.equal(isMediaPlaceholderText("Look at this.", "image"), false);
  assert.equal(isMediaPlaceholderText("收到，稍后给您回电", "image"), false);
  assert.equal(
    isMediaPlaceholderText("[图片] 今天到货了", "image"),
    false,
    "a label plus prose is a caption, not a cached file name",
  );
});
