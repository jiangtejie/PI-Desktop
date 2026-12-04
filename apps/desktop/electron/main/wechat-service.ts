import { app, utilityProcess } from "electron";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { getModuleDirectory } from "./module-path";

/** P0 spike client for the fixture WeChat data utility process. */

type ServiceError = { code: string; message: string };
type ServiceResponse = { id: number; ok: boolean; data?: unknown; error?: ServiceError };
type Pending = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

let child: ReturnType<typeof utilityProcess.fork> | null = null;
let nextId = 1;
const pending = new Map<number, Pending>();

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

function rejectAll(error: Error): void {
  for (const [id, entry] of pending) {
    clearTimeout(entry.timer);
    entry.reject(error);
    pending.delete(id);
  }
}

function ensureService(): ReturnType<typeof utilityProcess.fork> {
  if (child) return child;
  const spawned = utilityProcess.fork(resolveServiceEntry(), [], {
    serviceName: "wechat-data-spike",
    env: {
      ...process.env,
      PI_WECHAT_DATA_ROOT: process.env.PI_SPIKE_WECHAT_ROOT ?? "",
      PI_WECHAT_KEYS_FILE:
        process.env.PI_SPIKE_WECHAT_KEYS_FILE ?? process.env.PI_WECHAT_KEYS_FILE ?? "",
      PI_WECHAT_IMAGE_KEYS_FILE:
        process.env.PI_SPIKE_WECHAT_IMAGE_KEYS_FILE ??
        process.env.PI_WECHAT_IMAGE_KEYS_FILE ??
        "",
      PI_WECHAT_REAL:
        process.env.PI_SPIKE_WECHAT_REAL ?? process.env.PI_WECHAT_REAL ?? "",
    },
  });
  spawned.on("message", (message: unknown) => {
    const response = message as ServiceResponse;
    if (!response || typeof response.id !== "number") return;
    const entry = pending.get(response.id);
    if (!entry) return;
    pending.delete(response.id);
    clearTimeout(entry.timer);
    if (response.ok) {
      entry.resolve(response.data);
      return;
    }
    const error = new Error(response.error?.message ?? "wechat data service failed");
    const code = response.error?.code;
    entry.reject(Object.assign(error, { code, errorCode: code }));
  });
  spawned.on("exit", (code: number) => {
    child = null;
    rejectAll(new Error(`wechat data service exited with code ${code}`));
  });
  app.once("before-quit", () => {
    child?.kill();
    child = null;
    rejectAll(new Error("wechat data service is shutting down"));
  });
  child = spawned;
  return spawned;
}

export function callWechatService<T>(
  method: string,
  params?: unknown,
  timeoutMs = 10000,
): Promise<T> {
  let service: ReturnType<typeof utilityProcess.fork>;
  try {
    service = ensureService();
  } catch (error) {
    return Promise.reject(error);
  }
  const id = nextId++;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`wechat data service timed out: ${method}`));
    }, timeoutMs);
    pending.set(id, {
      resolve: resolve as (value: unknown) => void,
      reject,
      timer,
    });
    service.postMessage({ id, method, params });
  });
}

export function wechatSessionsList(params?: unknown): Promise<unknown> {
  return callWechatService("sessions.list", params, 60000);
}

export function wechatMessagesList(params?: unknown): Promise<unknown> {
  return callWechatService("messages.list", params, 60000);
}

export function wechatScopeStatus(): Promise<unknown> {
  return callWechatService("scope.status");
}

export function wechatReadFile(params?: unknown): Promise<unknown> {
  return callWechatService("files.read", params);
}

export function wechatKeyStatus(): Promise<unknown> {
  return callWechatService("keys.status", undefined, 60000);
}

export function wechatMediaGet(params?: unknown): Promise<unknown> {
  return callWechatService("media.get", params, 60000);
}

export function wechatServiceHealth(): Promise<unknown> {
  return callWechatService("health");
}
