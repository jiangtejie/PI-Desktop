/**
 * Pure KeyProviderV1 manifest selection for the trusted WeChat host.
 *
 * The host has already discovered the WeChat version and loaded provider
 * manifests. This module only orders candidates for probing; it never loads a
 * provider, reads memory, or trusts candidate key material. The host must
 * still run each candidate's probe and verify every acquired key with page-1
 * HMAC.
 *
 * WeChat reports four-part versions such as `4.2.0.53`; semver cannot parse
 * them directly. The fourth part is normalized to build metadata
 * (`4.2.0+53`) so provider ranges use ordinary semver (`>=4.2.0 <4.3.0`).
 */
const semver = require("semver");

const PLATFORM = "win32";
const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{2,63}$/;
const CAPABILITIES = new Set(["database-keys", "image-keys"]);
const MANIFEST_KEYS = new Set([
  "apiVersion",
  "id",
  "version",
  "displayName",
  "description",
  "platform",
  "wechatVersionRange",
  "priority",
  "capabilities",
]);

function normalizeWechatVersion(value) {
  if (typeof value !== "string") return null;
  const match = /^(\d+)\.(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(value.trim());
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = match[3] === undefined ? 0 : Number(match[3]);
  const build = match[4];
  if (![major, minor, patch].every(Number.isSafeInteger)) return null;
  const base = `${major}.${minor}.${patch}`;
  return build === undefined ? base : `${base}+${Number(build)}`;
}

function manifestError(manifest) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    return "manifest must be an object";
  }
  if (Object.keys(manifest).some((key) => !MANIFEST_KEYS.has(key))) {
    return "manifest contains an unknown field";
  }
  if (manifest.apiVersion !== 1) return "unsupported apiVersion";
  if (typeof manifest.id !== "string" || !ID_PATTERN.test(manifest.id)) {
    return "invalid id";
  }
  if (typeof manifest.version !== "string" || !semver.valid(manifest.version)) {
    return "invalid provider version";
  }
  if (
    typeof manifest.displayName !== "string" ||
    manifest.displayName.trim().length === 0 ||
    manifest.displayName.length > 120
  ) {
    return "invalid displayName";
  }
  if (manifest.description !== undefined) {
    if (
      typeof manifest.description !== "string" ||
      manifest.description.length > 1000
    ) {
      return "invalid description";
    }
  }
  if (manifest.platform !== PLATFORM) return "unsupported platform";
  if (
    typeof manifest.wechatVersionRange !== "string" ||
    semver.validRange(manifest.wechatVersionRange) === null
  ) {
    return "invalid WeChat version range";
  }
  if (
    !Number.isInteger(manifest.priority) ||
    manifest.priority < 0 ||
    manifest.priority > 100
  ) {
    return "invalid priority";
  }
  if (
    !Array.isArray(manifest.capabilities) ||
    manifest.capabilities.length === 0 ||
    manifest.capabilities.length > 2 ||
    new Set(manifest.capabilities).size !== manifest.capabilities.length ||
    manifest.capabilities.some((capability) => !CAPABILITIES.has(capability))
  ) {
    return "invalid capabilities";
  }
  return null;
}

function rejectedReason(manifest, reason) {
  return {
    id:
      manifest && typeof manifest === "object" && typeof manifest.id === "string"
        ? manifest.id
        : null,
    reason,
  };
}

function selectKeyProviders(manifests, options = {}) {
  if (!Array.isArray(manifests)) {
    throw new TypeError("manifests must be an array");
  }
  if (options.platform !== PLATFORM) {
    return {
      candidates: [],
      rejected: manifests.map((manifest) =>
        rejectedReason(manifest, "platform"),
      ),
    };
  }

  const normalizedVersion = normalizeWechatVersion(options.wechatVersion);
  const versionUnknown = normalizedVersion === null;
  if (versionUnknown && options.allowUnknownVersion !== true) {
    return {
      candidates: [],
      rejected: manifests.map((manifest) =>
        rejectedReason(manifest, "invalid-wechat-version"),
      ),
      versionUnknown,
    };
  }
  const requested = Array.isArray(options.capabilities)
    ? [...new Set(options.capabilities)]
    : [];
  const rejected = [];
  const byId = new Map();

  for (const manifest of manifests) {
    const error = manifestError(manifest);
    if (error) {
      rejected.push(rejectedReason(manifest, "invalid-manifest"));
      continue;
    }
    if (manifest.platform !== options.platform) {
      rejected.push(rejectedReason(manifest, "platform"));
      continue;
    }
    if (
      !versionUnknown &&
      !semver.satisfies(normalizedVersion, manifest.wechatVersionRange, {
        includePrerelease: true,
      })
    ) {
      rejected.push(rejectedReason(manifest, "version-out-of-range"));
      continue;
    }
    if (
      requested.some(
        (capability) => !manifest.capabilities.includes(capability),
      )
    ) {
      rejected.push(rejectedReason(manifest, "missing-capability"));
      continue;
    }

    const current = byId.get(manifest.id);
    if (
      current === undefined ||
      semver.gt(manifest.version, current.version) ||
      (semver.eq(manifest.version, current.version) &&
        manifest.priority > current.priority)
    ) {
      byId.set(manifest.id, manifest);
    }
  }

  const candidates = [...byId.values()].sort(
    (left, right) =>
      right.priority - left.priority ||
      left.id.localeCompare(right.id) ||
      semver.rcompare(left.version, right.version),
  );
  return { candidates, rejected, versionUnknown };
}

module.exports = {
  normalizeWechatVersion,
  selectKeyProviders,
};
