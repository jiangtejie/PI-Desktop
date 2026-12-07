/**
 * File-transfer rows in the conversation thread.
 *
 * The card view is the SSR seam: the extension tile, the name, and the size
 * line are reachable without the preload bridge, and the size label is a pure
 * helper pinned at its unit boundaries. The message row's branch is pinned at
 * the source because SSR runs no effects and the card itself owns the body.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

async function withFileModules(run) {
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
    const { WechatFileCardView } = await server.ssrLoadModule(
      "/src/features/wechat/conversations/WechatFileCard.tsx",
    );
    const { formatFileSize } = await server.ssrLoadModule(
      "/src/features/wechat/conversations/file-size.ts",
    );
    return await run({ WechatFileCardView, formatFileSize });
  } finally {
    await server.close();
  }
}

test("the size label scales through binary units and rejects unusable values", async () => {
  await withFileModules(({ formatFileSize }) => {
    assert.equal(formatFileSize(undefined, "en"), null);
    assert.equal(formatFileSize(0, "en"), null);
    assert.equal(formatFileSize(-5, "en"), null);
    assert.equal(formatFileSize(Number.NaN, "en"), null);
    assert.equal(formatFileSize(512, "en"), "512 B");
    assert.equal(formatFileSize(1024, "en"), "1 KB");
    assert.equal(formatFileSize(1536, "en"), "1.5 KB");
    assert.equal(formatFileSize(10 * 1024 * 1024, "en"), "10 MB");
    assert.equal(formatFileSize(1024 ** 4, "en"), "1 TB");
  });
});

test("a file card shows the extension tile, the name, and the size", async () => {
  await withFileModules(({ WechatFileCardView }) => {
    const html = renderToStaticMarkup(
      createElement(WechatFileCardView, {
        file: { name: "季度报告.pdf", extension: "pdf", sizeBytes: 15360 },
        locale: "en",
      }),
    );
    assert.match(html, /^<div class="wechat-file-card">/);
    assert.match(html, /class="wechat-file-icon" aria-hidden="true">PDF</);
    assert.match(html, /class="wechat-file-name">季度报告\.pdf</);
    assert.match(html, /class="wechat-file-size">15 KB</);
  });
});

test("a file without metadata keeps the generic tile and omits the size line", async () => {
  await withFileModules(({ WechatFileCardView }) => {
    const html = renderToStaticMarkup(
      createElement(WechatFileCardView, { file: { name: "记录" }, locale: "en" }),
    );
    assert.match(html, /class="wechat-file-icon" aria-hidden="true">FILE</);
    assert.doesNotMatch(html, /wechat-file-size/);
  });
});

test("the message row renders a parsed file card instead of the placeholder", async () => {
  const source = await readFile(
    new URL(
      "../src/features/wechat/conversations/WechatMessage.tsx",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(source, /import \{ WechatFileCard \} from "\.\/WechatFileCard"/);
  assert.match(
    source,
    /message\.kind === "file" && message\.file \? \(\s*<WechatFileCard file=\{message\.file\} \/>/,
    "the file branch sits before the generic media placeholder",
  );
});
