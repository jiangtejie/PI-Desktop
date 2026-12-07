/**
 * Customers surface: the read-only contact directory.
 *
 * `CustomersView` is the presentational SSR seam for the configured page: it
 * takes the local search text and one `ContactsState` and renders the header,
 * search field, the shared coverage banner, the shared failure notice, and the
 * list/empty/loading body, so every combined state is reachable without the
 * preload bridge or the controller. The body keeps failure and emptiness
 * apart: an error with no rows shows only the notice, and the empty variant
 * follows the loaded query rather than the field text. Server rendering runs
 * no effects, so the debounce and the Settings-close reload are pinned as
 * explicit source checks where the contract is an event wiring, and this file
 * says so.
 *
 * `customersSurfaceView` and `CustomersGateView` cover the connection gates —
 * including the failed first status read, which keeps the shared notice and
 * Retry instead of an eternal loading frame. A server render never reaches the
 * flow or the data API.
 *
 * Only synthetic contacts and coverage; no account data, keys, or real contact
 * rows are used anywhere in this file.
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

const CONTACT_ALPHA = {
  id: "wxid_alpha",
  username: "wxid_alpha",
  displayName: "Alpha",
  nickname: "Al",
  remark: "Alpha Remark",
  kind: "direct",
  sortLetter: "A",
  sortKey: "Alpha",
};
const CONTACT_BETA = {
  id: "wxid_beta",
  username: "wxid_beta",
  displayName: "Beta",
  remark: "Beta Remark",
  kind: "direct",
  sortLetter: "B",
  sortKey: "Beta",
};
const CONTACT_GAMMA = {
  id: "wxid_gamma",
  username: "wxid_gamma",
  displayName: "Gamma",
  remark: "Gamma Remark",
  nickname: "Gam",
  kind: "direct",
  sortLetter: "G",
  sortKey: "Gamma",
};

const PARTIAL_COVERAGE = {
  layer: "db-keys",
  matched: 3,
  total: 4,
  missing: ["contact/contact.db"],
  invalid: [],
  skipped: [],
  required: { session: true, contact: true, message: true },
  ok: false,
  partial: true,
};

/** The controller snapshot a caller would hand the customers view. */
function contactsState(overrides = {}) {
  return {
    contacts: [],
    loading: false,
    errorCode: null,
    coverage: null,
    query: "",
    capped: false,
    ...overrides,
  };
}

function viewProps(state, query = "", overrides = {}) {
  return {
    query,
    state,
    selectedContact: null,
    onSelectContact: () => undefined,
    onQueryChange: () => undefined,
    onRetry: () => undefined,
    ...overrides,
  };
}

/** One complete connection-flow snapshot with every field a gate reads. */
function flowState(overrides = {}) {
  return {
    status: null,
    loading: true,
    busy: null,
    actionError: null,
    staged: { root: null, keyRing: null, imageKeys: false },
    acquisition: null,
    consentChecked: false,
    replacing: false,
    ...overrides,
  };
}

async function withCustomersModules(run) {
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
    const { CustomersView, CustomersGateView, customersSurfaceView } =
      await server.ssrLoadModule("/src/features/wechat/customers/CustomersSurface.tsx");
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
    return await run({ render, CustomersView, CustomersGateView, customersSurfaceView });
  } finally {
    await server.close();
  }
}

