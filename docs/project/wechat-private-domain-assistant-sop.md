# WeChat Private-Domain Assistant — Local SOP

- Status: Active for the P0 spike and P1 slices
- Date: 2026-12-04
- Spec: [P0 specification](../spec/01-product/04-wechat-private-domain-assistant.md)
- ADR: [ADR 0348](../adr/0348-wechat-data-service-ownership.md)
- Checklist: [P0 spike checklist](wechat-private-domain-assistant-p0-spike.md)
- Report: [P0 spike report](wechat-private-domain-assistant-p0-spike-report.md)

## 1. Purpose

Run each slice as one small, reviewable step with a repeatable local
acceptance gate. Keep the spike branch throwaway and the docs branch as
the retained record. Never use real WeChat data or a real provider
without explicit authorization.

## 2. Branches and worktrees

| Purpose | Branch | Worktree |
|---|---|---|
| Spec, ADR, SOP, report | `docs/wechat-assistant-<step>` | `worktrees/p0-wechat-assistant-<step>` |
| Throwaway fixture harness and acceptance scripts | `spike/wechat-assistant-p0` | `worktrees/p0-wechat-assistant-spike` |

The S9 record uses `docs/wechat-assistant-s9`. Merged record branches
are removed after local `main` is synchronized.

The primary checkout and `main` remain coordination surfaces. Do not
develop in them.

## 3. Environment

Prerequisites:

- Node `>=22.19`.
- pnpm `12.8.1` from `packageManager`.
- Electron `43.6.0`.
- Rust host-core binary.

If the global pnpm shim is stale, use a temporary corepack shim:

```bash
mkdir -p /tmp/pi-pnpm-shim
corepack enable --install-directory /tmp/pi-pnpm-shim pnpm
PATH="/tmp/pi-pnpm-shim:$PATH" pnpm --version
```

If the Electron binary is missing:

```bash
cd apps/desktop/node_modules/electron
ELECTRON_MIRROR=https://cdn.npmmirror.com/binaries/electron/ node install.js
```

The acceptance script resolves the Electron and host-core binaries from
the spike worktree first, then from the primary checkout
(`worktrees/<spike>/../..`). Override with `PI_SPIKE_ELECTRON` and
`PI_SPIKE_HOST_BIN` when needed. These overrides belonged to the retired P0
harness scripts; the P1-A E2E uses `PI_DESKTOP_HOST_BIN` only.

## 4. Build

> **P1-A retirement note (2026-12-04).** This section is the historical P0
> spike build. P1-A builds and validates from the repository root; the current
> commands are in §5.1 (`pnpm build:js`, `node scripts/e2e-wechat-tools.mjs`,
> and the package test commands).

Run from the spike worktree. `--ignore-scripts` avoids a second Electron
download and the app postinstall; the Electron binary comes from the
primary checkout.

```bash
PATH="/tmp/pi-pnpm-shim:$PATH" pnpm install --ignore-scripts
PATH="/tmp/pi-pnpm-shim:$PATH" pnpm --filter "@pi-desktop/desktop^..." build
PATH="/tmp/pi-pnpm-shim:$PATH" pnpm --filter @pi-desktop/desktop build
PATH="/tmp/pi-pnpm-shim:$PATH" pnpm --filter @pi-desktop/desktop typecheck
PATH="/tmp/pi-pnpm-shim:$PATH" pnpm --filter @pi-desktop/wechat-data test
```

S9 local unpacked packaging (run from the spike worktree):

```bash
node spikes/wechat-data-service/stage-packaged-service.mjs
PATH="/tmp/pi-pnpm-shim:$PATH" pnpm --filter @pi-desktop/agent-runtime bundle
mkdir -p target/release
cp ../../target/debug/pi-desktop-host-core.exe target/release/
ELECTRON_MIRROR=https://cdn.npmmirror.com/binaries/electron/ \
PATH="/tmp/pi-pnpm-shim:$PATH" pnpm --filter @pi-desktop/desktop exec electron-builder --dir -c.directories.output=D:/pi-s9-release-2
```

