/**
 * Issues panel presentation.
 *
 * `IssuesPanel` is the SSR seam for the side panel's issues destination: one
 * `WechatIssuesState` snapshot plus the scope, the engine flag, and intent
 * callbacks, so every state — engine off, the first load, not watched, watched
 * with grouped issues, doubt/follow-up/auto-done badges, a stable failure, an
 * empty tab, the last analysis moment — renders from props with the real
 * English catalog. Server rendering runs no handlers, so the action and
 * evidence-jump wiring is pinned at the source, the same way the other
 * workbench surfaces pin their event wiring instead of simulating clicks.
 * `groupIssuesByStatus` is exported and exercised directly: the tab counts are
 * the grouping's only rendering, so the split runs as a unit grid too.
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
  loadedOnce: false,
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
    const { IssuesPanel, groupIssuesByStatus } = await server.ssrLoadModule(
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
            onSetStatus: () => undefined,
            onJump: () => undefined,
            ...props,
          }),
        ),
      );
    return await run({ renderPanel, groupIssuesByStatus });
  } finally {
    await server.close();
  }
}

test("an unwatched conversation explains watching and offers analyse", async () => {
  await withPanelModules(({ renderPanel }) => {
    const html = renderPanel({ scope: unwatchedScope, state: idleState });
    assert.match(html, /Not watched yet/);
    assert.match(html, /Watch this conversation to extract issues from new messages, or analyse it once now\./);
    // Watching is the reading pane head's chip; the panel keeps only the
    // one-off analysis action, so the intent has a single entry point.
    assert.doesNotMatch(html, /<button[^>]*>Watch this conversation<\/button>/);
    assert.match(html, /<button[^>]*>Analyse now<\/button>/);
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

test("a recorded analysis failure stays visible while issues are listed", async () => {
  await withPanelModules(({ renderPanel }) => {
    const html = renderPanel({
      scope: sessionScope,
      state: {
        ...stateWithIssues,
        sessions: [{ ...watchRow, lastError: "LLM_FAILED" }],
      },
    });
    assert.match(html, /Last analysis failed/);
    assert.match(html, /<code>LLM_FAILED<\/code>/);
    assert.match(html, /Cracked lid on delivery/, "the issues stay readable behind the notice");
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
    // Watch rows without any issue still leave the whole all-scope list
    // empty, so the start copy stays and the neutral tab copy stays out.
    const watched = renderPanel({
      scope: { kind: "all" },
      state: { ...idleState, sessions: [watchRow] },
    });
    assert.match(watched, /No watched conversations/);
    assert.doesNotMatch(watched, /Nothing here/);
  });
});

test("the first load says it is loading instead of flashing the unwatched state", async () => {
  await withPanelModules(({ renderPanel }) => {
    const loadingState = { ...idleState, loading: true, loadedOnce: false };
    const session = renderPanel({ scope: unwatchedScope, state: loadingState });
    assert.match(
      session,
      /class="private-domain-loading" role="status">Loading issues…</,
      "the first refresh owns the body",
    );
    assert.doesNotMatch(session, /Not watched yet/, "the unwatched state waits for the watch answer");
    assert.doesNotMatch(session, /Watch this conversation<\/button>/);

    const all = renderPanel({ scope: { kind: "all" }, state: loadingState });
    assert.match(all, /Loading issues…/);
    assert.doesNotMatch(all, /No watched conversations/, "the global empty state waits too");

    // Retained watch rows prove the answer already arrived: a refresh in
    // flight keeps the real state instead of swapping in the loading note.
    const retained = renderPanel({
      scope: unwatchedScope,
      state: { ...idleState, loading: true, loadedOnce: true, sessions: [watchRow] },
    });
    assert.doesNotMatch(retained, /Loading issues…/);
    assert.match(retained, /Not watched yet/);

    // A disabled engine explains its switch without waiting for data.
    const engineOff = renderPanel({
      scope: unwatchedScope,
      state: loadingState,
      engineEnabled: false,
    });
    assert.match(engineOff, /Smart issues are off/);
    assert.doesNotMatch(engineOff, /Loading issues…/);
  });
});

test("a later poll on an empty account keeps its real state instead of the loading note", async () => {
  await withPanelModules(({ renderPanel }) => {
    // The first refresh already answered with no watch rows and no issues;
    // the next 60 s poll raises `loading` again. Because the account loaded
    // once, the real states must stay instead of flashing the note each tick.
    const poll = { ...idleState, loading: true, loadedOnce: true };
    const session = renderPanel({ scope: unwatchedScope, state: poll });
    assert.doesNotMatch(session, /Loading issues…/, "a poll is not a first load");
    assert.match(session, /Not watched yet/);

    const all = renderPanel({ scope: { kind: "all" }, state: poll });
    assert.doesNotMatch(all, /Loading issues…/, "the global empty state survives the poll");
    assert.match(all, /No watched conversations/);
  });
});

test("all-scope cards name their conversation", async () => {
  await withPanelModules(({ renderPanel }) => {
    const all = renderPanel({ scope: { kind: "all" }, state: stateWithIssues });
    assert.match(
      all,
      /class="issues-session">Studio group</,
      "the card names the conversation it came from",
    );
    assert.match(all, /class="issues-card"/);
    const session = renderPanel({ scope: sessionScope, state: stateWithIssues });
    assert.doesNotMatch(
      session,
      /class="issues-session"/,
      "a single-conversation scope needs no name on every card",
    );
  });
});

test("an empty tab in the all scope says nothing is in this tab", async () => {
  await withPanelModules(({ renderPanel }) => {
    const html = renderPanel({
      scope: { kind: "all" },
      state: {
        ...idleState,
        sessions: [watchRow],
        issues: [issue({ id: "done-1", status: "done" })],
      },
    });
    // The open tab is empty while Done holds one issue: the copy is neutral
    // about this tab instead of claiming nothing is watched at all.
    assert.match(html, /Nothing here/);
    assert.match(html, /No issues in this tab\./);
    assert.doesNotMatch(
      html,
      /No watched conversations/,
      "the global start copy belongs to a wholly empty all-scope list",
    );
    assert.doesNotMatch(
      html,
      /New messages in this conversation are analysed automatically\./,
      "the conversation-scoped copy stays out of the all scope",
    );
  });
});

test("the watched-empty state repeats when the conversation was last analysed", async () => {
  await withPanelModules(({ renderPanel }) => {
    const html = renderPanel({
      scope: sessionScope,
      state: {
        ...idleState,
        sessions: [{ ...watchRow, lastAnalyzedAt: Date.UTC(2026, 11, 6, 9, 45) }],
      },
    });
    assert.match(
      html,
      /class="issues-last-analyzed">Last analysed [^<]+</,
      "the empty tab carries the last analysis moment",
    );
    const plain = renderPanel({
      scope: sessionScope,
      state: { ...idleState, sessions: [watchRow] },
    });
    assert.doesNotMatch(plain, /Last analysed/, "a watch row without a moment says nothing");
  });
});

test("the watched-empty state surfaces the stored failure stamp as a muted line", async () => {
  await withPanelModules(({ renderPanel }) => {
    const failed = renderPanel({
      scope: sessionScope,
      state: {
        ...idleState,
        sessions: [
          { ...watchRow, lastAnalyzedAt: Date.UTC(2026, 11, 6, 9, 45), lastError: "LLM_TIMEOUT" },
        ],
      },
    });
    assert.match(failed, /class="issues-last-error"/);
    assert.match(failed, /Last analysis failed \(<code>LLM_TIMEOUT<\/code>\)/);
    assert.doesNotMatch(failed, /role="alert"/, "the stored stamp is a quiet line, not an alert");
    assert.match(failed, /Last analysed/, "the last analysis moment stays beside the stamp");

    const plain = renderPanel({
      scope: sessionScope,
      state: { ...idleState, sessions: [watchRow] },
    });
    assert.doesNotMatch(plain, /class="issues-last-error"/, "a watch row without a stamp says nothing");

    // The host serializes an absent stamp as `lastError: null` (an optional
    // Rust string without `skip_serializing_if`); a healthy or never-run watch
    // row must not render "Last analysis failed ()" with an empty code.
    const healthy = renderPanel({
      scope: sessionScope,
      state: {
        ...idleState,
        sessions: [
          { ...watchRow, lastAnalyzedAt: Date.UTC(2026, 11, 6, 9, 45), lastError: null },
        ],
      },
    });
    assert.doesNotMatch(healthy, /class="issues-last-error"/, "a null stamp is not a failure");
    assert.doesNotMatch(healthy, /Last analysis failed/, "the empty-code failure line stays out");
    assert.match(healthy, /Last analysed/, "the healthy row still shows its last analysis moment");

    // An IPC failure keeps its alert and the stored stamp still shows: the
    // two failures describe different things.
    const both = renderPanel({
      scope: sessionScope,
      state: {
        ...idleState,
        sessions: [{ ...watchRow, lastError: "LLM_FAILED" }],
        errorCode: "WATCH_FAILED",
      },
    });
    assert.match(both, /role="alert"/);
    assert.match(both, /<code>WATCH_FAILED<\/code>/);
    assert.match(both, /class="issues-last-error"/);
  });
});

test("groupIssuesByStatus splits by stored status and archived rows leave the tabs", async () => {
  await withPanelModules(({ groupIssuesByStatus }) => {
    const groups = groupIssuesByStatus([
      issue({ id: "open-1" }),
      issue({ id: "open-2", doubt: true }),
      issue({ id: "done-1", status: "done" }),
      issue({ id: "stalled-1", status: "stalled" }),
      issue({ id: "archived-1", status: "archived" }),
    ]);
    assert.deepEqual(groups.open.map((row) => row.id), ["open-1", "open-2"]);
    assert.deepEqual(groups.done.map((row) => row.id), ["done-1"]);
    assert.deepEqual(groups.stalled.map((row) => row.id), ["stalled-1"]);
    assert.deepEqual(
      Object.keys(groups).sort(),
      ["done", "open", "stalled"],
      "an archived issue gets no tab",
    );
    assert.equal(groups.open[1].doubt, true, "a doubtful open issue stays in the open group");
  });
});

test("the tabs count their own group", async () => {
  await withPanelModules(({ renderPanel }) => {
    const html = renderPanel({
      scope: sessionScope,
      state: {
        ...idleState,
        sessions: [watchRow],
        issues: [
          issue({ id: "open-1" }),
          issue({ id: "open-2", doubt: true }),
          issue({ id: "done-1", status: "done" }),
          issue({ id: "stalled-1", status: "stalled" }),
          issue({ id: "archived-1", status: "archived", title: "Dismissed thread" }),
        ],
      },
    });
    assert.match(html, /role="tab"[^>]*>Open<span class="issues-tab-count">2<\/span>/);
    assert.match(html, /role="tab"[^>]*>Done<span class="issues-tab-count">1<\/span>/);
    assert.match(html, /role="tab"[^>]*>Stalled<span class="issues-tab-count">1<\/span>/);
    assert.doesNotMatch(html, /Dismissed thread/, "an archived issue leaves every tab");
  });
});

test("the tab strip and its panel are wired with ids", async () => {
  await withPanelModules(({ renderPanel }) => {
    const html = renderPanel({ scope: sessionScope, state: stateWithIssues });
    assert.match(html, /role="tablist"/);
    for (const key of ["open", "done", "stalled"]) {
      assert.match(
        html,
        new RegExp(
          `role="tab" id="wechat-issues-tab-${key}" aria-controls="wechat-issues-body"`,
        ),
        `${key} names the body it controls`,
      );
    }
    assert.match(html, /aria-selected="true"[^>]*>Open/, "the open tab starts selected");
    assert.match(
      html,
      /id="wechat-issues-body" role="tabpanel" aria-labelledby="wechat-issues-tab-open"/,
      "the body names its active tab",
    );
    assert.equal((html.match(/role="tab"/g) ?? []).length, 3);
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
      /onClick=\{\(\) => onAnalyze\(scope\.sessionId, scope\.sessionTitle\)\}/,
      "analysis forwards the scoped conversation",
    );
  });
});

test("an evidence-free poll renders the card without an empty evidence list", async () => {
  await withPanelModules(({ renderPanel }) => {
    const html = renderPanel({
      scope: sessionScope,
      state: { ...stateWithIssues, issues: [issue({ evidence: [] })] },
    });
    assert.match(html, /class="issues-card"/);
    assert.doesNotMatch(html, /issues-evidence/);
  });
});