test("the configured page renders the header, the search field, and the empty directory", async () => {
  await withCustomersModules(({ render, CustomersView }) => {
    const html = render(CustomersView, viewProps(contactsState()));
    assert.match(html, /<h1[^>]*>Customers<\/h1>/);
    assert.match(html, /Read-only WeChat contacts from the connected account\./);
    // The search is one labeled native input: no store, no assistant panel.
    assert.match(html, /<input[^>]*aria-label="Search contacts"/);
    assert.match(html, /<input[^>]*placeholder="Search contacts"/);
    assert.match(html, /<input[^>]*value=""/);
    assert.doesNotMatch(html, /class="assistant-panel/);
    // An account without contacts explains how they arrive.
    assert.match(html, /No contacts yet/);
    assert.match(html, /Contacts from the connected WeChat account will appear here\./);
    assert.doesNotMatch(html, /No matching contacts/);
    assert.doesNotMatch(html, /role="alert"/);
  });
});

test("the search field carries the typed query", async () => {
  await withCustomersModules(({ render, CustomersView }) => {
    const html = render(CustomersView, viewProps(contactsState(), "wang"));
    assert.match(html, /<input[^>]*value="wang"/, "the input renders the local query");
    assert.match(html, /<input[^>]*aria-label="Search contacts"/);
  });
});

test("contact rows render grouped and sorted like WeChat", async () => {
  await withCustomersModules(({ render, CustomersView }) => {
    const html = render(
      CustomersView,
      viewProps(
        contactsState({
          contacts: [CONTACT_GAMMA, CONTACT_ALPHA, CONTACT_BETA],
          query: "",
        }),
      ),
    );
    const lists = [...html.matchAll(/<ul class="customers-list"[^>]*>([\s\S]*?)<\/ul>/g)].map(
      (match) => match[1],
    );
    assert.equal(lists.length, 3, "one list per letter");
    const rows = [...html.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/g)].map(
      (match) => match[1],
    );
    assert.equal(rows.length, 3, "every contact row renders");
    assert.match(rows[0], /Alpha/);
    assert.match(rows[0], /Al/, "the nickname is part of the secondary line");
    assert.match(rows[0], /wxid_alpha/, "the username renders raw");
    assert.match(rows[1], /Beta/);
    assert.match(rows[1], /Beta Remark/);
    assert.match(rows[2], /Gamma/);
    assert.ok(
      html.indexOf(">A</button>") < html.indexOf(">B</button>") &&
        html.indexOf(">B</button>") < html.indexOf(">G</button>"),
      "letters run A, B, G",
    );
    assert.ok(
      html.indexOf("Alpha") < html.indexOf("Beta") &&
        html.indexOf("Beta") < html.indexOf("Gamma"),
      "contacts sort inside their letter sections, not input order",
    );
    assert.match(html, /<button[^>]*class="customers-row"/, "rows are selectable");
    assert.match(html, /aria-expanded="true"/, "sections start expanded");
    assert.match(
      html,
      /aria-controls="customers-section-letter-A"/,
      "the heading controls its list",
    );
    assert.match(html, /id="customers-section-letter-A"/);
  });
});

test("group chats and official accounts precede the pinyin letters", async () => {
  await withCustomersModules(({ render, CustomersView }) => {
    const html = render(
      CustomersView,
      viewProps(
        contactsState({
          contacts: [
            CONTACT_ALPHA,
            {
              id: "123@chatroom",
              username: "123@chatroom",
              displayName: "Project group",
              kind: "group",
              sortLetter: "#",
              sortKey: "Project group",
            },
            {
              id: "gh_abcdef",
              username: "gh_abcdef",
              displayName: "Example official",
              kind: "official",
              sortLetter: "#",
              sortKey: "Example official",
            },
          ],
        }),
      ),
    );
    assert.ok(
      html.indexOf(">Groups</button>") < html.indexOf(">Official accounts</button>"),
      "group chats come before official accounts",
    );
    assert.ok(
      html.indexOf(">Official accounts</button>") < html.indexOf(">A</button>"),
      "official accounts come before the direct-contact letters",
    );
    assert.match(html, /123@chatroom/, "a group id keeps its own @ separator");
    assert.doesNotMatch(html, /@123@chatroom/, "the group id gets no second, leading @");
    assert.match(html, /gh_abcdef/, "an official id renders as-is");
    assert.doesNotMatch(html, /@gh_abcdef/, "the official id gets no handle prefix");
  });
});

