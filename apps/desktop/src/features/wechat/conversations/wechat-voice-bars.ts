/**
 * Deterministic waveform heights for the voice bubble.
 *
 * The message id seeds a small FNV-1a hash, so a row always paints the same
 * bars across re-renders and sessions without storing any waveform data. The
 * heights stay inside a narrow band so the bars read as a waveform rather
 * than a chart.
 */
export function wechatVoiceBars(id: string, count = 17): number[] {
  let seed = 0x811c9dc5;
  for (let index = 0; index < id.length; index += 1) {
    seed ^= id.charCodeAt(index);
    seed = Math.imul(seed, 0x01000193) >>> 0;
  }
  const bars: number[] = [];
  for (let index = 0; index < count; index += 1) {
    // xorshift32 keeps successive bars independent without a stored sequence.
    seed ^= seed << 13;
    seed >>>= 0;
    seed ^= seed >>> 17;
    seed >>>= 0;
    seed ^= seed << 5;
    seed >>>= 0;
    bars.push(4 + (seed % 12));
  }
  return bars;
}
