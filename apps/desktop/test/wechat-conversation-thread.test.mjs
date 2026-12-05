/**
 * Conversation thread presentation.
 *
 * The thread renders one controller snapshot (selected session, messages,
 * loading, coverage, stable error) and never reads media: image, voice, video,
 * and file rows are placeholders until the media phase lands. Every state is
 * driven through Vite's SSR graph with synthetic messages and the real English
 * catalog, so the assertions see the actual rendered markup.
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
import { catalogs } from "@pi-desktop/i18n";
import { createServer } from "vite";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

const SESSION = {
  id: "direct-1",
  title: "Li Wei",
  kind: "direct",
  unread: 0,
  lastMessageAt: Date.UTC(2026, 11, 5, 10, 15),
};

const CREATED_AT = Date.UTC(2026, 11, 5, 9, 42);

/** A complete message row; overrides carve out the kind under test. */
function message(overrides = {}) {
  return {
    id: "message-text-1",
    sessionId: SESSION.id,
    sender: "Li Wei",
    kind: "text",
    text: "See you at six.",
    createdAt: CREATED_AT,
    ...overrides,
  };
}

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

const expectedIso = (ms) => new Date(ms).toISOString();

/** The controller snapshot a caller would hand the thread. */
function threadProps(overrides = {}) {
  return {
    session: SESSION,
    messages: [],
    loading: false,
    coverage: null,
    errorCode: null,
    onRetry: () => undefined,
    ...overrides,
  };
}

async function withThreadModules(run) {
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
    const { ConversationThread } = await server.ssrLoadModule(
      "/src/features/wechat/conversations/ConversationThread.tsx",
    );
    const { WechatMessage } = await server.ssrLoadModule(
      "/src/features/wechat/conversations/WechatMessage.tsx",
    );
    const { WechatCoverageNotice } = await server.ssrLoadModule(
      "/src/features/wechat/conversations/WechatCoverageNotice.tsx",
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
    return await run({ render, ConversationThread, WechatMessage, WechatCoverageNotice });
  } finally {
    await server.close();
  }
}

test("no selected session shows the neutral selection state", async () => {
  await withThreadModules(({ render, ConversationThread }) => {
    const html = render(
      ConversationThread,
      threadProps({
        session: null,
        messages: [message()],
        // A page-level failure belongs to the session column; the thread stays
        // neutral because nothing was selected to read.
        errorCode: "WECHAT_KEY_PARTIAL",
      }),
    );
    assert.match(html, /class="conversation-thread/);
    assert.match(html, /Select a conversation/);
    assert.match(html, /Choose a conversation on the left to read its messages\./);
    assert.doesNotMatch(html, /See you at six\./, "no thread body renders without a selection");
    assert.doesNotMatch(html, /class="conversation-thread-messages"/);
  });
});

test("a selected session heads the thread and text rows carry sender, text, and time", async () => {
  await withThreadModules(({ render, ConversationThread }) => {
    const withTimeText = message({
      id: "message-text-2",
      sender: "Chen Yu",
      text: "The studio is open.",
      timeText: "  Yesterday 09:05  ",
      createdAt: Date.UTC(2026, 11, 4, 9, 5),
    });
    const html = render(
      ConversationThread,
      threadProps({ messages: [message(), withTimeText] }),
    );
    assert.match(html, /aria-labelledby="wechat-conversation-thread-title"/);
    assert.match(html, /<h2[^>]*>Li Wei<\/h2>/, "the session title heads the thread");

    const list = html.match(/<ol([^>]*)>/);
    assert.ok(list, "the thread renders one semantic message list");
    const items = [...html.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/g)].map((match) => match[1]);
    assert.equal(items.length, 2);

    assert.match(items[0], /Li Wei/, "the sender is visible on the row");
    assert.match(items[0], /See you at six\./);
    const firstTime = items[0].match(/<time([^>]*)>([^<]*)<\/time>/i);
    assert.ok(firstTime, "each row carries a <time> label");
    assert.equal(
      firstTime[2],
      expectedTime(CREATED_AT),
      "no timeText falls back to the formatted createdAt",
    );
    assert.match(firstTime[1], new RegExp(`dateTime="${expectedIso(CREATED_AT).replace(/\./g, "\\.")}"`, "i"));

    // timeText wins and is trimmed; dateTime still carries the machine moment.
    const secondTime = items[1].match(/<time([^>]*)>([^<]*)<\/time>/i);
    assert.ok(secondTime);
    assert.equal(secondTime[2], "Yesterday 09:05");
    assert.match(
      secondTime[1],
      new RegExp(`dateTime="${expectedIso(withTimeText.createdAt).replace(/\./g, "\\.")}"`, "i"),
    );
  });
});