test("an unnamed group gets a labeled title and its id stays the meta", async () => {
  await withCustomersModules(({ render, CustomersView }) => {
    const unnamed = {
      id: "54045626068@chatroom",
      username: "54045626068@chatroom",
      displayName: "54045626068@chatroom",
      kind: "group",
      sortLetter: "#",
      sortKey: "54045626068@chatroom",
    };
    const named = {
      id: "456@chatroom",
      username: "456@chatroom",
      displayName: "Studio",
      nickname: "Studio",
      kind: "group",
      sortLetter: "#",
      sortKey: "Studio",
    };
    const html = render(
      CustomersView,
      viewProps(
        contactsState({ contacts: [unnamed, named] }),
        "",
        { selectedContact: unnamed },
      ),
    );
    assert.match(
      html,
      /class="customers-row-title">Group 54045626068</,
      "the raw chatroom id never becomes the title",
    );
    const metas = [...html.matchAll(/class="customers-row-meta">([^<]*)</g)].map(
      (match) => match[1],
    );
    assert.ok(
      metas.includes("54045626068@chatroom"),
      "the full id stays as the meta identifier",
    );
    assert.ok(
      metas.includes("456@chatroom"),
      "a name repeated in the nickname column is not repeated in the meta",
    );
    assert.ok(
      !metas.includes("Studio · 456@chatroom"),
      "the display name is not duplicated in the meta",
    );
    assert.match(
      html,
      /class="contact-detail"[^>]*aria-label="Group 54045626068"/,
      "the detail card uses the same labeled title",
    );
  });
});

test("selecting a contact opens its read-only identity card", async () => {
  await withCustomersModules(({ render, CustomersView }) => {
    const state = contactsState({
      contacts: [CONTACT_ALPHA, CONTACT_BETA],
    });
    const html = render(
      CustomersView,
      viewProps(state, "", { selectedContact: CONTACT_ALPHA }),
    );
    assert.match(html, /class="contact-detail"/);
    assert.match(html, /<h2>Alpha<\/h2>/);
    assert.match(html, /aria-current="true"/, "the open row is marked current");
    assert.match(html, /Remark/);
    assert.match(html, /Nickname/);
    assert.match(html, /Al/);
    assert.match(html, /WeChat ID/);
    assert.match(html, /wxid_alpha/);
    assert.match(html, /Read-only contact information/);
    assert.match(html, /contact-avatar contact-avatar-lg/, "the detail carries a large avatar");
    assert.doesNotMatch(html, /Select a contact/, "the neutral prompt yields to the card");

    const empty = render(CustomersView, viewProps(state));
    assert.match(empty, /Select a contact/);
    assert.match(empty, /Choose a contact on the left to see their read-only details\./);
  });
});

test("an empty directory distinguishes no contacts from no matches", async () => {
  await withCustomersModules(({ render, CustomersView }) => {
    const empty = render(CustomersView, viewProps(contactsState()));
    assert.match(empty, /No contacts yet/);
    assert.match(empty, /Contacts from the connected WeChat account will appear here\./);
    assert.doesNotMatch(empty, /No matching contacts/);
    assert.match(
      empty,
      /<h2>No contacts yet<\/h2>/,
      "the empty heading is an h2 under the page h1",
    );

    const noMatch = render(
      CustomersView,
      viewProps(contactsState({ query: "wang" }), "wang"),
    );
    assert.match(noMatch, /No matching contacts/);
    assert.match(noMatch, /Try a different name, remark, or WeChat ID\./);
    assert.doesNotMatch(noMatch, /No contacts yet/);
    assert.doesNotMatch(noMatch, /Contacts from the connected WeChat account/);
    assert.match(noMatch, /<h2>No matching contacts<\/h2>/);
  });
});

