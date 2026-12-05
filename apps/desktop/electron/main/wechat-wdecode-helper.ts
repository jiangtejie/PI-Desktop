import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { WechatImageKeys } from "./wechat-connection-contract";
import { minimalChildEnv } from "./child-process-env";

const execFileAsync = promisify(execFile);
const HELPER_TIMEOUT_MS = 180_000;
const HELPER_MAX_BUFFER = 4 * 1024 * 1024;

/**
 * Optional local image-key helper.
 *
 * The product does not ship the third-party Windows image-key DLL. A user can
 * explicitly point `PI_WECHAT_WDECODE_CLI` at a local `wdecode` CLI; Main then
 * runs that user-owned helper after the database-key scan and stages only the
 * image keys it returns. No helper output is logged, and the helper receives
 * the minimal child environment plus the two Windows profile roots it needs
 * to find its own cache.
 */
export async function readWdecodeImageKeys(
  accountDir: string,
): Promise<WechatImageKeys | null> {
  const configured = process.env.PI_WECHAT_WDECODE_CLI?.trim();
  if (!configured) return null;
  const cli = path.resolve(configured);
  if (!existsSync(cli)) return null;

  const env: Record<string, string> = {
    ...minimalChildEnv(),
    ELECTRON_RUN_AS_NODE: "1",
  };
  for (const key of ["APPDATA", "LOCALAPPDATA"]) {
    const value = process.env[key];
    if (value) env[key] = value;
  }
  const cwd =
    path.basename(path.dirname(cli)).toLowerCase() === "bin"
      ? path.dirname(path.dirname(cli))
      : path.dirname(cli);

  let stdout: string;
  try {
    const result = await execFileAsync(
      process.execPath,
      [cli, "keys", accountDir, "--json"],
      {
        cwd,
        env,
        timeout: HELPER_TIMEOUT_MS,
        maxBuffer: HELPER_MAX_BUFFER,
        windowsHide: true,
      },
    );
    stdout = result.stdout;
  } catch {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout.trim());
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const image = (parsed as { image?: unknown }).image;
  if (!image || typeof image !== "object") return null;
  const xorKey = (image as { xorKey?: unknown }).xorKey;
  const aesKey = (image as { aesKey?: unknown }).aesKey;
  if (
    typeof xorKey !== "number" ||
    !Number.isInteger(xorKey) ||
    xorKey < 0 ||
    xorKey > 255 ||
    typeof aesKey !== "string" ||
    aesKey.length !== 16
  ) {
    return null;
  }
  return { xorKey, aesKey };
}
