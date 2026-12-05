/**
 * Typed renderer access to the WeChat data service (sessions, messages, media).
 *
 * Every call goes through the retained, sender-asserted data channels; the
 * connection channel family stays in `wechat-api`. Defaults match the initial
 * workbench page (50 conversations, 100 messages); the data service clamps the
 * session limit to at most 100. Message search defaults to 20 hits and the
 * service caps it at 50; an explicit 0 falls back to that 20 default rather
 * than a 1-hit page (the shared clamp treats a falsy limit as omitted).
 * Image/voice reads name one message media id and return the decoded payload
 * the host already produced; a video read returns the host-minted stream URL
 * instead of bytes (ADR 0350), never a filesystem path.
 */
import type {
  WechatConnectionStatus,
  WechatMediaResult,
  WechatMessagePage,
  WechatMessageSearchPage,
  WechatSessionPage,
  WechatVideoResult,
} from "@pi-desktop/shared";
import { IPC } from "@pi-desktop/shared";
import { invokeWechat, wechatApi } from "./wechat-api";

export type WechatSessionsQuery = { query?: string; limit?: number };
export type WechatMessagesQuery = { sessionId: string; limit?: number };
export type WechatMessageSearchQuery = { query: string; limit?: number };
export type WechatMediaQuery = { mediaId: string };

export type WechatDataApi = {
  /** Explicit lazy-start edge; never call during passive boot. */
  ensureConnected(): Promise<WechatConnectionStatus>;
  sessions(query?: WechatSessionsQuery): Promise<WechatSessionPage>;
  messages(query: WechatMessagesQuery): Promise<WechatMessagePage>;
  searchMessages(query: WechatMessageSearchQuery): Promise<WechatMessageSearchPage>;
  media(query: WechatMediaQuery): Promise<WechatMediaResult>;
  video(query: WechatMediaQuery): Promise<WechatVideoResult>;
};

export const wechatDataApi: WechatDataApi = {
  ensureConnected: () => wechatApi.status(),
  sessions: (query = {}) =>
    invokeWechat<WechatSessionPage>(IPC.invoke.wechatSessionsList, {
      query: query.query ?? "",
      limit: query.limit ?? 50,
    }),
  messages: (query) =>
    invokeWechat<WechatMessagePage>(IPC.invoke.wechatMessagesList, {
      sessionId: query.sessionId,
      limit: query.limit ?? 100,
    }),
  searchMessages: (query) =>
    invokeWechat<WechatMessageSearchPage>(IPC.invoke.wechatMessagesSearch, {
      query: query.query,
      limit: query.limit ?? 20,
    }),
  media: (query) =>
    invokeWechat<WechatMediaResult>(IPC.invoke.wechatMediaGet, {
      mediaId: query.mediaId,
    }),
  video: (query) =>
    invokeWechat<WechatVideoResult>(IPC.invoke.wechatMediaVideo, {
      mediaId: query.mediaId,
    }),
};
