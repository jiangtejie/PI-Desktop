/**
 * Framework-free state for the Customers contact list.
 *
 * The controller owns one read-only, bounded view of the WeChat contact page.
 * Every load goes through the typed data API: the connect edge first, then the
 * bounded contact page. A non-connected status and a failed read stay in
 * `errorCode` with their stable codes, and rows are never cleared before the
 * next page arrives: a newer query keeps the previous rows on screen while it
 * loads and keeps them when it fails, so searching never blanks the list the
 * user is reading.
 *
 * A generation counter makes every in-flight answer stale the moment a newer
 * load starts, so a slow earlier query can never overwrite a later one, and a
 * disposed controller never publishes again. `dispose` is not terminal: a
 * remount after a disposed one reuses the same controller and the page effect
 * calls `load` again (StrictMode invokes effects twice), so a load revives it.
 *
 * `query` always records the query the current load started with, so `retry`
 * repeats the last search instead of falling back to the initial empty page.
 */
import type { WechatContactSummary, WechatKeyCoverage } from "@pi-desktop/shared";
import { readWechatErrorCode } from "../wechat-api";
import type { WechatDataApi } from "../wechat-data-api";

/** Service-side contact page cap; a full page means the list may be clipped. */
export const CONTACT_PAGE_LIMIT = 500;

export type ContactsState = {
  contacts: WechatContactSummary[];
  loading: boolean;
  errorCode: string | null;
  coverage: WechatKeyCoverage | null;
  query: string;
  /** The last answer filled the service page cap, so later rows are hidden. */
  capped: boolean;
};

export type ContactsController = {
  subscribe(listener: () => void): () => void;
  getState(): ContactsState;
  load(query: string): Promise<void>;
  retry(): Promise<void>;
  dispose(): void;
};

export function createContactsController(api: WechatDataApi): ContactsController {
  let state: ContactsState = {
    contacts: [],
    loading: false,
    errorCode: null,
    coverage: null,
    query: "",
    capped: false,
  };
  let generation = 0;
  let disposed = false;
  const listeners = new Set<() => void>();
  const publish = (patch: Partial<ContactsState>) => {
    if (disposed) return;
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  };
  const load = async (query: string) => {
    // A remount after a disposed one reuses this controller; the page's effect
    // calls `load` again, so a dispose must not be terminal.
    disposed = false;
    const token = ++generation;
    // The rows and coverage of the previous answer stay until the new page
    // arrives (or fails); only the previous failure is cleared, because this
    // load owns the next outcome.
    publish({ loading: true, errorCode: null, query });
    try {
      const status = await api.ensureConnected();
      if (disposed || token !== generation) return;
      if (status.state !== "connected") {
        publish({
          loading: false,
          errorCode: status.errorCode ?? "WECHAT_NOT_CONNECTED",
        });
        return;
      }
      const page = await api.contacts({ query, limit: CONTACT_PAGE_LIMIT });
      if (disposed || token !== generation) return;
      publish({
        contacts: page.contacts,
        coverage: page.coverage ?? null,
        loading: false,
        capped: page.contacts.length >= CONTACT_PAGE_LIMIT,
      });
    } catch (error) {
      if (disposed || token !== generation) return;
      publish({
        loading: false,
        errorCode: readWechatErrorCode(error) ?? "WECHAT_CONNECTION_INVALID",
      });
    }
  };
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getState: () => state,
    load,
    retry: () => load(state.query),
    dispose() {
      disposed = true;
      generation += 1;
      listeners.clear();
    },
  };
}
