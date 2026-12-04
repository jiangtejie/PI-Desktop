import { IPC } from "@pi-desktop/shared";
import type { BrowserWindow, IpcMainInvokeEvent } from "electron";
import type { WechatConnectionController } from "../wechat-connection";
import {
  wechatKeyStatus,
  wechatMediaGet,
  wechatMessagesList,
  wechatReadFile,
  wechatScopeStatus,
  wechatSessionsList,
} from "../wechat-service";
import type { IpcRegistrar } from "./types";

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

export function registerWechatIpc({
  registrar,
  plugins,
  getMainWindow,
  controller,
}: {
  registrar: IpcRegistrar;
  plugins: PluginRegistry;
  getMainWindow: () => BrowserWindow | null;
  controller: WechatConnectionController;
}) {
  /**
   * The eight P1-A connection channels are pinned to the trusted main window.
   * Renderer arguments are never forwarded: Main always uses the staged root
   * and keys, so a path or key value cannot cross the boundary.
   */
  const assertTrustedSender = (event: IpcMainInvokeEvent): void => {
    registrar.assertMainWindowSender(event);
    const window = getMainWindow();
    if (!window || window.isDestroyed()) {
      throw Object.assign(new Error("renderer is not the main window"), {
        errorCode: "PERMISSION_DENIED",
      });
    }
  };
  const handleConnection = (channel: string, run: () => Promise<unknown>): void => {
    registrar.handleWithEvent(channel, async (event) => {
      assertTrustedSender(event);
      return run();
    });
  };

  handleConnection(IPC.invoke.wechatConnectionGet, () => controller.get());
  handleConnection(IPC.invoke.wechatConnectionChooseRoot, () => controller.chooseRoot());
  handleConnection(IPC.invoke.wechatConnectionImportKeyRing, () => controller.importKeyRing());
  handleConnection(IPC.invoke.wechatConnectionImportImageKeys, () =>
    controller.importImageKeys(),
  );
  handleConnection(IPC.invoke.wechatConnectionConnect, () => controller.connect());
  handleConnection(IPC.invoke.wechatConnectionCancel, () => controller.cancel());
  handleConnection(IPC.invoke.wechatConnectionDisconnect, () => controller.disconnect());
  handleConnection(IPC.invoke.wechatConnectionStatus, () => controller.status());

  /**
   * P0 spike channels. The fixture service and the plugin probe are removed
   * when Task 12 retires them.
   */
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
