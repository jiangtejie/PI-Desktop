/**
 * Conversations workbench: the connected two-pane body.
 *
 * `ConversationsWorkbenchView` is the presentational SSR seam: it takes one
 * synthetic `ConversationsState` and renders the session column plus the
 * reading pane for the active session, so every combined state is reachable
 * without the preload bridge or the controller. The reading pane follows the
 * state's `activeSession` summary, not the filtered list: a search that hides
 * the open session narrows the column without taking the thread down. The
 * session column also carries the message-body search results and their own
 * loading and hint fields; selecting a hit opens its session through the
 * container, which supplies the hit's title because a hit is not a list row. Server
 * rendering runs no effects, so this file never exercises async loading or
 * stale-selection behavior — that stays with the controller tests. Where the
 * contract is an event wiring (row selection, Retry, the 200 ms search
 * debounce) the assertion is an explicit source check, not a simulated click
 * or timer, and it says so.
 *
 * `conversationsConnectionKey` is the workbench's remount identity: a Settings
 * reconnect or key replacement changes the status fields it reads, so the
 * surface remounts the workbench and reloads instead of showing the previous
 * connection's sessions.
 *
 * Only synthetic sessions and messages are used; no account data, keys, or
 * real message bodies.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
// The English catalog is the copy source for these frames; read it from source
// (Node strips the types, as in the other suites) so the suite never asserts
// against the package's built `dist`, which lags behind a catalog change.
import { en } from "../../../packages/i18n/src/locales/en/index.ts";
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
const GROUP = {
  id: "group-1",
  title: "Studio group",
  kind: "group",
  unread: 3,
  lastMessageAt: Date.UTC(2026, 11, 4, 9, 30),
};

const MESSAGE_DIRECT = {
  id: "direct-1:1",
  sessionId: DIRECT.id,
  sender: "Li Wei",
  kind: "text",
  text: "See you at six.",
  createdAt: Date.UTC(2026, 11, 5, 9, 42),
};
const MESSAGE_GROUP = {
  id: "group-1:1",
  sessionId: GROUP.id,
  sender: "Chen Yu",
  kind: "text",
  text: "The studio opens at nine.",
  createdAt: Date.UTC(2026, 11, 4, 9, 20),
};

// A message-body hit from the FTS index: the hit carries its session pair and
// the matched message's sender, snippet, and moment.
const HIT_GROUP = {
  sessionId: GROUP.id,
  sessionTitle: GROUP.title,
  sender: MESSAGE_GROUP.sender,
  snippet: MESSAGE_GROUP.text,
  createdAt: MESSAGE_GROUP.createdAt,
};

const COVERAGE = {
  layer: "db-keys",
  matched: 3,
  total: 4,
  missing: ["message/message_1.db"],
  invalid: [],
  skipped: [],
  required: { session: true, contact: true, message: true },
  ok: false,
  partial: true,
};

const FULL_COVERAGE = {
  ...COVERAGE,
  matched: 4,
  missing: [],
  ok: true,
  partial: false,
};

/** The controller snapshot a caller would hand the workbench view. */
function conversationsState(overrides = {}) {
  return {
    sessions: [],
    sessionsLoading: false,
    activeSessionId: null,
    activeSession: null,
    messages: [],
    messagesLoading: false,
    coverage: null,
    sessionsErrorCode: null,
    messagesErrorCode: null,
    messageHits: [],
    messageSearchLoading: false,
    messageSearchErrorCode: null,
    messageLimit: 100,
    loadingOlder: false,
    olderErrorCode: null,
    messageFocusAt: null,
    focusMessageId: null,
    ...overrides,
  };
}

function viewProps(state) {
  return {
    state,
    searchQuery: "",
    onSearchQueryChange: () => undefined,
    onSelect: () => undefined,
    onSelectMessageHit: () => undefined,
    onRetry: () => undefined,
    canLoadOlder: false,
    loadingOlder: false,
    olderErrorCode: null,
    onLoadOlder: () => undefined,
  };
}

async function withWorkbenchModules(run) {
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
    const { ConversationsWorkbench, ConversationsWorkbenchView, deriveCanLoadOlder, deriveIssueCounts, deriveIssueBadgeCount, deriveWatchToggleAvailable } =
      await server.ssrLoadModule(
        "/src/features/wechat/conversations/ConversationsWorkbench.tsx",
      );
    const { conversationsConnectionKey } = await server.ssrLoadModule(
      "/src/features/wechat/conversations/ConversationsSurface.tsx",
    );
    const { WechatCoverageNotice } = await server.ssrLoadModule(
      "/src/features/wechat/conversations/WechatCoverageNotice.tsx",
    );
    // The send row reads its enabled/paused flags from the persisted settings
    // snapshot; SSR reads the store's initial state, so a frame that needs the
    // row seeds that snapshot instead of mounting the preload bridge.
    const { useAppStore } = await server.ssrLoadModule(
      "/src/stores/app-store.ts",
    );
    const i18n = createInstance();
    await i18n.init({
      lng: "en",
      resources: { en: { translation: en } },
      interpolation: { escapeValue: false },
    });
    const render = (Component, props = {}) =>
      renderToStaticMarkup(
        createElement(I18nextProvider, { i18n }, createElement(Component, props)),
      );
    return await run({
      render,
      ConversationsWorkbench,
      ConversationsWorkbenchView,
      deriveCanLoadOlder,
      deriveIssueCounts,
      deriveIssueBadgeCount,
      deriveWatchToggleAvailable,
      conversationsConnectionKey,
      WechatCoverageNotice,
      useAppStore,
    });
  } finally {
    await server.close();
  }
}