The debug host copy is a local S9 shortcut. A release package still
needs the release host build. The staging script also required the S2
harness `node_modules`; `npm install` in `spikes/wechat-data-service`
was needed when it was missing.

Record the reason whenever `pnpm install` or a native rebuild is needed:
the host environment is missing a dependency or is incompatible.

## 5. Acceptance

> **P1-A retirement note (2026-12-04).** The P0 spike plugin, the plugin-tool
> probe, `files.read`, and the `PI_SPIKE_*` / `PI_WECHAT_*` environment
> fallbacks are removed from the product. The harness files
> `spikes/wechat-data-service/accept-s5s6.mjs`, `accept-s3.mjs`,
> `accept-s4.mjs`, `main.cjs`, and `service.cjs` were deleted with them.
> Every command in this section that names those files is historical and must
> not be run. Use the P1-A commands in §5.1 instead.

Run the automated S5/S6/S8 fixture gate:

```bash
cd <spike-worktree>
node spikes/wechat-data-service/accept-s5s6.mjs
```

Expected:

```text
PASS S5/S6/S8 {"sessions":3,"messages":3,"tool":"plugin_spike_wechat_list_sessions","toolSessions":3,"scope":"read-only","symlink":"skipped"}
EXIT:0
```

The script:

1. Creates an isolated profile, a fixture WeChat root, an outside file,
   and a symlink when the host allows it.
2. Launches the built app with `--remote-debugging-port` and
   `PI_SPIKE_WECHAT_ROOT`.
3. Waits for the renderer.
4. Calls `pi-desktop/wechat/sessions.list`,
   `pi-desktop/wechat/messages.list`, the plugin-tool probe,
   `scope.status`, and `files.read` through `window.piDesktop.invoke`.
5. Asserts 3 fixture sessions, 3 fixture messages, the registered
   `plugin_spike_wechat_list_sessions` descriptor, 3 fixture sessions
   from the tool execution, a read-only configured scope, valid reads,
   and the S8 negative cases below.
6. Quits the app, cleans up on success, and keeps the profile and
   `app.log` on failure.

S8 negative cases:

- `../outside/outside.txt` -> `WECHAT_PERMISSION_DENIED`
- An absolute path outside the root -> `WECHAT_PERMISSION_DENIED`
- `missing.txt` -> `WECHAT_FILE_NOT_FOUND`
- A file above the 64 KiB read cap -> `WECHAT_FILE_TOO_LARGE`
- A symlink that points outside the root -> `WECHAT_PERMISSION_DENIED`
  when symlink creation is available; otherwise reported as skipped.

Packaged acceptance (retired with P1-A: the script no longer exists):

```bash
PI_SPIKE_APP_EXE="D:/pi-s9-release-2/win-unpacked/PI-Desktop.exe" \
PI_SPIKE_CDP_PORT=9335 \
node spikes/wechat-data-service/accept-s5s6.mjs
```

Expected: `PASS S5/S6/S8 {... "packaged":true}`. `PI_SPIKE_APP_EXE`
launches the unpacked executable and uses its bundled host, sidecar,
service, and plugin; no host environment override is set.

Real service acceptance (S3; retired with P1-A: the script no longer exists,
use §5.1 instead):

```bash
PI_S3_ACCOUNT_DIR=<account-dir> \
PI_S3_KEYS_FILE=<key-ring.json> \
node spikes/wechat-data-service/accept-s3.mjs
```

Expected:
`PASS S3-real {"sessions":20,"messages":20,...,"key":{"layer":"db-keys","matched":20,"total":20,"version":2}}`.
The service uses the vendored MIT `wdecode` reader; the key-ring and
account paths stay outside the repository and no titles or message
content are printed. `keys.status` runs the page-1 HMAC preflight for
all databases and fails closed when session/contact/message keys are
not verified. `pnpm install --ignore-scripts` installed the reader
dependencies (`fzstd`, `exceljs`, `silk-wasm`). The fixture gate above
remains the default regression.

S3 UI comparison: a 17-message private sample (the readable set for
that session) matched the WeChat UI by time, sender, and type and was
confirmed by the user. The contact name and content are withheld.

Key-ring alignment with `replication-prompt.md`:

