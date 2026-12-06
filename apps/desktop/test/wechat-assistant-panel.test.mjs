/**
 * Assistant panel presentation.
 *
 * `AssistantPanelView` is the SSR seam: one synthetic prop set per panel state
 * (closed rail, open without a conversation, preparing, create failure, ready
 * body) renders through Vite's SSR graph with the real English catalog. The
 * view never mounts the live transcript; the ready body is whatever subtree the
 * container passes, so server rendering keeps every state reachable without the
 * preload bridge or a mounted session store.
 *
 * Server rendering runs no effects and no handlers. The container's hook
 * wiring, the composer's submit path, and the Enter / Shift+Enter / IME
 * contract are therefore explicit source-level wiring checks, not simulated
 * interactions — the same approach the conversations tests use. The pure
 * session-manager and prompt-context behavior is covered by
 * `wechat-assistant-session.test.mjs`.
 *
 * Only synthetic conversation summaries are used; no account data, keys, or
 * message bodies.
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

const DIRECT = {
  id: "direct-1",
  title: "Li Wei",
  kind: "direct",
  unread: 0,
  lastMessageAt: Date.UTC(2026, 11, 5, 10, 15),
};

/** The prop set a container would hand the panel view. */
function viewProps(overrides = {}) {
  return {
    open: false,
    wechatSession: null,
    phase: "idle",
    onToggle: () => undefined,
    onRetry: () => undefined,
    ...overrides,
  };
}

async function withPanelModules(run) {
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
    const { AssistantPanel, AssistantPanelView } = await server.ssrLoadModule(
      "/src/features/wechat/conversations/AssistantPanel.tsx",
    );
    const { assistantActivationPhase } = await server.ssrLoadModule(
      "/src/features/wechat/conversations/use-assistant-session.ts",
    );
    const { readAssistantPanelExpanded, writeAssistantPanelExpanded } =
      await server.ssrLoadModule(
        "/src/features/wechat/conversations/assistant-panel-preferences.ts",
      );
    const i18n = createInstance();
    await i18n.init({
      lng: "en",
      resources: { en: { translation: catalogs.en } },
      interpolation: { escapeValue: false },
    });
    const render = (Component, props = {}, children = undefined) =>
      renderToStaticMarkup(
        createElement(I18nextProvider, { i18n }, createElement(Component, props, children)),
      );
    return await run({
      render,
      AssistantPanel,
      AssistantPanelView,
      assistantActivationPhase,
      readAssistantPanelExpanded,
      writeAssistantPanelExpanded,
    });
  } finally {
    await server.close();
  }
}

test("the closed panel is only a rail toggle that promises the assistant", async () => {
  await withPanelModules(({ render, AssistantPanelView }) => {
    const html = render(AssistantPanelView, viewProps());
    assert.match(
      html,
      /<aside class="assistant-panel-rail" aria-label="WeChat assistant">/,
      "the collapsed rail carries the panel's accessible name",
    );
    assert.match(html, /aria-expanded="false"/);
    assert.doesNotMatch(
      html,
      /aria-controls="wechat-assistant-panel"/,
      "the collapsed rail does not point at an unmounted panel",
    );
    assert.match(html, /aria-label="Assistant"/, "the rail button names the assistant");
    assert.doesNotMatch(html, /class="assistant-panel"/, "no panel body while collapsed");
    assert.doesNotMatch(html, /aria-expanded="true"/);
    assert.doesNotMatch(html, /Select a conversation/);
    assert.doesNotMatch(html, /Preparing the assistant/);
  });
});

