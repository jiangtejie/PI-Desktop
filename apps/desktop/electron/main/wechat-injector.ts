import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/**
 * The PowerShell injector's single JSON verdict.
 *
 * `phase` names where it stopped (window/search/target/header/paste/sent), so
 * the send service can decide whether a retry is safe: only phases before the
 * body was pasted may be retried once.
 */
export type InjectorResult = {
  ok: boolean;
  phase: string;
  header?: string;
  error?: string;
};

export type InjectorRun = (input: { target: string; text: string }) => Promise<InjectorResult>;

const INJECTOR_TIMEOUT_MS = 30_000;

/**
 * Runs the clean-room PowerShell injector and parses its last JSON line.
 *
 * The script only exits successfully after it verified the conversation
 * header; the Node side treats any malformed output as a failed run at the
 * `process` phase, which is retryable only by the service's pre-paste rule.
 */
export function createWechatInjector(scriptPath: string): InjectorRun {
  return async ({ target, text }) => {
    let stdout: string;
    try {
      const result = await execFileAsync(
        "powershell.exe",
        [
          "-NoProfile",
          "-ExecutionPolicy",
          "Bypass",
          "-File",
          scriptPath,
          "-Target",
          target,
          "-Text",
          text,
        ],
        {
          timeout: INJECTOR_TIMEOUT_MS,
          windowsHide: true,
          maxBuffer: 1024 * 1024,
          encoding: "utf8",
        },
      );
      stdout = result.stdout;
    } catch (error) {
      const captured =
        typeof error === "object" && error !== null && "stdout" in error
          ? String((error as { stdout?: unknown }).stdout ?? "")
          : "";
      stdout = captured;
    }
    const line = stdout
      .trim()
      .split(/\r?\n/)
      .filter((entry) => entry.trim().length > 0)
      .at(-1);
    if (!line) return { ok: false, phase: "process", error: "no_injector_output" };
    try {
      const parsed = JSON.parse(line) as Record<string, unknown>;
      return {
        ok: parsed.ok === true,
        phase: typeof parsed.phase === "string" ? parsed.phase : "unknown",
        header: typeof parsed.header === "string" ? parsed.header : undefined,
        error: typeof parsed.error === "string" ? parsed.error : undefined,
      };
    } catch {
      return { ok: false, phase: "process", error: "invalid_injector_output" };
    }
  };
}
