/**
 * A media duration as a short clock label.
 *
 * A missing, zero, negative, or non-finite duration has no honest label and
 * returns null; the chip then stays off instead of showing "0:00". Minutes
 * carry two-digit seconds, and an hour-long clip gains the hour segment.
 */
export function formatMediaDuration(seconds: number | undefined): string | null {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) {
    return null;
  }
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const paddedSeconds = String(total % 60).padStart(2, "0");
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${paddedSeconds}`;
  }
  return `${minutes}:${paddedSeconds}`;
}