test("the empty variant follows the loaded query, not the field text", async () => {
  await withCustomersModules(({ render, CustomersView }) => {
    // The field is cleared, but the rows on screen still belong to the
    // previous search: the no-match copy must not flip to "No contacts yet"
    // while the empty query is still pending (or if it is never sent).
    const cleared = render(
      CustomersView,
      viewProps(contactsState({ query: "wang" }), ""),
    );
    assert.match(cleared, /<input[^>]*value=""/, "the field shows the cleared text");
    assert.match(cleared, /No matching contacts/);
    assert.doesNotMatch(cleared, /No contacts yet/);

    // A non-empty field whose loaded query is still the empty browse keeps
    // the directory copy until that search actually answers.
    const typing = render(
      CustomersView,
      viewProps(contactsState({ query: "" }), "wang"),
    );
    assert.match(typing, /No contacts yet/);
    assert.doesNotMatch(typing, /No matching contacts/);
  });
});

test("partial key coverage renders the shared banner once", async () => {
  await withCustomersModules(({ render, CustomersView }) => {
    const html = render(
      CustomersView,
      viewProps(
        contactsState({
          contacts: [CONTACT_ALPHA],
          coverage: PARTIAL_COVERAGE,
        }),
      ),
    );
    assert.equal(
      (html.match(/Keys cover 3 of 4 databases\./g) ?? []).length,
      1,
      "the banner renders exactly once",
    );
    assert.match(html, /class="[^"]*wechat-coverage-notice[^"]*"/);
  });
});

test("a failed read keeps its stable code and offers Retry above the rows", async () => {
  await withCustomersModules(({ render, CustomersView }) => {
    const html = render(
      CustomersView,
      viewProps(
        contactsState({
          contacts: [CONTACT_ALPHA],
          errorCode: "WECHAT_DB_BUSY",
        }),
      ),
    );
    assert.equal((html.match(/role="alert"/g) ?? []).length, 1);
    assert.match(html, /<code>WECHAT_DB_BUSY<\/code>/);
    assert.match(html, /Close WeChat and try again/);
    assert.match(html, /<button[^>]*>[\s\S]*?Retry<\/button>/, "the notice offers Retry");
    assert.match(html, /Alpha/, "a failed search keeps the retained rows");
    assert.ok(
      html.indexOf("WECHAT_DB_BUSY") < html.indexOf("Alpha"),
      "the failure renders above the retained rows",
    );
  });
});

test("a failed first read with no rows shows only the error notice", async () => {
  await withCustomersModules(({ render, CustomersView }) => {
    // The first contact read failed and retained nothing: the page must not
    // read as an empty directory underneath the notice, for the browse query
    // or for a search query.
    for (const query of ["", "wang"]) {
      const html = render(
        CustomersView,
        viewProps(contactsState({ errorCode: "WECHAT_KEY_PARTIAL", query }), query),
      );
      assert.equal((html.match(/role="alert"/g) ?? []).length, 1, `one notice for "${query}"`);
      assert.match(html, /<code>WECHAT_KEY_PARTIAL<\/code>/);
      assert.match(html, /Only some databases could be decrypted/);
      assert.match(html, /<button[^>]*>[\s\S]*?Retry<\/button>/, "the notice offers Retry");
      assert.doesNotMatch(html, /class="customers-empty"/, "no empty card under the failure");
      assert.doesNotMatch(html, /No contacts yet/);
      assert.doesNotMatch(
        html,
        /Contacts from the connected WeChat account will appear here\./,
      );
      assert.doesNotMatch(html, /No matching contacts/);
      assert.doesNotMatch(html, /private-domain-loading/);
    }
  });
});

test("a query load keeps the retained rows and marks the list busy", async () => {
  await withCustomersModules(({ render, CustomersView }) => {
    const busy = render(
      CustomersView,
      viewProps(
        contactsState({
          contacts: [CONTACT_ALPHA],
          loading: true,
          query: "wang",
        }),
        "wang",
      ),
    );
    assert.match(busy, /aria-busy="true"/, "the retained list is marked busy");
    assert.match(busy, /Alpha/);
    assert.doesNotMatch(busy, /role="status"/, "no loading body replaces retained rows");

    const idle = render(
      CustomersView,
      viewProps(contactsState({ contacts: [CONTACT_ALPHA] })),
    );
    assert.doesNotMatch(idle, /aria-busy/, "an idle list is not busy");
  });
});

