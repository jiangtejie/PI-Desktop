/*
 * The last shell the user was in: the private-domain product pages or the PI
 * Assistant. It is renderer-local presentation memory, not host state.
 *
 * First launch still lands on Conversations; this only keeps a returning
 * user's Assistant choice from being replaced by the product home on every
 * restart. A shell is recorded only when the page actually belongs to it, so
 * Scheduled, Extensions, and plugin pages never become a remembered landing.
 */
import { isPrivateDomainPage } from "./private-domain-pages";

export const LAST_SHELL_STORAGE_KEY = "pi.desktop.lastShell.v1";

export type LastShell = "conversations" | "chat";

type ShellStorage = Pick<Storage, "getItem" | "setItem">;

function defaultStorage(): ShellStorage | null {
  try {
    return typeof globalThis !== "undefined" && "localStorage" in globalThis
      ? globalThis.localStorage
      : null;
  } catch {
    return null;
  }
}

/** The shell a destination belongs to, or null for routes that are not a shell. */
export function lastShellForPage(page: string): LastShell | null {
  if (page === "chat") return "chat";
  if (isPrivateDomainPage(page)) return "conversations";
  return null;
}

export function readLastShell(
  storage: Pick<Storage, "getItem"> | null = defaultStorage(),
): LastShell | null {
  try {
    const raw = storage?.getItem(LAST_SHELL_STORAGE_KEY);
    return raw === "chat" || raw === "conversations" ? raw : null;
  } catch {
    return null;
  }
}

export function writeLastShell(
  shell: LastShell,
  storage: Pick<Storage, "setItem"> | null = defaultStorage(),
): void {
  try {
    storage?.setItem(LAST_SHELL_STORAGE_KEY, shell);
  } catch {
    // A blocked store only means the next launch uses the default home.
  }
}
