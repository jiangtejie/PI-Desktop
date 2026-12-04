import type { EnglishCatalog } from "@pi-desktop/i18n";
import type {
  WechatConnectionConfig,
  WechatConnectionStatus,
  WechatKeyCoverage,
  WechatKeyImportMeta,
  WechatToolErrorCode,
} from "@pi-desktop/shared";
import type { WechatServiceStatus } from "./wechat-service-supervisor";

/**
 * Contract, validation, and native-dialog mapping for the WeChat connection.
 *
 * Kept separate from the controller workflow so both stay auditable: this
 * module never performs I/O, and the controller file reads as a state machine.
 * Every parser here rejects anything it does not understand; key values are
 * consumed and echoed only inside the controller's in-memory secret writes.
 */

export const WECHAT_KEY_RING_MAX_BYTES = 256 * 1024;
export const WECHAT_IMAGE_KEYS_MAX_BYTES = 4 * 1024;
export const WECHAT_KEY_RING_SECRET_REF_PREFIX = "secret:app:wechat-key-ring-";
export const WECHAT_IMAGE_KEYS_SECRET_REF_PREFIX = "secret:app:wechat-image-keys-";
export const WECHAT_SECRET_BACKEND = "file_fallback" as const;
const WECHAT_IMAGE_AES_KEY_LENGTH = 16;

/** `wdecode` key ring kept in memory only; `passphrase` is optional in v1. */
export type WechatKeyRing = {
  version: number;
  passphrase?: string;
  keys: Record<string, string>;
};

/** Image-key pair kept in memory only; never returned to the renderer. */
export type WechatImageKeys = {
  xorKey: number;
  aesKey: string;
};

export type WechatOpenDialogOptions = {
  title: string;
  mode: "directory" | "file";
  extensions?: string[];
  /** Localized file-type filter name; required whenever `extensions` is set. */
  filterName?: string;
};

export type WechatOpenDialogResult = {
  canceled: boolean;
  filePaths: string[];
};

export type WechatConsentRequest = {
  title: string;
  message: string;
  detail: string;
  denyLabel: string;
  allowLabel: string;
};

/** The native dialog copy, resolved from the shipped catalogs. */
export type WechatDialogLabels = {
  chooseRootTitle: string;
  importKeyRingTitle: string;
  importImageKeysTitle: string;
  jsonFilesFilterName: string;
  consent: WechatConsentRequest;
};

/**
 * Projects one shipped catalog onto the native dialog labels.
 *
 * Main resolves the current app locale through
 * `catalogs[resolveLocale(getLocale())]`; the Settings page reads the same
 * `wechat.*` keys, so the page review, the consent prompt, and the picker
 * titles cannot drift. Tests pass `catalogs.en` instead of a literal copy.
 */
export function wechatDialogLabels(catalog: EnglishCatalog): WechatDialogLabels {
  const consent = catalog.wechat.consent;
  return {
    chooseRootTitle: catalog.wechat.picker.chooseRoot,
    importKeyRingTitle: catalog.wechat.picker.keyRing,
    importImageKeysTitle: catalog.wechat.picker.imageKeys,
    jsonFilesFilterName: catalog.wechat.picker.jsonFiles,
    consent: {
      title: consent.title,
      message: consent.message,
      detail: consent.detail,
      denyLabel: consent.deny,
      allowLabel: consent.allow,
    },
  };
}

export type WechatRootSelection = { path: string } | { canceled: true };
export type WechatImportResult<T> = T | { canceled: true };

export type WechatConnectionSupervisor = {
  startCandidate(connect: unknown): Promise<unknown>;
  promoteCandidate(): void;
  cancelCandidate(): void;
  disconnect(): void;
  status(): WechatServiceStatus;
};

