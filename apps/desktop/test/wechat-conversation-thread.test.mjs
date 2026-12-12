/**
 * Conversation thread presentation.
 *
 * The thread renders one controller snapshot (selected session, messages,
 * loading, stable error). Image, voice, and video rows with a media id mount
 * their per-row media boundary; server rendering starts each row at its
 * loading frame, so the assertions see the boundary, the loading copy, and no
 * media source. File rows and media rows without an id keep the pending
 * placeholder. Every state is driven through Vite's SSR graph with synthetic
 * messages and the real English catalog, so the assertions see the actual
 * rendered markup.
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

// The head line shows the clock only; the time divider carries the date.
const expectedTime = (ms) =>
  new Intl.DateTimeFormat("en", { timeStyle: "short" }).format(new Date(ms));

const expectedIso = (ms) => new Date(ms).toISOString();

/** The controller snapshot a caller would hand the thread. */
function threadProps(overrides = {}) {
  return {
    session: SESSION,
    messages: [],
    loading: false,
    errorCode: null,
    canLoadOlder: false,
    loadingOlder: false,
    olderErrorCode: null,
    onLoadOlder: () => undefined,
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
    return await run({ render, ConversationThread, WechatMessage });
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
    const items = [...html.matchAll(/<li[^>]*class="wechat-message[^"]*"[^>]*>([\s\S]*?)<\/li>/g)].map((match) => match[1]);
    assert.equal(items.length, 2);

    assert.match(items[0], /Li Wei/, "the sender is visible on the row");
    assert.match(items[0], /See you at six\./);
    assert.match(
      items[0],
      /class="wechat-message-avatar" aria-hidden="true">L</,
      "the row paints the sender's monogram",
    );
    assert.match(
      items[0],
      /class="wechat-message-bubble"/,
      "the message text sits inside the chat bubble",
    );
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

test("own messages mirror the row and a sender run hides repeated heads", async () => {
  await withThreadModules(({ render, ConversationThread }) => {
    const html = render(
      ConversationThread,
      threadProps({
        messages: [
          message({ id: "peer-1", sender: "Li Wei", isSend: false }),
          message({ id: "own-1", sender: "Me", isSend: true, createdAt: CREATED_AT + 1_000 }),
          message({ id: "own-2", sender: "Me", isSend: true, createdAt: CREATED_AT + 2_000 }),
        ],
      }),
    );
    assert.equal(
      (html.match(/class="wechat-thread-divider"/g) ?? []).length,
      1,
      "one time block gets one divider",
    );
    const items = [...html.matchAll(/<li[^>]*class="wechat-message[^"]*"[^>]*>([\s\S]*?)<\/li>/g)].map(
      (match) => match[1],
    );
    assert.equal(items.length, 3);
    assert.equal(
      (html.match(/<li class="wechat-message"/g) ?? []).length,
      1,
      "a received row carries no direction class",
    );
    assert.equal(
      (html.match(/class="wechat-message is-send"/g) ?? []).length,
      2,
      "the own rows mirror to the right",
    );
    assert.equal(
      (items[1].match(/wechat-message-head/g) ?? []).length,
      1,
      "a direction change starts a new head line",
    );
    assert.doesNotMatch(items[2], /wechat-message-head/, "a continued run hides its head line");
    assert.equal((items[2].match(/<time/g) ?? []).length, 0, "the continued row repeats no moment");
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

test("image and voice rows with a media id mount the media boundary below the message text", async () => {
  await withThreadModules(({ render, ConversationThread }) => {
    const html = render(
      ConversationThread,
      threadProps({
        messages: [
          message({
            id: "media-image",
            kind: "image",
            text: "Look at this.",
            mediaId: "media-1",
            mediaKind: "image",
          }),
          message({ id: "media-voice", kind: "voice", text: "", mediaId: "media-2", mediaKind: "voice" }),
        ],
      }),
    );
    const items = [...html.matchAll(/<li[^>]*class="wechat-message[^"]*"[^>]*>([\s\S]*?)<\/li>/g)].map((match) => match[1]);
    assert.equal(items.length, 2);

    assert.match(
      items[0],
      /class="wechat-media"[^>]*data-media-kind="image"/,
      "the image row mounts the image media boundary",
    );
    assert.match(items[0], /class="wechat-media-loading" role="status"/);
    assert.match(items[0], /Loading image…/);
    assert.doesNotMatch(items[0], /Loading voice…/);
    // Both markers must exist before their order means anything: two -1
    // indexes would compare as "ordered" on a row that dropped the caption.
    assert.match(items[0], /Look at this\./, "the image row keeps its caption text");
    const captionAt = items[0].indexOf("Look at this.");
    const boundaryAt = items[0].indexOf('class="wechat-media"');
    assert.ok(captionAt >= 0, "the caption text is present on the row");
    assert.ok(boundaryAt >= 0, "the media boundary is present on the row");
    assert.ok(
      captionAt < boundaryAt,
      "the message text leads and the media boundary follows",
    );

    assert.match(
      items[1],
      /class="wechat-media"[^>]*data-media-kind="voice"/,
      "the voice row mounts the voice media boundary",
    );
    assert.match(items[1], /class="wechat-media-loading" role="status"/);
    assert.match(items[1], /Loading voice…/);
    assert.doesNotMatch(items[1], /Loading image…/);

    assert.doesNotMatch(
      html,
      /Media preview is not available yet/,
      "a mounted media row drops the pending copy",
    );
    assert.doesNotMatch(html, /\bsrc=/i, "the loading frame points at no media source");
    assert.doesNotMatch(html, /<img|<audio|<video/i, "SSR paints no media element before the read arms");
    assert.doesNotMatch(html, /data:/i, "no inline media payload is painted");
    assert.doesNotMatch(html, /media-1|media-2/, "the media id never reaches the DOM");
  });
});

test("the WeChat media placeholder never renders as a caption", async () => {
  await withThreadModules(({ render, ConversationThread }) => {
    const hash = "bd3f84a751aa8864c5fea0083380e8ea";
    const html = render(
      ConversationThread,
      threadProps({
        messages: [
          message({
            id: "media-hash",
            kind: "image",
            text: `[图片] ${hash}`,
            mediaId: "media-3",
            mediaKind: "image",
          }),
          message({
            id: "media-duration",
            kind: "voice",
            text: "[语音] 0:12",
            mediaId: "media-4",
            mediaKind: "voice",
          }),
          message({
            id: "media-file",
            kind: "file",
            text: "设备清单.pdf",
            file: { name: "设备清单.pdf", extension: "pdf", sizeBytes: 1024 },
            mediaKind: "file",
          }),
        ],
      }),
    );
    const items = [...html.matchAll(/<li[^>]*class="wechat-message[^"]*"[^>]*>([\s\S]*?)<\/li>/g)].map((match) => match[1]);
    assert.equal(items.length, 3);

    assert.doesNotMatch(items[0], new RegExp(hash), "the cached hash is not user copy");
    assert.doesNotMatch(items[0], /\[图片\]/, "the media label is not repeated");
    assert.match(items[0], /data-media-kind="image"/);

    assert.doesNotMatch(items[1], /\[语音\]|0:12/, "the voice fallback is not a caption");
    assert.match(items[1], /data-media-kind="voice"/);

    assert.match(items[2], /设备清单\.pdf/, "the file card keeps the name once");
    assert.doesNotMatch(
      items[2],
      /wechat-message-text/,
      "the file name is not duplicated as a message caption",
    );
  });
});

test("image and voice rows without a usable media id keep the pending copy", async () => {
  await withThreadModules(({ render, ConversationThread }) => {
    const html = render(
      ConversationThread,
      threadProps({
        messages: [
          message({ id: "image-no-id", kind: "image", text: "", mediaKind: "image" }),
          message({ id: "voice-no-id", kind: "voice", text: "Voice note", mediaKind: "voice" }),
          // An empty-string id is no id either: a falsy source must not mount
          // a boundary that would fail its read.
          message({
            id: "image-empty-id",
            kind: "image",
            text: "",
            mediaKind: "image",
            mediaId: "",
          }),
          message({
            id: "voice-null-id",
            kind: "voice",
            text: "",
            mediaKind: "voice",
            mediaId: null,
          }),
        ],
      }),
    );
    const items = [...html.matchAll(/<li[^>]*class="wechat-message[^"]*"[^>]*>([\s\S]*?)<\/li>/g)].map((match) => match[1]);
    assert.equal(items.length, 4);
    for (const item of items) {
      assert.match(item, /Media preview is not available yet/);
      assert.doesNotMatch(item, /class="wechat-media"/, "no media boundary without a usable media id");
      assert.doesNotMatch(item, /Loading image…|Loading voice…/);
    }
    assert.match(items[1], /Voice note/, "the row text still renders next to the placeholder");
    assert.ok(
      items[1].indexOf("Voice note") < items[1].indexOf("Media preview is not available yet"),
      "the text leads and the pending copy follows",
    );
    assert.doesNotMatch(html, /<img|<audio|<video/i, "no media element is rendered");
    assert.doesNotMatch(html, /\bsrc=/i, "a placeholder never points at a media source");
    assert.doesNotMatch(html, /data-media-kind=/);
  });
});

test("a video row with a media id mounts the video boundary below its caption", async () => {
  await withThreadModules(({ render, ConversationThread }) => {
    const html = render(
      ConversationThread,
      threadProps({
        messages: [
          message({
            id: "media-video",
            kind: "video",
            text: "Watch this.",
            mediaId: "media-3",
            mediaKind: "video",
          }),
        ],
      }),
    );
    const items = [...html.matchAll(/<li[^>]*class="wechat-message[^"]*"[^>]*>([\s\S]*?)<\/li>/g)].map((match) => match[1]);
    assert.equal(items.length, 1);
    assert.match(
      items[0],
      /class="wechat-media"[^>]*data-media-kind="video"/,
      "the video row mounts the video media boundary",
    );
    assert.match(items[0], /class="wechat-media-loading" role="status"/);
    assert.match(items[0], /Loading video…/);
    assert.doesNotMatch(items[0], /Loading image…|Loading voice…/);
    assert.match(items[0], /Watch this\./, "the video row keeps its caption text");
    const captionAt = items[0].indexOf("Watch this.");
    const boundaryAt = items[0].indexOf('class="wechat-media"');
    assert.ok(captionAt >= 0, "the caption text is present on the row");
    assert.ok(boundaryAt >= 0, "the video boundary is present on the row");
    assert.ok(captionAt < boundaryAt, "the message text leads and the media boundary follows");
    assert.doesNotMatch(
      html,
      /Media preview is not available yet/,
      "a mounted video row drops the pending copy",
    );
    assert.doesNotMatch(html, /\bsrc=/i, "the loading frame points at no media source");
    assert.doesNotMatch(html, /<video|<img|<audio/i, "SSR paints no media element before the read arms");
    assert.doesNotMatch(html, /pi-wechat-media:/i, "no token URL is painted before the read arms");
    assert.doesNotMatch(html, /media-3/, "the media id never reaches the DOM");
  });
});

test("video rows without a usable media id and file rows keep the pending copy", async () => {
  await withThreadModules(({ render, ConversationThread }) => {
    const html = render(
      ConversationThread,
      threadProps({
        messages: [
          message({ id: "video-no-id", kind: "video", text: "Clip", mediaKind: "video" }),
          message({
            id: "video-empty-id",
            kind: "video",
            text: "",
            mediaKind: "video",
            mediaId: "",
          }),
          message({
            id: "video-null-id",
            kind: "video",
            text: "",
            mediaKind: "video",
            mediaId: null,
          }),
          message({ id: "media-file", kind: "file", text: "contract.pdf", mediaId: "media-4" }),
        ],
      }),
    );
    assert.equal(
      (html.match(/Media preview is not available yet/g) ?? []).length,
      4,
      "video rows without an id and the file row render the pending copy",
    );
    const items = [...html.matchAll(/<li[^>]*class="wechat-message[^"]*"[^>]*>([\s\S]*?)<\/li>/g)].map((match) => match[1]);
    assert.equal(items.length, 4);
    assert.match(items[0], /Clip/, "the video text still renders next to the placeholder");
    assert.ok(
      items[0].indexOf("Clip") < items[0].indexOf("Media preview is not available yet"),
      "the text leads and the pending copy follows",
    );
    assert.match(items[3], /contract\.pdf/, "a file row keeps its name next to the placeholder");
    assert.ok(
      items[3].indexOf("contract.pdf") < items[3].indexOf("Media preview is not available yet"),
      "the file name leads and the pending copy follows",
    );
    assert.doesNotMatch(html, /class="wechat-media"/, "no media boundary without a usable media id");
    assert.doesNotMatch(html, /Loading video…|Loading image…|Loading voice…/);
    assert.doesNotMatch(html, /<video|<img|<audio/i, "no media element is rendered");
    assert.doesNotMatch(html, /\bsrc=/i, "a placeholder never points at a media source");
    assert.doesNotMatch(html, /data:/i, "no inline media payload is painted");
    assert.doesNotMatch(html, /media-4/, "the media id never reaches the DOM");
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
    const items = [...html.matchAll(/<li[^>]*class="wechat-message[^"]*"[^>]*>([\s\S]*?)<\/li>/g)].map((match) => match[1]);
    assert.equal(items.length, 2);
    assert.match(items[0], /You joined the group\./);
    assert.match(
      items[0],
      /class="wechat-message-system"/,
      "a system notice centers as its own notice row",
    );
    assert.doesNotMatch(
      items[0],
      /wechat-message-bubble/,
      "a system notice has no reply bubble",
    );
    assert.doesNotMatch(items[0], /Media preview is not available yet/);
    assert.match(items[1], /Media preview is not available yet/);
  });
});

test("quotes, forwards, app cards, stickers, and system events render as their own shapes", async () => {
  await withThreadModules(({ render, WechatMessage }) => {
    const quote = render(WechatMessage, {
      message: message({
        id: "quote-1",
        kind: "file",
        text: "有货，今天可以发。",
        quote: { sender: "Li Wei", text: "这个型号还有货吗？" },
      }),
    });
    assert.match(quote, /class="wechat-message-quote"/);
    assert.match(quote, /aria-label="Quoted message"/);
    assert.match(quote, /Li Wei/);
    assert.match(quote, /这个型号还有货吗？/);
    assert.match(quote, /有货，今天可以发。/);
    assert.doesNotMatch(quote, /<appmsg/i);

    const forward = render(WechatMessage, {
      message: message({
        id: "forward-1",
        kind: "other",
        text: "",
        forward: { title: "聊天记录", count: 2, preview: ["第一条", "第二条"] },
      }),
    });
    assert.match(forward, /class="wechat-message-forward"/);
    assert.match(forward, /聊天记录/);
    assert.match(forward, /2 messages/);
    assert.match(forward, /第一条/);
    assert.doesNotMatch(forward, /wechat-message-system/);

    const app = render(WechatMessage, {
      message: message({
        id: "app-1",
        kind: "other",
        text: "100 元",
        app: { type: "transfer", title: "转账", description: "请收款" },
      }),
    });
    assert.match(app, /class="wechat-message-app"/);
    assert.match(app, /Transfer/);
    assert.match(app, /转账/);
    assert.match(app, /请收款/);
    assert.doesNotMatch(app, /https?:\/\//);

    const sticker = render(WechatMessage, {
      message: message({
        id: "sticker-1",
        kind: "other",
        text: "",
        sticker: { animated: true },
      }),
    });
    assert.match(sticker, /class="wechat-message-sticker"/);
    assert.match(sticker, /Animated sticker/);

    const system = render(WechatMessage, {
      message: message({
        id: "system-1",
        kind: "other",
        text: "你撤回了一条消息",
        system: { text: "你撤回了一条消息" },
      }),
    });
    assert.match(system, /class="wechat-message-system"/);
    assert.match(system, /你撤回了一条消息/);
    assert.doesNotMatch(system, /wechat-message-avatar/);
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

test("the message loading row owns the body until the read answers", async () => {
  await withThreadModules(({ render, ConversationThread }) => {
    const first = render(ConversationThread, threadProps({ loading: true }));
    assert.match(first, /class="private-domain-loading" role="status"/);
    assert.match(first, /Loading messages…/);
    assert.doesNotMatch(first, /No messages/);

    // The controller clears `messages` at every read start, so a thread is
    // never loading with rows; the branch order still makes the loading row
    // win, which is what keeps that invariant true on screen.
    const overlap = render(
      ConversationThread,
      threadProps({ messages: [message()], loading: true }),
    );
    assert.match(overlap, /private-domain-loading/, "the loading row owns the body");
    assert.doesNotMatch(overlap, /See you at six\./, "no row paints behind the loading row");
    assert.doesNotMatch(overlap, /aria-busy/, "the thread list is never marked busy");
    assert.doesNotMatch(overlap, /No messages/, "loading is not an empty thread");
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

test("a load-older action sits above the rows only when a wider window is possible", async () => {
  await withThreadModules(({ render, ConversationThread }) => {
    const wide = render(
      ConversationThread,
      threadProps({ messages: [message()], canLoadOlder: true }),
    );
    assert.match(wide, /class="conversation-thread-older"/);
    assert.match(
      wide,
      /<button[^>]*>[\s\S]*?Load older messages/,
      "the action is a labeled button",
    );
    assert.doesNotMatch(wide, /<button[^>]*disabled[^>]*>/, "an idle action is enabled");
    assert.doesNotMatch(wide, /Loading older messages…/, "no loading copy before a read starts");
    assert.doesNotMatch(wide, /role="status"/, "an idle action is not a status row");
    assert.ok(
      wide.indexOf("Load older messages") < wide.indexOf("See you at six."),
      "the action sits above the message rows",
    );

    // Fewer rows than the window means the history is exhausted: no action,
    // and no empty older row either.
    const exhausted = render(
      ConversationThread,
      threadProps({ messages: [message()], canLoadOlder: false }),
    );
    assert.doesNotMatch(exhausted, /Load older messages/);
    assert.doesNotMatch(exhausted, /conversation-thread-older/);
    assert.doesNotMatch(exhausted, /role="status"/);
    assert.match(exhausted, /See you at six\./, "the rows stay without a wider window");

    // The neutral pane has no thread to grow, even when the flag is set.
    const neutral = render(
      ConversationThread,
      threadProps({ session: null, canLoadOlder: true, loadingOlder: true }),
    );
    assert.doesNotMatch(neutral, /Load older messages|Loading older messages/);
    assert.match(neutral, /Select a conversation/);
  });
});

test("an older read keeps the rows while the action is busy and disabled", async () => {
  await withThreadModules(({ render, ConversationThread }) => {
    const html = render(
      ConversationThread,
      threadProps({ messages: [message()], canLoadOlder: true, loadingOlder: true }),
    );
    assert.match(html, /class="conversation-thread-older"/);
    assert.match(
      html,
      /<p class="conversation-thread-older-status" role="status">Loading older messages…<\/p>/,
      "the busy row announces the read",
    );
    assert.match(
      html,
      /<button[^>]*disabled[^>]*>[\s\S]*?Load older messages/,
      "the action is disabled while the older page loads",
    );
    assert.match(html, /class="conversation-thread-messages"/, "the retained list stays mounted");
    assert.match(html, /See you at six\./, "the retained rows stay on screen");
    assert.doesNotMatch(
      html,
      /private-domain-loading/,
      "a retained thread never shows the pane loading row",
    );
    assert.doesNotMatch(html, /role="alert"/, "a busy older read is not a failure");
    assert.ok(
      html.indexOf("Loading older messages…") < html.indexOf("See you at six."),
      "the busy row sits above the message rows",
    );
  });
});

test("an older-read failure stays a compact code notice with Retry, not the pane alert", async () => {
  await withThreadModules(({ render, ConversationThread }) => {
    const html = render(
      ConversationThread,
      threadProps({
        messages: [message()],
        canLoadOlder: true,
        olderErrorCode: "WECHAT_TIMEOUT",
      }),
    );
    assert.match(html, /class="conversation-thread-older"/);
    assert.match(html, /<code>WECHAT_TIMEOUT<\/code>/, "the stable code stays visible");
    assert.match(html, /did not answer in time/, "the shared code copy explains the failure");
    assert.match(
      html,
      /<p class="conversation-thread-older-error" role="status">/,
      "the compact failure is announced to assistive tech",
    );
    assert.match(html, /<button[^>]*>[\s\S]*?Retry/, "the older row offers Retry");
    assert.doesNotMatch(html, /<button[^>]*disabled[^>]*>[\s\S]*?Retry/, "an idle Retry is enabled");
    assert.doesNotMatch(html, /Load older messages/, "Retry replaces the plain action");
    assert.doesNotMatch(
      html,
      /role="alert"/,
      "the pane alert stays reserved for initial and selection reads",
    );
    assert.match(html, /See you at six\./, "the rows stay readable behind the failure");
    assert.ok(
      html.indexOf("WECHAT_TIMEOUT") < html.indexOf("See you at six."),
      "the failure sits above the message rows",
    );

    // The main thread failure keeps its own shared notice and never paints the
    // older row: the two failure scopes stay separate.
    const main = render(
      ConversationThread,
      threadProps({ messages: [message()], errorCode: "WECHAT_KEY_PARTIAL" }),
    );
    assert.match(main, /role="alert"/);
    assert.doesNotMatch(main, /conversation-thread-older/);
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

test("a focused search hit swaps older paging for a banner and tints its row", async () => {
  await withThreadModules(({ render, ConversationThread }) => {
    const first = message({ id: "focus-first", createdAt: CREATED_AT - 1000 });
    const target = message({ id: "focus-target", text: "the matched line" });
    const focused = render(
      ConversationThread,
      threadProps({
        messages: [first, target],
        canLoadOlder: true,
        focusActive: true,
        focusMessageId: "focus-target",
      }),
    );
    assert.match(focused, /class="conversation-thread-focus"/);
    assert.match(focused, /Showing messages around a search result\./);
    assert.match(focused, /Back to latest/);
    assert.doesNotMatch(focused, /Load older messages/, "focus hides older paging");
    assert.equal(
      (focused.match(/wechat-message-focus/g) ?? []).length,
      1,
      "only the focused row is tinted",
    );
    assert.match(
      focused,
      /class="wechat-message wechat-message-focus" data-message-id="focus-target"/,
    );

    const normal = render(
      ConversationThread,
      threadProps({ messages: [first, target], canLoadOlder: true }),
    );
    assert.doesNotMatch(normal, /conversation-thread-focus/);
    assert.doesNotMatch(normal, /wechat-message-focus/);
    assert.match(normal, /Load older messages/, "latest mode keeps the older action");
  });
});

test("the thread head carries the watch chip for the open conversation", async () => {
  await withThreadModules(({ render, ConversationThread }) => {
    const noop = () => undefined;
    const unwatched = render(ConversationThread, threadProps({ onSetWatch: noop }));
    const head =
      unwatched.match(/<header class="conversation-thread-head">([\s\S]*?)<\/header>/)?.[1] ?? "";
    assert.ok(head, "the thread head renders");
    assert.match(
      head,
      /<button[^>]*class="[^"]*conversation-thread-watch[^"]*"[^>]*aria-pressed="false"[^>]*>[\s\S]*?Watch this conversation<\/button>/,
      "an unwatched thread offers watching with its state exposed",
    );
    assert.ok(
      head.indexOf("conversation-thread-kind") < head.indexOf("conversation-thread-watch"),
      "the chip sits beside the kind chip",
    );

    const watched = render(
      ConversationThread,
      threadProps({ watched: true, onSetWatch: noop }),
    );
    assert.match(
      watched,
      /<button[^>]*class="[^"]*conversation-thread-watch is-watched[^"]*"[^>]*aria-pressed="true"[^>]*>[\s\S]*?Stop watching<\/button>/,
      "a watched thread tints the chip and offers the inverse",
    );
    assert.doesNotMatch(watched, />Watch this conversation</);

    // Without the caller's callback the pane stays presentational: no toggle.
    const bare = render(ConversationThread, threadProps());
    assert.doesNotMatch(bare, /Watch this conversation|Stop watching/);

    // The neutral pane has no conversation to watch.
    const neutral = render(
      ConversationThread,
      threadProps({ session: null, watched: true, onSetWatch: noop }),
    );
    assert.doesNotMatch(neutral, /Watch this conversation|Stop watching/);
  });

  // SSR markup carries no handlers, so the toggle's intent is pinned at the
  // source: the click forwards the open session's pair and the inverted flag.
  const threadSource = await readFile(
    new URL("../src/features/wechat/conversations/ConversationThread.tsx", import.meta.url),
    "utf8",
  );
  assert.match(
    threadSource,
    /onClick=\{\(\) => onSetWatch\(session\.id, session\.title, !watched\)\}/,
    "the toggle forwards the session pair and the inverted watch flag",
  );
});

test("the thread head carries one side-panel toggle and its badge", async () => {
  await withThreadModules(({ render, ConversationThread }) => {
    const noop = () => undefined;
    const closed = render(
      ConversationThread,
      threadProps({ onToggleSidePanel: noop, issueCount: 3 }),
    );
    const head =
      closed.match(/<header class="conversation-thread-head">([\s\S]*?)<\/header>/)?.[1] ?? "";
    assert.ok(head, "the thread head renders");
    assert.match(head, /class="conversation-thread-actions"/);
    assert.match(
      head,
      /aria-expanded="false"[^>]*class="[^"]*conversation-thread-panel-toggle[^"]*"/,
      "the toggle exposes the panel's closed state",
    );
    assert.match(head, /aria-label="Smart issues"/);
    assert.match(head, /class="conversation-thread-count"[^>]*>3</);
    assert.equal(
      (head.match(/conversation-thread-panel-toggle/g) ?? []).length,
      1,
      "one panel toggle, not one per destination",
    );
    // The destination switch lives in the panel's tab strip, not the head.
    assert.doesNotMatch(head, /aria-label="Assistant"/);
    assert.doesNotMatch(head, /aria-label="Issues"/);

    const open = render(
      ConversationThread,
      threadProps({ onToggleSidePanel: noop, sidePanelOpen: true }),
    );
    assert.match(open, /aria-expanded="true"/, "an open panel is reflected on the toggle");

    // Zero open issues hides the badge; no callback hides the toggle.
    const zero = render(
      ConversationThread,
      threadProps({ onToggleSidePanel: noop, issueCount: 0 }),
    );
    assert.doesNotMatch(zero, /conversation-thread-count/);
    const bare = render(ConversationThread, threadProps());
    assert.doesNotMatch(bare, /conversation-thread-panel-toggle/);
  });
});

test("the source keeps the shared notice, the mount scroll, and the catalog time label", async () => {
  // SSR markup carries no event wiring, so the retry/time contract is pinned at
  // the source: the thread must keep the shared error notice and the message
  // row must derive its label through wechatClockLabel. React text rendering
  // must stay the only path for message text.
  const threadSource = await readFile(
    new URL("../src/features/wechat/conversations/ConversationThread.tsx", import.meta.url),
    "utf8",
  );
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
  assert.doesNotMatch(
    threadSource,
    /WechatCoverageNotice/,
    "coverage is one workbench-level banner, not a per-pane notice",
  );
  assert.doesNotMatch(threadSource, /aria-busy/, "the thread list is never marked busy");

  // No DOM harness exists here, so the scroll contract is pinned at the
  // source: the message list takes one stable callback ref that pins a fresh
  // mount to its newest row and keeps the node for the older-read anchor.
  // Server rendering never calls a callback ref or runs a layout effect.
  assert.match(
    threadSource,
    /ref=\{attachMessageList\}/,
    "the message list takes the stable mount-scroll callback ref",
  );
  assert.match(
    threadSource,
    /const attachMessageList = useCallback\(\(node: HTMLOListElement \| null\) => \{[\s\S]*?listRef\.current = node;[\s\S]*?node\.scrollTop = node\.scrollHeight;[\s\S]*?\}, \[\]\);/,
    "a freshly mounted list is pinned to its newest row and tracked for the anchor",
  );
  assert.match(
    threadSource,
    /const handleLoadOlder = \(\) => \{[\s\S]*?olderAnchorRef\.current =[\s\S]*?scrollHeight: list\.scrollHeight,[\s\S]*?top: list\.getBoundingClientRect\(\)\.top,[\s\S]*?onLoadOlder\(\);[\s\S]*?\};/,
    "the click records the list height and viewport top before asking for the larger page",
  );
  assert.match(
    threadSource,
    /useLayoutEffect\(\(\) => \{\s*const list = listRef\.current;\s*const anchor = olderAnchorRef\.current;\s*if \(anchor === null\) return;\s*olderAnchorRef\.current = null;\s*if \(list === null\) return;\s*list\.scrollTop \+=\s*list\.scrollHeight -\s*anchor\.scrollHeight \+\s*\(list\.getBoundingClientRect\(\)\.top - anchor\.top\);\s*\}, \[messages\]\);/,
    "the larger page re-anchors by the height delta plus the list-top delta, so the exhausting read that unmounts the older row above the list moves nothing",
  );
  assert.match(
    threadSource,
    /useLayoutEffect\(\(\) => \{\s*olderAnchorRef\.current = null;\s*focusScrolledRef\.current = null;\s*setAwayFromLatest\(false\);\s*\}, \[sessionId\]\);/,
    "a session switch drops a pending anchor, the focus scroll mark, and the away flag",
  );
  assert.match(
    threadSource,
    /const focusScrollKey = focusActive/,
    "the thread centers only in focus mode",
  );
  assert.match(
    threadSource,
    /row\.scrollIntoView\(\{ block: "center" \}\)/,
    "the focused row is centered",
  );
  assert.match(
    threadSource,
    /className="conversation-thread-focus"/,
    "focus mode carries its own banner",
  );
  assert.match(
    threadSource,
    /onBackToLatest/,
    "the banner offers the return to latest",
  );
  assert.match(
    threadSource,
    /import \{ Button, TooltipButton \} from "\.\.\/\.\.\/\.\.\/components\/ui"/,
    "the older action uses the shared Button primitive",
  );
  assert.match(
    threadSource,
    /t\(wechatErrorCopyKey\(olderErrorCode\)\)/,
    "an older failure reuses the stable-code copy",
  );
  assert.match(
    threadSource,
    /t\("wechat\.error\.retry"\)/,
    "an older failure reuses the shared Retry copy",
  );
  assert.equal(
    (threadSource.match(/onClick=\{handleLoadOlder\}/g) ?? []).length,
    2,
    "the plain action and its Retry both ask for the older page",
  );
  assert.doesNotMatch(threadSource, /useEffect\(/, "the thread mounts with layout effects only");

  const messageSource = await readFile(
    new URL("../src/features/wechat/conversations/WechatMessage.tsx", import.meta.url),
    "utf8",
  );
  assert.match(
    messageSource,
    /wechatClockLabel\(message\.createdAt, locale\)/,
    "the head line shows the clock; the divider carries the date",
  );
  // The media boundary is the shared per-row container; the row itself never
  // reads a payload or injects markup.
  assert.match(
    messageSource,
    /import \{ WechatMedia \} from "\.\/WechatMedia"/,
    "image and voice rows mount the shared media container",
  );
  assert.match(messageSource, /<WechatMedia message=\{message\} \/>/);
  assert.match(
    messageSource,
    /import \{ WechatVideo \} from "\.\/WechatVideo"/,
    "video rows mount the shared video container",
  );
  assert.match(messageSource, /<WechatVideo message=\{message\} \/>/);
  assert.doesNotMatch(messageSource, /dangerouslySetInnerHTML/);
});

test("a parsed app card renders its title and preserves the body lines", async () => {
  await withThreadModules(({ render, ConversationThread }) => {
    const html = render(
      ConversationThread,
      threadProps({
        messages: [
          message({
            id: "card-1",
            sender: "重庆市医疗保障局",
            kind: "other",
            text: "[链接] 医保账户变动提醒 · 变动类型：医保消费",
            card: {
              title: "医保账户变动提醒",
              description:
                "变动类型：医保消费\n变动原因：关联账户支付 32.80 元\n变动时间：2026-11-23 15:29:24",
            },
          }),
        ],
      }),
    );
    assert.match(html, /class="wechat-message-card"/);
    assert.match(html, /class="wechat-message-card-title">医保账户变动提醒</);
    assert.match(html, /变动类型：医保消费\n变动原因：关联账户支付 32\.80 元/);
    assert.doesNotMatch(html, /\[链接\]/, "the flattened text is replaced by the card");
    assert.doesNotMatch(html, /CDATA/);
    assert.doesNotMatch(html, /wechat-message-text/);
    assert.doesNotMatch(html, /wechat-message-pending/);
  });
});

test("the reading pane head reads the conversation avatar immediately", async () => {
  const source = await readFile(
    new URL(
      "../src/features/wechat/conversations/ConversationThread.tsx",
      import.meta.url,
    ),
    "utf8",
  );
  const call = source.match(/<ConversationAvatar[\s\S]*?\/>/)?.[0] ?? "";
  assert.ok(call, "the head renders the conversation avatar");
  assert.match(call, /className="conversation-thread-avatar"/);
  assert.match(call, /username=\{session\.id\}/);
  assert.doesNotMatch(call, /lazy/, "the head is already visible, so it reads at once");
});

test("a fresh thread paints no back-to-latest control", async () => {
  await withThreadModules(({ render, ConversationThread }) => {
    const html = render(ConversationThread, threadProps({ messages: [message()] }));
    assert.doesNotMatch(html, /conversation-thread-jump/);
  });
});

test("the thread wires the scroll threshold to the floating return control", async () => {
  const source = await readFile(
    new URL("../src/features/wechat/conversations/ConversationThread.tsx", import.meta.url),
    "utf8",
  );
  assert.match(source, /onScroll=\{handleThreadScroll\}/);
  assert.match(
    source,
    /isAwayFromLatest\(node\.scrollHeight, node\.scrollTop, node\.clientHeight\)/,
  );
  assert.match(source, /className="conversation-thread-jump"/);
  assert.match(
    source,
    /scrollTo\(\{ top: list\.scrollHeight, behavior: "smooth" \}\)/,
  );
});

test("the head offers the audit export menu only when the gate is wired", async () => {
  await withThreadModules(({ render, ConversationThread }) => {
    const without = render(ConversationThread, threadProps({ messages: [message()] }));
    assert.doesNotMatch(without, /aria-haspopup="menu"/);
    assert.doesNotMatch(without, />Export</);

    const idle = render(
      ConversationThread,
      threadProps({
        messages: [message()],
        exportConversation: { busy: false, onExport: () => undefined },
      }),
    );
    assert.match(idle, /aria-haspopup="menu"/);
    assert.match(idle, /conversation-thread-export-trigger/);
    assert.match(idle, />Export</);

    const busy = render(
      ConversationThread,
      threadProps({
        messages: [message()],
        exportConversation: { busy: true, onExport: () => undefined },
      }),
    );
    assert.match(busy, /Exporting…/);
    assert.match(busy, /disabled/);
  });
});
