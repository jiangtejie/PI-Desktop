#!/usr/bin/env node
/**
 * Manual real-account acceptance for the three native WeChat tools.
 *
 * This harness is deliberately outside the product UI: it connects the WeChat
 * data handler with a root/key ring the user authorized in the shell, calls
 * `tools.list_sessions`, `tools.get_messages`, and `tools.get_media` directly,
 * and prints redacted counts only. It never opens a native dialog, starts
 * Electron, writes a decrypted copy, or prints key material or message text.
 *
 * Run only after explicit authorization for the test account:
 *
 *   PI_WECHAT_TEST_ACCOUNT=<account-dir-or-db_storage> \
 *   PI_WECHAT_TEST_KEYS=<key-ring.json> \
 *   [PI_WECHAT_TEST_IMAGE_KEYS=<image-keys.json>] \
 *   node scripts/wechat/accept-real-tools.mjs
 *
 * The Main consent/secrets path is covered by the Tasks 9-11 tests and
 * `scripts/e2e-wechat-tools.mjs`; this harness proves the real data reads.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { createHandler } = require("../../packages/wechat-data/src/handler.cjs");

const SESSION_LIMIT = 20;
const MESSAGE_LIMIT = 20;
const THUMBNAIL_MAX_BYTES = 256 * 1024;

function fail(message) {
  console.error(`FAIL: ${message}`);
  process.exit(1);
}

function readJsonFile(envName) {
  const file = process.env[envName];
  if (!file) return null;
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    fail(`${envName} must point to a readable JSON file`);
  }
  return parsed;
}

/** The passphrase aliases the P0 tooling and key-ring normalizer accept. */
const PASSPHRASE_FIELDS = ["passphrase", "accountKey", "account_key", "passphraseHex"];

/** Every secret string we must never print or echo into a result. */
function secretValues(keyRing, imageKeys) {
  const values = [];
  for (const field of PASSPHRASE_FIELDS) {
    const value = keyRing?.[field];
    if (typeof value === "string") values.push(value);
  }
  for (const value of Object.values(keyRing?.keys ?? {})) {
    if (typeof value === "string") values.push(value);
  }
  // A legacy flat map has no `keys` object; every non-metadata entry is a key.
  for (const [label, value] of Object.entries(keyRing ?? {})) {
    if (label === "version" || label === "keys" || PASSPHRASE_FIELDS.includes(label)) continue;
    if (typeof value === "string") values.push(value);
  }
  if (typeof imageKeys?.aesKey === "string") values.push(imageKeys.aesKey);
  if (imageKeys?.xorKey !== undefined) values.push(String(imageKeys.xorKey));
  return values.filter((value) => value.length >= 4);
}

function parseToolText(result, label) {
  assert.equal(result?.ok, true, `${label} failed`);
  const text = result?.data?.text;
  assert.equal(typeof text, "string", `${label} returned no text`);
  try {
    return JSON.parse(text);
  } catch {
    fail(`${label} returned non-JSON text`);
  }
}

