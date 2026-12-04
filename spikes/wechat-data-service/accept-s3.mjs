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
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * P0 S3 service acceptance. Launches the built app with real mode, calls the
 * renderer IPC for sessions/messages, and asserts counts and shapes without
 * printing session titles or message content.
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
const accountDir = process.env.PI_S3_ACCOUNT_DIR ?? process.env.PI_SPIKE_WECHAT_ROOT;
const keysFile = process.env.PI_S3_KEYS_FILE ?? process.env.PI_SPIKE_WECHAT_KEYS_FILE;

if (!electron) throw new Error("Electron binary not found; set PI_SPIKE_ELECTRON.");
if (!hostBin) throw new Error("host-core binary not found; set PI_SPIKE_HOST_BIN.");
if (!accountDir) throw new Error("Set PI_S3_ACCOUNT_DIR to the test account directory.");
if (!keysFile) throw new Error("Set PI_S3_KEYS_FILE to the local key ring JSON.");

const port = Number(process.env.PI_SPIKE_CDP_PORT ?? 9336);
const profile = process.env.PI_SPIKE_PROFILE ?? mkdtempSync(path.join(os.tmpdir(), "pi-s3-real-"));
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
    const timer = setTimeout(() => reject(new Error("CDP evaluate timed out")), 60000);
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
  const keyStatus = await window.piDesktop.invoke("pi-desktop/wechat/keys.status");
  const sessions = await window.piDesktop.invoke("pi-desktop/wechat/sessions.list", { limit: 20 });
  const list = sessions && sessions.ok && sessions.data ? sessions.data.sessions : [];
  let messages = null;
  for (const session of list.slice(0, 10)) {
    const page = await window.piDesktop.invoke("pi-desktop/wechat/messages.list", { sessionId: session.id, limit: 20 });
    if (page && page.ok && page.data && page.data.messages.length) {
      if (!messages || page.data.messages.length > messages.data.messages.length) messages = page;
      if (messages.data.messages.length >= 20) break;
    }
  }
  return { keyStatus, sessions, messages };
})()
`);

  const keyStatus = value.keyStatus;
  assert(keyStatus?.ok === true, "S3 keys.status failed");
  assert(keyStatus.data?.mode === "real", "S3 key status is not real");
  const coverage = keyStatus.data?.coverage;
  assert(coverage && coverage.ok === true, "S3 key preflight did not pass");
  assert(coverage.matched === coverage.total, "S3 key preflight coverage is incomplete");
  assert(coverage.invalid.length === 0, "S3 key preflight has invalid keys");
  assert(coverage.partial === false, "S3 key preflight is partial");
  assert(
    coverage.required.session && coverage.required.contact && coverage.required.message,
    "S3 required database keys are missing",
  );

  const sessionList = value.sessions?.ok ? value.sessions.data?.sessions : null;
  assert(Array.isArray(sessionList) && sessionList.length > 0, "S3 sessions.list returned no sessions");
  const messageList = value.messages?.ok ? value.messages.data?.messages : null;
  assert(Array.isArray(messageList) && messageList.length > 0, "S3 messages.list returned no messages");
  assert(
    messageList.every(
      (message) =>
        typeof message.id === "string" &&
        typeof message.sessionId === "string" &&
        typeof message.sender === "string" &&
        typeof message.kind === "string" &&
        typeof message.text === "string" &&
        typeof message.createdAt === "number",
    ),
    "S3 message shape is invalid",
  );

  passed = true;
  console.log(
    "PASS S3-real",
    JSON.stringify({
      sessions: sessionList.length,
      messages: messageList.length,
      textMessages: messageList.filter((message) => message.kind === "text").length,
      kinds: [...new Set(messageList.map((message) => message.kind))],
      key: {
        layer: coverage.layer,
        matched: coverage.matched,
        total: coverage.total,
        version: keyStatus.data.keyRingVersion,
      },
    }),
  );
} catch (error) {
  console.error("FAIL S3-real", error instanceof Error ? error.message : String(error));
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
