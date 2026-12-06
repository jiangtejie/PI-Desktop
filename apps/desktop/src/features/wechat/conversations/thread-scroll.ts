/**
 * Whether the reader is far enough from the newest message to warrant the
 * floating "Back to latest" action. A pure threshold keeps the control's
 * visibility testable without a DOM scroll simulation.
 */
export const AWAY_FROM_LATEST_PX = 80;

export function isAwayFromLatest(
  scrollHeight: number,
  scrollTop: number,
  clientHeight: number,
): boolean {
  if (
    !Number.isFinite(scrollHeight) ||
    !Number.isFinite(scrollTop) ||
    !Number.isFinite(clientHeight)
  ) {
    return false;
  }
  return scrollHeight - scrollTop - clientHeight > AWAY_FROM_LATEST_PX;
}
