import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
// The English catalog is the source of truth for the copy these frames render,
// so it is read from source (Node strips the types, as in the other suites)
// instead of the package's built `dist`, which lags behind a catalog change.
import { en } from "../../../packages/i18n/src/locales/en/index.ts";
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
    const { ThreadSendComposerView } = await server.ssrLoadModule(
      "/src/features/wechat/conversations/ThreadSendComposer.tsx",
    );
    const i18n = createInstance();
    await i18n.init({
      lng: "en",
      resources: { en: { translation: en } },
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
            onCopyDraft: () => undefined,
            ...props,
          }),
        ),
      );
    return await run({ render });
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

test("the composer states why sending is unavailable but keeps drafting", async () => {
  await withComposer(({ render }) => {
    const off = render({ text: "typed draft", status: null, disabledReason: "off" });
    assert.match(off, /Manual sending is off/);
    assert.match(off, /Generate or edit a draft, copy it, and send it in WeChat/);
    assert.match(off, /<textarea/, "the operator can still edit a draft");
    assert.match(
      off,
      /<button[^>]*disabled=""[^>]*>Send<\/button>/,
      "only the Send action is disabled",
    );

    const paused = render({ text: "", status: null, disabledReason: "paused" });
    assert.match(paused, /All sending is paused/);
    assert.match(paused, /<textarea/, "pausing sending does not remove drafting");
  });
});