- Current key ring: version 2, 20 per-database keys, 20/20 `.db`
  labels, no passphrase (dbkey layer). This matches the prompt's
  4.2.0.53 baseline.
- Aligned: the vendored `dbKeys`/`dbUtils`/`sqlcipher`/`wal` modules
  implement the page layout, PBKDF2/HMAC constants, per-DB resolution,
  WAL validation, and page-1 verification from Phases 6-8.
- Key acquisition stays outside the data service. Use the MIT
  `wdecode` default Config.Cipher scan; do not use hook or injection,
  which the replication prompt prohibits.
- Preflight and coverage status are implemented: `keys.status` verifies
  every DB's page-1 HMAC, re-verifies when the key ring or DB files
  change, reports `layer/matched/total/missing/invalid/skipped`, and
  fails closed for session/contact/message. Sessions/messages include
  coverage; an empty message page with partial message coverage returns
  `WECHAT_KEY_PARTIAL`.
- Remaining improvements: move the spike key-file path into host secrets
  with explicit consent; real-mode packaging; and move the S4 image-key
  file into host secrets. The image-key chain itself is implemented.

Real-account verification (S3, external MIT `wdecode` CLI):

```bash
# Key ring and decrypted copies stay outside the repository.
node bin/wdecode.js --keys <local-keyring.json> decrypt-db <session.db> <temp-out>
node bin/wdecode.js --keys <local-keyring.json> decrypt-db <message_0.db> <temp-out>
```

Read only the schema and counts from the decrypted copies. Never print
message content, titles, wxids, or key values. Version 1 and version 2
key rings are supported; WAL frames are applied by the tool.

Real media acceptance (S4; retired with P1-A: the script no longer exists,
use §5.1 instead):

```bash
PI_S4_ACCOUNT_DIR=<account-dir> \
PI_S4_KEYS_FILE=<key-ring.json> \
PI_S4_IMAGE_KEYS_FILE=<image-keys.json> \
node spikes/wechat-data-service/accept-s4.mjs
```

Expected:
`PASS S4-media {"sessions":52,"imageCandidates":49,"voiceCandidates":5,"image":{"mime":"image/jpeg","bytes":60762,"version":2,"tiers":4,"sourceBytes":60793,"saved":"..."},"voice":{"mime":"audio/wav","bytes":287084,"saved":"..."}}`.

Image keys come from the MIT `wdecode keys <account> --json` output
(`image.xorKey` and `image.aesKey`), stored in a local JSON file outside
the repository. Do not print, commit, or paste the values. The file
shape is `{"xorKey": <number>, "aesKey": "<16 chars>"}`.

S4 behavior:

- `messages.list` attaches `mediaId`/`mediaKind` and caches the
  descriptor in the service process; `media.get` needs a prior
  `messages.list` in the same service session.
- Image: the packed-info hint selects cached `.dat` candidates; the
  largest quality tier is decrypted (DAT V1/V2) and checked for an image
  magic; delivery is capped at 8 MiB.
- Voice: `VoiceInfo` is read from `media_*.db` by `svr_id`, or by
  `local_id` + `create_time`; SILK is decoded to 24 kHz PCM and wrapped
  as WAV; delivery is capped at 10 MiB.
- Video maps to `mediaKind: "video"` and returns
  `WECHAT_MEDIA_UNSUPPORTED`.
- The acceptance saves one image and one WAV under
  `%LOCALAPPDATA%/pi-wechat-test` (override `PI_S4_OUT_DIR`); both are
  outside the repository. It does not render or play them in the app.
- In-app rendering/playback remains pending a conversation UI; the
  data-service decode and renderer delivery are proven.

Optional manual launch:

```bash
PROFILE="$LOCALAPPDATA/pi-wechat-spike-profile-$(date +%s)"
mkdir -p "$PROFILE/data" "$PROFILE/userdata"
cd apps/desktop
PI_DESKTOP_DATA_DIR="$PROFILE/data" \
PI_DESKTOP_HOST_BIN="<host-core>" \
"<electron>" --remote-debugging-port=9333 --user-data-dir="$PROFILE/userdata" .
```

## 5.1 P1-A acceptance commands

