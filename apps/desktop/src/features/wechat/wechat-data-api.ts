import type {
  WechatConnectionStatus,
  WechatMessagePage,
  WechatSessionPage,
} from "@pi-desktop/shared";
import { IPC } from "@pi-desktop/shared";
import { invokeWechat, wechatApi } from "./wechat-api";

/**
 * Typed renderer access to the WeChat data service (sessions and messages).
 *
 * Every call goes through the retained, sender-asserted data channels; the
 * connection channel family stays in `wechat-api`. Defaults match the initial
 * workbench page (50 conversations, 100 messages); the data service clamps the
 * limit to at most 100, so no caller can widen the read.
 */

export type WechatSessionsQuery = { limit?: number };
export type WechatMessagesQuery = { sessionId: string; limit?: number };

export type WechatDataApi = {
  /** Explicit lazy-start edge; never call during passive boot. */
  ensureConnected(): Promise<WechatConnectionStatus>;
  sessions(query?: WechatSessionsQuery): Promise<WechatSessionPage>;
  messages(query: WechatMessagesQuery): Promise<WechatMessagePage>;
};

export const wechatDataApi: WechatDataApi = {
  ensureConnected: () => wechatApi.status(),
  sessions: (query = {}) =>
    invokeWechat<WechatSessionPage>(IPC.invoke.wechatSessionsList, {
      limit: query.limit ?? 50,
    }),
  messages: (query) =>
    invokeWechat<WechatMessagePage>(IPC.invoke.wechatMessagesList, {
      sessionId: query.sessionId,
      limit: query.limit ?? 100,
    }),
};
