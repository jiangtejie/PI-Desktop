# Task 11 report: Settings -> WeChat renderer surface and native copy i18n

## Status

Complete. One local commit on `feat/wechat-p1a-data-path`
(`d44fa7c06 feat(wechat-data): add the Settings WeChat surface and localize
dialogs`, 21 files) — no push, no merge. Includes the binding addendum: the
Main native consent/picker copy now resolves from the same i18n keys as the
Settings page, and `WECHAT_CONSENT_COPY` is gone.

## Files

Created:

- `apps/desktop/src/features/wechat/wechat-api.ts` (126 LOC) — typed wrapper for
  the eight `pi-desktop/wechat/connection.*` channels; unwraps `Result<T>` and
  preserves `code`/`errorCode`; literal i18n key per stable error code.
- `apps/desktop/src/features/wechat/WechatConnectionCard.tsx` (298 LOC) —
  presentational card; optional action callbacks default to no-ops.
- `apps/desktop/src/features/wechat/WechatSettingsPage.tsx` (261 LOC) — owns
  loading/refreshing/error state, staged selection, consent checkbox, and the
  action workflow.
- `apps/desktop/test/wechat-settings-render.test.mjs` (7 tests).

Modified:

- `apps/desktop/src/lib/settings-search.ts` — `wechat` tab id + nav entry
  (group `workspace`, `settings.nav.wechat` / `settings.wechat`, row keyword
  keys).
- `apps/desktop/src/features/settings/SettingsPage.tsx` — `wechat` icon.
- `apps/desktop/src/features/settings/SettingsDestinationContent.tsx` —
  `{tab === "wechat" && <WechatSettingsPage />}`.
- `packages/i18n/src/locales/*/index.ts` (all nine) — `wechat.*` namespace,
  `settings.nav.wechat`, `settings.wechat`, `settings.wechatSubtitle`.
- `apps/desktop/electron/main/wechat-connection-contract.ts` — `WECHAT_CONSENT_COPY`
  removed; `WechatDialogLabels` + `wechatDialogLabels(catalog)` projection;
  `dialogLabels` dependency; localized `filterName` for the JSON file filter.
- `apps/desktop/electron/main/wechat-connection.ts` — pickers/consent resolve
  `deps.dialogLabels()` at dialog time (no hard-coded English left).
- `apps/desktop/electron/main/wechat-connection-electron.ts` — resolves
  `catalogs[resolveLocale(getLocale())]` on each dialog open.
- `apps/desktop/electron/main/ipc/register.ts` — passes `getUpdaterLocale`.
- `apps/desktop/test/wechat-connection.test.mjs` — consent/picker tests now
  resolve English from `catalogs`; default-deny assertions unchanged and
  strengthened (buttons must equal the catalog copy); new app-language test.

## TDD evidence

1. Wrote `apps/desktop/test/wechat-settings-render.test.mjs` first and ran
   `node --test apps/desktop/test/wechat-settings-render.test.mjs`
   -> FAIL 5/5. `ERR_MODULE_NOT_FOUND` for
   `src/features/wechat/WechatConnectionCard.tsx`; the wiring test failed on
   `assert.match(search, /"wechat"/)`.
2. Added the catalogs, Main label projection, typed API, card, page, and
   Settings wiring. Re-ran: 5/5 green.
3. Added two further tests (staged counts/consent copy; per-locale error-code
   copy) and one Main test (language switch changes picker titles and filter
   name). All green on the final run.
4. Vite SSR adaptation: the brief's helper was kept intact; it only gained an
   optional props argument so the same card can be rendered with a staged
   selection (`run((status, props = {}) => ...)`). No other adaptation was
   needed; `esbuild: { jsx: "automatic" }` is as in the brief.

## Final test and check output

Run from the task worktree, `PATH="/tmp/pi-pnpm-shim:$PATH"`:

- `node --test apps/desktop/test/wechat-settings-render.test.mjs`
  -> 7 passed, 0 failed (disconnected/connected/error, staged counts +
  consent copy, verifying/unsupported disabled actions, file_fallback
  warning + connected actions, typed API unwrap + code preservation, all 14
  error codes in all 9 locales without English fallback, Settings wiring and
  no `window.piDesktop`/`invoke` in components).
- `node --test apps/desktop/test/wechat-connection.test.mjs`
  -> 40 passed, 0 failed (includes updated default-deny consent test, consent
  copy phrases, app-language dialog test, localized filter-name mapper).
- `node --test apps/desktop/test/wechat-execute-notification.test.mjs`
  -> 18 passed, 0 failed (consent copy tests live in the connection suite; this
  suite is unchanged and still green).
- `pnpm --filter @pi-desktop/i18n test`
  -> 3 files / 31 tests passed (catalog parity, placeholders, renderer key
  scan now covering the new `t("wechat.*")` literals).
- `pnpm --filter @pi-desktop/i18n typecheck` -> clean.
- `pnpm --filter @pi-desktop/i18n build` -> clean (dist refreshed so the
  desktop tests read the new catalogs).
