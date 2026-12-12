/**
 * Conversation list presentation.
 *
 * The list is presentational: it renders one controller snapshot (sessions,
 * selection, loading, error), the controlled search field the caller owns, and
 * forwards user intent, so every state is driven through Vite's SSR graph with
 * synthetic sessions and the real English catalog. Server rendering runs no
 * handlers, so one case is a source-level wiring check: it pins the callback
 * expressions (row click forwards the id, the empty action re-reads, typing
 * forwards the field text), not a simulated click, the same way the onboarding
 * surface test does. The partial-key coverage banner is workbench-level now,
 * so it is covered by the workbench test instead.
 *
 * Message-body search hits are rendered beside the session rows: a hit is a
 * button carrying its session title, sender, snippet, and time, and selecting
 * it opens that session. The message search owns its loading and failure
 * fields, so an absent FTS index is a muted note in the column, never the
 * list's main alert. Only synthetic sessions and message snippets are used;
 * no account data, keys, or real message bodies.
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

// Deliberately not ordered by kind: the list must keep the service's
// last-activity order instead of regrouping into kind sections.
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
const OFFICIAL = {
  id: "official-1",
  title: "Product updates",
  kind: "official",
  unread: 12,
  lastMessageAt: Date.UTC(2026, 11, 3, 8, 45),
};
const OFFICIAL_MORE = {
  id: "official-2",
  title: "Shipping news",
  kind: "official",
  unread: 5,
  lastMessageAt: Date.UTC(2026, 11, 5, 11, 30),
};
const UNKNOWN_TIME = {
  id: "unknown-time-1",
  title: "Archived chat",
  kind: "group",
  unread: 0,
  lastMessageAt: 0,
};

// Finite but outside `Date`'s range: a corrupt source value, not a real moment.
const OUT_OF_RANGE_TIME = {
  id: "out-of-range-time-1",
  title: "Corrupt timestamp chat",
  kind: "direct",
  unread: 0,
  lastMessageAt: 1e300,
};

// Waiting-rule rows: the direction fields only exist when the service read
// them (`includeLastDirection`), so these stay separate from the plain rows.
const WAITING_DIRECT = {
  id: "direct-wait",
  title: "Older wait chat",
  kind: "direct",
  unread: 0,
  lastMessageAt: Date.UTC(2026, 11, 5, 9, 0),
  lastMessageIsSend: false,
  lastMessageKind: "text",
};
const WAITING_DIRECT_NEWER = {
  id: "direct-wait-newer",
  title: "Newer wait chat",
  kind: "direct",
  unread: 0,
  lastMessageAt: Date.UTC(2026, 11, 5, 10, 0),
  lastMessageIsSend: false,
  lastMessageKind: "text",
};
const ANSWERED_DIRECT = {
  id: "direct-answered",
  title: "Answered chat",
  kind: "direct",
  unread: 1,
  lastMessageAt: Date.UTC(2026, 11, 5, 11, 0),
  lastMessageIsSend: true,
  lastMessageKind: "text",
};
const INBOUND_OFFICIAL = {
  id: "official-inbound",
  title: "Inbound official",
  kind: "official",
  unread: 0,
  lastMessageAt: Date.UTC(2026, 11, 5, 12, 0),
  lastMessageIsSend: false,
  lastMessageKind: "text",
};
const QUIET_GROUP = {
  id: "group-quiet",
  title: "Quiet group",
  kind: "group",
  unread: 0,
  lastMessageAt: Date.UTC(2026, 11, 5, 8, 0),
  lastMessageIsSend: false,
  lastMessageKind: "text",
};

// Message-body hits from the FTS index: the session pair plus the matched
// message's sender, bounded snippet, and moment.
const HIT_GROUP = {
  sessionId: GROUP.id,
  sessionTitle: GROUP.title,
  sender: "Chen Yu",
  snippet: "The studio opens at nine.",
  createdAt: Date.UTC(2026, 11, 4, 9, 20),
};

const expectedTime = (ms) =>
  new Intl.DateTimeFormat("en", { dateStyle: "short", timeStyle: "short" }).format(
    new Date(ms),
  );

/** The controller snapshot a caller would hand the list. */
function listProps(overrides = {}) {
  return {
    sessions: [],
    activeSessionId: null,
    loading: false,
    errorCode: null,
    query: "",
    onQueryChange: () => undefined,
    onSelect: () => undefined,
    onRetry: () => undefined,
    messageHits: [],
    messageSearchLoading: false,
    messageSearchErrorCode: null,
    onSelectMessageHit: () => undefined,
    officialFolderOpen: false,
    onOpenOfficialFolder: () => undefined,
    onCloseOfficialFolder: () => undefined,
    ...overrides,
  };
}

async function withListModules(run) {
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
    const { ConversationList } = await server.ssrLoadModule(
      "/src/features/wechat/conversations/ConversationList.tsx",
    );
    const { wechatTimeLabel, wechatListTimeLabel } = await server.ssrLoadModule(
      "/src/features/wechat/conversations/wechat-time.ts",
    );
    const { highlightSegments } = await server.ssrLoadModule(
      "/src/features/wechat/conversations/conversation-highlight.tsx",
    );
    const i18n = createInstance();
    await i18n.init({
      lng: "en",
      resources: { en: { translation: catalogs.en } },
      interpolation: { escapeValue: false },
    });
    const render = (Component, props = {}) =>
      renderToStaticMarkup(
        createElement(I18nextProvider, { i18n }, createElement(Component, props)),
      );
    return await run({ render, ConversationList, wechatTimeLabel, wechatListTimeLabel, highlightSegments });
  } finally {
    await server.close();
  }
}

test("the first frame is a loading row with the conversations copy", async () => {
  await withListModules(({ render, ConversationList }) => {
    const html = render(ConversationList, listProps({ loading: true }));
    assert.match(html, /class="conversation-list"/);
    assert.match(html, /class="private-domain-loading" role="status"/);
    assert.match(html, /Loading conversations…/);
    assert.doesNotMatch(html, /No conversations yet/);
  });
});

