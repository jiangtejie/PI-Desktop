/**
 * Main-side security boundary for cached WeChat video (ADR 0350).
 *
 * Two layers are exercised here with synthetic temp trees only:
 *
 * 1. `validateWechatVideoDescriptor` re-checks the service descriptor against
 *    the connected data root — realpath confinement, extension and prefix
 *    rules, and size/mtime agreement — before Main mints anything.
 * 2. The `pi-wechat-media` handler turns an opaque token back into exactly one
 *    validated MP4, streams it (`200`/`206`) without ever exposing a path, and
 *    re-checks the file per request.
 *
 * The IPC wiring is transpiled with dependency stubs, matching the existing
 * `wechat-connection.test.mjs` harness, so sender assertion, descriptor
 * validation, token minting, and stable error mapping run without Electron.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { register } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { IPC } from "@pi-desktop/shared";
import { readMainModule } from "./helpers/source-contracts.mjs";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
register(
  `data:text/javascript,${encodeURIComponent(`
    export async function resolve(specifier, context, next) {
      if (specifier === "electron") return { url: "data:text/javascript,export const protocol = {};", shortCircuit: true };
      return next(specifier, context);
    }
  `)}`,
);
const {
  WECHAT_MEDIA_SCHEME,
  WECHAT_MEDIA_SCHEME_PRIVILEGES,
  createWechatMediaProtocol,
  createWechatMediaTokens,
  readVideoPosterDataUrl,
  validateWechatVideoDescriptor,
} = await import("../electron/main/wechat-media-protocol.ts");
// Pure contract module: the transpiled IPC harness exercises the real mapping.
const contract = await import("../electron/main/wechat-connection-contract.ts");

const MD5 = "a".repeat(32);
const TOKEN_URL_RE = /^pi-wechat-media:\/\/[0-9a-f]{32}$/;
const PAYLOAD = Buffer.from("synthetic-cached-video-bytes-0123456789");
const MINT_KEYS = ["expiresAt", "url"];

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function makeAccount(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "pi-wechat-media-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const account = path.join(base, "wxid_synthetic");
  fs.mkdirSync(path.join(account, "db_storage"), { recursive: true });
  const videoDir = path.join(account, "msg", "video", "2026-01");
  fs.mkdirSync(videoDir, { recursive: true });
  return { base, account, videoDir };
}

function makeVideo(t, name = `${MD5}.mp4`, payload = PAYLOAD) {
  const tree = makeAccount(t);
  const file = path.join(tree.videoDir, name);
  fs.writeFileSync(file, payload);
  const stat = fs.statSync(file);
  const descriptor = {
    kind: "video",
    accountRoot: fs.realpathSync(tree.account),
    relativePath: `msg/video/2026-01/${name}`,
    mime: "video/mp4",
    bytes: stat.size,
    mtimeMs: stat.mtimeMs,
  };
  return { ...tree, file, payload, descriptor };
}

function expectMediaCode(run, code, forbidden) {
  assert.throws(run, (error) => {
    assert.equal(error?.code, code, error?.message);
    for (const value of forbidden ?? []) {
      assert.equal(
        String(error?.message).includes(value),
        false,
        `error message leaks ${value}`,
      );
    }
    return true;
  });
}

// ---------------------------------------------------------------------------
// Descriptor validation
// ---------------------------------------------------------------------------

test("accepts a descriptor inside the connected account and returns the real path", (t) => {
  const { account, file, descriptor } = makeVideo(t);
  const validated = validateWechatVideoDescriptor(descriptor, account);
  const stat = fs.statSync(file);
  assert.deepEqual(validated, {
    filePath: fs.realpathSync(file),
    size: stat.size,
    mtimeMs: stat.mtimeMs,
  });
});

test("accepts an uppercase .MP4 extension", (t) => {
  const { account, descriptor } = makeVideo(t, `${MD5}.MP4`);
  assert.ok(validateWechatVideoDescriptor(descriptor, account).filePath.endsWith(".MP4"));
});

test("accepts a db_storage selection through its real parent", (t) => {
  const { account, descriptor } = makeVideo(t);
  const validated = validateWechatVideoDescriptor(descriptor, path.join(account, "db_storage"));
  assert.equal(validated.size, descriptor.bytes);
});

test("rejects a missing or unresolvable data root", (t) => {
  const { base, descriptor } = makeVideo(t);
  expectMediaCode(() => validateWechatVideoDescriptor(descriptor, ""), "WECHAT_MEDIA_UNAVAILABLE");
  expectMediaCode(() => validateWechatVideoDescriptor(descriptor, 42), "WECHAT_MEDIA_UNAVAILABLE");
  expectMediaCode(
    () => validateWechatVideoDescriptor(descriptor, path.join(base, "absent")),
    "WECHAT_MEDIA_UNAVAILABLE",
    [base],
  );
});

test("rejects malformed descriptors", (t) => {
  const { account, descriptor } = makeVideo(t);
  const cases = [
    null,
    [],
    "descriptor",
    {},
    { ...descriptor, accountRoot: 7 },
    { ...descriptor, accountRoot: undefined },
    { ...descriptor, relativePath: 7 },
    { ...descriptor, bytes: `${descriptor.bytes}` },
    { ...descriptor, bytes: -1 },
    { ...descriptor, bytes: descriptor.bytes + 0.5 },
    { ...descriptor, mtimeMs: "1" },
    { ...descriptor, mtimeMs: Number.NaN },
  ];
  for (const value of cases) {
    expectMediaCode(
      () => validateWechatVideoDescriptor(value, account),
      "WECHAT_PERMISSION_DENIED",
      [account],
    );
  }
});

test("rejects an account root that is not the connected account", (t) => {
  const { base, descriptor } = makeVideo(t);
  const wrongRoots = [
    fs.realpathSync(base),
    `${descriptor.accountRoot}${path.sep}`,
    "relative-root",
  ];
  for (const accountRoot of wrongRoots) {
    expectMediaCode(
      () => validateWechatVideoDescriptor({ ...descriptor, accountRoot }, descriptor.accountRoot),
      "WECHAT_PERMISSION_DENIED",
      [descriptor.accountRoot],
    );
  }
});

test("rejects paths outside msg/video, absolute paths, traversal, and non-mp4 files", (t) => {
  const { account, base, descriptor } = makeVideo(t);
  fs.mkdirSync(path.join(account, "msg", "attach"), { recursive: true });
  fs.writeFileSync(path.join(account, "msg", "attach", `${MD5}.mp4`), "attach");
  const relativePaths = [
    `msg/attach/${MD5}.mp4`,
    `msg/video/../attach/${MD5}.mp4`,
    `msg/video/../../${MD5}.mp4`,
    `msg/video/2026-01/..\\..\\..\\${MD5}.mp4`,
    `msg/video/2026-01/..`,
    `msg/video/${"b".repeat(32)}.dat`,
    `msg/video/${"b".repeat(32)}`,
    "/etc/video.mp4",
    path.join(account, "msg", "video", "x.mp4"),
    "",
  ];
  for (const relativePath of relativePaths) {
    expectMediaCode(
      () => validateWechatVideoDescriptor({ ...descriptor, relativePath }, account),
      "WECHAT_PERMISSION_DENIED",
      [account, base],
    );
  }
});

test("rejects size and mtime mismatches, oversized files, and non-files", (t) => {
  const { account, videoDir, descriptor } = makeVideo(t);
  expectMediaCode(
    () => validateWechatVideoDescriptor({ ...descriptor, bytes: descriptor.bytes + 1 }, account),
    "WECHAT_MEDIA_UNAVAILABLE",
  );
  expectMediaCode(
    () => validateWechatVideoDescriptor({ ...descriptor, mtimeMs: descriptor.mtimeMs + 5000 }, account),
    "WECHAT_MEDIA_UNAVAILABLE",
  );
  expectMediaCode(
    () => validateWechatVideoDescriptor({
      ...descriptor,
      relativePath: `msg/video/2026-01/${"c".repeat(32)}.mp4`,
    }, account),
    "WECHAT_MEDIA_UNAVAILABLE",
  );

  const oversized = path.join(videoDir, `${"d".repeat(32)}.mp4`);
  fs.writeFileSync(oversized, "");
  fs.truncateSync(oversized, 512 * 1024 * 1024 + 1);
  const stat = fs.statSync(oversized);
  expectMediaCode(
    () => validateWechatVideoDescriptor({
      ...descriptor,
      relativePath: `msg/video/2026-01/${"d".repeat(32)}.mp4`,
      bytes: stat.size,
      mtimeMs: stat.mtimeMs,
    }, account),
    "WECHAT_MEDIA_UNAVAILABLE",
  );

  const empty = path.join(videoDir, `${"g".repeat(32)}.mp4`);
  fs.writeFileSync(empty, "");
  expectMediaCode(
    () => validateWechatVideoDescriptor({
      ...descriptor,
      relativePath: `msg/video/2026-01/${"g".repeat(32)}.mp4`,
      bytes: 0,
    }, account),
    "WECHAT_MEDIA_UNAVAILABLE",
  );

  const directory = path.join(videoDir, `${"e".repeat(32)}.mp4`);
  fs.mkdirSync(directory);
  expectMediaCode(
    () => validateWechatVideoDescriptor({
      ...descriptor,
      relativePath: `msg/video/2026-01/${"e".repeat(32)}.mp4`,
    }, account),
    "WECHAT_MEDIA_UNAVAILABLE",
  );
});

test("rejects a symlink inside msg/video that escapes the cache", (t) => {
  const { base, account, videoDir, descriptor } = makeVideo(t);
  const outside = path.join(base, "outside.mp4");
  fs.writeFileSync(outside, PAYLOAD);
  try {
    fs.symlinkSync(outside, path.join(videoDir, "escape.mp4"), "file");
  } catch (error) {
    if (error?.code === "EPERM" || error?.code === "EACCES") {
      t.skip("symlink creation requires privileges on this host");
      return;
    }
    throw error;
  }
  const stat = fs.statSync(outside);
  expectMediaCode(
    () => validateWechatVideoDescriptor({
      ...descriptor,
      relativePath: "msg/video/2026-01/escape.mp4",
      bytes: stat.size,
      mtimeMs: stat.mtimeMs,
    }, account),
    "WECHAT_PERMISSION_DENIED",
    [base, outside],
  );
});

test("rejects a junction under the video root that escapes the cache", (t) => {
  const { base, account, videoDir, descriptor } = makeVideo(t);
  const outsideDir = path.join(base, "outside-video");
  fs.mkdirSync(outsideDir, { recursive: true });
  const outside = path.join(outsideDir, "escape.mp4");
  fs.writeFileSync(outside, PAYLOAD);
  try {
    // Directory junctions need no admin rights on Windows, so this case runs
    // where the file-symlink variant above is skipped.
    fs.symlinkSync(outsideDir, path.join(videoDir, "junction"), "junction");
  } catch (error) {
    if (
      error?.code === "EPERM" ||
      error?.code === "EACCES" ||
      error?.code === "EINVAL" ||
      error?.code === "ENOTSUP"
    ) {
      t.skip("junction creation is not available on this host");
      return;
    }
    throw error;
  }
  const stat = fs.statSync(outside);
  expectMediaCode(
    () => validateWechatVideoDescriptor({
      ...descriptor,
      relativePath: "msg/video/2026-01/junction/escape.mp4",
      bytes: stat.size,
      mtimeMs: stat.mtimeMs,
    }, account),
    "WECHAT_PERMISSION_DENIED",
    [base, outside],
  );
});

// ---------------------------------------------------------------------------
// Protocol handler
// ---------------------------------------------------------------------------

function mintedMedia(t, init = {}) {
  const tree = makeVideo(t, init.name, init.payload);
  const tokens = createWechatMediaTokens();
  const generation = () => 1;
  const handler = createWechatMediaProtocol({ tokens, generation });
  // Main mints the real path the validator returned, never the service join.
  const file = fs.realpathSync(tree.file);
  const stat = fs.statSync(file);
  const minted = tokens.mint({
    filePath: file,
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    generation: 1,
  });
  return { ...tree, file, tokens, handler, generation, minted };
}

function mediaRequest(url, init = {}) {
  return new Request(url, init);
}

async function bodyBytes(response) {
  return Buffer.from(await response.arrayBuffer());
}

test("the minted URL carries only the opaque token", (t) => {
  const { minted } = mintedMedia(t);
  assert.match(minted.url, TOKEN_URL_RE);
  const url = new URL(minted.url);
  assert.equal(url.hostname.length, 32);
  assert.equal(url.pathname, "");
  assert.equal(minted.url.includes(MD5), false);
  assert.equal(minted.url.includes("msg"), false);
  assert.deepEqual(Object.keys(minted).sort(), MINT_KEYS);
});

test("a full GET streams the cached bytes with video headers", async (t) => {
  const { handler, minted, payload } = mintedMedia(t);
  const response = await handler(mediaRequest(minted.url));

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "video/mp4");
  assert.equal(response.headers.get("content-length"), String(payload.length));
  assert.equal(response.headers.get("accept-ranges"), "bytes");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("content-disposition"), "inline");
  assert.equal(response.headers.get("content-range"), null);
  assert.deepEqual(await bodyBytes(response), payload);
});

test("a closed range answers 206 with the exact slice", async (t) => {
  const { handler, minted, payload } = mintedMedia(t);
  const response = await handler(mediaRequest(minted.url, { headers: { range: "bytes=4-9" } }));

  assert.equal(response.status, 206);
  assert.equal(response.headers.get("content-range"), `bytes 4-9/${payload.length}`);
  assert.equal(response.headers.get("content-length"), "6");
  assert.deepEqual(await bodyBytes(response), payload.subarray(4, 10));
});

test("open-ended and suffix ranges answer 206", async (t) => {
  const { handler, minted, payload } = mintedMedia(t);
  const size = payload.length;
  const openEnded = await handler(mediaRequest(minted.url, { headers: { range: `bytes=${size - 6}-` } }));
  assert.equal(openEnded.status, 206);
  assert.equal(openEnded.headers.get("content-range"), `bytes ${size - 6}-${size - 1}/${size}`);
  assert.deepEqual(await bodyBytes(openEnded), payload.subarray(size - 6));

  const suffix = await handler(mediaRequest(minted.url, { headers: { range: "bytes=-6" } }));
  assert.equal(suffix.status, 206);
  assert.equal(suffix.headers.get("content-range"), `bytes ${size - 6}-${size - 1}/${size}`);
  assert.deepEqual(await bodyBytes(suffix), payload.subarray(size - 6));
});

test("a validated descriptor mints a token that streams the cached bytes", async (t) => {
  // The IPC-chain tests below stub the validator and the token store; this
  // test runs the real descriptor re-check, the real token store, and the real
  // handler end to end over a synthetic cache tree.
  const { account, file, payload, descriptor } = makeVideo(t);
  const validated = validateWechatVideoDescriptor(descriptor, account);
  assert.equal(validated.filePath, fs.realpathSync(file));

  const tokens = createWechatMediaTokens();
  const handler = createWechatMediaProtocol({ tokens, generation: () => 1 });
  const minted = tokens.mint({ ...validated, generation: 1 });

  const full = await handler(mediaRequest(minted.url));
  assert.equal(full.status, 200);
  assert.deepEqual(await bodyBytes(full), payload);

  const slice = payload.subarray(3, 11);
  const partial = await handler(mediaRequest(minted.url, {
    headers: { range: `bytes=3-${3 + slice.length - 1}` },
  }));
  assert.equal(partial.status, 206);
  assert.equal(partial.headers.get("content-range"), `bytes 3-10/${payload.length}`);
  assert.deepEqual(await bodyBytes(partial), slice);
});

test("HEAD answers the GET headers without a body", async (t) => {
  const { handler, minted, payload } = mintedMedia(t);
  const response = await handler(mediaRequest(minted.url, { method: "HEAD" }));

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "video/mp4");
  assert.equal(response.headers.get("content-length"), String(payload.length));
  assert.equal(response.headers.get("accept-ranges"), "bytes");
  assert.equal((await bodyBytes(response)).length, 0);
});

test("an unsatisfiable range answers 416 without a path", async (t) => {
  const { handler, minted, payload, base } = mintedMedia(t);
  const response = await handler(mediaRequest(minted.url, { headers: { range: `bytes=${payload.length}-` } }));

  assert.equal(response.status, 416);
  assert.equal(response.headers.get("content-range"), `bytes */${payload.length}`);
  const body = await response.text();
  assert.ok(!body.includes(base) && !body.includes(".mp4"), "the 416 body discloses no path");
});

test("HEAD on an unsatisfiable range answers 416 with no body", async (t) => {
  const { handler, minted, payload } = mintedMedia(t);
  const response = await handler(mediaRequest(minted.url, {
    method: "HEAD",
    headers: { range: `bytes=${payload.length}-` },
  }));

  assert.equal(response.status, 416);
  assert.equal(response.headers.get("content-range"), `bytes */${payload.length}`);
  assert.equal((await bodyBytes(response)).length, 0, "a HEAD 416 carries no text body");
});

test("an unsupported range answers 200 with the full body", async (t) => {
  const { handler, minted, payload } = mintedMedia(t);
  for (const range of ["bytes=abc", "items=0-1", "bytes=5-3", "bytes=-0"]) {
    const response = await handler(mediaRequest(minted.url, { headers: { range } }));
    assert.equal(response.status, 200, range);
    assert.deepEqual(await bodyBytes(response), payload, range);
  }
});

test("a multi-range header is served whole instead of partially", async (t) => {
  const { handler, minted, payload } = mintedMedia(t);
  // Multipart ranges are not implemented. Answering 206 for one slice of a
  // `bytes=0-1,5-6` request would silently mis-serve the player.
  const response = await handler(mediaRequest(minted.url, { headers: { range: "bytes=0-1,5-6" } }));

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-range"), null);
  assert.equal(response.headers.get("content-length"), String(payload.length));
  assert.deepEqual(await bodyBytes(response), payload);
});

test("a non-media URL shape is refused without disclosing anything", async (t) => {
  const { handler, minted, base } = mintedMedia(t);
  const cases = [
    ["GET", "https://example.invalid/video"],
    ["GET", `${minted.url}/extra`],
    ["GET", `${minted.url}?download=1`],
    ["GET", `${WECHAT_MEDIA_SCHEME}://${"z".repeat(32)}`],
    ["GET", `${WECHAT_MEDIA_SCHEME}://${"a".repeat(31)}`],
  ];
  for (const [method, url] of cases) {
    const response = await handler(mediaRequest(url, { method }));
    assert.equal(response.status, 404, url);
    const body = await response.text();
    assert.ok(!body.includes(base) && !body.includes(MD5), "no path or token echo");
  }

  const post = await handler(mediaRequest(minted.url, { method: "POST" }));
  assert.equal(post.status, 403);
  assert.equal(post.headers.get("allow"), "GET, HEAD");
});

