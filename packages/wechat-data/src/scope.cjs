const fs = require("node:fs");
const path = require("node:path");

const MAX_READ_BYTES = 64 * 1024;

function scopeError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function resolveRoot(root) {
  if (typeof root !== "string" || root.trim() === "") {
    throw scopeError("WECHAT_PERMISSION_DENIED", "no WeChat data root selected");
  }
  let resolved;
  try {
    resolved = fs.realpathSync(path.resolve(root));
  } catch {
    throw scopeError("WECHAT_PERMISSION_DENIED", "selected root is unavailable");
  }
  let stat;
  try {
    stat = fs.statSync(resolved);
  } catch {
    throw scopeError("WECHAT_PERMISSION_DENIED", "selected root is unavailable");
  }
  if (!stat.isDirectory()) {
    throw scopeError("WECHAT_PERMISSION_DENIED", "selected root is not a directory");
  }
  return resolved;
}

function resolveInRoot(root, requested) {
  const rootPath = resolveRoot(root);
  if (typeof requested !== "string" || requested.trim() === "") {
    throw scopeError("INVALID_ARGUMENT", "path is required");
  }
  if (path.isAbsolute(requested)) {
    throw scopeError("WECHAT_PERMISSION_DENIED", "absolute paths are not allowed");
  }

  const candidate = path.resolve(rootPath, requested);
  const lexical = path.relative(rootPath, candidate);
  if (lexical === "" || lexical.startsWith("..") || path.isAbsolute(lexical)) {
    throw scopeError("WECHAT_PERMISSION_DENIED", "path escapes the selected root");
  }

  let real;
  try {
    real = fs.realpathSync(candidate);
  } catch {
    throw scopeError("WECHAT_FILE_NOT_FOUND", "file not found");
  }
  const realRelative = path.relative(rootPath, real);
  if (realRelative === "" || realRelative.startsWith("..") || path.isAbsolute(realRelative)) {
    throw scopeError("WECHAT_PERMISSION_DENIED", "path escapes the selected root");
  }

  let stat;
  try {
    stat = fs.statSync(real);
  } catch {
    throw scopeError("WECHAT_FILE_NOT_FOUND", "file not found");
  }
  if (!stat.isFile()) {
    throw scopeError("WECHAT_FILE_NOT_FOUND", "path is not a file");
  }
  if (stat.size > MAX_READ_BYTES) {
    throw scopeError("WECHAT_FILE_TOO_LARGE", "file exceeds the read limit");
  }
  return { path: real, size: stat.size };
}

function readFileInRoot(root, requested, encoding = "utf8") {
  const resolved = resolveInRoot(root, requested);
  return {
    ...resolved,
    content: fs.readFileSync(resolved.path, encoding),
  };
}

module.exports = { MAX_READ_BYTES, resolveRoot, resolveInRoot, readFileInRoot };
