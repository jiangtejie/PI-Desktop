/**
 * Session-scoped tool policy shared by declaration and execution.
 *
 * An allowlist narrows a session to an exact set of tool names, for tools a
 * session must never reach beyond (for example the hidden reply-suggest
 * session, which may only read WeChat). `null` means the session has no
 * session-level allowlist and inherits the mode policy unchanged.
 */

/** Whether `name` may be declared or executed in this session. */
export function sessionAllowsTool(
  name: string,
  allowed: ReadonlySet<string> | null,
): boolean {
  return allowed === null || allowed.has(name);
}

/**
 * Denial for an allowlist rejection, distinct from the mode denial so the
 * model is told the real reason for the refusal.
 */
export function sessionToolDenial(
  name: string,
  allowed: ReadonlySet<string> | null,
): string | undefined {
  return sessionAllowsTool(name, allowed)
    ? undefined
    : `Tool ${name} is not available in this session. Continue with the tools you have and answer the user's request.`;
}
