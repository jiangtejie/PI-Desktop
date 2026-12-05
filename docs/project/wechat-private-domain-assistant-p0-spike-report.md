# WeChat Private-Domain Assistant — P0 Spike Report

- Status: Partial (S1-S6, S8, local S9, S3, and S4 media decode/delivery complete; S4 in-app playback, S7, and real-mode/clean-VM S9 pending)
- Date: 2026-12-04
- Spec: [P0 specification](../spec/01-product/04-wechat-private-domain-assistant.md)
- ADR: [ADR 0348](../adr/0348-wechat-data-service-ownership.md)
- Spike branch: `spike/wechat-assistant-p0`, docs base `95e700ba9`, S5/S6 harness `bacb63b1d`, S8 harness `7e25ac311`, S9 harness `d56b92fcb`, S4 media `170f31705`
- Environment: Windows 10.0.26300 x64, Electron `43.6.0`, Electron Node `24.20.0`, ABI modules `148`

## 1. Summary

> **P1-A retirement note (2026-12-04).** The P0 product path is gone. The
> built-in `spike.wechat` plugin, the `pluginToolProbe` / `files.read` IPC
> channels, the plugin-probe registry type, the `PI_SPIKE_*` / `PI_WECHAT_*`
> environment fallbacks, and the harness scripts under
> `spikes/wechat-data-service/` (`accept-s5s6.mjs`, `accept-s3.mjs`,
> `accept-s4.mjs`, `main.cjs`, `service.cjs`) were removed. The commands and
> results below are retained as historical evidence and are retired; do not
> run them. The P1-A path replaces them with:
>
> - `node scripts/e2e-wechat-tools.mjs` — fixture model tool call through
>   host-core, the shared desktop bridge, and a stand-in desktop runner.
> - `PI_WECHAT_TEST_ACCOUNT=... PI_WECHAT_TEST_KEYS=... node
>   scripts/wechat/accept-real-tools.mjs` — manual, authorized real-account
>   acceptance; redacted counts only.
> - `pnpm --filter @pi-desktop/wechat-data test` and the Settings → WeChat
>   connection tests.
>
> Real-mode packaging is still pending; P1-A updated the remaining staging
> README to match the retired product path (and removed the deleted harness
> files), but the staging script itself still predates P1-A and was not
> extended for the real reader dependencies (`handler.cjs`/`real.cjs`/
> `key-ring.cjs`, the vendored `wdecode` reader,
> `fzstd`/`exceljs`/`silk-wasm`).

S1, S2, S3 (data-service integration), S4 media decode/delivery, S5,
S6, S8, and the local S9 package pass. The fixture path is proven end to
end between the renderer, Main, and a data-service utility process; the
fixture agent tool is registered and executable; and the data service
enforces a read-only, realpath-contained root scope.

S5: `pi-desktop/wechat/sessions.list` and `messages.list` reached the
utility-process fixture service through Main and returned SQLite rows to
the renderer.

S6: the built-in `spike.wechat` plugin registered
`plugin_spike_wechat_list_sessions` and executed it with fixture data.
This proves the declaration list used by the agent launch and the
plugin execution path. It does **not** prove a model-initiated tool call
or the host-core `tools.execute` dispatch; those remain P1 work.

S8: the fixture service receives a user-selected root, refuses
absolute paths, traversal, missing files, oversized files, and symlink
escapes, and reports `readOnly: true`. The symlink case is skipped on
this Windows host because symlink creation is unavailable; the other
negative cases pass.

S9: the unpacked Windows package includes the fixture service, its
native prebuild, the built-in spike plugin, the host binary, and the
sidecar bundle. The packaged executable passes the same S5/S6/S8 gate;
clean-VM validation remains pending.

S3: the authorized test account's local key ring unlocked `session.db`
and `message_0.db`. The data service now serves real
`sessions.list`/`messages.list` through the vendored MIT `wdecode`
reader. The acceptance returned 20 sessions and a 20-message sample;
a 17-message private sample (name withheld) matched the WeChat UI by
time, sender, and type and was confirmed by the user. S3 is complete,
and the fixture path still passes.

S4: image and voice messages now carry stable media ids and decode
through `media.get`. Images resolve their cached `.dat` file from the
message packed-info hint, decrypt with the local image keys, and prefer
the largest quality tier; voice reads `VoiceInfo` from `media_*.db` and
decodes SILK to WAV. The acceptance decoded a real JPEG (60,762 bytes,
four tiers) and a real WAV (287,084 bytes) and delivered both to the
renderer as bounded data URLs. In-app image rendering and audio playback
remain pending on a conversation UI. S7 and real-mode/clean-VM S9 also
remain pending.

No message content, session titles, wxids, or keys are included in this
report.

