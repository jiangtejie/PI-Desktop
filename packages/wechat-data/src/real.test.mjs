import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const REAL_MODULE = require.resolve("./real.cjs");
const dbKeys = require("../vendor/wx-decode/dist/dbKeys.js");

// Synthetic 64-hex values only; no real account keys, wxids, or messages.
const KEY_A = "1".repeat(64);
const KEY_B = "2".repeat(64);
const KEY_C = "3".repeat(64);
const IMAGE_AES_KEY = "0123456789abcdef";

/** A fresh adapter instance so `cachedOptions` does not leak between tests. */
function freshReal() {
  delete require.cache[REAL_MODULE];
  return require(REAL_MODULE);
}

function makeRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wechat-real-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

/** Relative paths of every entry under `dir`, sorted; detects any write. */
function snapshotTree(dir) {
  const entries = [];
  const walk = (current, prefix) => {
    for (const name of fs.readdirSync(current).sort()) {
      const full = path.join(current, name);
      const relative = prefix ? `${prefix}/${name}` : name;
      entries.push(relative);
      if (fs.statSync(full).isDirectory()) walk(full, relative);
    }
  };
  walk(dir, "");
  return entries;
}

function hasCode(code) {
  return (error) => error?.code === code;
}

test("init refuses to run before configure", () => {
  dbKeys.resetKeyMap();
  const real = freshReal();
  assert.throws(() => real.init(), hasCode("WECHAT_NOT_CONNECTED"));
  assert.throws(() => real.status(), hasCode("WECHAT_NOT_CONNECTED"));
});

test("configure rejects a key ring that resolves to no database keys", (t) => {
  const root = makeRoot(t);
  const real = freshReal();
  const rejected = [
    { version: 1, keys: {} },
    // A passphrase-only ring still needs a valid 64-hex passphrase.
    { version: 2, passphrase: "not-a-key", keys: {} },
    // The handler only checks that `keys` is non-empty; values still have to
    // be 64-hex, and an unusable ring must not leave a key map behind.
    { version: 2, keys: { "session/session.db": "not-a-64-hex-key" } },
    // A legacy flat map with no usable key has nothing to load either.
    { "session/session.db": "not-a-64-hex-key" },
  ];
  for (const keyRing of rejected) {
    dbKeys.resetKeyMap();
    assert.throws(
      () => real.configure({ dataRoot: root, keyRing }),
      hasCode("WECHAT_KEY_INVALID"),
      JSON.stringify(keyRing),
    );
    assert.equal(dbKeys.keyMapSize(), 0, JSON.stringify(keyRing));
    assert.equal(dbKeys.hasKeyMap(), false, JSON.stringify(keyRing));
    assert.equal(dbKeys.keyLayer(), "none", JSON.stringify(keyRing));
    assert.deepEqual(dbKeys.keyMapEntries(), {}, JSON.stringify(keyRing));
    assert.throws(() => real.init(), hasCode("WECHAT_NOT_CONNECTED"), JSON.stringify(keyRing));
  }
});

test("configure accepts P0 passphrase-only rings, canonical name and aliases", (t) => {
  const root = makeRoot(t);
  const accepted = [
    { version: 2, passphrase: KEY_A, keys: {} },
    { version: 2, accountKey: KEY_A },
    { version: 1, account_key: KEY_B },
    { passphraseHex: KEY_C },
  ];
  for (const keyRing of accepted) {
    dbKeys.resetKeyMap();
    const real = freshReal();
    real.configure({ dataRoot: root, keyRing });
    assert.equal(dbKeys.keyLayer(), "passphrase", JSON.stringify(keyRing));
    assert.equal(dbKeys.hasAccountPassphrase(), true, JSON.stringify(keyRing));
    assert.equal(dbKeys.keyMapSize(), 0, JSON.stringify(keyRing));
    assert.equal(real.init().dbStoragePath, path.resolve(root));
    assert.equal(real.status().keyRingVersion, keyRing.version ?? 1, JSON.stringify(keyRing));
    assert.equal(
      JSON.stringify(real.status()).includes(dbKeys.getAccountPassphrase()),
      false,
      "status never echoes the passphrase",
    );
  }
});

