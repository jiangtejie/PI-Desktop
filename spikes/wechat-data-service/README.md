# WeChat Data Service Spike (P0 S2)

Throwaway harness for the P0 spike. It proves that Electron 43 can run a
`utilityProcess` that loads `better-sqlite3-multiple-ciphers` at the Electron
ABI and executes a query. It is not production code.

## Setup

```bash
npm install
npm rebuild better-sqlite3-multiple-ciphers --runtime=electron --target=43.6.0 --dist-url=https://npmmirror.com/mirrors/electron/
```

If `npm rebuild` cannot produce an Electron 43 binary, use the repository's
`electron-rebuild`:

```bash
../../node_modules/.bin/electron-rebuild -f -w better-sqlite3-multiple-ciphers -v 43.6.0
```

## Run

Use the Electron binary from the primary checkout:

```bash
../../../apps/desktop/node_modules/electron/dist/electron.exe .
```

The result is written to `result.json` and printed as `SPIKE_RESULT ...`.

## Expected

`ok: true`, with the module version, SQLite version, a row from the probe
table, and Electron/Node ABI versions. A failure is a valid spike result and
must be recorded with the full error and the attempted fallback.