test("an unusable timestamp says so instead of painting epoch time", async () => {
  await withThreadModules(({ render, ConversationThread }) => {
    const missing = render(
      ConversationThread,
      threadProps({ messages: [message({ createdAt: Number.NaN })] }),
    );
    const missingTime = missing.match(/<time([^>]*)>([^<]*)<\/time>/i);
    assert.ok(missingTime);
    assert.equal(missingTime[2], "Time unavailable");
    assert.doesNotMatch(missingTime[1], /dateTime=/i, "an unknown moment has no dateTime value");

    // An unset moment arrives as `0`: the label says unknown, so the machine
    // attribute must not claim the 1970 epoch in its place.
    const unset = render(
      ConversationThread,
      threadProps({ messages: [message({ id: "message-unset", createdAt: 0 })] }),
    );
    const unsetTime = unset.match(/<time([^>]*)>([^<]*)<\/time>/i);
    assert.ok(unsetTime);
    assert.equal(unsetTime[2], "Time unavailable");
    assert.doesNotMatch(unsetTime[1], /dateTime=/i, "an unset moment has no dateTime value");
    assert.doesNotMatch(unset, /1970/, "no epoch date leaks into the row");

    // Finite but outside `Date`'s range: a corrupt source value, not a moment.
    const corrupt = render(
      ConversationThread,
      threadProps({ messages: [message({ id: "message-corrupt", createdAt: 1e300 })] }),
    );
    const corruptTime = corrupt.match(/<time([^>]*)>([^<]*)<\/time>/i);
    assert.ok(corruptTime);
    assert.equal(corruptTime[2], "Time unavailable");
    assert.doesNotMatch(corruptTime[1], /dateTime=/i);
    assert.doesNotMatch(corrupt, /Invalid Date/);

    // A WeChat-provided label still shows when the numeric moment is corrupt,
    // but dateTime cannot be invented for it.
    const labelled = render(
      ConversationThread,
      threadProps({
        messages: [
          message({ id: "message-labelled", createdAt: Number.NaN, timeText: "Yesterday" }),
        ],
      }),
    );
    const labelledTime = labelled.match(/<time([^>]*)>([^<]*)<\/time>/i);
    assert.ok(labelledTime);
    assert.equal(labelledTime[2], "Yesterday");
    assert.doesNotMatch(labelledTime[1], /dateTime=/i);
  });
});

test("a whitespace-only timeText falls back to the formatted createdAt", async () => {
  await withThreadModules(({ render, ConversationThread }) => {
    const html = render(
      ConversationThread,
      threadProps({ messages: [message({ id: "message-blank-time", timeText: "   " })] }),
    );
    const time = html.match(/<time([^>]*)>([^<]*)<\/time>/i);
    assert.ok(time, "the row still carries a <time> label");
    assert.equal(
      time[2],
      expectedTime(CREATED_AT),
      "blank timeText does not win over the formatted createdAt",
    );
    assert.doesNotMatch(html, /Time unavailable/, "the usable moment is not reported as unknown");
    assert.match(
      time[1],
      new RegExp(`dateTime="${expectedIso(CREATED_AT).replace(/\./g, "\\.")}"`, "i"),
    );
  });
});

