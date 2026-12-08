import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const appShell = await readFile(
  new URL("../src/features/app/AppShell.tsx", import.meta.url),
  "utf8",
);
const settingsPage = await readFile(
  new URL("../src/features/settings/SettingsPage.tsx", import.meta.url),
  "utf8",
);

test("Settings is a modal over the chat shell, which stays mounted and visible", async () => {
  const cover = await readFile(
    new URL("../src/features/operators/OperatorGateCover.tsx", import.meta.url),
    "utf8",
  );
  const dialog = await readFile(
    new URL("../src/features/settings/SettingsDialog.tsx", import.meta.url),
    "utf8",
  );

  // The chat shell stays mounted under Settings; the cover withdraws it from
  // focus and the accessibility tree only while the operator gate demands
  // re-entry, never by hiding it.
  assert.match(
    appShell,
    /<OperatorGateCover\s+status=\{operator\.status\}\s+className=\{cx\(\s*"app-chat-shell",\s*productPage && "product-surface",\s*\)\}/,
    "AppShell routes the chat shell through the operator cover",
  );
  const coverDiv = cover.match(/<div[\s\S]*?>/)?.[0];
  assert.ok(coverDiv, "the covered container must exist");
  assert.doesNotMatch(coverDiv, /hidden=|aria-hidden/);
  assert.match(coverDiv, /inert=\{operatorGateUp\(status\) \? true : undefined\}/);
  assert.match(dialog, /role="dialog"/);
  assert.match(dialog, /aria-modal="true"/);
  assert.match(dialog, /useModalDialog\(dialogRef, \{ onClose \}\)/);
});

test("entering Settings moves focus to its first search control", () => {
  assert.match(settingsPage, /const settingsSearchRef = useRef<HTMLInputElement>\(null\)/);
  assert.match(
    settingsPage,
    /settingsSearchRef\.current\?\.focus\(\{ preventScroll: true \}\)/,
  );
  assert.match(settingsPage, /<input\s+ref=\{settingsSearchRef\}/);
});

test("the settings rail marks the current destination for assistive tech", () => {
  assert.match(
    settingsPage,
    /aria-current=\{tab === item\.id \? "page" : undefined\}/,
    "the selected built-in destination exposes aria-current",
  );
  assert.match(
    settingsPage,
    /aria-current=\{activeExtension\?\.ref === entry\.ref \? "page" : undefined\}/,
    "the selected plugin destination exposes aria-current",
  );
});

test("WeChat and Conversation destinations use different glyphs", () => {
  assert.match(settingsPage, /chat: <IconChat size=\{14\} \/>/);
  assert.match(settingsPage, /wechat: <IconSmartphone size=\{14\} \/>/);
});

test("the shell remembers the last shell only after bootstrap", () => {
  assert.match(appShell, /const lastShell = lastShellForPage\(page\);/);
  assert.match(appShell, /if \(!ready \|\| lastShell === null\) return;/);
  assert.match(appShell, /writeLastShell\(lastShell\)/);
});

test("chat code loads inside the existing route boundary and stays mounted under Settings", () => {
  assert.match(
    appShell,
    /const loadChatSurface = \(\) => import\("\.\.\/\.\.\/components\/ChatSurface"\)/,
  );
  assert.match(appShell, /const ChatSurface = lazy\(\(\) =>\s*loadChatSurface\(\)/);
  assert.match(appShell, /useEffect\(\(\) => \{\s*void loadChatSurface\(\)\.catch/);
  assert.doesNotMatch(appShell, /import \{ ChatSurface \} from/);
  assert.match(
    appShell,
    /<Suspense fallback=\{<RoutePending \/>\}>[\s\S]*?<ChatSurface visible=\{page === "chat"\} \/>[\s\S]*?<\/Suspense>/,
  );
  assert.match(
    appShell,
    /className=\{cx\(\s*"app-chat-shell"[\s\S]*?<ChatSurface visible=\{page === "chat"\} \/>/,
  );
});
