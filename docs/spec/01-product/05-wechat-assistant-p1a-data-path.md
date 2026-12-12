# 05. WeChat Assistant P1-A: Host-Owned Data Path

- Status: Implemented (P1-A; merge pending)
- Date: 2026-12-04
- Product line: standalone WeChat private-domain assistant (thin fork of PI-Desktop)
- Base: PI-Desktop `0.25.0-beta.2` (host protocol v11, storage schema v36)
- P0 specification: [04-wechat-private-domain-assistant.md](04-wechat-private-domain-assistant.md)
- ADRs: [ADR 0348](../../adr/0348-wechat-data-service-ownership.md), [ADR 0349](../../adr/0349-host-owned-wechat-tool-provider.md)
- Scope: the P1-A assistant data path only. The Conversations workbench, native product shell, and first-run wizard are P1-B work.

## 1. Summary

P1-A turns the P0 spike into one product data path:

1. The PI agent can call five read-only WeChat tools. P1-A shipped
   three — `wechat_list_sessions`, `wechat_get_messages`, and
   `wechat_get_media`; a later slice added `wechat_list_contacts` and
   `wechat_search_messages` through the same host-owned provider path
   (see the 2026-12-06 change-log entry).
2. A host-owned native tool family declares, classifies, and dispatches
   those tools. Host-core remains the permission, approval, and audit
   authority.
3. The user connects a WeChat account in Settings: choose the data
   root, import a `wdecode` key ring, optionally import image keys,
   review consent, and run page-1 HMAC verification.
4. Key material lives in the host `SecretStore`; the data service
   receives the selected root and keys in memory, never through
   environment variables or key files.
5. The P0 spike plugin, plugin-tool probe, and spike environment
   variables are removed from the product path.

P1-A does not add a Conversations screen, search or contacts UI,
video, sending, real-mode packaging, or performance baselines.

## 2. Goals and non-goals

### 2.1 Goals

- A model-initiated tool call reaches the WeChat Data Service through
  host-core policy and returns a bounded typed result.
- The user grants access explicitly and can disconnect or replace the
  connection.
- Read-only behavior is enforced at the service boundary and by the
  tool policy.
- Failure is closed: no silent fallback to renderer file access, a
  plaintext copy, or the spike environment path.
- The existing PI runtime, plugin system, approvals, and sessions keep
  working unchanged.

### 2.2 Non-goals

- Conversations, message bubbles, media playback, or native product
  branding (P1-B).
- Search, contacts, Moments, video decode, or sending.
- A built-in WeChat key scanner. Key acquisition remains the external
  MIT `wdecode` tool.
- A second AI SDK, provider store, agent loop, or permission model.
- OS keychain/DPAPI work. P1-A uses the existing host `SecretStore`
  (`file_fallback`) with an explicit warning.
- Real-mode packaging, clean-VM validation, and S7 performance.

## 3. Architecture

```text
Renderer (Settings -> WeChat)
  -> typed preload IPC (sender asserted)
Electron Main
  |-- connection staging, candidate service, live service generation
  |-- host-core config and secrets (no key values in renderer)
  `-- WeChat Data Service (Node utilityProcess)
        |-- read-only WeChat DB access
        |-- sessions / messages / contacts / search / media tool results
        `-- no network, no AI, no sending

PI agent (pi-ai / pi-agent-core)
  -> agent-runtime wechat tool declarations
  -> host-core tools.execute
  -> host-core wechat tool family (risk / Plan gate / budget)
  -> shared desktop-dispatch bridge
  -> Main -> WeChat Data Service
```

Ownership:

| Component | Owns | Must not own |
|---|---|---|
| Renderer | Settings UI, staged-path display, consent presentation | Keys, file reads, WeChat parsing, service access |
| Electron Main | Picker tokens, candidate/live service lifecycle, generation fence, typed IPC | WeChat parsing, AI loop, host DB |
| Rust host-core | PI app config/consent record, secret storage, tool policy/approval/audit | WeChat content |
| Node pi sidecar | Agent loop, model-facing tool declarations | WeChat files/keys, final permission |
| WeChat Data Service | Read-only WeChat access, parsing, bounded tool results, media decode | PI sessions/settings, AI, sending |

No new SQLite schema or migration is required. The connection record
is stored in the existing `kv` table under the `wechat` namespace. A
service-owned `wechat.db` is deferred until search/index work exists.

## 4. Connection, consent, and secrets

### 4.1 State machine

