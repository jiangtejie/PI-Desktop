/**
 * Issues panel presentation.
 *
 * `IssuesPanel` is the SSR seam for the side panel's issues destination: one
 * `WechatIssuesState` snapshot plus the scope, the engine flag, and intent
 * callbacks, so every state — engine off, not watched, watched with grouped
 * issues, doubt/follow-up/auto-done badges, a stable failure, an empty tab —
 * renders from props with the real English catalog. Server rendering runs no
 * handlers, so the action and evidence-jump wiring is pinned at the source,
 * the same way the other workbench surfaces pin their event wiring instead of
 * simulating clicks.
 *
 * Only synthetic sessions, issues, and message snippets are used; no account
 * data, keys, or real message bodies.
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

const idleState = {
  sessions: [],
  issues: [],
  counts: null,
  loading: false,
  analyzing: false,
  errorCode: null,
};

const sessionScope = {
  kind: "session",
  sessionId: "s1",
  sessionTitle: "Studio group",
  watched: true,
};

const unwatchedScope = { ...sessionScope, watched: false };

/** One complete issue row; overrides carve out the flags under test. */
function issue(overrides = {}) {
  return {
    id: "issue-1",
    sessionId: "s1",
    sessionTitle: "Studio group",
    type: "complaint",
    title: "Cracked lid on delivery",
    summary: "The customer reports a cracked lid.",
    status: "open",
    doubt: false,
    customers: ["Li Wei"],
    anchorMessageId: "message-9",
    anchorAt: Date.UTC(2026, 11, 6, 9, 30),
    followUp: false,
    autoDone: false,
    reopenCount: 0,
    createdAt: Date.UTC(2026, 11, 6, 9, 31),
    updatedAt: Date.UTC(2026, 11, 6, 9, 31),
    evidence: [
      {
        messageId: "message-9",
        role: "anchor",
        sender: "Li Wei",
        snippet: "The lid arrived cracked.",
        createdAt: Date.UTC(2026, 11, 6, 9, 30),
      },
    ],
    ...overrides,
  };
}

const watchRow = {
  sessionId: "s1",
  sessionTitle: "Studio group",
  watched: true,
  watermarkMs: 0,
};

const stateWithIssues = {
  ...idleState,
  sessions: [watchRow],
  issues: [issue()],
  counts: { open: 1, done: 0, stalled: 0, archived: 0 },
};

const doubtFollowUpState = {
  ...idleState,
  sessions: [watchRow],
  issues: [issue({ doubt: true, followUp: true, autoDone: true })],
};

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
    const { IssuesPanel } = await server.ssrLoadModule(
      "/src/features/wechat/issues/IssuesPanel.tsx",
    );
    const i18n = createInstance();
    await i18n.init({
      lng: "en",
      resources: { en: { translation: catalogs.en } },
      interpolation: { escapeValue: false },
    });
    const renderPanel = (props) =>
      renderToStaticMarkup(
        createElement(
          I18nextProvider,
          { i18n },
          createElement(IssuesPanel, {
            engineEnabled: true,
            onAnalyze: () => undefined,
            onSetWatch: () => undefined,
            onSetStatus: () => undefined,
            onJump: () => undefined,
            ...props,
          }),
        ),
      );
    return await run({ renderPanel });
  } finally {
    await server.close();
  }
}

test("an unwatched conversation explains and offers watch", async () => {
  await withPanelModules(({ renderPanel }) => {
    const html = renderPanel({ scope: unwatchedScope, state: idleState });
    assert.match(html, /Not watched yet/);
    assert.match(html, /Watch this conversation to extract issues from new messages, or analyse it once now\./);
    assert.match(html, /<button[^>]*>Watch this conversation<\/button>/);
    // A failed watch write stays visible in this state, not only after the
    // conversation is watched.
    const failed = renderPanel({
      scope: unwatchedScope,
      state: { ...idleState, errorCode: "WATCH_FAILED" },
    });
    assert.match(failed, /<code>WATCH_FAILED<\/code>/);
  });
});

