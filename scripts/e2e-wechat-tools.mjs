#!/usr/bin/env node
/** Native WeChat tools through the real Host, production sidecar, and a mock
 * provider. The harness stands in for Electron Main's `wechat.execute`
 * runner: it answers a model tool call with fixture sessions and asserts
 * host-core policy dispatch plus turn-cancellation behavior. Electron, the
 * WeChat data service, and real account data are not exercised.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { AgentSidecar } from "../packages/host-runtime/dist/agent-sidecar.js";
import { DEEPSEEK_MODELS } from "../packages/agent-runtime/node_modules/@earendil-works/pi-ai/dist/providers/deepseek.models.js";
import { modelConfigFromPi } from "../packages/agent-runtime/dist/model-capabilities.js";
import { PROTOCOL_VERSION } from "../packages/shared/dist/protocol.js";
import { withScenario } from "./e2e/fixture.mjs";
import { resolveHostBinary } from "./e2e/host.mjs";
import { createSession } from "./e2e/session.mjs";
import { waitFor, waitForNotification } from "./e2e/wait.mjs";

const FIXTURE_SESSIONS = {
  sessions: [
    {
      id: "group-product",
      title: "Product group",
      kind: "group",
      unread: 3,
      lastMessageAt: 1_796_000_300_000,
    },
    {
      id: "direct-customer-a",
      title: "Customer A",
      kind: "direct",
      unread: 1,
      lastMessageAt: 1_796_000_200_000,
    },
  ],
  coverage: { layer: "db-keys", matched: 20, total: 20 },
  truncated: false,
};

const root = await mkdtemp(join(tmpdir(), "pi-wechat-tools-e2e-"));
const requests = [];
const responses = [];
const server = createServer(async (request, response) => {
  let body = "";
  try {
    for await (const chunk of request) body += chunk;
    requests.push(JSON.parse(body));
    const next = responses.shift();
    const decision = next ? await next() : { text: "The fixture completed." };
    const delta = decision.tool
      ? {
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: randomUUID(),
              type: "function",
              function: {
                name: decision.tool.name,
                arguments: JSON.stringify(decision.tool.args ?? {}),
              },
            },
          ],
        }
      : { role: "assistant", content: decision.text ?? "The fixture completed." };
    response.writeHead(200, { "content-type": "text/event-stream" });
    for (const [value, finish] of [[delta, null], [{}, decision.tool ? "tool_calls" : "stop"]]) {
      response.write(
        `data: ${JSON.stringify({ id: "fixture", model: "fixture", choices: [{ index: 0, delta: value, finish_reason: finish }] })}\n\n`,
      );
    }
    response.end("data: [DONE]\n\n");
  } catch {
    // A cancelled turn tears down the provider request; the fixture response
    // is no longer needed.
  }
});
server.on("clientError", () => undefined);
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
const model = Object.values(DEEPSEEK_MODELS).find((entry) => entry.id === "deepseek-flash");
const provider = {
  id: "fixture",
  name: "Flash fixture",
  modelId: model.id,
  baseUrl: model.baseUrl,
  modelConfig: modelConfigFromPi(model),
  apiKey: "fixture",
  authKind: "api_key",
  supportsReasoning: false,
  supportedThinkingLevels: ["off"],
};
const fetchHook = join(root, "fixture-fetch.mjs");
await writeFile(
  fetchHook,
  `const fetch = globalThis.fetch; globalThis.fetch = (url, init) => {
  if (String(url) !== "https://api.deepseek.com/chat/completions") throw new Error("Unexpected fixture endpoint");
  return fetch(${JSON.stringify(baseUrl)}, init);
};`,
);

try {
  await withScenario(
    "E2E-wechat-tools",
    async ({ host, workspace }) => {
      const session = await createSession(host, workspace, "WeChat tool fixture");
      const turns = new Map();
      let executions = 0;
      let stderr = "";
      const sidecar = new AgentSidecar({
        launch: {
          command: process.execPath,
          args: [fileURLToPath(new URL("../packages/agent-runtime/dist/sidecar.js", import.meta.url))],
          cwd: workspace,
          env: {
            ...process.env,
            NODE_OPTIONS: `--import=${pathToFileURL(fetchHook).href}`,
            PI_DESKTOP_COMPACTION_STRATEGY: "fresh_window",
          },
        },
        onStderr: (chunk) => {
          stderr += chunk;
        },
      });
      sidecar.setHost({
        call: host.call.bind(host),
        onNotification: () => () => {},
        onExit: () => () => {},
      });
      sidecar.onNotification((method, envelope) => {
        if (method !== "agent.event") return;
        const { event, turnId } = envelope;
        const turn = turns.get(turnId);
        if (!turn) return;
        if (event.type === "error") turn.errors.push(event.error);
        if (event.type === "tool_end") turn.toolResults.push(event);
        if (event.type === "agent_end") turn.resolve();
      });

      const params = () => ({
        sessionId: session.id,
        mode: "agent",
        provider,
        thinkingLevel: "off",
        projectPath: workspace,
        commandShell: { id: "bash", label: "Bash", dialect: "posix", available: true, isDefault: true },
      });

      const prompt = async (userMessageId) => {
        const { turnId } = await host.call("session.beginTurn", { sessionId: session.id });
        await host.call("session.appendMessage", {
          sessionId: session.id,
          turnId,
          message: {
            id: userMessageId,
            role: "user",
            content: "Use the WeChat sessions tool",
            createdAt: new Date().toISOString(),
          },
        });
        const turn = { errors: [], toolResults: [], resolve: () => undefined };
        let timeout;
        const ended = new Promise((resolve, reject) => {
          turn.resolve = resolve;
          timeout = setTimeout(
            () => reject(new Error(`Turn ${turnId} timed out: ${JSON.stringify(turn.errors)}\n${stderr}`)),
            20_000,
          );
        });
        turns.set(turnId, turn);
        const completion = sidecar
          .call("agent.prompt", {
            ...params(),
            turnId,
            userMessageId,
            content: "Use the WeChat sessions tool",
          })
          .then(() => ended)
          .finally(() => clearTimeout(timeout));
        return { turnId, turn, completion };
      };

      /** The fixture executor Main would call after policy admission. */
      const executeFixture = () => {
        executions += 1;
        return [{ type: "text", text: JSON.stringify(FIXTURE_SESSIONS) }];
      };

      try {
        responses.push(() => ({ tool: { name: "wechat_list_sessions", args: { limit: 2 } } }));
        const first = await prompt("user-1");
        const notification = await waitForNotification(
          host.notifications,
          (entry) =>
            entry.method === "wechat.execute" && entry.params?.turnId === first.turnId,
          20_000,
        );
        assert(notification, "host did not emit wechat.execute for the model tool call");
        assert.equal(notification.params.toolName, "wechat_list_sessions");
        assert.equal(notification.params.sessionId, session.id);
        assert.equal(notification.params.mode, "agent");
        assert.equal(typeof notification.params.executionId, "string");
        assert.deepEqual(notification.params.args, { limit: 2 });
        assert.equal(executions, 0, "the runner executes only after it answers the bridge");

        const content = executeFixture();
        await host.call("wechat.resolveExecution", {
          executionId: notification.params.executionId,
          ok: true,
          content,
        });
        await first.completion;
        assert.deepEqual(first.turn.errors, [], JSON.stringify(first.turn.errors));
        const toolResult = first.turn.toolResults[0];
        assert(toolResult, "the sidecar reported no tool result");
        assert.notEqual(toolResult.isError, true, JSON.stringify(toolResult));
        assert.equal(executions, 1);
        assert.equal(requests.length, 2, "a successful tool result continues the model loop");
        const followUp = JSON.stringify(requests[1].messages);
        assert(followUp.includes("group-product"), "the model did not receive the fixture sessions");
        assert(followUp.includes("wechat_list_sessions"), "the follow-up request lost the tool role");
        await host.call("session.endTurn", {
          turnId: first.turnId,
          status: "completed",
          createNotification: false,
        });
        console.log("PASS: model tool call dispatched wechat.execute and returned fixture sessions");

        // A resolve-side refusal: the runner declines through
        // `wechat.resolveExecution` exactly as Main does when host-core's
        // turn-dispatchable gate rejects a stale turn. The model sees the
        // stable cancellation code and never receives fixture content. Main's
        // `isTurnDispatchable` check itself is covered by
        // `apps/desktop/test/wechat-execute-notification.test.mjs`.
        responses.push(() => ({ tool: { name: "wechat_list_sessions", args: {} } }));
        const second = await prompt("user-2");
        const refused = await waitForNotification(
          host.notifications,
          (entry) =>
            entry.method === "wechat.execute" && entry.params?.turnId === second.turnId,
          20_000,
        );
        assert(refused, "the second turn did not reach the bridge");
        await host.call("wechat.resolveExecution", {
          executionId: refused.params.executionId,
          ok: false,
          errorCode: "TOOL_TURN_CANCELLED",
          content: [{ type: "text", text: JSON.stringify({ error: { code: "TOOL_TURN_CANCELLED" } }) }],
        });
        await second.completion;
        assert.equal(executions, 1, "a resolve-side refusal executed the WeChat tool");
        assert.equal(requests.length, 4, "the refused tool result did not continue the model loop");
        const refusedToolMessage = requests[3].messages.filter((message) => message.role === "tool").at(-1);
        assert(refusedToolMessage, "the refused result produced no tool message");
        assert(
          JSON.stringify(refusedToolMessage).includes("TOOL_TURN_CANCELLED"),
          "the model did not receive the turn-cancelled result",
        );
        assert(
          !JSON.stringify(refusedToolMessage).includes("group-product"),
          "a refused turn received fixture sessions",
        );
        await host.call("session.endTurn", {
          turnId: second.turnId,
          status: "completed",
          createNotification: false,
        });
        console.log("PASS: a resolve-side refusal answers TOOL_TURN_CANCELLED without executing the tool");

        // Cancelling a turn before its tool call reaches the host must never
        // dispatch wechat.execute.
        let releaseToolCall = () => undefined;
        const heldToolCall = new Promise((resolve) => {
          releaseToolCall = resolve;
        });
        responses.push(() =>
          heldToolCall.then(() => ({ tool: { name: "wechat_list_sessions", args: {} } })),
        );
        const third = await prompt("user-3");
        await waitFor(() => requests.length === 5, 10_000, "the held provider request");
        await sidecar.call("agent.abort", { sessionId: session.id, turnId: third.turnId });
        releaseToolCall();
        await third.completion;
        const leaked = await waitForNotification(
          host.notifications,
          (entry) =>
            entry.method === "wechat.execute" && entry.params?.turnId === third.turnId,
          1_000,
        );
        assert.equal(leaked, null, "a cancelled turn dispatched wechat.execute");
        assert.equal(executions, 1, "a cancelled turn executed the WeChat tool");
        await host.call("session.endTurn", {
          turnId: third.turnId,
          status: "aborted",
          createNotification: false,
        });
        console.log("PASS: a turn cancelled before dispatch never executes the tool");

        // The declarations are fixed: every request offers all three tools.
        for (const request of requests) {
          const names = (request.tools ?? []).map((tool) => tool.function?.name);
          for (const name of ["wechat_list_sessions", "wechat_get_messages", "wechat_get_media"]) {
            assert(names.includes(name), `request is missing the fixed declaration ${name}`);
          }
        }
        console.log("PASS: all three WeChat declarations stay fixed across requests");
      } finally {
        await sidecar.dispose();
      }
    },
    resolveHostBinary(),
    root,
    PROTOCOL_VERSION,
  );
} finally {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await rm(root, { recursive: true, force: true });
}