test("an open panel without a conversation asks for one", async () => {
  await withPanelModules(({ render, AssistantPanelView }) => {
    const html = render(AssistantPanelView, viewProps({ open: true }));
    assert.match(html, /id="wechat-assistant-panel"/, "the open panel carries its stable id");
    assert.match(html, /class="assistant-panel"/);
    assert.match(html, /aria-label="WeChat assistant"/);
    assert.match(html, /aria-expanded="true"/);
    assert.match(
      html,
      /aria-controls="wechat-assistant-panel"/,
      "the collapse button points back at the panel",
    );
    assert.match(html, /Current conversation/);
    assert.match(html, /The assistant reads messages only through tools when needed\./);
    assert.match(html, /Select a conversation/);
    assert.match(html, /Choose a WeChat conversation to start the assistant\./);
    assert.doesNotMatch(html, /Preparing the assistant/);
    assert.doesNotMatch(html, /could not be started/);
  });
});

test("preparing names the selected conversation and announces the wait", async () => {
  await withPanelModules(({ render, AssistantPanelView }) => {
    const html = render(
      AssistantPanelView,
      viewProps({ open: true, wechatSession: DIRECT, phase: "preparing" }),
    );
    assert.match(html, /Current conversation/);
    assert.ok(
      html.indexOf("Current conversation") < html.indexOf("Li Wei"),
      "the context label reads before the conversation title",
    );
    assert.match(html, /Li Wei/);
    assert.match(html, /role="status"/);
    assert.match(html, /Preparing the assistant…/);
    assert.doesNotMatch(html, /Select a conversation/, "preparing is not the empty state");
  });
});

test("a create failure explains itself and offers Retry", async () => {
  await withPanelModules(({ render, AssistantPanelView }) => {
    const html = render(
      AssistantPanelView,
      viewProps({ open: true, wechatSession: DIRECT, phase: "error" }),
    );
    assert.match(html, /role="alert"/);
    assert.match(html, /The assistant could not be started\./);
    assert.match(html, /<button[^>]*>[\s\S]*?Retry<\/button>/);
    assert.doesNotMatch(html, /Select a conversation/, "a failure is not the empty state");
    assert.doesNotMatch(html, /Preparing the assistant/, "a failure ends the wait");
  });
});

test("the ready body renders the transcript and composer subtree inside the panel", async () => {
  await withPanelModules(({ render, AssistantPanelView }) => {
    const html = render(
      AssistantPanelView,
      viewProps({ open: true, wechatSession: DIRECT, phase: "ready" }),
      createElement("span", { className: "assistant-ready-marker" }, "transcript ready"),
    );
    assert.match(html, /assistant-ready-marker/);
    assert.match(
      html,
      /class="assistant-panel"[\s\S]*assistant-ready-marker[\s\S]*<\/aside>/,
      "the ready subtree lives inside the panel, not beside it",
    );
    assert.doesNotMatch(html, /Select a conversation/);
    assert.doesNotMatch(html, /Preparing the assistant/);
    assert.doesNotMatch(html, /could not be started/);
  });
});

test("a settled assistant is ready only when its session is the active one", async () => {
  await withPanelModules(({ assistantActivationPhase }) => {
    assert.equal(assistantActivationPhase(null, null), "error", "no ensure result is not ready");
    assert.equal(assistantActivationPhase(null, "session-1"), "error");
    assert.equal(
      assistantActivationPhase("session-1", null),
      "error",
      "a session that never became active is not ready",
    );
    assert.equal(
      assistantActivationPhase("session-1", "session-2"),
      "error",
      "another active session means the panel does not own the transcript",
    );
    assert.equal(assistantActivationPhase("session-1", "session-1"), "ready");
  });
});

