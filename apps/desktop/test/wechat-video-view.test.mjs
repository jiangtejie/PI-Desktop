/**
 * Video row presentation, and the video container's wiring.
 *
 * The view is the SSR seam: it renders one `MediaState<WechatVideoResult>`
 * snapshot plus the playback flag for one video row, so idle, loading, ready,
 * unsupported, failed, and playback-failed frames are rendered through Vite's
 * SSR graph with synthetic payloads. A ready frame renders only payloads that
 * pass the kind/MIME/token-URL renderability gate; a wrong kind, a
 * non-`video/mp4` MIME, or a URL that is not exactly
 * `pi-wechat-media://<32 lowercase hex>` (an `https:`/`file:`/`data:` URL, a
 * short token, or a token with a trailing newline) falls back to the stable
 * `WECHAT_MEDIA_UNSUPPORTED` copy without a `src` or an element, and a ready
 * row whose player errored shows the `WECHAT_MEDIA_UNAVAILABLE` frame instead.
 * Server rendering runs no effects and fires no media events, so the
 * container's visibility arming, dispose lifecycle, and playback-failure wiring
 * cannot execute here; the shared hook and the onError/reset/retry path are
 * pinned as source-level wiring expressions in the last two tests instead of a
 * simulated intersection or decode. A real IntersectionObserver replay (and a
 * browser's media decode) remains an Electron-level concern.
 *
 * Only synthetic video descriptors and senders; no account media, tokens,
 * keys, paths, or cached files appear in this test.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { catalogs } from "@pi-desktop/i18n";
import { createServer } from "vite";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

const SENDER = "Li Wei";
const VIDEO_TOKEN = "0123456789abcdef0123456789abcdef";
const VIDEO_URL = `pi-wechat-media://${VIDEO_TOKEN}`;

const IDLE = { phase: "idle", result: null, errorCode: null };
const LOADING = { phase: "loading", result: null, errorCode: null };
const VIDEO_RESULT = {
  kind: "video",
  mime: "video/mp4",
  bytes: 4096,
  expiresAt: Date.UTC(2026, 11, 5, 10, 30),
  url: VIDEO_URL,
};
const READY_VIDEO = { phase: "ready", result: VIDEO_RESULT, errorCode: null };

function errorState(code) {
  return { phase: "error", result: null, errorCode: code };
}

function readyWith(overrides) {
  return { phase: "ready", result: { ...VIDEO_RESULT, ...overrides }, errorCode: null };
}

async function withViewModules(run) {
  const server = await createServer({
    root: ROOT,
    configFile: false,
    logLevel: "silent",
    server: { middlewareMode: true, hmr: false, ws: false },
    esbuild: { jsx: "automatic" },
    appType: "custom",
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  try {
    const { WechatVideoView, isRenderableVideoResult, isRenderableVideoPoster } =
      await server.ssrLoadModule(
        "/src/features/wechat/conversations/WechatVideo.tsx",
      );
    const { formatMediaDuration } = await server.ssrLoadModule(
      "/src/features/wechat/conversations/media-duration.ts",
    );
    const i18n = createInstance();
    await i18n.init({
      lng: "en",
      resources: { en: { translation: catalogs.en } },
      interpolation: { escapeValue: false },
    });
    const render = (props) =>
      renderToStaticMarkup(
        createElement(
          I18nextProvider,
          { i18n },
          createElement(WechatVideoView, {
            onRetry: () => undefined,
            playbackFailed: false,
            durationSec: undefined,
            playing: false,
            onPlay: () => undefined,
            posterFailed: false,
            onPosterError: () => undefined,
            onPlaybackError: () => undefined,
            ...props,
          }),
        ),
      );
    return await run({ render, isRenderableVideoResult, isRenderableVideoPoster, formatMediaDuration });
  } finally {
    await server.close();
  }
}

test("an idle or loading video row shows the video loading copy and no source", async () => {
  await withViewModules(({ render }) => {
    for (const state of [IDLE, LOADING]) {
      const html = render({ sender: SENDER, state });
      assert.match(html, /class="wechat-media-loading" role="status"/);
      assert.match(html, /Loading video…/);
      assert.doesNotMatch(html, /Loading image…|Loading voice…/);
      assert.doesNotMatch(html, /src=/, "an unloaded video must never carry a src");
      assert.doesNotMatch(html, /<video|<audio|<img/);
    }
  });
});

test("a failed video row shows the stable code, the WeChat copy, and Retry without a source", async () => {
  await withViewModules(({ render }) => {
    const html = render({ sender: SENDER, state: errorState("WECHAT_MEDIA_UNAVAILABLE") });
    assert.match(html, /class="wechat-media-error" role="alert" title="WECHAT_MEDIA_UNAVAILABLE"/);
    assert.match(html, /That media item is no longer available\./);
    assert.doesNotMatch(html, /<code>/, "the raw code stays on the tooltip, not the body");
    assert.match(html, /<button[^>]*>Retry<\/button>/);
    assert.doesNotMatch(html, /src=/, "a failed read must never carry a src");
    assert.doesNotMatch(html, /<video/);
  });
});

test("a failure without a code falls back to the stable media-unavailable copy", async () => {
  await withViewModules(({ render }) => {
    const html = render({ sender: SENDER, state: errorState(null) });
    assert.match(html, /title="WECHAT_MEDIA_UNAVAILABLE"/);
    assert.match(html, /That media item is no longer available\./);
    assert.match(html, /<button[^>]*>Retry<\/button>/);
    assert.doesNotMatch(html, /src=/);
  });
});

test("a ready video renders a controlled player with the token URL and a sender label", async () => {
  await withViewModules(({ render }) => {
    const html = render({ sender: SENDER, state: READY_VIDEO });
    const video = html.match(/<video([^>]*)>([\s\S]*?)<\/video>/);
    assert.ok(video, "a ready video renders a <video>");
    const attrs = video[1];
    assert.match(attrs, /class="wechat-media-video"/);
    assert.match(attrs, new RegExp(`src="${VIDEO_URL}"`));
    assert.match(attrs, /controls=""/);
    assert.match(attrs, /preload="metadata"/);
    assert.match(attrs, /aria-label="Video from Li Wei"/);
    assert.doesNotMatch(attrs, /autoplay/, "a video row never autoplays");
    assert.doesNotMatch(html, /wechat-media-loading/);
    assert.doesNotMatch(html, /wechat-media-error/);
    assert.doesNotMatch(html, /<audio|<img/);
  });
});

test("a ready payload outside the token contract shows the unsupported fallback", async () => {
  await withViewModules(({ render, isRenderableVideoResult }) => {
    const unsafeStates = [
      { case: "https URL", state: readyWith({ url: "https://media.invalid/synthetic.mp4" }) },
      { case: "file URL", state: readyWith({ url: "file:///tmp/synthetic.mp4" }) },
      { case: "data URL", state: readyWith({ url: "data:video/mp4;base64,AAECAwQ=" }) },
      { case: "short token", state: readyWith({ url: "pi-wechat-media://abc123" }) },
      {
        case: "trailing newline",
        state: readyWith({ url: `${VIDEO_URL}\n` }),
      },
      {
        case: "uppercase token",
        state: readyWith({ url: "pi-wechat-media://0123456789ABCDEF0123456789ABCDEF" }),
      },
      { case: "non-video mime", state: readyWith({ mime: "video/webm" }) },
      { case: "foreign kind", state: readyWith({ kind: "image" }) },
    ];
    for (const { case: name, state } of unsafeStates) {
      assert.equal(isRenderableVideoResult(state.result), false, name);
      const html = render({ sender: SENDER, state });
      assert.match(html, /class="wechat-media-error" role="alert" title="WECHAT_MEDIA_UNSUPPORTED"/, name);
      assert.doesNotMatch(html, /<code>/, name);
      assert.match(
        html,
        /This media type is not supported and is not delivered\./,
        name,
      );
      assert.match(html, /<button[^>]*>Retry<\/button>/, name);
      assert.doesNotMatch(html, /src=/, `${name} must never carry a src`);
      assert.doesNotMatch(html, /<video|<audio|<img/, name);
    }

    assert.equal(isRenderableVideoResult(VIDEO_RESULT), true);
    const valid = render({ sender: SENDER, state: READY_VIDEO });
    assert.match(valid, /<video[^>]*src="/, "a valid token payload still renders");
    assert.doesNotMatch(valid, /wechat-media-error/);
  });
});

test("a ready row whose player failed shows the unavailable frame with Retry and no source", async () => {
  await withViewModules(({ render }) => {
    const html = render({ sender: SENDER, state: READY_VIDEO, playbackFailed: true });
    assert.match(html, /class="wechat-media-error" role="alert" title="WECHAT_MEDIA_UNAVAILABLE"/);
    assert.match(html, /That media item is no longer available\./);
    assert.match(html, /<button[^>]*>Retry<\/button>/);
    assert.doesNotMatch(html, /src=/, "a failed playback must not keep the stale source");
    assert.doesNotMatch(html, /<video/, "the dead player is replaced, not left on screen");
    assert.doesNotMatch(html, /pi-wechat-media:/, "the stale token URL never reaches the DOM");

    // The same ready snapshot without the playback failure still plays: the
    // flag, not the payload, decides the frame.
    const playing = render({ sender: SENDER, state: READY_VIDEO, playbackFailed: false });
    assert.match(playing, /<video[^>]*src="/);
    assert.doesNotMatch(playing, /wechat-media-error/);
  });
});

test("sender text is React-escaped, never an HTML injection path", async () => {
  await withViewModules(({ render }) => {
    const hostile = 'Li <b>Wei</b> & "co"';
    const html = render({ sender: hostile, state: READY_VIDEO });
    assert.match(
      html,
      /aria-label="Video from Li &lt;b&gt;Wei&lt;\/b&gt; &amp; &quot;co&quot;"/,
    );
    assert.doesNotMatch(html, /<b>Wei<\/b>/);
  });
});

test("the shared hook wires visibility arming, start-after-armed, the queue, and dispose", async () => {
  // No DOM or IntersectionObserver harness exists in this SSR test, so this
  // pins the wiring expressions, not a simulated intersection: the shared
  // armed-media hook owns one generic controller per media id behind the
  // shared bounded queue, arming above the fold or immediately when the
  // observer API is missing, `start` only after arming, and a cleanup that
  // disposes the controller. The video row itself only maps its media id onto
  // the typed video query and hands the hook's snapshot and retry to the view.
  const hookSource = await readFile(
    new URL("../src/features/wechat/conversations/use-armed-media.ts", import.meta.url),
    "utf8",
  );
  assert.match(
    hookSource,
    /createMediaController<T>\(\s*mediaId,\s*load,\s*wechatMediaRequestQueue,?\s*\)/,
    "the hook hands the generic controller the shared bounded queue",
  );
  assert.match(hookSource, /new IntersectionObserver\(/);
  assert.match(hookSource, /rootMargin: "200px"/);
  assert.match(hookSource, /typeof IntersectionObserver === "undefined"[\s\S]*?setArmed\(true\)/);
  assert.match(hookSource, /if \(armed\) controller\.start\(\)/);
  assert.match(hookSource, /controller\.dispose\(\)/);
  assert.match(hookSource, /retry: controller\.retry/);

  const viewSource = await readFile(
    new URL("../src/features/wechat/conversations/WechatVideo.tsx", import.meta.url),
    "utf8",
  );
  assert.match(
    viewSource,
    /useArmedMedia\(mediaId, loadVideoMedia\)/,
    "the row reads through the shared armed-media hook",
  );
  assert.match(
    viewSource,
    /wechatDataApi\.video\(\{ mediaId \}\)/,
    "the loader maps the media id onto the typed video query",
  );
});

test("the video row turns a player error into Retry and clears it when the source changes", async () => {
  // SSR carries no event handlers and cannot fire a media error, so this pins
  // the playback-failure wiring at the source instead: the view hands the
  // player its `onError`, the container flips the playback flag, resets it
  // whenever the result URL changes, and clears it before Retry re-runs the
  // read (a fresh `video` call re-mints the token).
  const source = await readFile(
    new URL("../src/features/wechat/conversations/WechatVideo.tsx", import.meta.url),
    "utf8",
  );
  assert.match(
    source,
    /onError=\{onPlaybackError\}/,
    "the player reports decode and stream failures",
  );
  assert.match(
    source,
    /if \(playbackFailed\) \{\s*return <MediaErrorFrame code="WECHAT_MEDIA_UNAVAILABLE"/,
    "a failed playback renders the stable unavailable frame",
  );
  assert.match(
    source,
    /onPlaybackError=\{\(\) => setPlaybackFailed\(true\)\}/,
    "the container records the playback failure",
  );
  assert.match(
    source,
    /const resultUrl =[\s\S]*?state\.result\.url/,
    "the result URL is what identifies one source",
  );
  assert.match(
    source,
    /useEffect\(\(\) => \{\s*setPlaybackFailed\(false\);\s*setPlaying\(false\);\s*setPosterFailed\(false\);\s*\}, \[resultUrl\]\)/,
    "a changed source clears the stale playback failure, poster tap, and poster error",
  );
  assert.match(
    source,
    /setPlaybackFailed\(false\);\s*retry\(\);/,
    "Retry clears the failure before the read re-mints the token",
  );
});

test("the duration label is a clock and rejects unusable values", async () => {
  await withViewModules(({ formatMediaDuration }) => {
    assert.equal(formatMediaDuration(undefined), null);
    assert.equal(formatMediaDuration(0), null);
    assert.equal(formatMediaDuration(-3), null);
    assert.equal(formatMediaDuration(Number.NaN), null);
    assert.equal(formatMediaDuration(5), "0:05");
    assert.equal(formatMediaDuration(75), "1:15");
    assert.equal(formatMediaDuration(3599), "59:59");
    assert.equal(formatMediaDuration(3600), "1:00:00");
    assert.equal(formatMediaDuration(3661), "1:01:01");
  });
});

test("the poster gate accepts only bounded image data URLs", async () => {
  await withViewModules(({ isRenderableVideoPoster }) => {
    assert.equal(
      isRenderableVideoPoster("data:image/jpeg;base64,/9j/4AAQSkZJRg=="),
      true,
    );
    assert.equal(isRenderableVideoPoster("data:image/png;base64,iVBORw0KGgo="), true);
    assert.equal(isRenderableVideoPoster("https://example.test/x.jpg"), false);
    assert.equal(isRenderableVideoPoster("data:image/svg+xml;base64,PHN2Zz4="), false);
    assert.equal(isRenderableVideoPoster(`data:image/jpeg;base64,${"A".repeat(700_001)}`), false);
    assert.equal(isRenderableVideoPoster(undefined), false);
  });
});

test("a ready video with a cached thumbnail shows a poster frame and duration", async () => {
  await withViewModules(({ render }) => {
    const html = render({
      sender: SENDER,
      state: readyWith({ posterDataUrl: "data:image/jpeg;base64,/9j/4AAQSkZJRg==" }),
      durationSec: 75,
    });
    assert.match(html, /class="wechat-media-poster"/);
    assert.match(html, /src="data:image\/jpeg;base64,\/9j\/4AAQSkZJRg=="/);
    assert.match(html, /class="wechat-media-poster-play"/);
    assert.match(html, /class="wechat-media-duration">1:15</);
    assert.match(html, /aria-label="Play video from Li Wei"/);
    assert.doesNotMatch(html, /<video/, "a poster frame renders no player yet");
  });
});

test("a foreign poster or a failed poster image falls back to the player", async () => {
  await withViewModules(({ render }) => {
    const foreign = render({
      sender: SENDER,
      state: readyWith({ posterDataUrl: "https://example.test/x.jpg" }),
    });
    assert.doesNotMatch(foreign, /wechat-media-poster/);
    assert.match(foreign, /<video/);

    const failed = render({
      sender: SENDER,
      state: readyWith({ posterDataUrl: "data:image/jpeg;base64,/9j/4AAQSkZJRg==" }),
      posterFailed: true,
    });
    assert.doesNotMatch(failed, /wechat-media-poster/);
    assert.match(failed, /<video/);
  });
});

test("starting playback swaps the poster for an autoplaying player", async () => {
  await withViewModules(({ render }) => {
    const html = render({
      sender: SENDER,
      state: readyWith({ posterDataUrl: "data:image/jpeg;base64,/9j/4AAQSkZJRg==" }),
      playing: true,
    });
    assert.doesNotMatch(html, /wechat-media-poster/);
    assert.match(html, /<video[^>]*controls/);
    assert.match(html, /<video[^>]*autoPlay/i);
  });
});

test("the poster wiring arms playback and replaces a broken thumbnail", async () => {
  const source = await readFile(
    new URL("../src/features/wechat/conversations/WechatVideo.tsx", import.meta.url),
    "utf8",
  );
  assert.match(source, /onClick=\{onPlay\}/, "the poster starts playback");
  assert.match(source, /onError=\{onPosterError\}/, "a broken thumbnail is reported");
  assert.match(source, /onPlay=\{\(\) => setPlaying\(true\)\}/);
  assert.match(source, /onPosterError=\{\(\) => setPosterFailed\(true\)\}/);
  assert.match(source, /durationSec=\{message\.videoDurationSec\}/);
});
