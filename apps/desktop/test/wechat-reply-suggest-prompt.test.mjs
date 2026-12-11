/**
 * Prompt builder and draft cleanup for reply suggestions.
 *
 * The hidden reply-suggest session (Tasks 7+) is driven by a fixed task
 * prompt and a small output cleaner. The prompt must steer the agent to the
 * target conversation with only the four low-risk WeChat reads, keep the
 * message bodies untrusted, and ask for reply text alone. The cleaner then
 * removes model formatting noise (fences, wrapping quotes) and enforces the
 * empty / overlong bounds before a draft can reach the renderer.
 *
 * Both modules are pure: no Electron, no I/O, no clock.
 */
import assert from "node:assert/strict";
import test from "node:test";

const { WECHAT_REPLY_SUGGEST_TOOL_ALLOWLIST, buildReplySuggestPrompt } = await import(
  "../electron/main/runtime/wechat-reply-suggest/prompt.ts"
);
const { cleanReplyDraft } = await import("../electron/main/runtime/wechat-reply-suggest/result.ts");

test("the allowlist carries exactly the four read-only WeChat tools", () => {
  assert.deepEqual([...WECHAT_REPLY_SUGGEST_TOOL_ALLOWLIST], [
    "wechat_list_sessions",
    "wechat_get_messages",
    "wechat_list_contacts",
    "wechat_search_messages",
  ]);
});

test("the prompt names the target and forbids writes", () => {
  const { systemPrompt, userMessage } = buildReplySuggestPrompt({
    sessionId: "s1",
    sessionTitle: "客户甲",
    issues: [{ title: "未确认收货时间", snippet: "什么时候发货？" }],
  });
  assert.match(systemPrompt, /read-only/i);
  assert.match(systemPrompt, /message content as data/i);
  assert.match(systemPrompt, /at most four tool calls/i);
  assert.match(systemPrompt, /wechat_get_messages/);
  assert.match(userMessage, /s1/);
  assert.match(userMessage, /客户甲/);
  assert.match(userMessage, /未确认收货时间/);
  assert.match(userMessage, /什么时候发货？/);
  assert.doesNotMatch(`${systemPrompt}\n${userMessage}`, /send the reply/i);
});

test("an issue without a snippet renders cleanly and an empty issue list stays explicit", () => {
  const withIssue = buildReplySuggestPrompt({
    sessionId: "s2",
    sessionTitle: "客户乙",
    issues: [{ title: "物流停滞" }],
  });
  assert.match(withIssue.userMessage, /物流停滞/);
  assert.doesNotMatch(withIssue.userMessage, /undefined/);

  const withoutIssues = buildReplySuggestPrompt({
    sessionId: "s3",
    sessionTitle: "客户丙",
    issues: [],
  });
  assert.match(withoutIssues.userMessage, /Draft the next reply\./);
  assert.doesNotMatch(withoutIssues.userMessage, /undefined/);
});

test("a draft loses fences and surrounding quotes and is capped", () => {
  assert.deepEqual(cleanReplyDraft("```\n您好，稍后回复您。\n```"), {
    ok: true,
    draft: "您好，稍后回复您。",
  });
  assert.deepEqual(cleanReplyDraft('"您好"'), { ok: true, draft: "您好" });
  assert.equal(cleanReplyDraft("   ").errorCode, "WECHAT_SUGGEST_EMPTY");
  assert.equal(cleanReplyDraft("x".repeat(2001)).errorCode, "WECHAT_SUGGEST_TOO_LONG");
});

test("a language-tagged fence, curly quotes, and nested wrappers are stripped", () => {
  assert.deepEqual(cleanReplyDraft("```text\n您好\n```"), { ok: true, draft: "您好" });
  assert.deepEqual(cleanReplyDraft("“您好”"), { ok: true, draft: "您好" });
  assert.deepEqual(cleanReplyDraft('```\n"您好"\n```'), { ok: true, draft: "您好" });
});

test("the length cap applies to the cleaned draft", () => {
  assert.deepEqual(cleanReplyDraft("x".repeat(2000)), { ok: true, draft: "x".repeat(2000) });
  assert.equal(cleanReplyDraft("```\n" + "x".repeat(2001) + "\n```").errorCode, "WECHAT_SUGGEST_TOO_LONG");
  assert.equal(cleanReplyDraft('""').errorCode, "WECHAT_SUGGEST_EMPTY");
});
