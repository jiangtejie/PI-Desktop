/**
 * The Enter contract shared by the WeChat composers.
 *
 * It must obey the same Settings → Conversation → Enter-to-send choice as the
 * main Composer. With Enter-to-send off, plain Enter inserts a newline and
 * Cmd/Ctrl+Enter submits; Shift+Enter always inserts a newline. IME
 * composition is filtered by the caller before this runs.
 */
export type ComposerKey = {
  key: string;
  shiftKey?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
};

export function composerSubmits(
  event: ComposerKey,
  enterToSend: boolean,
): boolean {
  if (event.key !== "Enter" || event.shiftKey === true) return false;
  return enterToSend || event.metaKey === true || event.ctrlKey === true;
}