## 2. S1 — Fork baseline boots on Electron 43

Result: **pass**.

Evidence:

- The primary checkout at `fd226f4d6` booted with Electron `43.6.0`,
  app version `0.25.0-beta.2`, and host protocol `11`.
- Host-core handshake succeeded.
- The pi agent sidecar reported `ready (host-proxy mode)`.
- The main window was visible and rendered the shell.
- The spike branch differs from that commit by documentation and the
  throwaway S5/S6 harness.

Deviation: the placeholder private-domain IA was not added in this
spike. S1 only verifies the baseline. The IA stub remains a P1 task.

## 3. S2 — utilityProcess and native module

Result: **pass**.

The `better-sqlite3-multiple-ciphers` `13.0.3` package ships N-API
prebuilds, including `prebuilds/win32-x64.node`. An Electron 43 utility
process loaded and queried it without a native rebuild.

```json
{
  "ok": true,
  "moduleVersion": "13.0.3",
  "sqliteVersion": "3.53.4",
  "row": { "id": 1, "name": "wechat-spike" },
  "electron": "43.6.0",
  "node": "24.20.0",
  "modules": "148"
}
```

This retires the ABI and rebuild risk for this module. It does not prove
installer packaging (S9) or the data-service integration of encrypted
WeChat database opens (S3).

## 4. S3 — Real-account integration

Result: **pass: key verification, session/message reads, data-service
integration, and the UI sample comparison work with the authorized
test account**.

The test account runs on WeChat 4.2.0.53. The user's MIT `wdecode` CLI
(`jiangtejie/wx-decode`) was used read-only; no message content, titles,
wxids, or keys were printed or committed.

Evidence:

- Key ring: version 2, 20 per-database derived keys, 20/20 DB labels
  covered, no account passphrase (dbkey layer). This matches the
  `replication-prompt.md` 4.2.0.53 baseline.
- `session.db`: page-1 HMAC passed; 21 pages; `SessionTable` 52 rows;
  `Name2Id` 38; unread list 19.
- `message/message_0.db`: 151 pages plus 8 WAL frames applied;
  13 `Msg_*` tables; 584 messages.
- The most recent session timestamp was `2026-12-04T09:56:09Z`
  (17:56 local), matching the message received during the check.
- Service integration: `packages/wechat-data` now serves real
  `sessions.list`/`messages.list` when `PI_WECHAT_REAL=1` plus a root
  and key ring are provided. The reader is a trimmed set of the vendored
  MIT `wdecode` data-read modules; key scanning, CLI, and Web UI modules
  are not included. A local patch adds `createTime`, `localId`, and
  `serverId` to `getMessagesData`.
- Service acceptance:
  `PASS S3-real {"sessions":20,"messages":20,"textMessages":18,"kinds":["text","other"],"key":{"layer":"db-keys","matched":20,"total":20,"version":2}}`.
  The acceptance was rerun with the v2 key ring and still passes.
- UI comparison: a 17-message private-chat sample (the readable set for
  that session) matched the WeChat UI by time, sender, and type
  (9 text plus emoji/image/system; first 09:47:37, last 17:56:09). The
  user confirmed the match; the contact name and content are withheld.
- Fixture regression: `PASS S5/S6/S8 ...` still passes.

Key-reading alignment with `replication-prompt.md`:

- Aligned at the key-ring and decryption layer: the vendored
  `dbKeys`/`dbUtils`/`sqlcipher`/`wal` modules implement the page
  layout, PBKDF2/HMAC constants, per-DB key resolution, WAL validation,
  and page-1 verification described by Phases 6-8. The current key ring
  is v2 with 20/20 coverage and no passphrase, matching the 4.2.0.53
  baseline.
- The key-acquisition layer (Config.Cipher memory scan, Phases 1-6) is
  not inside the data service. The external MIT `wdecode` CLI produces
  the key ring. Use its default Config.Cipher scan; do not use hook or
  injection, which the replication prompt prohibits.
- Preflight and coverage status are implemented: `keys.status` verifies
  every DB's page-1 HMAC, re-verifies when the key ring or DB files
  change, reports layer/matched/total/missing/invalid/skipped, and
  fails closed for session/contact/message. Sessions/messages include
  the coverage; an empty message page with partial message coverage
  returns `WECHAT_KEY_PARTIAL`.
- Remaining gaps: moving the spike key-file path into host secrets with
  explicit consent; real-mode packaging; and moving the image-key file
  used by S4 into host secrets.

Limitations:

- Real-mode packaging (`fzstd`/`exceljs`/`silk-wasm` in the staged
  service) is pending; the packaged fixture path is unchanged.
- The key ring and decrypted copies live outside the repository; no
  titles, content, or keys are included here.

## 5. S4 — Media decode and delivery

