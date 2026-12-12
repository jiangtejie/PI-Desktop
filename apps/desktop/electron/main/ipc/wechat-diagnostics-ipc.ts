import { IPC, type WechatDataDiagnostics } from "@pi-desktop/shared";
import type { BrowserWindow, IpcMainInvokeEvent } from "electron";
import type { IpcRegistrar } from "./types";

/**
 * Admin self-check data diagnostics (read-only).
 *
 * The data service's `scope.status` carries the selected root so Main can use
 * it; this channel strips it and returns capability booleans only. The
 * renderer never receives a path, message body, or key material, and a
 * missing or unconfigured service answers "not verified" (`null`) instead of
 * failing the Settings page.
 */

const EMPTY: WechatDataDiagnostics = {
  fts: null,
  mediaRoot: null,
  ffmpeg: null,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Pure projection used by the channel and its tests. */
export function dataDiagnosticsFromScopeStatus(
  value: unknown,
): WechatDataDiagnostics {
  // Main's service supervisor unwraps `{ ok, data }`; accept that shape and
  // the raw data-service envelope for tests and older call sites.
  const data =
    isRecord(value) && value.ok === true && isRecord(value.data)
      ? value.data
      : value;
  if (!isRecord(data) || data.configured !== true) return EMPTY;
  return {
    fts: typeof data.fts === "boolean" ? data.fts : null,
    mediaRoot: typeof data.mediaRoot === "boolean" ? data.mediaRoot : null,
    ffmpeg: typeof data.ffmpeg === "boolean" ? data.ffmpeg : null,
  };
}

export function registerWechatDiagnosticsIpc(options: {
  registrar: IpcRegistrar;
  getMainWindow: () => BrowserWindow | null;
  requireAdmin: () => Promise<unknown>;
  readScopeStatus: () => Promise<unknown>;
}): void {
  const { registrar, getMainWindow, requireAdmin, readScopeStatus } = options;

  const assertSender = (event: IpcMainInvokeEvent): void => {
    registrar.assertMainWindowSender(event);
    const window = getMainWindow();
    if (!window || window.isDestroyed() || event.sender !== window.webContents) {
      throw Object.assign(new Error("renderer is not the main window"), {
        errorCode: "PERMISSION_DENIED",
      });
    }
  };

  registrar.handleWithEvent(
    IPC.invoke.wechatDiagnostics,
    async (event): Promise<WechatDataDiagnostics> => {
      assertSender(event);
      await requireAdmin();
      try {
        return dataDiagnosticsFromScopeStatus(await readScopeStatus());
      } catch {
        // A stopped or restarting service is exactly what the self-check is
        // for; "not verified" is the honest answer, not a page failure.
        return EMPTY;
      }
    },
  );
}