```text
DISCONNECTED
  -> ROOT_PICKED       Main directory picker; picker token held in Main
  -> KEYS_STAGED       key ring and optional image keys held in Main memory
  -> VERIFYING         candidate service runs page-1 HMAC preflight
       -> verified     write versioned secrets + host config; promote
       -> failed       kill candidate; old connection unchanged
CONNECTED
  -> REIMPORTING       old live service continues; candidate runs in parallel
       -> verified     write new secrets/config; promote; clean old refs
       -> failed       kill candidate; old live service unchanged
  -> DISCONNECTING     stop live service; delete config and secrets
  -> DISCONNECTED

SERVICE_ERROR
  -> CONNECTED         retry with the same config; fail closed while down
```

### 4.2 Picker and consent

- The renderer never supplies a filesystem path or key value.
- `connection.listRoots` discovers account folders under the app's
  `Documents/xwechat_files` directory (immediate children with a
  `db_storage` folder; names only, no database reads). Settings and
  onboarding show those folders in a dropdown.
- `connection.selectRoot` accepts only the discovered folder-name id,
  re-discovers the list in Main, and stages the matching path; an
  unknown id is rejected. A renderer cannot turn the dropdown into an
  arbitrary path.
- `connection.chooseRoot` opens the native directory picker in Main,
  defaulting to the discovered `xwechat_files` root when it exists, and
  stores the selected WeChat account directory (or `db_storage`) for the
  next connect; the renderer cannot supply a path. `connect` uses only
  the staged selection and clears it after success or explicit cancel.
  The service canonicalizes the root and resolves `db_storage`. A
  missing base folder is an empty list/dropdown, not a page error.
- `connection.importKeyRing` and `connection.importImageKeys` open
  native file pickers and read the files in Main. Their responses
  contain metadata only (`version`, key count), never key values or
  file contents.
- `connection.connect` uses only the staged root and keys. Before any
  verification it shows a default-deny native confirmation with the
  consent copy below. The renderer cannot bypass this dialog.
- The consent copy states:
  - access is local and read-only;
  - related message content may enter PI chat transcripts and be sent
    to the AI provider the user configured;
  - the data service does not send WeChat messages and does not make
    network requests.
- All new WeChat IPC handlers call `assertMainWindowSender`.

### 4.3 Config and secret records

Host config is stored in `kv('wechat', 'connection')`:

```json
{
  "version": 1,
  "dataRoot": "<selected account dir or db_storage>",
  "consentedAt": "<ISO-8601>",
  "keyRingSecretRef": "secret:app:wechat-key-ring-<generation>",
  "imageKeysSecretRef": "secret:app:wechat-image-keys-<generation>",
  "secretBackend": "file_fallback"
}
```

- `imageKeysSecretRef` is `null` when the user does not import image
  keys.
- The record is device-local. It is not part of `AppSettings` and must
  not be synchronized: a WeChat data root and its keys are specific to
  one machine and account.
- The key ring secret value is the imported `wdecode` JSON (v1 or v2).
  The image-key secret value is `{ "xorKey": <number>, "aesKey":
  "<16 chars>" }`.
- Secret refs are versioned by a random generation id (for example a
  UUID) so a failed switch never overwrites the live connection's
  secrets.
- On promotion, Main writes the new secrets, writes the new config,
  promotes the candidate service, stops the old service, and deletes
  the old secret refs. If the config write fails, Main deletes the new
  secret refs, kills the candidate, and leaves the old
  config/secrets/service untouched. If promotion fails after the config
  write, Main restores the previous config (or clears it on first
  connect), keeps the old service live, and deletes the new refs. If
  old-ref cleanup fails, the orphaned encrypted files are never read and
  the connection still succeeds; a future maintenance pass may remove
  them. P1-A does not persist pending refs for an automatic retry.
- On disconnect, Main stops the service, deletes both secret refs, and
  clears the host config.
- `secrets.set` returns the backend (`file_fallback`); the UI shows a
  persistent warning that the keys are in a local encrypted file, not
  an OS keychain.
- No key value is returned to the renderer or written to logs. Secret
  decryption failure is treated as missing and returns
  `WECHAT_SECRET_UNAVAILABLE`.

### 4.3.1 Image-key derivation (offline)

`keys.deriveImage` is idle-safe: it needs no connection and no running
WeChat process. The service reads only local files:

- uin candidates come from kvcomm cache file names under
  `%APPDATA%/Tencent/xwechat/<component>/kvcomm` (decimal runs in the
  names; wrong numbers simply fail verification);
- the XOR key comes from cached `_t.dat` templates (last-two-byte vote:
  `x ^ 0xff === y ^ 0xd9`; pairs that fail the identity are ignored
  because real accounts mix junk templates, and the read volume is
  budgeted);
