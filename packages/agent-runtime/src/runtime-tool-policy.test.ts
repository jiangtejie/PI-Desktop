import { describe, expect, it } from "vitest";
import { sessionAllowsTool, sessionToolDenial } from "./runtime-tool-policy.js";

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
});