test("a refresh keeps the retained rows and marks the list busy", async () => {
  // The controller keeps `sessions` while `loading` is raised for a refresh;
  // replacing them with the loading row would blank the user's read position.
  await withListModules(({ render, ConversationList }) => {
    const html = render(
      ConversationList,
      listProps({ sessions: [DIRECT, GROUP], loading: true }),
    );
    assert.match(html, /Li Wei/, "the retained direct row stays on screen");
    assert.match(html, /Studio group/, "the retained group row stays on screen");
    assert.doesNotMatch(html, /private-domain-loading/, "no loading row replaces the rows");
    const list = html.match(/<ul([^>]*)>/);
    assert.ok(list, "the list region renders while refreshing");
    assert.match(list[1], /aria-busy="true"/);
    assert.doesNotMatch(html, /No conversations yet/, "retained rows are not an empty list");
  });
});

test("an empty list explains itself and offers the refresh action", async () => {
  await withListModules(({ render, ConversationList }) => {
    const html = render(ConversationList, listProps());
    assert.match(html, /No conversations yet/);
    assert.match(html, /Open a conversation in WeChat and refresh\./);
    assert.match(html, /<button[^>]*>[\s\S]*?Refresh<\/button>/);
  });
});

test("the list head carries a labeled search field with the controlled value", async () => {
  await withListModules(({ render, ConversationList }) => {
    const html = render(
      ConversationList,
      listProps({ sessions: [DIRECT], query: "li" }),
    );
    const head =
      html.match(/<header class="conversation-list-head">([\s\S]*?)<\/header>/)?.[1] ?? "";
    assert.ok(head, "the session column opens with its head");
    assert.match(head, /<h2[^>]*>Conversations<\/h2>/);
    assert.ok(
      head.indexOf("Conversations</h2>") < head.indexOf("<input"),
      "the field sits under the title, not beside it",
    );
    assert.match(head, /<input[^>]*type="search"/);
    assert.match(head, /aria-label="Search conversations"/);
    assert.match(head, /placeholder="Search conversations"/);
    assert.match(head, /value="li"/, "the field renders the caller's controlled value");
    assert.match(
      head,
      /class="field-input conversation-search"/,
      "the shared Input primitive carries the search class",
    );
    // The rows still render under a query: the field narrows, never replaces,
    // and the row marks the literal match in its title.
    assert.match(
      html,
      /<mark class="conversation-search-mark">Li<\/mark> Wei/,
      "the matching title text is marked, the rest is untouched",
    );
    assert.doesNotMatch(html, /No matching conversations/);
  });
});

test("a non-empty query with no rows explains the search, not the account", async () => {
  await withListModules(({ render, ConversationList }) => {
    // A search that matched nothing is a successful read of an empty result:
    // the account empty copy (open a conversation in WeChat) would mislead.
    const html = render(ConversationList, listProps({ query: "wang" }));
    assert.match(html, /No matching conversations/);
    assert.match(html, /Try a different name or WeChat ID\./);
    assert.doesNotMatch(html, /No conversations yet/);
    assert.doesNotMatch(html, /Open a conversation in WeChat and refresh\./);

    // Surrounding spaces are not a search: the field still holds no query.
    const blank = render(ConversationList, listProps({ query: "   " }));
    assert.match(blank, /No conversations yet/);
    assert.doesNotMatch(blank, /No matching conversations/);

    // The miss waits for both reads: a pending session read or a pending
    // message read is not a completed empty result.
    const sessionsPending = render(
      ConversationList,
      listProps({ query: "wang", loading: true }),
    );
    assert.match(sessionsPending, /Loading conversations…/);
    assert.doesNotMatch(sessionsPending, /No matching conversations/);

    const messagesPending = render(
      ConversationList,
      listProps({ query: "wang", messageSearchLoading: true }),
    );
    assert.match(messagesPending, /Searching messages…/);
    assert.doesNotMatch(messagesPending, /No matching conversations/);

    // A failed message read leaves messages unsearched, so the "try a
    // different name" copy would misstate what the miss covered.
    const messagesFailed = render(
      ConversationList,
      listProps({ query: "wang", messageSearchErrorCode: "WECHAT_INDEX_NOT_READY" }),
    );
    assert.match(messagesFailed, /Message search is unavailable on this account\./);
    assert.doesNotMatch(messagesFailed, /No matching conversations/);
  });
});

test("a search renders the session rows and the message hits as two sections", async () => {
  await withListModules(({ render, ConversationList }) => {
    const html = render(
      ConversationList,
      listProps({
        sessions: [DIRECT, GROUP],
        activeSessionId: DIRECT.id,
        query: "nine",
        messageHits: [HIT_GROUP],
      }),
    );
    // A query splits the column into its two result kinds, each with an h3:
    // the session rows first, then the message bodies that matched.
    assert.match(html, /<h3[^>]*>Conversations<\/h3>/);
    assert.match(html, /<h3[^>]*>Messages<\/h3>/);
    assert.ok(
      html.indexOf("Conversations</h3>") < html.indexOf("Messages</h3>"),
      "sessions precede the message hits",
    );
    // Both lists ride one scroll container so the column scrolls as a whole.
    assert.match(html, /class="conversation-list-results"/);
    assert.equal((html.match(/<ul/g) ?? []).length, 2, "one list per section");
    assert.match(html, /aria-current="true"/, "session rows keep their selection mark");

    // The hit carries its session title, sender, snippet, and moment, and it
    // is a button: selecting it opens that session.
    const hitItem = [...html.matchAll(/<li>([\s\S]*?)<\/li>/g)]
      .map((match) => match[1])
      .find((item) => item.includes("The studio opens at"));
    assert.ok(hitItem, "the hit row renders its snippet");
    assert.match(hitItem, /Studio group/, "the hit names its session");
    assert.match(hitItem, /Chen Yu/, "the hit names the sender");
    const time = hitItem.match(/<time[^>]*>([^<]*)<\/time>/i);
    assert.ok(time, "the hit carries a <time> label");
    assert.equal(time[1], expectedTime(HIT_GROUP.createdAt));
    assert.match(hitItem, /<button[^>]*type="button"/, "the hit row is a button");
  });
});