Fixture model tool (no Electron, service, or real account data):

```bash
pnpm build:js
node scripts/e2e-wechat-tools.mjs
```

Expected: four `PASS` lines — `wechat.execute` returns fixture sessions, a
resolve-side refusal answers `TOOL_TURN_CANCELLED` without executing, a turn
cancelled before dispatch emits no `wechat.execute`, and all three fixed
declarations stay on every request. (Main's `isTurnDispatchable` gate itself
is covered by `apps/desktop/test/wechat-execute-notification.test.mjs`.)

Service and connection tests:

```bash
pnpm --filter @pi-desktop/wechat-data test
node --test apps/desktop/test/wechat-connection.test.mjs apps/desktop/test/wechat-service-env.test.mjs
```

Real-account acceptance (manual; run only with explicit user authorization):

```bash
PI_WECHAT_TEST_ACCOUNT=<account-dir-or-db_storage> \
PI_WECHAT_TEST_KEYS=<key-ring.json> \
PI_WECHAT_TEST_IMAGE_KEYS=<image-keys.json> \
node scripts/wechat/accept-real-tools.mjs
```

Expected: `PASS: {...}` with redacted session/message counts, coverage within
its total, and thumbnail-or-metadata media delivery. The script connects the
handler in real mode only; it opens no dialog or renderer, writes no decrypted
copy, and prints no key value or message text. The account, key-ring, and
image-key files stay outside the repository.

Real-mode packaging is still pending. `spikes/wechat-data-service/
stage-packaged-service.mjs` predates P1-A and must be extended with
`handler.cjs`, `real.cjs`, `key-ring.cjs`, and the vendored reader dependencies
before it is used again; see that directory's README.

## 6. Definition of done for one step

- The slice has an explicit acceptance statement.
- Build and typecheck pass.
- The automated acceptance gate passes, or the manual evidence is
  recorded with the exact commands.
- Packaging slices also pass the packaged acceptance gate and record
  the release-host / clean-VM gap.
- The result is added to the P0 spike report with:
  step id, branch and commit, commands, result, limitations, next step.
- No leftover Electron or host-core processes remain.
- No real WeChat data, keys, contacts, or message bodies are committed or
  written to logs.
- Patches stay inside the slice; no unrelated cleanup.

## 7. Evidence template

```text
Step:
Branch/commit:
Commands:
Result: PASS | FAIL
Evidence:
Limitations:
Next:
```

## 8. Current queue

| Item | Requires | Status |
|---|---|---|
| S1 baseline boot | Built app | PASS |
| S2 utilityProcess + native module | Built app | PASS |
| S5 fixture IPC | Fixture service | PASS |
| S6 fixture plugin tool | Fixture plugin | PASS (declaration + execution only) |
| S8 consent and path scope | Service root implementation | PASS (symlink case skipped on this host) |
| S9 unpacked packaging | Service + native module | PASS (local) |
| S3 external real-account verification | Authorized test account + key ring | PASS (`wdecode`) |
| S3 data-service integration | Real sessions/messages via vendored `wdecode` | PASS |
| S3 UI comparison | 17-message private sample vs WeChat UI | PASS (user-confirmed) |
| Key-ring preflight and coverage status | Page-1 HMAC for all DBs; fail closed on required DBs | PASS (20/20, v2) |
| S4 media decode and delivery | Image `.dat` + SILK voice through `media.get` | PASS (image + voice; renderer data URLs) |
| S4 in-app render/play | Conversation UI | Next (P1) |
| S7 performance | Reference profile | Next |
| S9 real-mode packaging + clean VM | Reader deps + release installer + clean VM | Pending |

## 9. Troubleshooting

