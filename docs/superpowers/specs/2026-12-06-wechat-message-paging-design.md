# Bounded Older-Message Loading (D4) Design

- Status: Proposed for implementation
- Date: 2026-12-06
- Related: [P1-B shell design](2026-12-05-wechat-p1b-private-domain-shell-design.md), [Session search](2026-12-05-wechat-session-search-design.md)

## Context

The thread loads the latest 100 messages and offers no way to read
older history. The vendored reader exposes only a latest-N window, and
true multi-database cursor paging needs a service contract of its own.
This slice grows the same latest window in bounded steps (100 → 200 →
300 → 400 → 500) with an explicit "Load older messages" action,
preserving the reader's order and scroll position. Messages beyond 500
remain unavailable until cursor paging lands.

## Scope

In scope:

1. Raise the typed renderer `messages.list` cap from 100 to 500; the
   model-facing `wechat_get_messages` limit stays 50.
2. Controller state and action for the current window:
   `messageLimit`, `loadingOlder`, `olderErrorCode`, `loadOlder()`.
3. A "Load older messages" action in the thread (100-message steps,
   max 500) that retains the current rows while loading and restores
   the reading position after the larger window arrives.
4. i18n in nine locales and focused tests.

Out of scope:

- True cursor pagination, jump-to-message, search highlighting.
- Loading beyond 500 messages; changing message rendering/media.
- Any new data-service/DB contract.

## Contract

Data service `messages.list`:

- Limit default stays 10 for callers that omit it; the UI still asks
  for 100 initially.
- The clamp maximum becomes 500 for this renderer/tool-independent
  method; `wechat_get_messages` keeps its own 50 cap.
- No shape change.

Controller:

```ts
type ConversationsState = {
  // existing fields...
  messageLimit: number;      // 100..500, initial 100
  loadingOlder: boolean;
  olderErrorCode: string | null;
};
loadOlder(): Promise<void>;
```

- `loadOlder` requires an active session, no initial/selection load in
  flight, and `messageLimit < 500`; it increments by 100.
- The read retains `messages` (no blanking), sets `loadingOlder`, and
  keeps the current active session; a generation/dispose guard drops
  stale answers.
- A failed older read keeps the rows and sets `olderErrorCode` only;
  the main `messagesErrorCode` is reserved for initial/selection reads.
- `load` and `selectSession` reset the window to 100 and clear the
  paging fields. A session switch during an older read discards it.
- `canLoadOlder` is derived from `messages.length >= messageLimit` and
  `messageLimit < 500` (fewer rows than the window means the history
  is exhausted).

UI:

- The thread shows a small "Load older messages" button above the list
  when a larger window is possible; while loading it shows the loading
  copy and disables the action.
- On click, the thread records the scroll height; after the larger page
  renders, it adjusts the scroll offset by the height delta so the
  reader stays on the same messages. A fresh mount still pins to the
  newest row.
- An older-read failure renders a compact stable-code notice with
  Retry (reusing `wechatErrorCopyKey` and the shared Retry copy), not
  the main thread error alert.
- No empty/no-match changes.

## Testing

- Service: `messages.list` accepts 500, clamps 501, default/initial
  behavior unchanged; tools keep 50.
- Data client: passes the requested window.
- Controller: loadOlder increments/retains, stale/dispose, max/no
  active/initial-load guards, older error isolation, session reset.
- SSR thread: button visibility, loading copy, older error + Retry,
  scroll-preservation wiring (source check absent a DOM harness).
- Workbench view props; i18n parity.
- No full Windows suite, no `verify:ui:*`, no real-account UI run.
