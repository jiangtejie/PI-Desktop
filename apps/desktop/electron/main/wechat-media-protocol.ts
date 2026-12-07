import { randomBytes } from "node:crypto";
import {
  closeSync,
  createReadStream,
  fstatSync,
  openSync,
  realpathSync,
  statSync,
} from "node:fs";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  posix as posixPath,
  relative,
  resolve,
  sep,
} from "node:path";
import { Readable } from "node:stream";
import { protocol, type CustomScheme } from "electron";
import { parseByteRange } from "@pi-desktop/shared";

/**
 * Host-owned transport for cached WeChat video (ADR 0350).
 *
 * The renderer never supplies a path. The data service locates a cached MP4
 * under `<accountRoot>/msg/video` and returns a bounded descriptor; this module
 * re-validates that descriptor against the connected data root, then mints an
 * opaque, short-lived token the renderer plays as
 * `pi-wechat-media://<token>`. The protocol handler maps the token back to the
 * one file Main validated and streams it with range support.
 *
 * Security invariants:
 * - a descriptor is accepted only when its account root is the connected root
 *   (or, for a `db_storage` selection, its real parent), its relative path is a
 *   plain `msg/video/**.mp4` path, and both the lexical and the real path stay
 *   inside `realpath(accountRoot/msg/video)`;
 * - the file must be a regular file whose size and mtime match the descriptor,
 *   at most 512 MiB;
 * - a token never resolves after its 30-minute expiry, after the store is
 *   cleared (connect/disconnect), or after the service generation changed;
 * - no token, filesystem path, or descriptor reaches a response body or an
 *   error message, and nothing here logs.
 */

export const WECHAT_MEDIA_SCHEME = "pi-wechat-media";

/**
 * Privileges reserved before the app is ready, by `registerPluginSchemes`.
 *
 * `standard` gives the URL a host (the token), `secure` keeps an `https:` shell
 * from treating the media reference as mixed content, and `stream` is what
 * lets the response arrive incrementally instead of being buffered whole
 * before the first frame decodes. No CORS/fetch privileges: a `<video>` `src`
 * is a no-cors read, and nothing else may fetch these bytes.
 */
export const WECHAT_MEDIA_SCHEME_PRIVILEGES: CustomScheme = {
  scheme: WECHAT_MEDIA_SCHEME,
  privileges: {
    standard: true,
    secure: true,
    stream: true,
  },
};

const TOKEN_TTL_MS = 30 * 60 * 1000;
const MAX_TOKENS = 64;
const MAX_VIDEO_BYTES = 512 * 1024 * 1024;
const VIDEO_MIME = "video/mp4";
const TOKEN_PATTERN = /^[0-9a-f]{32}$/;
/** A numeric range with an explicit start, the one shape that can be 416. */
const NUMERIC_RANGE_PATTERN = /^bytes=(\d+)-(\d*)$/;

export type WechatMediaTokenEntry = {
  filePath: string;
  size: number;
  mtimeMs: number;
  generation: number;
  expiresAt: number;
};

export type WechatMediaMintInput = {
  filePath: string;
  size: number;
  mtimeMs: number;
  generation: number;
};

export type WechatMediaTokenStore = {
  mint(input: WechatMediaMintInput): { url: string; expiresAt: number };
  /** Null for an unknown, expired, or wrong-generation token. */
  resolve(token: string, generation: number): WechatMediaTokenEntry | null;
  clear(): void;
};

export type WechatMediaProtocolOptions = {
  tokens: WechatMediaTokenStore;
  /** The live service generation; a promoted process invalidates old URLs. */
  generation: () => number;
};

/**
 * Bounded, expiring token map. Tokens are 128-bit bearer capabilities: they are
 * unguessable, never logged, and never returned anywhere except the renderer
 * video URL. `now` is injectable so expiry is testable without waiting.
 */
export function createWechatMediaTokens(
  options: { now?: () => number } = {},
): WechatMediaTokenStore {
  const now = options.now ?? (() => Date.now());
  const entries = new Map<string, WechatMediaTokenEntry>();
  return {
    mint(input) {
      const token = randomBytes(16).toString("hex");
      const entry: WechatMediaTokenEntry = { ...input, expiresAt: now() + TOKEN_TTL_MS };
      entries.set(token, entry);
      // Map iterates in insertion order, so the first key is the oldest mint.
      while (entries.size > MAX_TOKENS) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
      return { url: `${WECHAT_MEDIA_SCHEME}://${token}`, expiresAt: entry.expiresAt };
    },
    resolve(token, generation) {
      // A URL parser hands over whatever the caller wrote; only the exact
      // lowercase-hex shape can ever be a token this store produced.
      if (typeof token !== "string" || !TOKEN_PATTERN.test(token)) return null;
      const entry = entries.get(token);
      if (!entry) return null;
      if (entry.expiresAt <= now() || entry.generation !== generation) {
        entries.delete(token);
        return null;
      }
      return entry;
    },
    clear() {
      entries.clear();
    },
  };
}

