/**
 * Roving focus for the private-domain More menu.
 *
 * The menu declares `role="menu"`, so arrow keys must move between its
 * `menuitem` buttons and wrap at both ends. Tab is left to the browser; the
 * menu closes on the other dismissal paths.
 */
export function nextMenuItemIndex(
  currentIndex: number,
  itemCount: number,
  key: string,
): number | null {
  if (itemCount <= 0) return null;
  if (key === "Home") return 0;
  if (key === "End") return itemCount - 1;
  if (key === "ArrowDown") {
    return currentIndex < 0 ? 0 : (currentIndex + 1) % itemCount;
  }
  if (key === "ArrowUp") {
    return currentIndex < 0 ? itemCount - 1 : (currentIndex - 1 + itemCount) % itemCount;
  }
  return null;
}