test("the loading body only appears when there is nothing to retain", async () => {
  await withCustomersModules(({ render, CustomersView }) => {
    const html = render(
      CustomersView,
      viewProps(contactsState({ loading: true, query: "" })),
    );
    assert.match(html, /<div class="private-domain-loading" role="status">Loading contacts…<\/div>/);
    assert.doesNotMatch(html, /No contacts yet/, "loading never reads as an empty directory");
    assert.doesNotMatch(html, /class="customers-list"/);

    // A pending search with no retained rows is a load, not a no-match
    // result: the previous answer already has its empty copy.
    const searching = render(
      CustomersView,
      viewProps(contactsState({ loading: true, query: "wang" }), "wang"),
    );
    assert.match(searching, /Loading contacts…/);
    assert.doesNotMatch(searching, /No matching contacts/);
  });
});

test("contact text renders as text, never as markup", async () => {
  await withCustomersModules(({ render, CustomersView }) => {
    const html = render(
      CustomersView,
      viewProps(
        contactsState({
          contacts: [
            {
              id: "wxid_evil",
              username: "wxid_evil",
              displayName: '<script>alert("x")</script>',
              nickname: "<b>bold</b>",
            },
          ],
        }),
      ),
    );
    assert.doesNotMatch(html, /<script/i, "a display name cannot inject an element");
    assert.doesNotMatch(html, /<b>bold<\/b>/, "a nickname cannot inject markup");
    assert.match(html, /&lt;script&gt;/, "the markup is visible as literal text");
  });
});

test("customersSurfaceView gates on the passive status read", async () => {
  await withCustomersModules(({ customersSurfaceView }) => {
    assert.equal(
      customersSurfaceView(
        flowState({ status: null, loading: true }),
      ),
      "loading",
      "the first status read owns the frame",
    );
    assert.equal(
      customersSurfaceView(flowState({ status: null, loading: false })),
      "loading",
      "a status that never answered is still loading, not connect",
    );
    assert.equal(
      customersSurfaceView(
        flowState({
          status: { state: "disconnected", configured: false, platformSupported: true },
          loading: false,
        }),
      ),
      "connect",
      "an unconfigured account gets the connect gate",
    );
    assert.equal(
      customersSurfaceView(
        flowState({
          status: { state: "connected", configured: true, platformSupported: true },
          loading: true,
        }),
      ),
      "loading",
      "a refresh keeps the frame instead of flashing the body",
    );
    assert.equal(
      customersSurfaceView(
        flowState({
          status: { state: "connected", configured: true, platformSupported: true },
          loading: false,
        }),
      ),
      "ready",
      "a configured account gets the contact directory",
    );
  });
});

test("the gate view renders the loading status and the connect card", async () => {
  await withCustomersModules(({ render, CustomersGateView }) => {
    const loading = render(CustomersGateView, {
      view: "loading",
      actionError: null,
      loading: true,
      busy: false,
      onConnect: () => undefined,
      onRetry: () => undefined,
    });
    assert.match(loading, /<div class="private-domain-loading" role="status">Loading…<\/div>/);

    const connect = render(CustomersGateView, {
      view: "connect",
      actionError: null,
      loading: false,
      busy: false,
      onConnect: () => undefined,
      onRetry: () => undefined,
    });
    assert.match(connect, /Connect WeChat first/);
    assert.match(
      connect,
      /<h1>Connect WeChat first<\/h1>/,
      "the gate card carries the page's h1, not a detached h2",
    );
    assert.match(connect, /Open Conversations to connect your WeChat account\./);
    assert.match(
      connect,
      /<button[^>]*class="btn btn-primary"[^>]*>Go to Conversations<\/button>/,
      "the card's one action is the navigation to Conversations",
    );
  });
});

