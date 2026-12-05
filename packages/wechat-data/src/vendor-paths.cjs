const { existsSync } = require("node:fs");
const path = require("node:path");
const Module = require("node:module");

/**
 * electron-builder filters nested node_modules from extraResources, so the
 * packaged dependencies live in `../vendor`. Electron's utility process does
 * not apply NODE_PATH on its own; initialize the CJS global paths explicitly
 * before the handler and reader modules are required.
 */
function enableStagedVendor() {
  const vendor = path.join(__dirname, "..", "vendor");
  if (!existsSync(path.join(vendor, "better-sqlite3-multiple-ciphers", "package.json"))) {
    return;
  }
  process.env.NODE_PATH = vendor;
  Module._initPaths();
}

module.exports = { enableStagedVendor };
