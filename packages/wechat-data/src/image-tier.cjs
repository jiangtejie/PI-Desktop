/**
 * WeChat image quality tiers and the "best available" order.
 *
 * WeChat caches up to three copies of one image under `msg/attach`:
 * `<md5>_t.dat` (thumbnail), `<md5>.dat` (default), `<md5>_h.dat` (original).
 * Byte size is not a safe proxy: a tall default image can be smaller than
 * another image's thumbnail, and the `_h` copy is frequently byte-identical
 * to the default one. The order and the tier identity are therefore pure
 * rules keyed on the file name, ported from the syd reference implementation
 * and kept testable without a database.
 */
const IMAGE_TIERS = ["hd", "orig", "thumb"];
const DOWNGRADE_REASONS = ["ffmpeg-missing", "hevc-decode-failed"];

/** The tier one cached file represents, from its name suffix. */
function tierForFile(file) {
  const name = String(file ?? "").toLowerCase();
  if (/_h\.dat$/.test(name)) return "hd";
  if (/_t\.dat$/.test(name)) return "thumb";
  return "orig";
}

/** Good-to-bad rank; unknown ranks worst so it only ever falls back. */
function tierRank(tier) {
  const index = IMAGE_TIERS.indexOf(tier);
  return index === -1 ? IMAGE_TIERS.length : index;
}

/** Best-available first: hd -> original -> thumbnail, size only breaks ties. */
function orderImageCandidates(candidates) {
  return [...candidates].sort(
    (left, right) =>
      tierRank(tierForFile(left.file)) - tierRank(tierForFile(right.file)) ||
      right.size - left.size,
  );
}

/**
 * Why a delivered tier is worse than a cached one.
 *
 * Only reported when a strictly better candidate existed but could not be
 * decoded: a plain HEVC(wxgf) image needs ffmpeg, and when ffmpeg is present
 * but still cannot produce pixels the stream itself is a placeholder frame.
 */
function degradedReasonFor({ deliveredTier, betterTierExisted, ffmpegAvailable }) {
  if (!betterTierExisted) return undefined;
  if (tierRank(deliveredTier) === 0) return undefined;
  return ffmpegAvailable ? "hevc-decode-failed" : "ffmpeg-missing";
}

module.exports = {
  IMAGE_TIERS,
  DOWNGRADE_REASONS,
  tierForFile,
  tierRank,
  orderImageCandidates,
  degradedReasonFor,
};
