import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import hostModule from "./key-provider-host.cjs";

const { createKeyProviderHost, parseTasklistCsv } = hostModule;

test("parses tasklist CSV rows", () => {
  assert.deepEqual(
    parseTasklistCsv(
      '"Weixin.exe","1234","Console","1","123,456 K"\n' +
        '"WeChat.exe","999","Console","1","10,000 K"\n',
    ),
    [
      { pid: 1234, name: "Weixin.exe", memoryBytes: 123456 },
      { pid: 999, name: "WeChat.exe", memoryBytes: 10000 },
    ],
  );
});

test("keeps account file access inside the selected root", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-key-host-"));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "pi-key-outside-"));
  try {
    fs.writeFileSync(path.join(root, "image_t.dat"), Buffer.from("image"));
    fs.mkdirSync(path.join(root, "nested"));
    fs.writeFileSync(path.join(root, "nested", "other.txt"), Buffer.from("other"));
    fs.writeFileSync(path.join(outside, "secret.txt"), Buffer.from("secret"));
    const host = createKeyProviderHost({ accountDir: root });
    try {
      assert.deepEqual(await host.listAccountFiles("*_t.dat"), ["image_t.dat"]);
      assert.equal(
        Buffer.from(await host.readAccountFile("image_t.dat", 64)).toString(),
        "image",
      );
      await assert.rejects(
        host.readAccountFile("../secret.txt", 64),
        (error) => error.code === "KEY_PROVIDER_ACQUIRE_FAILED",
      );
      await assert.rejects(
        host.readAccountFile(path.join(outside, "secret.txt"), 64),
        (error) => error.code === "KEY_PROVIDER_ACQUIRE_FAILED",
      );
      await assert.rejects(
        host.readAccountFile("image_t.dat", 1),
        (error) => error.code === "KEY_PROVIDER_ACQUIRE_FAILED",
      );
      assert.deepEqual(await host.listProcesses([]), []);
    } finally {
      host.dispose();
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test("requires a selected account directory", () => {
  assert.throws(
    () => createKeyProviderHost({ accountDir: "" }),
    (error) => error.code === "KEY_PROVIDER_ACQUIRE_FAILED",
  );
});
