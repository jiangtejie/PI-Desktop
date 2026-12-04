const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

process.parentPort.on("message", (event) => {
  const message = event && event.data !== undefined ? event.data : event;
  if (!message || message.type !== "run") return;

  const dbPath = path.join(os.tmpdir(), `pi-wechat-spike-${process.pid}.db`);

  try {
    const Database = require("better-sqlite3-multiple-ciphers");
    const pkg = require("better-sqlite3-multiple-ciphers/package.json");
    const db = new Database(dbPath);
    db.exec("CREATE TABLE probe (id INTEGER PRIMARY KEY, name TEXT NOT NULL)");
    db.prepare("INSERT INTO probe (name) VALUES (?)").run("wechat-spike");
    const row = db.prepare("SELECT id, name FROM probe ORDER BY id DESC LIMIT 1").get();
    const sqlite = db.prepare("SELECT sqlite_version() AS version").get();
    db.close();
    fs.rmSync(dbPath, { force: true });

    process.parentPort.postMessage({
      ok: true,
      moduleVersion: pkg.version,
      sqliteVersion: sqlite.version,
      row,
      electron: process.versions.electron,
      node: process.versions.node,
      modules: process.versions.modules,
      pid: process.pid,
      parentPid: process.ppid,
    });
  } catch (error) {
    fs.rmSync(dbPath, { force: true });
    process.parentPort.postMessage({
      ok: false,
      error: String((error && error.stack) || error),
      electron: process.versions.electron,
      node: process.versions.node,
      modules: process.versions.modules,
    });
  }
});