- `pnpm --filter @pi-desktop/desktop typecheck` -> clean.
- `pnpm lint` -> biome clean (151 files) + style tokens OK.
- `node scripts/check-architecture.mjs` -> passed; no new oversized files
  (warnings are the pre-existing `runtime.ts` / `index.ts` growth from earlier
  tasks; neither file is touched here).
- `git diff --check` -> exit 0.

## States and actions

| State | Rendered | Actions |
|---|---|---|
| unsupported platform | warning badge + "only available on Windows" notice | all staging actions disabled; no Connect path runs |
| disconnected | badge, data-folder row, key-ring row (count/version or "not imported"), optional image-keys row, consent checkbox + shared consent detail + native-dialog note, connect hint | Choose folder, Import key ring, Import image keys, Connect (disabled until folder + keys + consent), Cancel once something is staged |
| verifying | warning badge + verifying detail | Cancel |
| connected | badge, data root, key coverage (`matched / total` + layer badge), coverage warning when partial/invalid, image-key status, `file_fallback` warning | Refresh, Replace keys, Disconnect (confirm dialog), Change folder |
| error | error alert with i18n message + the stable code + Retry, then connected details if configured, otherwise the staging flow | Retry, plus the applicable staging/connected actions |
| replacing (connected) | staging rows while the live connection stays up, "current connection stays active" note | Choose/import, Connect (reimport), Cancel (clears Main's staged values) |

The page re-reads `connection.status` on mount, after refresh/retry, and after
any failed action; successful connect/cancel/disconnect actions apply the
status Main returned. Stale responses are dropped with a mounted flag and a
request counter. Replace first calls `connection.cancel` so Main's staged
folder/keys from an abandoned attempt can never be reused.

## i18n and Main native copy

- All WeChat copy lives once under the top-level `wechat` namespace
  (`wechat.consent.*`, `wechat.picker.*`, `wechat.status.*`,
  `wechat.connection.*`, `wechat.error.*`, `wechat.unsupported.*`) in all nine
  catalogs. The Settings page renders `wechat.consent.detail` — the exact
  string the native consent dialog shows — so page review and dialog cannot
  drift.
- Main resolves labels per dialog open:
  `wechatDialogLabels(catalogs[resolveLocale(getLocale())])`, with
  `getUpdaterLocale` wired in `register.ts`. A language switch changes the
  picker titles, the JSON filter name, the consent title/message/detail, and
  the two buttons without recreating the controller (pinned by test 11).
- `WECHAT_CONSENT_COPY` and every hard-coded picker title / filter name are
  removed from Main. Default-deny semantics are unchanged: buttons
  `[deny, allow]`, `defaultId`/`cancelId` 0, only index 1 approves.
- The English consent detail still contains the four required statements
  (local/read-only; content may enter PI transcripts and be sent to the
  configured AI provider; no WeChat sends; no network requests); the updated
  tests assert the phrases against the resolved catalog copy.
- Every error code has localized, non-English-fallback copy in all locales;
  the card and the page alert render the i18n message plus the stable code.

## Self-review

- No `window.piDesktop` reference or `.invoke(` call in the card or page; all
  IPC goes through `wechat-api.ts` (test enforces the scan).
- Renderer receives metadata only: status counts/layer/root and picker
  metadata (`version`, `keyCount`, `configured`); no key value, key-ring
  content, or image-key content. The card renders no long hex strings (test).
- Card is presentational with optional no-op callbacks, so the render test
  renders status alone; the page owns all workflow/state.
- Shared primitives only: `SettingsCard`, `SettingsRow`, `Button`, `Badge`,
  `Checkbox`, `HelpIcon` (via row description); existing settings classes
  (`settings-stack`, `settings-config-sync-note/-actions/-alert/-refresh`,
  `settings-row`). No new CSS, no inline styles.
- No `any`, `@ts-ignore`, or `@ts-nocheck` added; no `Sidebar.tsx` or
  `app-store.ts` changes; Conversations/first-run wizard untouched (no files
  in those areas modified).
- All user-visible strings, including the confirm dialog and accessible text,
  go through `t()`; the JSX text scan finds no literal copy and no literal
  `aria-label`.

## Concerns

- The render tests exercise the card and the API, not the page's effect
  workflow: server rendering runs no effects, so mount/refresh sequencing is
  covered by typecheck and the Main controller tests rather than an
  interaction test. A renderer interaction test would need a DOM harness; the
  page logic is thin and every Main answer is a `WechatConnectionStatus`.
- `connected` shows the data root from the status record (approved by the
  shared contract and spec §7). The staging flow shows the folder returned by
  the native picker. Neither is a renderer-supplied path, but they are real
  paths displayed in the UI.
- "Replace keys" reuses Main's REIMPORTING semantics: the old connection keeps
  serving until the new candidate verifies. Because Main requires a staged
  folder for every connect, the replace flow asks for the folder again; this
  is a controller-contract limitation from Task 9, not a UI choice.
- The picker file filter now comes from `wechat.picker.jsonFiles`; if a future
  caller forgets `filterName`, the dialog omits the filter instead of falling
  back to English (mapper test pins this).
- `verify:ui:*` was not run (not authorized for this task); no push, merge, or
  worktree cleanup was performed.

---

# Task 11 fix report (review round 1)

## Status

Fixed. One local fix commit on `feat/wechat-p1a-data-path`
(`fix(wechat-data): make the Settings connection flow testable`) — no push, no
merge. The security contract is unchanged: Main's native consent dialog stays
authoritative, the renderer still receives metadata only, every string stays
in i18n, and no component or flow module calls `invoke`.

## Findings and changes

1. **Page workflow had no test (Important).** Extracted the page's async/state
   workflow into `apps/desktop/src/features/wechat/wechat-connection-flow.ts`
   (`createWechatConnectionFlow(api)`), a typed, DOM-free, React-free module
   that accepts `WechatConnectionApi` and exposes `load`, `refresh`,
   `setConsent`, `chooseRoot`, `importKeyRing`, `importImageKeys`, `connect`,
   `cancel`, `disconnect`, `replace`, `dispose`, plus a
   `subscribe`/`getState` snapshot for `useSyncExternalStore`. The page is now
   a thin container (92 LOC); the card stayed presentational.
2. **Action error was cleared by the immediate refresh.** The flow's failed
   action now re-reads the stored status without clearing `actionError`; the
   error stays visible until a deliberate Refresh/Retry answers successfully or
   a new action starts. The card and page banners therefore persist.
3. **Cancel was hidden for partial staging.** The card shows Cancel whenever
   `replacing` or any staged root/key-ring/image-keys selection exists.
4. **Consent used a bare `div.settings-row`.** Replaced with the shared
   `SettingsRow` (title = `wechat.connection.consentLabel`, checkbox with the
   same `aria-label`, `label=""`), keeping the same i18n copy and default-deny
   behavior (native dialog remains the enforcer).
5. **Dead i18n keys.** Removed `wechat.connection.dataRootSelected`,
   `wechat.connection.layer`, `wechat.connection.consentReview`, and
   `wechat.connection.busy` from all nine catalogs (36 keys total); no other
   namespace's `busy` was touched (`worktree.errors.busy` remains).

## New and updated tests

`apps/desktop/test/wechat-connection-flow.test.mjs` (9 tests) drives the flow
against a fake typed API and covers:

- mount `load` publishes the stored status and settles `loading`/`busy`;
- `connect` is refused without a staged folder and key ring, then applies the
  status Main returned with no extra `status` read;
- a rejected connect keeps `WECHAT_KEY_INVALID` visible after the automatic
  status re-read (and a deliberate `refresh` clears it);
- a stale status answer is dropped when a newer read already answered;
- `replace` calls `cancel` first, clears staging/consent, then staging and
  connect happen only after the cancel (call order asserted);
- overlapping actions are ignored while one runs, and `busy` transitions
  settle to `null`;
- a canceled picker leaves staging and busy untouched; `disconnect` applies
  the returned status and clears staging/consent; `dispose` drops in-flight
  answers and a later `load` revives the flow.

`apps/desktop/test/wechat-settings-render.test.mjs` gained a Cancel-visibility
test (only-root, only-image-keys, replacing) and asserts the consent row uses
`SettingsRow`; the wiring scan now also checks the flow module for
`window.piDesktop` / `.invoke(`. Existing card coverage (disconnected,
connected, error, verifying, unsupported, staged counts, file_fallback, typed
API, all error codes in all locales, Settings wiring) is unchanged and green.

## Commands run (final state)

Run from the task worktree with `PATH="/tmp/pi-pnpm-shim:$PATH"`:

- `node --test apps/desktop/test/wechat-connection-flow.test.mjs`
  -> 9 tests, 9 pass, 0 fail.
- `node --test apps/desktop/test/wechat-settings-render.test.mjs`
  -> 8 tests, 8 pass, 0 fail.
- `node --test apps/desktop/test/wechat-connection.test.mjs`
  -> 40 tests, 40 pass, 0 fail.
- `node --test apps/desktop/test/wechat-execute-notification.test.mjs`
  -> 18 tests, 18 pass, 0 fail.
- `pnpm --filter @pi-desktop/i18n test`
  -> 3 files / 31 tests passed (catalog parity now without the dead keys;
  renderer key scan green).
- `pnpm --filter @pi-desktop/i18n build` (refreshed ignored `dist` so the
  desktop tests read the new catalogs) -> clean.
- `pnpm --filter @pi-desktop/desktop typecheck` -> clean.
- `pnpm lint` -> biome clean (151 files) + style tokens OK.
- `git diff --check` -> exit 0.

## Notes

- `packages/i18n/dist` is git-ignored; it was rebuilt locally only so the
  desktop tests resolve the updated catalogs.
- The stale-answer guarantee is now covered by an automated test instead of
  only the previous mounted-flag/request-counter reasoning.
- `verify:ui:*` was not run (not authorized); no push, merge, or worktree
  cleanup was performed.
