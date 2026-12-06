/**
 * Agent-mode declarations for the native WeChat tool family (ADR 0349).
 *
 * Host-core owns execution, risk, and the Plan/Goal policy; this module only
 * says what the model is offered. The five tools are fixed declarations, not
 * ToolSearch-deferred: a capability the model has to go looking for is one it
 * will not use. Names, limits, required fields, and descriptions mirror
 * `crates/host-core/src/rpc/wechat_tools.rs`; the cross-language parity test
 * reads both sources.
 */
import type { WechatToolName } from "@pi-desktop/shared";
import { Type } from "typebox";

export const WECHAT_TOOL_NAMES = [
  "wechat_list_sessions",
  "wechat_get_messages",
  "wechat_list_contacts",
  "wechat_search_messages",
  "wechat_get_media",
] as const satisfies readonly WechatToolName[];

/** Low-risk reads the contract modes (Plan/Goal) may also execute. Media is
 * medium risk and stays denied there, per spec 5.3. */
export const WECHAT_PLAN_SAFE_TOOL_NAMES = [
  "wechat_list_sessions",
  "wechat_get_messages",
  "wechat_list_contacts",
  "wechat_search_messages",
] as const satisfies readonly WechatToolName[];

export const wechatToolParameters = {
  wechat_list_sessions: {
    limit: Type.Optional(Type.Number({ minimum: 1, maximum: 100 })),
  },
  wechat_get_messages: {
    sessionId: Type.String({ minLength: 1 }),
    limit: Type.Optional(Type.Number({ minimum: 1, maximum: 50 })),
  },
  wechat_list_contacts: {
    query: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
    limit: Type.Optional(Type.Number({ minimum: 1, maximum: 50 })),
  },
  wechat_search_messages: {
    query: Type.String({ minLength: 1, maxLength: 200 }),
    limit: Type.Optional(Type.Number({ minimum: 1, maximum: 20 })),
  },
  wechat_get_media: {
    mediaId: Type.String({ minLength: 1 }),
  },
};

/** Wording is the host-core definition verbatim so the two surfaces cannot
 * describe the same tool differently. */
export const wechatToolDescriptions: Record<WechatToolName, string> = {
  wechat_list_sessions:
    "List recent WeChat conversations. Read-only. Requires Settings -> WeChat. Returns sessions with key coverage; at most `limit` (default 50, max 100).",
  wechat_get_messages:
    "Read the most recent messages in one WeChat conversation. Read-only. Requires a prior connected account. At most `limit` messages (default 20, max 50); text is truncated.",
  wechat_list_contacts:
    "List or search WeChat contacts. Read-only. Requires Settings -> WeChat. `query` matches display name, remark, nickname, alias, or username; at most `limit` contacts (default 20, max 50).",
  wechat_search_messages:
    "Search WeChat message bodies on the connected account. Read-only. Requires the WeChat search index. At most `limit` hits (default 10, max 20); snippets are truncated. Use wechat_get_messages for a session's history.",
  wechat_get_media:
    "Read one WeChat image, voice, or video reference from a mediaId returned by wechat_get_messages. Images may return a bounded thumbnail; voice and video return metadata only. Read-only; medium risk.",
};

const wechatDescriptionsByName: ReadonlyMap<string, string> = new Map(
  Object.entries(wechatToolDescriptions),
);

/** Description of one WeChat tool, or undefined for any other tool name. */
export function wechatToolDescription(name: string): string | undefined {
  return wechatDescriptionsByName.get(name);
}

const wechatToolNames = new Set<string>(WECHAT_TOOL_NAMES);

/**
 * True for the five fixed WeChat reads. Their host round trip may wait on the
 * data service, so the runtime abandons the local wait when a Stop lands
 * instead of holding the turn open; returning early cannot leave a write
 * behind because the family is read-only.
 */
export function isWechatReadTool(name: string): boolean {
  return wechatToolNames.has(name);
}