test("highlightSegments marks literal, case-insensitive matches and keeps every character", async () => {
  await withListModules(({ highlightSegments }) => {
    assert.deepEqual(highlightSegments("", "li"), []);
    assert.deepEqual(highlightSegments("Li Wei", "   "), [
      { text: "Li Wei", match: false },
    ]);
    assert.deepEqual(highlightSegments("Li Wei", "li"), [
      { text: "Li", match: true },
      { text: " Wei", match: false },
    ]);
    const repeated = highlightSegments("Studio at nine, NINE again", "nine");
    assert.equal(
      repeated.map((segment) => segment.text).join(""),
      "Studio at nine, NINE again",
      "segments always reconstruct the source text",
    );
    assert.deepEqual(
      repeated.filter((segment) => segment.match).map((segment) => segment.text),
      ["nine", "NINE"],
      "matching is case-insensitive",
    );
    assert.deepEqual(
      highlightSegments("a.b axb", "a.b")
        .filter((segment) => segment.match)
        .map((segment) => segment.text),
      ["a.b"],
      "regex metacharacters match literally, not as a pattern",
    );
    assert.deepEqual(
      highlightSegments("工作室 · 工作室群", "工作室")
        .filter((segment) => segment.match)
        .map((segment) => segment.text),
      ["工作室", "工作室"],
      "CJK queries match as plain substrings",
    );
    assert.deepEqual(
      highlightSegments("aaa", "aa").map((segment) => [segment.text, segment.match]),
      [["aa", true], ["a", false]],
      "matches never overlap",
    );
    const capped = highlightSegments("a".repeat(60), "a");
    assert.equal(
      capped.filter((segment) => segment.match).length,
      50,
      "a one-letter query marks a bounded number of matches",
    );
    assert.equal(capped.map((segment) => segment.text).join(""), "a".repeat(60));
  });
});

test("a query only marks its own text and never injects markup", async () => {
  await withListModules(({ render, ConversationList }) => {
    const injected = { ...HIT_GROUP, snippet: "<b>nine</b> & more" };
    const html = render(
      ConversationList,
      listProps({ query: "nine", messageHits: [injected] }),
    );
    assert.match(
      html,
      /&lt;b&gt;<mark class="conversation-search-mark">nine<\/mark>&lt;\/b&gt; &amp; more/,
      "the snippet's angle brackets stay text and only the match is marked",
    );
    assert.doesNotMatch(html, /<b>/, "a snippet can never become markup");

    const plain = render(ConversationList, listProps({ sessions: [DIRECT] }));
    assert.doesNotMatch(
      plain,
      /conversation-search-mark/,
      "without a query nothing is marked",
    );
  });
});

test("a query whose only matches are message hits renders the hits, not a search miss", async () => {
  await withListModules(({ render, ConversationList }) => {
    const html = render(
      ConversationList,
      listProps({ query: "nine", messageHits: [HIT_GROUP] }),
    );
    assert.match(html, /<h3[^>]*>Messages<\/h3>/);
    assert.match(
      html,
      /The studio opens at <mark class="conversation-search-mark">nine<\/mark>\./,
    );
    assert.doesNotMatch(html, /No matching conversations/);
    assert.doesNotMatch(
      html,
      /<h3[^>]*>Conversations<\/h3>/,
      "an empty session section is omitted, not headed",
    );
    assert.equal((html.match(/<ul/g) ?? []).length, 1);
  });
});

test("a pending session read keeps the sessions section beside arrived hits", async () => {
  await withListModules(({ render, ConversationList }) => {
    // The sessions read can trail the message read: the hits arrive first, and
    // the sessions section must stay on screen with a small status line
    // instead of being suppressed until its rows land.
    const html = render(
      ConversationList,
      listProps({
        query: "nine",
        loading: true,
        messageHits: [HIT_GROUP],
      }),
    );
    assert.match(html, /class="conversation-list-results"/, "both sections ride one scroller");
    assert.match(html, /<h3[^>]*>Conversations<\/h3>/, "the sessions section keeps its heading");
    assert.match(html, /<h3[^>]*>Messages<\/h3>/);
    assert.ok(
      html.indexOf("Conversations</h3>") < html.indexOf("Messages</h3>"),
      "sessions precede the message hits",
    );
    assert.match(
      html,
      /<p class="conversation-list-section-status" role="status">Loading conversations…<\/p>/,
      "the pending sessions read renders a small status line",
    );
    assert.doesNotMatch(
      html,
      /private-domain-loading/,
      "the list's full loading row yields to the query's sections",
    );
    assert.match(html, /The studio opens at <mark class="conversation-search-mark">nine<\/mark>\./, "the arrived hits stay on screen");
    assert.doesNotMatch(html, /No matching conversations/, "a pending sessions read is not a miss");

    // Once the sessions read lands, the status line gives way to the rows.
    const settled = render(
      ConversationList,
      listProps({ query: "nine", sessions: [DIRECT], messageHits: [HIT_GROUP] }),
    );
    assert.doesNotMatch(settled, /conversation-list-section-status/);
    assert.match(settled, /Li Wei/);
  });
});

