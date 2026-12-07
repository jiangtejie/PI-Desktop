/**
 * The Customers product page: a read-only, searchable view of the connected
 * WeChat account's contacts (D1).
 *
 * The connection gate and the directory are separated so each is testable
 * without the preload bridge: `customersSurfaceView` picks the body from one
 * connection-flow snapshot, `CustomersGateView` renders the loading frame, the
 * notice of a failed first status read, or the connect card, and
 * `CustomersView` is the presentational SSR seam for the configured page — the
 * header, the search field, the shared coverage banner, the shared failure
 * notice, and the list/empty/loading body, driven by one `ContactsState`; the
 * field text only drives the input, never the empty copy.
 *
 * `CustomersSurface` owns the connection flow exactly like Conversations and
 * re-reads it when the Settings overlay closes, because Settings -> WeChat can
 * change the account while this page stays mounted underneath. The connect
 * card does not duplicate onboarding: its one action lands on Conversations,
 * where the shared connection card lives.
 *
 * `CustomersReady` owns the contacts hook, the local query state, and the
 * 200 ms debounce for subsequent queries — the hook itself already loads the
 * initial empty query. A debounced search never clears the rows it replaces:
 * the controller keeps the previous page on screen and the view marks the
 * retained list `aria-busy`. Closing Settings reloads the current query, so a
 * reconnect or account change never leaves stale contacts behind.
 */
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { WechatContactSummary } from "@pi-desktop/shared";
import { Button, Input, Panel } from "../../../components/ui";
import { IconChevronRight } from "../../../components/icons";
import { useAppStore } from "../../../stores/app-store";
import { WechatActionErrorNotice } from "../WechatActionErrorNotice";
import { useWechatConnectionFlow } from "../use-wechat-connection-flow";
import type { WechatConnectionFlowState } from "../wechat-connection-flow";
import { WechatCoverageNotice } from "../conversations/WechatCoverageNotice";
import { useSettingsCloseRefresh } from "../conversations/use-settings-close-refresh";
import { ContactDetail, ContactListAvatar } from "./ContactDetail";
import { contactTitle } from "./contact-name";
import { CONTACT_PAGE_LIMIT, type ContactsState } from "./contacts-controller";
import { buildContactSections } from "./contact-sections";
import { useWechatContacts } from "./use-wechat-contacts";

/** How long typing settles before a query reaches the data service. */
const SEARCH_DEBOUNCE_MS = 200;

export type CustomersSurfaceView = "loading" | "connect" | "ready";

/**
 * Which body the Customers surface shows for one connection-flow snapshot.
 *
 * A pure selector so the branch is testable without the preload bridge: the
 * first status read and any refresh own the frame, an unconfigured account
 * gets the connect card, and a configured one gets the contact directory.
 */
export function customersSurfaceView(
  state: WechatConnectionFlowState,
): CustomersSurfaceView {
  if (state.status === null || state.loading) return "loading";
  return state.status.configured ? "ready" : "connect";
}

export type CustomersGateViewProps = {
  view: Exclude<CustomersSurfaceView, "ready">;
  /** Stable WeChat error code from the failed passive status read. */
  actionError: string | null;
  /** The passive status read is still running. */
  loading: boolean;
  /** The connection flow is already running another action; Retry waits. */
  busy: boolean;
  /** Opens Conversations, where the shared onboarding performs the connect. */
  onConnect: () => void;
  /** Explicit Retry re-reads the status through the lazy-start read. */
  onRetry: () => void;
};

/**
 * The Customers surface's non-directory bodies: the passive status read's
 * loading frame, the shared failure notice when that first read failed, and
 * the connect card that points at the existing onboarding instead of growing
 * a second connection flow here.
 */
export function CustomersGateView({
  view,
  actionError,
  loading,
  busy,
  onConnect,
  onRetry,
}: CustomersGateViewProps) {
  const { t } = useTranslation();
  if (view === "loading") {
    if (actionError !== null && !loading) {
      // The first status read failed: keep the stable code and Retry in
      // place instead of a loading frame that never resolves.
      return (
        <div className="customers-gate-error">
          <WechatActionErrorNotice
            actionError={actionError}
            busy={busy}
            onRetry={onRetry}
          />
        </div>
      );
    }
    return (
      <div className="private-domain-loading" role="status">
        {t("common.loading")}
      </div>
    );
  }
  return (
    <div className="customers-connect">
      <Panel className="customers-connect-card">
        <h1>{t("privateDomain.customers.connectTitle")}</h1>
        <p className="customers-connect-body">{t("privateDomain.customers.connectBody")}</p>
        <Button variant="primary" onClick={onConnect}>
          {t("privateDomain.customers.connectAction")}
        </Button>
      </Panel>
    </div>
  );
}

