/**
 * Session-scoped tool policy shared by declaration and execution.
 *
 * An allowlist narrows a session to an exact set of tool names, for tools a
 * session must never reach beyond (for example the hidden reply-suggest
 * session, which may only read WeChat). `null` means the session has no
 * session-level allowlist and inherits the mode policy unchanged.
 *
 * The same session may carry a per-prompt tool-call budget and a hard output
 * ceiling; both are optional and leave the ordinary session behavior
 * untouched when absent.
 */
import {
  clampOutputToContext,
  type OutputCapContext,
  type OutputCapModel,
} from "./output-cap.js";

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

/**
 * Whether the call that would be number `used` exceeds the session budget.
 * `max` is inclusive: with `max: 4` the first four calls run and the fifth
 * is blocked. An absent budget never exceeds.
 */
export function toolBudgetExceeded(
  used: number,
  max: number | undefined,
): boolean {
  return max !== undefined && used > max;
}

/**
 * Apply the session's output-token ceiling as a hard upper bound over the
 * requested budget, then keep the existing context-window clamp. Without a
 * session ceiling the request is passed through unchanged, so an ordinary
 * session keeps its current behavior.
 */
export function clampSessionOutput(
  model: OutputCapModel,
  context: OutputCapContext,
  requestedMaxTokens: number | undefined,
  sessionMaxTokens: number | undefined,
): number {
  const requested = sessionMaxTokens === undefined
    ? requestedMaxTokens
    : Math.min(requestedMaxTokens ?? sessionMaxTokens, sessionMaxTokens);
  return clampOutputToContext(model, context, requested);
}
