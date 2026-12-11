import { IPC, type WechatConnectionStatus, type WechatVideoResult } from "@pi-desktop/shared";
import type { BrowserWindow, IpcMainInvokeEvent } from "electron";
import type { WechatConnectionController } from "../wechat-connection";
import { controllerError, toolErrorCode } from "../wechat-connection-contract";
import {
  clearWechatMediaTokens,
  readVideoPosterDataUrl,
  validateWechatVideoDescriptor,
  wechatMediaTokens,
} from "../wechat-media-protocol";
import {
  wechatContactsAvatar,
  wechatContactsList,
  wechatKeyStatus,
  wechatMediaGet,
  wechatMediaVideo,
  wechatMessagesList,
  wechatMessagesSearch,
  wechatScopeStatus,
  wechatSessionsList,
  wechatServiceSupervisor,
} from "../wechat-service";
import type { IpcRegistrar } from "./types";

/**
 * A requested connect replaced the account only when the controller reports a
 * live connection and no error. Every expected failure — denied consent, the
 * cancel/disconnect fence, invalid config or keys, and a failed switch that
 * restored the still-live previous generation (which reports `connected` plus
 * an `errorCode`) — keeps the previous account, so only this shape may end
 * work that reads that account.
 */
export function connectReplacedAccount(status: WechatConnectionStatus): boolean {
  return status.state === "connected" && status.errorCode === undefined;
}

