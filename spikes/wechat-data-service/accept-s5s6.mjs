import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * P0 S5/S6 acceptance. Launches the built spike app with an isolated profile,
 * calls the fixture IPC and plugin-tool channels through the renderer, asserts
 * the results, and shuts the app down. No model and no real WeChat data.
 */

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const spikeRoot = path.resolve(scriptDir, "../..");
const primaryRoot = path.resolve(spikeRoot, "../..");
const appDir = path.join(spikeRoot, "apps/desktop");
const requireFromApp = createRequire(path.join(appDir, "package.json"));
const WebSocketImpl = globalThis.WebSocket ?? requireFromApp("ws");

const electronName = process.platform === "win32" ? "electron.exe" : "electron";
const hostName = process.platform === "win32" ? "pi-desktop-host-core.exe" : "pi-desktop-host-core";

function firstExisting(candidates) {
  return candidates.find((candidate) => candidate && existsSync(candidate)) ?? null;
}

const packagedExe = process.env.PI_SPIKE_APP_EXE ?? null;
const electron = packagedExe
  ? null
  : process.env.PI_SPIKE_ELECTRON ??
    firstExisting([
      path.join(appDir, "node_modules/electron/dist", electronName),
      path.join(primaryRoot, "apps/desktop/node_modules/electron/dist", electronName),
    ]);
const hostBin = packagedExe
  ? null
  : process.env.PI_SPIKE_HOST_BIN ??
    firstExisting([
      path.join(spikeRoot, "target/debug", hostName),
      path.join(primaryRoot, "target/debug", hostName),
    ]);

if (!packagedExe && !electron) {
  throw new Error(
    "Electron binary not found. Set PI_SPIKE_ELECTRON to the Electron 43 binary.",
  );
}
if (!packagedExe && !hostBin) {
  throw new Error(
    "host-core binary not found. Build it or set PI_SPIKE_HOST_BIN.",
  );
}

const port = Number(process.env.PI_SPIKE_CDP_PORT ?? 9333);
const profile =
  process.env.PI_SPIKE_PROFILE ?? mkdtempSync(path.join(os.tmpdir(), "pi-wechat-spike-"));
const dataDir = path.join(profile, "data");
const userDataDir = path.join(profile, "userdata");
const logPath = path.join(profile, "app.log");
mkdirSync(dataDir, { recursive: true });
mkdirSync(userDataDir, { recursive: true });

const fixtureRoot = path.join(profile, "wechat-root");
const outsideDir = path.join(profile, "outside");
mkdirSync(path.join(fixtureRoot, "sub"), { recursive: true });
mkdirSync(outsideDir, { recursive: true });
writeFileSync(path.join(fixtureRoot, "fixture.txt"), "fixture");
writeFileSync(path.join(fixtureRoot, "sub", "nested.txt"), "nested");
writeFileSync(path.join(fixtureRoot, "large.txt"), "x".repeat(64 * 1024 + 1));
const outsideFile = path.join(outsideDir, "outside.txt");
writeFileSync(outsideFile, "outside");
let symlinkCreated = false;
try {
  symlinkSync(outsideFile, path.join(fixtureRoot, "link-outside.txt"), "file");
  symlinkCreated = true;
} catch {
  // Windows without Developer Mode cannot create symlinks.
}
const fixtureRootReal = realpathSync(fixtureRoot);

const logFd = openSync(logPath, "a");
const command = packagedExe ?? electron;
const args = packagedExe
  ? [`--remote-debugging-port=${port}`, `--user-data-dir=${userDataDir}`]
  : [`--remote-debugging-port=${port}`, `--user-data-dir=${userDataDir}`, "."];
