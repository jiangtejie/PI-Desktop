/**
 * Windows KeyProviderHostV1 adapter.
 *
 * The process-memory foundation is adapted from the MIT `wdecode` project
 * (jiangtejie/wx-decode, src/configCipher.ts). This adapter only exposes the
 * read-only capabilities in the KeyProviderV1 contract: process listing,
 * committed-region enumeration, bounded ReadProcessMemory, and scoped account
 * file reads. It never writes memory, injects code, installs hooks, or makes
 * network requests.
 */
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const PROCESS_VM_READ = 0x0010;
const PROCESS_QUERY_INFORMATION = 0x0400;
const MAX_USER_ADDRESS = 0x0000800000000000;
const MEM_COMMIT = 0x1000;
const READABLE_PROTECT = new Set([0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80]);
const PROCESS_NAMES = new Set(["weixin.exe", "wechat.exe"]);

function hostError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function parseTasklistCsv(output) {
  const processes = new Map();
  for (const line of String(output).split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('"')) continue;
    const columns = trimmed.slice(1).split('","');
    const name = String(columns[0] ?? "").replace(/"$/, "");
    const pid = Number(String(columns[1] ?? "").replace(/[^0-9]/g, ""));
    if (!name || !pid) continue;
    const memory = Number(String(columns[4] ?? "").replace(/[^0-9]/g, "")) || 0;
    processes.set(pid, { pid, name, memoryBytes: memory });
  }
  return [...processes.values()].sort(
    (left, right) => right.memoryBytes - left.memoryBytes,
  );
}

function loadKernel32() {
  if (process.platform !== "win32") return null;
  const koffi = require("koffi");
  const kernel32 = koffi.load("kernel32.dll");
  const MBI = koffi.struct("PI_KEY_PROVIDER_MEMORY_BASIC_INFORMATION", {
    BaseAddress: "uint64",
    AllocationBase: "uint64",
    AllocationProtect: "uint32",
    _pad1: "uint32",
    RegionSize: "uint64",
    State: "uint32",
    Protect: "uint32",
    Type: "uint32",
    _pad2: "uint32",
  });
  return {
    koffi,
    MBI,
    mbiSize: koffi.sizeof(MBI),
    OpenProcess: kernel32.func("void *OpenProcess(uint32_t, int, uint32_t)"),
    CloseHandle: kernel32.func("int CloseHandle(void *)"),
    ReadProcessMemory: kernel32.func(
      "int ReadProcessMemory(void *, uint64_t, void *, size_t, size_t *)",
    ),
    VirtualQueryEx: kernel32.func(
      "size_t VirtualQueryEx(void *, uint64_t, void *, size_t)",
    ),
  };
}

function globToRegExp(pattern) {
  const source = String(pattern)
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    .replace(/\\\*/g, ".*")
    .replace(/\\\?/g, ".");
  return new RegExp(`^${source}$`, "i");
}