export type WechatConnectionControllerDeps = {
  /** `process.platform` in production; injected so the gate is testable. */
  platform: string;
  /**
   * Resolves the native dialog copy for the current app language at the
   * moment a dialog opens, so a language switch needs no restart.
   */
  dialogLabels: () => WechatDialogLabels;
  showOpenDialog: (options: WechatOpenDialogOptions) => Promise<WechatOpenDialogResult>;
  /** Resolves true only for an explicit allow answer. */
  showConsent: (request: WechatConsentRequest) => Promise<boolean>;
  readFile: (path: string, maxBytes: number) => Promise<string>;
  hostCall: (method: string, params?: unknown) => Promise<unknown>;
  supervisor: WechatConnectionSupervisor;
  randomUUID?: () => string;
  now?: () => Date;
};

export type WechatConnectionController = {
  chooseRoot(): Promise<WechatRootSelection>;
  importKeyRing(): Promise<WechatImportResult<WechatKeyImportMeta>>;
  importImageKeys(): Promise<WechatImportResult<{ configured: true }>>;
  connect(): Promise<WechatConnectionStatus>;
  cancel(): Promise<WechatConnectionStatus>;
  disconnect(): Promise<WechatConnectionStatus>;
  /** Stored-state snapshot; never starts the service. */
  get(): Promise<WechatConnectionStatus>;
  /** Settings entry point: lazily starts a stored, consented connection. */
  status(): Promise<WechatConnectionStatus>;
  /** Tool entry point: lazily starts a stored, consented connection. */
  ensureConnected(): Promise<WechatConnectionStatus>;
};

export type ControllerError = Error & {
  errorCode: WechatToolErrorCode;
  code: WechatToolErrorCode;
};

export function controllerError(
  errorCode: WechatToolErrorCode,
  message: string = errorCode,
): ControllerError {
  return Object.assign(new Error(message), { errorCode, code: errorCode });
}

/** Stable WeChat codes; anything else a service returns must be mapped. */
export const WECHAT_TOOL_ERROR_CODES: ReadonlySet<string> = new Set<WechatToolErrorCode>([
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
]);

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Reads the stable code off a thrown controller or service error. */
export function readErrorCode(value: unknown): string | null {
  if (!isRecord(value)) return null;
  if (typeof value.errorCode === "string") return value.errorCode;
  if (typeof value.code === "string") return value.code;
  return null;
}

export function toolErrorCode(
  value: unknown,
  fallback: WechatToolErrorCode,
): WechatToolErrorCode {
  const code = readErrorCode(value);
  return code !== null && WECHAT_TOOL_ERROR_CODES.has(code)
    ? (code as WechatToolErrorCode)
    : fallback;
}

/** A candidate that cannot be verified maps to the stable connect codes. */
export function candidateErrorCode(error: unknown): WechatToolErrorCode {
  const code = readErrorCode(error);
  switch (code) {
    case "WECHAT_PERMISSION_DENIED":
      return "WECHAT_PERMISSION_DENIED";
    case "WECHAT_NOT_CONNECTED":
      // The selected root or `db_storage` is unavailable.
      return "WECHAT_PERMISSION_DENIED";
    case "WECHAT_TIMEOUT":
      return "WECHAT_TIMEOUT";
    case "WECHAT_RESTARTING":
      return "WECHAT_RESTARTING";
    case "WECHAT_KEY_INVALID":
    default:
      return "WECHAT_KEY_INVALID";
  }
}

function isKeyRingDocument(value: unknown): value is WechatKeyRing {
  if (!isRecord(value)) return false;
  if (value.version !== 1 && value.version !== 2) return false;
  if (value.passphrase !== undefined && typeof value.passphrase !== "string") return false;
  if (!isRecord(value.keys)) return false;
  const entries = Object.entries(value.keys);
  if (entries.length === 0) return false;
  return entries.every(([, key]) => typeof key === "string" && key.length > 0);
}

export function parseKeyRing(text: string): WechatKeyRing | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  return isKeyRingDocument(parsed) ? parsed : null;
}

