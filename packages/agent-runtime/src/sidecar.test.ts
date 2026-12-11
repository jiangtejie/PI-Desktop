/**
 * Sidecar boundary for the Main-only session tool policy.
 *
 * These tests speak the real `agent.prompt` JSON-RPC path through the line
 * handler the sidecar registers, with the runtime class, history restore and
 * host proxy replaced at their module edge. The policy itself is Main-owned:
 * a renderer prompt never carries it, and a malformed value must refuse the
 * prompt before any runtime is looked up, rebuilt or disposed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type FakeRuntimeRecord = {
  options: Record<string, unknown>;
  disposed: boolean;
};

const state = vi.hoisted(() => ({
  onLine: undefined as ((line: string) => Promise<void>) | undefined,
  frames: [] as string[],
  instances: [] as FakeRuntimeRecord[],
}));

vi.mock("@pi-desktop/shared", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@pi-desktop/shared")>();
  return {
    ...actual,
    // Capture the protocol handler instead of attaching stdin listeners to
    // the test process.
    readNdjsonLines: (_input: unknown, onLine: (line: string) => Promise<void>) => {
      state.onLine = onLine;
      return { close: () => undefined };
    },
  };
});

vi.mock("./parent-host-proxy.js", () => ({
  ParentHostProxy: class {
    handleParentMessage() {
      return false;
    }
    async call() {
      throw new Error("the host proxy is not part of this test");
    }
  },
}));

vi.mock("./session-history-restore.js", () => ({
  restoreSessionHistory: async () => ({ history: [] }),
}));

vi.mock("./model-capabilities.js", () => ({
  visionFromModelConfig: () => false,
}));

vi.mock("./node-proxy.js", () => ({
  applyNodeNetworkProxy: () => undefined,
}));

vi.mock("./system-ca.js", () => ({
  applyAdditiveDefaultCaCertificates: () => undefined,
}));

vi.mock("./local-request-errors.js", () => ({
  readLocalRequestErrorDetails: () => undefined,
}));

vi.mock("./agent-errors.js", () => ({
  classifyAgentError: () => ({ code: "INTERNAL", message: "internal error", retriable: false }),
}));

vi.mock("./runtime.js", () => {
  class DesktopAgentRuntime {
    private readonly record: FakeRuntimeRecord;

    constructor(options: Record<string, unknown>) {
      this.record = { options, disposed: false };
      state.instances.push(this.record);
    }

    // Mirror the real reuse contract for the session tool policy: the
    // sidecar must carry the policy into the config it asks the runtime to
    // compare, or a cached runtime would keep serving the old policy.
    firstMismatch(config: Record<string, unknown>): string | null {
      const fields = ["allowedTools", "maxToolCalls", "maxOutputTokens", "systemPrompt"] as const;
      for (const field of fields) {
        const current = JSON.stringify(this.record.options[field] ?? null);
        const next = JSON.stringify(config[field] ?? null);
        if (current !== next) return field;
      }
      return null;
    }

    getStatus() {
      return { isRunning: false };
    }

    async dispose() {
      this.record.disposed = true;
    }

    setPluginSkills() {}
    setCompactionSettings() {}
    setInfiniteProviderRetry() {}
    setBackgroundJobContinuationEnabled() {}
    setFastMode() {}
    setMode() {}
    setCacheWarmingForeground() {}
    setCacheWarmingEnabled() {}
    setCacheWarmingWaitAllowed() {}
    async loadTrustedExtensions() {}
    async prompt() {}
  }
  return { DesktopAgentRuntime };
});

// Import after the module mocks so the sidecar uses the fakes above.
import "./sidecar.js";

type SidecarFrame = {
  jsonrpc: string;
  id: string;
  result?: Record<string, unknown>;
  error?: { code: number; message: string; data?: { errorCode?: string } };
};

const provider = {
  id: "fixture",
  name: "Fixture",
  apiKey: "",
  authKind: "none",
  baseUrl: "http://127.0.0.1:1/v1",
  modelId: "fixture",
  supportsReasoning: false,
  supportedThinkingLevels: ["off"],
};

const commandShell = {
  id: "bash",
  label: "Bash",
  dialect: "posix",
  available: true,
  isDefault: true,
};

let sessionCounter = 0;
let sessionId = "";

let originalStdoutWrite: typeof process.stdout.write;
let originalStderrWrite: typeof process.stderr.write;

beforeEach(() => {
  sessionId = `sidecar-policy-${++sessionCounter}`;
  state.frames.length = 0;
  state.instances.length = 0;
  originalStdoutWrite = process.stdout.write;
  originalStderrWrite = process.stderr.write;
  process.stdout.write = ((chunk: string | Uint8Array) => {
    state.frames.push(String(chunk));
    return true;
  }) as typeof process.stdout.write;
  // The rebuild path logs a mismatch line to stderr; keep the test output
  // clean without asserting on the log itself.
  process.stderr.write = (() => true) as typeof process.stderr.write;
});

afterEach(() => {
  process.stdout.write = originalStdoutWrite;
  process.stderr.write = originalStderrWrite;
});

async function sendPrompt(overrides: Record<string, unknown> = {}): Promise<SidecarFrame[]> {
  const onLine = state.onLine;
  if (!onLine) throw new Error("the sidecar line handler was not registered");
  state.frames.length = 0;
  await onLine(
    JSON.stringify({
      jsonrpc: "2.0",
      id: "req-1",
      method: "agent.prompt",
      params: {
        sessionId,
        content: "Draft a reply.",
        provider,
        commandShell,
        ...overrides,
      },
    }),
  );
  return state.frames
    .filter((frame) => frame.trim().length > 0)
    .map((frame) => JSON.parse(frame) as SidecarFrame);
}

describe("sidecar trusted tool policy params", () => {
  it("passes the trusted tool policy into the runtime options", async () => {
    const frames = await sendPrompt({
      toolAllowlist: ["wechat_get_messages"],
      maxToolCalls: 4,
      maxOutputTokens: 1200,
      systemPrompt: "Reply task.",
    });

    expect(frames).toHaveLength(1);
    expect(frames[0]).toMatchObject({ id: "req-1", result: { accepted: true } });
    expect(state.instances).toHaveLength(1);
    expect(state.instances[0].options).toMatchObject({
      allowedTools: ["wechat_get_messages"],
      maxToolCalls: 4,
      maxOutputTokens: 1200,
      systemPrompt: "Reply task.",
    });
  });

  it("accepts every documented policy boundary", async () => {
    const allowedTools = Array.from(
      { length: 32 },
      (_, index) => `tool_${String(index).padStart(2, "0")}`,
    );
    allowedTools[0] = "t".repeat(128);
    const systemPrompt = "x".repeat(8000);

    const frames = await sendPrompt({
      toolAllowlist: allowedTools,
      maxToolCalls: 32,
      maxOutputTokens: 8192,
      systemPrompt,
    });

    expect(frames[0]).toMatchObject({ result: { accepted: true } });
    expect(state.instances).toHaveLength(1);
    expect(state.instances[0].options).toMatchObject({
      allowedTools,
      maxToolCalls: 32,
      maxOutputTokens: 8192,
      systemPrompt,
    });
  });

  it("reuses a cached runtime while the policy matches", async () => {
    const policy = {
      toolAllowlist: ["wechat_get_messages"],
      maxToolCalls: 4,
      maxOutputTokens: 1200,
      systemPrompt: "Reply task.",
    };
    await sendPrompt(policy);
    await sendPrompt(policy);

    expect(state.instances).toHaveLength(1);
    expect(state.instances[0].disposed).toBe(false);
  });

  it("rebuilds a cached runtime when any policy field changes", async () => {
    const base = {
      toolAllowlist: ["wechat_get_messages"],
      maxToolCalls: 4,
      maxOutputTokens: 1200,
      systemPrompt: "Reply task.",
    };
    await sendPrompt(base);
    await sendPrompt({ ...base, maxToolCalls: 5 });
    expect(state.instances).toHaveLength(2);
    expect(state.instances[0].disposed).toBe(true);

    await sendPrompt({ ...base, maxToolCalls: 5, toolAllowlist: ["wechat_get_messages", "wechat_search"] });
    expect(state.instances).toHaveLength(3);
    expect(state.instances[1].disposed).toBe(true);

    await sendPrompt({
      ...base,
      toolAllowlist: ["wechat_get_messages", "wechat_search"],
      maxToolCalls: 5,
      maxOutputTokens: 1500,
    });
    expect(state.instances).toHaveLength(4);
    expect(state.instances[2].disposed).toBe(true);

    await sendPrompt({
      toolAllowlist: ["wechat_get_messages", "wechat_search"],
      maxToolCalls: 5,
      maxOutputTokens: 1500,
      systemPrompt: "Rewrite the reply.",
    });
    expect(state.instances).toHaveLength(5);
    expect(state.instances[3].disposed).toBe(true);
  });

  const malformed: Array<{ name: string; overrides: Record<string, unknown> }> = [
    { name: "an empty allowlist", overrides: { toolAllowlist: [] } },
    { name: "a non-string tool name", overrides: { toolAllowlist: ["wechat_get_messages", 42] } },
    { name: "a blank tool name", overrides: { toolAllowlist: ["   "] } },
    { name: "an over-long tool name", overrides: { toolAllowlist: ["t".repeat(129)] } },
    {
      name: "an oversized allowlist",
      overrides: { toolAllowlist: Array.from({ length: 33 }, (_, index) => `tool_${index}`) },
    },
    { name: "a non-array allowlist", overrides: { toolAllowlist: "wechat_get_messages" } },
    { name: "a zero tool budget", overrides: { maxToolCalls: 0 } },
    { name: "an over-limit tool budget", overrides: { maxToolCalls: 33 } },
    { name: "a fractional tool budget", overrides: { maxToolCalls: 1.5 } },
    { name: "a string tool budget", overrides: { maxToolCalls: "4" } },
    { name: "a zero output ceiling", overrides: { maxOutputTokens: 0 } },
    { name: "an over-limit output ceiling", overrides: { maxOutputTokens: 8193 } },
    { name: "an infinite output ceiling", overrides: { maxOutputTokens: Number.POSITIVE_INFINITY } },
    { name: "an over-long system prompt", overrides: { systemPrompt: "x".repeat(8001) } },
    { name: "a non-string system prompt", overrides: { systemPrompt: 7 } },
  ];

  it.each(malformed)(
    "rejects $name with INVALID_PARAMS before touching a runtime",
    async ({ overrides }) => {
      const frames = await sendPrompt(overrides);

      expect(frames).toHaveLength(1);
      expect(frames[0]).toMatchObject({
        id: "req-1",
        error: { code: -32602, data: { errorCode: "INVALID_PARAMS" } },
      });
      expect(state.instances).toHaveLength(0);
    },
  );

  it("rejects a malformed policy without disposing the matching cached runtime", async () => {
    await sendPrompt({ toolAllowlist: ["wechat_get_messages"] });
    expect(state.instances).toHaveLength(1);

    const frames = await sendPrompt({ toolAllowlist: ["wechat_get_messages"], maxToolCalls: 0 });

    expect(frames[0]).toMatchObject({ error: { data: { errorCode: "INVALID_PARAMS" } } });
    expect(state.instances).toHaveLength(1);
    expect(state.instances[0].disposed).toBe(false);
  });
});