| Symptom | Action |
|---|---|
| `pnpm` version mismatch | Use the temporary corepack shim above |
| Electron binary missing | Run `node install.js` with the CDN mirror |
| `PLUGIN_LOAD_FAILED` with `module is not defined` | Historical P0 plugin; the spike plugin is retired with P1-A. |
| CDP port occupied | Historical P0 spike acceptance only; the P1-A fixture E2E uses an ephemeral localhost port. |
| App exits early | Inspect the kept profile's `app.log` and the user-data logs |
| Leftover processes | Stop only the processes whose command line contains the test worktree path |
| Host binary missing | Build `host-core`, or point `PI_DESKTOP_HOST_BIN` at another candidate binary |
| Symlink-escape test skipped | Historical P0 path-scope acceptance; the service still enforces a read-only realpath-contained root. |
| `extraResources` drops nested `node_modules` | Stage the native module under `vendor/` and use the service fallback |
| electron-builder EPERM renaming `win-unpacked.tmp` | Use a short external output path (`-c.directories.output=D:/pi-s9-release-2`) |
| Packaging downloads Electron | Set `ELECTRON_MIRROR=https://cdn.npmmirror.com/binaries/electron/` |
| Key ring is version 1 or 2 | Both are supported; the current ring is v2 with 20/20 labels; labels resolve by suffix |
| WAL frames are reported as applied | Expected for a live WeChat database; the tool merges them before SQLite reads |
| Vendor dist fails with `Cannot find module './fsUtils'` | Keep the vendored `package.json` with `"type": "commonjs"` so the dist is not treated as ESM |
| `node:sqlite` ExperimentalWarning | Expected on this Node runtime; the reader works |
| Real mode fails in the packaged app | Stage `fzstd`/`exceljs`/`silk-wasm` with the service; real-mode packaging is still pending |
| `WECHAT_IMAGE_KEY_REQUIRED` | Import image keys in Settings → WeChat. The `PI_S4_IMAGE_KEYS_FILE` / `PI_WECHAT_IMAGE_KEYS_FILE` environment path was retired with the spike. |
| `media.get` returns `NOT_FOUND` | Call `messages.list` first in the same service process so the descriptor cache is populated |
| `WECHAT_MEDIA_UNAVAILABLE` for an image | The `.dat` is not cached locally; open the image in WeChat once, then retry |
| `WECHAT_MEDIA_UNAVAILABLE` for voice | Check `media_*.db` coverage and that `VoiceInfo` has the `svr_id` or `local_id` + `create_time` row |
| `WECHAT_MEDIA_UNSUPPORTED` for video | Expected; video rendering is out of P0 scope |

## 10. Security rules

- Fixture data only until an authorized test account is provided.
- Do not commit keys, real contacts, message bodies, or media.
- Key rings, image-key files, decrypted database copies, and decoded
  media samples stay outside the repository; delete decrypted copies
  after the step that needed them.
- Read-only in P0; no sending.
- No background network egress; AI calls remain PI providers only.
- Windows-only WeChat capability; other platforms show an explicit
  unsupported state.

## 11. Change log

- 2026-12-04: Initial local SOP; S5/S6 acceptance automated.
- 2026-12-04: S8 path-scope policy, unit tests, and acceptance; the
  symlink-escape case is skipped on this host.
- 2026-12-04: S9 local unpacked packaging and packaged acceptance;
  clean-VM and release-host validation remain pending.
- 2026-12-04: S3 real-account verification with the MIT `wdecode` CLI;
  key ring, session/message counts, and recent-session time verified.
- 2026-12-04: S3 data-service integration: real `sessions.list` and
  `messages.list` through the vendored MIT `wdecode` reader; 20-session
  and 20-message acceptance passed, fixture regression passed.
- 2026-12-04: S3 closed. A 17-message private sample matched the WeChat
  UI by time, sender, and type and was confirmed by the user. S4/S7 and
  real-mode packaging remain pending.
- 2026-12-04: Key-ring alignment review against `replication-prompt.md`:
  current ring v2/20/20, no passphrase; consumption/decryption phase
  aligned; acquisition remains external and hook-free.
- 2026-12-04: Key preflight implemented: `keys.status` verifies every
  DB's page-1 HMAC (20/20, v2), reports coverage, and fails closed for
  session/contact/message. Host-secret storage and real-mode packaging
  remain.
- 2026-12-04: S4 image/voice media decode and renderer delivery pass:
  49 image candidates and 5 voice candidates; JPEG 60,762 bytes with
  four tiers; WAV 287,084 bytes. In-app render/play remains pending a
  conversation UI.