test("the workbench renders the session column and the active thread from one snapshot", async () => {
  await withWorkbenchModules(({ render, ConversationsWorkbenchView }) => {
    const html = render(
      ConversationsWorkbenchView,
      viewProps(
        conversationsState({
          sessions: [DIRECT, GROUP],
          activeSessionId: DIRECT.id,
          activeSession: DIRECT,
          messages: [MESSAGE_DIRECT],
        }),
      ),
    );
    assert.match(html, /class="conversations-workbench"/);
    // The panes share one row inside the workbench column; the coverage
    // banner (when present) is the workbench's own row above them.
    assert.match(
      html,
      /class="conversations-workbench"[\s\S]*class="conversations-workbench-panes"[\s\S]*class="conversation-list"[\s\S]*class="conversation-thread/,
    );
    assert.match(html, /Li Wei/, "every session row renders from the snapshot");
    assert.match(html, /Studio group/);
    assert.equal(
      (html.match(/aria-current="true"/g) ?? []).length,
      1,
      "only the active row is current",
    );
    assert.match(html, /<h2[^>]*>Li Wei<\/h2>/, "the active session heads the thread");
    assert.match(html, /See you at six\./);
    assert.doesNotMatch(html, /The studio opens at nine\./, "the inactive thread is not rendered");
  });
});

test("the view threads the caller's search field into the session column", async () => {
  await withWorkbenchModules(({ render, ConversationsWorkbenchView }) => {
    // The view is the pass-through seam: the container owns the typed text,
    // and the session column renders it as the controlled search value.
    const html = render(ConversationsWorkbenchView, {
      ...viewProps(
        conversationsState({
          sessions: [DIRECT, GROUP],
          activeSessionId: DIRECT.id,
          activeSession: DIRECT,
          messages: [MESSAGE_DIRECT],
        }),
      ),
      searchQuery: "li",
    });
    assert.match(html, /<input[^>]*value="li"/, "the field shows the container's text");
    assert.match(html, /aria-label="Search conversations"/);
    assert.doesNotMatch(html, /No matching conversations/, "retained rows are not a search miss");
  });
});

test("the view threads message hits into the session column, not the reading pane", async () => {
  await withWorkbenchModules(({ render, ConversationsWorkbenchView }) => {
    const html = render(
      ConversationsWorkbenchView,
      {
        ...viewProps(
          conversationsState({
            sessions: [DIRECT, GROUP],
            activeSessionId: DIRECT.id,
            activeSession: DIRECT,
            messages: [MESSAGE_DIRECT],
            messageHits: [HIT_GROUP],
          }),
        ),
        searchQuery: "nine",
      },
    );
    const list = html.slice(
      html.indexOf('class="conversation-list"'),
      html.indexOf('class="conversation-thread'),
    );
    assert.ok(list, "the session column renders");
    assert.match(list, /<h3[^>]*>Conversations<\/h3>/);
    assert.match(list, /<h3[^>]*>Messages<\/h3>/);
    assert.match(list, /Studio group/, "the hit names its session");
    assert.match(list, /Chen Yu/, "the hit names the sender");
    assert.match(
      list,
      /The studio opens at <mark class="conversation-search-mark">nine<\/mark>\./,
      "the hit renders its snippet with the query marked",
    );
    assert.match(list, /class="conversation-list-results"/, "both sections ride one scroller");
    // The hit belongs to the session column only; the reading pane keeps its
    // own thread for the open session.
    assert.doesNotMatch(
      html.slice(html.indexOf('class="conversation-thread')),
      /The studio opens at/,
      "the hit snippet never leaks into the reading pane",
    );
    assert.match(html, /See you at six\./);
  });
});

test("a message-search failure stays a muted note in the session column", async () => {
  await withWorkbenchModules(({ render, ConversationsWorkbenchView }) => {
    const html = render(
      ConversationsWorkbenchView,
      {
        ...viewProps(
          conversationsState({
            sessions: [DIRECT],
            activeSessionId: DIRECT.id,
            activeSession: DIRECT,
            messages: [MESSAGE_DIRECT],
            messageSearchErrorCode: "WECHAT_INDEX_NOT_READY",
          }),
        ),
        searchQuery: "nine",
      },
    );
    assert.match(html, /Message search is unavailable on this account\./);
    assert.equal(
      (html.match(/role="alert"/g) ?? []).length,
      0,
      "an index hint never paints as the list failure",
    );
    assert.match(html, /Li Wei/, "the session rows keep rendering");
    assert.match(html, /See you at six\./, "the reading pane is untouched");
  });
});

test("the assistant slot closes the panes row, after the reading pane", async () => {
  await withWorkbenchModules(({ render, ConversationsWorkbenchView }) => {
    const html = render(ConversationsWorkbenchView, {
      ...viewProps(
        conversationsState({
          sessions: [DIRECT, GROUP],
          activeSessionId: DIRECT.id,
          activeSession: DIRECT,
          messages: [MESSAGE_DIRECT],
        }),
      ),
      assistant: createElement("span", { className: "assistant-slot" }, "assistant-slot"),
    });
    assert.match(html, /class="assistant-slot"/);
    assert.ok(
      html.indexOf('class="conversation-thread') < html.indexOf('class="assistant-slot"'),
      "the assistant renders after the reading pane",
    );
    // The view hands the assistant to the panes row, never beside it: the
    // below-1100px overlay anchors to `.conversations-workbench-panes`, so the
    // slot must be its last child. The workbench closes right after the row.
    assert.match(
      html,
      /<span class="assistant-slot">assistant-slot<\/span><\/div><\/div>$/,
      "the assistant is the panes' last child",
    );

    // Without the slot the workbench is unchanged: the assistant is optional.
    const bare = render(ConversationsWorkbenchView, viewProps(conversationsState()));
    assert.doesNotMatch(bare, /assistant-slot/);
    assert.match(bare, /class="conversations-workbench-panes"/);
  });
});

