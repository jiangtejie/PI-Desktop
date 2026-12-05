import { IPC } from "@pi-desktop/shared";
import type { BrowserWindow, IpcMainInvokeEvent } from "electron";
import type { WechatConnectionController } from "../wechat-connection";
import {
  wechatKeyStatus,
  wechatMediaGet,
  wechatMessagesList,
  wechatScopeStatus,
  wechatSessionsList,
} from "../wechat-service";
import type { IpcRegistrar } from "./types";

export function registerWechatIpc({
  registrar,
  getMainWindow,
  controller,
}: {
  registrar: IpcRegistrar;
  getMainWindow: () => BrowserWindow | null;
  controller: WechatConnectionController;
}) {
  /**
   * Every WeChat channel is pinned to the trusted main window. Renderer
   * arguments are never forwarded to the connection controller: Main always
   * uses the staged root and keys, so a path or key value cannot cross the
   * boundary.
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
  const handleData = (
    channel: string,
    read: (params: unknown) => Promise<unknown>,
  ): void => {
    registrar.handleWithEvent(channel, async (event, params: unknown) => {
      assertTrustedSender(event);
      return read(params);
    });
  };

  handleConnection(IPC.invoke.wechatConnectionGet, () => controller.get());
  handleConnection(IPC.invoke.wechatConnectionChooseRoot, () => controller.chooseRoot());
  handleConnection(IPC.invoke.wechatConnectionImportKeyRing, () =>
    controller.importKeyRing(),
  );
  handleConnection(IPC.invoke.wechatConnectionImportImageKeys, () =>
    controller.importImageKeys(),
  );
  handleConnection(IPC.invoke.wechatConnectionAcquireKeys, () =>
    controller.acquireKeys(),
  );
  handleConnection(IPC.invoke.wechatConnectionConnect, () => controller.connect());
  handleConnection(IPC.invoke.wechatConnectionCancel, () => controller.cancel());
  handleConnection(IPC.invoke.wechatConnectionDisconnect, () => controller.disconnect());
  handleConnection(IPC.invoke.wechatConnectionStatus, () => controller.status());

  /**
   * Retained typed data channels for P1-B surfaces and tests. The P1-A
   * Settings page uses only the connection/status channels; agent tools go
   * through the host-core `wechat.execute` bridge.
   */
  handleData(IPC.invoke.wechatSessionsList, (params) => wechatSessionsList(params));
  handleData(IPC.invoke.wechatMessagesList, (params) => wechatMessagesList(params));
  handleData(IPC.invoke.wechatScopeStatus, () => wechatScopeStatus());
  handleData(IPC.invoke.wechatKeyStatus, () => wechatKeyStatus());
  handleData(IPC.invoke.wechatMediaGet, (params) => wechatMediaGet(params));
}