test("unknown, cleared, expired, and stale-generation tokens answer 404", async (t) => {
  const { file } = mintedMedia(t);
  const stat = fs.statSync(file);

  const unknown = createWechatMediaProtocol({
    tokens: createWechatMediaTokens(),
    generation: () => 1,
  });
  assert.equal(
    (await unknown(mediaRequest(`${WECHAT_MEDIA_SCHEME}://${"f".repeat(32)}`))).status,
    404,
  );

  // Expiry: the store's clock is controllable, exactly as the token tests do.
  let clock = 0;
  const expiringStore = createWechatMediaTokens({ now: () => clock });
  const expiringHandler = createWechatMediaProtocol({ tokens: expiringStore, generation: () => 1 });
  const expiring = expiringStore.mint({
    filePath: file,
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    generation: 1,
  });
  assert.equal((await expiringHandler(mediaRequest(expiring.url))).status, 200);
  clock = 30 * 60 * 1000;
  assert.equal((await expiringHandler(mediaRequest(expiring.url))).status, 404);

  // A promoted generation invalidates every token minted before it.
  const staleStore = createWechatMediaTokens();
  const stale = staleStore.mint({
    filePath: file,
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    generation: 1,
  });
  const promoted = createWechatMediaProtocol({ tokens: staleStore, generation: () => 2 });
  assert.equal((await promoted(mediaRequest(stale.url))).status, 404);

  const clearedStore = createWechatMediaTokens();
  const cleared = clearedStore.mint({
    filePath: file,
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    generation: 1,
  });
  clearedStore.clear();
  const clearedHandler = createWechatMediaProtocol({ tokens: clearedStore, generation: () => 1 });
  assert.equal((await clearedHandler(mediaRequest(cleared.url))).status, 404);
});

