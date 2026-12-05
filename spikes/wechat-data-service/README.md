# WeChat Data Service Packaging Harness (P0 S2/S9, retired)

Historical P0 harness for the data-service spike. P1-A did **not** change
packaging: `apps/desktop/package.json` already packages the generated
`apps/desktop/resources/wechat-data` directory when present, but this staging
script predates the P1-A service files, so it cannot yet produce a directory
that matches the live service entry chain. The fixture/probe acceptance
scripts that used to live here (`accept-s5s6.mjs`, `accept-s3.mjs`,
`accept-s4.mjs`, `main.cjs`, `service.cjs`) were removed with the spike
product path; the P1-A acceptance commands are
`node scripts/e2e-wechat-tools.mjs` (fixture model tool) and
`node scripts/wechat/accept-real-tools.mjs` (manual, authorized real account).

What remains is the pending packaging work:

- `package.json` / `package-lock.json` pin the flat
  `better-sqlite3-multiple-ciphers` install so the staging script can copy a
  prebuilt native module.
- `stage-packaged-service.mjs` copies `service.cjs`, `scope.cjs`, and the
  native module into `apps/desktop/resources/wechat-data`.

The staging script predates P1-A and must be extended before it is used again:

1. Copy `handler.cjs`, `real.cjs`, and `key-ring.cjs` in addition to
   `service.cjs`/`scope.cjs`.
2. Stage the vendored `wdecode` reader and its runtime dependencies
   (`fzstd`, `exceljs`, `silk-wasm`, plus `vendor/wx-decode`).
3. Re-run the packaged acceptance gate from the P0 report/SOP only after the
   staged tree matches the live `packages/wechat-data/src` entry chain.

Before running the script, install its flat dependency once (the script reads
`spikes/wechat-data-service/node_modules`):

```bash
npm install
```

Do not use this directory to run a real WeChat account; the P1-A real-account
harness lives in `scripts/wechat/accept-real-tools.mjs`.
