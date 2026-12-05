#!/usr/bin/env node
/**
 * Stage the WeChat data service into apps/desktop/resources/wechat-data.
 *
 * electron-builder copies that directory as extraResources. The service runs
 * outside app.asar, so it needs the service sources, the vendored reader, and
 * a self-contained node_modules tree. pnpm's default virtual-store layout is
 * not shipped; deploy with the hoisted linker and copy only the top-level
 * packages into the staged tree.
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const serviceRoot = path.join(repoRoot, "packages/wechat-data");
const target = path.join(repoRoot, "apps/desktop/resources/wechat-data");
const targetTmp = `${target}.tmp`;

const requiredDependencies = [
  "better-sqlite3-multiple-ciphers",
  "exceljs",
  "fzstd",
  "koffi",
  "semver",
  "silk-wasm",
];

function runPnpm(args) {
  const execPath = process.env.npm_execpath;
  const usesPnpmCli = Boolean(execPath && /\.c?js$/i.test(execPath));
  const command = usesPnpmCli
    ? process.execPath
    : process.platform === "win32"
      ? "pnpm.cmd"
      : "pnpm";
  const finalArgs = usesPnpmCli ? [execPath, ...args] : args;
  const result = spawnSync(command, finalArgs, {
    cwd: repoRoot,
    stdio: "inherit",
    shell: !usesPnpmCli && process.platform === "win32",
    env: process.env,
  });
  if (result.status !== 0) {
    throw new Error(`pnpm ${args.join(" ")} failed with status ${result.status}`);
  }
}

function copyRuntimeSources(stageRoot) {
  const sourceDir = path.join(serviceRoot, "src");
  for (const entry of readdirSync(sourceDir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".cjs")) continue;
    const source = path.join(entry.parentPath, entry.name);
    const relative = path.relative(sourceDir, source);
    const destination = path.join(stageRoot, "src", relative);
    mkdirSync(path.dirname(destination), { recursive: true });
    cpSync(source, destination);
  }
  cpSync(path.join(serviceRoot, "vendor"), path.join(stageRoot, "vendor"), {
    recursive: true,
  });
  cpSync(path.join(serviceRoot, "package.json"), path.join(stageRoot, "package.json"));
}

function copyDeployedDependencies(stageRoot, deployRoot) {
  const deployedModules = path.join(deployRoot, "node_modules");
  const stageVendor = path.join(stageRoot, "vendor");
  mkdirSync(stageVendor, { recursive: true });
  for (const entry of readdirSync(deployedModules, { withFileTypes: true })) {
    // `.pnpm` is only the deploy's internal store; the hoisted top-level tree
    // is self-contained. electron-builder filters nested node_modules from
    // extraResources, so the vendor directory is the shipped dependency root.
    if (entry.name.startsWith(".") || entry.name === "@types") continue;
    cpSync(
      path.join(deployedModules, entry.name),
      path.join(stageVendor, entry.name),
      { recursive: true, dereference: true },
    );
  }
}

function requireFile(stageRoot, relativePath) {
  const file = path.join(stageRoot, relativePath);
  if (!existsSync(file)) {
    throw new Error(`staged service is missing ${relativePath}`);
  }
}

function requireDependency(stageRoot, dependency) {
  const packageJson = path.join(stageRoot, "vendor", dependency, "package.json");
  if (!existsSync(packageJson)) {
    throw new Error(`staged service is missing dependency ${dependency}`);
  }
}

function validateNativeAssets(stageRoot) {
  const koffiNative = existsSync(path.join(stageRoot, "vendor/koffi/build"))
    && readdirSync(path.join(stageRoot, "vendor/koffi/build/koffi"), {
      recursive: true,
    }).some((file) => typeof file === "string" && file.endsWith(".node"));
  if (!koffiNative) {
    throw new Error("staged service is missing koffi native assets");
  }
  const sqlitePrebuilds = path.join(
    stageRoot,
    "vendor/better-sqlite3-multiple-ciphers/prebuilds",
  );
  if (!existsSync(sqlitePrebuilds)
    || !readdirSync(sqlitePrebuilds).some((file) => file.endsWith(".node"))) {
    throw new Error("staged service is missing better-sqlite3-multiple-ciphers prebuilds");
  }
}

function validateStaging(stageRoot) {
  for (const relativePath of [
    "src/service.cjs",
    "src/handler.cjs",
    "src/real.cjs",
    "src/key-provider-acquire.cjs",
    "src/key-providers/config-cipher.cjs",
    "vendor/wx-decode/dist/dbKeys.js",
  ]) {
    requireFile(stageRoot, relativePath);
  }
  for (const dependency of requiredDependencies) {
    requireDependency(stageRoot, dependency);
  }
  validateNativeAssets(stageRoot);
}

function smokeLoad(stageRoot) {
  const source = `
    process.parentPort = { on() {} };
    const path = require("node:path");
    const root = process.argv[1];
    for (const file of [
      "src/service.cjs",
      "src/handler.cjs",
      "src/real.cjs",
      "src/key-provider-acquire.cjs",
      "src/key-providers/config-cipher.cjs",
    ]) require(path.join(root, file));
    for (const dependency of ${JSON.stringify(requiredDependencies)}) {
      require(path.join(root, "vendor", dependency));
    }
  `;
  const smokeEnv = { ...process.env };
  delete smokeEnv.NODE_PATH;
  const result = spawnSync(process.execPath, ["-e", source, stageRoot], {
    stdio: "inherit",
    env: smokeEnv,
  });
  if (result.status !== 0) {
    throw new Error(`staged service failed to load (status ${result.status})`);
  }
}

const deployRoot = mkdtempSync(path.join(tmpdir(), "pi-wechat-data-"));
try {
  runPnpm([
    "--filter",
    "@pi-desktop/wechat-data",
    "deploy",
    "--prod",
    "--legacy",
    // The workspace patches pi packages that are not dependencies of this
    // package; deploy otherwise fails with ERR_PNPM_UNUSED_PATCH.
    "--config.patchedDependencies={}",
    "--config.nodeLinker=hoisted",
    deployRoot,
  ]);

  rmSync(targetTmp, { recursive: true, force: true });
  mkdirSync(targetTmp, { recursive: true });
  copyRuntimeSources(targetTmp);
  copyDeployedDependencies(targetTmp, deployRoot);
  validateStaging(targetTmp);
  smokeLoad(targetTmp);

  rmSync(target, { recursive: true, force: true });
  renameSync(targetTmp, target);
  console.log(`Staged WeChat data service at ${target}`);
} catch (error) {
  rmSync(targetTmp, { recursive: true, force: true });
  throw error;
} finally {
  rmSync(deployRoot, { recursive: true, force: true });
}