test("a policy failure names the rule instead of a bare 'failed'", async () => {
  await withComposer(({ render }) => {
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

/** The suggestion actions every wired frame receives. */
const SUGGEST_ACTIONS = {
  onSuggest: () => undefined,
  onCancelSuggest: () => undefined,
  onInsertSuggestion: () => undefined,
  onDismissSuggestion: () => undefined,
};

test("a suggestion renders as a preview and never fills the draft by itself", async () => {
  await withComposer(({ render }) => {
    const html = render({
      text: "typed draft",
      status: null,
      suggestion: {
        draft: "AI draft",
        providerId: "p",
        modelId: "m",
        toolCalls: 2,
      },
      ...SUGGEST_ACTIONS,
    });
    assert.match(html, /role="region"/, "the preview is an accessible region");
    assert.match(html, /<p class="wechat-send-suggest-draft">AI draft<\/p>/);
    assert.match(html, /p\/m/, "the model label names provider/model");
    assert.match(html, />Insert<\/button>/);
    assert.match(html, />Regenerate<\/button>/);
    assert.match(html, />Dismiss<\/button>/);
    assert.match(
      html,
      />typed draft<\/textarea>/,
      "the textarea keeps the draft the operator typed",
    );
    assert.doesNotMatch(
      html,
      />AI draft<\/textarea>/,
      "the preview does not overwrite the textarea",
    );
  });
});

test("an empty suggestion draft shows its own copy instead of a blank card", async () => {
  await withComposer(({ render }) => {
    const html = render({
      text: "",
      status: null,
      suggestion: { draft: "   ", providerId: "p", modelId: "m", toolCalls: 0 },
      ...SUGGEST_ACTIONS,
    });
    assert.match(html, /wechat-send-suggest-draft is-empty/);
    assert.match(html, /The model returned an empty draft\./);
    assert.match(
      html,
      /<button[^>]*disabled=""[^>]*>Insert<\/button>/,
      "Insert has no draft to place",
    );
  });
});

test("a typed or inserted draft can be copied for manual send", async () => {
  await withComposer(({ render }) => {
    const empty = render({ text: "   ", status: null });
    assert.match(
      empty,
      /<button[^>]*disabled=""[^>]*>Copy<\/button>/,
      "Copy waits for a draft",
    );

    const ready = render({ text: "edited draft", status: null });
    assert.match(ready, /<button[^>]*>Copy<\/button>/, "Copy is offered");
    assert.doesNotMatch(
      ready,
      /<button[^>]*disabled=""[^>]*>Copy<\/button>/,
      "a non-empty draft can be copied",
    );
  });
});

test("the suggest control becomes Cancel while a suggestion runs", async () => {
  await withComposer(({ render }) => {
    const idle = render({
      text: "",
      status: null,
      ...SUGGEST_ACTIONS,
    });
    assert.match(idle, /Suggest reply<\/button>/, "the idle row offers Suggest reply");
    assert.doesNotMatch(idle, />Cancel<\/button>/, "the idle row offers no Cancel");
    assert.doesNotMatch(idle, /Suggesting…/, "no progress line before a run starts");

    const running = render({
      text: "",
      status: null,
      suggestBusy: true,
      ...SUGGEST_ACTIONS,
    });
    assert.match(running, /role="status">Suggesting…/, "the run announces itself");
    assert.match(running, />Cancel<\/button>/, "the same control turns into Cancel");
    assert.doesNotMatch(
      running,
      /Suggest reply<\/button>/,
      "the Suggest action is not offered mid-run",
    );
    assert.doesNotMatch(running, />Insert<\/button>/, "no preview actions before a draft lands");
  });
});

test("a failed suggestion names the stable reason instead of a bare code", async () => {
  await withComposer(({ render }) => {
    const unavailable = render({
      text: "",
      status: null,
      suggestError: "WECHAT_SUGGEST_UNAVAILABLE",
    });
    assert.match(unavailable, /role="alert"/);
    assert.match(unavailable, /No model is configured for reply suggestions\./);
    assert.doesNotMatch(
      unavailable,
      /WECHAT_SUGGEST_UNAVAILABLE/,
      "stable codes never reach the copy",
    );

    const timeout = render({
      text: "",
      status: null,
      suggestError: "WECHAT_SUGGEST_TIMEOUT",
    });
    assert.match(timeout, /timed out/);

    const unknown = render({
      text: "",
      status: null,
      suggestError: "WECHAT_SUGGEST_SOMETHING_NEW",
    });
    assert.match(
      unknown,
      /The reply suggestion failed\./,
      "an unknown code falls back to the generic copy",
    );
  });
});

test("a send in flight holds the Suggest actions but not Dismiss", async () => {
  await withComposer(({ render }) => {
    const html = render({
      text: "typed draft",
      busy: true,
      status: null,
      suggestion: {
        draft: "AI draft",
        providerId: "p",
        modelId: "m",
        toolCalls: 2,
      },
      ...SUGGEST_ACTIONS,
    });
    assert.match(
      html,
      /<button[^>]*disabled=""[^>]*>Insert<\/button>/,
      "Insert waits for the send to settle",
    );
    assert.match(
      html,
      /<button[^>]*disabled=""[^>]*>Regenerate<\/button>/,
      "Regenerate waits for the send to settle",
    );
    assert.match(
      html,
      /<button[^>]*wechat-send-composer-suggest[^>]*disabled=""/,
      "the Suggest control waits for the send to settle",
    );
    assert.match(html, /<button[^>]*>Dismiss<\/button>/, "Dismiss only clears the preview");
  });
});

test("the off/paused row keeps the draft, suggestion, and copy path", async () => {
  await withComposer(({ render }) => {
    const off = render({
      text: "typed draft",
      status: null,
      disabledReason: "off",
      suggestion: {
        draft: "AI draft",
        providerId: "p",
        modelId: "m",
        toolCalls: 0,
      },
      ...SUGGEST_ACTIONS,
    });
    assert.match(off, /Manual sending is off/);
    assert.match(off, /Suggest reply/, "the draft request stays available");
    assert.match(off, /AI draft/, "the preview stays inside the composer");
    assert.match(off, />Copy<\/button>/, "the manual copy path is offered");
    assert.match(
      off,
      /<button[^>]*disabled=""[^>]*>Send<\/button>/,
      "Send is the only disabled action",
    );
    assert.match(off, /<textarea/, "the operator can edit the inserted draft");
  });
});

test("Insert hands the preview to its callback and focuses the input, never sending", async () => {
  // SSR markup carries no handlers and this suite has no DOM harness, so the
  // click path is pinned as an explicit wiring-expression check: the Insert
  // handler calls the insert callback (which only replaces the draft in the
  // store) and moves focus into the input; it never reaches onSend.
  const source = await readFile(
    new URL(
      "../src/features/wechat/conversations/ThreadSendComposer.tsx",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(
    source,
    /const handleInsertSuggestion = \(\) => \{\s*onInsertSuggestion\?\.\(\);\s*textareaRef\.current\?\.focus\(\);\s*\};/,
  );
  assert.match(source, /onClick=\{handleInsertSuggestion\}/);
  assert.match(source, /onClick=\{onCopyDraft\}/, "Copy is wired to its callback");
  assert.match(source, /<Textarea\s+ref=\{textareaRef\}/);
  const handler =
    source.match(/const handleInsertSuggestion = \(\) => \{[\s\S]*?\n  \};/)?.[0] ?? "";
  assert.ok(handler.length > 0, "the Insert handler is found in the view");
  assert.doesNotMatch(handler, /onSend/, "inserting a draft never sends it");
});

test("a failed injector phase names the stage instead of a bare failure", async () => {
  await withComposer(({ render }) => {
    const html = render({ text: "hello", status: "failed", phase: "target" });
    assert.match(html, /Conversation not found in WeChat search/);
    assert.doesNotMatch(html, /Send failed/, "the phase replaces the generic copy");

    const focus = render({ text: "hello", status: "failed", phase: "focus" });
    assert.match(focus, /Could not bring the WeChat window to the front/);
  });
});
