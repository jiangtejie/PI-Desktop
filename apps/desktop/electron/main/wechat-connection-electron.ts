import { app, type BrowserWindow, type MessageBoxOptions, type OpenDialogOptions, dialog } from "electron";
import { catalogs, resolveLocale } from "@pi-desktop/i18n";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { HostProcess } from "./host-process";
import {
  createWechatConnectionController,
  wechatConsentApproved,
  wechatConsentDialogOptions,
  wechatDialogLabels,
  wechatOpenDialogOptions,
  type WechatConnectionController,
} from "./wechat-connection";
import { wechatImageKeysDerive, wechatKeysAcquire, wechatServiceSupervisor } from "./wechat-service";
import { readDerivedImageKeys } from "./wechat-connection-contract";
import { discoverWechatRoots } from "./wechat-data-roots";
import { readWdecodeImageKeys } from "./wechat-wdecode-helper";

/**
 * Electron wiring for the WeChat connection controller.
 *
 * The controller stays dependency-injected and testable; this module owns the
 * three real edges: the native dialogs parented to the main window, the
 * filesystem read of the user-picked file, and the host RPC call. The service
 * supervisor is the exported instance — there is no second singleton. Dialog
 * copy resolves from the shipped catalogs on every open, so the native
 * consent/picker dialogs follow the app language like the Settings page.
 */
export function createElectronWechatConnectionController(deps: {
  getMainWindow: () => BrowserWindow | null;
  getHost: () => Pick<HostProcess, "call"> | null;
  getLocale: () => string;
}): WechatConnectionController {
  const parentWindow = (): BrowserWindow | null => {
    const window = deps.getMainWindow();
    return window && !window.isDestroyed() ? window : null;
  };

  return createWechatConnectionController({
    platform: process.platform,
    dialogLabels: () => wechatDialogLabels(catalogs[resolveLocale(deps.getLocale())]),
    showOpenDialog: async (options) => {
      const electronOptions: OpenDialogOptions = wechatOpenDialogOptions(options);
      const window = parentWindow();
      const result = window
        ? await dialog.showOpenDialog(window, electronOptions)
        : await dialog.showOpenDialog(electronOptions);
      return { canceled: result.canceled, filePaths: result.filePaths };
    },
    showConsent: async (request) => {
      const options: MessageBoxOptions = wechatConsentDialogOptions(request);
      const window = parentWindow();
      const result = window
        ? await dialog.showMessageBox(window, options)
        : await dialog.showMessageBox(options);
      return wechatConsentApproved(result.response);
    },
    showAcquireConsent: async (request) => {
      const options: MessageBoxOptions = wechatConsentDialogOptions(request);
      const window = parentWindow();
      const result = window
        ? await dialog.showMessageBox(window, options)
        : await dialog.showMessageBox(options);
      return wechatConsentApproved(result.response);
    },
    listRoots: () => discoverWechatRoots(app.getPath("documents")),
    acquireKeys: (params) => wechatKeysAcquire(params),
    // Built-in offline derivation first (kvcomm file names + template
    // verification); the optional local helper stays as a fallback for
    // accounts whose uin cannot be found.
    acquireImageKeys: async ({ accountDir }) => {
      try {
        const derived = readDerivedImageKeys(
          await wechatImageKeysDerive({
            accountDir,
            kvcommRoot: join(app.getPath("appData"), "Tencent", "xwechat"),
          }),
        );
        if (derived) return derived;
      } catch {
        // A failed derivation must not discard verified database keys.
      }
      return readWdecodeImageKeys(accountDir);
    },
    readFile: async (path, maxBytes) => {
      const info = await stat(path);
      if (info.size > maxBytes) {
        throw Object.assign(new Error("the selected file is too large"), {
          errorCode: "WECHAT_CONNECTION_INVALID",
        });
      }
      return readFile(path, "utf8");
    },
    hostCall: (method, params) => {
      const host = deps.getHost();
      if (!host) {
        return Promise.reject(
          Object.assign(new Error("PI host service is unavailable"), {
            errorCode: "WECHAT_CONNECTION_INVALID",
          }),
        );
      }
      return host.call(method, params);
    },
    supervisor: wechatServiceSupervisor,
  });
}