- the AES key is derived as `md5(uin + wxid)[0:16]`, whose ASCII hex
  characters are used directly as the AES-128 key, and is verified by
  decrypting a V2 template's first AES block `[0x0f, 0x1f)` to an image
  magic.

The service process runs under a minimal environment without
`APPDATA`, so Main passes the kvcomm root explicitly
(`app.getPath("appData")`); a relative or malformed root is ignored and
the service falls back to its own profile-based default. Only a fully
verified pair is returned to Main for staging; failures
return `{ imageKeys: null, templateCount, reason }` and keep verified
database keys. The key is never logged, never returned to the
renderer, and never written to disk outside host secrets. The optional
`PI_WECHAT_WDECODE_CLI` helper remains a fallback when a uin cannot be
found.

### 4.4 Candidate and live service lifecycle

- Main forks a candidate `utilityProcess` from
  `packages/wechat-data/src/service.cjs` with a minimal environment
  (no user environment, no `PI_WECHAT_*`, no key paths).
- The candidate receives `connection.connect` with the staged
  `{ dataRoot, keyRing, imageKeys? }`, runs `keys.status`, and reports
  coverage. It stays alive after verification.
- Verification has a 60 s cap. A candidate that is not promoted when
  the settings flow is cancelled, the app quits, or the cap elapses is
  killed; the old connection is unaffected.
- The candidate is not reachable from the renderer or the agent. Only
  Main's supervisor can call it until promotion.
- Promotion is an in-process supervisor state change: the candidate
  becomes the live generation, and the old generation is stopped.
- Pending calls from the old generation fail with
  `WECHAT_RESTARTING`; no async result from the old process may be
  written into the new generation.
- On first connect, there is no old process; the verified candidate
  becomes live.
- On app startup, Main reads the config but does not start a service
  until Settings or a WeChat tool call needs it. Missing or
  undecryptable secrets produce `WECHAT_SECRET_UNAVAILABLE` and do not
  fall back to fixture data.
- The service starts idle. Fixture mode is reachable only from test
  harnesses and never from renderer IPC.
- WeChat features are Windows-gated. Other platforms show an explicit
  unsupported state.

### 4.5 IPC and RPC surface

Renderer to Main (all sender-asserted):

- `pi-desktop/wechat/connection.get`
- `pi-desktop/wechat/connection.listRoots`
- `pi-desktop/wechat/connection.selectRoot`
- `pi-desktop/wechat/connection.chooseRoot`
- `pi-desktop/wechat/connection.importKeyRing`
- `pi-desktop/wechat/connection.importImageKeys`
- `pi-desktop/wechat/connection.connect`
- `pi-desktop/wechat/connection.cancel`
- `pi-desktop/wechat/connection.disconnect`
- `pi-desktop/wechat/connection.status`

Main to host-core:

- `wechat.connection.get`, `wechat.connection.set`,
  `wechat.connection.clear`
- existing `secrets.set`, `secrets.delete`, `secrets.getForRuntime`

Host-core to Main:

- `wechat.execute` notification with `executionId`, `sessionId`,
  `turnId`, `toolCallId`, `toolName`, `args`, and session `mode`
- Main answers through `wechat.resolveExecution`; the pending map,
  timeout, and turn-cancellation semantics are shared with the plugin
  bridge rather than copied.

Main to the data service:

- `connection.connect`, `connection.disconnect`, `connection.status`
- `tools.list_sessions`, `tools.get_messages`, `tools.get_media`,
  `tools.list_contacts`, `tools.search_messages`
- retained UI/test methods: `sessions.list`, `messages.list`,
  `media.get`, `keys.status`, `scope.status`
- key discovery: `keys.acquire` (database keys from the Config.Cipher
  memory scan) and `keys.deriveImage` (offline DAT image-key
  derivation; see §4.4)
- `messages.since` (Main only, issue engine; see §12.1)

The product path removes `files.read` and the plugin-tool probe. The
retained UI data channels are typed, sender-asserted, and unused by
P1-A's Settings page except for status. L1 adds the smart-issue
renderer channels, the engine-only host methods, and the
`messages.since` service read documented in §12.

## 5. Tool contracts

### 5.1 Common shape

- Tools are declared to the agent regardless of connection state. Calls
  fail closed with `WECHAT_NOT_CONNECTED` and point the user to
  Settings -> WeChat when no connection exists.
- Tools are read-only. Results are content blocks: one text block with
  compact JSON, plus an optional image block for a bounded thumbnail.
- Tool text never contains a base64 data URL, key material, or a
  filesystem path outside the selected root.
- Text payloads are capped at 64 KiB. A truncated payload includes
  `"truncated": true` and `deliveredCount`.
