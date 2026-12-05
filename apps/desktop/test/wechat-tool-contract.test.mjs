import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const rust = readFileSync(
  new URL("../../../crates/host-core/src/rpc/wechat_tools.rs", import.meta.url),
  "utf8",
);
const ts = readFileSync(
  new URL("../../../packages/agent-runtime/src/wechat-tools.ts", import.meta.url),
  "utf8",
);
const main = readFileSync(
  new URL("../electron/main/wechat-tools.ts", import.meta.url),
  "utf8",
);
const service = readFileSync(
  new URL("../../../packages/wechat-data/src/handler.cjs", import.meta.url),
  "utf8",
);

const NAMES = [
  "wechat_list_sessions",
  "wechat_get_messages",
  "wechat_list_contacts",
  "wechat_search_messages",
  "wechat_get_media",
];

/** The service method each declared tool must reach through Main. */
const SERVICE_METHODS = {
  wechat_list_sessions: "tools.list_sessions",
  wechat_get_messages: "tools.get_messages",
  wechat_list_contacts: "tools.list_contacts",
  wechat_search_messages: "tools.search_messages",
  wechat_get_media: "tools.get_media",
};

/** The JSON definition of one tool, up to the next `"name": "` marker. */
function rustDefinition(name) {
  const start = rust.indexOf(`"name": "${name}"`);
  assert.notEqual(start, -1, `Rust declares ${name}`);
  const next = rust.indexOf('"name": "', start + 1);
  return rust.slice(start, next === -1 ? rust.length : next);
}

/** The TypeBox parameter block of one tool, up to the next tool entry. */
function tsParameterBlock(name) {
  const start = ts.indexOf(`${name}: {`);
  assert.notEqual(start, -1, `TypeScript declares ${name} parameters`);
  const next = ts.indexOf("\n  wechat_", start + 1);
  return ts.slice(start, next === -1 ? ts.length : next);
}

test("Rust and TypeScript declare the same five WeChat tools", () => {
  for (const name of NAMES) {
    assert.match(rust, new RegExp(`"${name}"`));
    assert.match(ts, new RegExp(`"${name}"`));
  }
  assert.match(rust, /pub const TOOL_NAMES: \[&str; 5\]/);
});

test("both surfaces keep the pre-existing tool shapes", () => {
  assert.match(ts, /sessionId: Type\.String/);
  assert.match(ts, /mediaId: Type\.String/);
  assert.match(rust, /"required": \["sessionId"\]/);
  assert.match(rust, /"required": \["mediaId"\]/);
  assert.match(rust, /"risk": "medium"/);
});

test("both surfaces declare the contact and message-search parameters", () => {
  const contacts = rustDefinition("wechat_list_contacts");
  assert.match(contacts, /"required": \[\]/);
  assert.match(
    contacts,
    /"query": \{ "type": "string", "minLength": 1, "maxLength": 200 \}/,
  );
  assert.match(
    contacts,
    /"limit": \{ "type": "integer", "minimum": 1, "maximum": 50 \}/,
  );
  assert.match(contacts, /"risk": "low"/);

  const search = rustDefinition("wechat_search_messages");
  assert.match(search, /"required": \["query"\]/);
  assert.match(
    search,
    /"query": \{ "type": "string", "minLength": 1, "maxLength": 200 \}/,
  );
  assert.match(
    search,
    /"limit": \{ "type": "integer", "minimum": 1, "maximum": 20 \}/,
  );
  assert.match(search, /"risk": "low"/);

  const contactParams = tsParameterBlock("wechat_list_contacts");
  assert.match(
    contactParams,
    /query: Type\.Optional\(Type\.String\(\{ minLength: 1, maxLength: 200 \}\)\)/,
  );
  assert.match(
    contactParams,
    /limit: Type\.Optional\(Type\.Number\(\{ minimum: 1, maximum: 50 \}\)\)/,
  );

  const searchParams = tsParameterBlock("wechat_search_messages");
  assert.match(
    searchParams,
    /query: Type\.String\(\{ minLength: 1, maxLength: 200 \}\)/,
  );
  assert.match(
    searchParams,
    /limit: Type\.Optional\(Type\.Number\(\{ minimum: 1, maximum: 20 \}\)\)/,
  );
});

test("both surfaces describe the new tools with identical wording", () => {
  const descriptions = [
    "List or search WeChat contacts. Read-only. Requires Settings -> WeChat. `query` matches display name, remark, nickname, alias, or username; at most `limit` contacts (default 20, max 50).",
    "Search WeChat message bodies on the connected account. Read-only. Requires the WeChat search index. At most `limit` hits (default 10, max 20); snippets are truncated. Use wechat_get_messages for a session's history.",
  ];
  for (const description of descriptions) {
    assert.ok(
      rust.includes(`"description": "${description}"`),
      `Rust carries the description: ${description}`,
    );
    assert.ok(
      ts.includes(`"${description}"`),
      `TypeScript carries the description: ${description}`,
    );
  }
});

/** The `TOOL_LIMITS` literal in Main's executor, up to its closing brace. */
function mainLimitBlock() {
  const start = main.indexOf("const TOOL_LIMITS");
  assert.notEqual(start, -1, "Main declares TOOL_LIMITS");
  const end = main.indexOf("};", start);
  assert.notEqual(end, -1, "Main closes TOOL_LIMITS");
  return main.slice(start, end);
}

// Main re-validates every call against the declared window before the service
// sees it, so a drift between the declared maximum and Main's own cap would
// silently turn an in-contract call into INVALID_ARGUMENT (or let an
// out-of-contract one through).
test("Main caps contacts and message search at the declared maxima", () => {
  const limits = mainLimitBlock();
  const maxima = {
    wechat_list_contacts: 50,
    wechat_search_messages: 20,
  };
  for (const [name, maximum] of Object.entries(maxima)) {
    assert.match(
      rustDefinition(name),
      new RegExp(`"limit": \\{ "type": "integer", "minimum": 1, "maximum": ${maximum} \\}`),
      `Rust declares the ${name} maximum`,
    );
    assert.match(limits, new RegExp(`${name}: ${maximum},`), `Main caps ${name} at ${maximum}`);
  }
});

// host-core dispatches one approved declaration; Main maps it onto the data
// service. A tool missing from the map answers TOOL_NOT_FOUND at runtime, so
// the five declarations, Main's map, and the service dispatch are pinned to
// each other here.
test("Main maps every declared tool onto a method the data service serves", () => {
  for (const name of NAMES) {
    const method = SERVICE_METHODS[name];
    assert.ok(method, `the contract names the service method for ${name}`);
    assert.ok(main.includes(`${name}: "${method}"`), `Main maps ${name} to ${method}`);
    assert.ok(service.includes(`case "${method}":`), `the data service serves ${method}`);
  }
});