test("a file changed after mint is refused per request", async (t) => {
  const { handler, minted, file, base } = mintedMedia(t);

  const before = await handler(mediaRequest(minted.url));
  assert.equal(before.status, 200);
  await bodyBytes(before);

  fs.appendFileSync(file, "tampered");
  const grown = await handler(mediaRequest(minted.url));
  assert.equal(grown.status, 404);
  assert.ok(!(await grown.text()).includes(base));

  fs.rmSync(file);
  assert.equal((await handler(mediaRequest(minted.url))).status, 404);

  fs.mkdirSync(file);
  assert.equal((await handler(mediaRequest(minted.url))).status, 404, "a directory is never streamed");
});

test("an mtime change after mint is refused", async (t) => {
  const { handler, minted, file } = mintedMedia(t);
  const stat = fs.statSync(file);
  const earlier = new Date(stat.mtimeMs - 10_000);
  fs.utimesSync(file, earlier, earlier);

  const response = await handler(mediaRequest(minted.url));
  assert.equal(response.status, 404);
});

test("HEAD on a file changed after mint is refused without streaming", async (t) => {
  const { handler, minted, file, payload } = mintedMedia(t);
  fs.appendFileSync(file, "tampered");

  const response = await handler(mediaRequest(minted.url, { method: "HEAD" }));

  assert.equal(response.status, 404, "a changed file never advertises itself as playable");
  assert.equal(response.headers.get("content-length"), null, "no file length is advertised");
  const body = await bodyBytes(response);
  assert.equal(body.includes(payload), false, "no cached video bytes are streamed");
});