test("a watched conversation with issues groups Open / Done / Stalled", async () => {
  await withPanelModules(({ renderPanel }) => {
    const html = renderPanel({ scope: sessionScope, state: stateWithIssues });
    assert.equal((html.match(/role="tab"/g) ?? []).length, 3);
    assert.match(html, /issues-tab-count[^>]*>1/, "the open tab counts its issues");
    assert.match(html, /class="issues-card"/);
    assert.match(html, /Cracked lid on delivery/, "the card names the issue");
    assert.match(html, /The customer reports a cracked lid\./, "the card carries the summary");
    assert.match(html, /class="issues-type">Complaint/, "the card names its type");
  });
});

test("doubt, follow-up and auto-done badges render", async () => {
  await withPanelModules(({ renderPanel }) => {
    const html = renderPanel({ scope: sessionScope, state: doubtFollowUpState });
    assert.match(html, /Needs confirmation/);
    assert.match(html, /Awaiting reply/);
    assert.match(html, /Closed automatically/);
  });
});

test("engine off explains the settings switch", async () => {
  await withPanelModules(({ renderPanel }) => {
    const html = renderPanel({
      scope: sessionScope,
      state: idleState,
      engineEnabled: false,
    });
    assert.match(html, /Smart issues are off/);
    assert.match(html, /Settings &gt; WeChat &gt; Smart issues|Settings → WeChat/);
    assert.doesNotMatch(html, /role="tab"/, "no tabs offer an analysis that cannot run");
  });
});

test("a stable failure shows the code and re-analyse stays available", async () => {
  await withPanelModules(({ renderPanel }) => {
    const html = renderPanel({
      scope: sessionScope,
      state: { ...stateWithIssues, errorCode: "ANALYSIS_FAILED" },
    });
    assert.match(html, /<code>ANALYSIS_FAILED<\/code>/);
    assert.match(html, /role="alert"/, "the failure is announced");
    assert.match(
      html,
      /<button[^>]*>Analyse now<\/button>/,
      "re-analyse stays available beside the failure",
    );
    assert.match(html, /class="issues-card"/, "retained issues stay readable behind the failure");
  });
});

test("a watched tab with nothing in it explains the automatic analysis", async () => {
  await withPanelModules(({ renderPanel }) => {
    const html = renderPanel({
      scope: sessionScope,
      state: { ...idleState, sessions: [watchRow] },
    });
    assert.match(html, /No issues yet/);
    assert.match(html, /New messages in this conversation are analysed automatically\./);
    assert.doesNotMatch(html, /class="issues-card"/);
  });
});

test("the all scope explains how to start when nothing is watched", async () => {
  await withPanelModules(({ renderPanel }) => {
    const html = renderPanel({ scope: { kind: "all" }, state: idleState });
    assert.match(html, /No watched conversations/);
    assert.match(html, /Watch a conversation or analyse the open one to start\./);
  });
});

test("actions and evidence jumps forward their intents", async () => {
  await withPanelModules(async () => {
    const source = await readFile(
      new URL("../src/features/wechat/issues/IssuesPanel.tsx", import.meta.url),
      "utf8",
    );
    assert.match(source, /onClick=\{\(\) => onSetStatus\(issue\.id, "done"\)\}/);
    assert.match(source, /onClick=\{\(\) => onJump\(issue, point\.messageId\)\}/);
    assert.match(
      source,
      /onClick=\{\(\) => onSetWatch\(scope\.sessionId, scope\.sessionTitle, true\)\}/,
      "the unwatched state forwards the watch intent for its own conversation",
    );
    assert.match(
      source,
      /onClick=\{\(\) => onAnalyze\(scope\.sessionId, scope\.sessionTitle\)\}/,
      "analysis forwards the scoped conversation",
    );
  });
});
