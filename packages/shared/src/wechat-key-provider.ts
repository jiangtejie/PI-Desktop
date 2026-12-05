/**
 * WeChat Key Provider V1 contract.
 *
 * This is an internal capability-provider SPI for the WeChat data service, not
 * a general plugin-market contract. The host owns process discovery, read-only
 * memory access, page-1 HMAC verification, secret storage, and connection
 * lifecycle. A provider only proposes WeChat-version-specific candidates; the
 * host must verify every candidate before it can be used or persisted.
 *
 * A descriptor-backed provider and a future code-backed provider implement the
 * same interface. The host must isolate code providers and expose only the
 * capabilities in `KeyProviderHostV1`; no provider may write process memory,
 * inject code, install hooks, or make network requests.
 */
import Type from "typebox";
import * as Value from "typebox/value";

type Static<T extends Type.TSchema> = Type.Static<T>;

export const KEY_PROVIDER_API_VERSION = 1 as const;
export const KEY_PROVIDER_PLATFORM = "win32" as const;

export type KeyProviderApiVersion = typeof KEY_PROVIDER_API_VERSION;
export type KeyProviderPlatform = typeof KEY_PROVIDER_PLATFORM;

export type KeyProviderCapability = "database-keys" | "image-keys";

export const KeyProviderManifestV1Schema = Type.Object(
  {
    apiVersion: Type.Literal(KEY_PROVIDER_API_VERSION),
    id: Type.String({
      pattern: "^[a-z0-9][a-z0-9._-]{2,63}$",
      description: "Stable provider id, lower-case, three to 64 characters.",
    }),
    version: Type.String({ minLength: 1, maxLength: 64 }),
    displayName: Type.String({ minLength: 1, maxLength: 120 }),
    description: Type.Optional(Type.String({ maxLength: 1000 })),
    platform: Type.Literal(KEY_PROVIDER_PLATFORM),
    wechatVersionRange: Type.String({
      minLength: 1,
      maxLength: 256,
      description: "Semver range evaluated by the host registry.",
    }),
    priority: Type.Integer({ minimum: 0, maximum: 100 }),
    capabilities: Type.Array(
      Type.Union([
        Type.Literal("database-keys"),
        Type.Literal("image-keys"),
      ]),
      { minItems: 1, maxItems: 2, uniqueItems: true },
    ),
  },
  { additionalProperties: false },
);

export type KeyProviderManifestV1 = Static<typeof KeyProviderManifestV1Schema>;

export type KeyProviderManifestValidation =
  | { ok: true; manifest: KeyProviderManifestV1 }
  | { ok: false; reason: string };

/** Validate untrusted provider metadata before the host registers or runs it. */
export function validateKeyProviderManifest(
  value: unknown,
): KeyProviderManifestValidation {
  if (Value.Check(KeyProviderManifestV1Schema, value)) {
    return { ok: true, manifest: value };
  }
  for (const issue of Value.Errors(KeyProviderManifestV1Schema, value)) {
    return {
      ok: false,
      reason: `${issue.instancePath || "/"}: ${issue.message}`,
    };
  }
  return { ok: false, reason: "invalid key provider manifest" };
}

export type KeyProviderProcessV1 = {
  pid: number;
  name: string;
  memoryBytes?: number;
};

export type KeyProviderMemoryRegionV1 = {
  baseAddress: number;
  size: number;
  /** Host-defined description such as "read-only committed"; never used as an address. */
  protection: string;
};

export type KeyProviderHostV1 = {
  /** Windows process names only; the host decides which processes are eligible. */
  listProcesses(names: readonly string[]): Promise<KeyProviderProcessV1[]>;
  /** Read-only committed regions for one process; the host enforces address fences. */
  listReadableRegions(pid: number): Promise<KeyProviderMemoryRegionV1[]>;
  /** Read bounded bytes; the host enforces the region, length, and timeout. */
  readProcessMemory(
    pid: number,
    address: number,
    length: number,
    signal?: AbortSignal,
  ): Promise<Uint8Array>;
  /** Paths are relative to the consented account root. */
  listAccountFiles(pattern: string): Promise<string[]>;
  /** Paths are relative to the consented account root and are size-capped by the host. */
  readAccountFile(relativePath: string, maxBytes: number): Promise<Uint8Array>;
  /** Redacted progress only; providers must never report key material. */
  reportProgress(message: string): void;
};

export type KeyProviderProbeContextV1 = {
  accountDir: string;
  dbStoragePath: string;
  platform: KeyProviderPlatform;
  host: KeyProviderHostV1;
  signal?: AbortSignal;
};

export type KeyProviderProbeResultV1 = {
  supported: boolean;
  wechatVersion?: string;
  reason?: string;
};

export type KeyProviderAcquireContextV1 = KeyProviderProbeContextV1 & {
  timeoutMs: number;
};

export type KeyProviderDatabaseKeyCandidateV1 = {
  key: string;
  salt?: string;
  /** Optional provider hint; the host still verifies both layers. */
  layer?: "db-key" | "passphrase" | "unknown";
};

export type KeyProviderImageKeyCandidateV1 = {
  xorKey: number;
  aesKey: string;
};

/**
 * Candidate material only. The host maps candidates to databases, verifies
 * every database key with the real page-1 HMAC, and verifies image keys with
 * the template/image-magic checks before use. A provider never returns a final
 * key ring or decides that a candidate is trusted.
 */
export type KeyProviderAcquireResultV1 = {
  provider: {
    id: string;
    version: string;
    wechatVersion?: string;
  };
  databaseKeyCandidates?: KeyProviderDatabaseKeyCandidateV1[];
  imageKeyCandidates?: KeyProviderImageKeyCandidateV1[];
  warnings?: string[];
};

export type KeyProviderErrorCode =
  | "KEY_PROVIDER_UNSUPPORTED"
  | "KEY_PROVIDER_PROBE_FAILED"
  | "KEY_PROVIDER_ACQUIRE_FAILED"
  | "KEY_PROVIDER_TIMEOUT"
  | "KEY_PROVIDER_CANCELLED"
  | "KEY_PROVIDER_INVALID_MANIFEST"
  | "KEY_PROVIDER_VERIFICATION_FAILED";

/** Providers may reject with this shape; messages must not contain key material. */
export type KeyProviderFailure = {
  code: KeyProviderErrorCode;
  message: string;
  retryable?: boolean;
};

/**
 * Strategy contract for one WeChat version family.
 *
 * The host selects a provider by `manifest.wechatVersionRange`, priority, and
 * probe result, then calls `acquire`. A provider never decides whether its own
 * candidates are trusted; `acquire` returning successfully only means it
 * produced candidates for host verification.
 */
export interface KeyProviderV1 {
  readonly manifest: KeyProviderManifestV1;
  probe(context: KeyProviderProbeContextV1): Promise<KeyProviderProbeResultV1>;
  acquire(
    context: KeyProviderAcquireContextV1,
  ): Promise<KeyProviderAcquireResultV1>;
}
