import { describe, expect, it } from "vitest";
import { IPC } from "./protocol.js";
import type {
  WechatConnectionStatus,
  WechatToolErrorCode,
  WechatToolName,
} from "./wechat.js";

describe("WeChat P1-A contract", () => {
  it("publishes the connection channels", () => {
    expect(IPC.invoke.wechatConnectionGet).toBe("pi-desktop/wechat/connection.get");
    expect(IPC.invoke.wechatConnectionChooseRoot).toBe(
      "pi-desktop/wechat/connection.chooseRoot",
    );
    expect(IPC.invoke.wechatConnectionImportKeyRing).toBe(
      "pi-desktop/wechat/connection.importKeyRing",
    );
    expect(IPC.invoke.wechatConnectionImportImageKeys).toBe(
      "pi-desktop/wechat/connection.importImageKeys",
    );
    expect(IPC.invoke.wechatConnectionConnect).toBe(
      "pi-desktop/wechat/connection.connect",
    );
    expect(IPC.invoke.wechatConnectionCancel).toBe(
      "pi-desktop/wechat/connection.cancel",
    );
    expect(IPC.invoke.wechatConnectionDisconnect).toBe(
      "pi-desktop/wechat/connection.disconnect",
    );
    expect(IPC.invoke.wechatConnectionStatus).toBe(
      "pi-desktop/wechat/connection.status",
    );
  });

  it("keeps the five tool names stable", () => {
    const names: WechatToolName[] = [
      "wechat_list_sessions",
      "wechat_get_messages",
      "wechat_list_contacts",
      "wechat_search_messages",
      "wechat_get_media",
    ];
    expect(names).toHaveLength(5);
  });

  it("keeps the P1-A error codes stable", () => {
    const codes: WechatToolErrorCode[] = [
      "WECHAT_NOT_CONNECTED",
      "WECHAT_KEY_INVALID",
      "WECHAT_KEY_PARTIAL",
      "WECHAT_DB_UNSUPPORTED",
      "WECHAT_DB_BUSY",
      "WECHAT_MEDIA_UNAVAILABLE",
      "WECHAT_MEDIA_UNSUPPORTED",
      "WECHAT_IMAGE_KEY_REQUIRED",
      "WECHAT_PERMISSION_DENIED",
      "WECHAT_SECRET_UNAVAILABLE",
      "WECHAT_RESTARTING",
      "WECHAT_TIMEOUT",
      "WECHAT_CONNECTION_INVALID",
      "WECHAT_UNSUPPORTED",
    ];
    expect(new Set(codes).size).toBe(codes.length);
    const status: Pick<WechatConnectionStatus, "state"> = { state: "disconnected" };
    expect(status.state).toBe("disconnected");
  });

  it("declares the message-search index code", () => {
    // The data service reports a missing FTS index through messages.search;
    // the shared union is where Main and the renderer learn the code.
    const code: WechatToolErrorCode = "WECHAT_INDEX_NOT_READY";
    expect(code).toBe("WECHAT_INDEX_NOT_READY");
  });
});
