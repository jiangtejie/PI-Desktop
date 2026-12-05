/**
 * keys.acquire orchestration.
 *
 * Selects a KeyProviderV1 strategy, lets it probe/scan, then verifies every
 * candidate against the real database page-1 HMAC. The returned key ring is a
 * verified proposal; Main still stores it in host secrets and owns the
 * connection lifecycle.
 */
const fs = require("node:fs");
const path = require("node:path");
const { selectKeyProviders } = require("./key-provider-registry.cjs");
const { createKeyProviderHost } = require("./key-provider-host.cjs");
const {
  collectDatabasePages,
  verifyKeyCandidates,
} = require("./key-provider-verify.cjs");
const {
  DEFAULT_MANIFEST,
  createConfigCipherProvider,
} = require("./key-providers/config-cipher.cjs");

const DEFAULT_TIMEOUT_MS = 180_000;
const BUILTIN_PROVIDERS = [
  {
    manifest: DEFAULT_MANIFEST,
    create: () => createConfigCipherProvider(),
  },
];

function keyProviderError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function resolveDbStorage(accountDir) {
  if (typeof accountDir !== "string" || accountDir.trim().length === 0) {
    throw keyProviderError("WECHAT_CONNECTION_INVALID", "account directory is required");
  }
  const root = path.resolve(accountDir);
  const isDbStorage = path.basename(root).toLowerCase() === "db_storage";
  const dbStoragePath = isDbStorage ? root : path.join(root, "db_storage");
  if (!fs.existsSync(dbStoragePath) || !fs.statSync(dbStoragePath).isDirectory()) {
    throw keyProviderError("WECHAT_CONNECTION_INVALID", "db_storage was not found");
  }
  return {
    accountDir: isDbStorage ? path.dirname(root) : root,
    dbStoragePath,
  };
}

function normalizeTimeout(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return DEFAULT_TIMEOUT_MS;
  return Math.max(10_000, Math.min(300_000, Math.floor(numeric)));
}

async function acquireKeyRing({
  accountDir,
  wechatVersion = null,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  providerEntries = BUILTIN_PROVIDERS,
  hostFactory = createKeyProviderHost,
  collect = collectDatabasePages,
  verify = verifyKeyCandidates,
} = {}) {
  const roots = resolveDbStorage(accountDir);
  const selected = selectKeyProviders(
    providerEntries.map((entry) => entry.manifest),
    {
      platform: process.platform === "win32" ? "win32" : "unsupported",
      wechatVersion,
      capabilities: ["database-keys"],
      allowUnknownVersion: true,
    },
  );
  if (selected.candidates.length === 0) {
    throw keyProviderError(
      "KEY_PROVIDER_UNSUPPORTED",
      "no compatible WeChat key provider is available",
    );
  }

  const collected = collect(roots.dbStoragePath);
  if (collected.pages.length === 0) {
    throw keyProviderError(
      "KEY_PROVIDER_VERIFICATION_FAILED",
      "no readable WeChat database pages were found",
    );
  }

  let host = null;
  try {
    host = hostFactory({ accountDir: roots.accountDir });
    const failures = [];
    for (const manifest of selected.candidates) {
      const entry = providerEntries.find(
        (candidate) =>
          candidate.manifest.id === manifest.id &&
          candidate.manifest.version === manifest.version,
      );
      if (!entry) continue;
      const provider = entry.create();
      let probe;
      try {
        probe = await provider.probe({
          accountDir: roots.accountDir,
          dbStoragePath: roots.dbStoragePath,
          platform: process.platform === "win32" ? "win32" : "unsupported",
          host,
        });
      } catch (error) {
        failures.push(error?.code ?? "KEY_PROVIDER_PROBE_FAILED");
        continue;
      }
      if (!probe?.supported) continue;

      let acquired;
      try {
        acquired = await provider.acquire({
          accountDir: roots.accountDir,
          dbStoragePath: roots.dbStoragePath,
          platform: process.platform === "win32" ? "win32" : "unsupported",
          host,
          timeoutMs: normalizeTimeout(timeoutMs),
        });
      } catch (error) {
        failures.push(error?.code ?? "KEY_PROVIDER_ACQUIRE_FAILED");
        continue;
      }

      const verified = verify(
        collected.pages,
        Array.isArray(acquired?.databaseKeyCandidates)
          ? acquired.databaseKeyCandidates
          : [],
        { skipped: collected.skipped },
      );
      if (verified.keyRing && verified.coverage.matched > 0) {
        return {
          keyRing: verified.keyRing,
          coverage: verified.coverage,
          provider: {
            id: manifest.id,
            version: manifest.version,
            wechatVersion: probe.wechatVersion ?? null,
          },
          candidates: acquired.databaseKeyCandidates.length,
          versionUnknown: selected.versionUnknown,
        };
      }
      failures.push("KEY_PROVIDER_VERIFICATION_FAILED");
    }
    throw keyProviderError(
      failures.at(-1) ?? "KEY_PROVIDER_VERIFICATION_FAILED",
      "no candidate opened the selected WeChat databases",
    );
  } finally {
    host?.dispose?.();
  }
}

module.exports = {
  BUILTIN_PROVIDERS,
  acquireKeyRing,
  resolveDbStorage,
};
