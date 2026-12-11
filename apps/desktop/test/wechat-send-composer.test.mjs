import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { catalogs } from "@pi-desktop/i18n";
import { createServer } from "vite";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

async function withComposer(run) {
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
    const { ThreadSendComposerView, sendReasonCopyKey } = await server.ssrLoadModule(
      "/src/features/wechat/conversations/ThreadSendComposer.tsx",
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
          createElement(ThreadSendComposerView, {
            busy: false,
            onTextChange: () => undefined,
            onSend: () => undefined,
            ...props,
          }),
        ),
      );
    return await run({ render, sendReasonCopyKey });
  } finally {
    await server.close();
  }
}

test("the send composer disables empty input and shows the verdict", async () => {
  await withComposer(({ render }) => {
    const empty = render({ text: "", status: null });
    assert.match(empty, /disabled=""/);
    assert.match(empty, /Type a reply/);
    assert.match(empty, /0\/2000/, "the body cap is visible before the first character");
    assert.match(empty, /maxLength="2000"/);
    const verdict = render({ text: "你好", status: "missing" });
    assert.doesNotMatch(verdict, /<button[^>]*disabled=""/);
    assert.match(verdict, /Not found in WeChat/);
  });
});

test("the composer states why sending is unavailable", async () => {
  await withComposer(({ render }) => {
    const off = render({ text: "", status: null, disabledReason: "off" });
    assert.match(off, /Manual sending is off/);
    assert.doesNotMatch(off, /<textarea/, "nothing is typeable while sending is off");

    const paused = render({ text: "", status: null, disabledReason: "paused" });
    assert.match(paused, /All sending is paused/);
  });
});

test("a policy failure names the rule instead of a bare 'failed'", async () => {
  await withComposer(({ render, sendReasonCopyKey }) => {
    assert.equal(sendReasonCopyKey("WECHAT_SEND_PAUSED"), "privateDomain.send.reason.paused");
    assert.equal(sendReasonCopyKey("WECHAT_SEND_HALTED"), "privateDomain.send.reason.halted");
    assert.equal(sendReasonCopyKey("NOT_A_SEND_CODE"), null);

    const paused = render({
      text: "hello",
      status: "failed",
      errorCode: "WECHAT_SEND_PAUSED",
    });
    assert.match(paused, /Sending is paused workstation-wide/);
    assert.doesNotMatch(paused, /Send failed/, "the reason replaces the generic copy");

    const generic = render({ text: "hello", status: "failed", errorCode: null });
    assert.match(generic, /Send failed/);
  });
});

test("a missing audit row stays visible next to a verified verdict", async () => {
  await withComposer(({ render }) => {
    const html = render({ text: "", status: "verified", auditFailed: true });
    assert.match(html, /Sent and verified/);
    assert.match(html, /audit record could not be written/);
    assert.match(html, /role="alert"/);
  });
});
