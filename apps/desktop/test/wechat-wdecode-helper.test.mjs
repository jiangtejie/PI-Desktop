/**
 * Optional local wdecode image-key helper.
 *
 * The fake CLI stands in for the user-owned wdecode tool; these tests never
 * read WeChat data or print key material.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { register } from "node:module";
import test from "node:test";
import { pathToFileURL } from "node:url";

register(pathToFileURL(join(import.meta.dirname, "helpers/ts-import-hooks.mjs")));
const { readWdecodeImageKeys } = await import(
  "../electron/main/wechat-wdecode-helper.ts"
);

function withFakeCli(source, run) {
  const root = mkdtempSync(join(tmpdir(), "pi-wdecode-helper-"));
  const cli = join(root, "wdecode.js");
  writeFileSync(cli, source);
  const previous = process.env.PI_WECHAT_WDECODE_CLI;
  process.env.PI_WECHAT_WDECODE_CLI = cli;
  return Promise.resolve()
    .then(() => run(cli))
    .finally(() => {
      if (previous === undefined) delete process.env.PI_WECHAT_WDECODE_CLI;
      else process.env.PI_WECHAT_WDECODE_CLI = previous;
      rmSync(root, { recursive: true, force: true });
    });
}

test("returns validated image keys from the configured local CLI", async () => {
  await withFakeCli(
    `process.stdout.write(JSON.stringify({
      image: { xorKey: 18, aesKey: "0123456789abcdef" },
      database: { keys: ["synthetic"] },
    }));`,
    async () => {
      assert.deepEqual(await readWdecodeImageKeys("C:\\synthetic-account"), {
        xorKey: 18,
        aesKey: "0123456789abcdef",
      });
    },
  );
});

test("stays optional when the CLI is not configured", async () => {
  const previous = process.env.PI_WECHAT_WDECODE_CLI;
  delete process.env.PI_WECHAT_WDECODE_CLI;
  try {
    assert.equal(await readWdecodeImageKeys("C:\\synthetic-account"), null);
  } finally {
    if (previous !== undefined) process.env.PI_WECHAT_WDECODE_CLI = previous;
  }
});

test("fails closed on invalid helper output", async () => {
  await withFakeCli(`process.stdout.write("not json");`, async () => {
    assert.equal(await readWdecodeImageKeys("C:\\synthetic-account"), null);
  });
  await withFakeCli(
    `process.stdout.write(JSON.stringify({ image: { xorKey: 300, aesKey: "short" } }));`,
    async () => {
      assert.equal(await readWdecodeImageKeys("C:\\synthetic-account"), null);
    },
  );
});

test("does not expose helper stdout in failures", async () => {
  await withFakeCli(
    `process.stdout.write("sensitive synthetic output"); process.exit(1);`,
    async () => {
      assert.equal(await readWdecodeImageKeys("C:\\synthetic-account"), null);
    },
  );
});
