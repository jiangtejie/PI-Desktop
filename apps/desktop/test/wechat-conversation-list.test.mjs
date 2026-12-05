/**
 * Conversation list presentation.
 *
 * The list is presentational: it renders one controller snapshot (sessions,
 * selection, loading, coverage, error) and forwards user intent, so every state
 * is driven through Vite's SSR graph with synthetic sessions and the real
 * English catalog. Server rendering runs no handlers, so the visible wiring
 * (row click forwards the id, the empty action re-reads) is pinned on the
 * component source, the same way the onboarding surface test does.
 *
 * Only synthetic sessions are used; no account data, keys, or message bodies.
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
const UNKNOWN_TIME = {
  id: "unknown-time-1",
  title: "Archived chat",
  kind: "group",
  unread: 0,
  lastMessageAt: 0,
};

const PARTIAL_COVERAGE = {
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
  ...PARTIAL_COVERAGE,
  matched: 4,
  missing: [],
  ok: true,
  partial: false,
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
    coverage: null,
    errorCode: null,
    onSelect: () => undefined,
    onRetry: () => undefined,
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
    const { WechatCoverageNotice } = await server.ssrLoadModule(
      "/src/features/wechat/conversations/WechatCoverageNotice.tsx",
    );
    const { wechatTimeLabel } = await server.ssrLoadModule(
      "/src/features/wechat/conversations/wechat-time.ts",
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
    return await run({ render, ConversationList, WechatCoverageNotice, wechatTimeLabel });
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

test("an empty list explains itself and offers the refresh action", async () => {
  await withListModules(({ render, ConversationList }) => {
    const html = render(ConversationList, listProps());
    assert.match(html, /No conversations yet/);
    assert.match(html, /Open a conversation in WeChat and refresh\./);
    assert.match(html, /<button[^>]*>[\s\S]*?Refresh<\/button>/);
  });
});

test("rows render title, kind badge, unread count, and the last-activity time in service order", async () => {
  await withListModules(({ render, ConversationList }) => {
    const html = render(
      ConversationList,
      listProps({ sessions: [DIRECT, GROUP, OFFICIAL], activeSessionId: "group-1" }),
    );
    assert.match(html, /aria-labelledby="wechat-conversation-list-title"/);
    assert.match(html, /<h2[^>]*>Conversations<\/h2>/);

    // One list, service order preserved: a regroup by kind would be
    // Group/Direct/Official, but the service put the direct chat first.
    assert.equal((html.match(/<ul/g) ?? []).length, 1);
    const direct = html.indexOf("Li Wei");
    const group = html.indexOf("Studio group");
    const official = html.indexOf("Product updates");
    assert.ok(direct !== -1 && direct < group && group < official, "rows keep service order");

    assert.match(html, /<span class="badge badge-neutral">Direct<\/span>/);
    assert.match(html, /<span class="badge badge-neutral">Group<\/span>/);
    assert.match(html, /<span class="badge badge-neutral">Official<\/span>/);

    assert.match(html, /Unread 3/);
    assert.match(html, /Unread 12/);
    assert.doesNotMatch(html, /Unread 0/, "a read conversation shows no unread badge");

    const items = [...html.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((match) => match[1]);
    const groupItem = items.find((item) => item.includes("Studio group"));
    assert.ok(groupItem, "the group row renders");
    const time = groupItem.match(
      /<time class="conversation-row-time" dateTime="([^"]*)">([^<]*)<\/time>/,
    );
    assert.ok(time, "each row carries a <time> label for lastMessageAt");
    assert.equal(time[2], expectedTime(GROUP.lastMessageAt));
    assert.equal(time[1], new Date(GROUP.lastMessageAt).toISOString());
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

test("a session without a timestamp says so instead of painting epoch time", async () => {
  await withListModules(({ render, ConversationList }) => {
    const html = render(ConversationList, listProps({ sessions: [UNKNOWN_TIME] }));
    const time = html.match(/<time class="conversation-row-time"([^>]*)>([^<]*)<\/time>/);
    assert.ok(time);
    assert.equal(time[2], "Time unavailable");
    assert.doesNotMatch(time[1], /dateTime=/i, "an unknown moment has no dateTime value");
    assert.doesNotMatch(html, /1970/);
  });
});

test("wechatTimeLabel formats a real moment and refuses unknown ones", async () => {
  await withListModules(({ wechatTimeLabel }) => {
    assert.equal(wechatTimeLabel(GROUP.lastMessageAt, "en"), expectedTime(GROUP.lastMessageAt));
    assert.equal(wechatTimeLabel(0, "en"), null);
    assert.equal(wechatTimeLabel(Number.NaN, "en"), null);
    assert.equal(wechatTimeLabel(Number.POSITIVE_INFINITY, "en"), null);
    assert.equal(wechatTimeLabel(-1, "en"), null);
  });
});

test("partial key coverage shows one banner with matched and total", async () => {
  await withListModules(({ render, ConversationList, WechatCoverageNotice }) => {
    const html = render(
      ConversationList,
      listProps({ sessions: [GROUP], coverage: PARTIAL_COVERAGE }),
    );
    assert.match(html, /role="status"/);
    assert.match(html, /Keys cover 3 of 4 databases\./);
    assert.ok(
      html.indexOf("Keys cover") < html.indexOf("Studio group"),
      "the coverage banner sits above the rows",
    );

    const full = render(
      ConversationList,
      listProps({ sessions: [GROUP], coverage: FULL_COVERAGE }),
    );
    assert.doesNotMatch(full, /Keys cover/);

    assert.equal(render(WechatCoverageNotice, {}), "");
    assert.equal(render(WechatCoverageNotice, { coverage: null }), "");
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
  });
});

test("row selection and the empty action forward to the caller's callbacks", async () => {
  // SSR markup carries no handlers, so the wiring is pinned on the source:
  // the row click must pass its own id and the empty action must re-read.
  const source = await readFile(
    new URL("../src/features/wechat/conversations/ConversationList.tsx", import.meta.url),
    "utf8",
  );
  assert.match(source, /onClick=\{\(\) => onSelect\(session\.id\)\}/);
  assert.match(source, /onClick=\{onRetry\}/);
  assert.match(
    source,
    /import \{ WechatActionErrorNotice \} from "\.\.\/WechatActionErrorNotice"/,
    "the error state stays on the shared notice",
  );
  assert.match(source, /<WechatActionErrorNotice[\s\S]*?actionError=\{errorCode\}[\s\S]*?busy=\{loading\}[\s\S]*?onRetry=\{onRetry\}/);
  assert.match(source, /wechatTimeLabel\(session\.lastMessageAt, locale\)/);
  assert.doesNotMatch(source, /t\(`/, "copy keys are literals, never built from a template");
});