test("media rows stay textual placeholders and never carry a media source", async () => {
  await withThreadModules(({ render, ConversationThread }) => {
    const html = render(
      ConversationThread,
      threadProps({
        messages: [
          message({ id: "media-image", kind: "image", text: "", mediaId: "media-1", mediaKind: "image" }),
          message({ id: "media-voice", kind: "voice", text: "", mediaId: "media-2", mediaKind: "voice" }),
          message({ id: "media-video", kind: "video", text: "", mediaId: "media-3", mediaKind: "video" }),
          message({ id: "media-file", kind: "file", text: "contract.pdf", mediaId: "media-4" }),
        ],
      }),
    );
    assert.equal(
      (html.match(/Media preview is not available yet/g) ?? []).length,
      4,
      "every media kind renders the pending copy",
    );
    assert.match(html, /contract\.pdf/, "a file row keeps its name next to the placeholder");
    const items = [...html.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/g)].map((match) => match[1]);
    assert.equal(items.length, 4);
    assert.ok(
      items[3].indexOf("contract.pdf") < items[3].indexOf("Media preview is not available yet"),
      "the file name leads and the pending copy follows",
    );
    assert.doesNotMatch(html, /<img|<audio|<video/i, "no media element is rendered");
    assert.doesNotMatch(html, /\bsrc=/i, "a placeholder never points at a media source");
    assert.doesNotMatch(html, /data:/i, "no inline media payload is painted");
    assert.doesNotMatch(html, /media-1|media-2|media-3|media-4/, "the media id never reaches the DOM");
  });
});

test("system notices render their text and an empty row falls back to the pending copy", async () => {
  await withThreadModules(({ render, ConversationThread }) => {
    const html = render(
      ConversationThread,
      threadProps({
        messages: [
          message({ id: "system-notice", kind: "other", sender: "System", text: "You joined the group." }),
          message({ id: "other-empty", kind: "other", sender: "System", text: "   " }),
        ],
      }),
    );
    const items = [...html.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/g)].map((match) => match[1]);
    assert.equal(items.length, 2);
    assert.match(items[0], /You joined the group\./);
    assert.doesNotMatch(items[0], /Media preview is not available yet/);
    assert.match(items[1], /Media preview is not available yet/);
  });
});

test("partial key coverage rides above the thread through the shared notice", async () => {
  await withThreadModules(({ render, ConversationThread, WechatCoverageNotice }) => {
    const html = render(
      ConversationThread,
      threadProps({ messages: [message()], coverage: PARTIAL_COVERAGE }),
    );
    assert.match(html, /role="status"/);
    assert.match(html, /Keys cover 3 of 4 databases\./);
    assert.ok(
      html.indexOf("Keys cover") < html.indexOf("See you at six."),
      "the coverage banner sits above the messages",
    );

    const full = render(
      ConversationThread,
      threadProps({ messages: [message()], coverage: FULL_COVERAGE }),
    );
    assert.doesNotMatch(full, /Keys cover/);

    assert.equal(render(WechatCoverageNotice, {}), "");
    assert.equal(render(WechatCoverageNotice, { coverage: null }), "");
  });
});

