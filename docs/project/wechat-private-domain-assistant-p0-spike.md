# WeChat Private-Domain Assistant — P0 Spike Checklist

- Status: Ready for execution after the P0 spec is approved
- Date: 2026-12-04
- Spec: [P0 specification](../spec/01-product/04-wechat-private-domain-assistant.md)
- ADR: [ADR 0348](../adr/0348-wechat-data-service-ownership.md)
- Timebox: 3-5 developer-days
- Environment: Windows 10/11 x64, Electron 43, an authorized test WeChat account and data directory

## 1. Rules

- Use a dedicated spike branch and worktree. No production code lands
  from this checklist.
- Use a test account and test data. Do not commit real message content,
  keys, contacts, media, or screenshots that contain personal data.
- The service is read-only. Do not write to WeChat databases.
- Record evidence for every item. "Works on my machine" is not evidence.
- A failed item with a documented fallback is acceptable. A failed item
  without a fallback is a no-go for the affected capability.

## 2. Preconditions

- [ ] P0 spec approved.
- [ ] Spike branch/worktree created from the spec branch.
- [ ] Baseline fork builds and boots on Electron 43.
- [ ] Authorized test WeChat account and data directory available.
- [ ] Target Windows and WeChat client versions recorded.
- [ ] Test data profile recorded: accounts, groups, sessions, messages,
      media volume, database size.
- [ ] Local logs and screenshots use a redaction rule before sharing.

## 3. Spikes

### S1. Fork baseline boots on Electron 43

- [ ] Build the thin fork with the placeholder private-domain IA.
- [ ] Launch it; confirm host-core handshake, pi agent sidecar, and the
      native shell.
- [ ] Record Electron, Node, Chromium, host protocol, and schema versions.

Evidence: build log, boot log, redacted screenshot.

Pass: the app boots cleanly and the private-domain navigation stub is
visible.

Fallback: none; this is the baseline gate.

### S2. Data service utility process and native module

- [ ] Start a minimal `packages/wechat-data` entry through Electron
      `utilityProcess.fork`.
- [ ] Load `better-sqlite3-multiple-ciphers` built for the Electron 43
      ABI.
- [ ] Open a test SQLite file and run one query inside the service.
- [ ] Record the module version, ABI, process PID, and parent PID.

Evidence: service boot log, module version/ABI, query result.

Pass: the service process starts, loads the native module, and queries.

Fallback: rebuild a prebuilt native module for Electron 43; if that
fails, evaluate a helper process or an N-API build and record the
decision. Do not fall back to Main-process database access.

### S3. WeChat database discovery, key, decrypt, read

- [ ] Discover candidate account directories.
- [ ] Import a test key and verify the page-1 HMAC.
- [ ] Open one encrypted shard read-only and list sessions.
- [ ] Read a 20-message sample and compare it with the WeChat UI.
- [ ] Verify multi-shard message reads.

Evidence: redacted counts, schema version, sample comparison notes,
multi-shard result.

Pass: sessions and the sample messages match the WeChat UI; multi-shard
reads work.

Fallback: if key verification fails, use a plaintext copy only to
validate parsing, and mark decryption as blocked. Do not ship a
plaintext-copy workflow as the product path.

### S4. Parse and media rendering

- [ ] Parse one text, one image, and one voice message.
- [ ] Decode the image `.dat` and record the available quality tiers.
- [ ] Decode SILK voice to a playable format.
- [ ] Deliver a thumbnail and one audio sample to the native renderer
      through the chosen media path (typed IPC to a blob URL, or a
      scoped custom protocol).
- [ ] Render the image and play the audio in the native UI.

Evidence: redacted screenshots, media tier, playback log.

Pass: image rendering and voice playback work in the native renderer.

Fallback: if a streamed media path is not viable in P0, use bounded
data URLs for thumbnails and defer large video. Record the limit.

### S5. IPC vertical slice

- [ ] Implement `pi-desktop/wechat/sessions.list` through Main to the
      service and back to the renderer.
- [ ] Return the common `Result<T>` envelope, including one structured
      error.
- [ ] Exercise timeout and cancellation.
- [ ] Record warm and cold latency.

Evidence: redacted request/response log, UI list, latency.

Pass: the renderer renders sessions from the service; the error and
timeout paths are observable.

Fallback: if the contract needs a shape change, record it before P1.

### S6. Agent tool vertical slice

- [ ] Register one read-only `wechat_*` tool through the host-owned
      tool provider.
- [ ] Ask the PI agent to list sessions or read a message page.
- [ ] Confirm host-core policy and the read-only risk/safe-action
      declaration.
- [ ] Confirm no second permission or persistence path exists.

Evidence: tool-call transcript (redacted), policy log, result.

Pass: the PI agent uses the tool and returns a correct result.

Fallback: if the host tool provider is too large for the spike,
validate with a dev-only tool and record the exact seam for P1.

### S7. Performance baseline

Use a reference profile: one account, about 100 groups, about 100k
messages, and a multi-GB media directory.

- [ ] Measure cold and warm session list.
- [ ] Measure first and next message page.
- [ ] Measure a common search query.
- [ ] Measure service startup and resident memory.
- [ ] Confirm the renderer main thread does not freeze during loads.

Provisional targets: no renderer freeze above 200 ms; warm message page
p95 below 500 ms; common search below 1 s; service memory below 512 MB.
Compare with the `syd` baseline and record both.

Evidence: measurement table, reference profile, comparison.

Pass: the service is usable at the reference profile with the
provisional targets, or a documented performance plan exists.

Fallback: set the product target from the measurement and record the
gap; do not hide a blocking regression.

### S8. Consent and security negatives

- [ ] The service refuses paths outside the user-selected root.
- [ ] The service refuses a symlink escape.
- [ ] Logs contain no message bodies, contacts, keys, or tokens.
- [ ] The service makes no network request.
- [ ] Non-Windows builds show an explicit unsupported state.

Evidence: negative test results, redacted log samples.

Pass: every negative case fails closed.

Fallback: none; a security negative failure blocks the capability.

### S9. Packaging on a clean VM

- [ ] Build the installer with the service and native module.
- [ ] Install on a clean Windows VM.
- [ ] Launch, connect to the test account, and read one session.
- [ ] Confirm the service starts and the native module loads without a
      separate runtime.
- [ ] Uninstall cleanly.

Evidence: installer hash, install log, launch log, redacted screenshot.

Pass: the packaged app works on a clean VM.

Fallback: document the missing packaging step and block release until
it is resolved.

## 4. Report template

Record the following in the spike report:

```text
Candidate commit:
Base main:
Electron / Node / Chromium:
Windows / WeChat versions:
Test data profile:
S1-S9 result: pass | fallback | fail
Measurements:
Artifacts (redacted):
Go/no-go:
Decisions needed / ADR amendments:
Follow-ups:
```

## 5. Exit criteria

- All S1-S9 items pass or have a documented fallback.
- The go/no-go decision is recorded.
- No production code leaves the spike branch.
- Any ADR amendment needed by the spike is identified.
- P1 can be planned without unresolved architecture questions.

## 6. Out of scope

- Sending, UIA injection, and reply automation.
- Issue extraction/settlement, reply suggestions, and team workflows.
- The complete native UI, onboarding, and settings.
- `syd` data migration.
- macOS and Linux WeChat capabilities.

## 7. Stop and rollback

- If S2 or S3 fails without a viable fallback, stop the spike and
  reassess the service placement before writing P1.
- If S8 fails, do not proceed regardless of the other results.
- Delete the spike branch/worktree after the report is recorded; the
  report and ADR updates are the only retained artifacts.