test("a failed first status read renders the shared notice with Retry, not a stuck loading frame", async () => {
  await withCustomersModules(({ render, CustomersGateView }) => {
    const failed = render(CustomersGateView, {
      view: "loading",
      actionError: "WECHAT_TIMEOUT",
      loading: false,
      busy: false,
      onConnect: () => undefined,
      onRetry: () => undefined,
    });
    assert.equal((failed.match(/role="alert"/g) ?? []).length, 1);
    assert.match(failed, /<code>WECHAT_TIMEOUT<\/code>/);
    assert.match(failed, /did not answer in time/);
    assert.match(failed, /<button[^>]*>[\s\S]*?Retry<\/button>/, "the notice offers Retry");
    assert.doesNotMatch(
      failed,
      /private-domain-loading/,
      "the failed read never leaves an eternal loading frame",
    );

    const busy = render(CustomersGateView, {
      view: "loading",
      actionError: "WECHAT_TIMEOUT",
      loading: false,
      busy: true,
      onConnect: () => undefined,
      onRetry: () => undefined,
    });
    assert.match(
      busy,
      /role="alert"[\s\S]*?<button[^>]*disabled[^>]*>[\s\S]*?Retry/,
      "a busy flow disables the retry action",
    );

    const inFlight = render(CustomersGateView, {
      view: "loading",
      actionError: "WECHAT_TIMEOUT",
      loading: true,
      busy: false,
      onConnect: () => undefined,
      onRetry: () => undefined,
    });
    assert.match(
      inFlight,
      /<div class="private-domain-loading" role="status">Loading…<\/div>/,
      "a status read still in flight keeps the loading frame",
    );
  });
});

