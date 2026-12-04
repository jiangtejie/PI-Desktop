import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * P0 S4 image acceptance. Launches the built app in real mode, finds an image
 * message, calls media.get, and saves the decoded image under the local
 * pi-wechat-test directory. Message content and keys are never printed.
 */

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const spikeRoot = path.resolve(scriptDir, "../..");
const primaryRoot = path.resolve(spikeRoot, "../..");
const appDir = path.join(spikeRoot, "apps/desktop");
const requireFromApp = createRequire(path.join(appDir, "package.json"));
const WebSocketImpl = globalThis.WebSocket ?? requireFromApp("ws");

const electronName = process.platform === "win32" ? "electron.exe" : "electron";
const hostName = process.platform === "win32" ? "pi-desktop-host-core.exe" : "pi-desktop-host-core";
const firstExisting = (candidates) =>
  candidates.find((candidate) => candidate && existsSync(candidate)) ?? null;

const electron =
  process.env.PI_SPIKE_ELECTRON ??
  firstExisting([
    path.join(appDir, "node_modules/electron/dist", electronName),
    path.join(primaryRoot, "apps/desktop/node_modules/electron/dist", electronName),
  ]);
const hostBin =
  process.env.PI_SPIKE_HOST_BIN ??
  firstExisting([
    path.join(spikeRoot, "target/debug", hostName),
    path.join(primaryRoot, "target/debug", hostName),
  ]);
const accountDir = process.env.PI_S4_ACCOUNT_DIR ?? process.env.PI_SPIKE_WECHAT_ROOT;
const keysFile = process.env.PI_S4_KEYS_FILE ?? process.env.PI_SPIKE_WECHAT_KEYS_FILE;
const imageKeysFile =
  process.env.PI_S4_IMAGE_KEYS_FILE ?? process.env.PI_SPIKE_WECHAT_IMAGE_KEYS_FILE;

if (!electron) throw new Error("Electron binary not found; set PI_SPIKE_ELECTRON.");
if (!hostBin) throw new Error("host-core binary not found; set PI_SPIKE_HOST_BIN.");
if (!accountDir) throw new Error("Set PI_S4_ACCOUNT_DIR to the test account directory.");
if (!keysFile) throw new Error("Set PI_S4_KEYS_FILE to the local key ring JSON.");
if (!imageKeysFile) throw new Error("Set PI_S4_IMAGE_KEYS_FILE to the local image keys JSON.");

const port = Number(process.env.PI_SPIKE_CDP_PORT ?? 9337);
const profile = process.env.PI_SPIKE_PROFILE ?? mkdtempSync(path.join(os.tmpdir(), "pi-s4-image-"));
const dataDir = path.join(profile, "data");
const userDataDir = path.join(profile, "userdata");
const logPath = path.join(profile, "app.log");
mkdirSync(dataDir, { recursive: true });
mkdirSync(userDataDir, { recursive: true });

const logFd = openSync(logPath, "a");
const child = spawn(
  electron,
  [`--remote-debugging-port=${port}`, `--user-data-dir=${userDataDir}`, "."],
  {
    cwd: appDir,
    env: {
      ...process.env,
      PI_DESKTOP_DATA_DIR: dataDir,
      PI_DESKTOP_HOST_BIN: hostBin,
      PI_SPIKE_WECHAT_REAL: "1",
      PI_SPIKE_WECHAT_ROOT: accountDir,
      PI_SPIKE_WECHAT_KEYS_FILE: keysFile,
      PI_SPIKE_WECHAT_IMAGE_KEYS_FILE: imageKeysFile,
    },
    stdio: ["ignore", logFd, logFd],
  },
);
closeSync(logFd);

function readLogTail(lines = 40) {
  try {
    return readFileSync(logPath, "utf8").split(/\r?\n/).slice(-lines).join("\n");
  } catch {
    return "(log unavailable)";
  }
}

function waitExit(ms) {
  if (child.exitCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.off("exit", onExit);
      resolve(false);
    }, ms);
    const onExit = () => {
      clearTimeout(timer);
      resolve(true);
    };
    child.once("exit", onExit);
  });
}

async function findPage() {
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`app exited early with code ${child.exitCode}\n${readLogTail()}`);
    }
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json`);
      const targets = await response.json();
      const page = targets.find((target) => target.type === "page");
      if (page?.webSocketDebuggerUrl) return page;
    } catch {
      // The app is still booting.
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`CDP page target not found; app log:\n${readLogTail()}`);
}

function evaluate(ws, expression) {
  return new Promise((resolve, reject) => {
    const id = 100;
    const timer = setTimeout(() => reject(new Error("CDP evaluate timed out")), 120000);
    const onMessage = (event) => {
      const raw = typeof event.data === "string" ? event.data : String(event.data);
      const message = JSON.parse(raw);
      if (message.id !== id) return;
      clearTimeout(timer);
      ws.removeEventListener("message", onMessage);
      if (message.error) {
        reject(new Error(JSON.stringify(message.error)));
        return;
      }
      resolve(message.result?.result?.value);
    };
    ws.addEventListener("message", onMessage);
    ws.send(
      JSON.stringify({
        id,
        method: "Runtime.evaluate",
        params: { expression, awaitPromise: true, returnByValue: true },
      }),
    );
  });
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function saveDataUrl(dataUrl, mime, prefix) {
  const match = /^data:([^;]+);base64,(.+)$/s.exec(dataUrl);
  if (!match) throw new Error("media.get did not return a data URL");
  const ext =
    mime === "audio/wav"
      ? "wav"
      : mime === "image/jpeg"
        ? "jpg"
        : mime === "image/gif"
          ? "gif"
          : mime === "image/webp"
            ? "webp"
            : "png";
  const outDir =
    process.env.PI_S4_OUT_DIR ??
    path.join(process.env.LOCALAPPDATA ?? os.tmpdir(), "pi-wechat-test");
  mkdirSync(outDir, { recursive: true });
  const outFile = path.join(outDir, `${prefix}.${ext}`);
  writeFileSync(outFile, Buffer.from(match[2], "base64"));
  return outFile;
}

let ws;
let passed = false;
try {
  const page = await findPage();
  ws = new WebSocketImpl(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });

  const value = await evaluate(ws, `