function isInside(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

function walkFiles(root, directory, output, limit = 5000) {
  if (output.length >= limit) return;
  let entries;
  try {
    entries = fs.readdirSync(directory, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (output.length >= limit) return;
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      walkFiles(root, full, output, limit);
    } else if (entry.isFile()) {
      output.push(path.relative(root, full).replace(/\\/g, "/"));
    }
  }
}

function createKeyProviderHost({ accountDir, reportProgress } = {}) {
  if (process.platform !== "win32") {
    throw hostError("KEY_PROVIDER_UNSUPPORTED", "WeChat key providers require Windows");
  }
  if (typeof accountDir !== "string" || accountDir.trim().length === 0) {
    throw hostError("KEY_PROVIDER_ACQUIRE_FAILED", "WeChat account directory is required");
  }
  const root = path.resolve(accountDir);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    throw hostError("KEY_PROVIDER_ACQUIRE_FAILED", "WeChat account directory is missing");
  }
  let kernel32;
  try {
    kernel32 = loadKernel32();
  } catch {
    throw hostError("KEY_PROVIDER_UNSUPPORTED", "kernel32 could not be loaded");
  }
  if (!kernel32) {
    throw hostError("KEY_PROVIDER_UNSUPPORTED", "kernel32 is unavailable");
  }
  const handles = new Map();

  function handleFor(pid) {
    const cached = handles.get(pid);
    if (cached) return cached;
    const handle = kernel32.OpenProcess(
      PROCESS_VM_READ | PROCESS_QUERY_INFORMATION,
      0,
      pid,
    );
    if (!handle) {
      throw hostError("KEY_PROVIDER_ACQUIRE_FAILED", `cannot open WeChat process ${pid}`);
    }
    handles.set(pid, handle);
    return handle;
  }

  function close() {
    for (const handle of handles.values()) {
      try {
        kernel32.CloseHandle(handle);
      } catch {
        // Best-effort close on process exit.
      }
    }
    handles.clear();
  }

  return {
    async listProcesses(names) {
      const requested = (Array.isArray(names) ? names : [])
        .filter((name) => PROCESS_NAMES.has(String(name).toLowerCase()))
        .map(String);
      const found = new Map();
      for (const image of requested) {
        let output = "";
        try {
          output = execFileSync(
            "tasklist",
            ["/FI", `IMAGENAME eq ${image}`, "/FO", "CSV", "/NH"],
            { encoding: "utf8", windowsHide: true, timeout: 10_000 },
          );
        } catch {
          continue;
        }
        for (const process of parseTasklistCsv(output)) {
          found.set(process.pid, process);
        }
      }
      return [...found.values()].sort(
        (left, right) => right.memoryBytes - left.memoryBytes,
      );
    },

    async listReadableRegions(pid) {
      const handle = handleFor(pid);
      const regions = [];
      const mbi = Buffer.alloc(kernel32.mbiSize);
      let address = 0;
      while (address < MAX_USER_ADDRESS) {
        const found = kernel32.VirtualQueryEx(
          handle,
          address,
          mbi,
          mbi.length,
        );
        if (!found) break;
        const decoded = kernel32.koffi.decode(mbi, kernel32.MBI);
        const base = Number(decoded.BaseAddress);
        const size = Number(decoded.RegionSize);
        if (
          decoded.State === MEM_COMMIT &&
          READABLE_PROTECT.has(decoded.Protect) &&
          Number.isSafeInteger(base) &&
          Number.isSafeInteger(size) &&
          size > 0 &&
          base + size <= MAX_USER_ADDRESS
        ) {
          regions.push({ baseAddress: base, size, protection: "read-only" });
        }
        const next = base + size;
        if (!(next > address)) break;
        address = next;
      }
      return regions;
    },

    async readProcessMemory(pid, address, length, signal) {
      if (signal?.aborted) throw hostError("KEY_PROVIDER_CANCELLED", "cancelled");
      if (!Number.isSafeInteger(address) || !Number.isSafeInteger(length)) {
        return new Uint8Array(0);
      }
      if (address < 0 || length <= 0 || address + length > MAX_USER_ADDRESS) {
        return new Uint8Array(0);
      }
      const handle = handleFor(pid);
      const buffer = Buffer.allocUnsafe(length);
      const readBytes = Buffer.alloc(8);
      let ok = false;
      try {
        ok = Boolean(
          kernel32.ReadProcessMemory(handle, address, buffer, length, readBytes),
        );
      } catch {
        return new Uint8Array(0);
      }
      if (!ok) return new Uint8Array(0);
      const count = Number(readBytes.readBigUInt64LE(0));
      return count > 0 ? buffer.subarray(0, Math.min(count, length)) : new Uint8Array(0);
    },

    async listAccountFiles(pattern) {
      const files = [];
      walkFiles(root, root, files);
      const matcher = globToRegExp(pattern);
      return files
        .filter((relative) => matcher.test(relative) || matcher.test(path.basename(relative)))
        .filter((relative) => {
          try {
            const resolved = fs.realpathSync(path.join(root, relative));
            return isInside(fs.realpathSync(root), resolved);
          } catch {
            return false;
          }
        });
    },

    async readAccountFile(relativePath, maxBytes) {
      if (typeof relativePath !== "string" || relativePath.length === 0) {
        throw hostError("KEY_PROVIDER_ACQUIRE_FAILED", "account file path is required");
      }
      if (path.isAbsolute(relativePath) || relativePath.split(/[\\/]/).includes("..")) {
        throw hostError("KEY_PROVIDER_ACQUIRE_FAILED", "account file path is outside the account");
      }
      const resolved = fs.realpathSync(path.join(root, relativePath));
      if (!isInside(fs.realpathSync(root), resolved)) {
        throw hostError("KEY_PROVIDER_ACQUIRE_FAILED", "account file path is outside the account");
      }
      if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
        throw hostError("KEY_PROVIDER_ACQUIRE_FAILED", "account file size cap is required");
      }
      const stat = fs.statSync(resolved);
      if (!stat.isFile() || stat.size > maxBytes) {
        throw hostError("KEY_PROVIDER_ACQUIRE_FAILED", "account file is too large");
      }
      return new Uint8Array(fs.readFileSync(resolved));
    },

    reportProgress(message) {
      reportProgress?.(String(message));
    },

    dispose: close,
  };
}

module.exports = {
  createKeyProviderHost,
  parseTasklistCsv,
};