test("a path replaced by a symlink after mint is refused", async (t) => {
  const { handler, minted, file, base } = mintedMedia(t);
  const outside = path.join(base, "outside.mp4");
  fs.writeFileSync(outside, PAYLOAD);
  // Same size and an identical mtime: only the realpath re-check can tell the
  // swapped-in file apart from the one Main validated.
  const stat = fs.statSync(file);
  fs.utimesSync(outside, stat.atime, stat.mtime);
  fs.rmSync(file);
  try {
    fs.symlinkSync(outside, file, "file");
  } catch (error) {
    if (error?.code === "EPERM" || error?.code === "EACCES") {
      t.skip("symlink creation requires privileges on this host");
      return;
    }
    throw error;
  }

  const response = await handler(mediaRequest(minted.url));
  assert.equal(response.status, 404);
  assert.ok(!(await response.text()).includes(base));
});

test("a non-canonical minted path is refused without symlink privileges", async (t) => {
  const { videoDir, file } = makeVideo(t);
  const tokens = createWechatMediaTokens();
  const handler = createWechatMediaProtocol({ tokens, generation: () => 1 });
  const canonical = fs.realpathSync(file);
  const stat = fs.statSync(canonical);
  // The same file spelled through `..` (string concatenation, because
  // path.join would normalize it back to the canonical path). Size and mtime
  // match, so only the handler's `realpathSync(filePath) === filePath`
  // re-check can reject this entry.
  const nonCanonical =
    `${videoDir}${path.sep}..${path.sep}${path.basename(videoDir)}${path.sep}${path.basename(file)}`;
  assert.notEqual(nonCanonical, canonical);
  assert.equal(fs.realpathSync(nonCanonical), canonical, "the spelling still points at the minted file");

  const minted = tokens.mint({
    filePath: nonCanonical,
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    generation: 1,
  });
  const response = await handler(mediaRequest(minted.url));
  assert.equal(response.status, 404);
  assert.ok(!(await response.text()).includes(path.basename(file)));
});

