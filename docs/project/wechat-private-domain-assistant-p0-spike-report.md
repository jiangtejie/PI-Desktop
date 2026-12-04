# WeChat Private-Domain Assistant — P0 Spike Report

- Status: Partial (S1-S2 complete; S3-S9 pending)
- Date: 2026-12-04
- Spec: [P0 specification](../spec/01-product/04-wechat-private-domain-assistant.md)
- ADR: [ADR 0348](../adr/0348-wechat-data-service-ownership.md)
- Spike branch: `spike/wechat-assistant-p0`, based on the docs branch at `95e700ba9`
- Environment: Windows 10.0.26300 x64, Electron `43.6.0`, Electron Node `24.20.0`, ABI modules `148`

## 1. Summary

S1 and S2 pass. The main technical risk is retired:
`better-sqlite3-multiple-ciphers` `13.0.3` ships an N-API prebuild
(`win32-x64`) that loads in an Electron 43 `utilityProcess` without an
`electron-rebuild` pass. A probe table was created, inserted into, and
queried successfully inside the utility process.

S3-S9 remain pending. S3, S4, and S7 need an authorized test WeChat
account and data directory. S5 and S6 need the minimal service and IPC
slices. S9 needs the packaged installer. No WeChat data was read for
this report.

## 2. S1 — Fork baseline boots on Electron 43

Result: **pass**.

Evidence:

- The primary checkout at `fd226f4d6` booted with Electron `43.6.0`,
  app version `0.25.0-beta.2`, and host protocol `11`.
- Host-core handshake succeeded.
- The pi agent sidecar reported `ready (host-proxy mode)`.
- The main window was visible and rendered the shell.
- The spike branch differs from that commit only by documentation.

Deviation: the placeholder private-domain IA was not added in this
spike. S1 only verifies the baseline. The IA stub remains a P1 task;
the S1 checklist wording should be read as "baseline + no IA change"
for this round.

## 3. S2 — utilityProcess and native module

Result: **pass**.

Harness: `spikes/wechat-data-service` in the spike worktree. It is a
throwaway Electron app, not production code.

Commands:

```bash
cd spikes/wechat-data-service
npm install --no-audit --no-fund
../../../apps/desktop/node_modules/electron/dist/electron.exe .
```

Result:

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

Findings:

- `better-sqlite3-multiple-ciphers` `13.0.3` provides N-API prebuilds,
  including `prebuilds/win32-x64.node`. The Electron 43 utility process
  loaded and queried it without a native rebuild.
- The utility process reported Electron Node `24.20.0` and ABI modules
  `148`.
- A plaintext SQLite probe table worked. S3 must still verify encrypted
  WeChat database opens, page-level decryption, and multi-shard reads.

## 4. Not run

| Item | Blocker |
|---|---|
| S3 discovery/key/decrypt/read | Authorized test account and data directory |
| S4 parse and media rendering | S3 data plus a native media path |
| S5 IPC vertical slice | Minimal service and Main IPC slice |
| S6 agent tool vertical slice | Host-owned `wechat` tool provider seam |
| S7 performance baseline | S3 reference data |
| S8 consent/security negatives | Service root and path-scope implementation |
| S9 clean-VM packaging | Installer with the service and prebuild |

## 5. Go/no-go

- S1/S2: **go**.
- S3+: pending the test account/data and the minimal slices.
- No ADR change is required by S1/S2. ADR 0348 remains **Proposed**.

## 6. Next steps

1. Provide an authorized test WeChat account and data directory.
2. Implement the minimal service root and path scope, then run S3 and
   S4 against the test data.
3. Add the `pi-desktop/wechat/sessions.list` slice and the read-only
   `wechat_*` tool provider for S5 and S6.
4. Record the S7 measurement table and run S8 negatives.
5. Package the service and prebuild, then run S9 on a clean VM.
