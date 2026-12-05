/*
 * The context a WeChat message carries into its assistant session.
 *
 * The prefix is a fixed English model instruction naming the conversation
 * the user is talking about. It only ever contains the conversation id and
 * title — never message bodies, which stay in the Conversations pane — and
 * it is not a catalog string, so it does not go through i18n.
 */

export function buildAssistantPromptPrefix(input: { id: string; title: string }): string {
  return `WeChat conversation context: id=${input.id}, title=${JSON.stringify(input.title)}. Use the WeChat tools only when needed.`;
}

export async function submitAssistantPrompt(input: {
  text: string;
  sessionId: string;
  includeContext: boolean;
  context: { id: string; title: string };
  sendPrompt(content: string, draft: undefined, sessionId: string): Promise<boolean>;
}): Promise<boolean> {
  const text = input.text.trim();
  if (!text) return false;
  const content = input.includeContext
    ? `${buildAssistantPromptPrefix(input.context)}\n\n${text}`
    : text;
  return input.sendPrompt(content, undefined, input.sessionId);
}