export type CustomersViewProps = {
  /** The search text currently in the field, not the query last loaded. */
  query: string;
  state: ContactsState;
  /** The contact whose detail is open, or null for the neutral pane. */
  selectedContact: WechatContactSummary | null;
  onSelectContact: (contactId: string) => void;
  onQueryChange: (query: string) => void;
  onRetry: () => void;
};

/**
 * The display name plus the first secondary identity parts that exist.
 *
 * The username renders raw: a `wxid_` handle, a `gh_` official id, and a
 * `...@chatroom` group id are identifiers, so a leading `@` would misread
 * them as chat handles.
 */
function contactMeta(contact: WechatContactSummary): string {
  // The title already carries the display name; the meta adds the other
  // identifiers and always keeps the username (the stable WeChat ID).
  return [contact.remark, contact.nickname, contact.username]
    .filter((part): part is string => Boolean(part))
    .filter((part) => part !== contact.displayName || part === contact.username)
    .join(" · ");
}

/**
 * The configured Customer page body. Presentational by design: every state
 * (first load, rows, no contacts, no matches, a partial key ring, a stable
 * failure) is reachable from one snapshot without the preload bridge.
 *
 * The failure renders above whatever body the snapshot has; a failed search
 * keeps the retained rows, and a failed read with no rows shows only the
 * notice — the empty directory copy is reserved for a clean, completed read.
 * The empty variant describes the query the rows belong to (`state.query`),
 * not the text still in the field, so clearing the field while a newer query
 * is pending never flashes "No contacts yet" over a search's empty result.
 * While a newer query loads, the retained rows stay in place and only the
 * list is `aria-busy`; the loading body is reserved for a load with nothing
 * to retain, and it never renders as empty copy.
 *
 * Rows are selectable now: the left pane groups group chats and official
 * accounts ahead of direct contacts under WeChat's own pinyin letter, and the
 * right pane renders the selected contact's read-only identity card with its
 * optional local avatar. The selection follows the filtered rows: when the
 * current page no longer contains the selected id, the detail pane returns to
 * its neutral prompt.
 */
