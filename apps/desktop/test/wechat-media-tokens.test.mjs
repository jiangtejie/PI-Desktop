/**
 * Token store for the host-owned WeChat video protocol (ADR 0350).
 *
 * The store is pure: an injected clock drives expiry, and no token value,
 * file path, or entry is ever exposed beyond the URL the renderer receives.
 * These tests never touch a real account directory or a real cached video.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { register } from "node:module";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
// wechat-media-protocol.ts imports `protocol` from Electron; the store itself
// is pure, so a stub module is enough to import it under `node --test`.
register(
  `data:text/javascript,${encodeURIComponent(`
    export async function resolve(specifier, context, next) {
      if (specifier === "electron") return { url: "data:text/javascript,export const protocol = {};", shortCircuit: true };
      return next(specifier, context);
    }
  `)}`,
);
const { createWechatMediaTokens, wechatMediaTokens, clearWechatMediaTokens } =
  await import("../electron/main/wechat-media-protocol.ts");

const TOKEN_TTL_MS = 30 * 60 * 1000;
/** Synthetic descriptor: never a real account path or video. */
const ENTRY = {
  filePath: "/synthetic/account/msg/video/2026-01/a.mp4",
  size: 42,
  mtimeMs: 1000,
  generation: 3,
};

function freshStore(startAt = 1_000_000) {
  let clock = startAt;
  const store = createWechatMediaTokens({ now: () => clock });
  return {
    store,
    advance: (ms) => {
      clock += ms;
    },
    now: () => clock,
  };
}

function tokenOf(url) {
  const match = /^pi-wechat-media:\/\/([0-9a-f]{32})$/.exec(url);
  assert.ok(match, `unexpected token URL shape: ${url}`);
  return match[1];
}

test("mint returns a 32-hex URL and the stored entry resolves", () => {
  const { store, now } = freshStore();
  const minted = store.mint(ENTRY);

  assert.match(minted.url, /^pi-wechat-media:\/\/[0-9a-f]{32}$/);
  assert.equal(minted.expiresAt, now() + TOKEN_TTL_MS);

  const entry = store.resolve(tokenOf(minted.url), ENTRY.generation);
  assert.deepEqual(entry, { ...ENTRY, expiresAt: minted.expiresAt });
});

test("mint never exposes the file path or the stored entry", () => {
  const { store } = freshStore();
  const minted = store.mint(ENTRY);

  assert.deepEqual(Object.keys(minted).sort(), ["expiresAt", "url"]);
  assert.equal(JSON.stringify(minted).includes("msg/video"), false);
  assert.equal(minted.url.includes("synthetic"), false);
  assert.equal(minted.url.includes("/"), true);
  assert.equal(minted.url.split("://")[1].includes("/"), false);
});

test("unknown and malformed tokens resolve to null without throwing", () => {
  const { store } = freshStore();
  const minted = store.mint(ENTRY);
  const token = tokenOf(minted.url);

  assert.equal(store.resolve("f".repeat(32), ENTRY.generation), null);
  assert.equal(store.resolve(token.slice(0, 31), ENTRY.generation), null);
  assert.equal(store.resolve(`${token}0`, ENTRY.generation), null);
  assert.equal(store.resolve("A".repeat(32), ENTRY.generation), null, "uppercase hex is not a token");
  assert.equal(store.resolve("", ENTRY.generation), null);
  assert.equal(store.resolve("not-a-token", ENTRY.generation), null);
  // Runtime junk from a URL parser or a future caller must not throw.
  for (const junk of [undefined, null, 42, {}, ["a".repeat(32)]]) {
    assert.equal(store.resolve(junk, ENTRY.generation), null);
  }
  // The original token still resolves: malformed input must not prune it.
  assert.ok(store.resolve(token, ENTRY.generation));
});

test("an expired token resolves to null and is dropped", () => {
  const { store, advance } = freshStore();
  const minted = store.mint(ENTRY);
  const token = tokenOf(minted.url);

  advance(TOKEN_TTL_MS - 1);
  assert.ok(store.resolve(token, ENTRY.generation), "still inside the TTL");

  advance(1);
  assert.equal(store.resolve(token, ENTRY.generation), null, "expiry is inclusive");
  // Already pruned: the same token cannot come back.
  assert.equal(store.resolve(token, ENTRY.generation), null);
});

test("a generation mismatch resolves to null and drops the entry", () => {
  const { store } = freshStore();
  const minted = store.mint(ENTRY);
  const token = tokenOf(minted.url);

  assert.equal(store.resolve(token, ENTRY.generation + 1), null);
  assert.equal(store.resolve(token, ENTRY.generation), null, "the stale entry is gone");
});

test("the store prunes to 64 entries, oldest first", () => {
  const { store } = freshStore();
  const tokens = [];
  for (let index = 0; index < 65; index += 1) {
    const minted = store.mint({ ...ENTRY, size: index });
    tokens.push(tokenOf(minted.url));
  }

  assert.equal(store.resolve(tokens[0], ENTRY.generation), null, "the oldest is pruned");
  for (const token of tokens.slice(1)) {
    assert.ok(store.resolve(token, ENTRY.generation), "the newest 64 stay resolvable");
  }
});

test("clear invalidates every token", () => {
  const { store } = freshStore();
  const first = tokenOf(store.mint(ENTRY).url);
  const second = tokenOf(store.mint({ ...ENTRY, size: 43 }).url);

  store.clear();

  assert.equal(store.resolve(first, ENTRY.generation), null);
  assert.equal(store.resolve(second, ENTRY.generation), null);
});

test("the shared store and its clear hook operate on the same map", () => {
  const minted = wechatMediaTokens.mint(ENTRY);
  assert.ok(wechatMediaTokens.resolve(tokenOf(minted.url), ENTRY.generation));

  clearWechatMediaTokens();

  assert.equal(wechatMediaTokens.resolve(tokenOf(minted.url), ENTRY.generation), null);
});
