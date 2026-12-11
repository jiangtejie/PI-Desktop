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

/** Bounds of the Main-only `agent.prompt` policy params. */
export const SESSION_TOOL_POLICY_LIMITS = {
  toolAllowlistMaxEntries: 32,
  toolNameMaxChars: 128,
  maxToolCallsMax: 32,
  maxOutputTokensMax: 8_192,
  systemPromptMaxChars: 8_000,
} as const;

/** Session tool policy resolved for a runtime launch. */
export type SessionToolPolicy = {
  allowedTools?: string[];
  maxToolCalls?: number;
  maxOutputTokens?: number;
  systemPrompt?: string;
};

function invalidPolicy(field: string, rule: string): never {
  throw Object.assign(new Error(`invalid tool policy: ${field} ${rule}`), {
    rpcCode: -32602,
    errorCode: "INVALID_PARAMS",
  });
}

function isBoundedInteger(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
}

/**
 * Parse the Main-only tool policy fields of an `agent.prompt` launch.
 *
 * These params narrow a hidden session to a read surface with a bounded
 * budget, so they are trusted launch configuration, never renderer input.
 * Absent fields stay absent (an ordinary session keeps its behavior); a
 * malformed value rejects the prompt with `INVALID_PARAMS` before any
 * runtime is created, reused or disposed.
 */
export function parseSessionToolPolicy(params: {
  toolAllowlist?: unknown;
  maxToolCalls?: unknown;
  maxOutputTokens?: unknown;
  systemPrompt?: unknown;
}): SessionToolPolicy {
  const policy: SessionToolPolicy = {};
  const { toolAllowlist, maxToolCalls, maxOutputTokens, systemPrompt } = params;
  if (toolAllowlist !== undefined) {
    if (
      !Array.isArray(toolAllowlist) ||
      toolAllowlist.length < 1 ||
      toolAllowlist.length > SESSION_TOOL_POLICY_LIMITS.toolAllowlistMaxEntries
    ) {
      invalidPolicy(
        "toolAllowlist",
        `must be an array of 1-${SESSION_TOOL_POLICY_LIMITS.toolAllowlistMaxEntries} tool names`,
      );
    }
    const names: string[] = [];
    for (const name of toolAllowlist) {
      if (
        typeof name !== "string" ||
        !name.trim() ||
        name.length > SESSION_TOOL_POLICY_LIMITS.toolNameMaxChars
      ) {
        invalidPolicy(
          "toolAllowlist",
          `entries must be non-empty strings of at most ${SESSION_TOOL_POLICY_LIMITS.toolNameMaxChars} characters`,
        );
      }
      names.push(name);
    }
    policy.allowedTools = names;
  }
  if (maxToolCalls !== undefined) {
    if (!isBoundedInteger(maxToolCalls, 1, SESSION_TOOL_POLICY_LIMITS.maxToolCallsMax)) {
      invalidPolicy(
        "maxToolCalls",
        `must be an integer from 1 to ${SESSION_TOOL_POLICY_LIMITS.maxToolCallsMax}`,
      );
    }
    policy.maxToolCalls = maxToolCalls;
  }
  if (maxOutputTokens !== undefined) {
    if (!isBoundedInteger(maxOutputTokens, 1, SESSION_TOOL_POLICY_LIMITS.maxOutputTokensMax)) {
      invalidPolicy(
        "maxOutputTokens",
        `must be an integer from 1 to ${SESSION_TOOL_POLICY_LIMITS.maxOutputTokensMax}`,
      );
    }
    policy.maxOutputTokens = maxOutputTokens;
  }
  if (systemPrompt !== undefined) {
    if (typeof systemPrompt !== "string" || systemPrompt.length > SESSION_TOOL_POLICY_LIMITS.systemPromptMaxChars) {
      invalidPolicy(
        "systemPrompt",
        `must be a string of at most ${SESSION_TOOL_POLICY_LIMITS.systemPromptMaxChars} characters`,
      );
    }
    policy.systemPrompt = systemPrompt;
  }
  return policy;
}
