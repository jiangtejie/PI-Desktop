/**
 * React binding for the Customers contacts controller.
 *
 * One controller per data API instance; `useSyncExternalStore` reads its
 * snapshot, the mount effect starts the initial empty-query load once, and
 * leaving the surface disposes the controller so a late answer cannot reach an
 * unmounted page. StrictMode runs the effect twice (mount, cleanup, mount):
 * the controller's load revives a disposed one, so the second load's answer is
 * the one that lands, and `search` is the same load alias the surface calls for
 * every query.
 */
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { wechatDataApi, type WechatDataApi } from "../wechat-data-api";
import {
  createContactsController,
  type ContactsState,
} from "./contacts-controller";

export function useWechatContacts(api: WechatDataApi = wechatDataApi): {
  state: ContactsState;
  search: (query: string) => Promise<void>;
  retry: () => Promise<void>;
} {
  const controller = useMemo(() => createContactsController(api), [api]);
  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getState,
    controller.getState,
  );
  useEffect(() => {
    void controller.load("");
    return () => controller.dispose();
  }, [controller]);
  return {
    state,
    search: controller.load,
    retry: controller.retry,
  };
}
