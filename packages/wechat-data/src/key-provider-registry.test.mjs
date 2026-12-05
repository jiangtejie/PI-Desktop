import assert from "node:assert/strict";
import test from "node:test";
import {
  normalizeWechatVersion,
  selectKeyProviders,
} from "./key-provider-registry.cjs";

const manifest = (overrides = {}) => ({
  apiVersion: 1,
  id: "config-cipher-2026",
  version: "1.0.0",
  displayName: "Config.Cipher 2026",
  platform: "win32",
  wechatVersionRange: ">=4.2.0 <4.3.0",
  priority: 50,
  capabilities: ["database-keys"],
  ...overrides,
});

test("normalizes four-part WeChat versions to semver build metadata", () => {
  assert.equal(normalizeWechatVersion("4.2.0.53"), "4.2.0+53");
  assert.equal(normalizeWechatVersion("4.2.0"), "4.2.0");
  assert.equal(normalizeWechatVersion("4.2"), "4.2.0");
  assert.equal(normalizeWechatVersion("4.2.0.0"), "4.2.0+0");
  assert.equal(normalizeWechatVersion("Weixin 4.2.0.53"), null);
  assert.equal(normalizeWechatVersion("4.2.0.53-beta"), null);
});

test("selects a matching provider and keeps the manifest intact", () => {
  const result = selectKeyProviders([manifest()], {
    platform: "win32",
    wechatVersion: "4.2.0.53",
    capabilities: ["database-keys"],
  });
  assert.deepEqual(result.candidates, [manifest()]);
  assert.deepEqual(result.rejected, []);
});

test("rejects platform, version, capability, and manifest mismatches", () => {
  const result = selectKeyProviders(
    [
      manifest({ id: "old-version", wechatVersionRange: ">=4.1.0 <4.2.0" }),
      manifest({ id: "image-only", capabilities: ["image-keys"] }),
      manifest({ id: "bad-range", wechatVersionRange: "not-a-range" }),
      manifest({ platform: "darwin" }),
    ],
    {
      platform: "win32",
      wechatVersion: "4.2.0.53",
      capabilities: ["database-keys"],
    },
  );
  assert.deepEqual(result.candidates, []);
  assert.deepEqual(
    result.rejected.map((entry) => entry.reason).sort(),
    [
      "invalid-manifest",
      "invalid-manifest",
      "missing-capability",
      "version-out-of-range",
    ],
  );
});

test("returns no candidates for an invalid WeChat version by default", () => {
  const result = selectKeyProviders([manifest()], {
    platform: "win32",
    wechatVersion: "unknown",
  });
  assert.deepEqual(result.candidates, []);
  assert.equal(result.rejected[0].reason, "invalid-wechat-version");
});

test("can probe all providers when the WeChat version is unknown", () => {
  const result = selectKeyProviders([manifest()], {
    platform: "win32",
    wechatVersion: "unknown",
    allowUnknownVersion: true,
  });
  assert.deepEqual(result.candidates, [manifest()]);
  assert.equal(result.versionUnknown, true);
});

test("orders by priority then id and picks the highest version per id", () => {
  const result = selectKeyProviders(
    [
      manifest({ id: "low-priority", version: "1.0.0", priority: 10 }),
      manifest({ id: "high-priority", version: "1.0.0", priority: 90 }),
      manifest({ id: "config-cipher-2026", version: "1.0.0", priority: 50 }),
      manifest({ id: "config-cipher-2026", version: "1.1.0", priority: 20 }),
    ],
    { platform: "win32", wechatVersion: "4.2.0.53" },
  );
  assert.deepEqual(
    result.candidates.map((entry) => `${entry.id}@${entry.version}`),
    ["high-priority@1.0.0", "config-cipher-2026@1.1.0", "low-priority@1.0.0"],
  );
});

test("rejects malformed manifests without leaking or throwing", () => {
  const result = selectKeyProviders(
    [null, {}, manifest({ id: "UPPER" }), manifest({ version: "x" })],
    { platform: "win32", wechatVersion: "4.2.0.53" },
  );
  assert.deepEqual(result.candidates, []);
  assert.equal(
    result.rejected.every((entry) => entry.reason === "invalid-manifest"),
    true,
  );
});
