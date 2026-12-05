import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { acquireKeyRing } from "./key-provider-acquire.cjs";

const manifest = {
  apiVersion: 1,
  id: "fake-config-cipher",
  version: "1.0.0",
  displayName: "Fake Config.Cipher",
  platform: "win32",
  wechatVersionRange: ">=4.0.0 <5.0.0",
  priority: 50,
  capabilities: ["database-keys"],
};

function fakeEntry() {
  return {
    manifest,
    create: () => ({
      manifest,
      async probe() {
        return { supported: true };
      },
      async acquire() {
        return {
          provider: { id: manifest.id, version: manifest.version },
          databaseKeyCandidates: [
            { key: "a".repeat(64), salt: "b".repeat(32), layer: "db-key" },
          ],
        };
      },
    }),
  };
}

function tempAccount() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-key-acquire-"));
  fs.mkdirSync(path.join(root, "db_storage"));
  return root;
}

test("selects, probes, acquires and verifies through the orchestrator", async () => {
  const root = tempAccount();
  let disposed = false;
  const host = {
    async listProcesses() {
      return [];
    },
    dispose() {
      disposed = true;
    },
  };
  try {
    const result = await acquireKeyRing({
      accountDir: root,
      wechatVersion: null,
      providerEntries: [fakeEntry()],
      hostFactory: () => host,
      collect: () => ({
        pages: [
          {
            label: "session/session.db",
            salt: "b".repeat(32),
            page1: Buffer.alloc(4096),
          },
        ],
        skipped: [],
      }),
      verify: () => ({
        keyRing: { version: 2, keys: { "session/session.db": "a".repeat(64) } },
        coverage: {
          layer: "db-keys",
          matched: 1,
          total: 1,
          missing: [],
          invalid: [],
          skipped: [],
          required: { session: true, contact: false, message: false },
          ok: false,
          partial: false,
        },
        matched: 1,
        total: 1,
      }),
    });
    assert.equal(result.provider.id, "fake-config-cipher");
    assert.equal(result.coverage.matched, 1);
    assert.equal(result.candidates, 1);
    assert.equal(result.versionUnknown, true);
    assert.equal(disposed, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("fails closed when no candidate opens a database", async () => {
  const root = tempAccount();
  let disposed = false;
  try {
    await assert.rejects(
      acquireKeyRing({
        accountDir: root,
        providerEntries: [fakeEntry()],
        hostFactory: () => ({ dispose: () => { disposed = true; } }),
        collect: () => ({
          pages: [
            {
              label: "session/session.db",
              salt: "b".repeat(32),
              page1: Buffer.alloc(4096),
            },
          ],
          skipped: [],
        }),
        verify: () => ({
          keyRing: null,
          coverage: {
            layer: "none",
            matched: 0,
            total: 1,
            missing: ["session/session.db"],
            invalid: [],
            skipped: [],
            required: { session: false, contact: false, message: false },
            ok: false,
            partial: true,
          },
          matched: 0,
          total: 1,
        }),
      }),
      (error) => error.code === "KEY_PROVIDER_VERIFICATION_FAILED",
    );
    assert.equal(disposed, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("rejects an empty provider registry and a missing db_storage", async () => {
  const root = tempAccount();
  try {
    await assert.rejects(
      acquireKeyRing({ accountDir: root, providerEntries: [] }),
      (error) => error.code === "KEY_PROVIDER_UNSUPPORTED",
    );
    await assert.rejects(
      acquireKeyRing({
        accountDir: path.join(root, "missing"),
        providerEntries: [fakeEntry()],
        hostFactory: () => ({}),
        collect: () => ({ pages: [], skipped: [] }),
      }),
      (error) => error.code === "WECHAT_CONNECTION_INVALID",
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