Result: **pass for image and voice decode/delivery; in-app playback
pending a conversation UI**.

The service maps image and voice rows to `mediaId`/`mediaKind` on
`messages.list`, then serves `media.get`:

```text
messages.list -> mediaId "srv:<serverId>" or "<sessionId>:<localId>"
media.get    -> media descriptor cache
             -> image: packed-info .dat hint -> media index -> DAT decode
             -> voice: media_*.db VoiceInfo -> SILK -> WAV
             -> bounded data URL to the renderer
```

Evidence:

```text
PASS S4-media {"sessions":52,"imageCandidates":49,"voiceCandidates":5,
"image":{"mime":"image/jpeg","bytes":60762,"version":2,"tiers":4,
"sourceBytes":60793,"saved":"<LOCALAPPDATA>/pi-wechat-test/s4-service-image.jpg"},
"voice":{"mime":"audio/wav","bytes":287084,
"saved":"<LOCALAPPDATA>/pi-wechat-test/s4-service-voice.wav"}}
```

- Image: the packed-info hint selected the cached `.dat`; four quality
  tiers were present and the largest was decoded (DAT version 2). The
  decoded bytes pass the image magic check; the delivery cap is 8 MiB.
- Voice: `VoiceInfo` was read by `svr_id` or `local_id`/`create_time`;
  SILK decoded to 24 kHz PCM and was wrapped as WAV; the delivery cap is
  10 MiB.
- Media descriptors live in the service process and require a prior
  `messages.list`; nothing is persisted.
- Video messages map to `mediaKind: "video"` but return
  `WECHAT_MEDIA_UNSUPPORTED`.
- Image keys are read from a local file outside the repository; a
  missing or incomplete file fails with `WECHAT_IMAGE_KEY_REQUIRED`.

Limitations:

- The renderer receives and can save the data URL, but no app UI renders
  the image or plays the audio yet. The S4 checklist render/play item
  remains P1 work.
- Data URLs are bounded but not streamed; large video is out of scope.
- The acceptance saves one image and one voice sample outside the
  repository; no content, titles, or keys are printed.

## 6. S5 — IPC vertical slice

Result: **pass with fixture data**.

Path:

```text
renderer (window.piDesktop.invoke)
  -> pi-desktop/wechat/sessions.list
  -> Electron Main (wechat-service.ts)
  -> utilityProcess (packages/wechat-data/src/service.cjs)
  -> in-memory SQLite fixture
  -> typed Result back to the renderer
```

Observed result:

```json
{
  "sessions": [
    { "id": "group-product", "title": "产品交流群", "kind": "group", "unread": 3 },
    { "id": "direct-customer-a", "title": "客户 A", "kind": "direct", "unread": 1 },
    { "id": "official-notice", "title": "公众号通知", "kind": "official", "unread": 0 }
  ]
}
```

`messages.list` returned the three fixture messages for
`group-product`. Both calls used the common `Result<T>` envelope.

Evidence: CDP evaluation against the running renderer at the isolated
spike profile; service and host logs showed a clean boot.

Limitations:

- The fixture service uses an in-memory database and has no WeChat
  connection, key handling, consent, path scope, or media path.
- The IPC channels are spike-only and are removed when P1 introduces
  the host-owned `wechat` contract.

## 7. S6 — Agent tool vertical slice

Result: **pass with scope limit**.

The built-in `spike.wechat` plugin declares a read-only `list_sessions`
agent tool with `risk: "low"` and the `agent.tool.register` permission.
It registered as:

```json
{
  "fullName": "plugin_spike_wechat_list_sessions",
  "pluginId": "spike.wechat",
  "name": "list_sessions",
  "description": "List fixture WeChat sessions for the P0 spike.",
  "risk": "low",
  "planSafeActions": []
}
```

Execution through the registered plugin tool returned:

```json
{
  "ok": true,
  "source": "fixture",
  "pluginId": "spike.wechat",
  "sessions": [
    { "id": "group-product", "title": "产品交流群", "kind": "group" },
    { "id": "direct-customer-a", "title": "客户 A", "kind": "direct" },
    { "id": "official-notice", "title": "公众号通知", "kind": "official" }
  ]
}
```

The descriptor is the same shape added to `pluginTools` in the session
launch path, so the agent tool declaration seam is covered.

One integration defect was found and fixed during the spike: the plugin
entry was named `main.js` inside a package whose nearest `package.json`
has `"type": "module"`, so Node loaded it as ESM and the CommonJS
`module.exports` failed with `PLUGIN_LOAD_FAILED`. Renaming it to
`main.cjs` and updating the manifest fixed the load.

