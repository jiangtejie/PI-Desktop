#!/usr/bin/env node
/**
 * Style token guard: forbids raw typography/radius literals and undefined
 * CSS custom properties in the desktop renderer. All values must come from
 * the token scales defined in the `@theme` block of styles/tokens.css (see
 * docs/spec/04-ux/07-ui-design-system.md).
 *
 * Checked:
 *  - CSS: migrated settings/composer/plugin search fills cannot contain raw
 *    hex, color functions, white, or black, nor non-token `--gray-*` /
 *    `--accent-*` / `--color-*` variable references (see
 *    style-surface-tokens.mjs).
 *  - CSS: font-size / font-weight / line-height / letter-spacing /
 *    border-radius values must be var(...) based. Every declaration is
 *    checked, including several declarations on one line.
 *  - CSS: a `var(--token)` reference without a fallback must resolve to a
 *    custom property declared in CSS or assigned by TS/TSX at runtime. This
 *    catches undefined tokens such as `--ds-bg` that silently paint nothing.
 *  - TSX/TS: arbitrary-value utilities text-[...], rounded-[...],
 *    leading-[...], tracking-[...], font-[...] are forbidden.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { findLiteralSurfaceColors } from "./style-surface-tokens.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const srcDir = join(root, "apps/desktop/src");

const CSS_TYPOGRAPHY =
  /(?:^|[;{}])\s*(font-size|font-weight|line-height|letter-spacing|border-radius)\s*:\s*([^;{}]+)/g;
const CSS_VAR_REFERENCE = /var\((--[a-zA-Z0-9_-]+)\s*([,)])/g;
const CSS_VAR_DEFINITION = /(--[a-zA-Z0-9_-]+)\s*:/g;
const RUNTIME_VAR_KEY = /["'`](--[a-zA-Z0-9_-]+)["'`]\s*:/g;
const RUNTIME_VAR_SET_PROPERTY = /setProperty\(\s*["'`](--[a-zA-Z0-9_-]+)["'`]/g;
const CSS_COMMENT = /\/\*[\s\S]*?\*\//g;
const CSS_FONT_FACE = /@font-face\s*\{[^}]*\}/g;
const TSX_ARBITRARY = /\b(?:text|rounded|leading|tracking|font)-\[[^\]]+\]/g;
const ALLOWED_BARE = new Set(["0", "!important", "inherit", "initial", "unset", "normal", "none"]);

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return walk(p);
    return /\.(css|tsx|ts)$/.test(e.name) ? [p] : [];
  });
}

function stripVars(value) {
  let prev;
  do {
    prev = value;
    value = value.replace(/var\([^()]*\)/g, " ");
  } while (value !== prev);
  return value;
}

function lineAt(source, index) {
  return source.slice(0, index).split("\n").length;
}

function stripComments(source) {
  return source.replace(CSS_COMMENT, (match) => match.replace(/[^\n]/g, " "));
}

const files = walk(srcDir);
const cssFiles = files.filter((file) => file.endsWith(".css"));
const codeFiles = files.filter((file) => !file.endsWith(".css"));
const cssSources = new Map(
  cssFiles.map((file) => [file, stripComments(readFileSync(file, "utf8"))]),
);

// Definitions may live in any CSS partial; runtime assignments are string
// property keys such as `"--ds-sidebar-width"` in a style object.
const definedVars = new Set();
for (const source of cssSources.values()) {
  for (const match of source.matchAll(CSS_VAR_DEFINITION)) {
    definedVars.add(match[1]);
  }
}
const runtimeVars = new Set();
for (const file of codeFiles) {
  const source = readFileSync(file, "utf8");
  for (const match of source.matchAll(RUNTIME_VAR_KEY)) runtimeVars.add(match[1]);
  for (const match of source.matchAll(RUNTIME_VAR_SET_PROPERTY)) runtimeVars.add(match[1]);
}

const violations = [];

for (const file of files) {
  const rel = relative(root, file);
  const source = readFileSync(file, "utf8");
  if (!file.endsWith(".css")) {
    for (const match of source.matchAll(TSX_ARBITRARY)) {
      violations.push(
        `${rel}:${lineAt(source, match.index)} arbitrary utility "${match[0]}" — use a token utility class`,
      );
    }
    continue;
  }

  for (const violation of findLiteralSurfaceColors(source)) {
    violations.push(
      `${rel}:${violation.line} raw ${violation.property} value "${violation.value}" — use a surface token`,
    );
  }

  const css = cssSources.get(file).replace(CSS_FONT_FACE, "");
  for (const match of css.matchAll(CSS_TYPOGRAPHY)) {
    const rest = stripVars(match[2]).trim();
    const bad = rest.split(/\s+/).filter((token) => token && !ALLOWED_BARE.has(token));
    if (bad.length) {
      violations.push(
        `${rel}:${lineAt(css, match.index)} raw ${match[1]} value "${match[2].trim()}" — use a token var`,
      );
    }
  }

  const reported = new Set();
  for (const match of css.matchAll(CSS_VAR_REFERENCE)) {
    const name = match[1];
    // A fallback keeps the visual contract even if the property is absent.
    if (match[2] === ",") continue;
    if (definedVars.has(name) || runtimeVars.has(name)) continue;
    const line = lineAt(css, match.index);
    const key = `${line}:${name}`;
    if (reported.has(key)) continue;
    reported.add(key);
    violations.push(
      `${rel}:${line} undefined custom property ${name} — declare it or give var() a fallback`,
    );
  }
}

if (violations.length) {
  console.error("Style token violations:\n" + violations.map((v) => `  ${v}`).join("\n"));
  console.error(`\n${violations.length} violation(s). Use the scales in styles/tokens.css @theme.`);
  process.exit(1);
}
console.log("style tokens OK");
