import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * P0 S9 staging: copy the fixture service and its flat native-module install
 * into the app resources that electron-builder packages as `wechat-data`.
 * The generated directory is ignored by git.
 */

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const spikeRoot = path.resolve(scriptDir, "../..");
const serviceDir = path.join(spikeRoot, "packages/wechat-data");
const harnessNodeModules = path.join(scriptDir, "node_modules");
const target = path.join(spikeRoot, "apps/desktop/resources/wechat-data");

if (!existsSync(path.join(harnessNodeModules, "better-sqlite3-multiple-ciphers/package.json"))) {
  throw new Error(
    "S2 harness node_modules is missing; run npm install in spikes/wechat-data-service first.",
  );
}

rmSync(target, { recursive: true, force: true });
mkdirSync(path.join(target, "src"), { recursive: true });
for (const file of ["service.cjs", "scope.cjs"]) {
  cpSync(path.join(serviceDir, "src", file), path.join(target, "src", file));
}
cpSync(path.join(serviceDir, "package.json"), path.join(target, "package.json"));
mkdirSync(path.join(target, "vendor"), { recursive: true });
cpSync(
  path.join(harnessNodeModules, "better-sqlite3-multiple-ciphers"),
  path.join(target, "vendor/better-sqlite3-multiple-ciphers"),
  { recursive: true, dereference: true },
);

const prebuild = path.join(
  target,
  "vendor/better-sqlite3-multiple-ciphers/prebuilds/win32-x64.node",
);
if (!existsSync(prebuild)) {
  throw new Error("Windows prebuild was not staged");
}

console.log(`staged ${target}`);