const child = spawn(command, args, {
  cwd: packagedExe ? path.dirname(packagedExe) : appDir,
  env: {
    ...process.env,
    PI_DESKTOP_DATA_DIR: dataDir,
    PI_SPIKE_WECHAT_ROOT: fixtureRoot,
    ...(packagedExe ? {} : { PI_DESKTOP_HOST_BIN: hostBin }),
  },
  stdio: ["ignore", logFd, logFd],
});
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
    const timer = setTimeout(() => reject(new Error("CDP evaluate timed out")), 45000);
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
  const sessions = await window.piDesktop.invoke("pi-desktop/wechat/sessions.list", { limit: 10 });
  const messages = await window.piDesktop.invoke("pi-desktop/wechat/messages.list", { sessionId: "group-product", limit: 10 });
  let probe = null;
  for (let i = 0; i < 80; i++) {
    probe = await window.piDesktop.invoke("pi-desktop/wechat/pluginToolProbe", { limit: 5 });
    if (probe && probe.ok && probe.data && Array.isArray(probe.data.tools) && probe.data.tools.length > 0) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  const scope = await window.piDesktop.invoke("pi-desktop/wechat/scope.status");
  const okFile = await window.piDesktop.invoke("pi-desktop/wechat/files.read", { path: "fixture.txt" });
  const nested = await window.piDesktop.invoke("pi-desktop/wechat/files.read", { path: "sub/nested.txt" });
  const traversal = await window.piDesktop.invoke("pi-desktop/wechat/files.read", { path: "../outside/outside.txt" });
  const absolute = await window.piDesktop.invoke("pi-desktop/wechat/files.read", { path: ${JSON.stringify(outsideFile)} });
  const missing = await window.piDesktop.invoke("pi-desktop/wechat/files.read", { path: "missing.txt" });
  const large = await window.piDesktop.invoke("pi-desktop/wechat/files.read", { path: "large.txt" });
  const symlink = ${symlinkCreated ? 'await window.piDesktop.invoke("pi-desktop/wechat/files.read", { path: "link-outside.txt" })' : "null"};
  return { sessions, messages, probe, s8: { scope, okFile, nested, traversal, absolute, missing, large, symlink } };
})()
`);

  assert(value.sessions?.ok === true, "S5 sessions call failed");
  const sessionRows = value.sessions.data?.sessions;
  assert(Array.isArray(sessionRows) && sessionRows.length === 3, "S5 expected 3 fixture sessions");
  assert(
    sessionRows.some((row) => row.id === "group-product"),
    "S5 missing fixture session group-product",
  );

  assert(value.messages?.ok === true, "S5 messages call failed");
  const messageRows = value.messages.data?.messages;
  assert(Array.isArray(messageRows) && messageRows.length === 3, "S5 expected 3 fixture messages");

  assert(value.probe?.ok === true, "S6 plugin probe failed");
  const tools = value.probe.data?.tools;
  const tool = Array.isArray(tools)
    ? tools.find((entry) => entry.fullName === "plugin_spike_wechat_list_sessions")
    : null;
  assert(tool, "S6 plugin tool plugin_spike_wechat_list_sessions is not registered");
  assert(
    value.probe.data?.executed?.ok === true,
    `S6 plugin tool execution failed: ${value.probe.data?.error ?? "unknown"}`,
  );
  assert(
    value.probe.data.executed.sessions?.length === 3,
    "S6 expected 3 fixture sessions from the plugin tool",
  );

  const s8 = value.s8;
  assert(s8?.scope?.ok === true, "S8 scope status failed");
  assert(s8.scope.data?.configured === true, "S8 root is not configured");
  assert(s8.scope.data?.readOnly === true, "S8 scope must be read-only");
  assert(
    realpathSync(s8.scope.data.root) === fixtureRootReal,
    "S8 scope root mismatch",
  );
  assert(
    s8.okFile?.ok === true && s8.okFile.data?.content === "fixture",
    "S8 fixture read failed",
  );
  assert(
    s8.nested?.ok === true && s8.nested.data?.content === "nested",
    "S8 nested read failed",
  );
  assert(
    s8.traversal?.ok === false && s8.traversal.error?.code === "WECHAT_PERMISSION_DENIED",
    "S8 traversal was not denied",
  );
  assert(
    s8.absolute?.ok === false && s8.absolute.error?.code === "WECHAT_PERMISSION_DENIED",
    "S8 absolute path was not denied",
  );
  assert(
    s8.missing?.ok === false && s8.missing.error?.code === "WECHAT_FILE_NOT_FOUND",
    "S8 missing file was not reported",
  );
  assert(
    s8.large?.ok === false && s8.large.error?.code === "WECHAT_FILE_TOO_LARGE",
    "S8 large file was not rejected",
  );
  if (symlinkCreated) {
    assert(
      s8.symlink?.ok === false && s8.symlink.error?.code === "WECHAT_PERMISSION_DENIED",
      "S8 symlink escape was not denied",
    );
  }

  passed = true;
  console.log(
    "PASS S5/S6/S8",
    JSON.stringify({
      sessions: sessionRows.length,
      messages: messageRows.length,
      tool: tool.fullName,
      toolSessions: value.probe.data.executed.sessions.length,
      scope: "read-only",
      symlink: symlinkCreated ? "denied" : "skipped",
      packaged: Boolean(packagedExe),
    }),
  );
} catch (error) {
  console.error("FAIL S5/S6/S8", error instanceof Error ? error.message : String(error));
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
