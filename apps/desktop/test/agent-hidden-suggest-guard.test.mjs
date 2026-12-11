/**
 * Hidden reply-suggest sessions are Main-only (Task 8, defense in depth).
 *
 * The three renderer-facing agent channels — prompt, steer, and compact — must
 * refuse a session id that the installed reply-suggest manager reports as
 * hidden, so a leaked hidden id cannot reopen the hidden transcript through
 * the ordinary agent path. The real `registerAgentIpc` handlers run with mocks
 * only at module and process edges; the fake installed manager answers the
 * hidden-membership question.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import test from "node:test";
import ts from "typescript";
import * as hostRuntime from "@pi-desktop/host-runtime";
import { ErrorCodes } from "../../../packages/shared/src/errors.ts";
import { IPC } from "../../../packages/shared/src/protocol.ts";

function load(relative, imports) {
  const file = new URL(relative, import.meta.url);
  const { outputText } = transpile(file);
  const module = { exports: {} };
  new Function("require", "exports", "module", outputText)((id) => {
    assert.ok(Object.hasOwn(imports, id), `unexpected dependency: ${id}`);
    return imports[id];
  }, module.exports, module);
  return module.exports;
}

function transpile(file) {
  return ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    fileName: path.resolve(file.pathname),
  });
}

function buildHarness({ hiddenIds = [] } = {}) {
  const handlers = new Map();
  const sidecarCalls = [];
  const hostCalls = [];
  const host = {
    call: async (method) => {
      hostCalls.push(method);
      switch (method) {
        case "settings.get":
          return {};
        case "session.get":
          return { session: { id: "s1", mode: "agent", projectPath: "/project" } };
        case "session.beginTurn":
          return { turnId: "turn-1" };
        case "session.appendMessage":
          return { insertedUserMessageId: null };
        default:
          throw new Error(`unexpected host call: ${method}`);
      }
    },
  };
  const sidecar = {
    call: async (method, params) => {
      sidecarCalls.push({ method, params });
      return { accepted: true, turnId: "turn-1" };
    },
    setProjectInstructionRoot() {},
  };
  const manager = {
    isHiddenSession: (sessionId) => hiddenIds.includes(sessionId),
  };
  const agentIpc = load("../electron/main/ipc/agent-ipc.ts", {
    "@pi-desktop/shared": {
      IPC,
      ErrorCodes,
      compactionRecordId: () => null,
      composeMentionPrompt: (parts) => parts?.prompt ?? "",
      findSkillMentions: () => [],
      isGlobalPermissionMode: () => false,
      isRpcTimeoutError: () => false,
      modePermissionFor: () => "agent",
    },
    "../composer-mcp": { expandMcpInvocation: () => null },
    "../runtime/mode-runs": { modeContinuationOrigin: () => undefined },
    "../runtime/mode-sidecar-definition": load("../electron/main/runtime/mode-sidecar-definition.ts", {}),
    "../runtime/background-continuations": {
      backgroundContinuationOrigin: () => undefined,
      backgroundCompletionMessage: () => null,
    },
    "../runtime/goal-start": { goalPromptMode: (mode) => mode, goalStartRequested: () => false },
    "@pi-desktop/agent-runtime": { expandSlashInvocation: () => null, visionFromModelConfig: () => false },
    "../prompt-attachments": {
      appendPromptFallbackPaths: (text) => text,
      durableUserMessageId: () => "user-message-1",
      preparePromptAttachments: async () => [],
    },
    "../session-references": { resolveSessionReferences: async () => [] },
    "../agent-mentions": { resolvePromptAgentMentions: async () => [] },
    "../runtime/user-message-provenance": { isAutomationRequest: () => false },
    "../runtime/wechat-reply-suggest/main-wiring": {
      getInstalledWechatReplySuggestManager: () => manager,
    },
    "@pi-desktop/host-runtime": hostRuntime,
  });
  agentIpc.registerAgentIpc({
    registrar: { handle: (channel, handler) => handlers.set(channel, handler) },
    getHost: () => host,
    getSidecar: () => sidecar,
    getAgentHostBridge: () => ({ markAborting() {} }),
    logger: { app() {} },
    agentExtensions: { cancelPrompts() {} },
    cancelSessionTools() {},
    persistenceOutbox: { flush: async () => undefined },
    dataDir: "data-dir",
    activeTurns: new Map(),
    completionNoticeTurns: new Set(),
    recordTurnStart() {},
    isTurnDispatchable: () => true,
    activeTurnUsages: new Map(),
    approvedExecutionIdsBySession: new Map(),
    claimedExecutionSessions: new Map(),
    resolveAgentRuntimeLaunch: async () => ({
      providerId: "fixture",
      modelId: "fixture",
      projectPath: "/project",
      workspaceRoot: null,
      sidecarParams: {
        sessionId: "s1",
        provider: {
          id: "fixture",
          name: "Fixture",
          apiKey: "",
          authKind: "none",
          baseUrl: "http://127.0.0.1:1/v1",
          modelId: "fixture",
          supportsReasoning: false,
          supportedThinkingLevels: ["off"],
        },
        commandShell: {
          id: "bash",
          label: "Bash",
          dialect: "posix",
          available: true,
          isDefault: true,
        },
        mode: "agent",
      },
    }),
    acquireSessionOperation: async () => () => {},
    finishTurn: async () => undefined,
    lockAbortReason() {},
    finishApprovedExecution: async () => undefined,
    dispatchApprovedPlan() {},
    dispatchExecutionForProposal() {},
    emitAgentEvent() {},
    setNotificationViewingSessionId() {},
    optionalWorkspaceRoot: async () => null,
    composerCommandService: { buildComposerCommands: async () => [] },
    loadComposerTemplatesCached: async () => [],
    modeRuns: {
      canContinue: async () => true,
      prepareTurn: async () => undefined,
      definitionForPrompt: async () => undefined,
      abandonTurn: async () => undefined,
      resetGoalInput: async () => undefined,
    },
  });
  return { handlers, sidecarCalls, hostCalls };
}

test("prompt, steer, and compact refuse a hidden reply-suggest session", async () => {
  const h = buildHarness({ hiddenIds: ["hidden-1"] });

  await assert.rejects(
    h.handlers.get(IPC.invoke.agentPrompt)({
      sessionId: "hidden-1",
      content: "Draft a reply.",
      messageId: "11111111-2222-4333-8444-555555555555",
    }),
    (error) => error.errorCode === ErrorCodes.PERMISSION_DENIED,
  );
  await assert.rejects(
    h.handlers.get(IPC.invoke.agentSteer)({
      sessionId: "hidden-1",
      content: "Steer it.",
      expectedTurnId: "turn-1",
    }),
    (error) => error.errorCode === ErrorCodes.PERMISSION_DENIED,
  );
  await assert.rejects(
    h.handlers.get(IPC.invoke.agentCompact)({ sessionId: "hidden-1" }),
    (error) => error.errorCode === ErrorCodes.PERMISSION_DENIED,
  );

  assert.deepEqual(h.sidecarCalls, [], "no renderer turn reached the sidecar");
  assert.deepEqual(h.hostCalls, [], "no host read ran for a hidden session");
});

test("an ordinary session id still passes the hidden-session guard", async () => {
  const h = buildHarness({ hiddenIds: ["hidden-1"] });

  const result = await h.handlers.get(IPC.invoke.agentPrompt)({
    sessionId: "s1",
    content: "Hello.",
    messageId: "11111111-2222-4333-8444-555555555555",
  });
  assert.equal(result.accepted, true);
  assert.equal(
    h.sidecarCalls.filter((call) => call.method === "agent.prompt").length,
    1,
    "the ordinary prompt still reaches the sidecar",
  );

  // Steering is not narrowed by the guard: an ordinary id still takes its
  // normal path through the steering context and the sidecar call.
  const steer = await h.handlers.get(IPC.invoke.agentSteer)({
    sessionId: "s1",
    content: "Steer it.",
    expectedTurnId: "turn-1",
  });
  assert.equal(steer.accepted, true);
  assert.equal(
    h.sidecarCalls.filter((call) => call.method === "agent.steer").length,
    1,
    "the ordinary steer still reaches the sidecar",
  );

  // Compaction likewise: the guard only refuses known hidden ids. s2 avoids
  // the active turn the ordinary prompt above started on s1.
  const compact = await h.handlers.get(IPC.invoke.agentCompact)({ sessionId: "s2" });
  assert.equal(compact.accepted, true);
  assert.equal(
    h.sidecarCalls.filter((call) => call.method === "agent.compact").length,
    1,
    "the ordinary compact still reaches the sidecar",
  );
});