test("configure accepts the P0 legacy flat key map and an optional passphrase alias", (t) => {
  const root = makeRoot(t);
  dbKeys.resetKeyMap();
  const flat = freshReal();
  flat.configure({
    dataRoot: root,
    keyRing: { version: 2, "session/session.db": KEY_A, "contact/contact.db": KEY_B },
  });
  assert.equal(dbKeys.keyMapSize(), 2, "the version field is not a database label");
  assert.equal(dbKeys.keyLayer(), "db-keys");
  assert.equal(dbKeys.getAccountPassphrase(), null);
  assert.equal(flat.status().keyRingVersion, 2);

  dbKeys.resetKeyMap();
  const aliased = freshReal();
  aliased.configure({
    dataRoot: root,
    keyRing: { "message/message_0.db": KEY_C, accountKey: "4".repeat(64) },
  });
  assert.equal(dbKeys.keyMapSize(), 1);
  assert.equal(dbKeys.keyLayer(), "passphrase", "the passphrase layer wins");
  assert.equal(dbKeys.getAccountPassphrase(), "4".repeat(64));
  assert.equal(aliased.status().keyRingVersion, 1, "a flat map defaults to version 1");
});

test("configure applies the key ring in memory and replaces it on reconfigure", (t) => {
  const rootA = makeRoot(t);
  const rootB = makeRoot(t);
  dbKeys.resetKeyMap();
  const real = freshReal();

  real.configure({
    dataRoot: rootA,
    keyRing: { version: 2, passphrase: KEY_A, keys: { "session/session.db": KEY_A } },
  });
  assert.equal(dbKeys.keyMapSize(), 1);
  assert.equal(dbKeys.hasKeyMap(), true);
  assert.equal(dbKeys.keyLayer(), "passphrase");
  assert.equal(dbKeys.getAccountPassphrase(), KEY_A);
  assert.deepEqual(dbKeys.keyMapEntries(), { "session/session.db": KEY_A });
  assert.equal(real.init().dbStoragePath, path.resolve(rootA));
  const firstStatus = real.status();
  assert.equal(firstStatus.mode, "real");
  assert.equal(firstStatus.keyRingVersion, 2);
  assert.equal(firstStatus.coverage.total, 0);
  assert.equal(JSON.stringify(firstStatus).includes(KEY_A), false);

  real.configure({
    dataRoot: rootB,
    keyRing: {
      version: 1,
      keys: { "contact/contact.db": KEY_B, "message/message_0.db": KEY_C },
    },
  });
  assert.equal(dbKeys.keyMapSize(), 2);
  assert.equal(dbKeys.hasKeyMap(), true);
  assert.equal(dbKeys.keyLayer(), "db-keys");
  assert.equal(dbKeys.getAccountPassphrase(), null);
  assert.deepEqual(dbKeys.keyMapEntries(), {
    "contact/contact.db": KEY_B,
    "message/message_0.db": KEY_C,
  });
  assert.equal(real.init().dbStoragePath, path.resolve(rootB));
  const secondStatus = real.status();
  assert.equal(secondStatus.keyRingVersion, 1);
  assert.equal(JSON.stringify(secondStatus).includes(KEY_B), false);
  assert.equal(JSON.stringify(secondStatus).includes(KEY_C), false);
});

test("pickThumbnailCandidate rejects tiers over the 256 KiB cap", () => {
  const real = freshReal();
  const cap = real.THUMBNAIL_MAX_BYTES;
  assert.equal(cap, 256 * 1024);
  const acceptable = { file: "thumb.dat", size: 200 * 1024 };
  const tooLarge = { file: "original.dat", size: 300 * 1024 };
  const tiny = { file: "tiny.dat", size: 8 * 1024 };
  assert.equal(real.pickThumbnailCandidate([tooLarge, acceptable, tiny], cap), acceptable);
  assert.equal(real.pickThumbnailCandidate([tooLarge], cap), null);
  assert.equal(real.pickThumbnailCandidate([], cap), null);
  assert.equal(real.pickThumbnailCandidate(undefined, cap), null);
  assert.equal(real.pickThumbnailCandidate([{ file: "bad.dat", size: "300" }], cap), null);
});

test("configure and init write nothing under the data root or a key file", (t) => {
  const root = makeRoot(t);
  dbKeys.resetKeyMap();
  const real = freshReal();
  const before = snapshotTree(root);
  const keyFilePath = dbKeys.keyMapPathForAccount(path.resolve(root));
  assert.equal(fs.existsSync(keyFilePath), false);

  real.configure({
    dataRoot: root,
    keyRing: { version: 2, passphrase: KEY_A, keys: { "session/session.db": KEY_A } },
    imageKeys: { xorKey: 18, aesKey: IMAGE_AES_KEY },
  });
  assert.equal(real.init().dbStoragePath, path.resolve(root));

  assert.deepEqual(snapshotTree(root), before);
  assert.equal(fs.existsSync(keyFilePath), false);
});
