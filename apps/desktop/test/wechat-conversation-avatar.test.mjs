/**
 * Conversation avatar rendering and wiring.
 *
 * The reading pane's message rows show the locally cached head image when the
 * data service has one for the raw sender identity, and the shared monogram
 * fallback otherwise. The presentational seam is rendered through Vite's SSR
 * graph so both branches are reachable without the preload bridge; the
 * container's visibility arming and read queue are the shared WeChat avatar
 * unit's hooks, pinned at source level.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

const AVATAR = {
  mime: "image/png",
  bytes: 16,
  dataUrl: "data:image/png;base64,iVBORw0KGgo=",
};

async function withAvatarModules(run) {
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
    const { ConversationAvatarView, ConversationAvatar } = await server.ssrLoadModule(
      "/src/features/wechat/conversations/conversation-avatar.tsx",
    );
    return await run({ ConversationAvatarView, ConversationAvatar });
  } finally {
    await server.close();
  }
}

test("a resolved head image fills the avatar plate", async () => {
  await withAvatarModules(({ ConversationAvatarView }) => {
    const html = renderToStaticMarkup(
      createElement(ConversationAvatarView, {
        avatar: AVATAR,
        title: "Li Wei",
        className: "wechat-message-avatar",
      }),
    );
    assert.match(html, /^<span class="wechat-message-avatar" aria-hidden="true">/);
    assert.match(
      html,
      /<img class="conversation-avatar-image" src="data:image\/png;base64,iVBORw0KGgo=" alt="" draggable="false"\/><\/span>$/,
    );
    assert.doesNotMatch(html, /Li Wei|>L</, "the monogram yields to the image");
  });
});

test("without an avatar the row keeps the monogram", async () => {
  await withAvatarModules(({ ConversationAvatarView }) => {
    const missing = renderToStaticMarkup(
      createElement(ConversationAvatarView, {
        avatar: null,
        title: "Li Wei",
        className: "wechat-message-avatar",
      }),
    );
    assert.match(missing, /<span class="wechat-message-avatar" aria-hidden="true">L<\/span>/);
    assert.doesNotMatch(missing, /<img/, "no source is painted without an avatar");

    // SSR runs no effects, so the container paints the monogram frame; the
    // head-image read arms only after the row approaches the viewport.
    const fallback = renderToStaticMarkup(
      createElement(ConversationAvatarView, {
        title: "Chen Yu",
        className: "wechat-message-avatar",
      }),
    );
    assert.match(fallback, />C<\/span>$/);
  });
});

test("the message row asks for the avatar by raw sender identity", async () => {
  const source = await readFile(
    new URL("../src/features/wechat/conversations/WechatMessage.tsx", import.meta.url),
    "utf8",
  );
  assert.match(
    source,
    /import \{ ConversationAvatar \} from "\.\/conversation-avatar"/,
    "the row uses the shared avatar component",
  );
  assert.match(
    source,
    /username=\{message\.senderUsername \?\? ""\}/,
    "the avatar is addressed by the raw sender identity, never the display name",
  );
  assert.match(
    source,
    /title=\{message\.sender\}/,
    "the monogram falls back to the display name",
  );
  assert.match(
    source,
    /className="wechat-message-avatar"[\s\S]*?lazy/,
    "a message row arms its avatar read only near the viewport",
  );
});
