/**
 * Typed renderer access to the guarded send channel. Main owns both gates
 * (on-shift operator, default-off setting); this client only forwards the
 * conversation and the text.
 */
import { IPC } from "@pi-desktop/shared";
import { invokeWechat } from "./wechat-api";

export type WechatSendOutcome = {
  status: "verified" | "unverified" | "missing" | "failed" | "rejected";
  reason?: string;
  phase?: string;
  error?: string;
  /** The message was sent but its audit row could not be written. */
  auditFailed?: boolean;
};

export function sendWechatMessage(input: {
  sessionId: string;
  sessionTitle: string;
  text: string;
}): Promise<WechatSendOutcome> {
  return invokeWechat<WechatSendOutcome>(IPC.invoke.wechatSendMessage, input);
}
