import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  collectDatabasePages,
  verifyKeyCandidates,
} from "./key-provider-verify.cjs";

const PAGE_SIZE = 4096;
const SALT_SIZE = 16;
const KEY_SIZE = 32;
const RESERVE_SIZE = 80;
const HMAC_SIZE = 64;

function pageForRaw(keyHex, saltHex) {
  const page = Buffer.alloc(PAGE_SIZE);
  Buffer.from(saltHex, "hex").copy(page, 0);
  const salt = page.subarray(0, SALT_SIZE);
  const macSalt = Buffer.from(salt.map((value) => value ^ 0x3a));
  const macKey = crypto.pbkdf2Sync(
    Buffer.from(keyHex, "hex"),
    macSalt,
    2,
    KEY_SIZE,
    "sha512",
  );
  const hmac = crypto.createHmac("sha512", macKey);
  hmac.update(page.subarray(SALT_SIZE, PAGE_SIZE - RESERVE_SIZE + SALT_SIZE));
  const pageNumber = Buffer.alloc(4);
  pageNumber.writeUInt32LE(1, 0);
  hmac.update(pageNumber);
  hmac.digest().copy(page, PAGE_SIZE - HMAC_SIZE);
  return page;
}

function pageForPassphrase(passHex, saltHex) {
  const salt = Buffer.from(saltHex, "hex");
  const encryptionKey = crypto.pbkdf2Sync(
    Buffer.from(passHex, "hex"),
    salt,
    256_000,
    KEY_SIZE,
    "sha512",
  );
  return pageForRaw(encryptionKey.toString("hex"), saltHex);
}

function page(label, key, salt) {
  return { label, salt, page1: pageForRaw(key, salt) };
}

const SESSION_KEY = "00112233445566778899aabbccddeeff".repeat(2);
const CONTACT_KEY = "102132435465768798a9bacbdcedfe0f".repeat(2);
const MESSAGE_KEY = "2031425364758697a8b9cadbecfd0e1f".repeat(2);
const SESSION_SALT = "00".repeat(SALT_SIZE);
const CONTACT_SALT = "11".repeat(SALT_SIZE);
const MESSAGE_SALT = "22".repeat(SALT_SIZE);

test("attributes raw candidates by page-1 HMAC and salt", () => {
  const pages = [
    page("session/session.db", SESSION_KEY, SESSION_SALT),
    page("contact/contact.db", CONTACT_KEY, CONTACT_SALT),
    page("message/message_0.db", MESSAGE_KEY, MESSAGE_SALT),
  ];
  const result = verifyKeyCandidates(pages, [
    { key: SESSION_KEY, salt: SESSION_SALT, layer: "db-key" },
    { key: CONTACT_KEY, salt: CONTACT_SALT, layer: "db-key" },
    { key: MESSAGE_KEY, salt: MESSAGE_SALT, layer: "db-key" },
    { key: "ff".repeat(32), salt: SESSION_SALT, layer: "db-key" },
  ]);
  assert.equal(result.keyRing.version, 2);
  assert.equal(result.keyRing.keys["session/session.db"], SESSION_KEY);
  assert.equal(result.keyRing.keys["message/message_0.db"], MESSAGE_KEY);
  assert.equal(result.coverage.layer, "db-keys");
  assert.equal(result.coverage.matched, 3);
  assert.equal(result.coverage.required.session, true);
  assert.equal(result.coverage.ok, true);
});

test("does not assign a salted key to a different database", () => {
  const pages = [
    page("session/session.db", SESSION_KEY, SESSION_SALT),
    page("contact/contact.db", CONTACT_KEY, CONTACT_SALT),
  ];
  const result = verifyKeyCandidates(pages, [
    { key: SESSION_KEY, salt: SESSION_SALT, layer: "db-key" },
  ]);
  assert.deepEqual(Object.keys(result.keyRing.keys), ["session/session.db"]);
  assert.equal(result.coverage.matched, 1);
  assert.equal(result.coverage.ok, false);
});

test("returns no key ring for a wrong candidate", () => {
  const pages = [page("session/session.db", SESSION_KEY, SESSION_SALT)];
  const result = verifyKeyCandidates(pages, [
    { key: "ff".repeat(32), salt: SESSION_SALT, layer: "db-key" },
  ]);
  assert.equal(result.keyRing, null);
  assert.equal(result.coverage.layer, "none");
  assert.equal(result.coverage.matched, 0);
});

test("recognizes a passphrase candidate and covers every page", () => {
  const passphrase = "a1b2c3d4e5f60718293a4b5c6d7e8f90".repeat(2);
  const pages = [
    {
      label: "session/session.db",
      salt: SESSION_SALT,
      page1: pageForPassphrase(passphrase, SESSION_SALT),
    },
    {
      label: "contact/contact.db",
      salt: CONTACT_SALT,
      page1: pageForPassphrase(passphrase, CONTACT_SALT),
    },
  ];
  const result = verifyKeyCandidates(pages, [
    { key: passphrase, salt: SESSION_SALT, layer: "passphrase" },
  ]);
  assert.equal(result.keyRing.version, 2);
  assert.equal(result.keyRing.passphrase, passphrase);
  assert.equal(result.coverage.layer, "passphrase");
  assert.equal(result.coverage.matched, 2);
});

test("collects pages and skips short files", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-key-verify-"));
  try {
    fs.mkdirSync(path.join(root, "session"), { recursive: true });
    fs.mkdirSync(path.join(root, "contact"), { recursive: true });
    fs.writeFileSync(
      path.join(root, "session", "session.db"),
      pageForRaw(SESSION_KEY, SESSION_SALT),
    );
    fs.writeFileSync(path.join(root, "contact", "contact.db"), Buffer.from("short"));
    const collected = collectDatabasePages(root);
    assert.equal(collected.pages.length, 1);
    assert.equal(collected.pages[0].label, "session/session.db");
    assert.equal(collected.pages[0].salt, SESSION_SALT);
    assert.deepEqual(collected.skipped, ["contact/contact.db"]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
