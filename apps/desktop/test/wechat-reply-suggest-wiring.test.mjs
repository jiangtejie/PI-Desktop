/**
 * Hidden reply-suggest wiring (Task 7b).
 *
 * The manager itself is driven through its injected deps in
 * `wechat-reply-suggest-manager.test.mjs`. This file covers the two seams it
 * cannot reach from a plain node test: `runtime/sidecar.ts` and `ipc/register.ts`
 * import Electron, so they are verified as source contracts the way
 * `main-wiring-contract.test.mjs` does.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { readMainModule } from "./helpers/source-contracts.mjs";

/** Body of the first `{ ... }` starting at the first match of `opening`. */
function braceBody(source, openIndex) {
  assert.ok(openIndex >= 0, "opening brace not found");
  let depth = 0;
  for (let index = openIndex; index < source.length; index += 1) {
    const character = source[index];
    if (character === "{") depth += 1;
    else if (character === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(openIndex + 1, index);
    }
  }
  throw new Error("unbalanced braces");
}

/** The `agent.event` notification branch of the sidecar runtime. */
function agentEventBranch(sidecar) {
  const branch = sidecar.indexOf('if (method === "agent.event")');
  assert.ok(branch >= 0, "agent.event branch not found");
  return braceBody(sidecar, sidecar.indexOf("{", branch));
}

test("hidden suggestion envelopes skip the sidecar fan-out but keep persistence", async () => {
  const sidecar = await readMainModule("runtime/sidecar.ts");

  // The observer seam is exposed for registration and stored per runtime.
  assert.match(sidecar, /export type ReplySuggestEventObserver = \(envelope: AgentEventEnvelope\) => boolean;/);
  assert.match(sidecar, /setReplySuggestObserver: \(observer: ReplySuggestEventObserver \| undefined\) => void;/);
  assert.match(sidecar, /return \{ emitAgentEvent, wireSidecar, startSidecar, setReplySuggestObserver \};/);

  const branch = agentEventBranch(sidecar);
  const classify = branch.indexOf("const hiddenReplySuggest = isHiddenReplySuggestEvent(envelope);");
  const emit = branch.indexOf("if (!hiddenReplySuggest) emitAgentEvent(envelope);");
  const persist = branch.indexOf("const persistedMessage = persistAgentEvent(envelope);");
  const replay = branch.indexOf("if (!hiddenReplySuggest) {");

  assert.ok(classify >= 0, "the envelope is classified before fan-out");
  assert.ok(emit > classify, "the direct fan-out is gated on the hidden classification");
  assert.ok(persist > emit, "the transcript persistence call stays unconditional");
  assert.ok(replay > persist, "the persisted row replay is gated on the hidden classification");

  // The normal path is unchanged: a non-hidden envelope still takes the
  // existing emit call, and no prefix or title heuristic is used.
  assert.match(branch, /sendToRenderer|emitAgentEvent/);
  assert.doesNotMatch(sidecar, /Reply suggestion · /);
});

test("a throwing or absent observer leaves existing sessions visible", async () => {
  const sidecar = await readMainModule("runtime/sidecar.ts");
  const classifier = sidecar.indexOf("const isHiddenReplySuggestEvent");
  assert.ok(classifier >= 0, "hidden classifier not found");
  const body = braceBody(sidecar, sidecar.indexOf("{", classifier));
  assert.match(body, /if \(!replySuggestObserver\) return false;/);
  assert.match(body, /catch \{\s*return false;\s*\}/);
});

test("register constructs the manager with the real host, sidecar, and model edges", async () => {
  const register = await readMainModule("ipc/register.ts");

  const call = register.indexOf("const wechatReplySuggestManager = createWechatReplySuggestManager({");
  assert.ok(call >= 0, "manager construction not found");
  const wiring = braceBody(register, register.indexOf("{", call));
  for (const key of [
    "host: getHost",
    "sidecar: getSidecar",
    "resolveProvider: resolveReplySuggestProvider",
    "commandShell:",
    "readIssues: readReplySuggestIssues",
    "ensureConnected:",
    "now: () => Date.now()",
    "setTimeout:",
    "clearTimeout:",
  ]) {
    assert.match(wiring, new RegExp(key.replace(/[()[\]]/g, "\\$&")), `manager wiring must pass ${key}`);
  }

  // Provider resolution mirrors the smart-issue engine's fallback.
  assert.match(register, /normalizeWechatIssueSettings\(settings\?\.wechatIssues\)/);
  assert.match(register, /issueSettings\.providerId \?\? settings\?\.defaultProviderId/);
  assert.match(register, /issueSettings\.modelId \?\? settings\?\.defaultModelId/);
  assert.match(register, /resolveComputerUseProvider\(\{/);
  // The effective shell comes from the same host resolver settings IPC uses.
  assert.match(register, /await resolveEffectiveCommandShell\(\)/);

  // The issue read is account-scoped, open-only, newest-first, capped at 5,
  // and carries titles plus summary snippets.
  assert.match(register, /wechatAccountKey\(await wechatConnectionController\.get\(\)\)/);
  assert.match(register, /"wechat\.issues\.list", \{[\s\S]*?statuses: \["open"\],[\s\S]*?limit: 5,[\s\S]*?includeEvidence: false,/);
  assert.match(register, /title: issue\.title/);
  assert.match(register, /snippet: issue\.summary/);

  // The manager observes every envelope; its boolean answer gates fan-out.
  assert.match(register, /setReplySuggestObserver\(wechatReplySuggestManager\.observe\);/);
  // The startup sweep is non-blocking and logs without content.
  assert.match(register, /void wechatReplySuggestManager\.reapStale\(\)\.catch\(\(\) => \{/);
  assert.match(register, /"reply-suggest startup sweep failed"/);
  assert.match(register, /sweepReplySuggestSessions\(\);/);
  // The renderer kind guard belongs to Task 8, not this wiring.
  assert.doesNotMatch(register, /reply_suggest.*agentPrompt/s);
});

test("the composition root hands the observer seam to IPC registration", async () => {
  const index = await readMainModule("index.ts");
  assert.match(index, /const setReplySuggestObserver = sidecarRuntime\.setReplySuggestObserver;/);
  const register = index.indexOf("return registerIpcHandlers({");
  assert.ok(register >= 0, "registerIpcHandlers call not found");
  const wiring = braceBody(index, index.indexOf("{", register));
  assert.match(wiring, /setReplySuggestObserver,/);
});
