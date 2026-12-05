/**
 * Data-only strategy descriptors for built-in KeyProviderV1 providers.
 *
 * A descriptor is untrusted data: the host validates it, applies its own safe
 * memory bounds, and verifies every candidate with the real page-1 HMAC. The
 * Config.Cipher descriptor mirrors the read-only scan described in
 * `docs/replication-prompt.md`: marker, pointer-pair offsets, blob vector,
 * XOR mask, and candidate extraction. No key material belongs in a descriptor.
 */
import Type from "typebox";
import * as Value from "typebox/value";

type Static<T extends Type.TSchema> = Type.Static<T>;

export const KEY_PROVIDER_DESCRIPTOR_VERSION = 1 as const;

export const ConfigCipherDescriptorV1Schema = Type.Object(
  {
    type: Type.Literal("config-cipher"),
    processNames: Type.Array(
      Type.String({ minLength: 1, maxLength: 64 }),
      { minItems: 1, maxItems: 8, uniqueItems: true },
    ),
    marker: Type.String({ minLength: 1, maxLength: 128 }),
    nodeBackOffset: Type.Integer({ minimum: 0, maximum: 0x1000 }),
    nodePointerOffset: Type.Integer({ minimum: 0, maximum: 0x1000 }),
    nodeLengthOffset: Type.Integer({ minimum: 0, maximum: 0x1000 }),
    objectPointerOffset: Type.Integer({ minimum: 0, maximum: 0x1000 }),
    blobVectorOffset: Type.Integer({ minimum: 0, maximum: 0x10000 }),
    vectorDataOffset: Type.Integer({ minimum: 0, maximum: 0x1000 }),
    vectorLengthOffset: Type.Integer({ minimum: 0, maximum: 0x1000 }),
    maxBlobBytes: Type.Integer({ minimum: 1, maximum: 64 * 1024 }),
    xorMaskHex: Type.String({
      pattern: "^(?:[0-9a-fA-F]{2})+$",
      maxLength: 1024,
    }),
    keyPattern: Type.String({ minLength: 1, maxLength: 512 }),
    keyLength: Type.Literal(64),
    saltLength: Type.Literal(32),
    minDistinctBytes: Type.Integer({ minimum: 1, maximum: 32 }),
    scanChunkBytes: Type.Integer({
      minimum: 64 * 1024,
      maximum: 64 * 1024 * 1024,
    }),
    scanOverlapBytes: Type.Integer({ minimum: 0, maximum: 64 * 1024 }),
  },
  { additionalProperties: false },
);

export type ConfigCipherDescriptorV1 = Static<
  typeof ConfigCipherDescriptorV1Schema
>;

/** The descriptor union grows additively as new built-in strategies land. */
export type KeyProviderDescriptorV1 = ConfigCipherDescriptorV1;

export type KeyProviderDescriptorValidation =
  | { ok: true; descriptor: KeyProviderDescriptorV1 }
  | { ok: false; reason: string };

/**
 * Validate shape and the two cross-field invariants the generic scanner needs:
 * an ASCII marker must be fully covered by the scan overlap, and the XOR mask
 * must contain whole bytes.
 */
export function validateKeyProviderDescriptor(
  value: unknown,
): KeyProviderDescriptorValidation {
  if (!Value.Check(ConfigCipherDescriptorV1Schema, value)) {
    for (const issue of Value.Errors(ConfigCipherDescriptorV1Schema, value)) {
      return {
        ok: false,
        reason: `${issue.instancePath || "/"}: ${issue.message}`,
      };
    }
    return { ok: false, reason: "invalid key provider descriptor" };
  }

  const descriptor = value;
  if (descriptor.xorMaskHex.length % 2 !== 0) {
    return { ok: false, reason: "/xorMaskHex: mask must contain whole bytes" };
  }
  try {
    new RegExp(descriptor.keyPattern);
  } catch {
    return { ok: false, reason: "/keyPattern: invalid regular expression" };
  }
  const markerBytes = new TextEncoder().encode(descriptor.marker).length;
  if (descriptor.scanOverlapBytes < Math.max(0, markerBytes - 1)) {
    return {
      ok: false,
      reason:
        "/scanOverlapBytes: overlap must cover the marker minus one byte",
    };
  }
  return { ok: true, descriptor };
}
