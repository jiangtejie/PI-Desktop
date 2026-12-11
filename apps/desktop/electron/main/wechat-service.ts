import { utilityProcess } from "electron";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { onConfirmedQuit } from "./bootstrap/confirmed-quit";
import { shutdownInstalledWechatConnectionController } from "./wechat-connection";
import { minimalChildEnv } from "./child-process-env";
import { getModuleDirectory } from "./module-path";
import {
  WechatServiceSupervisor,
  type ServiceProcess,
} from "./wechat-service-supervisor";

/**
 * P1-A adapter for the WeChat data utility process.
 *
 * The supervisor owns generations and the pending map; this module owns the
 * Electron boundary only: the entry path, the service name, and the child
 * environment. The child receives the closed minimal allowlist and never
 * `...process.env`, so no provider key, `PI_WECHAT_*` value, or key-file path
 * can reach it. Key material only travels through `connection.connect`.
 */

function resolveServiceEntry(): string {
  const candidates = [
    join(
      getModuleDirectory(import.meta.url),
      "../../../../packages/wechat-data/src/service.cjs",
    ),
    join(process.resourcesPath || "", "wechat-data/service.cjs"),
    join(process.resourcesPath || "", "wechat-data/src/service.cjs"),
  ];
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  throw new Error("wechat-data service entry not found");
}

function forkServiceProcess(env: Record<string, string>): ServiceProcess {
  const service = utilityProcess.fork(resolveServiceEntry(), [], {
    serviceName: "wechat-data",
    env: { ...minimalChildEnv(), ...env },
  });
  return {
    postMessage: (message) => service.postMessage(message),
    on: (event, handler) => {
      if (event === "exit") service.on("exit", handler);
      else service.on("message", handler);
    },
    kill: () => {
      service.kill();
    },
    pid: service.pid,
  };
}

/** The single supervisor shared with the connection controller and tools. */
export const wechatServiceSupervisor = new WechatServiceSupervisor({
  fork: forkServiceProcess,
});

onConfirmedQuit(() => {
  // Stop crash recovery before the supervisor tears the process down; a
  // pending restart must never spawn during shutdown.
  shutdownInstalledWechatConnectionController();
  wechatServiceSupervisor.disconnect();
});

export function callWechatService<T>(
  method: string,
  params?: unknown,
  timeoutMs = 10000,
): Promise<T> {
  return wechatServiceSupervisor.call<T>(method, params, timeoutMs);
}

export function wechatSessionsList(params?: unknown): Promise<unknown> {
  return callWechatService("sessions.list", params, 60000);
}

/** D1: the bounded, read-only contact page for the Customers surface. */
export function wechatContactsList(params?: unknown): Promise<unknown> {
  return callWechatService("contacts.list", params, 60000);
}

/** Optional local avatar for one contact; the renderer falls back to a monogram. */
export function wechatContactsAvatar(params?: unknown): Promise<unknown> {
  return callWechatService("contacts.avatar", params, 30000);
}

export function wechatMessagesList(params?: unknown): Promise<unknown> {
  return callWechatService("messages.list", params, 60000);
}

/** Read-only unseen window used only by the Main issue engine. */
export function wechatMessagesSince(params?: unknown): Promise<unknown> {
  return callWechatService("messages.since", params, 60000);
}

export function wechatMessagesSearch(params?: unknown): Promise<unknown> {
  return callWechatService("messages.search", params, 60000);
}

export function wechatScopeStatus(): Promise<unknown> {
  return callWechatService("scope.status");
}

export function wechatKeyStatus(): Promise<unknown> {
  return callWechatService("keys.status", undefined, 60000);
}

export function wechatMediaGet(params?: unknown): Promise<unknown> {
  return callWechatService("media.get", params, 60000);
}

/**
 * Locates a cached video for one message; the service answers with a bounded
 * descriptor (account root, POSIX relative path, size, mtime), never bytes or
 * an absolute path. Main re-validates it before minting a media token.
 */
export function wechatMediaVideo(params?: unknown): Promise<unknown> {
  return callWechatService("media.video", params, 60000);
}

/** Key discovery runs in an isolated idle service, not the live connection. */
export function wechatKeysAcquire(params?: unknown): Promise<unknown> {
  return wechatServiceSupervisor.callOneShot("keys.acquire", params);
}

/** Offline DAT image-key derivation; no running WeChat process is needed. */
export function wechatImageKeysDerive(params?: unknown): Promise<unknown> {
  return wechatServiceSupervisor.callOneShot("keys.deriveImage", params);
}