test("the container starts with no side panel and no permanent rail", async () => {
  await withWorkbenchModules(({ render, ConversationsWorkbench }) => {
    // Server rendering runs no effects: this is the container's first frame
    // with a fake data API and an explicit connection identity. The side panel
    // starts closed and renders nothing; the destinations live in context —
    // the reading pane's head for an open conversation, the session column's
    // head (the all-scope issues entry) while none is open.
    const calls = [];
    const fakeApi = {
      ensureConnected: async () => {
        calls.push("ensureConnected");
        return { state: "connected", configured: true, platformSupported: true };
      },
      sessions: async () => {
        calls.push("sessions");
        return { sessions: [] };
      },
      messages: async (query) => {
        calls.push(`messages:${query.sessionId}`);
        return { messages: [] };
      },
    };
    const html = render(ConversationsWorkbench, { connectionKey: "acct:1", api: fakeApi });
    assert.match(html, /class="conversations-workbench"/);
    assert.match(html, /class="conversation-thread/);
    assert.doesNotMatch(html, /assistant-panel-rail/, "no permanent rail exists");
    assert.doesNotMatch(html, /class="assistant-panel/, "no open panel before the user asks");
    assert.doesNotMatch(html, /role="tablist"/, "the tabs only exist while the panel is open");
    // With no open conversation the session column's head carries the
    // all-scope issues entry instead.
    assert.match(html, /class="conversation-list-issues-toggle"/);
    assert.match(html, /aria-label="Smart issues"/);
    assert.deepEqual(calls, [], "server rendering never reaches the data API");
  });
});

test("the coverage banner renders once above both panes, including with a neutral thread", async () => {
  await withWorkbenchModules(
    ({ render, ConversationsWorkbenchView, WechatCoverageNotice }) => {
      // Partial keys are a workbench-level warning: one banner above the
      // panes, never one copy in the session column and another in the thread.
      const selected = render(
        ConversationsWorkbenchView,
        viewProps(
          conversationsState({
            sessions: [DIRECT, GROUP],
            activeSessionId: DIRECT.id,
            activeSession: DIRECT,
            messages: [MESSAGE_DIRECT],
            coverage: COVERAGE,
          }),
        ),
      );
      assert.equal(
        (selected.match(/Keys cover 3 of 4 databases\./g) ?? []).length,
        1,
        "the banner renders exactly once",
      );
      assert.equal(
        (selected.match(/class="[^"]*wechat-coverage-notice[^"]*"/g) ?? []).length,
        1,
      );
      assert.ok(
        selected.indexOf("Keys cover") < selected.indexOf('class="conversations-workbench-panes"'),
        "the banner sits above the panes",
      );

      // A neutral reading pane has nothing selected to explain, yet the
      // workbench-level banner still renders exactly once.
      const neutral = render(
        ConversationsWorkbenchView,
        viewProps(conversationsState({ coverage: COVERAGE })),
      );
      assert.match(neutral, /Select a conversation/);
      assert.equal((neutral.match(/Keys cover 3 of 4 databases\./g) ?? []).length, 1);

      // The shared notice itself stays silent unless coverage is partial.
      const partial = render(WechatCoverageNotice, { coverage: COVERAGE });
      assert.match(partial, /role="status"/);
      assert.match(partial, /Keys cover 3 of 4 databases\./);
      assert.equal(render(WechatCoverageNotice, {}), "", "absent coverage renders nothing");
      assert.equal(
        render(WechatCoverageNotice, { coverage: null }),
        "",
        "a missing snapshot is still loading",
      );
      assert.equal(
        render(WechatCoverageNotice, { coverage: FULL_COVERAGE }),
        "",
        "complete coverage has nothing to explain",
      );
    },
  );
});

test("another active session re-derives the thread instead of reusing the previous render", async () => {
  await withWorkbenchModules(({ render, ConversationsWorkbenchView }) => {
    const sessions = [DIRECT, GROUP];
    const first = render(
      ConversationsWorkbenchView,
      viewProps(
        conversationsState({
          sessions,
          activeSessionId: DIRECT.id,
          activeSession: DIRECT,
          messages: [MESSAGE_DIRECT],
        }),
      ),
    );
    assert.match(first, /See you at six\./);

    // A render is a pure function of the snapshot: changing activeSession
    // changes the thread, so a stale thread cannot survive the switch.
    const second = render(
      ConversationsWorkbenchView,
      viewProps(
        conversationsState({
          sessions,
          activeSessionId: GROUP.id,
          activeSession: GROUP,
          messages: [MESSAGE_GROUP],
        }),
      ),
    );
    assert.match(second, /<h2[^>]*>Studio group<\/h2>/);
    assert.match(second, /The studio opens at nine\./);
    assert.doesNotMatch(second, /See you at six\./, "the previous thread does not survive the switch");
    const items = [...second.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((match) => match[1]);
    assert.doesNotMatch(items[0], /aria-current="true"/, "the first row is no longer current");
    assert.match(items[1], /aria-current="true"/, "the new active row is current");
  });
});

test("a search that filters the open session out keeps its thread on screen", async () => {
  await withWorkbenchModules(({ render, ConversationsWorkbenchView }) => {
    // Search changes only the list: the controller keeps the open session's
    // summary even when the filtered rows no longer contain it, so the reading
    // pane must not go neutral while the search is on screen.
    const html = render(
      ConversationsWorkbenchView,
      viewProps(
        conversationsState({
          sessions: [GROUP],
          activeSessionId: DIRECT.id,
          activeSession: DIRECT,
          messages: [MESSAGE_DIRECT],
        }),
      ),
    );
    const list =
      html.match(/<section class="conversation-list"[\s\S]*?<\/section>/)?.[0] ?? "";
    assert.ok(list, "the session column renders");
    assert.match(list, /Studio group/, "the filtered row renders");
    assert.doesNotMatch(list, /Li Wei/, "the filtered-out row is gone from the column");
    assert.doesNotMatch(list, /aria-current="true"/, "no filtered row is the active row");
    assert.match(html, /<h2[^>]*>Li Wei<\/h2>/, "the open thread keeps its heading");
    assert.match(html, /See you at six\./, "the open thread keeps its messages");
    assert.doesNotMatch(html, /Select a conversation/, "the reading pane never goes neutral");
  });
});

test("each pane renders only its own failure through the shared notice with Retry", async () => {
  await withWorkbenchModules(({ render, ConversationsWorkbenchView }) => {
    const listFailure = render(
      ConversationsWorkbenchView,
      viewProps(
        conversationsState({
          sessions: [DIRECT, GROUP],
          activeSessionId: DIRECT.id,
          activeSession: DIRECT,
          messages: [MESSAGE_DIRECT],
          sessionsErrorCode: "WECHAT_KEY_PARTIAL",
        }),
      ),
    );
    assert.equal((listFailure.match(/role="alert"/g) ?? []).length, 1);
    assert.match(listFailure, /<code>WECHAT_KEY_PARTIAL<\/code>/);
    assert.match(listFailure, /Only some databases could be decrypted/);
    assert.match(listFailure, /<button[^>]*>[\s\S]*?Retry<\/button>/, "the notice offers Retry");
    assert.ok(
      listFailure.indexOf("WECHAT_KEY_PARTIAL") <
        listFailure.indexOf('class="conversation-thread"'),
      "the list failure renders in the session column, not the reading pane",
    );

    const threadFailure = render(
      ConversationsWorkbenchView,
      viewProps(
        conversationsState({
          sessions: [DIRECT, GROUP],
          activeSessionId: DIRECT.id,
          activeSession: DIRECT,
          messages: [MESSAGE_DIRECT],
          messagesErrorCode: "WECHAT_TIMEOUT",
        }),
      ),
    );
    assert.equal(
      (threadFailure.match(/role="alert"/g) ?? []).length,
      1,
      "only the reading pane shows the failure",
    );
    assert.match(threadFailure, /<code>WECHAT_TIMEOUT<\/code>/);
    assert.match(threadFailure, /did not answer in time/);
    assert.ok(
      threadFailure.indexOf("WECHAT_TIMEOUT") >
        threadFailure.indexOf('class="conversation-thread"'),
      "the thread failure renders in the reading pane, not the session column",
    );
    assert.match(threadFailure, /See you at six\./, "a failed refresh keeps the retained row");
  });
});

test("the view threads the container's load-older fields into the reading pane", async () => {
  await withWorkbenchModules(({ render, ConversationsWorkbenchView }) => {
    const state = conversationsState({
      sessions: [DIRECT],
      activeSessionId: DIRECT.id,
      activeSession: DIRECT,
      messages: [MESSAGE_DIRECT],
    });

    const wide = render(ConversationsWorkbenchView, {
      ...viewProps(state),
      canLoadOlder: true,
    });
    assert.match(wide, /Load older messages/);
    assert.ok(
      wide.indexOf("Load older messages") < wide.indexOf("See you at six."),
      "the action sits above the thread rows",
    );

    // The view renders only what the container derived: the snapshot alone is
    // not enough to offer a wider window.
    const exhausted = render(ConversationsWorkbenchView, viewProps(state));
    assert.doesNotMatch(exhausted, /Load older messages/);
    assert.match(exhausted, /See you at six\./);

    const busy = render(ConversationsWorkbenchView, {
      ...viewProps(state),
      canLoadOlder: true,
      loadingOlder: true,
    });
    assert.match(busy, /Loading older messages…/);
    assert.match(busy, /<button[^>]*disabled[^>]*>[\s\S]*?Load older messages/);
    assert.match(busy, /See you at six\./, "a busy older read keeps the retained rows");

    const failed = render(ConversationsWorkbenchView, {
      ...viewProps(state),
      canLoadOlder: true,
      olderErrorCode: "WECHAT_TIMEOUT",
    });
    assert.match(failed, /<code>WECHAT_TIMEOUT<\/code>/);
    assert.match(failed, /<button[^>]*>[\s\S]*?Retry/);
    assert.equal(
      (failed.match(/role="alert"/g) ?? []).length,
      0,
      "an older failure never paints the pane alert",
    );
    assert.match(failed, /See you at six\./);
  });
});

test("the view threads a focus window into the reading pane", async () => {
  await withWorkbenchModules(({ render, ConversationsWorkbenchView }) => {
    const html = render(
      ConversationsWorkbenchView,
      viewProps(
        conversationsState({
          sessions: [DIRECT],
          activeSessionId: DIRECT.id,
          activeSession: DIRECT,
          messages: [MESSAGE_DIRECT],
          messageFocusAt: Date.UTC(2026, 11, 5, 9, 42),
          focusMessageId: MESSAGE_DIRECT.id,
        }),
      ),
    );
    assert.match(html, /class="conversation-thread-focus"/);
    assert.match(html, /Showing messages around a search result\./);
    assert.match(html, /Back to latest/);
    assert.match(html, /wechat-message-focus/);
    assert.doesNotMatch(html, /Load older messages/, "focus hides older paging");
  });
});

test("the container derives the load-older flag and threads the paging fields", async () => {
  // The flag is a derivation, not controller state: it reads the snapshot's
  // window, the service cap, and the pane's and list's loading flags. The
  // wiring check is a source check for the same reason as the other event
  // wiring in this file; the derivation itself is exercised by the next test.
  const source = await readFile(
    new URL(
      "../src/features/wechat/conversations/ConversationsWorkbench.tsx",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(
    source,
    /import \{\s*MESSAGE_MAX_LIMIT,\s*type ConversationsState,\s*\} from "\.\/conversations-controller";/,
    "the derivation shares the controller's window cap",
  );
  assert.match(
    source,
    /const \{\s*state,\s*selectSession,\s*selectMessageHit,\s*clearMessageFocus,\s*search,\s*refresh,\s*loadOlder,\s*setSendInFlight,\s*refreshAfterSend,\s*\} =\s*useWechatConversations\(api\);/,
    "the container takes the controller's paging and send actions",
  );
  assert.match(
    source,
    /const canLoadOlder = deriveCanLoadOlder\(state\);/,
    "the container derives the action through the exported boundary helper",
  );
  assert.match(
    source,
    /<ConversationsWorkbenchView[\s\S]*?canLoadOlder=\{canLoadOlder\}[\s\S]*?loadingOlder=\{state\.loadingOlder\}[\s\S]*?olderErrorCode=\{state\.olderErrorCode\}[\s\S]*?onLoadOlder=\{\(\) => void loadOlder\(\)\}/,
    "the container hands the view the derived flag and the controller paging fields",
  );
  assert.match(
    source,
    /<ConversationThread[\s\S]*?canLoadOlder=\{canLoadOlder\}[\s\S]*?loadingOlder=\{loadingOlder\}[\s\S]*?olderErrorCode=\{olderErrorCode\}[\s\S]*?onLoadOlder=\{onLoadOlder\}/,
    "the view threads the paging fields into the reading pane",
  );
});

test("the load-older derivation requires a full window on an idle pane and an idle list", async () => {
  // The container itself is not server-renderable with a meaningful paging
  // state, so the snapshot grid runs against the exported derivation the
  // container calls on every render.
  await withWorkbenchModules(({ deriveCanLoadOlder }) => {
    const fullWindow = Array.from({ length: 100 }, (_, index) => ({
      ...MESSAGE_DIRECT,
      id: `direct-1:${index + 1}`,
    }));
    const base = conversationsState({
      sessions: [DIRECT],
      activeSessionId: DIRECT.id,
      activeSession: DIRECT,
      messages: fullWindow,
    });
    assert.equal(
      deriveCanLoadOlder(base),
      true,
      "a full 100-row window below the cap on an idle pane is loadable",
    );
    assert.equal(
      deriveCanLoadOlder({ ...base, sessionsLoading: true }),
      false,
      "a list refresh in flight hides the action, matching loadOlder's guard",
    );
    assert.equal(
      deriveCanLoadOlder({ ...base, messagesLoading: true }),
      false,
      "an initial or selection read hides the action",
    );
    assert.equal(
      deriveCanLoadOlder({ ...base, loadingOlder: true }),
      true,
      "the busy flag keeps the action row mounted (and disabled) while the older read runs",
    );
    assert.equal(
      deriveCanLoadOlder({ ...base, messageLimit: 500 }),
      false,
      "the service cap has no wider read",
    );
    assert.equal(
      deriveCanLoadOlder({ ...base, messages: fullWindow.slice(0, 99) }),
      false,
      "fewer rows than the window means the history is exhausted",
    );
    assert.equal(
      deriveCanLoadOlder({ ...base, messageFocusAt: 1 }),
      false,
      "a search-focus window never offers older paging",
    );
  });
});

test("the workbench forwards row selection, both retry scopes, the search field, and the per-pane errors", async () => {
  // No DOM harness exists here: SSR markup carries no handlers and runs no
  // effects, so this is an explicit wiring-expression check, not a simulated
  // click or timer. The row click and the two Retry scopes are pinned where
  // they are declared: the session column repeats the active query (else
  // reloads the whole workbench), the reading pane re-selects only the active
  // session so a failed message read never moves the selection. The search
  // wiring is pinned the same way: the container owns the typed text, waits
  // out the 200 ms debounce for later edits (the hook's mount load already
  // read the empty query, and a StrictMode replay must find nothing new to
  // request), and never clears the text on selection.
  const source = await readFile(
    new URL(
      "../src/features/wechat/conversations/ConversationsWorkbench.tsx",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(source, /useWechatConversations\(api\)/);
  assert.match(source, /onSelect=\{onSelect\}/);
  assert.match(
    source,
    /onSelect=\{\(id\) => void selectSession\(id\)\}/,
    "a row selection reaches the controller's selection",
  );
  assert.match(
    source,
    /const SEARCH_DEBOUNCE_MS = 200;/,
    "the search debounce is 200 ms",
  );
  assert.match(
    source,
    /const lastRequested = useRef\(""\);/,
    "the empty query is the mount load's request before any debounced search",
  );
  assert.match(
    source,
    /useEffect\(\(\) => \{\s*if \(query === lastRequested\.current\) return;\s*lastRequested\.current = query;\s*const handle = window\.setTimeout\(\(\) => \{\s*void search\(query\);\s*\}, SEARCH_DEBOUNCE_MS\);\s*return \(\) => window\.clearTimeout\(handle\);\s*\}, \[query, search\]\);/,
    "a StrictMode replay finds the query already requested; a later edit (including clearing back) searches after the debounce",
  );
  assert.match(
    source,
    /const retry = \(\) => \{\s*if \(state\.query\.trim\(\)\.length > 0\) \{\s*void search\(state\.query\);\s*return;\s*\}\s*void refresh\(\);\s*\};/,
    "Retry repeats the query the list belongs to, else reloads the workbench",
  );
  assert.match(
    source,
    /onRetry=\{retry\}/,
    "the view's Retry is the query-aware retry",
  );
  assert.match(
    source,
    /<ConversationsWorkbenchView[\s\S]*?searchQuery=\{query\}[\s\S]*?onSearchQueryChange=\{setQuery\}/,
    "the container hands the view its local search text",
  );
  assert.doesNotMatch(source, /setQuery\(""\)/, "selecting a row never clears the query");
  assert.match(
    source,
    /<ConversationList[\s\S]*?onRetry=\{onRetry\}/,
    "the session column keeps the view's query-aware retry",
  );
  assert.match(
    source,
    /const retryThread = \(\) => \{[\s\S]*?onSelect\(active\.id\);[\s\S]*?onRetry\(\);[\s\S]*?\};/,
    "the thread retry re-reads the active session and falls back to the full reload",
  );
  assert.match(
    source,
    /const active = state\.activeSession;/,
    "the reading pane follows the open summary, not the filtered list",
  );
  assert.match(
    source,
    /<ConversationThread[\s\S]*?onRetry=\{retryThread\}/,
    "the reading pane takes the derived retry, never the bare full reload",
  );
  assert.match(source, /errorCode=\{state\.sessionsErrorCode\}/, "the list owns its failure field");
  assert.match(source, /errorCode=\{state\.messagesErrorCode\}/, "the thread owns its failure field");

  // The partial-key coverage banner is one workbench-level row: neither pane
  // still receives a coverage prop.
  assert.match(
    source,
    /<WechatCoverageNotice coverage=\{state\.coverage\} \/>/,
    "the workbench renders the one coverage banner itself",
  );
  const listBlock = source.match(/<ConversationList[\s\S]*?\/>/)?.[0] ?? "";
  assert.doesNotMatch(listBlock, /coverage=/, "the session column no longer owns coverage");
  assert.match(
    listBlock,
    /query=\{searchQuery\}/,
    "the view hands the session column the container's search text",
  );
  assert.match(
    listBlock,
    /onQueryChange=\{onSearchQueryChange\}/,
    "typing in the session column reaches the container",
  );
  assert.match(
    listBlock,
    /messageHits=\{state\.messageHits\}/,
    "the session column renders the snapshot's message hits",
  );
  assert.match(
    listBlock,
    /messageSearchLoading=\{state\.messageSearchLoading\}/,
    "the session column owns the message search's busy state",
  );
  assert.match(
    listBlock,
    /messageSearchErrorCode=\{state\.messageSearchErrorCode\}/,
    "the session column owns the message search's hint",
  );
  assert.match(
    listBlock,
    /onSelectMessageHit=\{onSelectMessageHit\}/,
    "the view forwards hit selection to the session column",
  );
  assert.match(
    source,
    /onSelectMessageHit=\{\(hit\) => void selectMessageHit\(hit\)\}/,
    "a hit selection opens its session with the hit's own title",
  );
  const threadBlock = source.match(/<ConversationThread[\s\S]*?\/>/)?.[0] ?? "";
  assert.doesNotMatch(threadBlock, /coverage=/, "the reading pane no longer owns coverage");

  const notice = await readFile(
    new URL("../src/features/wechat/WechatActionErrorNotice.tsx", import.meta.url),
    "utf8",
  );
  assert.match(notice, /onClick=\{onRetry\}/, "the shared notice owns the Retry action");

  const list = await readFile(
    new URL("../src/features/wechat/conversations/ConversationList.tsx", import.meta.url),
    "utf8",
  );
  assert.match(list, /onClick=\{\(\) => onSelect\(session\.id\)\}/, "a row click passes its own id");
});

test("the view threads a ready suggestion through the thread into the composer preview", async () => {
  await withWorkbenchModules(({ render, ConversationsWorkbenchView, useAppStore }) => {
    // SSR reads the store's initial snapshot, so the enabled send row is
    // seeded there; this frame only needs the row to exist.
    Object.assign(useAppStore.getInitialState(), {
      settings: { wechatSendEnabled: true, wechatSendPaused: false, enterToSend: true },
    });
    const html = render(ConversationsWorkbenchView, {
      ...viewProps(
        conversationsState({
          activeSessionId: DIRECT.id,
          activeSession: DIRECT,
        }),
      ),
      sendComposer: {
        entry: {
          text: "",
          busy: false,
          status: null,
          errorCode: null,
          auditFailed: false,
          suggestBusy: false,
          suggestError: null,
          suggestion: {
            draft: "AI draft",
            providerId: "p",
            modelId: "m",
            toolCalls: 1,
          },
        },
        onTextChange: () => undefined,
        onSend: () => undefined,
        onSuggest: () => undefined,
        onCancelSuggest: () => undefined,
        onInsertSuggestion: () => undefined,
        onDismissSuggestion: () => undefined,
      },
    });
    assert.match(html, /AI draft/, "the thread carries the preview into the send row");
    assert.match(html, /p\/m/, "the preview keeps the model label");
    assert.match(html, />Insert<\/button>/);
  });
});

test("the workbench wires the suggestion store, the real title, and the final toast keys", async () => {
  // The container reads the preload bridge and no DOM harness exists here, so
  // this is an explicit wiring-expression check, matching the send wiring
  // above. The view behavior it feeds (preview, Insert, labels, error lines)
  // is covered by wechat-send-composer.test.mjs.
  const source = await readFile(
    new URL(
      "../src/features/wechat/conversations/ConversationsWorkbench.tsx",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(
    source,
    /void sendStore\.suggest\(active\.id, active\.title\)/,
    "Suggest forwards the active conversation's real title, not just its id",
  );
  assert.match(
    source,
    /void sendStore\.cancelSuggest\(state\.activeSessionId\)/,
    "Cancel aborts the run for the open conversation",
  );
  assert.match(
    source,
    /sendStore\.insertSuggestion\(state\.activeSessionId\)/,
    "Insert lands in the open conversation's draft",
  );
  assert.match(
    source,
    /sendStore\.dismissSuggestion\(state\.activeSessionId\)/,
    "Dismiss drops the open conversation's preview",
  );
  assert.match(source, /onSuggest: handleSuggest/);
  assert.match(source, /onCancelSuggest: handleCancelSuggest/);
  assert.match(source, /onInsertSuggestion: handleInsertSuggestion/);
  assert.match(source, /onDismissSuggestion: handleDismissSuggestion/);
  assert.match(source, /privateDomain\.send\.suggestReady/);
  assert.match(source, /privateDomain\.send\.suggestFailed/);
  assert.doesNotMatch(
    source,
    /privateDomain\.send\.suggest\.(?:ready|failed)/,
    "the placeholder toast keys are gone",
  );
  assert.match(
    source,
    /entry\.suggestError !== "WECHAT_SUGGEST_CANCELLED"/,
    "a replaced run stays quiet in the toast",
  );
});

test("the workbench key follows the connection identity, not the object identity", async () => {
  await withWorkbenchModules(({ conversationsConnectionKey }) => {
    const status = (overrides = {}) => ({
      state: "connected",
      configured: true,
      platformSupported: true,
      consentedAt: "2026-12-05T09:00:00.000Z",
      keyRingVersion: 2,
      ...overrides,
    });
    const key = conversationsConnectionKey(status());
    assert.equal(
      conversationsConnectionKey(status()),
      key,
      "an equal status keeps the same key, so a re-render does not remount",
    );
    assert.notEqual(
      conversationsConnectionKey(status({ consentedAt: "2026-12-05T10:00:00.000Z" })),
      key,
      "a reconnect (new consent moment) remounts the workbench",
    );
    assert.notEqual(
      conversationsConnectionKey(status({ keyRingVersion: 3 })),
      key,
      "a key replacement remounts the workbench",
    );

    const bare = { state: "connected", configured: true, platformSupported: true };
    assert.equal(
      conversationsConnectionKey({ ...bare }),
      conversationsConnectionKey({ ...bare }),
      "a status without a stored identity still yields one stable key",
    );
  });
});

test("the container hands the side panel the connection identity and the active conversation", async () => {
  // The panel's open state is React-local, so the open tabs never occur in a
  // server render; the container wiring is pinned at the source like the rest
  // of this file's event wiring. `connectionKey` is required, not an optional
  // override, because the assistant session map must be scoped to the
  // connection for the workbench's whole mount lifetime.
  const source = await readFile(
    new URL(
      "../src/features/wechat/conversations/ConversationsWorkbench.tsx",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(
    source,
    /export type ConversationsWorkbenchProps = \{[\s\S]*?connectionKey: string;[\s\S]*?\};/,
    "the workbench requires the connection identity",
  );
  assert.match(
    source,
    /import \{ WorkbenchSidePanelView \} from "\.\/WorkbenchSidePanel"/,
    "the workbench renders the presentational side panel",
  );
  assert.doesNotMatch(
    source,
    /function WorkbenchSidePanel\b/,
    "no stateful side-panel container hides the mode from its children",
  );
  assert.match(
    source,
    /const activeWechat = state\.activeSession;/,
    "the panel follows the controller's active session summary on every render",
  );
  assert.match(
    source,
    /assistant=\{[\s\S]*?<WorkbenchSidePanelView/,
    "the side panel rides the view's assistant slot",
  );
  assert.match(
    source,
    /<AssistantPanel[\s\S]*?connectionKey=\{connectionKey\}[\s\S]*?wechatSession=\{activeWechat\}/,
    "the assistant body receives the connection identity and the active conversation",
  );
  assert.match(
    source,
    /open=\{sideMode === "assistant"\}/,
    "the assistant is open only while the side panel shows its tab",
  );
  assert.match(
    source,
    /const issueBadgeCount = deriveIssueBadgeCount\(engineEnabled, issuesState\.counts\);/,
    "the badge count is derived through the exported boundary helper",
  );
  assert.match(
    source,
    /issueCount=\{issueBadgeCount\}/,
    "the panel tab count reads the engine-gated count",
  );
  assert.match(
    source,
    /threadIssueCount=\{[\s\S]*?issueCounts\[activeWechat\.id\][\s\S]*?\}/,
    "the head badge reads the open conversation's own open issues",
  );
  assert.match(
    source,
    /sidePanelOpen=\{sidePanelOpen\}[\s\S]*?onToggleSidePanel=\{toggleSidePanel\}/,
    "the reading pane's head opens and closes the panel",
  );
  assert.match(
    source,
    /allIssuesAction=\{\s*activeWechat === null/,
    "the all-scope entry exists only while no conversation is open",
  );
});

test("the container mounts the issue hook, derives open counts, and wires the panel", async () => {
  await withWorkbenchModules(({ deriveIssueCounts }) => {
    // The per-session indicator groups the hook's open rows; done, stalled,
    // and archived rows never badge a session, and a session with no open
    // issue is absent so the list can render the entry straight.
    assert.deepEqual(
      deriveIssueCounts([
        { id: "a", sessionId: "s1", status: "open" },
        { id: "b", sessionId: "s1", status: "open" },
        { id: "c", sessionId: "s2", status: "done" },
        { id: "d", sessionId: "s2", status: "stalled" },
        { id: "e", sessionId: "s3", status: "archived" },
      ]),
      { s1: 2 },
    );
    assert.deepEqual(deriveIssueCounts([]), {});
  });

  const source = await readFile(
    new URL(
      "../src/features/wechat/conversations/ConversationsWorkbench.tsx",
      import.meta.url,
    ),
    "utf8",
  );
  // One hook instance per connection: the same container that loads the
  // sessions owns the issue snapshot, so the list, the thread head, and the
  // side panel all read one state. Evidence is only requested while the
  // issues tab is actually open.
  assert.match(
    source,
    /useWechatIssues\(\{\s*connectionKey,\s*withEvidence: sidePanelOpen && sideMode === "issues",\s*\}\)/,
    "the single hook asks for evidence only while the issues panel is open",
  );
  assert.match(
    source,
    /normalizeWechatIssueSettings\(settings\?\.wechatIssues\)\.enabled === true/,
    "the engine switch comes from the persisted settings snapshot, never a new channel",
  );
  assert.match(
    source,
    /const issueCounts = deriveIssueCounts\(issuesState\.issues\);/,
    "the row indicator derives from the hook's open rows",
  );
  assert.match(
    source,
    /issuesState\.sessions\.some\(\s*\(row\) => row\.sessionId === activeWechat\.id && row\.watched,?\s*\)/,
    "the watch toggle reads the active session's watch row and treats an absent row as unwatched",
  );
  assert.match(
    source,
    /<IssuesPanel[\s\S]*?scope=\{issuesScope\}[\s\S]*?engineEnabled=\{engineEnabled\}/,
    "the panel renders from the derived scope and the engine switch",
  );
  assert.match(
    source,
    /onClose=\{\(\) => setPanelExpanded\(false\)\}/,
    "the open panel dismisses itself, even when it overlays the reading head",
  );
  assert.match(
    source,
    /const jumpToEvidence = \(issue: WechatIssue, messageId: string\) => \{[\s\S]*?void selectMessageHit\(\{\s*sessionId: issue\.sessionId,\s*sessionTitle: issue\.sessionTitle,\s*sender: point\.sender,\s*snippet: point\.snippet,\s*createdAt: point\.createdAt,\s*\}\);[\s\S]*?\};/,
    "an evidence jump reuses the message-search focus path",
  );
  assert.match(
    source,
    /onAnalyze=\{\(sessionId, sessionTitle\) =>\s*void issues\.analyze\(sessionId, sessionTitle\)\s*\}/,
    "analyse forwards the scoped conversation to the hook",
  );
  assert.match(
    source,
    /issueCounts=\{issueCounts\}/,
    "the view hands the session column the derived counts",
  );
  assert.match(
    source,
    /<ConversationsWorkbenchView[\s\S]*?issueCounts=\{issueCounts\}[\s\S]*?watched=\{watched\}[\s\S]*?onSetWatch=\{watchFromThread\}/,
    "the thread head's toggle reads the derived availability and forwards through the container",
  );
  assert.match(
    source,
    /const watchFromThread = deriveWatchToggleAvailable\(issuesState\)/,
    "the toggle's availability is derived through the exported boundary helper",
  );
});

test("the rail count and the thread toggle respect the engine switch and the first watch answer", async () => {
  // Both gates are pure derivations, so they run as a grid instead of a text
  // pin: a disabled engine counts nothing (the panel shows its settings
  // explanation, so a stale count would advertise hidden issues), and the
  // toggle stays hidden while the first watch answer is unresolved.
  await withWorkbenchModules(
    ({ deriveIssueBadgeCount, deriveWatchToggleAvailable }) => {
      const counts = { open: 3, done: 1, stalled: 0, archived: 0 };
      assert.equal(deriveIssueBadgeCount(true, counts), 3, "an enabled engine counts its open issues");
      assert.equal(deriveIssueBadgeCount(true, null), 0, "an unresolved count is zero");
      assert.equal(deriveIssueBadgeCount(false, counts), 0, "a disabled engine hides the badge");
      assert.equal(deriveIssueBadgeCount(false, null), 0);

      assert.equal(
        deriveWatchToggleAvailable({ loading: true, loadedOnce: false, sessions: [] }),
        false,
        "the first refresh with nothing retained withholds the toggle",
      );
      assert.equal(
        deriveWatchToggleAvailable({
          loading: true,
          loadedOnce: true,
          sessions: [],
        }),
        true,
        "an account that already answered keeps its toggle through a poll",
      );
      assert.equal(
        deriveWatchToggleAvailable({
          loading: true,
          loadedOnce: false,
          sessions: [{ sessionId: "s1", watched: true }],
        }),
        true,
        "retained watch rows mean the flag is known even while a refresh runs",
      );
      assert.equal(
        deriveWatchToggleAvailable({ loading: false, loadedOnce: false, sessions: [] }),
        true,
        "an answered empty watch list genuinely means unwatched",
      );
    },
  );
});

test("the view threads the issue props to the session column and the thread", async () => {
  await withWorkbenchModules(({ render, ConversationsWorkbenchView }) => {
    const html = render(ConversationsWorkbenchView, {
      ...viewProps(
        conversationsState({
          sessions: [DIRECT, GROUP],
          activeSessionId: DIRECT.id,
          activeSession: DIRECT,
          messages: [MESSAGE_DIRECT],
        }),
      ),
      issueCounts: { [DIRECT.id]: 3 },
      watched: true,
      onSetWatch: () => undefined,
    });
    const list =
      html.match(/<section class="conversation-list"[\s\S]*?<\/section>/)?.[0] ?? "";
    assert.match(
      list,
      /class="conversation-row-issue-count"><span class="conversation-issue-label">Open issues: 3<\/span><span aria-hidden="true">3<\/span></,
      "the active row carries its open-issue count",
    );
    assert.match(
      html,
      /class="[^"]*conversation-thread-watch is-watched[^"]*"[^>]*aria-pressed="true"[^>]*>[\s\S]*?Stop watching<\/button>/,
      "the thread head shows the watched state",
    );
    const bare = render(
      ConversationsWorkbenchView,
      viewProps(
        conversationsState({
          sessions: [DIRECT],
          activeSessionId: DIRECT.id,
          activeSession: DIRECT,
          messages: [MESSAGE_DIRECT],
        }),
      ),
    );
    assert.doesNotMatch(bare, /conversation-row-issue-count/, "no counts means no indicator");
    assert.doesNotMatch(bare, /Watch this conversation|Stop watching/, "no callback means no toggle");
  });
});

test("the workbench owns the side panel's open and mode state", async () => {
  // The assistant child must react to the active mode, so the state cannot
  // live inside the panel: this pins the lift the composition depends on.
  const source = await readFile(
    new URL(
      "../src/features/wechat/conversations/ConversationsWorkbench.tsx",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(
    source,
    /const sidePanelMemoryKey = `\$\{connectionKey\}:right-panel`/,
    "each connection remembers its own panel, under its own key",
  );
  assert.match(
    source,
    /useState\(\(\) =>\s*readAssistantPanelExpanded\(sidePanelMemoryKey\),?\s*\)/,
    "a remount restores the connection's remembered expansion",
  );
  assert.match(
    source,
    /const setPanelExpanded = \(next: boolean\) => \{[\s\S]*?writeAssistantPanelExpanded\(sidePanelMemoryKey, next\);[\s\S]*?setSidePanelOpen\(next\);/,
    "each toggle records the new expansion and applies it",
  );
  assert.match(source, /const toggleSidePanel = \(\) => setPanelExpanded\(!sidePanelOpen\)/);
  assert.match(source, /const toggleAllIssues = \(\) => \{/);
  assert.match(
    source,
    /writeAssistantPanelExpanded\(sidePanelMemoryKey, next\)/,
    "each toggle records the new expansion",
  );
  assert.match(
    source,
    /useState<SidePanelMode>\("issues"\)/,
    "the issues destination is the default mode",
  );
  assert.match(source, /onModeChange=\{setSideMode\}/, "the tabs drive the mode");
  assert.doesNotMatch(
    source,
    /localStorage|sessionStorage/,
    "the panel never writes expansion to browser storage",
  );
});

test("the surface mounts the workbench keyed by the connection identity", async () => {
  const surface = await readFile(
    new URL(
      "../src/features/wechat/conversations/ConversationsSurface.tsx",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(surface, /export function conversationsConnectionKey\(/);
  assert.match(surface, /import \{ ConversationsWorkbench \} from "\.\/ConversationsWorkbench"/);
  assert.match(
    surface,
    /<ConversationsWorkbench\s+key=\{conversationsConnectionKey\(status\)\}\s+connectionKey=\{conversationsConnectionKey\(status\)\}\s+\/>/,
    "the ready branch remounts the workbench when the connection identity changes and hands the same identity to the assistant",
  );
  assert.match(
    surface,
    /view === "onboarding" \|\| status === null \?/,
    "the onboarding branch also covers a missing status",
  );
  assert.doesNotMatch(surface, /ConversationsReadyPlaceholder/, "the placeholder is gone");
});

test("the workbench owns and resets the official-account folder state", async () => {
  const source = await readFile(
    new URL(
      "../src/features/wechat/conversations/ConversationsWorkbench.tsx",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(
    source,
    /const \[officialFolderOpen, setOfficialFolderOpen\] = useState\(false\)/,
    "the folder is a column navigation state",
  );
  assert.match(
    source,
    /setOfficialFolderOpen\(false\);\s*\}, \[connectionKey\]\);/,
    "a new connection starts at the normal conversation list",
  );
  assert.match(
    source,
    /officialFolderOpen=\{officialFolderOpen\}\s+onOpenOfficialFolder=\{onOpenOfficialFolder\}\s+onCloseOfficialFolder=\{onCloseOfficialFolder\}/,
    "the view forwards the folder state and both actions to the list",
  );
  assert.match(source, /onOpenOfficialFolder=\{\(\) => setOfficialFolderOpen\(true\)\}/);
  assert.match(source, /onCloseOfficialFolder=\{\(\) => setOfficialFolderOpen\(false\)\}/);
  assert.match(
    source,
    /state\.activeSessionId === null \|\| activeWechat\?\.kind === "official"/,
    "official-account threads never render the reply composer",
  );
});