/** The one token store shared by the IPC mint path and the protocol handler. */
export const wechatMediaTokens = createWechatMediaTokens();

/** Dropped on connect and disconnect so no URL outlives its connection. */
export function clearWechatMediaTokens(): void {
  wechatMediaTokens.clear();
}

type WechatMediaErrorCode = "WECHAT_MEDIA_UNAVAILABLE" | "WECHAT_PERMISSION_DENIED";

function mediaError(code: WechatMediaErrorCode, message: string): Error {
  return Object.assign(new Error(message), { code, errorCode: code });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** True when `target` is strictly below `root` (never `root` itself). */
function isContained(root: string, target: string): boolean {
  const nested = relative(root, target);
  if (nested.length === 0) return false;
  return nested !== ".." && !nested.startsWith(`..${sep}`) && !isAbsolute(nested);
}

/**
 * The only relative shape the service may report: a POSIX path below
 * `msg/video/` ending in `.mp4`.
 *
 * Backslashes are rejected outright: on Windows they re-enable separator
 * tricks the segment checks below would otherwise miss.
 */
function isVideoRelativePath(value: string): boolean {
  if (value.length === 0) return false;
  if (value.includes("\\")) return false;
  if (isAbsolute(value) || posixPath.isAbsolute(value)) return false;
  if (!value.startsWith("msg/video/")) return false;
  if (value.split("/").includes("..")) return false;
  return value.toLowerCase().endsWith(".mp4");
}

/** Bounded poster payload: a base64 image data URL, nothing else. */
const VIDEO_POSTER_MAX_CHARS = 700_000;
const VIDEO_POSTER_PATTERN = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/;

/**
 * The optional poster carried beside a video descriptor.
 *
 * Only the exact data-URL shape and a bounded length cross into the typed
 * result; anything else (a foreign scheme, a path, an oversized blob) is
 * dropped and the row renders without a poster.
 */
export function readVideoPosterDataUrl(value: unknown): string | undefined {
  if (!isRecord(value) || !isRecord(value.poster)) return undefined;
  const dataUrl = value.poster.dataUrl;
  if (typeof dataUrl !== "string" || dataUrl.length > VIDEO_POSTER_MAX_CHARS) {
    return undefined;
  }
  return VIDEO_POSTER_PATTERN.test(dataUrl) ? dataUrl : undefined;
}

/**
 * Re-validate the service's video descriptor against the connected data root.
 *
 * The service already confines its own lookup; this second pass is deliberate
 * defense in depth. A malformed or escaping descriptor must never become a
 * filesystem read, and the validation happens against the *connected* root
 * rather than anything the renderer or the descriptor claims.
 *
 * Throws an `Error` carrying `code` (`WECHAT_MEDIA_UNAVAILABLE` for a missing,
 * changed, or oversized cache; `WECHAT_PERMISSION_DENIED` for anything that
 * fails confinement). Messages never contain a path.
 */
export function validateWechatVideoDescriptor(
  value: unknown,
  dataRoot: string,
): { filePath: string; size: number; mtimeMs: number } {
  if (typeof dataRoot !== "string" || dataRoot.trim().length === 0) {
    throw mediaError("WECHAT_MEDIA_UNAVAILABLE", "the WeChat data folder is not available");
  }
  let resolvedRoot: string;
  try {
    resolvedRoot = realpathSync(dataRoot);
  } catch {
    throw mediaError("WECHAT_MEDIA_UNAVAILABLE", "the WeChat data folder is not available");
  }
  const allowedRoots = new Set<string>([resolvedRoot]);
  if (basename(dataRoot).toLowerCase() === "db_storage") {
    // The user may select db_storage itself; the account folder is its parent.
    try {
      allowedRoots.add(realpathSync(dirname(dataRoot)));
    } catch {
      // Keep the selected root only: an unresolvable parent cannot be trusted.
    }
  }

  if (!isRecord(value)) {
    throw mediaError("WECHAT_PERMISSION_DENIED", "the video descriptor is invalid");
  }
  const accountRoot = value.accountRoot;
  if (typeof accountRoot !== "string" || !allowedRoots.has(accountRoot)) {
    throw mediaError(
      "WECHAT_PERMISSION_DENIED",
      "the video descriptor does not match the connected account",
    );
  }
  const relativePath = value.relativePath;
  if (typeof relativePath !== "string" || !isVideoRelativePath(relativePath)) {
    throw mediaError("WECHAT_PERMISSION_DENIED", "the video descriptor path is invalid");
  }
  const bytes = value.bytes;
  if (typeof bytes !== "number" || !Number.isSafeInteger(bytes) || bytes < 0) {
    throw mediaError("WECHAT_PERMISSION_DENIED", "the video descriptor size is invalid");
  }
  if (bytes === 0) {
    throw mediaError("WECHAT_MEDIA_UNAVAILABLE", "the cached video is empty");
  }
  const mtimeMs = value.mtimeMs;
  if (typeof mtimeMs !== "number" || !Number.isFinite(mtimeMs) || mtimeMs < 0) {
    throw mediaError("WECHAT_PERMISSION_DENIED", "the video descriptor timestamp is invalid");
  }
  if (bytes > MAX_VIDEO_BYTES) {
    throw mediaError("WECHAT_MEDIA_UNAVAILABLE", "the cached video is too large");
  }

  let videoRoot: string;
  try {
    videoRoot = realpathSync(join(accountRoot, "msg", "video"));
  } catch {
    throw mediaError("WECHAT_MEDIA_UNAVAILABLE", "the cached video folder is not available");
  }
  const candidate = resolve(accountRoot, relativePath);
  if (!isContained(videoRoot, candidate)) {
    throw mediaError("WECHAT_PERMISSION_DENIED", "the video path escapes the cache");
  }
  let realCandidate: string;
  try {
    realCandidate = realpathSync(candidate);
  } catch {
    throw mediaError("WECHAT_MEDIA_UNAVAILABLE", "the cached video is not available");
  }
  // A symlink inside msg/video can still resolve outside it.
  if (!isContained(videoRoot, realCandidate)) {
    throw mediaError("WECHAT_PERMISSION_DENIED", "the video path escapes the cache");
  }

  let stats: ReturnType<typeof statSync>;
  try {
    stats = statSync(realCandidate);
  } catch {
    throw mediaError("WECHAT_MEDIA_UNAVAILABLE", "the cached video is not available");
  }
  if (!stats.isFile()) {
    throw mediaError("WECHAT_MEDIA_UNAVAILABLE", "the cached video is not a file");
  }
  if (stats.size > MAX_VIDEO_BYTES) {
    throw mediaError("WECHAT_MEDIA_UNAVAILABLE", "the cached video is too large");
  }
  if (stats.size !== bytes) {
    throw mediaError("WECHAT_MEDIA_UNAVAILABLE", "the cached video has changed");
  }
  // One millisecond tolerates filesystem timestamp rounding across the
  // service boundary; anything larger means the file was replaced.
  if (Math.abs(stats.mtimeMs - mtimeMs) > 1) {
    throw mediaError("WECHAT_MEDIA_UNAVAILABLE", "the cached video has changed");
  }
  return { filePath: realCandidate, size: stats.size, mtimeMs: stats.mtimeMs };
}

function notFound(): Response {
  return new Response("not found", {
    status: 404,
    headers: {
      "content-type": "text/plain",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

function forbidden(): Response {
  return new Response("forbidden", {
    status: 403,
    headers: {
      "content-type": "text/plain",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      allow: "GET, HEAD",
    },
  });
}

function rangeNotSatisfiable(size: number, head: boolean): Response {
  return new Response(head ? null : "range not satisfiable", {
    status: 416,
    headers: {
      "content-type": "text/plain",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "content-range": `bytes */${size}`,
    },
  });
}

function closeQuietly(fd: number): void {
  try {
    closeSync(fd);
  } catch {
    // The descriptor is already gone; nothing else to release.
  }
}

/**
 * `parseByteRange` reports null both for "no usable range" and for "start is
 * past the end", and the two need different answers (`200` vs `416`). Only a
 * numeric range with an explicit start can be unsatisfiable this way.
 */
function isUnsatisfiableRange(header: string | null, size: number): boolean {
  if (!header) return false;
  const match = NUMERIC_RANGE_PATTERN.exec(header.trim());
  if (!match) return false;
  const start = Number(match[1]);
  return Number.isFinite(start) && start >= size;
}

/**
 * The token URL shape: the scheme and the 32-hex host, nothing else.
 *
 * A `standard` scheme normalizes `pi-wechat-media://<token>` to an empty or
 * root path in Chromium, so both are accepted; credentials, a port, a query,
 * or a deeper path are not.
 */
function readToken(url: URL): string | null {
  if (url.protocol !== `${WECHAT_MEDIA_SCHEME}:`) return null;
  if (url.pathname !== "" && url.pathname !== "/") return null;
  if (url.search !== "" || url.hash !== "") return null;
  if (url.username !== "" || url.password !== "" || url.port !== "") return null;
  return url.hostname;
}

/**
 * Build the `pi-wechat-media` request handler.
 *
 * GET/HEAD only. The token resolves to the one file Main validated; the path is
 * reopened, re-resolved, and re-stated per request, so a cache replaced,
 * relinked, or truncated after mint stops being served. Ranges reuse
 * `parseByteRange`; a numeric range that starts at or past the size answers
 * `416`. Every error body is a fixed string: no path, token, or descriptor
 * detail is ever written to a response.
 */
export function createWechatMediaProtocol(
  options: WechatMediaProtocolOptions,
): (request: Request) => Promise<Response> {
  return async (request) => {
    if (request.method !== "GET" && request.method !== "HEAD") return forbidden();
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      return notFound();
    }
    const token = readToken(url);
    if (!token) return notFound();
    const entry = options.tokens.resolve(token, options.generation());
    if (!entry) return notFound();

    // Reopen and re-stat instead of trusting the mint-time numbers: the cache
    // may have been replaced while the token was alive, and the range math has
    // to match the bytes this read will actually see.
    let fd: number;
    try {
      fd = openSync(entry.filePath, "r");
    } catch {
      return notFound();
    }
    // The minted path is canonical. If the entry at that path has since become
    // a link (or otherwise resolves elsewhere), the descriptor now points at a
    // different file even when size and mtime still match.
    let canonical: string;
    try {
      canonical = realpathSync(entry.filePath);
    } catch {
      closeQuietly(fd);
      return notFound();
    }
    if (canonical !== entry.filePath) {
      closeQuietly(fd);
      return notFound();
    }
    let size: number;
    try {
      const stats = fstatSync(fd);
      if (
        !stats.isFile() ||
        stats.size <= 0 ||
        stats.size > MAX_VIDEO_BYTES ||
        stats.size !== entry.size ||
        Math.abs(stats.mtimeMs - entry.mtimeMs) > 1
      ) {
        closeQuietly(fd);
        return notFound();
      }
      size = stats.size;
    } catch {
      closeQuietly(fd);
      return notFound();
    }

    const rangeHeader = request.headers.get("range");
    const range = parseByteRange(rangeHeader, size);
    if (!range && isUnsatisfiableRange(rangeHeader, size)) {
      closeQuietly(fd);
      // A HEAD response carries the 416 status and headers only; the small
      // explanatory text belongs to GET.
      return rangeNotSatisfiable(size, request.method === "HEAD");
    }
    const start = range?.start ?? 0;
    const end = range?.end ?? size - 1;
    const headers: Record<string, string> = {
      "content-type": VIDEO_MIME,
      "content-length": String(end - start + 1),
      "accept-ranges": "bytes",
      "content-disposition": "inline",
      // The cache can change at any time, so nothing about it may be cached.
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...(range ? { "content-range": `bytes ${start}-${end}/${size}` } : {}),
    };
    if (request.method === "HEAD") {
      closeQuietly(fd);
      return new Response(null, { status: range ? 206 : 200, headers });
    }

    let stream: ReadableStream<Uint8Array>;
    try {
      stream = Readable.toWeb(
        // The stream takes over the descriptor and closes it on end or error.
        createReadStream(entry.filePath, { fd, start, end, autoClose: true }),
      ) as ReadableStream<Uint8Array>;
    } catch {
      closeQuietly(fd);
      return notFound();
    }
    return new Response(stream, { status: range ? 206 : 200, headers });
  };
}

/** Install the request handler. Call once, after the app is ready. */
export function installWechatMediaProtocol(options: WechatMediaProtocolOptions): void {
  protocol.handle(WECHAT_MEDIA_SCHEME, createWechatMediaProtocol(options));
}