// ---------------------------------------------------------------------------
// Registration and CSP wiring
// ---------------------------------------------------------------------------

test("the scheme is privileged for streaming only", () => {
  assert.deepEqual(WECHAT_MEDIA_SCHEME_PRIVILEGES, {
    scheme: "pi-wechat-media",
    privileges: { standard: true, secure: true, stream: true },
  });
});

test("the main window CSP admits exactly the media scheme", () => {
  const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const csp = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html)?.[1];
  assert.ok(csp);
  const directives = csp.split(";").map((part) => part.trim()).filter(Boolean);
  const mediaSrc = directives.find((directive) => directive.startsWith("media-src"));
  assert.ok(mediaSrc, "media-src exists");
  assert.ok(mediaSrc.split(/\s+/).includes("pi-wechat-media:"), "media-src admits the scheme");
  assert.deepEqual(
    directives.filter((directive) => directive.includes("pi-wechat-media")),
    [mediaSrc],
    "no other directive widens for the media scheme",
  );
});

test("the handler is installed after ready with the live generation", async () => {
  const startup = await readMainModule("bootstrap/startup.ts");
  const install = startup.indexOf("installWechatMediaProtocol(");
  assert.ok(install > 0, "the handler is installed");
  assert.ok(install > startup.indexOf("app.whenReady()"), "installation happens after ready");
  assert.match(startup, /tokens:\s*wechatMediaTokens/);
  assert.match(startup, /generation:\s*\(\)\s*=>\s*wechatServiceSupervisor\.generation/);

  const service = await readMainModule("wechat-service.ts");
  assert.match(service, /callWechatService\("media\.video", params, 60000\)/);
});

// ---------------------------------------------------------------------------
// IPC wiring (transpiled with dependency stubs, as wechat-connection.test.mjs)
// ---------------------------------------------------------------------------