export function registerWechatIpc({
  registrar,
  getMainWindow,
  controller,
  requireAdmin,
  onConnected,
  onDisconnected,
}: {
  registrar: IpcRegistrar;
  getMainWindow: () => BrowserWindow | null;
  controller: WechatConnectionController;
  /**
   * The admin gate for connection and key management. Main's operator session
   * enforces the unlocked admin window; a renderer-supplied role is never
   * trusted. Read-only status channels stay available to the on-shift
   * operator so the page can explain what is locked.
   */
  requireAdmin: () => Promise<unknown>;
  /**
   * Runs only after a requested connect actually replaced the account
   * (`connectReplacedAccount`). Main-owned work that reads the previous
   * account (the hidden reply-suggest turn) ends here, the same way it does
   * on disconnect; a failed attempt keeps the previous account and its work.
   */
  onConnected?: () => void;
  /**
   * Runs after a requested disconnect replaced the account. Main-owned work
   * that reads the previous account (the hidden reply-suggest turn) ends here.
   */
  onDisconnected?: () => void;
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
  const handleConnection = (
    channel: string,
    run: () => Promise<unknown>,
    options: { admin?: boolean } = {},
  ): void => {
    registrar.handleWithEvent(channel, async (event) => {
      assertTrustedSender(event);
      if (options.admin) await requireAdmin();
      return run();
    });
  };
  /**
   * The only connection channel with a renderer argument: an opaque account
   * folder id. Main re-discovers and validates it; a path can never cross.
   */
  const handleRootSelection = (channel: string): void => {
    registrar.handleWithEvent(channel, async (event, params) => {
      assertTrustedSender(event);
      await requireAdmin();
      const rootId =
        params && typeof params === "object"
          ? (params as { rootId?: unknown }).rootId
          : undefined;
      if (
        typeof rootId !== "string" ||
        rootId.trim().length === 0 ||
        rootId.length > 256
      ) {
        throw Object.assign(new Error("invalid account folder id"), {
          errorCode: "WECHAT_CONNECTION_INVALID",
        });
      }
      return controller.selectRoot(rootId.trim());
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
  handleConnection(IPC.invoke.wechatConnectionListRoots, () => controller.listRoots(), {
    admin: true,
  });
  handleRootSelection(IPC.invoke.wechatConnectionSelectRoot);
  handleConnection(IPC.invoke.wechatConnectionChooseRoot, () => controller.chooseRoot(), {
    admin: true,
  });
  handleConnection(
    IPC.invoke.wechatConnectionImportKeyRing,
    () => controller.importKeyRing(),
    { admin: true },
  );
  handleConnection(
    IPC.invoke.wechatConnectionImportImageKeys,
    () => controller.importImageKeys(),
    { admin: true },
  );
  handleConnection(IPC.invoke.wechatConnectionAcquireKeys, () =>
    controller.acquireKeys(),
  { admin: true });
  // A connect or disconnect replaces the account the service reads from, so
  // every URL minted for the previous connection must stop resolving — also
  // when the attempt itself fails.
  handleConnection(
    IPC.invoke.wechatConnectionConnect,
    async () => {
      try {
        const status = await controller.connect();
        // `connect()` resolves with a status for every expected failure, so
        // the owner is told only when the connect really replaced the account.
        if (connectReplacedAccount(status)) onConnected?.();
        return status;
      } finally {
        clearWechatMediaTokens();
      }
    },
    { admin: true },
  );
  handleConnection(IPC.invoke.wechatConnectionCancel, () => controller.cancel(), {
    admin: true,
  });
  handleConnection(
    IPC.invoke.wechatConnectionDisconnect,
    async () => {
      try {
        const status = await controller.disconnect();
        onDisconnected?.();
        return status;
      } finally {
        clearWechatMediaTokens();
      }
    },
    { admin: true },
  );
  handleConnection(IPC.invoke.wechatConnectionStatus, () => controller.status());

  /**
   * Retained typed data channels for P1-B surfaces and tests. The P1-A
   * Settings page uses only the connection/status channels; agent tools go
   * through the host-core `wechat.execute` bridge.
   */
  handleData(IPC.invoke.wechatSessionsList, (params) => wechatSessionsList(params));
  handleData(IPC.invoke.wechatContactsList, (params) => wechatContactsList(params));
  handleData(IPC.invoke.wechatContactsAvatar, (params) => wechatContactsAvatar(params));
  handleData(IPC.invoke.wechatMessagesList, (params) => wechatMessagesList(params));
  handleData(IPC.invoke.wechatMessagesSearch, (params) => wechatMessagesSearch(params));
  handleData(IPC.invoke.wechatScopeStatus, () => wechatScopeStatus());
  handleData(IPC.invoke.wechatKeyStatus, () => wechatKeyStatus());
  handleData(IPC.invoke.wechatMediaGet, (params) => wechatMediaGet(params));

  /**
   * Cached video is the one WeChat payload that becomes a URL instead of
   * bytes (ADR 0350). The service only locates a descriptor; Main validates it
   * against the stored connection and mints the opaque token the renderer
   * plays. Renderer arguments never become a path: no input to this handler
   * can select a file. The supervisor generation is captured before the lookup
   * and compared after it, so a connection change during the call fails the
   * mint instead of producing a cross-connection URL.
   */
  registrar.handleWithEvent(
    IPC.invoke.wechatMediaVideo,
    async (event, params: unknown): Promise<WechatVideoResult> => {
      assertTrustedSender(event);
      const status = await controller.get();
      const dataRoot = typeof status?.dataRoot === "string" ? status.dataRoot.trim() : "";
      if (!dataRoot) {
        throw controllerError("WECHAT_NOT_CONNECTED", "WeChat is not connected");
      }
      // Capture the connection fence before any await below.
      const connectionGeneration = wechatServiceSupervisor.generation;
      let descriptor: unknown;
      try {
        descriptor = await wechatMediaVideo(params);
      } catch (error) {
        // Only the stable code survives: service messages may carry details.
        throw controllerError(toolErrorCode(error, "WECHAT_MEDIA_UNAVAILABLE"));
      }
      let validated: { filePath: string; size: number; mtimeMs: number };
      try {
        validated = validateWechatVideoDescriptor(descriptor, dataRoot);
      } catch (error) {
        throw controllerError(toolErrorCode(error, "WECHAT_MEDIA_UNAVAILABLE"));
      }
      // A connect or disconnect may have completed while the service was
      // answering; the descriptor then belongs to a connection that no longer
      // exists. Fail closed instead of minting a cross-connection URL.
      const generation = wechatServiceSupervisor.generation;
      if (generation !== connectionGeneration) {
        throw controllerError("WECHAT_RESTARTING", "the WeChat connection changed");
      }
      const minted = wechatMediaTokens.mint({
        filePath: validated.filePath,
        size: validated.size,
        mtimeMs: validated.mtimeMs,
        generation,
      });
      // The service envelope's other fields stay in Main: the renderer only
      // ever sees the typed result. The poster is the one optional exception,
      // and only in its bounded data-URL shape.
      const posterDataUrl = readVideoPosterDataUrl(descriptor);
      return {
        kind: "video",
        mime: "video/mp4",
        bytes: validated.size,
        expiresAt: minted.expiresAt,
        url: minted.url,
        ...(posterDataUrl ? { posterDataUrl } : {}),
      };
    },
  );
}
