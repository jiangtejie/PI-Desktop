import { describe, expect, it } from "vitest";
import * as Value from "typebox/value";
import {
  ConfigCipherDescriptorV1Schema,
  validateKeyProviderDescriptor,
  type ConfigCipherDescriptorV1,
} from "./wechat-key-provider-descriptor.js";

const descriptor: ConfigCipherDescriptorV1 = {
  type: "config-cipher",
  processNames: ["Weixin.exe", "WeChat.exe"],
  marker: "com.Tencent.WCDB.Config.Cipher",
  nodeBackOffset: 0x10,
  nodePointerOffset: 0x10,
  nodeLengthOffset: 0x18,
  objectPointerOffset: 0x28,
  blobVectorOffset: 0x88,
  vectorDataOffset: 0x8,
  vectorLengthOffset: 0x10,
  maxBlobBytes: 1024,
  xorMaskHex: "00ff",
  keyPattern: "[xX]'([0-9a-fA-F]{64})'",
  keyLength: 64,
  saltLength: 32,
  minDistinctBytes: 15,
  scanChunkBytes: 8 * 1024 * 1024,
  scanOverlapBytes: 64,
};

describe("ConfigCipher descriptor V1", () => {
  it("accepts the read-only strategy shape", () => {
    expect(Value.Check(ConfigCipherDescriptorV1Schema, descriptor)).toBe(true);
    expect(validateKeyProviderDescriptor(descriptor)).toEqual({
      ok: true,
      descriptor,
    });
  });

  it("rejects an unsupported strategy type", () => {
    expect(
      validateKeyProviderDescriptor({ ...descriptor, type: "memory-hook" }).ok,
    ).toBe(false);
  });

  it("rejects an odd-byte XOR mask", () => {
    expect(
      validateKeyProviderDescriptor({ ...descriptor, xorMaskHex: "abc" }).ok,
    ).toBe(false);
  });

  it("requires the scan overlap to cover the marker minus one byte", () => {
    expect(
      validateKeyProviderDescriptor({ ...descriptor, scanOverlapBytes: 1 }).ok,
    ).toBe(false);
  });

  it("rejects an invalid key regular expression", () => {
    expect(
      validateKeyProviderDescriptor({ ...descriptor, keyPattern: "(" }).ok,
    ).toBe(false);
  });

  it("rejects unknown fields and wrong key widths", () => {
    expect(
      validateKeyProviderDescriptor({ ...descriptor, entry: "scan.cjs" }).ok,
    ).toBe(false);
    expect(
      validateKeyProviderDescriptor({ ...descriptor, keyLength: 32 }).ok,
    ).toBe(false);
  });

  it("rejects empty process lists", () => {
    expect(
      validateKeyProviderDescriptor({ ...descriptor, processNames: [] }).ok,
    ).toBe(false);
  });
});
