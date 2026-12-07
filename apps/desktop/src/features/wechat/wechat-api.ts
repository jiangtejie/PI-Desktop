import type {
  Result,
  WechatConnectionStatus,
  WechatKeyAcquisitionMeta,
  WechatKeyImportMeta,
  WechatRootList,
} from "@pi-desktop/shared";
import { IPC } from "@pi-desktop/shared";

/**
 * Typed renderer access to the Main-owned WeChat connection.
 *
 * Main owns the pickers, the staged selection, the consent dialog, the service
 * generations, and the host config. The renderer never supplies a path or a key
 * value and never reads a file: every call below is an argument-free invoke that
 * returns metadata only. Components go through this module so `Result`
 * unwrapping and the stable WeChat error code live in one place.
 */

/** The directory picker's answer; `path` is the picker result, never renderer input. */
export type WechatRootSelection = { path: string } | { canceled: true };

/** Key-ring import metadata: version and key count, never key material. */
export type WechatKeyRingSelection = WechatKeyImportMeta | { canceled: true };

export type WechatImageKeysSelection = { configured: true } | { canceled: true };

/** What the page has staged in Main memory during this connect flow. */
export type WechatStagedSelection = {
  root: string | null;
  keyRing: WechatKeyImportMeta | null;
  imageKeys: boolean;
};

export const EMPTY_WECHAT_STAGED: WechatStagedSelection = {
  root: null,
  keyRing: null,
  imageKeys: false,
};

/** A failed connection call; `code` and `errorCode` carry the same stable code. */
export type WechatApiError = Error & {
  code: string;
  errorCode: string;
  details?: unknown;
};

function wechatApiError(code: string, message: string, details?: unknown): WechatApiError {
  return Object.assign(new Error(message), { code, errorCode: code, details });
}

/** Reads the stable code off anything the API rejected with. */
export function readWechatErrorCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null) return null;
  const record = error as { errorCode?: unknown; code?: unknown };
  if (typeof record.errorCode === "string") return record.errorCode;
  if (typeof record.code === "string") return record.code;
  return null;
}

/**
 * i18n key for one stable WeChat code. Literal keys (not a template) so the
 * catalog scan can prove every code has copy in every locale.
 */
export function wechatErrorCopyKey(code: string | undefined): string {
  switch (code) {
    case "WECHAT_NOT_CONNECTED":
      return "wechat.error.WECHAT_NOT_CONNECTED";
    case "WECHAT_KEY_INVALID":
      return "wechat.error.WECHAT_KEY_INVALID";
    case "WECHAT_KEY_PARTIAL":
      return "wechat.error.WECHAT_KEY_PARTIAL";
    case "WECHAT_DB_UNSUPPORTED":
      return "wechat.error.WECHAT_DB_UNSUPPORTED";
    case "WECHAT_DB_BUSY":
      return "wechat.error.WECHAT_DB_BUSY";
    case "WECHAT_INDEX_NOT_READY":
      return "wechat.error.WECHAT_INDEX_NOT_READY";
    case "WECHAT_MEDIA_UNAVAILABLE":
      return "wechat.error.WECHAT_MEDIA_UNAVAILABLE";
    case "WECHAT_MEDIA_UNSUPPORTED":
      return "wechat.error.WECHAT_MEDIA_UNSUPPORTED";
    case "WECHAT_IMAGE_KEY_REQUIRED":
      return "wechat.error.WECHAT_IMAGE_KEY_REQUIRED";
    case "WECHAT_PERMISSION_DENIED":
      return "wechat.error.WECHAT_PERMISSION_DENIED";
    case "WECHAT_SECRET_UNAVAILABLE":
      return "wechat.error.WECHAT_SECRET_UNAVAILABLE";
    case "WECHAT_RESTARTING":
      return "wechat.error.WECHAT_RESTARTING";
    case "WECHAT_TIMEOUT":
      return "wechat.error.WECHAT_TIMEOUT";
    case "WECHAT_CONNECTION_INVALID":
      return "wechat.error.WECHAT_CONNECTION_INVALID";
    case "WECHAT_UNSUPPORTED":
      return "wechat.error.WECHAT_UNSUPPORTED";
    case "KEY_PROVIDER_UNSUPPORTED":
    case "KEY_PROVIDER_PROBE_FAILED":
    case "KEY_PROVIDER_ACQUIRE_FAILED":
    case "KEY_PROVIDER_TIMEOUT":
    case "KEY_PROVIDER_CANCELLED":
    case "KEY_PROVIDER_INVALID_MANIFEST":
    case "KEY_PROVIDER_VERIFICATION_FAILED":
      return "wechat.error.KEY_PROVIDER_FAILED";
    default:
      return "wechat.error.unknown";
  }
}

export async function invokeWechat<T>(channel: string, params?: unknown): Promise<T> {
  const bridge = typeof window === "undefined" ? undefined : window.piDesktop;
  if (!bridge?.invoke) {
    throw wechatApiError("WECHAT_CONNECTION_INVALID", "the desktop bridge is unavailable");
  }
  const result: Result<T> = params === undefined
    ? await bridge.invoke<T>(channel)
    : await bridge.invoke<T>(channel, params);
  if (result.ok) return result.data;
  throw wechatApiError(result.error.code, result.error.message, result.error.details);
}

export type WechatConnectionApi = {
  /** Stored-state snapshot; never starts the data service. */
  get(): Promise<WechatConnectionStatus>;
  /** Settings entry point; may lazily start a stored, consented connection. */
  status(): Promise<WechatConnectionStatus>;
  /** Discovered account folders under Documents/xwechat_files. */
  listRoots(): Promise<WechatRootList>;
  /** Stage one discovered folder by its opaque id; no renderer path. */
  selectRoot(rootId: string): Promise<WechatRootSelection>;
  chooseRoot(): Promise<WechatRootSelection>;
  importKeyRing(): Promise<WechatKeyRingSelection>;
  importImageKeys(): Promise<WechatImageKeysSelection>;
  acquireKeys(): Promise<WechatKeyAcquisitionMeta>;
  connect(): Promise<WechatConnectionStatus>;
  cancel(): Promise<WechatConnectionStatus>;
  disconnect(): Promise<WechatConnectionStatus>;
};

export const wechatApi: WechatConnectionApi = {
  get: () => invokeWechat(IPC.invoke.wechatConnectionGet),
  status: () => invokeWechat(IPC.invoke.wechatConnectionStatus),
  listRoots: () => invokeWechat(IPC.invoke.wechatConnectionListRoots),
  selectRoot: (rootId) =>
    invokeWechat(IPC.invoke.wechatConnectionSelectRoot, { rootId }),
  chooseRoot: () => invokeWechat(IPC.invoke.wechatConnectionChooseRoot),
  importKeyRing: () => invokeWechat(IPC.invoke.wechatConnectionImportKeyRing),
  importImageKeys: () => invokeWechat(IPC.invoke.wechatConnectionImportImageKeys),
  acquireKeys: () => invokeWechat(IPC.invoke.wechatConnectionAcquireKeys),
  connect: () => invokeWechat(IPC.invoke.wechatConnectionConnect),
  cancel: () => invokeWechat(IPC.invoke.wechatConnectionCancel),
  disconnect: () => invokeWechat(IPC.invoke.wechatConnectionDisconnect),
};