test("an unavailable message index is a muted note, never the list alert", async () => {
  await withListModules(({ render, ConversationList }) => {
    const html = render(
      ConversationList,
      listProps({
        sessions: [DIRECT],
        query: "nine",
        messageSearchErrorCode: "WECHAT_INDEX_NOT_READY",
      }),
    );
    assert.match(html, /Message search is unavailable on this account\./);
    assert.match(html, /Li Wei/, "session rows keep rendering beside the hint");
    assert.doesNotMatch(html, /role="alert"/, "a missing index is not a list failure");
    assert.doesNotMatch(
      html,
      /WECHAT_INDEX_NOT_READY/,
      "the index hint speaks for itself, without a stable code",
    );
    assert.doesNotMatch(html, /No matching conversations/);
  });
});

test("another message-search failure keeps its copy and code in the same note", async () => {
  await withListModules(({ render, ConversationList }) => {
    const html = render(
      ConversationList,
      listProps({
        sessions: [DIRECT],
        query: "nine",
        messageSearchErrorCode: "WECHAT_TIMEOUT",
      }),
    );
    assert.match(html, /did not answer in time/);
    assert.match(html, /<code>WECHAT_TIMEOUT<\/code>/);
    assert.doesNotMatch(html, /role="alert"/, "the note never escalates to the list alert");
    assert.match(html, /Li Wei/);
  });
});

test("loading message search retains its hits and marks the section busy", async () => {
  await withListModules(({ render, ConversationList }) => {
    const html = render(
      ConversationList,
      listProps({
        sessions: [DIRECT],
        query: "nine",
        messageHits: [HIT_GROUP],
        messageSearchLoading: true,
      }),
    );
    const section =
      html.match(
        /<section[^>]*aria-labelledby="wechat-conversation-list-messages-title"[^>]*>/,
      )?.[0] ?? "";
    assert.ok(section, "the messages section renders");
    assert.match(section, /aria-busy="true"/, "a retained section is busy, not blank");
    assert.match(html, /The studio opens at <mark class="conversation-search-mark">nine<\/mark>\./, "the retained hits stay on screen");
    assert.doesNotMatch(
      html,
      /Searching messages…/,
      "the busy section replaces the loading note",
    );
  });
});

test("a message search with nothing retained yet shows its loading note", async () => {
  await withListModules(({ render, ConversationList }) => {
    const html = render(
      ConversationList,
      listProps({ sessions: [DIRECT], query: "nine", messageSearchLoading: true }),
    );
    assert.match(html, /Searching messages…/);
    assert.match(html, /role="status"/);
    assert.doesNotMatch(html, /No matching conversations/, "a pending search is not a miss");
  });
});

test("rows render title, kind label, unread count, and the last-activity time in service order", async () => {
  await withListModules(({ render, ConversationList, wechatListTimeLabel }) => {
    const html = render(
      ConversationList,
      listProps({ sessions: [DIRECT, GROUP, OFFICIAL], activeSessionId: "group-1" }),
    );
    assert.match(html, /aria-labelledby="wechat-conversation-list-title"/);
    assert.match(html, /<h2[^>]*>Conversations<\/h2>/);

    // One list, service order preserved: the official account collapses into
    // a folder row at its latest message, so it never renders as its own row.
    assert.equal((html.match(/<ul/g) ?? []).length, 1);
    const direct = html.indexOf("Li Wei");
    const group = html.indexOf("Studio group");
    const folder = html.indexOf("Official accounts");
    assert.ok(direct !== -1 && direct < group && group < folder, "rows keep service order");
    assert.doesNotMatch(html, /Product updates/, "the official row is folded away");
    assert.match(html, /conversation-folder-row/);
    assert.match(html, /1 in this folder/);

    // Groups carry a small kind tag beside the title; a direct chat needs
    // none, and the folded official row is gone.
    assert.match(html, /class="conversation-row-kind">Group<\/span>/);
    assert.doesNotMatch(
      html,
      /class="conversation-row-kind">Official<\/span>/,
      "the folded official row carries no kind tag",
    );
    assert.doesNotMatch(
      html,
      /class="conversation-row-kind">Direct<\/span>/,
      "a direct chat carries no kind tag",
    );
    assert.match(
      html,
      /class="conversation-row-summary"[^>]*>Direct<\/span>/,
      "without a preview the kind labels the second line",
    );

    const items = [...html.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((match) => match[1]);

    // Server rendering arms no avatar read, so the row paints its monogram
    // fallback; a cached head_image replaces it once the row nears the viewport.
    assert.match(
      html,
      /class="conversation-row-avatar" aria-hidden="true">L</,
      "the direct row's monogram is the contact's first glyph",
    );
    assert.doesNotMatch(html, /<img/, "server rendering issues no avatar read");

    // The visible unread affordance is the count inside the badge; the
    // localized word stays in the markup for assistive tech.
    assert.match(html, /class="conversation-unread-label">Unread<\/span>3/);
    assert.match(html, /class="conversation-unread-label">Unread<\/span>12/);
    const readRow = items.find((item) => item.includes("Li Wei"));
    assert.doesNotMatch(
      readRow,
      /conversation-unread-label/,
      "a read conversation shows no unread badge",
    );

    const groupItem = items.find((item) => item.includes("Studio group"));
    assert.ok(groupItem, "the group row renders");
    const time = groupItem.match(
      // Attribute casing is React's business (SSR preserves the JSX prop
      // casing); the DOM treats it case-insensitively, so match it that way.
      /<time class="conversation-row-time" dateTime="([^"]*)">([^<]*)<\/time>/i,
    );
    assert.ok(time, "each row carries a <time> label for lastMessageAt");
    assert.equal(
      time[2],
      wechatListTimeLabel(GROUP.lastMessageAt, "en", { yesterday: "Yesterday" }),
      "the row uses the relative list label",
    );
    assert.equal(time[1], new Date(GROUP.lastMessageAt).toISOString());
  });
});

