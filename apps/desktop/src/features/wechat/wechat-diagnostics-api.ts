import { IPC, type WechatDataDiagnostics } from "@pi-desktop/shared";
import { invokeWechat } from "./wechat-api";

/**
 * Admin self-check data diagnostics. Main strips the data root and returns
 * capability booleans only; a missing service answers "not verified".
 */
export function readWechatDataDiagnostics(): Promise<WechatDataDiagnostics> {
  return invokeWechat<WechatDataDiagnostics>(IPC.invoke.wechatDiagnostics);
}