- The service exposes agent-facing methods (`tools.list_sessions`,
  `tools.get_messages`, `tools.list_contacts`, `tools.search_messages`,
  `tools.get_media`) that enforce the limits. They return `{ text,
  image? }`, where `image` is `{ data, mimeType }`. Main maps that to
  `[{ type: "text", text }, { type: "image", data, mimeType }]` and does
  not parse WeChat domain data.

### 5.2 Tools

| Tool | Parameters | Result | Risk | Contract-mode |
|---|---|---|---|---|
| `wechat_list_sessions` | `limit` 1–100, default 50 | sessions + coverage | low | Plan/Goal readable |
| `wechat_get_messages` | `sessionId`; `limit` 1–50, default 20 | messages + coverage + `truncated` | low | Plan/Goal readable |
| `wechat_list_contacts` | optional `query` 1–200 chars; `limit` 1–50, default 20 | contacts + coverage + `truncated` | low | Plan/Goal readable |
| `wechat_search_messages` | `query` 1–200 chars; `limit` 1–20, default 10 | newest-first FTS hits + coverage + `truncated` | low | Plan/Goal readable |
| `wechat_get_media` | `mediaId` | metadata + optional image thumbnail | medium | Plan/Goal denied |

`wechat_get_messages` keeps bounded flat semantics for non-rich consumers:
quotes prefix `[quote sender: text]`, merged forwards expose only a first-level
`[forward N: title]` preview, app cards use `[transfer]`, `[red_packet]`,
`[mini_program]`, `[live]`, or `[video_channel]`, and stickers use
`[sticker]`. System events are omitted from issue extraction. Raw appmsg XML,
remote URLs, and nested forward records never reach the tool.

P1-A shipped the first three tools; `wechat_list_contacts` and
`wechat_search_messages` joined on 2026-12-06 through the same
host-owned provider path (see §13).

`wechat_list_sessions` text example:

```json
{
  "sessions": [
    {
      "id": "session-1",
      "title": "Title",
      "kind": "group",
      "unread": 3,
      "lastMessageAt": 1796000300000
    }
  ],
  "coverage": { "layer": "db-keys", "matched": 20, "total": 20 },
  "truncated": false
}
```

- Session titles are truncated to 200 characters.
- At most 100 sessions are returned; the default is 50.

`wechat_get_messages` text example:

```json
{
  "sessionId": "session-1",
  "messages": [
    {
      "id": "srv:123",
      "sender": "contact",
      "kind": "text",
      "text": "message text",
      "createdAt": 1796000300000,
      "mediaId": null,
      "mediaKind": null
    }
  ],
  "coverage": { "layer": "db-keys", "matched": 20, "total": 20 },
  "deliveredCount": 20,
  "truncated": false
}
```

- Message text is truncated to 2000 characters per message.
- At most 50 messages are returned; the default is 20.
- `mediaId` and `mediaKind` are present for image, voice, and video
  messages. Video remains unsupported.

`wechat_list_contacts` text example:

```json
{
  "contacts": [
    { "id": "wxid_abc", "title": "Display name", "remark": "Remark" }
  ],
  "coverage": { "layer": "db-keys", "matched": 20, "total": 20 },
  "truncated": false
}
```

- The query is optional; a blank query lists contacts. Matching is
  case-insensitive across display name, remark, nickname, alias, and
  username.
- Only text contacts are returned, as `{id, title, remark?}` with
  titles and remarks truncated to 200 characters. A match beyond the
  limit sets `truncated` and `deliveredCount`.

`wechat_search_messages` text example:

```json
{
  "messages": [
    {
      "sessionId": "session-1",
      "sessionTitle": "Title",
      "sender": "Contact",
      "text": "snippet",
      "createdAt": 1796000300000
    }
  ],
  "coverage": { "layer": "db-keys", "matched": 20, "total": 20 },
  "truncated": false
}
```

- Search runs against WeChat's message FTS index only; a missing or
  undecryptable index returns `WECHAT_INDEX_NOT_READY`.
- Hits are newest-first. Each snippet is truncated to 200 characters
  and keeps the raw session id, so the model can open the thread with
  `wechat_get_messages`. A hit beyond the limit sets `truncated` and
  `deliveredCount`.

`wechat_get_media` behavior:

- Image: returns metadata plus, when the service can decode a candidate
  under the cap, an image block. The thumbnail is at most 256 KiB
  decoded; the service prefers the highest-quality candidate under the
  cap. When no candidate fits, it returns metadata with
  `"delivered": "metadata-only"`.
- Voice: returns metadata only (`"delivered": "metadata-only"`). Audio
  is not sent to the model; full playback is a P1-B UI concern.
