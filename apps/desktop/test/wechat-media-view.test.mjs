/**
 * Media view presentation, and the media container's wiring.
 *
 * The view is the SSR seam: it renders one `WechatMediaState` snapshot for one
 * image or voice row, so idle, loading, ready, unsupported, and failed frames
 * are rendered through Vite's SSR graph with synthetic payloads. A ready frame
 * renders only payloads that pass the kind/data-URL/MIME renderability gate;
 * a kind mismatch, a non-data URL, or a foreign MIME falls back to the stable
 * `WECHAT_MEDIA_UNSUPPORTED` copy without a `src`. Server rendering runs no
 * effects, so the container's visibility arming and dispose lifecycle cannot
 * execute here; those are pinned as source-level wiring expressions against
 * the shared armed-media hook and the row's loader in the last test instead of
 * a simulated intersection. The ready image's lightbox and its focus lifecycle
 * run only in the DOM, so the trigger markup is rendered here and the open,
 * modal, Escape, backdrop, and focus-restore wiring is pinned at source level.
 * A real IntersectionObserver replay (and a browser's media decode) remains an
 * Electron-level concern.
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
const VOICE_DATA_URL = "data:audio/wav;base64,AAECAwQ=";

const IDLE = { phase: "idle", result: null, errorCode: null };
const LOADING = { phase: "loading", result: null, errorCode: null };
const IMAGE_RESULT = { kind: "image", mime: "image/png", bytes: 16, dataUrl: IMAGE_DATA_URL };
const VOICE_RESULT = { kind: "voice", mime: "audio/wav", bytes: 8, dataUrl: VOICE_DATA_URL };
const READY_IMAGE = {
  phase: "ready",
  result: IMAGE_RESULT,
  errorCode: null,
};
const THUMB_IMAGE_RESULT = {
  ...IMAGE_RESULT,
  tier: "thumb",
  degradedReason: "ffmpeg-missing",
};
const READY_THUMB_IMAGE = { phase: "ready", result: THUMB_IMAGE_RESULT, errorCode: null };
const READY_HD_IMAGE = {
  phase: "ready",
  result: { ...IMAGE_RESULT, tier: "hd" },
  errorCode: null,
};
const READY_VOICE = {
  phase: "ready",
  result: VOICE_RESULT,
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
    const { WechatImagePreview } = await server.ssrLoadModule(
      "/src/features/wechat/conversations/WechatImage.tsx",
    );
    const i18n = createInstance();
    await i18n.init({
      lng: "en",
      resources: { en: { translation: catalogs.en } },
      interpolation: { escapeValue: false },
    });
    const renderWith = (Component, props) =>
      renderToStaticMarkup(
        createElement(
          I18nextProvider,
          { i18n },
          createElement(Component, props),
        ),
      );
    const render = (props) =>
      renderWith(WechatMediaView, {
        kind: "voice",
        messageId: "message-1",
        onRetry: () => undefined,
        ...props,
      });
    const renderPreview = (props) => renderWith(WechatImagePreview, props);
    return await run({ render, renderPreview, WechatMediaView, WechatImagePreview });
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

test("a ready image renders a lazy thumbnail button with a sender alt", async () => {
  await withViewModules(({ render }) => {
    const html = render({ kind: "image", sender: SENDER, state: READY_IMAGE });
    const trigger = html.match(/<button([^>]*)>/);
    assert.ok(trigger, "a ready image renders a preview trigger");
    assert.match(trigger[1], /type="button"/);
    assert.match(trigger[1], /class="wechat-media-image-button"/);
    assert.match(trigger[1], /aria-label="Image from Li Wei"/);
    const img = html.match(/<img([^>]*)>/);
    assert.ok(img, "a ready image renders an <img>");
    const attrs = img[1];
    assert.match(attrs, /class="wechat-media-image"/);
    assert.match(attrs, new RegExp(`src="${IMAGE_DATA_URL}"`));
    assert.match(attrs, /alt="Image from Li Wei"/);
    assert.match(attrs, /loading="lazy"/);
    assert.match(attrs, /decoding="async"/);
    assert.doesNotMatch(
      html,
      /wechat-image-preview/,
      "the lightbox stays unmounted until the thumbnail is activated",
    );
    assert.doesNotMatch(html, /wechat-media-loading/);
    assert.doesNotMatch(html, /wechat-media-error/);
    assert.doesNotMatch(html, /<audio/);
  });
});

test("a downgraded image labels its delivered tier and explains why", async () => {
  await withViewModules(({ render, renderPreview }) => {
    const html = render({ kind: "image", sender: SENDER, state: READY_THUMB_IMAGE });
    assert.match(
      html,
      /class="wechat-media-tier is-thumb">Thumbnail</,
      "the thumbnail states which cached copy it shows",
    );
    const preview = renderPreview({
      src: IMAGE_DATA_URL,
      alt: "Image from Li Wei",
      tier: "thumb",
      degradedReason: "ffmpeg-missing",
      onClose: () => undefined,
    });
    assert.match(preview, /class="wechat-tier-badge is-thumb">Thumbnail</);
    assert.match(preview, /no usable ffmpeg/);
    assert.doesNotMatch(preview, /View original/);
  });
});

test("an original image labels the high-res copy and offers no upgrade", async () => {
  await withViewModules(({ render, renderPreview }) => {
    const html = render({ kind: "image", sender: SENDER, state: READY_HD_IMAGE });
    assert.match(html, /class="wechat-media-tier is-hd">High-res original</);
    const preview = renderPreview({
      src: IMAGE_DATA_URL,
      alt: "Image from Li Wei",
      tier: "hd",
      onClose: () => undefined,
    });
    assert.match(preview, /class="wechat-tier-badge is-hd">High-res original</);
    assert.match(preview, /high-resolution original cached locally/);
    assert.doesNotMatch(preview, /View original/);
  });
});

test("the lightbox renders the same image in a labeled dialog with a close action", async () => {
  await withViewModules(({ renderPreview }) => {
    const html = renderPreview({
      src: IMAGE_DATA_URL,
      alt: "Image from Li Wei",
      onClose: () => undefined,
    });
    const dialog = html.match(/<dialog([^>]*)>/);
    assert.ok(dialog, "the preview is a native modal dialog");
    assert.match(dialog[1], /class="wechat-image-preview"/);
    assert.match(dialog[1], /aria-label="Image from Li Wei"/);
    assert.match(html, new RegExp(`<img[^>]*src="${IMAGE_DATA_URL}"`));
    assert.match(html, /<button[^>]*aria-label="Close"/);
    assert.match(html, /<button[^>]*title="Close"/);
    assert.doesNotMatch(
      html,
      /wechat-media-image-button/,
      "the lightbox does not nest a second trigger",
    );
  });
});

test("a ready voice renders the custom bubble with the decoded payload", async () => {
  await withViewModules(({ render }) => {
    const html = render({ kind: "voice", sender: SENDER, state: READY_VOICE });
    assert.match(html, /class="wechat-voice"/, "a ready voice note renders the custom player");
    const play = html.match(/<button[^>]*class="wechat-voice-play"[^>]*>/);
    assert.ok(play, "the bubble carries one play/pause key");
    assert.match(play[0], /aria-label="Play voice message"/);
    assert.doesNotMatch(play[0], /is-playing/, "a fresh bubble starts paused");

    const wave = html.match(/<div[^>]*class="wechat-voice-wave"([^>]*)>/);
    assert.ok(wave, "the waveform is the seek bar");
    assert.match(wave[1], /role="slider"/);
    assert.match(wave[1], /aria-label="Voice message from Li Wei"/);
    assert.equal(
      (html.match(/<i style="height:/g) ?? []).length,
      17,
      "the deterministic waveform paints its full bar count",
    );

    const audio = html.match(/<audio([^>]*)>/);
    assert.ok(audio, "the decoded payload still reaches a hidden audio element");
    const attrs = audio[1];
    assert.match(attrs, /class="wechat-voice-audio"/);
    assert.match(attrs, new RegExp(`src="${VOICE_DATA_URL}"`));
    assert.doesNotMatch(attrs, /controls=/, "the platform chrome stays out of the bubble");
    assert.match(attrs, /preload="metadata"/);
    assert.match(html, /class="wechat-voice-duration"/);
    assert.doesNotMatch(html, /wechat-media-loading/);
    assert.doesNotMatch(html, /wechat-media-error/);
    assert.doesNotMatch(html, /<img/);
  });
});

test("a ready payload whose kind does not match the row shows the unsupported fallback", async () => {
  await withViewModules(({ render }) => {
    const mismatch = { phase: "ready", result: VOICE_RESULT, errorCode: null };
    const html = render({ kind: "image", sender: SENDER, state: mismatch });
    assert.match(html, /class="wechat-media-error" role="alert" title="WECHAT_MEDIA_UNSUPPORTED"/);
    assert.match(html, /This media type is not supported and is not delivered\./);
    assert.doesNotMatch(html, /<code>/, "the raw code stays on the tooltip, not the body");
    assert.match(html, /<button[^>]*>Retry<\/button>/);
    assert.doesNotMatch(html, /src=/, "an unsupported payload must never carry a src");
    assert.doesNotMatch(html, /<img|<audio/);

    // The same payload on its matching row still renders: the gate rejects
    // the pairing, not the payload shape.
    const valid = render({ kind: "voice", sender: SENDER, state: { phase: "ready", result: VOICE_RESULT, errorCode: null } });
    assert.match(valid, /class="wechat-voice"/);
    assert.doesNotMatch(valid, /wechat-media-error/);
  });
});

test("a ready payload with a non-data URL or a foreign MIME shows the unsupported fallback", async () => {
  await withViewModules(({ render }) => {
    const remoteUrl = {
      phase: "ready",
      result: {
        kind: "image",
        mime: "image/png",
        bytes: 16,
        dataUrl: "https://media.invalid/synthetic-preview.png",
      },
      errorCode: null,
    };
    const remoteHtml = render({ kind: "image", sender: SENDER, state: remoteUrl });
    assert.match(remoteHtml, /title="WECHAT_MEDIA_UNSUPPORTED"/);
    assert.doesNotMatch(remoteHtml, /src=/, "only data URLs may reach a media element");
    assert.doesNotMatch(remoteHtml, /<img|<audio/);

    const foreignMime = {
      phase: "ready",
      result: {
        kind: "image",
        mime: "text/html",
        bytes: 16,
        dataUrl: "data:text/html;base64,PGI+",
      },
      errorCode: null,
    };
    const mimeHtml = render({ kind: "image", sender: SENDER, state: foreignMime });
    assert.match(mimeHtml, /title="WECHAT_MEDIA_UNSUPPORTED"/);
    assert.doesNotMatch(mimeHtml, /src=/);
    assert.doesNotMatch(mimeHtml, /<img|<audio/);

    const validHtml = render({ kind: "image", sender: SENDER, state: READY_IMAGE });
    assert.match(validHtml, /<img[^>]*src="/, "a valid data-URL payload still renders");
    assert.doesNotMatch(validHtml, /wechat-media-error/);
  });
});

test("a failed row shows the stable code, the WeChat copy, and Retry without a source", async () => {
  await withViewModules(({ render }) => {
    const html = render({
      kind: "image",
      sender: SENDER,
      state: errorState("WECHAT_IMAGE_KEY_REQUIRED"),
    });
    assert.match(html, /class="wechat-media-error" role="alert" title="WECHAT_IMAGE_KEY_REQUIRED"/);
    assert.match(html, /Image keys are required for images\. Import image keys and connect again\./);
    assert.doesNotMatch(html, /<code>/, "the raw code stays on the tooltip, not the body");
    assert.match(html, /<button[^>]*>Retry<\/button>/);
    assert.doesNotMatch(html, /src=/, "a failed read must never carry a src");
    assert.doesNotMatch(html, /<img|<audio/);
  });
});

test("a failure without a code falls back to the stable media-unavailable copy", async () => {
  await withViewModules(({ render }) => {
    const html = render({ kind: "voice", sender: SENDER, state: errorState(null) });
    assert.match(html, /title="WECHAT_MEDIA_UNAVAILABLE"/);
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
    assert.match(
      image,
      /aria-label="Image from Li &lt;b&gt;Wei&lt;\/b&gt; &amp; &quot;co&quot;"/,
      "the trigger name is escaped sender text",
    );
    assert.doesNotMatch(image, /<b>Wei<\/b>/);

    const voice = render({ kind: "voice", sender: hostile, state: READY_VOICE });
    assert.match(
      voice,
      /aria-label="Voice message from Li &lt;b&gt;Wei&lt;\/b&gt; &amp; &quot;co&quot;"/,
      "the seek slider name is escaped sender text",
    );
    assert.doesNotMatch(voice, /<b>Wei<\/b>/);
  });
});

test("the shared hook wires visibility arming, start-after-armed, the queue, and dispose", async () => {
  // No DOM or IntersectionObserver harness exists in this SSR test, so this
  // pins the wiring expressions, not a simulated intersection: the shared
  // armed-media hook owns one controller per media id behind the shared
  // bounded queue, arming above the fold or immediately when the observer API
  // is missing, `start` only after arming, and a cleanup that disposes the
  // controller. The image/voice row itself only maps its media id onto the
  // typed query and hands the hook's snapshot and retry to the view. The
  // catalog copy and the view frames are covered above.
  const hookSource = await readFile(
    new URL("../src/features/wechat/conversations/use-armed-media.ts", import.meta.url),
    "utf8",
  );
  assert.match(
    hookSource,
    /createMediaController<T>\(\s*mediaId,\s*load,\s*wechatMediaRequestQueue,?\s*\)/,
    "the hook hands the controller the shared bounded queue",
  );
  assert.match(hookSource, /new IntersectionObserver\(/);
  assert.match(hookSource, /rootMargin: "200px"/);
  assert.match(hookSource, /typeof IntersectionObserver === "undefined"[\s\S]*?setArmed\(true\)/);
  assert.match(hookSource, /if \(armed\) controller\.start\(\)/);
  assert.match(hookSource, /controller\.dispose\(\)/);
  assert.match(hookSource, /retry: controller\.retry/);

  const viewSource = await readFile(
    new URL("../src/features/wechat/conversations/WechatMedia.tsx", import.meta.url),
    "utf8",
  );
  assert.match(
    viewSource,
    /useArmedMedia\(mediaId, loadImageMedia\)/,
    "the row reads through the shared armed-media hook",
  );
  assert.match(
    viewSource,
    /wechatDataApi\.media\(\{ mediaId \}\)/,
    "the loader maps the media id onto the typed data query",
  );
  assert.match(viewSource, /onRetry=\{retry\}/);

  const imageSource = await readFile(
    new URL("../src/features/wechat/conversations/WechatImage.tsx", import.meta.url),
    "utf8",
  );
  assert.match(
    imageSource,
    /onClick=\{\(\) => setOpen\(true\)\}/,
    "activating the thumbnail opens the lightbox",
  );
  assert.match(
    imageSource,
    /\{open \? \(/,
    "the lightbox is mounted only while open",
  );
  assert.match(imageSource, /dialog\.showModal\(\)/, "the preview is a native modal");
  assert.match(
    imageSource,
    /onCancel=\{\(event\) => \{\s*event\.preventDefault\(\);\s*onClose\(\);/,
    "Escape dismisses the preview instead of closing the app layer",
  );
  assert.match(
    imageSource,
    /restoreFocusRef\.current\?\.focus\(\)/,
    "closing returns focus to the thumbnail",
  );
  assert.match(imageSource, /useBlockingOverlay\(\)/);
  assert.match(imageSource, /portalToBody\(/);
  assert.match(imageSource, /autoFocus/, "the close action receives initial focus");
  assert.equal(
    (imageSource.match(/event\.target === event\.currentTarget/g) ?? []).length,
    2,
    "both the dialog and its viewport dismiss on a backdrop click",
  );
});
