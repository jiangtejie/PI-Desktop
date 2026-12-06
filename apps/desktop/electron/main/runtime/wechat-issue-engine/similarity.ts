/**
 * Bigram Dice coefficient over normalized CJK/Latin text.
 *
 * Issue titles are short, whitespace-free phrases, so bigrams keep the score
 * meaningful where word segmentation is unavailable. Returns 0..1: 1 for
 * identical text, near 1 for reordered variants, near 0 for unrelated text.
 */
export function titleSimilarity(left: string, right: string): number {
  const norm = (value: string) => value.replace(/\s+/g, "").toLowerCase();
  const a = norm(left);
  const b = norm(right);
  if (a.length < 2 || b.length < 2) return a === b ? 1 : 0;
  const grams = (value: string) => {
    const out = new Map<string, number>();
    for (let i = 0; i < value.length - 1; i += 1) {
      const gram = value.slice(i, i + 2);
      out.set(gram, (out.get(gram) ?? 0) + 1);
    }
    return out;
  };
  const gramsA = grams(a);
  const gramsB = grams(b);
  let hit = 0;
  let total = 0;
  for (const [gram, count] of gramsA) {
    hit += Math.min(count, gramsB.get(gram) ?? 0);
    total += count;
  }
  for (const count of gramsB.values()) total += count;
  return total === 0 ? 0 : (2 * hit) / total;
}