test("the surface wires the flow, the debounce, and the settings-close reload", async () => {
  // No DOM harness exists here: SSR markup carries no handlers and runs no
  // effects, so this is an explicit wiring-expression check, not a simulated
  // timer or click. The surface owns the connection flow and maps the connect
  // gate onto the existing Conversations route; the ready body owns the
  // contacts hook, a 200 ms debounced search for subsequent queries (the hook
  // already loads the initial empty query), and reloads the current query when
  // the Settings overlay closes.
  const source = await readFile(
    new URL("../src/features/wechat/customers/CustomersSurface.tsx", import.meta.url),
    "utf8",
  );
  assert.match(source, /useWechatConnectionFlow\(\)/);
  assert.match(source, /useSettingsCloseRefresh\(flow, settingsOpen\)/);
  assert.match(source, /customersSurfaceView\(state\)/);
  assert.match(
    source,
    /useAppStore\.getState\(\)\.setPage\("conversations"\)/,
    "the connect card navigates to the existing onboarding",
  );
  assert.match(source, /useWechatContacts\(/);
  assert.match(source, /const SEARCH_DEBOUNCE_MS = 200;/, "the search debounce is 200 ms");
  assert.match(
    source,
    /window\.setTimeout\(\(\) => \{\s*void search\(query\);\s*\}, SEARCH_DEBOUNCE_MS\)/,
    "a typed query reaches the controller after the debounce",
  );
  assert.match(
    source,
    /return \(\) => window\.clearTimeout\(handle\);/,
    "a superseded keystroke cancels its pending search",
  );
  assert.match(
    source,
    /const closed = wasOpen\.current && !settingsOpen;/,
    "only a true -> false transition of settingsOpen counts as a close",
  );
  assert.match(
    source,
    /if \(closed\) void search\(state\.query\);/,
    "closing Settings reloads the current contacts query",
  );

  // The view is the SSR seam: the search input forwards its own text and the
  // Retry stays the shared notice's action.
  assert.match(source, /onChange=\{\(event\) => onQueryChange\(event\.target\.value\)\}/);
  assert.match(source, /<WechatActionErrorNotice[\s\S]*?onRetry=\{onRetry\}/);
  assert.match(source, /<WechatCoverageNotice coverage=\{state\.coverage\} \/>/);

  // The failed first passive read stays recoverable: the gate receives the
  // flow's error, busy flag, and Retry, which re-reads through the lazy
  // `status` read exactly like Conversations.
  assert.match(source, /actionError=\{state\.actionError\}/);
  assert.match(source, /loading=\{state\.loading\}/);
  assert.match(source, /busy=\{state\.busy !== null\}/);
  assert.match(
    source,
    /onRetry=\{\(\) => void flow\.refresh\(\)\}/,
    "Retry re-reads the status through the lazy refresh",
  );
});

test("the initial empty query is read once: an equal input never schedules a search", async () => {
  // The hook's mount effect already loads the initial empty query, and the
  // controller records the query its current load started with. The surface's
  // debounce effect must skip an input equal to that query, or the first frame
  // would issue a duplicate read of the same page. Server rendering runs no
  // effects and this suite has no DOM harness, so the guard is pinned as an
  // explicit source check: it is the effect's first statement, ahead of the
  // timer it protects.
  const source = await readFile(
    new URL("../src/features/wechat/customers/CustomersSurface.tsx", import.meta.url),
    "utf8",
  );
  assert.match(
    source,
    /useEffect\(\(\) => \{\s*if \(query === state\.query\) return;\s*const handle = window\.setTimeout/,
    "an input equal to the loaded query returns before any debounced search",
  );
});

test("list avatars arm on visibility and share a bounded avatar read queue", async () => {
  const surface = await readFile(
    new URL("../src/features/wechat/customers/CustomersSurface.tsx", import.meta.url),
    "utf8",
  );
  assert.match(surface, /<ContactListAvatar contact=\{contact\} \/>/);
  assert.doesNotMatch(surface, /<ContactAvatar contact=\{contact\}/, "rows use the lazy wrapper");

  const detail = await readFile(
    new URL("../src/features/wechat/customers/ContactDetail.tsx", import.meta.url),
    "utf8",
  );
  assert.match(detail, /useVisibleOnce\(\)/);
  assert.match(detail, /useContactAvatar\(visible\.armed \? contact\.username : null\)/);

  const visible = await readFile(
    new URL("../src/features/wechat/use-visible-once.ts", import.meta.url),
    "utf8",
  );
  assert.match(visible, /new IntersectionObserver\(/);
  assert.match(visible, /rootMargin: "160px"/);

  const avatar = await readFile(
    new URL("../src/features/wechat/use-contact-avatar.ts", import.meta.url),
    "utf8",
  );
  assert.match(avatar, /activeLoads < 4/, "avatar reads share a four-slot queue");
  assert.match(avatar, /inFlight\.get\(username\)/, "the same contact is read once");
});

test("section headings are expandable toggles over their own lists", async () => {
  const source = await readFile(
    new URL("../src/features/wechat/customers/CustomersSurface.tsx", import.meta.url),
    "utf8",
  );
  assert.match(source, /aria-expanded=\{!collapsed\}/);
  assert.match(source, /aria-controls=\{listId\}/);
  assert.match(source, /hidden=\{collapsed\}/);
  assert.match(source, /onClick=\{\(\) => toggleSection\(section\.id\)\}/);
  assert.match(source, /const \[collapsedSections, setCollapsedSections\]/);
});

test("a capped answer states the page limit above the retained rows", async () => {
  await withCustomersModules(({ render, CustomersView }) => {
    const html = render(
      CustomersView,
      viewProps(
        contactsState({ contacts: [CONTACT_ALPHA], capped: true }),
      ),
    );
    assert.match(html, /customers-list-note/);
    assert.match(html, /first 500 contacts/);
  });
  await withCustomersModules(({ render, CustomersView }) => {
    const html = render(
      CustomersView,
      viewProps(contactsState({ contacts: [CONTACT_ALPHA], capped: false })),
    );
    assert.doesNotMatch(html, /customers-list-note/);
  });
});
