/**
 * A declared file size as a short, locale-aware label.
 *
 * A missing, zero, negative, or non-finite size has no honest label and
 * returns null; the card then omits the size line instead of showing "0 B".
 * Values scale through binary units with at most one decimal, so a row reads
 * "15 KB" or "1.5 MB" without a wall of digits.
 */
const UNITS = ["B", "KB", "MB", "GB", "TB"] as const;

export function formatFileSize(
  bytes: number | undefined,
  locale?: string,
): string | null {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes <= 0) {
    return null;
  }
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const formatted = new Intl.NumberFormat(locale, {
    maximumFractionDigits: unit === 0 ? 0 : 1,
  }).format(value);
  return `${formatted} ${UNITS[unit]}`;
}