function loadWechatIpc(overrides) {
  const file = fileURLToPath(new URL("../electron/main/ipc/wechat-ipc.ts", import.meta.url));
  const { outputText } = ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    fileName: file,
  });
  const dependencies = {
    "@pi-desktop/shared": { IPC },
    "../wechat-service": {
      wechatSessionsList: async () => ({}),
      wechatMessagesList: async () => ({}),
      wechatMessagesSearch: async () => ({}),
      wechatScopeStatus: async () => ({}),
      wechatKeyStatus: async () => ({}),
      wechatMediaGet: async () => ({}),
      wechatMediaVideo: overrides.wechatMediaVideo,
      wechatServiceSupervisor: {
        get generation() {
          return typeof overrides.generation === "function"
            ? overrides.generation()
            : overrides.generation;
        },
      },
    },
    "../wechat-media-protocol": {
      clearWechatMediaTokens: overrides.clearWechatMediaTokens,
      readVideoPosterDataUrl: overrides.readVideoPosterDataUrl ?? readVideoPosterDataUrl,
      validateWechatVideoDescriptor: overrides.validateWechatVideoDescriptor,
      wechatMediaTokens: { mint: overrides.mint },
    },
    "../wechat-connection-contract": contract,
  };
  const module = { exports: {} };
  new Function("require", "exports", "module", outputText)(
    (id) => {
      if (id in dependencies) return dependencies[id];
      throw new Error(`unexpected dependency: ${id}`);
    },
    module.exports,
    module,
  );
  return module.exports;
}

function registerIpc(module, controller, requireAdmin = async () => undefined) {
  const handlers = new Map();
  const order = [];
  const registrar = {
    handle: (channel, handler) => handlers.set(channel, handler),
    handleWithEvent: (channel, handler) => handlers.set(channel, handler),
    assertMainWindowSender: (event) => {
      order.push("assert");
      if (event?.sender?.id !== 1) {
        throw Object.assign(new Error("not the main window"), { errorCode: "PERMISSION_DENIED" });
      }
    },
  };
  module.registerWechatIpc({
    registrar,
    getMainWindow: () => ({ isDestroyed: () => false }),
    controller,
    requireAdmin,
  });
  return { handlers, order };
}

test("media.video mints a token only for a validated descriptor", async () => {
  const descriptor = {
    kind: "video",
    accountRoot: String.raw`C:\synthetic-account`,
    relativePath: `msg/video/2026-01/${MD5}.mp4`,
    mime: "video/mp4",
    bytes: 9,
    mtimeMs: 1000,
  };
  const validatedInput = [];
  const mintedInput = [];
  const serviceCalls = [];
  const module = loadWechatIpc({
    wechatMediaVideo: async (params) => {
      serviceCalls.push(params);
      return descriptor;
    },
    validateWechatVideoDescriptor: (value, dataRoot) => {
      validatedInput.push([value, dataRoot]);
      return { filePath: String.raw`C:\synthetic-account\msg\video\x.mp4`, size: 9, mtimeMs: 1000 };
    },
    mint: (input) => {
      mintedInput.push(input);
      return { url: `${WECHAT_MEDIA_SCHEME}://${"a".repeat(32)}`, expiresAt: 1234 };
    },
    generation: 7,
    clearWechatMediaTokens: () => {},
  });
  const { handlers, order } = registerIpc(module, {
    get: async () => ({
      state: "connected",
      configured: true,
      platformSupported: true,
      dataRoot: String.raw`C:\synthetic-account`,
    }),
  });

  const handler = handlers.get(IPC.invoke.wechatMediaVideo);
  assert.equal(typeof handler, "function");
  const result = await handler({ sender: { id: 1 } }, { mediaId: "srv:1" });

  assert.deepEqual(order, ["assert"]);
  assert.deepEqual(serviceCalls, [{ mediaId: "srv:1" }]);
  assert.deepEqual(validatedInput, [[descriptor, String.raw`C:\synthetic-account`]]);
  assert.deepEqual(mintedInput, [{
    filePath: String.raw`C:\synthetic-account\msg\video\x.mp4`,
    size: 9,
    mtimeMs: 1000,
    generation: 7,
  }]);
  assert.deepEqual(result, {
    kind: "video",
    mime: "video/mp4",
    bytes: 9,
    expiresAt: 1234,
    url: `${WECHAT_MEDIA_SCHEME}://${"a".repeat(32)}`,
  });
  // The renderer receives the typed result only: no descriptor fields leak.
  assert.deepEqual(Object.keys(result).sort(), ["bytes", "expiresAt", "kind", "mime", "url"]);
});

test("the optional poster crosses only in its bounded data-URL shape", () => {
  const poster = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";
  assert.equal(readVideoPosterDataUrl({ poster: { dataUrl: poster } }), poster);
  assert.equal(
    readVideoPosterDataUrl({ poster: { dataUrl: "data:image/png;base64,iVBORw0KGgo=" } }),
    "data:image/png;base64,iVBORw0KGgo=",
  );
  assert.equal(readVideoPosterDataUrl({ poster: { dataUrl: "https://example.test/x.jpg" } }), undefined);
  assert.equal(readVideoPosterDataUrl({ poster: { dataUrl: "data:image/svg+xml;base64,PHN2Zz4=" } }), undefined);
  assert.equal(
    readVideoPosterDataUrl({ poster: { dataUrl: `data:image/jpeg;base64,${"A".repeat(700_001)}` } }),
    undefined,
    "an oversized poster is dropped",
  );
  assert.equal(readVideoPosterDataUrl({ poster: { dataUrl: 42 } }), undefined);
  assert.equal(readVideoPosterDataUrl({ poster: null }), undefined);
  assert.equal(readVideoPosterDataUrl({}), undefined);
});

