/**
 * Media view presentation, and the media container's wiring.
 *
 * The view is the SSR seam: it renders one `WechatMediaState` snapshot for one
 * image or voice row, so idle, loading, ready, and failed frames are rendered
 * through Vite's SSR graph with synthetic payloads. Server rendering runs no
 * effects, so the container's visibility arming and dispose lifecycle cannot
 * execute here; those are pinned as source-level wiring expressions in the
 * last test instead of a simulated intersection. A real IntersectionObserver
 * replay (and a browser's media decode) remains an Electron-level concern.
 *
 * Only synthetic media payloads and senders; no account media, keys, paths, or
 * message bodies appear in this test.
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
const IMAGE_DATA_URL = "data:image/png;base64,iVBORw0KGgo=";
const VOICE_DATA_URL = "data:audio/silk;base64,AAECAwQ=";

const IDLE = { phase: "idle", result: null, errorCode: null };
const LOADING = { phase: "loading", result: null, errorCode: null };
const READY_IMAGE = {
  phase: "ready",
  result: { kind: "image", mime: "image/png", bytes: 16, dataUrl: IMAGE_DATA_URL },
  errorCode: null,
};
const READY_VOICE = {
  phase: "ready",
  result: { kind: "voice", mime: "audio/silk", bytes: 8, dataUrl: VOICE_DATA_URL },
  errorCode: null,
};

function errorState(code) {
  return { phase: "error", result: null, errorCode: code };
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
    const { WechatMediaView } = await server.ssrLoadModule(
      "/src/features/wechat/conversations/WechatMedia.tsx",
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
          createElement(WechatMediaView, { onRetry: () => undefined, ...props }),
        ),
      );
    return await run({ render, WechatMediaView });
  } finally {
    await server.close();
  }
}

test("an idle or loading image row shows the image loading copy and no source", async () => {
  await withViewModules(({ render }) => {
    for (const state of [IDLE, LOADING]) {
      const html = render({ kind: "image", sender: SENDER, state });
      assert.match(html, /class="wechat-media-loading" role="status"/);
      assert.match(html, /Loading image…/);
      assert.doesNotMatch(html, /Loading voice…/);
      assert.doesNotMatch(html, /src=/, "an unloaded image must never carry a src");
      assert.doesNotMatch(html, /<img|<audio/);
    }
  });
});

test("an idle or loading voice row shows the voice loading copy and no source", async () => {
  await withViewModules(({ render }) => {
    for (const state of [IDLE, LOADING]) {
      const html = render({ kind: "voice", sender: SENDER, state });
      assert.match(html, /class="wechat-media-loading" role="status"/);
      assert.match(html, /Loading voice…/);
      assert.doesNotMatch(html, /Loading image…/);
      assert.doesNotMatch(html, /src=/, "an unloaded voice note must never carry a src");
      assert.doesNotMatch(html, /<img|<audio/);
    }
  });
});

test("a ready image renders the decoded payload lazily with a sender alt", async () => {
  await withViewModules(({ render }) => {
    const html = render({ kind: "image", sender: SENDER, state: READY_IMAGE });
    const img = html.match(/<img([^>]*)>/);
    assert.ok(img, "a ready image renders an <img>");
    const attrs = img[1];
    assert.match(attrs, /class="wechat-media-image"/);
    assert.match(attrs, new RegExp(`src="${IMAGE_DATA_URL}"`));
    assert.match(attrs, /alt="Image from Li Wei"/);
    assert.match(attrs, /loading="lazy"/);
    assert.match(attrs, /decoding="async"/);
    assert.doesNotMatch(html, /wechat-media-loading/);
    assert.doesNotMatch(html, /wechat-media-error/);
    assert.doesNotMatch(html, /<audio/);
  });
});

test("a ready voice renders an accessible audio player with the decoded payload", async () => {
  await withViewModules(({ render }) => {
    const html = render({ kind: "voice", sender: SENDER, state: READY_VOICE });
    const audio = html.match(/<audio([^>]*)>/);
    assert.ok(audio, "a ready voice note renders an <audio>");
    const attrs = audio[1];
    assert.match(attrs, /class="wechat-media-voice"/);
    assert.match(attrs, new RegExp(`src="${VOICE_DATA_URL}"`));
    assert.match(attrs, /controls=""/);
    assert.match(attrs, /preload="metadata"/);
    assert.match(attrs, /aria-label="Voice message from Li Wei"/);
    assert.doesNotMatch(html, /wechat-media-loading/);
    assert.doesNotMatch(html, /wechat-media-error/);
    assert.doesNotMatch(html, /<img/);
  });
});

test("a failed row shows the stable code, the WeChat copy, and Retry without a source", async () => {
  await withViewModules(({ render }) => {
    const html = render({
      kind: "image",
      sender: SENDER,
      state: errorState("WECHAT_IMAGE_KEY_REQUIRED"),
    });
    assert.match(html, /class="wechat-media-error" role="alert"/);
    assert.match(html, /<code>WECHAT_IMAGE_KEY_REQUIRED<\/code>/);
    assert.match(html, /Image keys are required for images\. Import image keys and connect again\./);
    assert.match(html, /<button[^>]*>Retry<\/button>/);
    assert.doesNotMatch(html, /src=/, "a failed read must never carry a src");
    assert.doesNotMatch(html, /<img|<audio/);
  });
});

test("a failure without a code falls back to the stable media-unavailable copy", async () => {
  await withViewModules(({ render }) => {
    const html = render({ kind: "voice", sender: SENDER, state: errorState(null) });
    assert.match(html, /<code>WECHAT_MEDIA_UNAVAILABLE<\/code>/);
    assert.match(html, /That media item is no longer available\./);
    assert.match(html, /<button[^>]*>Retry<\/button>/);
    assert.doesNotMatch(html, /src=/);
  });
});

test("sender text is React-escaped, never an HTML injection path", async () => {
  await withViewModules(({ render }) => {
    const hostile = 'Li <b>Wei</b> & "co"';
    const image = render({ kind: "image", sender: hostile, state: READY_IMAGE });
    assert.match(image, /alt="Image from Li &lt;b&gt;Wei&lt;\/b&gt; &amp; &quot;co&quot;"/);
    assert.doesNotMatch(image, /<b>Wei<\/b>/);

    const voice = render({ kind: "voice", sender: hostile, state: READY_VOICE });
    assert.match(
      voice,
      /aria-label="Voice message from Li &lt;b&gt;Wei&lt;\/b&gt; &amp; &quot;co&quot;"/,
    );
    assert.doesNotMatch(voice, /<b>Wei<\/b>/);
  });
});

test("the container wires visibility arming, start-after-armed, and dispose", async () => {
  // No DOM or IntersectionObserver harness exists in this SSR test, so this
  // pins the container's wiring expressions, not a simulated intersection:
  // one controller per media id, arming above the fold or immediately when the
  // observer API is missing, `start` only after arming, and a cleanup that
  // disposes the controller. The catalog copy and the view itself are covered
  // above.
  const source = await readFile(
    new URL("../src/features/wechat/conversations/WechatMedia.tsx", import.meta.url),
    "utf8",
  );
  assert.match(source, /createWechatMediaController\(\s*mediaId,\s*loadWechatMedia,?\s*\)/);
  assert.match(
    source,
    /wechatDataApi\.media\(\{ mediaId \}\)/,
    "the loader maps the media id onto the typed data query",
  );
  assert.match(source, /new IntersectionObserver\(/);
  assert.match(source, /rootMargin: "200px"/);
  assert.match(source, /typeof IntersectionObserver === "undefined"[\s\S]*?setArmed\(true\)/);
  assert.match(source, /if \(armed\) controller\.start\(\)/);
  assert.match(source, /controller\.dispose\(\)/);
  assert.match(source, /onRetry=\{controller\.retry\}/);
});