test("official accounts collapse into one folder row with aggregate unread and latest time", async () => {
  await withListModules(({ render, ConversationList, wechatListTimeLabel }) => {
    const html = render(
      ConversationList,
      listProps({ sessions: [DIRECT, GROUP, OFFICIAL, OFFICIAL_MORE] }),
    );

    // The folder sorts at the latest official moment (newer than both normal
    // rows), carries the two accounts' unread count, and hides both rows.
    assert.ok(html.indexOf("Official accounts") < html.indexOf("Li Wei"));
    assert.match(html, /conversation-folder-row/);
    assert.match(html, /2 in this folder/);
    assert.match(html, /class="conversation-unread-label">Unread<\/span>17/);
    assert.doesNotMatch(html, /Product updates/);
    assert.doesNotMatch(html, /Shipping news/);

    const folderItem = [...html.matchAll(/<li>([\s\S]*?)<\/li>/g)]
      .map((match) => match[1])
      .find((item) => item.includes("conversation-folder-row"));
    assert.ok(folderItem, "the folder row renders as its own list item");
    const time = folderItem.match(
      /<time class="conversation-row-time" dateTime="([^"]*)">([^<]*)<\/time>/i,
    );
    assert.ok(time, "the folder row carries the latest official moment");
    assert.equal(
      time[2],
      wechatListTimeLabel(OFFICIAL_MORE.lastMessageAt, "en", { yesterday: "Yesterday" }),
    );
    assert.equal(time[1], new Date(OFFICIAL_MORE.lastMessageAt).toISOString());
  });
});

test("a query shows official accounts individually and bypasses the folder", async () => {
  await withListModules(({ render, ConversationList }) => {
    const html = render(
      ConversationList,
      listProps({ sessions: [DIRECT, GROUP, OFFICIAL], query: "Product" }),
    );
    assert.match(
      html,
      /Product<\/mark> updates/,
      "the official account stays searchable",
    );
    assert.match(html, /class="conversation-row-kind">Official/);
    assert.doesNotMatch(html, /conversation-folder-row/);
  });
});

test("the open official folder lists accounts with a back action", async () => {
  await withListModules(({ render, ConversationList }) => {
    const html = render(
      ConversationList,
      listProps({
        sessions: [DIRECT, GROUP, OFFICIAL, OFFICIAL_MORE],
        officialFolderOpen: true,
        activeSessionId: OFFICIAL.id,
      }),
    );

    assert.match(html, /Back to conversations/);
    assert.match(
      html,
      /class="conversation-folder-title"[^>]*>Official accounts/,
    );
    assert.match(html, /Product updates/, "the folder lists its accounts");
    assert.match(html, /Shipping news/);
    assert.doesNotMatch(html, /Li Wei/, "non-official rows leave the folder view");
    assert.doesNotMatch(html, /Studio group/);
    assert.doesNotMatch(html, /conversation-folder-row/, "the folder row is not repeated");
    assert.doesNotMatch(
      html,
      /class="conversation-row-kind">Official/,
      "the folder title already labels the rows",
    );
    assert.match(html, /aria-current="true"/, "the open account stays current");
  });
});

test("retained previews label the second line and groups prefix their sender", async () => {
  await withListModules(({ render, ConversationList }) => {
    const direct = { ...DIRECT, lastMessagePreview: "Thanks!" };
    const group = {
      ...GROUP,
      lastMessagePreview: "See you at six.",
      lastSender: "Chen Yu",
    };
    const html = render(
      ConversationList,
      listProps({ sessions: [direct, group] }),
    );
    assert.match(
      html,
      /class="conversation-row-summary" title="Thanks!">Thanks!<\/span>/,
      "a direct chat shows the preview alone",
    );
    assert.match(
      html,
      /class="conversation-row-summary" title="Chen Yu: See you at six\.">Chen Yu: See you at six\.<\/span>/,
      "a group chat prefixes the last sender",
    );
  });
});

test("a media last message shows its kind, not the cached file name", async () => {
  await withListModules(({ render, ConversationList }) => {
    const hash = "bd3f84a751aa8864c5fea0083380e8ea";
    const image = {
      ...DIRECT,
      id: "media-preview-image",
      lastMessagePreview: `[图片] ${hash}`,
      lastMessageKind: "image",
    };
    const caption = {
      ...DIRECT,
      id: "media-preview-caption",
      lastMessagePreview: "Look at this.",
      lastMessageKind: "image",
    };
    const html = render(
      ConversationList,
      listProps({ sessions: [image, caption] }),
    );
    assert.doesNotMatch(html, new RegExp(hash), "the cached hash never reaches the row");
    assert.doesNotMatch(html, /\[图片\]/, "the media label is not repeated");
    assert.match(
      html,
      /class="conversation-row-summary" title="Image">Image<\/span>/,
      "an image preview reads as its kind",
    );
    assert.match(
      html,
      /class="conversation-row-summary" title="Look at this\.">Look at this\.<\/span>/,
      "a real caption still reads as the preview",
    );
  });
});

test("the last-message row labels system, forward, app, and sticker semantics", async () => {
  await withListModules(({ render, ConversationList }) => {
    const base = {
      kind: "direct",
      unread: 0,
      lastMessageAt: Date.UTC(2026, 11, 5, 10, 0),
      lastMessageIsSend: false,
      lastMessageKind: "other",
    };
    const html = render(
      ConversationList,
      listProps({
        sessions: [
          { ...base, id: "system-1", title: "System chat", lastMessageSemantic: "system", lastMessagePreview: "你撤回了一条消息" },
          { ...base, id: "forward-1", title: "Forward chat", lastMessageSemantic: "forward", lastMessagePreview: "[合并转发] 内部记录" },
          { ...base, id: "app-1", title: "App chat", lastMessageSemantic: "app", lastMessagePreview: "[转账] 100 元" },
          { ...base, id: "sticker-1", title: "Sticker chat", lastMessageSemantic: "sticker", lastMessagePreview: "[动画表情]" },
        ],
      }),
    );
    assert.match(html, /System message/);
    assert.match(html, /Forwarded chat/);
    assert.match(html, /App card/);
    assert.match(html, /Sticker/);
    assert.doesNotMatch(html, /你撤回了一条消息/);
    assert.doesNotMatch(html, /\[合并转发\]/);
    assert.doesNotMatch(html, /\[转账\]/);
  });
});

