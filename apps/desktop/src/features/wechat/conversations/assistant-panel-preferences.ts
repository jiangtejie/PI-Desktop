/**
 * App-session memory for the Assistant panel's expanded state.
 *
 * The map is renderer memory only: it is never written to localStorage,
 * sessionStorage, or disk, so a launch or reload always starts collapsed and
 * never activates an assistant session the user did not ask for. Within one
 * running app it is keyed by connection identity, so navigating to another
 * product page and back keeps the panel where the user left it, while a new
 * connection starts collapsed on its own.
 */
const expandedByConnection = new Map<string, boolean>();

export function readAssistantPanelExpanded(connectionKey: string): boolean {
  return expandedByConnection.get(connectionKey) ?? false;
}

export function writeAssistantPanelExpanded(
  connectionKey: string,
  expanded: boolean,
): void {
  expandedByConnection.set(connectionKey, expanded);
}