test("an error keeps the stable code and Retry and never reads as an empty thread", async () => {
  await withThreadModules(({ render, ConversationThread }) => {
    const busy = render(
      ConversationThread,
      threadProps({ loading: true, errorCode: "WECHAT_KEY_PARTIAL" }),
    );
    assert.match(busy, /role="alert"/);
    assert.match(busy, /<code>WECHAT_KEY_PARTIAL<\/code>/);
    assert.match(busy, /Only some databases could be decrypted/);
    assert.match(busy, /<button[^>]*disabled[^>]*>[\s\S]*?Retry/, "loading keeps Retry disabled");
    assert.doesNotMatch(busy, /No messages/, "an error is not an empty thread");

    const idle = render(ConversationThread, threadProps({ errorCode: "WECHAT_KEY_PARTIAL" }));
    assert.match(idle, /<code>WECHAT_KEY_PARTIAL<\/code>/);
    assert.match(idle, /Retry/);
    assert.doesNotMatch(idle, /<button[^>]*disabled[^>]*>[\s\S]*?Retry/);

    // A failed refresh keeps the previous rows: the alert sits above them and
    // the empty state never replaces the thread behind a failure.
    const withRows = render(
      ConversationThread,
      threadProps({ messages: [message()], errorCode: "WECHAT_KEY_PARTIAL" }),
    );
    assert.match(withRows, /<code>WECHAT_KEY_PARTIAL<\/code>/);
    assert.ok(
      withRows.indexOf("WECHAT_KEY_PARTIAL") < withRows.indexOf("See you at six."),
      "the alert sits above the retained rows",
    );
    assert.doesNotMatch(withRows, /No messages/);
  });
});

test("the first load shows the message loading row; a refresh keeps the rows busy", async () => {
  await withThreadModules(({ render, ConversationThread }) => {
    const first = render(ConversationThread, threadProps({ loading: true }));
    assert.match(first, /class="private-domain-loading" role="status"/);
    assert.match(first, /Loading messages…/);
    assert.doesNotMatch(first, /No messages/);

    const refresh = render(
      ConversationThread,
      threadProps({ messages: [message()], loading: true }),
    );
    assert.match(refresh, /See you at six\./, "the retained row stays on screen");
    assert.doesNotMatch(
      refresh,
      /private-domain-loading/,
      "no loading row replaces the retained rows",
    );
    const list = refresh.match(/<ol([^>]*)>/);
    assert.ok(list, "the list region renders while refreshing");
    assert.match(list[1], /aria-busy="true"/);
    assert.doesNotMatch(refresh, /No messages/, "retained rows are not an empty thread");
  });
});

test("an empty selected thread explains itself", async () => {
  await withThreadModules(({ render, ConversationThread }) => {
    const html = render(ConversationThread, threadProps());
    assert.match(html, /No messages/);
    assert.match(html, /This conversation has no loaded messages\./);
    assert.doesNotMatch(html, /private-domain-loading/);
  });
});

test("message text renders as text, never as markup", async () => {
  await withThreadModules(({ render, ConversationThread }) => {
    const html = render(
      ConversationThread,
      threadProps({ messages: [message({ text: '<script>alert("x")</script>' })] }),
    );
    assert.doesNotMatch(html, /<script/i, "message text cannot inject an element");
    assert.match(html, /&lt;script&gt;/, "the markup is visible as literal text");
  });
});

test("the source keeps the shared notices and the catalog time label", async () => {
  // SSR markup carries no event wiring, so the retry/time contract is pinned at
  // the source: the thread must keep the shared error notice and the message
  // row must derive its label through wechatTimeLabel. React text rendering
  // must stay the only path for message text.
  const threadSource = await readFile(
    new URL("../src/features/wechat/conversations/ConversationThread.tsx", import.meta.url),
    "utf8",
  );
  assert.match(threadSource, /import \{ WechatCoverageNotice \} from "\.\/WechatCoverageNotice"/);
  assert.match(
    threadSource,
    /import \{ WechatActionErrorNotice \} from "\.\.\/WechatActionErrorNotice"/,
    "the error state stays on the shared notice",
  );
  assert.match(
    threadSource,
    /<WechatActionErrorNotice[\s\S]*?actionError=\{errorCode\}[\s\S]*?busy=\{loading\}[\s\S]*?onRetry=\{onRetry\}/,
  );
  assert.doesNotMatch(threadSource, /dangerouslySetInnerHTML/);

  const messageSource = await readFile(
    new URL("../src/features/wechat/conversations/WechatMessage.tsx", import.meta.url),
    "utf8",
  );
  assert.match(messageSource, /wechatTimeLabel\(message\.createdAt, locale\)/);
  assert.doesNotMatch(messageSource, /dangerouslySetInnerHTML/);
});