export function CustomersView({
  query,
  state,
  selectedContact,
  onSelectContact,
  onQueryChange,
  onRetry,
}: CustomersViewProps) {
  const { t } = useTranslation();
  const searching = state.query.trim().length > 0;
  const sections = buildContactSections(state.contacts);
  const [collapsedSections, setCollapsedSections] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const toggleSection = (id: string) => {
    setCollapsedSections((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  return (
    <div className="customers-page">
      <section className="customers-list-pane" aria-label={t("privateDomain.customers.title")}>
        <header className="customers-header">
          <h1>{t("privateDomain.customers.title")}</h1>
          <p>{t("privateDomain.customers.subtitle")}</p>
        </header>
        <Input
          className="customers-search"
          type="search"
          value={query}
          placeholder={t("privateDomain.customers.searchPlaceholder")}
          aria-label={t("privateDomain.customers.searchLabel")}
          onChange={(event) => onQueryChange(event.target.value)}
        />
        <WechatCoverageNotice coverage={state.coverage} />
        {state.errorCode === null ? null : (
          <WechatActionErrorNotice
            actionError={state.errorCode}
            busy={state.loading}
            onRetry={onRetry}
          />
        )}
        {state.capped ? (
          <p className="customers-list-note">
            {t("privateDomain.customers.resultsCapped", { count: CONTACT_PAGE_LIMIT })}
          </p>
        ) : null}
        {state.contacts.length > 0 ? (
          <div className="customers-sections" aria-busy={state.loading || undefined}>
            {sections.map((section) => {
              const collapsed = collapsedSections.has(section.id);
              const listId = `customers-section-${section.id}`;
              return (
                <section className="customers-section" key={section.id}>
                  <h2 className="customers-section-title">
                    <button
                      type="button"
                      className="customers-section-toggle"
                      aria-expanded={!collapsed}
                      aria-controls={listId}
                      onClick={() => toggleSection(section.id)}
                    >
                      <IconChevronRight size={12} aria-hidden />
                      {section.kind === "group"
                        ? t("privateDomain.customers.groupsSection")
                        : section.kind === "official"
                          ? t("privateDomain.customers.officialSection")
                          : section.letter}
                    </button>
                  </h2>
                  <ul className="customers-list" id={listId} hidden={collapsed}>
                    {section.contacts.map((contact) => (
                      <li key={contact.id}>
                        <button
                          type="button"
                          className="customers-row"
                          aria-current={
                            selectedContact?.id === contact.id ? "true" : undefined
                          }
                          onClick={() => onSelectContact(contact.id)}
                        >
                          <ContactListAvatar contact={contact} />
                          <span className="customers-row-body">
                            <span className="customers-row-title">
                              {contactTitle(
                                contact,
                                t("privateDomain.conversations.group"),
                              )}
                            </span>
                            <span className="customers-row-meta">{contactMeta(contact)}</span>
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              );
            })}
          </div>
        ) : state.errorCode !== null ? null : state.loading ? (
          <div className="private-domain-loading" role="status">
            {t("privateDomain.customers.loading")}
          </div>
        ) : (
          <div className="customers-empty">
            <h2>
              {searching
                ? t("privateDomain.customers.emptySearchTitle")
                : t("privateDomain.customers.emptyTitle")}
            </h2>
            <p>
              {searching
                ? t("privateDomain.customers.emptySearchBody")
                : t("privateDomain.customers.emptyBody")}
            </p>
          </div>
        )}
      </section>
      <aside className="customers-detail-pane">
        {selectedContact ? (
          <ContactDetail contact={selectedContact} />
        ) : (
          <div className="customers-detail-empty">
            <h2>{t("privateDomain.customers.selectContactTitle")}</h2>
            <p>{t("privateDomain.customers.selectContactBody")}</p>
          </div>
        )}
      </aside>
    </div>
  );
}

export type CustomersSurfaceProps = {
  /** Whether the Settings overlay currently covers this surface. */
  settingsOpen?: boolean;
};

/**
 * The Customers product page. It owns the connection-flow hook; the shell only
 * routes to it and reports whether the Settings overlay is up.
 */
export function CustomersSurface({ settingsOpen = false }: CustomersSurfaceProps) {
  const { flow, state } = useWechatConnectionFlow();
  useSettingsCloseRefresh(flow, settingsOpen);
  const view = customersSurfaceView(state);
  return (
    <div className="customers-surface">
      {view === "ready" ? (
        <CustomersReady settingsOpen={settingsOpen} />
      ) : (
        <CustomersGateView
          view={view}
          actionError={state.actionError}
          loading={state.loading}
          busy={state.busy !== null}
          onConnect={() => useAppStore.getState().setPage("conversations")}
          onRetry={() => void flow.refresh()}
        />
      )}
    </div>
  );
}

function CustomersReady({ settingsOpen }: { settingsOpen: boolean }) {
  const { state, search, retry } = useWechatContacts();
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selectedContact =
    state.contacts.find((contact) => contact.id === selectedId) ?? null;

  // The hook's mount effect already asked for the initial empty query, and the
  // controller records the query its current load started with, so an input
  // equal to it has nothing new to read. Every other change waits out the
  // debounce and then replaces the query; a superseded keystroke cancels its
  // pending search, and the controller's generation guard drops the answers of
  // older queries that were already sent.
  useEffect(() => {
    if (query === state.query) return;
    const handle = window.setTimeout(() => {
      void search(query);
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(handle);
  }, [query, search, state.query]);

  // Settings -> WeChat can reconnect or replace the account while this page
  // stays mounted underneath the overlay, so closing it re-reads the contacts
  // for the query on screen (a fresh load also re-runs the connect edge).
  const wasOpen = useRef(settingsOpen);
  useEffect(() => {
    const closed = wasOpen.current && !settingsOpen;
    wasOpen.current = settingsOpen;
    if (closed) void search(state.query);
  }, [search, settingsOpen, state.query]);

  return (
    <CustomersView
      query={query}
      state={state}
      selectedContact={selectedContact}
      onSelectContact={setSelectedId}
      onQueryChange={setQuery}
      onRetry={() => void retry()}
    />
  );
}
