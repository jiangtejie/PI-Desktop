import { describe, expect, it } from "vitest";
import {
  clampSessionOutput,
  parseSessionToolPolicy,
  sessionAllowsTool,
  sessionToolDenial,
  toolBudgetExceeded,
} from "./runtime-tool-policy.js";

describe("session tool policy", () => {
  it("allows everything without an allowlist", () => {
    expect(sessionAllowsTool("Bash", null)).toBe(true);
    expect(sessionToolDenial("Bash", null)).toBeUndefined();
  });

  it("allows only the listed names with an allowlist", () => {
    const allowed = new Set(["wechat_get_messages"]);
    expect(sessionAllowsTool("wechat_get_messages", allowed)).toBe(true);
    expect(sessionAllowsTool("Bash", allowed)).toBe(false);
  });

  it("treats an empty allowlist as nothing allowed", () => {
    const allowed = new Set<string>();
    expect(sessionAllowsTool("Bash", allowed)).toBe(false);
    expect(sessionAllowsTool("wechat_get_messages", allowed)).toBe(false);
  });

  it("denies an unlisted tool with a session-scoped message", () => {
    const allowed = new Set(["wechat_get_messages"]);
    expect(sessionToolDenial("wechat_get_messages", allowed)).toBeUndefined();
    expect(sessionToolDenial("Bash", allowed)).toBe(
      "Tool Bash is not available in this session. Continue with the tools you have and answer the user's request.",
    );
  });

  it("blocks the call after the budget is spent", () => {
    expect(toolBudgetExceeded(4, 4)).toBe(false);
    expect(toolBudgetExceeded(5, 4)).toBe(true);
    expect(toolBudgetExceeded(5, undefined)).toBe(false);
  });

  it("caps the output budget at the session ceiling and keeps the context clamp", () => {
    const model = { contextWindow: 128_000, maxTokens: 8_192 };
    const context = { messages: [{ role: "user", content: "Hi" }] };
    // Without a session ceiling the requested value (or the model default)
    // passes through the existing clamp unchanged.
    expect(clampSessionOutput(model, context, 5_000, undefined)).toBe(5_000);
    expect(clampSessionOutput(model, context, undefined, undefined)).toBe(8_192);
    // The session ceiling is a hard upper bound over any request.
    expect(clampSessionOutput(model, context, 5_000, 1_200)).toBe(1_200);
    expect(clampSessionOutput(model, context, 500, 1_200)).toBe(500);
    expect(clampSessionOutput(model, context, undefined, 1_200)).toBe(1_200);
    // The context-window clamp still applies below the session ceiling.
    const tiny = { contextWindow: 6_000, maxTokens: 8_192 };
    expect(clampSessionOutput(tiny, context, undefined, 8_000)).toBeLessThan(8_000);
  });
});

describe("session tool policy launch params", () => {
  it("maps the Main-only prompt params onto runtime options", () => {
    expect(parseSessionToolPolicy({})).toEqual({});
    expect(
      parseSessionToolPolicy({
        toolAllowlist: ["wechat_get_messages"],
        maxToolCalls: 4,
        maxOutputTokens: 1_200,
        systemPrompt: "Reply task.",
      }),
    ).toEqual({
      allowedTools: ["wechat_get_messages"],
      maxToolCalls: 4,
      maxOutputTokens: 1_200,
      systemPrompt: "Reply task.",
    });
  });

  it("accepts every documented boundary value", () => {
    const allowedTools = Array.from({ length: 32 }, (_, index) => `tool_${index}`);
    allowedTools[0] = "t".repeat(128);
    const systemPrompt = "x".repeat(8_000);
    expect(
      parseSessionToolPolicy({
        toolAllowlist: allowedTools,
        maxToolCalls: 32,
        maxOutputTokens: 8_192,
        systemPrompt,
      }),
    ).toEqual({
      allowedTools,
      maxToolCalls: 32,
      maxOutputTokens: 8_192,
      systemPrompt,
    });
  });

  const malformed: Array<{ name: string; params: Record<string, unknown> }> = [
    { name: "an empty allowlist", params: { toolAllowlist: [] } },
    { name: "a non-array allowlist", params: { toolAllowlist: "Bash" } },
    { name: "a non-string tool name", params: { toolAllowlist: ["Bash", 42] } },
    { name: "a blank tool name", params: { toolAllowlist: ["   "] } },
    { name: "an over-long tool name", params: { toolAllowlist: ["t".repeat(129)] } },
    {
      name: "an oversized allowlist",
      params: { toolAllowlist: Array.from({ length: 33 }, (_, index) => `tool_${index}`) },
    },
    { name: "a zero tool budget", params: { maxToolCalls: 0 } },
    { name: "an over-limit tool budget", params: { maxToolCalls: 33 } },
    { name: "a fractional tool budget", params: { maxToolCalls: 1.5 } },
    { name: "a non-numeric tool budget", params: { maxToolCalls: "4" } },
    { name: "a zero output ceiling", params: { maxOutputTokens: 0 } },
    { name: "an over-limit output ceiling", params: { maxOutputTokens: 8_193 } },
    { name: "an infinite output ceiling", params: { maxOutputTokens: Number.POSITIVE_INFINITY } },
    { name: "an over-long system prompt", params: { systemPrompt: "x".repeat(8_001) } },
    { name: "a non-string system prompt", params: { systemPrompt: 7 } },
  ];

  it.each(malformed)("rejects $name with INVALID_PARAMS", ({ params }) => {
    expect(() => parseSessionToolPolicy(params)).toThrow(
      expect.objectContaining({ errorCode: "INVALID_PARAMS", rpcCode: -32602 }),
    );
  });
});
