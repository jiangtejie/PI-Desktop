import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const uiKit = await readFile(
  new URL("../src/styles/ui-kit.css", import.meta.url),
  "utf8",
);
const computerUse = await readFile(
  new URL("../src/styles/computer-use.css", import.meta.url),
  "utf8",
);
const settings = await readFile(
  new URL("../src/styles/settings.css", import.meta.url),
  "utf8",
);

test("the checked checkbox tick and indeterminate dash use a defined surface token", () => {
  assert.match(
    uiKit,
    /\.ds-checkbox:checked::after\s*\{[^}]*border: solid var\(--ds-bg-primary\);/s,
    "the tick must paint with the on-accent surface token",
  );
  assert.match(
    uiKit,
    /\.ds-checkbox:indeterminate::after\s*\{[^}]*background: var\(--ds-bg-primary\);/s,
    "the dash must paint with the on-accent surface token",
  );
  assert.doesNotMatch(uiKit, /var\(--ds-bg\)/, "the undefined --ds-bg token stays gone");
});

test("computer-use diagnostics use the shared muted and error tokens", () => {
  assert.match(computerUse, /\.computer-use-indicator-budget\s*\{[^}]*var\(--ds-text-muted\)/s);
  assert.match(computerUse, /\.computer-use-status-error\s*\{[^}]*var\(--ds-error\)/s);
  assert.doesNotMatch(computerUse, /var\(--text-muted\)|var\(--danger\)/);
});

test("scenic theme cards use declared tokens and the type/radius scales", () => {
  assert.doesNotMatch(settings, /var\(--ds-border\)/);
  assert.doesNotMatch(settings, /var\(--ds-accent-foreground\)/);
  assert.doesNotMatch(settings, /font-weight: 650|font-weight: 700/);
  assert.match(
    settings,
    /\.plugin-scenic-theme-card-title\s*\{[^}]*font-size: var\(--text-base-plus\)/s,
  );
  assert.match(
    settings,
    /\.plugin-scenic-theme-card-description\s*\{[^}]*font-size: var\(--text-sm\)/s,
  );
});
