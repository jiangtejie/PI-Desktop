import type { WechatMessageSummary, WechatSessionSummary } from "@pi-desktop/shared";
import type { InjectorRun } from "./wechat-injector";
import { checkSendTarget } from "./wechat-send-target";
import {
  messageIdSet,
  verifySendOutcome,
  type SendVerifyVerdict,
} from "./wechat-send-verify";

export type WechatSendRequest = {
  sessionId: string;
  sessionTitle: string;
  text: string;
};

export type WechatSendResult =
  | { status: "rejected"; reason: "not_found" | "ambiguous" | "prefix_collision" }
  | { status: "failed"; phase: string; error?: string }
  | { status: SendVerifyVerdict; phase: string; header?: string };

type Deps = {
  listSessions: (params: Record<string, unknown>) => Promise<unknown>;
  listMessages: (params: Record<string, unknown>) => Promise<unknown>;
  inject: InjectorRun;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  verifyTimeoutMs?: number;
  pollMs?: number;
};

function readSessions(value: unknown): WechatSessionSummary[] {
  if (typeof value !== "object" || value === null) return [];
  const sessions = (value as { sessions?: unknown }).sessions;
  return Array.isArray(sessions) ? (sessions as WechatSessionSummary[]) : [];
}

function readMessages(value: unknown): WechatMessageSummary[] {
  if (typeof value !== "object" || value === null) return [];
  const messages = (value as { messages?: unknown }).messages;
  return Array.isArray(messages) ? (messages as WechatMessageSummary[]) : [];
}

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * One guarded manual send: uniqueness precheck -> watermark -> injector ->
 * post-send verification. The injector is retried once only when it failed
 * before pasting the body; a verification result is never retried.
 */
export function createWechatSendService(deps: Deps) {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? defaultSleep;
  const verifyTimeoutMs = deps.verifyTimeoutMs ?? 10_000;
  const pollMs = deps.pollMs ?? 1_000;

  async function send(request: WechatSendRequest): Promise<WechatSendResult> {
    const page = await deps.listSessions({
      query: request.sessionTitle,
      limit: 100,
    });
    const target = checkSendTarget(readSessions(page), request.sessionTitle);
    if (!target.ok) return { status: "rejected", reason: target.reason };
    if (target.sessionId !== request.sessionId) {
      return { status: "rejected", reason: "not_found" };
    }

    const before = readMessages(
      await deps.listMessages({ sessionId: request.sessionId, limit: 30 }),
    );
    const beforeIds = messageIdSet(before);
    const startedAt = now();

    let injected = await deps.inject({
      target: request.sessionTitle,
      text: request.text,
    });
    if (!injected.ok && injected.phase !== "paste" && injected.phase !== "sent") {
      injected = await deps.inject({
        target: request.sessionTitle,
        text: request.text,
      });
    }
    if (!injected.ok) {
      return { status: "failed", phase: injected.phase, error: injected.error };
    }

    const deadline = now() + verifyTimeoutMs;
    let verdict: SendVerifyVerdict = "missing";
    for (;;) {
      const after = readMessages(
        await deps.listMessages({ sessionId: request.sessionId, limit: 30 }),
      );
      verdict = verifySendOutcome({
        beforeIds,
        after,
        text: request.text,
        notBefore: startedAt,
      });
      if (verdict !== "missing" || now() > deadline) break;
      await sleep(pollMs);
    }
    return { status: verdict, phase: injected.phase, header: injected.header };
  }

  return { send };
}