test("a descriptor poster reaches the typed result; a foreign one is dropped", async () => {
  const descriptor = (poster) => ({
    kind: "video",
    accountRoot: String.raw`C:\synthetic-account`,
    relativePath: `msg/video/2026-01/${MD5}.mp4`,
    mime: "video/mp4",
    bytes: 9,
    mtimeMs: 1000,
    ...(poster === undefined ? {} : { poster: { dataUrl: poster } }),
  });
  const module = loadWechatIpc({
    wechatMediaVideo: async () => descriptor("data:image/jpeg;base64,/9j/4AAQSkZJRg=="),
    validateWechatVideoDescriptor: () => ({ filePath: "C:\synthetic\video.mp4", size: 9, mtimeMs: 1000 }),
    mint: () => ({ url: `${WECHAT_MEDIA_SCHEME}://${"a".repeat(32)}`, expiresAt: 1234 }),
    generation: 7,
    clearWechatMediaTokens: () => {},
  });
  const handlers = registerIpc(module, {
    get: async () => ({
      state: "connected",
      configured: true,
      platformSupported: true,
      dataRoot: String.raw`C:\synthetic-account`,
    }),
  }).handlers;
  const result = await handlers.get(IPC.invoke.wechatMediaVideo)(
    { sender: { id: 1 } },
    { mediaId: "srv:1" },
  );
  assert.equal(result.posterDataUrl, "data:image/jpeg;base64,/9j/4AAQSkZJRg==");

  const foreign = loadWechatIpc({
    wechatMediaVideo: async () => descriptor("https://example.test/x.jpg"),
    validateWechatVideoDescriptor: () => ({ filePath: "C:\synthetic\video.mp4", size: 9, mtimeMs: 1000 }),
    mint: () => ({ url: `${WECHAT_MEDIA_SCHEME}://${"a".repeat(32)}`, expiresAt: 1234 }),
    generation: 7,
    clearWechatMediaTokens: () => {},
  });
  const foreignHandlers = registerIpc(foreign, {
    get: async () => ({
      state: "connected",
      configured: true,
      platformSupported: true,
      dataRoot: String.raw`C:\synthetic-account`,
    }),
  }).handlers;
  const dropped = await foreignHandlers.get(IPC.invoke.wechatMediaVideo)(
    { sender: { id: 1 } },
    { mediaId: "srv:1" },
  );
  assert.equal("posterDataUrl" in dropped, false, "a foreign poster never crosses");
});

test("a connection change during the lookup fails the mint closed", async () => {
  let generation = 5;
  const module = loadWechatIpc({
    wechatMediaVideo: async () => {
      // A connect (or disconnect) lands while the service is answering.
      generation = 6;
      return { kind: "video", accountRoot: "ignored", relativePath: "ignored", bytes: 9, mtimeMs: 1 };
    },
    validateWechatVideoDescriptor: () => ({ filePath: "C:\\synthetic\\video.mp4", size: 9, mtimeMs: 1 }),
    mint: () => assert.fail("a cross-connection descriptor must never mint"),
    generation: () => generation,
    clearWechatMediaTokens: () => {},
  });
  const { handlers } = registerIpc(module, {
    get: async () => ({
      state: "connected",
      configured: true,
      platformSupported: true,
      dataRoot: String.raw`C:\synthetic-account`,
    }),
  });

  await assert.rejects(
    handlers.get(IPC.invoke.wechatMediaVideo)({ sender: { id: 1 } }, { mediaId: "srv:1" }),
    (error) => {
      assert.equal(error?.errorCode, "WECHAT_RESTARTING");
      assert.equal(String(error?.message).includes("synthetic"), false);
      return true;
    },
  );
});

test("media.video fails closed without a stored root, without minting", async () => {
  let minted = 0;
  let serviceCalls = 0;
  const module = loadWechatIpc({
    wechatMediaVideo: async () => {
      serviceCalls += 1;
      return {};
    },
    validateWechatVideoDescriptor: () => ({ filePath: "", size: 0, mtimeMs: 0 }),
    mint: () => {
      minted += 1;
      return { url: "", expiresAt: 0 };
    },
    generation: 1,
    clearWechatMediaTokens: () => {},
  });
  const { handlers } = registerIpc(module, {
    get: async () => ({ state: "disconnected", configured: false, platformSupported: true }),
  });

  await assert.rejects(
    handlers.get(IPC.invoke.wechatMediaVideo)({ sender: { id: 1 } }, { mediaId: "srv:1" }),
    (error) => {
      assert.equal(error?.errorCode, "WECHAT_NOT_CONNECTED");
      assert.equal(String(error?.message).includes("synthetic"), false);
      return true;
    },
  );
  assert.equal(serviceCalls, 0);
  assert.equal(minted, 0);
  await assert.rejects(
    handlers.get(IPC.invoke.wechatMediaVideo)({ sender: { id: 2 } }, { mediaId: "srv:1" }),
    (error) => error?.errorCode === "PERMISSION_DENIED",
  );
});