Scope limit: this probe executed the registered plugin tool directly
through the plugin runtime. It did not run a model turn and did not
exercise host-core `tools.execute` dispatch. The host-core `plugin_*`
dispatch is existing PI behavior; a model-initiated call and the final
host-owned `wechat` provider remain P1.

## 8. S8 — Consent and path scope

Result: **pass, with one skipped host case**.

The fixture service receives a selected root through
`PI_WECHAT_DATA_ROOT`. The acceptance script sets
`PI_SPIKE_WECHAT_ROOT`; the production consent UI replaces this in P1.
Reads go through `packages/wechat-data/src/scope.cjs`.

Policy:

- The root is canonicalized with realpath.
- Requests must be relative; absolute paths are refused.
- Lexical `..` escapes are refused before filesystem access.
- The resolved realpath must remain inside the root, so a symlink that
  points outside is refused.
- Only regular files are readable; reads are capped at 64 KiB.
- `scope.status` reports `configured` and `readOnly: true`.
- Error messages are generic; file content is never logged.

Evidence:

- Unit tests: `pnpm --filter @pi-desktop/wechat-data test` -> 8 tests,
  7 pass, 1 skipped (symlink creation is unavailable on this Windows
  host).
- Acceptance: `node spikes/wechat-data-service/accept-s5s6.mjs` ->
  `PASS S5/S6/S8 {"sessions":3,"messages":3,"tool":"plugin_spike_wechat_list_sessions","toolSessions":3,"scope":"read-only","symlink":"skipped"}`.
- Covered negatives: traversal, absolute path, missing file, oversized
  file (`WECHAT_PERMISSION_DENIED`, `WECHAT_FILE_NOT_FOUND`,
  `WECHAT_FILE_TOO_LARGE`).
- The symlink-escape test exists in both the unit and acceptance paths
  but is skipped on this host; rerun it where symlink creation is
  available.

Limitation: the root is supplied by a spike environment variable, not
the final consent UI. The path behavior is covered; the user-facing
consent flow and the real WeChat root remain S3/P1 work.

## 9. S9 — Packaged fixture service

Result: **local unpacked pass; clean-VM validation pending**.

The unpacked Windows package now includes the fixture service, its
native prebuild, the built-in spike plugin, the host binary, and the
sidecar bundle. The packaged executable passes the same S5/S6/S8 gate.

Packaging path:

- `stage-packaged-service.mjs` copies `service.cjs`, `scope.cjs`, and
  the `better-sqlite3-multiple-ciphers` package under
  `resources/wechat-data/vendor/`. The service falls back to the vendor
  path when normal module resolution is unavailable.
- `electron-builder --dir` output used a short external path
  (`D:/pi-s9-release-2/win-unpacked`); an in-worktree output hit an
  EPERM/long-path rename.
- Present resources: `wechat-data/src/service.cjs`,
  `wechat-data/vendor/better-sqlite3-multiple-ciphers/prebuilds/win32-x64.node`,
  `plugins/spike.wechat/main.cjs`, `bin/pi-desktop-host-core.exe`, and
  `agent-runtime/sidecar.js`.

Evidence:

```text
PASS S5/S6/S8 {"sessions":3,"messages":3,"tool":"plugin_spike_wechat_list_sessions","toolSessions":3,"scope":"read-only","symlink":"skipped","packaged":true}
```

Limitations:

- Local unpacked verification only; no clean VM.
- The local package used the primary debug host-core binary copied to
  `target/release`, not a release host build.
- Installer signing and update metadata were not exercised.
- The native module is under `vendor/` because `extraResources` filtered
  a nested `node_modules` directory.

## 10. Not run

| Item | Blocker |
|---|---|
| S4 in-app render/play | Conversation UI; decode and renderer delivery are proven |
| S7 performance baseline | Reference profile and measurement harness |
| S9 real-mode packaging and clean VM | Stage real-reader deps, build the release installer, and run on a clean VM |

## 11. Go/no-go

- S1/S2/S3/S4/S5/S6/S8/local S9: **go**, with the S3, S4, S6, S8, and
  S9 scope notes above. S4 covers decode and renderer delivery; in-app
  playback depends on the P1 conversation UI.
- S4 in-app playback, S7, and real-mode/clean-VM S9: pending a
  conversation UI, performance measurement, and a clean-VM release
  package.
- ADR 0348 remains **Proposed** until real-mode/clean-VM S9 completes.

## 12. Next steps

1. Render images and play audio in the conversation UI when it lands,
   and run S7 performance on the integrated service.
2. Stage the real-reader dependencies and build the release installer;
   run it on a clean VM with signing and update metadata.
3. Rerun the symlink-escape case on a host with symlink creation
   available.
4. In P1, replace the spike IPC channels and plugin tool with the
   host-owned `wechat` provider, and add a model-initiated tool-call
   test using the existing mock-provider harness.
