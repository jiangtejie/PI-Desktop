import { IPC } from "@pi-desktop/shared";
import type { IpcRegistrar } from "./types";
import {
  wechatKeyStatus,
  wechatMediaGet,
  wechatMessagesList,
  wechatReadFile,
  wechatScopeStatus,
  wechatSessionsList,
} from "../wechat-service";

type PluginTool = {
  fullName: string;
  pluginId: string;
  name: string;
  description: string;
  risk?: string;
  schema?: unknown;
  planSafeActions?: readonly string[];
  execute: (args: unknown, ctx?: unknown) => Promise<unknown>;
};

type PluginRegistry = {
  getTools(): PluginTool[];
};

function describeTool(tool: PluginTool) {
  return {
    fullName: tool.fullName,
    pluginId: tool.pluginId,
    name: tool.name,
    description: tool.description,
    risk: tool.risk ?? null,
    planSafeActions: tool.planSafeActions ?? [],
  };
}

/**
 * P0 spike channels. The fixture service and the plugin probe are removed when
 * P1 replaces them with the host-owned `wechat` tool provider.
 */
export function registerWechatIpc({
  registrar,
  plugins,
}: {
  registrar: IpcRegistrar;
  plugins: PluginRegistry;
}) {
  registrar.handle(IPC.invoke.wechatSessionsList, async (params: unknown) =>
    wechatSessionsList(params),
  );
  registrar.handle(IPC.invoke.wechatMessagesList, async (params: unknown) =>
    wechatMessagesList(params),
  );
  registrar.handle(IPC.invoke.wechatScopeStatus, async () => wechatScopeStatus());
  registrar.handle(IPC.invoke.wechatKeyStatus, async () => wechatKeyStatus());
  registrar.handle(IPC.invoke.wechatMediaGet, async (params: unknown) =>
    wechatMediaGet(params),
  );
  registrar.handle(IPC.invoke.wechatReadFile, async (params: unknown) =>
    wechatReadFile(params),
  );
  registrar.handle(IPC.invoke.wechatPluginToolProbe, async (params: unknown) => {
    const input = (params ?? {}) as { limit?: unknown };
    const limit = Math.max(1, Math.min(20, Number(input.limit ?? 5) || 5));
    const tools = plugins.getTools().filter((tool) => tool.pluginId === "spike.wechat");
    const target = tools.find((tool) => tool.name === "list_sessions");
    if (!target) {
      return {
        tools: tools.map(describeTool),
        executed: null,
        error: "spike.wechat list_sessions tool is not registered",
      };
    }
    const executed = await target.execute(
      { limit },
      { sessionId: "spike-session", turnId: "spike-turn", mode: "agent" },
    );
    return { tools: tools.map(describeTool), executed };
  });
}