test("media.video maps service and validation failures to stable codes", async () => {
  for (const [thrown, expected] of [
    [Object.assign(new Error("media id not found"), { code: "NOT_FOUND" }), "WECHAT_MEDIA_UNAVAILABLE"],
    [Object.assign(new Error("C:\\secret\\video.mp4 missing"), { code: "WECHAT_MEDIA_UNAVAILABLE" }), "WECHAT_MEDIA_UNAVAILABLE"],
    [Object.assign(new Error("not connected"), { code: "WECHAT_NOT_CONNECTED" }), "WECHAT_NOT_CONNECTED"],
    [new Error("service crashed: C:\\secret\\video.mp4"), "WECHAT_MEDIA_UNAVAILABLE"],
  ]) {
    const module = loadWechatIpc({
      wechatMediaVideo: async () => {
        throw thrown;
      },
      validateWechatVideoDescriptor: () => ({ filePath: "", size: 0, mtimeMs: 0 }),
      mint: () => assert.fail("must not mint on a failed lookup"),
      generation: 1,
      clearWechatMediaTokens: () => {},
    });
    const { handlers } = registerIpc(module, {
      get: async () => ({
        state: "connected",
        configured: true,
        platformSupported: true,
        dataRoot: String.raw`C:\synthetic-account`,
      }),
    });
    await assert.rejects(
      handlers.get(IPC.invoke.wechatMediaVideo)({ sender: { id: 1 } }, { mediaId: "srv:1" }),
      (error) => {
        assert.equal(error?.errorCode, expected);
        assert.equal(String(error?.message).includes("secret"), false, "details never reach the renderer");
        return true;
      },
    );
  }

  const rejecting = loadWechatIpc({
    wechatMediaVideo: async () => ({ kind: "video" }),
    validateWechatVideoDescriptor: () => {
      throw Object.assign(new Error("video descriptor path escapes the cache"), {
        code: "WECHAT_PERMISSION_DENIED",
      });
    },
    mint: () => assert.fail("must not mint an invalid descriptor"),
    generation: 1,
    clearWechatMediaTokens: () => {},
  });
  const { handlers } = registerIpc(rejecting, {
    get: async () => ({
      state: "connected",
      configured: true,
      platformSupported: true,
      dataRoot: String.raw`C:\synthetic-account`,
    }),
  });
  await assert.rejects(
    handlers.get(IPC.invoke.wechatMediaVideo)({ sender: { id: 1 } }, { mediaId: "srv:1" }),
    (error) => error?.errorCode === "WECHAT_PERMISSION_DENIED",
  );
});

test("connect and disconnect clear every outstanding token even on failure", async () => {
  let cleared = 0;
  const module = loadWechatIpc({
    wechatMediaVideo: async () => ({}),
    validateWechatVideoDescriptor: () => ({ filePath: "", size: 0, mtimeMs: 0 }),
    mint: () => ({ url: "", expiresAt: 0 }),
    generation: 1,
    clearWechatMediaTokens: () => {
      cleared += 1;
    },
  });
  const { handlers } = registerIpc(module, {
    get: async () => ({ configured: false, platformSupported: true }),
    connect: async () => {
      throw new Error("connect failed");
    },
    disconnect: async () => ({ state: "disconnected" }),
  });

  await assert.rejects(
    handlers.get(IPC.invoke.wechatConnectionConnect)({ sender: { id: 1 } }),
    /connect failed/,
  );
  assert.equal(cleared, 1, "a failed connect still invalidates old URLs");

  await handlers.get(IPC.invoke.wechatConnectionDisconnect)({ sender: { id: 1 } });
  assert.equal(cleared, 2, "disconnect invalidates every URL");
});

test("connection and key channels require an unlocked administrator", async () => {
  const calls = [];
  const gate = async () => {
    throw Object.assign(new Error("administrator locked"), {
      errorCode: "WECHAT_AUTH_REQUIRED",
    });
  };
  const controller = {
    get: async () => {
      calls.push("get");
      return { state: "disconnected" };
    },
    status: async () => {
      calls.push("status");
      return { state: "disconnected" };
    },
    listRoots: async () => {
      calls.push("listRoots");
      return { roots: [] };
    },
    connect: async () => {
      calls.push("connect");
      return {};
    },
  };
  const module = loadWechatIpc({
    wechatMediaVideo: async () => ({}),
    validateWechatVideoDescriptor: () => ({ filePath: "x.mp4", size: 1, mtimeMs: 1 }),
    mint: () => ({ url: `${WECHAT_MEDIA_SCHEME}://${"a".repeat(32)}`, expiresAt: 1 }),
    generation: 1,
    clearWechatMediaTokens: () => {},
  });
  const { handlers } = registerIpc(module, controller, gate);
  const event = { sender: { id: 1 } };

  for (const channel of [
    IPC.invoke.wechatConnectionListRoots,
    IPC.invoke.wechatConnectionConnect,
  ]) {
    await assert.rejects(
      handlers.get(channel)(event),
      (error) => error.errorCode === "WECHAT_AUTH_REQUIRED",
    );
  }
  assert.equal(calls.includes("listRoots"), false);
  assert.equal(calls.includes("connect"), false, "the controller never runs behind a locked gate");

  // Read-only status and the data channels stay available to the operator.
  const status = await handlers.get(IPC.invoke.wechatConnectionStatus)(event);
  assert.deepEqual(status, { state: "disconnected" });
  const messages = await handlers.get(IPC.invoke.wechatMessagesList)(event, {});
  assert.deepEqual(messages, {});
});

