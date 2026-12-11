/**
 * Boundary contract for the WeChat data service child environment.
 *
 * The adapter (`wechat-service.ts`) is the only place that knows how to start
 * the utility process, and it is the only guard between the host environment
 * and that child. The supervisor test asserts the injected `fork` receives
 * `{}`; it cannot see whether the real adapter then merges `...process.env`,
 * forwards `PI_WECHAT_*` values, or leaks a key-ring path into the child.
 *
 * These are source-contract assertions on purpose: the module imports
 * `electron`, so it cannot be loaded under `node --test`. They pin the four
 * things a future edit could silently undo — the closed allowlist, the absent
 * host-env spread, the service name, and the confirmed-quit cleanup.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, "../electron/main/wechat-service.ts"), "utf8");

/**
 * Removes line and block comments while leaving string literals intact.
 *
 * The module docblock names `...process.env` and `PI_WECHAT_*` to explain why
 * they are forbidden; without stripping, those mentions would defeat the
 * "must not appear" assertions. Strings are skipped so a `//` inside a URL is
 * not mistaken for a comment.
 */
function stripComments(text) {
  let out = "";
  let i = 0;
  let quote = null;
  while (i < text.length) {
    const char = text[i];
    if (quote) {
      out += char;
      if (char === "\\") {
        out += text[i + 1] ?? "";
        i += 2;
        continue;
      }
      if (char === quote) quote = null;
      i += 1;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      quote = char;
      out += char;
      i += 1;
      continue;
    }
    if (char === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i += 1;
      continue;
    }
    if (char === "/" && text[i + 1] === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i += 1;
      i += 2;
      continue;
    }
    out += char;
    i += 1;
  }
  return out;
}

const code = stripComments(source);

/** The active body of a top-level function, by brace matching. */
function functionBody(name) {
  const match = new RegExp(`function\\s+${name}\\s*\\(`).exec(code);
  assert.ok(match, `wechat-service.ts must define ${name}()`);
  const open = code.indexOf("{", match.index);
  let depth = 0;
  for (let i = open; i < code.length; i += 1) {
    if (code[i] === "{") depth += 1;
    else if (code[i] === "}") {
      depth -= 1;
      if (depth === 0) return code.slice(open + 1, i);
    }
  }
  assert.fail(`unbalanced braces in ${name}()`);
}

test("comment stripping removes env examples without cutting strings", () => {
  const sample = [
    "// it used to be ...process.env",
    "/* PI_WECHAT_KEY_FILE */",
    'const url = "http://example.test/a";',
  ].join("\n");
  const stripped = stripComments(sample);
  assert.doesNotMatch(stripped, /process\.env/);
  assert.doesNotMatch(stripped, /PI_WECHAT_/);
  assert.match(stripped, /"http:\/\/example\.test\/a"/);
});

test("the child environment is the allowlist plus the supervisor's values only", () => {
  // One allowlist, imported — a private copy is how the identity variables went
  // missing once (see plugin-child-env.test.mjs).
  assert.match(code, /from\s+"\.\/child-process-env"/);

  // No active host environment access anywhere: the docblock mention above was
  // stripped, so a match here is real code reading the host's environment.
  assert.doesNotMatch(code, /process\.env/);

  const forkBody = functionBody("forkServiceProcess");
  assert.match(forkBody, /\.\.\.minimalChildEnv\(\)/);
  assert.doesNotMatch(forkBody, /process\.env/);

  const envObject = /env:\s*\{([^}]*)\}/.exec(forkBody);
  assert.ok(envObject, "forkServiceProcess must pass an explicit env object to the fork");
  const spreads = [...envObject[1].matchAll(/\.\.\.\s*([\w.]+(?:\(\))?)/g)].map(
    (match) => match[1],
  );
  for (const spread of spreads) {
    assert.ok(
      spread === "minimalChildEnv()" || spread === "env",
      `only the allowlist and the injected env may be spread, found ...${spread}`,
    );
  }
  assert.equal(spreads[0], "minimalChildEnv()", "the allowlist must be the base of the child env");
});

test("no PI_WECHAT_ or PI_SPIKE variable name reaches the adapter", () => {
  assert.doesNotMatch(code, /PI_WECHAT_/);
  assert.doesNotMatch(code, /PI_SPIKE/);
});

test("the utility process reports the wechat-data service name", () => {
  assert.match(code, /serviceName:\s*"wechat-data"/);
  assert.doesNotMatch(code, /serviceName:\s*"wechat-data-spike"/);
});

test("a confirmed quit disconnects the supervisor", () => {
  // `before-quit` is cancellable: the shutdown handler prevents the first one
  // to ask for confirmation, so a service that stopped there would stay dead
  // after a cancelled quit (#2048). The supervisor registers on the committed
  // quit seam instead.
  assert.match(
    code,
    /onConfirmedQuit\(\(\) => \{[\s\S]*?shutdownInstalledWechatConnectionController\(\);[\s\S]*?wechatServiceSupervisor\.disconnect\(\);[\s\S]*?\}\)/,
  );
  assert.match(
    code,
    /import \{ onConfirmedQuit \} from "\.\/bootstrap\/confirmed-quit"/,
    "the cleanup uses the committed-quit seam",
  );
  assert.match(code, /export const wechatServiceSupervisor\b/);
  assert.doesNotMatch(
    code,
    /app\.(?:once|on)\(\s*"before-quit"[\s\S]{0,160}?wechatServiceSupervisor\.disconnect\(\)/,
    "a cancellable before-quit must not stop the service",
  );
});