test("an open-issue count rides the row before the unread badge", async () => {
  await withListModules(({ render, ConversationList }) => {
    const html = render(
      ConversationList,
      listProps({
        sessions: [DIRECT, GROUP],
        issueCounts: { [GROUP.id]: 2 },
      }),
    );
    const items = [...html.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((match) => match[1]);
    const groupItem = items.find((item) => item.includes("Studio group"));
    assert.ok(groupItem, "the group row renders");
    assert.match(
      groupItem,
      /class="conversation-row-issue-count"><span class="conversation-issue-label">Open issues: 2<\/span><span aria-hidden="true">2<\/span></,
      "the indicator carries a visually hidden label beside the aria-hidden number",
    );
    assert.ok(
      groupItem.indexOf("conversation-row-issue-count") <
        groupItem.indexOf("conversation-row-unread"),
      "the issue count sits before the unread badge",
    );
    assert.match(groupItem, /conversation-row-unread/, "the unread badge stays beside the count");
    const directItem = items.find((item) => item.includes("Li Wei"));
    assert.doesNotMatch(
      directItem,
      /conversation-row-issue-count/,
      "a session without open issues shows no indicator",
    );

    // Without the caller's map the row is unchanged: the count is optional.
    const bare = render(ConversationList, listProps({ sessions: [GROUP] }));
    assert.doesNotMatch(bare, /conversation-row-issue-count/);
  });
});

test("a full session page says older conversations are not shown", async () => {
  await withListModules(({ render, ConversationList }) => {
    const capped = render(
      ConversationList,
      listProps({ sessions: [DIRECT], sessionsCapped: true }),
    );
    assert.match(capped, /Showing the 1 most recent conversations\./);
    const plain = render(ConversationList, listProps({ sessions: [DIRECT] }));
    assert.doesNotMatch(plain, /most recent conversations/);
  });
});

test("only the active row is current", async () => {
  await withListModules(({ render, ConversationList }) => {
    const html = render(
      ConversationList,
      listProps({ sessions: [DIRECT, GROUP], activeSessionId: "group-1" }),
    );
    assert.equal((html.match(/aria-current="true"/g) ?? []).length, 1);
    const items = [...html.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((match) => match[1]);
    assert.equal(items.length, 2);
    assert.match(items[0], /Li Wei/);
    assert.doesNotMatch(items[0], /aria-current="true"/);
    assert.match(items[1], /Studio group/);
    assert.match(items[1], /aria-current="true"/);
  });
});

test("a session without a usable timestamp says so instead of painting epoch time", async () => {
  await withListModules(({ render, ConversationList }) => {
    const html = render(ConversationList, listProps({ sessions: [UNKNOWN_TIME] }));
    const time = html.match(/<time class="conversation-row-time"([^>]*)>([^<]*)<\/time>/);
    assert.ok(time);
    assert.equal(time[2], "Time unavailable");
    assert.doesNotMatch(time[1], /dateTime=/i, "an unknown moment has no dateTime value");
    assert.doesNotMatch(html, /1970/);

    // A finite but out-of-range timestamp must read as unknown, not render
    // the runtime's "Invalid Date" string.
    const corrupt = render(ConversationList, listProps({ sessions: [OUT_OF_RANGE_TIME] }));
    const corruptTime = corrupt.match(
      /<time class="conversation-row-time"([^>]*)>([^<]*)<\/time>/,
    );
    assert.ok(corruptTime);
    assert.equal(corruptTime[2], "Time unavailable");
    assert.doesNotMatch(corruptTime[1], /dateTime=/i);
    assert.doesNotMatch(corrupt, /Invalid Date/);
  });
});

test("wechatTimeLabel formats a real moment and refuses unknown ones", async () => {
  await withListModules(({ wechatTimeLabel }) => {
    assert.equal(wechatTimeLabel(GROUP.lastMessageAt, "en"), expectedTime(GROUP.lastMessageAt));
    assert.equal(wechatTimeLabel(0, "en"), null);
    assert.equal(wechatTimeLabel(Number.NaN, "en"), null);
    assert.equal(wechatTimeLabel(Number.POSITIVE_INFINITY, "en"), null);
    assert.equal(wechatTimeLabel(-1, "en"), null);
    assert.equal(wechatTimeLabel(1e300, "en"), null, "out-of-range is unknown, not Invalid Date");
  });
});

test("the error state reuses the shared notice with the stable code and Retry", async () => {
  await withListModules(({ render, ConversationList }) => {
    const busy = render(
      ConversationList,
      listProps({ loading: true, errorCode: "WECHAT_KEY_PARTIAL" }),
    );
    assert.match(busy, /role="alert"/);
    assert.match(busy, /<code>WECHAT_KEY_PARTIAL<\/code>/);
    assert.match(busy, /Only some databases could be decrypted/);
    assert.match(busy, /<button[^>]*disabled[^>]*>[\s\S]*?Retry/, "loading keeps Retry disabled");
    assert.doesNotMatch(busy, /No conversations yet/, "an error is not an empty list");

    const idle = render(ConversationList, listProps({ errorCode: "WECHAT_KEY_PARTIAL" }));
    assert.match(idle, /<code>WECHAT_KEY_PARTIAL<\/code>/);
    assert.match(idle, /Retry/);
    assert.doesNotMatch(idle, /<button[^>]*disabled[^>]*>[\s\S]*?Retry/);

    // A failed refresh keeps the previous rows: the alert sits above them and
    // the empty state never replaces the list behind a failure.
    const withRows = render(
      ConversationList,
      listProps({ sessions: [DIRECT, GROUP], errorCode: "WECHAT_KEY_PARTIAL" }),
    );
    assert.match(withRows, /<code>WECHAT_KEY_PARTIAL<\/code>/);
    assert.ok(
      withRows.indexOf("WECHAT_KEY_PARTIAL") < withRows.indexOf("Li Wei"),
      "the alert sits above the retained rows",
    );
    assert.match(withRows, /Li Wei/);
    assert.match(withRows, /Studio group/);
    assert.doesNotMatch(withRows, /No conversations yet/);

    // A failed search with nothing retained shows the notice only: the
    // search-empty copy must never read as a completed miss.
    const failedSearch = render(
      ConversationList,
      listProps({ query: "wang", errorCode: "WECHAT_KEY_PARTIAL" }),
    );
    assert.match(failedSearch, /<code>WECHAT_KEY_PARTIAL<\/code>/);
    assert.doesNotMatch(failedSearch, /No matching conversations/);
    assert.doesNotMatch(failedSearch, /No conversations yet/);
  });
});

test("the filter offers All and Waiting with the waiting count", async () => {
  await withListModules(({ render, ConversationList }) => {
    const html = render(
      ConversationList,
      listProps({
        sessions: [ANSWERED_DIRECT, INBOUND_OFFICIAL, QUIET_GROUP, WAITING_DIRECT],
      }),
    );
    const group = html.match(
      /<div class="settings-segment conversation-list-filter"([^>]*)>/,
    );
    assert.ok(group, "the shared segmented control renders above the rows");
    assert.match(group[1], /role="radiogroup"/);
    assert.match(group[1], /aria-label="Conversation filter"/);
    assert.ok(
      html.indexOf("conversation-list-filter") < html.indexOf("Answered chat"),
      "the filter sits above the rows",
    );
    const filter =
      html.match(
        /<div class="settings-segment conversation-list-filter"[^>]*>([\s\S]*?)<\/div>/,
      )?.[1] ?? "";
    assert.match(filter, /role="radio" aria-checked="true"[^>]*>All</, "All is the default mode");
    assert.match(
      filter,
      />Waiting \(1\)</,
      "only the inbound direct row waits: not the answered, official, or idle group rows",
    );
    assert.doesNotMatch(html, /No conversations are waiting for a reply\./);
  });
});

test("waiting mode lists only waiting sessions, longest wait first", async () => {
  await withListModules(({ render, ConversationList }) => {
    const html = render(
      ConversationList,
      listProps({
        sessions: [
          ANSWERED_DIRECT,
          WAITING_DIRECT_NEWER,
          INBOUND_OFFICIAL,
          QUIET_GROUP,
          WAITING_DIRECT,
        ],
        listFilter: "waiting",
      }),
    );
    assert.match(html, /Older wait chat/);
    assert.match(html, /Newer wait chat/);
    assert.doesNotMatch(html, /Answered chat/, "our own last word is not waiting");
    assert.doesNotMatch(html, /Inbound official/, "official accounts never wait");
    assert.doesNotMatch(html, /Quiet group/, "a read, unwatched group is not waiting");
    assert.doesNotMatch(
      html,
      /conversation-folder-row/,
      "the official folder belongs to the All view, not the waiting queue",
    );
    assert.ok(
      html.indexOf("Older wait chat") < html.indexOf("Newer wait chat"),
      "the longest wait comes first",
    );
    assert.equal((html.match(/<ul/g) ?? []).length, 1, "one list of waiting rows");
    assert.match(
      html,
      /<button[^>]*class="conversation-row"/,
      "waiting rows stay selectable buttons",
    );
    assert.match(html, /Waiting \(2\)/);
    assert.match(
      html,
      /role="radio" aria-checked="true"[^>]*>Waiting \(2\)</,
      "the waiting option is the selected mode",
    );
  });
});

test("a watched group waits even when read", async () => {
  await withListModules(({ render, ConversationList }) => {
    const bare = render(
      ConversationList,
      listProps({ sessions: [QUIET_GROUP], listFilter: "waiting" }),
    );
    assert.match(bare, /No conversations are waiting for a reply\./);
    assert.doesNotMatch(bare, /Quiet group/);

    const watched = render(
      ConversationList,
      listProps({
        sessions: [QUIET_GROUP],
        listFilter: "waiting",
        watchedSessionIds: new Set(["group-quiet"]),
      }),
    );
    assert.match(watched, /Quiet group/);
    assert.doesNotMatch(watched, /No conversations are waiting for a reply\./);
  });
});

test("an empty waiting filter explains itself instead of the account empty copy", async () => {
  await withListModules(({ render, ConversationList }) => {
    const html = render(
      ConversationList,
      listProps({
        sessions: [ANSWERED_DIRECT, INBOUND_OFFICIAL],
        listFilter: "waiting",
      }),
    );
    assert.match(html, /No conversations are waiting for a reply\./);
    assert.doesNotMatch(html, /No conversations yet/);
    assert.doesNotMatch(html, /Answered chat/);
    assert.match(html, /Waiting \(0\)/);
  });
});

test("a query renders its own sections without the waiting filter", async () => {
  await withListModules(({ render, ConversationList }) => {
    const html = render(
      ConversationList,
      listProps({ sessions: [WAITING_DIRECT], query: "wait" }),
    );
    assert.doesNotMatch(html, /conversation-list-filter/, "search keeps its dedicated layout");
    assert.match(html, /<h3[^>]*>Conversations<\/h3>/);
    assert.match(html, /Older <mark class="conversation-search-mark">wait<\/mark> chat/);
  });
});

test("the source wires row selection, typing, and the empty action to the caller's callbacks", async () => {
  // No DOM harness exists here, so this is a wiring-expression check, not a
  // simulated click or keystroke: SSR markup carries no handlers, and the
  // source pins that the row click must pass its own id, typing must forward
  // the field text, and the empty action must re-read.
  const source = await readFile(
    new URL("../src/features/wechat/conversations/ConversationList.tsx", import.meta.url),
    "utf8",
  );
  assert.match(source, /onClick=\{\(\) => onSelect\(session\.id\)\}/);
  assert.match(
    source,
    /onClick=\{onOpenOfficialFolder\}/,
    "the collapsed folder row opens the folder",
  );
  assert.match(
    source,
    /onClick=\{onCloseOfficialFolder\}/,
    "the folder back action returns to the list",
  );
  assert.match(
    source,
    /onClick=\{\(\) => onSelectMessageHit\(hit\)\}/,
    "a hit click forwards the whole hit so its session title can open the thread",
  );
  assert.match(source, /onClick=\{onRetry\}/);
  assert.match(
    source,
    /import \{ HighlightedText \} from "\.\/conversation-highlight"/,
    "search matches render through the dedicated text highlighter",
  );
  assert.match(
    source,
    /<HighlightedText text=\{session\.title\} query=\{query\} \/>/,
    "session titles mark the query in place",
  );
  assert.match(
    source,
    /<HighlightedText text=\{hit\.snippet\} query=\{query\} \/>/,
    "message snippets mark the query in place",
  );
  assert.match(
    source,
    /import \{ Badge, Button, Input, SegmentedControl, TooltipButton \} from "\.\.\/\.\.\/\.\.\/components\/ui"/,
    "the field is the shared Input primitive and the filter the shared SegmentedControl",
  );
  assert.match(
    source,
    /import \{ isWaitingForReply, sortWaitingFirst \} from "\.\/conversation-waiting"/,
    "the waiting rule stays a pure module, imported, never re-derived inline",
  );
  assert.match(source, /value=\{query\}/, "the search field stays controlled by the caller");
  assert.match(
    source,
    /onChange=\{\(event\) => onQueryChange\(event\.target\.value\)\}/,
    "typing forwards the field text to the caller",
  );
  assert.match(
    source,
    /aria-label=\{t\("privateDomain\.conversations\.searchLabel"\)\}/,
    "the field keeps a localized accessible label",
  );
  assert.match(
    source,
    /placeholder=\{t\("privateDomain\.conversations\.searchPlaceholder"\)\}/,
    "the field keeps localized placeholder copy",
  );
  assert.match(
    source,
    /import \{ WechatActionErrorNotice \} from "\.\.\/WechatActionErrorNotice"/,
    "the error state stays on the shared notice",
  );
  assert.match(source, /<WechatActionErrorNotice[\s\S]*?actionError=\{errorCode\}[\s\S]*?busy=\{loading\}[\s\S]*?onRetry=\{onRetry\}/);
  assert.match(
    source,
    /<h3 className="conversation-list-section-title" id=\{SESSIONS_SECTION_ID\}>\s*\{t\("privateDomain\.conversations\.sessionsSection"\)\}/,
    "the sessions section has its own heading copy, not the page title",
  );
  assert.match(
    source,
    /wechatListTimeLabel\(session\.lastMessageAt, locale, \{/,
    "the row uses the relative list label",
  );
  assert.doesNotMatch(source, /t\(`/, "copy keys are literals, never built from a template");
  assert.doesNotMatch(
    source,
    /WechatCoverageNotice/,
    "coverage is one workbench-level banner, not a per-pane notice",
  );
});

test("the session-column head carries the all-scope issues entry when wired", async () => {
  await withListModules(({ render, ConversationList }) => {
    const withEntry = render(
      ConversationList,
      listProps({
        sessions: [DIRECT],
        allIssuesAction: { count: 4, pressed: false, onToggle: () => undefined },
      }),
    );
    assert.match(withEntry, /class="conversation-list-head-row"/);
    assert.match(
      withEntry,
      /aria-pressed="false"[^>]*class="conversation-list-issues-toggle"[^>]*aria-label="Smart issues"/,
      "the head offers the all-scope issues destination",
    );
    assert.match(withEntry, /class="conversation-list-issues-badge"[^>]*>4</);

    const pressed = render(
      ConversationList,
      listProps({
        sessions: [DIRECT],
        allIssuesAction: { count: 4, pressed: true, onToggle: () => undefined },
      }),
    );
    assert.match(pressed, /aria-pressed="true"/, "an open issues destination is reflected");

    const zero = render(
      ConversationList,
      listProps({
        sessions: [DIRECT],
        allIssuesAction: { count: 0, pressed: false, onToggle: () => undefined },
      }),
    );
    assert.doesNotMatch(zero, /conversation-list-issues-badge/, "zero issues shows no badge");

    const bare = render(ConversationList, listProps({ sessions: [DIRECT] }));
    assert.doesNotMatch(bare, /conversation-list-issues-toggle/, "no entry without the caller's action");
  });
});

test("rows arm the shared local avatar behind the monogram fallback", async () => {
  const listSource = await readFile(
    new URL(
      "../src/features/wechat/conversations/ConversationList.tsx",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(
    listSource,
    /<ConversationAvatar[\s\S]*?className="conversation-row-avatar"[\s\S]*?username=\{session\.id\}[\s\S]*?lazy/,
    "the row avatar is the lazy conversation avatar",
  );
  const avatarSource = await readFile(
    new URL(
      "../src/features/wechat/conversations/conversation-avatar.tsx",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(avatarSource, /useVisibleOnce\(lazy\)/);
  assert.match(
    avatarSource,
    /useContactAvatar\(lazy && !visible\.armed \? null : username\)/,
    "an unarmed row never issues the read",
  );
  assert.match(avatarSource, /className="conversation-avatar-image"/);
  assert.match(avatarSource, /src=\{avatar\.dataUrl\}/);
  assert.match(avatarSource, /conversationInitial\(title\)/, "the fallback stays the monogram");
});