function isImageKeysDocument(value: unknown): value is WechatImageKeys {
  return (
    isRecord(value) &&
    typeof value.xorKey === "number" &&
    Number.isFinite(value.xorKey) &&
    typeof value.aesKey === "string" &&
    value.aesKey.length === WECHAT_IMAGE_AES_KEY_LENGTH
  );
}

export function parseImageKeys(text: string): WechatImageKeys | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  return isImageKeysDocument(parsed) ? parsed : null;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];
}

export function readCoverage(value: unknown): WechatKeyCoverage | null {
  if (!isRecord(value) || !isRecord(value.required)) return null;
  const required = value.required;
  const session = required.session === true;
  const contact = required.contact === true;
  const message = required.message === true;
  return {
    layer:
      value.layer === "passphrase" || value.layer === "db-keys" || value.layer === "none"
        ? value.layer
        : "none",
    matched: typeof value.matched === "number" ? value.matched : 0,
    total: typeof value.total === "number" ? value.total : 0,
    missing: stringList(value.missing),
    invalid: stringList(value.invalid),
    skipped: stringList(value.skipped),
    required: { session, contact, message },
    ok: typeof value.ok === "boolean" ? value.ok : session && contact && message,
    partial: value.partial === true,
  };
}

export function coverageRequired(
  coverage: WechatKeyCoverage | null,
): coverage is WechatKeyCoverage {
  return (
    coverage !== null &&
    coverage.required.session &&
    coverage.required.contact &&
    coverage.required.message
  );
}

export function readConnectionConfig(value: unknown): WechatConnectionConfig | null {
  if (!isRecord(value)) return null;
  if (value.version !== 1) return null;
  if (typeof value.dataRoot !== "string" || value.dataRoot.trim().length === 0) return null;
  if (typeof value.consentedAt !== "string" || value.consentedAt.trim().length === 0) {
    return null;
  }
  if (
    typeof value.keyRingSecretRef !== "string" ||
    !value.keyRingSecretRef.startsWith(WECHAT_KEY_RING_SECRET_REF_PREFIX)
  ) {
    return null;
  }
  const imageKeysSecretRef = value.imageKeysSecretRef;
  if (
    imageKeysSecretRef !== null &&
    (typeof imageKeysSecretRef !== "string" ||
      !imageKeysSecretRef.startsWith(WECHAT_IMAGE_KEYS_SECRET_REF_PREFIX))
  ) {
    return null;
  }
  if (value.secretBackend !== WECHAT_SECRET_BACKEND) return null;
  return {
    version: 1,
    dataRoot: value.dataRoot,
    consentedAt: value.consentedAt,
    keyRingSecretRef: value.keyRingSecretRef,
    imageKeysSecretRef,
    secretBackend: WECHAT_SECRET_BACKEND,
  };
}

/** Native dialog options for the consent prompt; index 0 is always deny. */
export function wechatConsentDialogOptions(request: WechatConsentRequest): {
  type: "warning";
  title: string;
  message: string;
  detail: string;
  buttons: [string, string];
  defaultId: 0;
  cancelId: 0;
  noLink: true;
} {
  return {
    type: "warning",
    title: request.title,
    message: request.message,
    detail: request.detail,
    buttons: [request.denyLabel, request.allowLabel],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  };
}

/** Anything that is not the explicit allow button is a refusal. */
export function wechatConsentApproved(response: number): boolean {
  return response === 1;
}

/** Maps the controller's dialog intent onto Electron's open-dialog options. */
export function wechatOpenDialogOptions(options: WechatOpenDialogOptions): {
  title: string;
  properties: Array<"openDirectory" | "openFile">;
  filters?: Array<{ name: string; extensions: string[] }>;
} {
  const extensions = options.extensions ?? [];
  return {
    title: options.title,
    properties: [options.mode === "directory" ? "openDirectory" : "openFile"],
    ...(extensions.length > 0 && options.filterName
      ? {
          filters: [
            {
              name: options.filterName,
              extensions: [...extensions],
            },
          ],
        }
      : {}),
  };
}