async function main() {
  const dataRoot = process.env.PI_WECHAT_TEST_ACCOUNT;
  if (!dataRoot) {
    fail(
      "set PI_WECHAT_TEST_ACCOUNT (authorized account dir or db_storage), " +
        "PI_WECHAT_TEST_KEYS (key-ring JSON), and optionally PI_WECHAT_TEST_IMAGE_KEYS",
    );
  }
  const keyRing = readJsonFile("PI_WECHAT_TEST_KEYS");
  if (!keyRing) fail("PI_WECHAT_TEST_KEYS is required");
  const imageKeys = readJsonFile("PI_WECHAT_TEST_IMAGE_KEYS");
  const secrets = secretValues(keyRing, imageKeys);

  const handler = createHandler();
  const connected = await handler.handle({
    method: "connection.connect",
    params: { dataRoot, keyRing, ...(imageKeys ? { imageKeys } : {}) },
  });
  assert.equal(connected?.ok, true, "connection verification failed");

  const sessionResult = await handler.handle({
    method: "tools.list_sessions",
    params: { limit: SESSION_LIMIT },
  });
  const sessions = parseToolText(sessionResult, "tools.list_sessions");
  assert(Array.isArray(sessions.sessions), "tools.list_sessions returned no sessions array");
  assert(sessions.sessions.length > 0, "tools.list_sessions returned no sessions");
  assert.equal(typeof sessions.truncated, "boolean", "tools.list_sessions lost the truncated flag");
  const coverage = sessions.coverage ?? null;
  if (coverage) {
    assert.equal(typeof coverage.layer, "string");
    assert.equal(typeof coverage.matched, "number");
    assert.equal(typeof coverage.total, "number");
    assert(coverage.matched <= coverage.total, "coverage matched exceeds total");
  }

  let messages = null;
  let messageSessionId = null;
  let fallback = null;
  let fallbackSessionId = null;
  for (const session of sessions.sessions.slice(0, SESSION_LIMIT)) {
    const result = await handler.handle({
      method: "tools.get_messages",
      params: { sessionId: session.id, limit: MESSAGE_LIMIT },
    });
    if (!result?.ok) continue;
    const parsed = parseToolText(result, "tools.get_messages");
    if (!fallback || parsed.messages.length > fallback.messages.length) {
      fallback = parsed;
      fallbackSessionId = session.id;
    }
    const hasMedia = parsed.messages.some(
      (message) => message.mediaKind === "image" || message.mediaKind === "voice",
    );
    if (hasMedia) {
      messages = parsed;
      messageSessionId = session.id;
      break;
    }
  }
  if (!messages) {
    messages = fallback;
    messageSessionId = fallbackSessionId;
  }
  assert(messages, "tools.get_messages failed for every sampled session");
  assert(Array.isArray(messages.messages), "tools.get_messages returned no messages array");
  assert(messages.messages.length > 0, "tools.get_messages returned no messages");
  assert.equal(typeof messages.truncated, "boolean", "tools.get_messages lost the truncated flag");
  assert.equal(messages.sessionId, messageSessionId.slice(0, 200), "tools.get_messages changed its session id");

  let media = null;
  const imageCandidate = messages.messages.find(
    (message) => message.mediaId && message.mediaKind === "image",
  );
  const voiceCandidate = messages.messages.find(
    (message) => message.mediaId && message.mediaKind === "voice",
  );
  // Image keys are optional: without them a voice sample still proves metadata
  // delivery, while an image sample is expected to fail closed.
  const candidate = imageKeys ? imageCandidate ?? voiceCandidate : voiceCandidate ?? imageCandidate;
  assert(candidate, "no image or voice message found; tools.get_media was not exercised");
  const result = await handler.handle({
    method: "tools.get_media",
    params: { mediaId: candidate.mediaId },
  });
  if (!result?.ok && !imageKeys && result?.error?.code === "WECHAT_IMAGE_KEY_REQUIRED") {
    media = "image-key-required";
  } else {
    assert.equal(result?.ok, true, "tools.get_media failed for a media message");
    const metadata = parseToolText(result, "tools.get_media");
    media = metadata.delivered;
    assert.equal(metadata.mediaId, candidate.mediaId, "tools.get_media echoed a different id");
    assert(
      metadata.delivered === "thumbnail" || metadata.delivered === "metadata-only",
      "tools.get_media must deliver a thumbnail or metadata only",
    );
    if (metadata.delivered === "thumbnail") {
      const image = result?.data?.image;
      assert(image && typeof image.data === "string" && image.data.length > 0, "thumbnail data missing");
      assert.equal(typeof image.mimeType, "string");
      const decoded = Buffer.from(image.data, "base64");
      assert(decoded.length > 0 && decoded.length <= THUMBNAIL_MAX_BYTES, "thumbnail exceeds the cap");
    } else {
      assert.equal(result?.data?.image, undefined, "metadata-only delivery carried image data");
    }
  }

  const summary = {
    ok: true,
    sessions: sessions.sessions.length,
    sessionsTruncated: sessions.truncated,
    coverage: coverage ? { layer: coverage.layer, matched: coverage.matched, total: coverage.total } : null,
    messages: messages.messages.length,
    messagesTruncated: messages.truncated,
    messageSessionIndex: sessions.sessions.findIndex((session) => session.id === messageSessionId),
    media: media ?? "not-found",
    imageKeys: imageKeys ? "provided" : "none",
  };
  const printed = JSON.stringify(summary);
  for (const secret of secrets) {
    assert(!printed.includes(secret), "refusing to print a key value");
  }
  for (const message of messages.messages) {
    const text = message.text ?? "";
    if (text.length >= 6) assert(!printed.includes(text), "refusing to print message text");
  }
  console.log(`PASS: ${printed}`);
  await handler.handle({ method: "connection.disconnect", params: {} });
}

await main();
