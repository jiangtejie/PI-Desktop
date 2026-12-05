import { useEffect, useMemo, useSyncExternalStore } from "react";
import { wechatApi } from "./wechat-api";
import {
  createWechatConnectionFlow,
  type WechatConnectionFlow,
  type WechatConnectionFlowState,
} from "./wechat-connection-flow";

/**
 * One connection workflow for the surfaces that offer it.
 *
 * Settings -> WeChat and the Conversations onboarding render the same card over
 * the same flow, so the create/subscribe/unmount-release wiring lives here: the
 * flow is created once per mount, `load` reads the stored snapshot without
 * starting the data service (the boot surface must not spawn it), and leaving
 * the surface releases a connect or a staged selection this flow started
 * before dropping any late answer.
 */
export function useWechatConnectionFlow(): {
  flow: WechatConnectionFlow;
  state: WechatConnectionFlowState;
} {
  const flow = useMemo(() => createWechatConnectionFlow(wechatApi), []);
  const state = useSyncExternalStore(flow.subscribe, flow.getState, flow.getState);
  useEffect(() => {
    void flow.load();
    return () => {
      // Leaving the surface while a candidate verifies or a selection is
      // staged must not leave it behind; the release is best-effort and never
      // blocks unmount, and dispose drops any late answer.
      flow.discardStaged();
      flow.dispose();
    };
  }, [flow]);
  return { flow, state };
}
