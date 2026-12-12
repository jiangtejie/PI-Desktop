import type {
  WechatConnectionStatus,
  WechatDataDiagnostics,
} from "@pi-desktop/shared";

/**
 * Read-only WeChat self-check.
 *
 * The check is a pure projection of the connection status Main already owns:
 * it never reads messages, key material, the data root path, or remote media.
 * A level is the worst finding in its group; the report is a stable, sanitized
 * English text intended for support, while the card localizes the labels.
 */
export type WechatDiagnosticLevel = "ok" | "warn" | "error";

export type WechatDiagnosticCheckId =
  | "connection"
  | "platform"
  | "configured"
  | "keys"
  | "imageKeys"
  | "fts"
  | "media"
  | "ffmpeg"
  | "secretBackend"
  | "lastError";

export type WechatDiagnosticCheck = {
  id: WechatDiagnosticCheckId;
  level: WechatDiagnosticLevel;
  code?: string;
};

export type WechatDiagnosticSummary = {
  level: WechatDiagnosticLevel;
  checks: WechatDiagnosticCheck[];
};

const worst = (levels: WechatDiagnosticLevel[]): WechatDiagnosticLevel =>
  levels.includes("error") ? "error" : levels.includes("warn") ? "warn" : "ok";

/**
 * The data-service checks are booleans from the admin diagnostics channel.
 * `null` (not loaded, unconfigured, or a failed probe) warns as "not
 * verified": search or local media may be unavailable, but the core read
 * path can still work.
 */
export function buildWechatDiagnostics(
  status: WechatConnectionStatus,
  dataChecks: WechatDataDiagnostics | null = null,
): WechatDiagnosticSummary {
  const coverage = status.coverage;
  const keysLevel: WechatDiagnosticLevel =
    coverage === undefined
      ? "warn"
      : coverage.ok
        ? "ok"
        : coverage.partial
          ? "warn"
          : "error";
  const checks: WechatDiagnosticCheck[] = [
    {
      id: "connection",
      level:
        status.state === "error"
          ? "error"
          : status.state === "connected"
            ? "ok"
            : "warn",
    },
    {
      id: "platform",
      level: status.platformSupported ? "ok" : "error",
    },
    {
      id: "configured",
      level: status.configured ? "ok" : "warn",
    },
    {
      id: "keys",
      level: keysLevel,
      ...(coverage?.ok === false && coverage.partial === false
        ? { code: "WECHAT_KEY_INVALID" }
        : coverage?.partial
          ? { code: "WECHAT_KEY_PARTIAL" }
          : {}),
    },
    {
      id: "imageKeys",
      level: status.hasImageKeys === true ? "ok" : "warn",
      ...(status.hasImageKeys === true ? {} : { code: "WECHAT_IMAGE_KEY_REQUIRED" }),
    },
    {
      id: "fts",
      level: dataChecks?.fts === true ? "ok" : "warn",
      ...(dataChecks?.fts === false ? { code: "WECHAT_INDEX_NOT_READY" } : {}),
    },
    {
      id: "media",
      level: dataChecks?.mediaRoot === true ? "ok" : "warn",
      ...(dataChecks?.mediaRoot === false ? { code: "WECHAT_MEDIA_UNAVAILABLE" } : {}),
    },
    {
      id: "ffmpeg",
      level: dataChecks?.ffmpeg === true ? "ok" : "warn",
      ...(dataChecks?.ffmpeg === false ? { code: "WECHAT_MEDIA_UNAVAILABLE" } : {}),
    },
    {
      id: "secretBackend",
      level: status.secretBackend === "file_fallback" ? "warn" : "ok",
    },
    {
      id: "lastError",
      level: status.errorCode === undefined ? "ok" : "error",
      ...(status.errorCode === undefined ? {} : { code: status.errorCode }),
    },
  ];
  return { level: worst(checks.map((check) => check.level)), checks };
}

/**
 * Stable, content-free support text. The data root path, account id, key
 * values, message bodies, and remote URLs never enter this report.
 */
export function formatWechatDiagnosticReport(
  status: WechatConnectionStatus,
  summary: WechatDiagnosticSummary,
  options: {
    appVersion?: string;
    generatedAt?: number;
    dataChecks?: WechatDataDiagnostics | null;
  } = {},
): string {
  const coverage = status.coverage;
  const level = (id: WechatDiagnosticCheckId): WechatDiagnosticLevel =>
    summary.checks.find((check) => check.id === id)?.level ?? "warn";
  const checked = (
    value: boolean | null | undefined,
    present: string,
    missing: string,
  ): string => (value === true ? present : value === false ? missing : "not checked");
  const dataChecks = options.dataChecks ?? null;
  const lines = [
    "WeChat self-check",
    `Generated: ${new Date(options.generatedAt ?? Date.now()).toISOString()}`,
    ...(options.appVersion ? [`App version: ${options.appVersion}`] : []),
    `connection: ${level("connection")} (${status.state})`,
    `platform: ${level("platform")} (${status.platformSupported ? "supported" : "unsupported"})`,
    `configured: ${level("configured")} (${status.configured ? "yes" : "no"})`,
    coverage
      ? `keys: ${level("keys")} (${coverage.matched}/${coverage.total} verified, ${coverage.missing.length} missing, ${coverage.invalid.length} invalid; required session=${coverage.required.session ? "yes" : "no"} contact=${coverage.required.contact ? "yes" : "no"} message=${coverage.required.message ? "yes" : "no"})`
      : "keys: warn (not verified)",
    `image keys: ${level("imageKeys")} (${status.hasImageKeys === true ? "present" : "missing"})`,
    `full-text search: ${level("fts")} (${checked(dataChecks?.fts, "index present", "index missing")})`,
    `local media: ${level("media")} (${checked(dataChecks?.mediaRoot, "folders present", "folders missing")})`,
    `video decode: ${level("ffmpeg")} (${checked(dataChecks?.ffmpeg, "available", "missing")})`,
    `key storage: ${level("secretBackend")} (${status.secretBackend === "file_fallback" ? "local encrypted file" : "none reported"})`,
    `last error: ${status.errorCode ?? "none"}`,
    `overall: ${summary.level}`,
  ];
  return lines.join("\n");
}