test("a conversation title is rendered as text, never as markup", async () => {
  await withPanelModules(({ render, AssistantPanelView }) => {
    const hostile = {
      ...DIRECT,
      title: '<img src=x onerror="alert(1)">',
    };
    const html = render(
      AssistantPanelView,
      viewProps({ open: true, wechatSession: hostile, phase: "preparing" }),
    );
    assert.doesNotMatch(html, /<img/, "the title never becomes an element");
    assert.match(html, /&lt;img/, "the title stays escaped text");
    assert.doesNotMatch(html, /onerror="alert/, "no attribute survives the title");
  });
});

test("panel expansion is remembered per connection only in renderer memory", async () => {
  await withPanelModules(({ readAssistantPanelExpanded, writeAssistantPanelExpanded }) => {
    const key = "pref-test:consent=1:ring=1";
    const other = "pref-test:consent=1:ring=2";
    assert.equal(readAssistantPanelExpanded(key), false, "an unvisited connection starts collapsed");
    assert.equal(readAssistantPanelExpanded(other), false);

    writeAssistantPanelExpanded(key, true);
    assert.equal(readAssistantPanelExpanded(key), true, "the expanded state survives a page remount");
    assert.equal(
      readAssistantPanelExpanded(other),
      false,
      "another connection keeps its own state",
    );

    writeAssistantPanelExpanded(key, false);
    assert.equal(readAssistantPanelExpanded(key), false, "collapsing is remembered too");
  });
});

test("the container reads and writes only the renderer-memory expansion state", async () => {
  const source = await readFile(
    new URL("../src/features/wechat/conversations/AssistantPanel.tsx", import.meta.url),
    "utf8",
  );
  assert.match(
    source,
    /defaultOpen \|\| readAssistantPanelExpanded\(connectionKey\)/,
    "a remount restores the connection's remembered expansion",
  );
  assert.match(
    source,
    /writeAssistantPanelExpanded\(connectionKey, next\)/,
    "each toggle records the new expansion",
  );
  assert.match(source, /const next = !open/);
  assert.doesNotMatch(
    source,
    /localStorage|sessionStorage/,
    "the panel never writes expansion to browser storage",
  );

  const preferences = await readFile(
    new URL(
      "../src/features/wechat/conversations/assistant-panel-preferences.ts",
      import.meta.url,
    ),
    "utf8",
  );
  // Strip comments: the module documents the storage APIs it deliberately
  // avoids, and only executable references would violate the contract.
  const preferencesCode = preferences
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");
  assert.doesNotMatch(
    preferencesCode,
    /localStorage|sessionStorage|window\.|document\./,
    "the preference module is plain in-memory state",
  );
});

test("the container builds the live transcript and composer only for a ready session", async () => {
  // Wiring check, not a simulated mount: the container is the only place the
  // transcript and composer exist, and both are children of the view gated on
  // a ready session. The seam itself must stay free of SessionPane so SSR can
  // render every state without the store.
  const source = await readFile(
    new URL("../src/features/wechat/conversations/AssistantPanel.tsx", import.meta.url),
    "utf8",
  );
  const containerAt = source.indexOf("export function AssistantPanel(");
  const viewAt = source.indexOf("export function AssistantPanelView(");
  assert.ok(containerAt !== -1, "the container is exported");
  assert.ok(viewAt !== -1, "the view is exported");
  const container = source.slice(containerAt, viewAt);
  const view = source.slice(viewAt);

  assert.match(container, /defaultOpen = false/, "production starts collapsed");
  assert.match(
    container,
    /const sessionId = phase === "ready" \? assistantSessionId : null/,
    "only a ready phase yields a transcript session",
  );
  assert.match(container, /<div className="assistant-panel-transcript">/);
  assert.match(container, /<SessionPane sessionId=\{sessionId\} visible \/>/);
  assert.match(
    container,
    /<AssistantComposer[\s\S]*?sessionId=\{sessionId\}[\s\S]*?wechatSession=\{wechatSession\}/,
    "the composer targets the assistant session and the conversation",
  );
  assert.doesNotMatch(view, /SessionPane/, "the SSR seam never mounts the live transcript");
});

test("the composer submits through the shared prompt path and keeps bodies out", async () => {
  const source = await readFile(
    new URL("../src/features/wechat/conversations/AssistantComposer.tsx", import.meta.url),
    "utf8",
  );
  assert.match(
    source,
    /state\.activeSessionId === sessionId \? state\.messages : null/,
    "the context decision reads only the panel session's own transcript",
  );
  assert.match(
    source,
    /const includeContext =\s*messages !== null && !messages\.some\(\(message\) => message\.role === "user"\)/,
    "the context prefix rides only the conversation's first prompt",
  );
  assert.match(source, /submitAssistantPrompt\(/);
  assert.match(
    source,
    /context: \{ id: wechatSession\.id, title: wechatSession\.title \}/,
    "only the conversation id and title enter the prompt",
  );
  assert.doesNotMatch(source, /message\.text/, "message bodies never enter the prompt");
  assert.match(source, /if \(sent\) setText\(""\)/, "a sent prompt clears the input");
  assert.match(
    source,
    /state\.settings\?\.enterToSend \?\? true/,
    "the composer follows the Enter-to-send setting",
  );
  assert.match(
    source,
    /assistantComposerSubmits\(event, enterToSend\)/,
    "the Enter decision uses the shared contract",
  );
  assert.match(source, /isComposing/, "an IME composition never sends");
  assert.match(
    source,
    /disabled=\{text\.trim\(\) === "" \|\| running \|\| !active\}/,
    "Send is disabled while blank, running, or the panel session is not active",
  );
  assert.match(source, /disabled=\{!active\}/, "Stop is disabled while the panel session is not active");
  assert.match(
    source,
    /void abortSession\(sessionId\)/,
    "Stop aborts the panel's own session, not whatever session is active",
  );
  assert.doesNotMatch(source, /void abort\(\)/, "the global abort never targets another session");
});

test("the panel hook ensures in place and rebuilds on language change", async () => {
  const source = await readFile(
    new URL("../src/features/wechat/conversations/use-assistant-session.ts", import.meta.url),
    "utf8",
  );
  assert.match(source, /t\("privateDomain\.assistant\.sessionTitle", \{[\s\S]*?title: input\.wechatSession\.title/);
  assert.match(source, /api\.createSession\(\{ title, mode: "agent" \}\)/);
  assert.match(source, /selectSession\(id, \{ inPlace: true \}\)/);
  assert.match(source, /manager\.current\.invalidate\(\)/, "leaving the conversation drops a stale select");
  assert.match(
    source,
    /\[input\.open, input\.accountKey, input\.wechatSession\?\.id, nonce, t\]/,
    "the effect re-runs on language change so the title is rebuilt",
  );
});

test("the panel hook never reports a state settled for another conversation", async () => {
  const source = await readFile(
    new URL("../src/features/wechat/conversations/use-assistant-session.ts", import.meta.url),
    "utf8",
  );
  assert.match(
    source,
    /const targetWechatSessionId =\s*input\.open && input\.wechatSession \? input\.wechatSession\.id : null/,
    "the current frame is labeled by the selected WeChat conversation",
  );
  assert.match(
    source,
    /if \(state\.wechatSessionId !== targetWechatSessionId\)/,
    "a frame settled for another conversation is rejected",
  );
  assert.match(
    source,
    /phase = targetWechatSessionId === null \? "idle" : "preparing"/,
    "a rejected frame reports idle when closed/none and preparing otherwise",
  );
  assert.match(
    source,
    /assistantSessionId = null/,
    "a rejected frame never exposes the previous assistant session id",
  );
});

test("the panel hook requires activation and skips archived mappings", async () => {
  const source = await readFile(
    new URL("../src/features/wechat/conversations/use-assistant-session.ts", import.meta.url),
    "utf8",
  );
  assert.match(
    source,
    /assistantActivationPhase\(\s*id,\s*useAppStore\.getState\(\)\.activeSessionId \?\? null,?\s*\)/,
    "a settled ensure is classified against the store's active session",
  );
  assert.match(
    source,
    /phase === "ready"[\s\S]*?assistantSessionId: id[\s\S]*?: \{ phase, assistantSessionId: null/,
    "only the ready phase exposes the assistant session id",
  );
  assert.match(
    source,
    /sessionIsArchived\(session\.id, state\.sessionMeta\)/,
    "an archived mapped session is not a valid assistant target",
  );
  assert.match(
    source,
    /\[input\.open, input\.accountKey, input\.wechatSession\?\.id, nonce, t\]/,
    "Retry re-runs ensure through the same effect",
  );
});
