/**
 * One avatar glyph for a conversation title or message sender.
 *
 * The read-only data path carries no avatar image, so the Conversations
 * surface paints a monogram instead of a picture. The first character of the
 * displayed name is used as-is; an empty or whitespace-only name has no glyph
 * and falls back to a neutral placeholder rather than an empty circle.
 */
export function conversationInitial(name: string): string {
  const [first] = Array.from(name.trim());
  return first === undefined ? "?" : first.toUpperCase();
}
