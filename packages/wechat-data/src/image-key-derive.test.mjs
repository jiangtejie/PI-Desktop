/**
 * Offline DAT image-key derivation.
 *
 * The module reads only local files: `_t.dat` templates for the XOR vote and
 * verifier block, and kvcomm cache file names for the account uin. Every test
 * builds a synthetic account tree with a key derived from a synthetic uin;
 * no real account data, keys, or kvcomm files are used.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { deriveImageKeys } = require("./image-key-derive.cjs");

const UIN = "123456789";
const WXID = "wxid_synth";
const AES_HEX = crypto
  .createHash("md5")
  .update(`${UIN}${WXID}`)
  .digest("hex")
  .slice(0, 16);
const XOR_KEY = 0x88;

function encryptBlock(aesHex, block) {
  const cipher = crypto.createCipheriv(
    "aes-128-ecb",
    Buffer.from(aesHex, "ascii"),
    null,
  );
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(block), cipher.final()]);
}

/** One synthetic V2 template. The AES block is a JPEG start under AES_HEX. */
function buildTemplate({
  aesHex = AES_HEX,
  xorByte = XOR_KEY,
  signature = [0x07, 0x08, 0x56, 0x32, 0x08, 0x07],
  trailer = [xorByte ^ 0xff, xorByte ^ 0xd9],
} = {}) {
  const magic = Buffer.alloc(16);
  magic.set([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
  const cipher = encryptBlock(aesHex, magic);
  const header = Buffer.alloc(15);
  header.set(signature, 0);
  header.writeUInt32LE(16, 6);
  header.writeUInt32LE(0, 10);
  header[14] = 1;
  return Buffer.concat([header, cipher, Buffer.from(trailer)]);
}

function makeTree(t, { kvcomm = true, uin = UIN, template } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "wechat-imgkey-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const accountDir = path.join(base, "wxid_synth_ab12");
  const imgDir = path.join(accountDir, "msg", "attach", "x", "Img");
  fs.mkdirSync(imgDir, { recursive: true });
  fs.writeFileSync(path.join(imgDir, "abc_t.dat"), template ?? buildTemplate());
  const kvcommRoot = path.join(base, "Tencent", "xwechat");
  if (kvcomm) {
    const dir = path.join(kvcommRoot, "net", "kvcomm");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, `1_${uin}_1_1799999999_1_3600_input.statistic`),
      "",
    );
  }
  return { base, accountDir, kvcommRoot };
}

test("a synthetic uin from a kvcomm file name derives the verified key", (t) => {
  const { accountDir, kvcommRoot } = makeTree(t);
  const result = deriveImageKeys({ accountDir, kvcommRoot });
  assert.deepEqual(result, {
    imageKeys: { xorKey: XOR_KEY, aesKey: AES_HEX },
    templateCount: 1,
    reason: "derived",
  });
});

test("a missing kvcomm root or an unknown uin yields no key", (t) => {
  const withoutKv = makeTree(t, { kvcomm: false });
  assert.equal(
    deriveImageKeys({
      accountDir: withoutKv.accountDir,
      kvcommRoot: withoutKv.kvcommRoot,
    }).reason,
    "no-kvcomm",
  );

  const wrongUin = makeTree(t, { uin: "987654321" });
  assert.deepEqual(
    deriveImageKeys({
      accountDir: wrongUin.accountDir,
      kvcommRoot: wrongUin.kvcommRoot,
    }),
    { imageKeys: null, templateCount: 1, reason: "no-verified-key" },
  );
});

test("a missing template or an inconsistent XOR trailer yields no key", (t) => {
  const noTemplate = makeTree(t);
  fs.rmSync(path.join(noTemplate.accountDir, "msg"), { recursive: true });
  assert.equal(
    deriveImageKeys({
      accountDir: noTemplate.accountDir,
      kvcommRoot: noTemplate.kvcommRoot,
    }).reason,
    "no-template",
  );

  const badXor = makeTree(t, {
    template: buildTemplate({ trailer: [0x00, 0x00] }),
  });
  assert.equal(
    deriveImageKeys({
      accountDir: badXor.accountDir,
      kvcommRoot: badXor.kvcommRoot,
    }).reason,
    "no-xor-key",
  );
});

test("junk templates never veto a consistent minority", (t) => {
  // Real accounts carry templates whose tail pair fails the identity; two
  // junk templates sharing one misleading pair must not win over the valid
  // one (the vote ignores inconsistent pairs entirely).
  const { accountDir, kvcommRoot } = makeTree(t);
  const imgDir = path.join(accountDir, "msg", "attach", "x", "Img");
  fs.writeFileSync(
    path.join(imgDir, "junk_a_t.dat"),
    buildTemplate({ trailer: [0xaa, 0xbb] }),
  );
  fs.writeFileSync(
    path.join(imgDir, "junk_b_t.dat"),
    buildTemplate({ trailer: [0xaa, 0xbb] }),
  );
  const result = deriveImageKeys({ accountDir, kvcommRoot });
  assert.equal(result.reason, "derived");
  assert.deepEqual(result.imageKeys, { xorKey: XOR_KEY, aesKey: AES_HEX });
});

test("a template without the V2 signature keeps only the XOR vote", (t) => {
  const tree = makeTree(t, {
    template: buildTemplate({ signature: [0x00, 0x01, 0x02, 0x03, 0x04, 0x05] }),
  });
  assert.deepEqual(
    deriveImageKeys({
      accountDir: tree.accountDir,
      kvcommRoot: tree.kvcommRoot,
    }),
    { imageKeys: null, templateCount: 1, reason: "no-v2-template" },
  );
});

test("the account id drops the folder suffix for the key formula", (t) => {
  // The derivation above only matches when the wxid used in md5() is the
  // cleaned id; the suffixed folder name would derive a different key.
  const { base, kvcommRoot } = makeTree(t);
  const accountDir = path.join(base, "renamed_ab12");
  fs.renameSync(path.join(base, "wxid_synth_ab12"), accountDir);
  const result = deriveImageKeys({ accountDir, kvcommRoot });
  assert.equal(result.reason, "no-verified-key", "a non-wxid folder has no clean wxid");
});

test("a db_storage selection steps up to the account folder", (t) => {
  const { accountDir, kvcommRoot } = makeTree(t);
  const dbStorage = path.join(accountDir, "db_storage");
  fs.mkdirSync(dbStorage, { recursive: true });
  const result = deriveImageKeys({ accountDir: dbStorage, kvcommRoot });
  assert.equal(result.reason, "derived");
  assert.deepEqual(result.imageKeys, { xorKey: XOR_KEY, aesKey: AES_HEX });
});

