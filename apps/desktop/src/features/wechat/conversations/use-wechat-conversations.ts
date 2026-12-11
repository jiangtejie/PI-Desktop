/**
 * React binding for the Conversations controller.
 *
 * One controller per data API instance; `useSyncExternalStore` reads its
 * snapshot, the mount effect starts the first load once, and leaving the
 * surface disposes the controller so a late answer cannot reach an unmounted
 * page. `search` and `loadOlder` are stable controller methods, so typing a
 * query or growing the thread window never recreates the controller or
 * restarts the load.
 *
 * While mounted, a background poll silently re-reads the list and the open
 * thread every `AUTO_REFRESH_MS`; it pauses while the window is hidden and
 * fires once immediately when the window becomes visible again, so returning
 * to the console never shows a stale page.
 */
import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { WechatMessageSearchHit } from "@pi-desktop/shared";
import { wechatDataApi, type WechatDataApi } from "../wechat-data-api";
import {
  AUTO_REFRESH_MS,
  createConversationsController,
  type ConversationsSessionRef,
  type ConversationsState,
} from "./conversations-controller";

export function useWechatConversations(api: WechatDataApi = wechatDataApi): {
  state: ConversationsState;
  selectSession: (
    sessionId: string,
    summary?: ConversationsSessionRef,
  ) => Promise<void>;
  selectMessageHit: (hit: WechatMessageSearchHit) => Promise<void>;
  clearMessageFocus: () => Promise<void>;
  search: (query: string) => Promise<void>;
  refresh: () => Promise<void>;
  loadOlder: () => Promise<void>;
  setSendInFlight: (sessionId: string, inFlight: boolean) => void;
  refreshAfterSend: (sessionId: string) => Promise<void>;
} {
  const controller = useMemo(() => createConversationsController(api), [api]);
  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getState,
    controller.getState,
  );
  useEffect(() => {
    void controller.load();
    const handle = window.setInterval(() => {
      if (document.visibilityState === "hidden") return;
      void controller.refreshQuiet();
    }, AUTO_REFRESH_MS);
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") void controller.refreshQuiet();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.clearInterval(handle);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      controller.dispose();
    };
  }, [controller]);
  return {
    state,
    selectSession: controller.selectSession,
    selectMessageHit: controller.selectMessageHit,
    clearMessageFocus: controller.clearMessageFocus,
    search: controller.search,
    refresh: controller.refresh,
    loadOlder: controller.loadOlder,
    setSendInFlight: controller.setSendInFlight,
    refreshAfterSend: controller.refreshAfterSend,
  };
}
