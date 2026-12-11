import type { EnglishCatalog } from "@pi-desktop/i18n";
import type {
  WechatConnectionConfig,
  WechatConnectionStatus,
  WechatKeyAcquisitionMeta,
  WechatKeyCoverage,
  WechatKeyImportMeta,
  WechatKeyProviderRef,
  WechatRootList,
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
  /** Main-owned starting directory (the discovered xwechat_files root). */
  defaultPath?: string;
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
  acquireConsent: WechatConsentRequest;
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
    acquireConsent: {
      title: catalog.wechat.acquireConsent.title,
      message: catalog.wechat.acquireConsent.message,
      detail: catalog.wechat.acquireConsent.detail,
      denyLabel: catalog.wechat.acquireConsent.deny,
      allowLabel: catalog.wechat.acquireConsent.allow,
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
  /** Optional for older fakes; the real supervisor always provides it. */
  subscribeLiveExit?: (handler: () => void) => () => void;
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
  /** Main-owned directory discovery; returns folder names, never file data. */
  listRoots?: () => WechatRootList;
  /** Runs the isolated key-discovery service; injected for tests. */
  acquireKeys?: (params: { accountDir: string }) => Promise<unknown>;
  /** Optional local image-key helper; absent in the default build. */
  acquireImageKeys?: (params: { accountDir: string }) => Promise<WechatImageKeys | null>;
  /** Native default-deny confirmation for the memory scan. */
  showAcquireConsent?: (request: WechatConsentRequest) => Promise<boolean>;
  randomUUID?: () => string;
  now?: () => Date;
};

export type WechatConnectionController = {
  /** Discovered account folders under the default xwechat_files root. */
  listRoots(): Promise<WechatRootList>;
  /** Stage one discovered folder by its opaque id; no renderer path. */
  selectRoot(rootId: string): Promise<WechatRootSelection>;
  chooseRoot(): Promise<WechatRootSelection>;
  importKeyRing(): Promise<WechatImportResult<WechatKeyImportMeta>>;
  importImageKeys(): Promise<WechatImportResult<{ configured: true }>>;
  acquireKeys(): Promise<WechatKeyAcquisitionMeta>;
  connect(): Promise<WechatConnectionStatus>;
  cancel(): Promise<WechatConnectionStatus>;
  disconnect(): Promise<WechatConnectionStatus>;
  /** Stored-state snapshot; never starts the service. */
  get(): Promise<WechatConnectionStatus>;
  /** Settings entry point: lazily starts a stored, consented connection. */
  status(): Promise<WechatConnectionStatus>;
  /** Tool entry point: lazily starts a stored, consented connection. */
  ensureConnected(): Promise<WechatConnectionStatus>;
  /** App quit: stop crash recovery without touching the stored connection. */
  shutdown(): void;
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
  "WECHAT_INDEX_NOT_READY",
  "WECHAT_MEDIA_UNAVAILABLE",
  "WECHAT_MEDIA_UNSUPPORTED",
  "WECHAT_IMAGE_KEY_REQUIRED",
  "WECHAT_PERMISSION_DENIED",
  "WECHAT_SECRET_UNAVAILABLE",
  "WECHAT_RESTARTING",
  "WECHAT_TIMEOUT",
  "WECHAT_CONNECTION_INVALID",
  "WECHAT_UNSUPPORTED",
  "KEY_PROVIDER_UNSUPPORTED",
  "KEY_PROVIDER_PROBE_FAILED",
  "KEY_PROVIDER_ACQUIRE_FAILED",
  "KEY_PROVIDER_TIMEOUT",
  "KEY_PROVIDER_CANCELLED",
  "KEY_PROVIDER_INVALID_MANIFEST",
  "KEY_PROVIDER_VERIFICATION_FAILED",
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

export type WechatKeyAcquisition = {
  keyRing: WechatKeyRing;
  meta: WechatKeyAcquisitionMeta;
};

/** Validate the untrusted keys.acquire envelope; key values stay Main-only. */
/**
 * The service's offline derivation envelope: `{ imageKeys: {xorKey, aesKey} | null }`.
 * Only a fully verified pair (single XOR byte, 16 ASCII hex key characters)
 * crosses; anything else is treated as "not derivable".
 */
export function readDerivedImageKeys(value: unknown): WechatImageKeys | null {
  if (!isRecord(value) || !isRecord(value.imageKeys)) return null;
  const xorKey = value.imageKeys.xorKey;
  const aesKey = value.imageKeys.aesKey;
  if (
    typeof xorKey !== "number" ||
    !Number.isInteger(xorKey) ||
    xorKey < 0 ||
    xorKey > 255
  ) {
    return null;
  }
  if (typeof aesKey !== "string" || aesKey.length !== 16 || !/^[0-9a-f]+$/i.test(aesKey)) {
    return null;
  }
  return { xorKey, aesKey };
}

export function readKeyAcquisition(value: unknown): WechatKeyAcquisition | null {
  if (!isRecord(value)) return null;
  const keyRing = normalizeKeyRingDocument(value.keyRing);
  const coverage = readCoverage(value.coverage);
  const provider = value.provider;
  if (!keyRing || !coverage || !isRecord(provider)) return null;
  if (typeof provider.id !== "string" || typeof provider.version !== "string") return null;
  const wechatVersion =
    provider.wechatVersion === undefined || provider.wechatVersion === null
      ? null
      : typeof provider.wechatVersion === "string"
        ? provider.wechatVersion
        : undefined;
  if (wechatVersion === undefined) return null;
  const candidates = Number(value.candidates);
  if (!Number.isSafeInteger(candidates) || candidates < 0) return null;
  if (typeof value.versionUnknown !== "boolean") return null;
  const ref: WechatKeyProviderRef = {
    id: provider.id,
    version: provider.version,
    wechatVersion,
  };
  return {
    keyRing,
    meta: {
      version: keyRing.version,
      keyCount: Object.keys(keyRing.keys).length,
      coverage,
      provider: ref,
      candidates,
      versionUnknown: value.versionUnknown,
    },
  };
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

const KEY_RING_PASSPHRASE_FIELDS = [
  "passphrase",
  "accountKey",
  "account_key",
  "passphraseHex",
] as const;
const KEY_RING_HEX_PATTERN = /^[0-9a-fA-F]{64}$/;

/**
 * The canonical or aliased account passphrase.
 *
 * A canonical `passphrase` of the wrong type makes the document invalid (the
 * typed import has always rejected it); every other unusable value is simply
 * not a key layer, matching the service normalizer.
 */
function readKeyRingPassphrase(value: Record<string, unknown>): {
  passphrase?: string;
  invalid: boolean;
} {
  let passphrase: string | undefined;
  for (const field of KEY_RING_PASSPHRASE_FIELDS) {
    const candidate = value[field];
    if (candidate === undefined) continue;
    if (field === "passphrase" && typeof candidate !== "string") return { invalid: true };
    if (typeof candidate === "string" && KEY_RING_HEX_PATTERN.test(candidate)) {
      passphrase ??= candidate;
    }
  }
  return { passphrase, invalid: false };
}

function keyRingFlatMapVersion(value: Record<string, unknown>): number {
  return value.version === 2 ? 2 : 1;
}

/**
 * Normalizes every key-ring document the P0 tooling wrote into one canonical
 * `{ version, passphrase?, keys }`:
 *
 * - the P1-A typed envelope `{ version: 1|2, keys: {...}, passphrase? }`;
 * - a passphrase-only ring whose `keys` is empty or absent and whose 64-hex
 *   account key is stored under `passphrase` or the `accountKey` /
 *   `account_key` / `passphraseHex` aliases;
 * - the legacy flat map of `"<db label>": "<key>"` with no `keys` object.
 *
 * This mirrors `packages/wechat-data/src/key-ring.cjs`, so Settings accepts the
 * files the service accepts. The desktop tests pin both parsers to the same
 * answer for every accepted shape. Unlike the shallow service normalizer, the
 * typed import still rejects entries that cannot be a key string.
 */
function normalizeKeyRingDocument(value: unknown): WechatKeyRing | null {
  if (!isRecord(value)) return null;
  const { passphrase, invalid } = readKeyRingPassphrase(value);
  if (invalid) return null;
  if (Object.prototype.hasOwnProperty.call(value, "keys")) {
    if (value.version !== 1 && value.version !== 2) return null;
    if (!isRecord(value.keys)) return null;
    const entries = Object.entries(value.keys);
    if (!entries.every(([, key]) => typeof key === "string" && key.length > 0)) return null;
    const keys = value.keys as Record<string, string>;
    if (entries.length > 0) {
      return passphrase === undefined
        ? { version: value.version, keys }
        : { version: value.version, passphrase, keys };
    }
    return passphrase === undefined ? null : { version: value.version, passphrase, keys: {} };
  }
  const keys: Record<string, string> = {};
  for (const [label, key] of Object.entries(value)) {
    if (label === "version" || (KEY_RING_PASSPHRASE_FIELDS as readonly string[]).includes(label)) {
      continue;
    }
    if (typeof key !== "string" || key.length === 0) return null;
    keys[label] = key;
  }
  const version = keyRingFlatMapVersion(value);
  if (Object.keys(keys).length > 0) {
    return passphrase === undefined ? { version, keys } : { version, passphrase, keys };
  }
  return passphrase === undefined ? null : { version, passphrase, keys };
}

export function parseKeyRing(text: string): WechatKeyRing | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  return normalizeKeyRingDocument(parsed);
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
  defaultPath?: string;
} {
  const extensions = options.extensions ?? [];
  return {
    title: options.title,
    properties: [options.mode === "directory" ? "openDirectory" : "openFile"],
    ...(options.defaultPath ? { defaultPath: options.defaultPath } : {}),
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