(async () => {
  const sessions = await window.piDesktop.invoke("pi-desktop/wechat/sessions.list", { limit: 100 });
  const list = sessions && sessions.ok && sessions.data ? sessions.data.sessions : [];
  const imageCandidates = [];
  const voiceCandidates = [];
  for (const session of list) {
    const page = await window.piDesktop.invoke("pi-desktop/wechat/messages.list", { sessionId: session.id, limit: 100 });
    if (!page || !page.ok || !page.data) continue;
    for (const message of page.data.messages) {
      if (!message.mediaId) continue;
      if (message.mediaKind === "image") imageCandidates.push({ sessionId: session.id, mediaId: message.mediaId });
      if (message.mediaKind === "voice") voiceCandidates.push({ sessionId: session.id, mediaId: message.mediaId });
    }
    if (imageCandidates.length >= 20 && voiceCandidates.length >= 20) break;
  }
  let image = null;
  for (const candidate of imageCandidates) {
    const result = await window.piDesktop.invoke("pi-desktop/wechat/media.get", { mediaId: candidate.mediaId });
    if (result && result.ok && result.data && result.data.dataUrl) { image = result; break; }
  }
  let voice = null;
  for (const candidate of voiceCandidates) {
    const result = await window.piDesktop.invoke("pi-desktop/wechat/media.get", { mediaId: candidate.mediaId });
    if (result && result.ok && result.data && result.data.dataUrl) { voice = result; break; }
  }
  return {
    sessionCount: list.length,
    imageCandidates: imageCandidates.length,
    voiceCandidates: voiceCandidates.length,
    image,
    voice,
  };
})()
`);

  assert(value.sessionCount > 0, "S4 sessions.list returned no sessions");
  assert(value.imageCandidates > 0, "S4 found no image media candidates");
  assert(value.image?.ok === true, "S4 media.get did not return an image");
  const image = value.image.data;
  assert(image.kind === "image", "S4 image media kind is not image");
  assert(String(image.mime).startsWith("image/"), "S4 image MIME is not an image");
  assert(Number(image.bytes) > 0, "S4 image has no bytes");
  assert(Number(image.tierCount) >= 1, "S4 image has no tier candidates");
  assert(String(image.dataUrl).startsWith(`data:${image.mime};base64,`), "S4 image data URL mismatch");
  const imageSaved = saveDataUrl(image.dataUrl, image.mime, "s4-service-image");

  assert(value.voiceCandidates > 0, "S4 found no voice media candidates");
  assert(value.voice?.ok === true, "S4 media.get did not return a voice");
  const voice = value.voice.data;
  assert(voice.kind === "voice", "S4 voice media kind is not voice");
  assert(voice.mime === "audio/wav", "S4 voice MIME is not audio/wav");
  assert(Number(voice.bytes) > 0, "S4 voice has no bytes");
  assert(String(voice.dataUrl).startsWith("data:audio/wav;base64,"), "S4 voice data URL mismatch");
  const voiceSaved = saveDataUrl(voice.dataUrl, voice.mime, "s4-service-voice");

  passed = true;
  console.log(
    "PASS S4-media",
    JSON.stringify({
      sessions: value.sessionCount,
      imageCandidates: value.imageCandidates,
      voiceCandidates: value.voiceCandidates,
      image: {
        mime: image.mime,
        bytes: image.bytes,
        version: image.version,
        tiers: image.tierCount,
        sourceBytes: image.sourceBytes,
        saved: imageSaved,
      },
      voice: { mime: voice.mime, bytes: voice.bytes, saved: voiceSaved },
    }),
  );
} catch (error) {
  console.error("FAIL S4-media", error instanceof Error ? error.message : String(error));
  console.error("Profile kept for diagnosis:", profile);
} finally {
  try {
    ws?.send(
      JSON.stringify({
        id: 999,
        method: "Runtime.evaluate",
        params: { expression: 'window.piDesktop.invoke("pi-desktop/app/quit")' },
      }),
    );
  } catch {
    // The app may already be closing.
  }
  try {
    ws?.close();
  } catch {
    // Ignore transport close races.
  }
  await waitExit(5000);
  if (child.exitCode === null) {
    child.kill();
    await waitExit(2000);
  }
  if (child.exitCode === null && process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  }
  if (passed) rmSync(profile, { recursive: true, force: true });
}

process.exitCode = passed ? 0 : 1;
