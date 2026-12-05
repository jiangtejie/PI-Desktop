import { describe, expect, it } from "vitest";
import * as Value from "typebox/value";
import {
  KEY_PROVIDER_API_VERSION,
  KEY_PROVIDER_PLATFORM,
  KeyProviderManifestV1Schema,
  validateKeyProviderManifest,
  type KeyProviderHostV1,
  type KeyProviderV1,
  type KeyProviderManifestV1,
} from "./wechat-key-provider.js";

const manifest: KeyProviderManifestV1 = {
  apiVersion: 1,
  id: "config-cipher-2026",
  version: "1.0.0",
  displayName: "Config.Cipher 2026",
  description: "Read-only key discovery for WeChat 4.2.x.",
  platform: "win32",
  wechatVersionRange: ">=4.2.0 <4.3.0",
  priority: 50,
  capabilities: ["database-keys", "image-keys"],
};

describe("KeyProviderV1 manifest", () => {
  it("pins the v1 version and Windows platform", () => {
    expect(KEY_PROVIDER_API_VERSION).toBe(1);
    expect(KEY_PROVIDER_PLATFORM).toBe("win32");
  });

  it("accepts a complete provider manifest", () => {
    expect(Value.Check(KeyProviderManifestV1Schema, manifest)).toBe(true);
    expect(validateKeyProviderManifest(manifest)).toEqual({
      ok: true,
      manifest,
    });
  });

  it("rejects a future api version", () => {
    const result = validateKeyProviderManifest({
      ...manifest,
      apiVersion: 2,
    });
    expect(result.ok).toBe(false);
  });

  it("rejects malformed ids and non-Windows platforms", () => {
    expect(
      validateKeyProviderManifest({ ...manifest, id: "Config Cipher" }).ok,
    ).toBe(false);
    expect(
      validateKeyProviderManifest({ ...manifest, platform: "darwin" }).ok,
    ).toBe(false);
  });

  it("rejects empty or duplicate capabilities", () => {
    expect(
      validateKeyProviderManifest({ ...manifest, capabilities: [] }).ok,
    ).toBe(false);
    expect(
      validateKeyProviderManifest({
        ...manifest,
        capabilities: ["database-keys", "database-keys"],
      }).ok,
    ).toBe(false);
  });

  it("rejects out-of-range priority and unknown fields", () => {
    expect(
      validateKeyProviderManifest({ ...manifest, priority: 101 }).ok,
    ).toBe(false);
    expect(
      validateKeyProviderManifest({ ...manifest, entry: "provider.cjs" }).ok,
    ).toBe(false);
  });

  it("returns a reason for invalid metadata", () => {
    const result = validateKeyProviderManifest({ ...manifest, id: "X" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason.length).toBeGreaterThan(0);
  });
});

describe("KeyProviderV1 strategy", () => {
  it("lets a provider probe and propose candidates through host capabilities", async () => {
    const calls: string[] = [];
    const host: KeyProviderHostV1 = {
      async listProcesses(names) {
        calls.push(`processes:${names.join(",")}`);
        return [{ pid: 42, name: "Weixin.exe", memoryBytes: 1024 }];
      },
      async listReadableRegions(pid) {
        calls.push(`regions:${pid}`);
        return [{ baseAddress: 0x1000, size: 0x100, protection: "read" }];
      },
      async readProcessMemory(pid, address, length) {
        calls.push(`read:${pid}:${address}:${length}`);
        return new Uint8Array(length);
      },
      async listAccountFiles(pattern) {
        calls.push(`files:${pattern}`);
        return [];
      },
      async readAccountFile(relativePath, maxBytes) {
        calls.push(`file:${relativePath}:${maxBytes}`);
        return new Uint8Array();
      },
      reportProgress(message) {
        calls.push(`progress:${message}`);
      },
    };

    const provider: KeyProviderV1 = {
      manifest,
      async probe(context) {
        const [process] = await context.host.listProcesses(["Weixin.exe"]);
        return { supported: process !== undefined, wechatVersion: "4.2.0.53" };
      },
      async acquire(context) {
        context.host.reportProgress("scanning");
        const process = (await context.host.listProcesses(["Weixin.exe"]))[0];
        const regions = await context.host.listReadableRegions(process.pid);
        await context.host.readProcessMemory(
          process.pid,
          regions[0].baseAddress,
          16,
          context.signal,
        );
        return {
          provider: {
            id: manifest.id,
            version: manifest.version,
            wechatVersion: "4.2.0.53",
          },
          databaseKeyCandidates: [
            {
              key: "a".repeat(64),
              salt: "c".repeat(32),
              layer: "db-key",
            },
          ],
          imageKeyCandidates: [{ xorKey: 79, aesKey: "b".repeat(16) }],
        };
      },
    };

    const probe = await provider.probe({
      accountDir: "C:\\account",
      dbStoragePath: "C:\\account\\db_storage",
      platform: "win32",
      host,
    });
    expect(probe).toEqual({ supported: true, wechatVersion: "4.2.0.53" });

    const result = await provider.acquire({
      accountDir: "C:\\account",
      dbStoragePath: "C:\\account\\db_storage",
      platform: "win32",
      host,
      timeoutMs: 1_000,
    });
    expect(result.provider.id).toBe("config-cipher-2026");
    expect(result.databaseKeyCandidates?.[0]?.layer).toBe("db-key");
    expect(calls).toContain("progress:scanning");
    expect(calls.some((call) => call.startsWith("read:42:"))).toBe(true);
  });
});
