/**
 * React binding for the Conversations controller.
 *
 * One controller per data API instance; `useSyncExternalStore` reads its
 * snapshot, the mount effect starts the first load once, and leaving the
 * surface disposes the controller so a late answer cannot reach an unmounted
 * page. `search` and `loadOlder` are stable controller methods, so typing a
 * query or growing the thread window never recreates the controller or
 * restarts the load.
 */
import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { WechatMessageSearchHit } from "@pi-desktop/shared";
import { wechatDataApi, type WechatDataApi } from "../wechat-data-api";
import {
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
} {
  const controller = useMemo(() => createConversationsController(api), [api]);
  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getState,
    controller.getState,
  );
  useEffect(() => {
    void controller.load();
    return () => controller.dispose();
  }, [controller]);
  return {
    state,
    selectSession: controller.selectSession,
    selectMessageHit: controller.selectMessageHit,
    clearMessageFocus: controller.clearMessageFocus,
    search: controller.search,
    refresh: controller.refresh,
    loadOlder: controller.loadOlder,
  };
}
