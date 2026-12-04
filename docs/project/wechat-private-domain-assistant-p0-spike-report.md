# WeChat Private-Domain Assistant — P0 Spike Report

- Status: Partial (S1-S6 complete; S3/S4/S7/S8/S9 pending)
- Date: 2026-12-04
- Spec: [P0 specification](../spec/01-product/04-wechat-private-domain-assistant.md)
- ADR: [ADR 0348](../adr/0348-wechat-data-service-ownership.md)
- Spike branch: `spike/wechat-assistant-p0`, docs base `95e700ba9`, S5/S6 harness `bacb63b1d`
- Environment: Windows 10.0.26300 x64, Electron `43.6.0`, Electron Node `24.20.0`, ABI modules `148`

## 1. Summary

S1, S2, S5, and S6 pass. The fixture path is now proven end to end
between the renderer, Main, and a data-service utility process, and the
fixture agent tool is registered and executable.

S5: `pi-desktop/wechat/sessions.list` and `messages.list` reached the
utility-process fixture service through Main and returned SQLite rows to
the renderer.

S6: the built-in `spike.wechat` plugin registered
`plugin_spike_wechat_list_sessions` and executed it with fixture data.
This proves the declaration list used by the agent launch and the
plugin execution path. It does **not** prove a model-initiated tool call
or the host-core `tools.execute` dispatch; those remain P1 work.

S3, S4, S7, S8, and S9 remain pending on an authorized test account and
data directory, media handling, and packaging. No WeChat data was read
for this report.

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
installer packaging (S9) or encrypted WeChat database opens (S3).

## 4. S5 — IPC vertical slice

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

## 5. S6 — Agent tool vertical slice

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

## 6. Not run

| Item | Blocker |
|---|---|
| S3 discovery/key/decrypt/read | Authorized test account and data directory |
| S4 parse and media rendering | S3 data plus a native media path |
| S7 performance baseline | S3 reference data |
| S8 consent/security negatives | Service root and path-scope implementation |
| S9 clean-VM packaging | Installer with the service and prebuild |

## 7. Go/no-go

- S1/S2/S5/S6: **go**, with the S6 scope limit above.
- S3/S4/S7/S8/S9: pending the test account/data and the remaining
  implementation slices.
- ADR 0348 remains **Proposed** until S3/S4 confirm encrypted WeChat
  access and S9 confirms packaging.

## 8. Next steps

1. Provide an authorized test WeChat account and data directory, then
   run S3 and S4.
2. Add consent and path-scope enforcement, then run S8.
3. Record the S7 measurement table from the reference profile.
4. Package the service and prebuild, then run S9 on a clean VM.
5. In P1, replace the spike IPC channels and plugin tool with the
   host-owned `wechat` provider, and add a model-initiated tool-call
   test using the existing mock-provider harness.