- Video: returns `WECHAT_MEDIA_UNSUPPORTED`.
- A `mediaId` is valid only after a `tools.get_messages` call in the
  same live service generation. A service restart or a different
  session must re-list messages before requesting media; otherwise the
  tool returns `WECHAT_MEDIA_UNAVAILABLE`.
- The image block is
  `{ "type": "image", "data": "<base64>", "mimeType": "<mime>" }`.
  The runtime drops it when the model has no vision capability; the
  text metadata remains.
- P1-A has no message pagination; `tools.get_messages` returns the most
  recent page and the model can narrow the limit. Cursors are a later
  extension.

### 5.3 Policy mapping

- Risk: the four read tools (`wechat_list_sessions`,
  `wechat_get_messages`, `wechat_list_contacts`,
  `wechat_search_messages`) are low; `wechat_get_media` is medium.
- Plan/Goal: the four low-risk read tools are added to the
  contract-mode allowlist. `wechat_get_media` remains denied.
- Budget: `wechat_*` tools use the read budget, not the plugin budget.
- Host-core remains the final approval authority. The plugin
  `planSafeActions` carve-out is not used for native WeChat tools.

### 5.4 Errors

Existing service codes are preserved:
`WECHAT_NOT_CONNECTED`, `WECHAT_KEY_INVALID`, `WECHAT_KEY_PARTIAL`,
`WECHAT_DB_UNSUPPORTED`, `WECHAT_DB_BUSY`, `WECHAT_MEDIA_UNAVAILABLE`,
`WECHAT_MEDIA_UNSUPPORTED`, `WECHAT_IMAGE_KEY_REQUIRED`, and
`WECHAT_PERMISSION_DENIED`.

P1-A adds:

- `WECHAT_SECRET_UNAVAILABLE`: a host secret is missing or cannot be
  decrypted.
- `WECHAT_RESTARTING`: a call was made while the service generation was
  switching.
- `WECHAT_TIMEOUT`: the desktop bridge or service timed out.
- `WECHAT_CONNECTION_INVALID`: the config or imported key shape is
  invalid.
- `WECHAT_UNSUPPORTED`: the platform is not Windows.

Errors contain a stable code and an actionable message. They never
include key material, a path outside the selected root, a message body,
or a raw service error. The renderer maps codes through i18n; the model
receives the same code and a short instruction. The host-core desktop
timeout maps to `WECHAT_TIMEOUT`; a turn that is no longer dispatchable
maps to `TOOL_TURN_CANCELLED` as in the existing plugin bridge. Explicit
in-flight aborts remain `TOOL_ABORTED`.

### 5.5 Declaration parity

- Rust definitions live in a new host-core `wechat_tools` module.
- TypeScript declarations live in a new agent-runtime
  `wechat-tools.ts` module.
- A parity test asserts tool names, required parameters, defaults,
  risk, and contract-mode visibility across the two declarations.
- The five tools are fixed declarations, not deferred by ToolSearch.
- `tools.list` includes the five tools.

## 6. Data service changes

- Start idle. Remove module-load reads of `PI_WECHAT_DATA_ROOT`,
  `PI_WECHAT_KEYS_FILE`, `PI_WECHAT_IMAGE_KEYS_FILE`, and
  `PI_WECHAT_REAL`.
- Add `connection.connect`
  `{ dataRoot, keyRing, imageKeys?, fixture? }` and
  `connection.disconnect`.
- Apply the key ring in memory with the vendored `dbKeys`
  `setAccountPassphrase`/`registerKeyMap` APIs; never write a key file.
- Read image keys from the in-memory connection payload.
- Add `tools.list_sessions`, `tools.get_messages`, and
  `tools.get_media` with the limits in §5.
- Add a shared media-decoder delivery selection: `tools.get_media` uses
  the bounded `tool` mode; `media.get` keeps `full` as its default for
  the P1-B UI and existing acceptance compatibility.
- Keep `scope.status` for the settings page and tests. Remove the
  spike-only `files.read` product path unless a test still needs it.
- The service receives no user environment and no key paths. It must
  not log keys, message bodies, or paths outside the selected root.
- Keep the existing fixture data for test harnesses only; production
  connects with a real root and keys.

## 7. Renderer UI

P1-A adds a `Settings -> WeChat` destination. It does not add a
Conversations page, sidebar destination, or first-run wizard.

The page has four states:

1. Disconnected: explanation, choose root, import key ring, optional
   image keys, consent review, Connect.
2. Verifying: candidate verification progress; failure shows the
   stable error code and keeps any old connection.
3. Connected: selected root, key layer/coverage, image-key status,
   `file_fallback` warning, Refresh, Replace keys, Disconnect.
4. Error: actionable message, retry, and a link back to the connection
   actions.

