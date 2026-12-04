const { app, utilityProcess } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

const servicePath = path.join(__dirname, "service.cjs");
const resultPath = path.join(__dirname, "result.json");

function finish(result) {
  fs.writeFileSync(resultPath, `${JSON.stringify(result, null, 2)}\n`);
  console.log(`SPIKE_RESULT ${JSON.stringify(result)}`);
  app.exit(result.ok ? 0 : 1);
}

app.whenReady().then(() => {
  const child = utilityProcess.fork(servicePath, [], { stdio: "pipe" });
  let settled = false;

  const timer = setTimeout(() => {
    if (settled) return;
    settled = true;
    child.kill();
    finish({ ok: false, error: "timeout after 30s" });
  }, 30000);

  child.on("message", (message) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    finish(message);
  });

  child.on("exit", (code) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    finish({ ok: false, error: `service exited with code ${code}` });
  });

  child.postMessage({ type: "run" });
});
