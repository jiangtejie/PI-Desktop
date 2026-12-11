/**
 * Typed renderer access to the reply-suggest channels. Main owns every gate
 * (main window, on-shift operator, model binding); this client forwards the
 * target conversation and its display title only. The draft comes back for
 * preview — it is never sent automatically.
 */
import { IPC } from "@pi-desktop/shared";
import { invokeWechat } from "./wechat-api";

/**
 * One suggestion outcome as Main returns it. The shape mirrors the Main
 * manager's result; error codes travel through the rejected `WechatApiError`,
 * not this payload.
 */
export type WechatReplySuggestResult = {
  draft: string;
  providerId: string;
  modelId: string;
  toolCalls: number;
};

export function suggestWechatReply(input: {
  sessionId: string;
  sessionTitle?: string;
}): Promise<WechatReplySuggestResult> {
  return invokeWechat<WechatReplySuggestResult>(IPC.invoke.wechatSuggestReply, input);
}

export function cancelWechatReplySuggest(input: {
  sessionId: string;
}): Promise<{ ok: true }> {
  return invokeWechat<{ ok: true }>(IPC.invoke.wechatSuggestReplyCancel, input);
}