Implementation constraints:

- Reuse `SettingsCard`, `SettingsRow`, `Button`, `Field`, and existing
  settings primitives.
- Add `features/wechat/wechat-api.ts` for typed IPC; do not call
  `window.piDesktop.invoke` directly from components.
- All strings, including error messages and `aria-*`, go through i18n
  in all nine locales.
- The renderer receives status and counts only. It never receives a
  key, key-ring content, or image-key content.
- The consent dialog is native and default-deny. The page's checkbox
  is presentation only; Main remains authoritative.
- The first-run onboarding and Conversations workbench are P1-B.

P1-B extends the retained UI reads with two display-only optional fields
(additive and backward-compatible; the model-facing tool payloads are
unchanged): `sessions.list` rows may carry `lastMessagePreview` (bounded to
120 characters) and `lastSender`, and `messages.list` rows may carry
`isSend` when the reader can tell the account's own messages, plus
`senderUsername` (the raw sender identity, bounded to 200 characters) so the
renderer can address the local head-image avatar lookup. An absent field
renders as unknown: no preview falls back to the kind label, a message
without `isSend` stays on the received side instead of guessing, and a
missing sender identity falls back to the monogram.

Later P1-B slices extend the same display-only rule. `messages.list` rows
may also carry `card` (title/description for link and app messages), `file`
(a type-6 transfer's name plus optional lower-case extension and declared
byte size), and `videoDurationSec` (a video's declared playback length);
`media.video` may carry `posterDataUrl`, a bounded base64 jpeg/png/webp
thumbnail shown until playback starts. Every field is additive and
best-effort: a missing or unusable value falls back to the previous
rendering, and no filesystem path, key, or arbitrary URL crosses the channel.

## 8. Security and privacy

- Read-only: no WeChat writes, no sending, no UI automation.
- Least privilege: the service receives one selected root and in-memory
  keys; no environment inheritance and no arbitrary path input.
- Key material stays in host `SecretStore` and service memory. It never
  enters the renderer, logs, tool results, or repository files.
- Message content can enter the PI transcript and the configured AI
  provider's request; the consent copy states this explicitly. The
  service itself never calls a model or the network.
- Logs are redacted and contain no message bodies, titles, paths
  outside the selected root, or key material.
- Windows-only capability; non-Windows builds show an unsupported
  state.
- The `file_fallback` secret backend is a documented limitation, not
  an OS-keychain claim.

## 9. Testing and acceptance

### 9.1 Required tests

| Level | Coverage |
|---|---|
| Rust unit | `wechat_tools` recognition/definitions; risk; Plan allowlist; read budget; shared desktop bridge turn cancellation/timeout |
| Agent runtime | TS declarations; tool-list injection; TS/Rust parity; Plan visibility |
| Service | in-memory key ring; scope; preflight; tool limits; media thumbnail cap; idle default; fixture test-only |
| Main | picker token; sender assertion; candidate success/failure; versioned secret refs; generation fence; disconnect cleanup |
| Model E2E | mock-provider tool call through host-core, shared bridge, Main, and a fixture service; assert result and cancellation/timeout |
| Real account | authorized test account with v2 key ring and image keys; five tools; redacted counts only |
| Regression | existing plugin/scheduled/plan-safe tests; i18n parity; style tokens; architecture check |

### 9.2 Acceptance criteria

- A model-initiated `wechat_list_sessions`, `wechat_get_messages`,
  `wechat_list_contacts`, `wechat_search_messages`, and
  `wechat_get_media` call returns the expected bounded result through
  host-core.
- Verification failure does not overwrite or stop an existing
  connection.
- Disconnect removes config, secrets, and the live service.
- The renderer, logs, and tool results contain no keys or full media
  data URLs.
- An arbitrary renderer-supplied path is rejected; only the picker
  result is accepted.
- Plan/Goal allows the four read tools and denies media.
- Media returns a thumbnail under 256 KiB or metadata only; voice and
  video never return audio/video payloads.
- The spike plugin, probe, and environment path are absent from the
  product.
- `cargo fmt --check`, `cargo test -p host-core --locked`,
  `cargo clippy -p host-core --all-targets`, `pnpm build:js`,
  desktop typecheck, lint, and relevant tests pass.

## 10. Delivery sequence

1. ADR 0349 and the product/RPC/security spec updates.
2. Host-core config/consent record, versioned secret refs, native
   `wechat_tools` module, and shared desktop-dispatch helper.
3. Service idle/connect/verify, in-memory keys, tool methods, and
   media delivery modes.
4. Main candidate/live supervisor, generation fence, connection IPC,
   native consent, and minimal service environment.
5. Agent-runtime declarations, tool-list wiring, and parity tests.
6. Renderer Settings -> WeChat page, typed API, i18n, and tests.
7. Remove the spike plugin, probe, and environment path; update the P0
   report/SOP and acceptance harnesses.
8. Fixture, real-account, and regression acceptance.

Each step must keep the build and targeted tests green. No push,
merge, or cleanup happens without separate authorization.

## 11. Decisions and open questions

Decisions already made:

- Native host-owned tool family, not a plugin-carrier tool.
- Settings -> WeChat is the P1-A onboarding surface; the first-run
  wizard is P1-B.
- `file_fallback` host secrets with a visible warning; OS keychain is a
  follow-up.
- Plan/Goal may use the four read-only tools; media stays medium.
- Media tool results are metadata plus a bounded thumbnail; voice and
  video payloads are not sent to the model.

Open follow-ups:

- OS keychain/DPAPI backend and its migration.
- An FTS fallback for accounts without a searchable message index;
  `wechat_search_messages` fails closed with `WECHAT_INDEX_NOT_READY`
  today.
- P1-B Conversations UI, media playback, first-run onboarding, and
  native branding.
- Real-mode packaging, clean-VM validation, and S7 performance.

## 12. L1 smart-issue data path (read-only)

The L1 issue loop ([product spec](04-wechat-private-domain-assistant.md)
§4.4) reuses the P1-A connection. It adds one data-service read, one
host RPC family, one settings object, and one renderer/engine split; it
adds no WeChat write, no second database, and no parallel provider
path.

### 12.1 Data service: `messages.since`

Main-to-service read, used only by the issue engine (no renderer IPC
channel):

```ts
wechat.messages.since({ sessionId, sinceMs, limit? }) → {
  messages: WechatMessageSummary[],   // oldest → newest
  truncated: boolean,
  nextCursor: null,
}
```

- Strict `>` semantics: a row with `createdAt === sinceMs` counts as
  already seen; only strictly newer rows are returned.
- The engine passes `watermark_ms - 5 min` (clamped to the epoch) and
  drops already-seen message ids, so a backfilled older row is still
  read while a seen row never becomes a duplicate issue.
- `limit` defaults to 200 and clamps to 1..500.
- Reads are served from the reader's latest bounded 500-row window and
  filtered in the service; the vendor reader SQL is unchanged.
  `truncated: true` means the caller must cycle again: unseen rows
  remain beyond the page, or the bounded window starts after
  `sinceMs` and older unseen rows may have fallen out of it. The engine
  records `lastCoverage = "truncated"` and, after a successful pass,
  advances its watermark to the newest processed row; only a truncated
  page whose rows are all already seen jumps the watermark to the
  oldest returned row so the next read starts below that window.
- The message key gate fails closed with `WECHAT_KEY_PARTIAL` when the
  message keys are unverified (`messages.since` never reports
  `WECHAT_KEY_INVALID`); an invalid `sinceMs` is `INVALID_ARGUMENT`.

### 12.2 Host RPC: `wechat.issues.*`

Host-core owns three issue tables (schema v37). The caller split is
the trust boundary:

| Method | Caller | Purpose |
| --- | --- | --- |
| `wechat.issues.list` | renderer, engine | Issues plus per-status counts for the derived account, optionally scoped to one session and a status whitelist; the list limit clamps to 1..500; `includeEvidence: false` returns the same rows with empty `evidence` arrays for badge-only polling |
| `wechat.issues.watch.list` | renderer, engine | Watch rows with the stored watermark and last analysis stamps |
| `wechat.issues.watch.set` | renderer | Watch or unwatch one conversation |
| `wechat.issues.setStatus` | renderer, engine | Operator transitions through the renderer (`open`, `done`, `archived`); the engine supplies the settle-managed flags, `stalled`, and an engine-only `expectedStatus` precondition that makes a settle write a no-op when the stored status no longer matches |
| `wechat.issues.state.get` / `state.set` | engine only | Read or write the watermark (`watermarkMs` + bounded `watermarkIds`) and the last analysis trace |
| `wechat.issues.upsert` | engine only | Create or merge one issue and replace its evidence |

- Renderer channels are `pi-desktop/wechat/issues.list`,
  `pi-desktop/wechat/issues.watch.list`,
  `pi-desktop/wechat/issues.watch.set`,
  `pi-desktop/wechat/issues.status`, and
  `pi-desktop/wechat/issues.analyze`. Each asserts the main-window
  sender, rejects fields outside the channel's allowlist, and derives
  `accountKey` in Main from the live connection (`sha256` of the
  normalized data root, first 32 hex); the renderer never supplies it.
  A channel fails closed with `WECHAT_NOT_CONNECTED` only when no account
  key can be derived — no configured connection or an empty data root; a
  configured-but-disconnected status still carries `dataRoot`, so its
  channels keep answering from persisted issue state.
- `issues.analyze` runs the engine's manual pass, not a host method; it
  fails closed while the engine is unavailable (`WECHAT_RESTARTING`).
- `stalled` transitions, auto-done flags, follow-up stamps, the settle
  `expectedStatus` precondition, and every upsert stay on the Main-to-host
  path the engine owns; the renderer cannot write them.
- Host validation bounds every payload: issue type, status, severity,
  evidence role, analysis method, and coverage enums; title ≤ 120 and
  summary ≤ 400 characters; evidence rows ≤ 50, each with sender ≤ 100
  and snippet ≤ 400 characters; watermark ids ≤ 200 entries of ≤ 64
  characters; upsert rejects unknown fields.

### 12.3 Settings: `wechatIssues`

`AppSettings.wechatIssues` is one normalized object:

```json
{
  "enabled": false,
  "providerId": "<provider>",
  "modelId": "<model>",
  "autoCloseHours": 72,
  "stalledDays": 14
}
```

- `enabled` defaults to false; an absent or malformed value normalizes
  to `{ "enabled": false }`.
- Engine off means zero model calls: both timer passes exit before any
  issue read or provider resolution, the issues panel renders its
  settings pointer, and a manual analyse fails closed with
  `WECHAT_UNSUPPORTED`. Manual analysis requires the switch.
- `providerId` / `modelId` pin the analysis model; absent means the
  default chat provider/model through the same provider resolution and
  usage accounting as the assistant.
- The settings inputs clamp `autoCloseHours` to 1..720 and `stalledDays`
  to 1..365. The shared normalizer only floors any positive value and
  caps it (720 h / 365 days), so a positive fraction below 1 can store
  0; the engine falls back to 72 h / 14 days whenever a stored value is
  not positive.
- The section renders on the existing Settings → WeChat page below the
  connection card; it is a settings-gated destination, not part of the
  product surface.

### 12.4 Account scope and retention

- `account_key` is `sha256` of the normalized WeChat data root (first
  32 hex), computed in Main. The raw path never reaches host-core or
  the renderer, and reconnecting the same root keeps the same scope;
  a replaced root starts a new scope.
- Watch rows keep `watermark_ms` plus a bounded JSON seen-id set
  (recent 200 ids); the engine advances it only after a fully
  successful pass.
- Evidence is trimmed to the newest 50 rows per issue on every upsert.
  Unwatching a conversation does not delete its issues.

## 13. Change log

- 2026-12-04: Initial P1-A data-path design.
- 2026-12-06: The two remaining product-contract read-only tools joined
  the provider through the same host-owned path (design:
  [2026-12-06 read-only contacts and message-search tools](../../superpowers/specs/2026-12-06-wechat-assistant-tools-design.md)).
  `wechat_list_contacts` takes an optional `query` (1–200 chars,
  matched case-insensitively against display name, remark, nickname,
  alias, or username) and `limit` (default 20, max 50), and returns
  text contacts as `{id, title, remark?}`. `wechat_search_messages`
  requires `query` (1–200 chars), takes `limit` (default 10, max 20),
  and returns newest-first FTS hits with the raw session id, session
  title, sender, an at-most-200-char snippet, and epoch milliseconds;
  a missing or undecryptable index is the stable
  `WECHAT_INDEX_NOT_READY`. Both are low risk, join the Plan/Goal read
  set, use the read tool budget, and dispatch through the same shared
  desktop bridge and Main executor. No new permission, transport,
  persistence, UI, or IPC channel is added, and media risk and the
  Plan/Goal media denial are unchanged. `truncated` flags a saturated
  window or a text-budget shrink, with `deliveredCount` whenever it is
  set.
- 2026-12-06: L1 smart-issue data path added (read-only; §12). One new
  service read, `messages.since`, returns mapped messages strictly
  newer than a watermark with a `truncated` coverage flag. One host
  RPC family, `wechat.issues.*`, splits renderer methods (`list`,
  `watch.list`, `watch.set`, `setStatus` with operator statuses only)
  from engine-only methods (`state.get` / `state.set` / `upsert`). One
  settings object, `AppSettings.wechatIssues`, keeps the engine off by
  default — zero model calls while off and manual analyse fails closed
  with `WECHAT_UNSUPPORTED` — and configures the analysis model plus
  the auto-close and stalled thresholds. Every renderer channel
  asserts the main-window sender and derives the account scope in Main;
  no key, path, or message body crosses that boundary, and no WeChat
  write, send, or UI automation is added.
