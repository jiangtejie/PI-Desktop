# Third-party notice

`packages/wechat-data/vendor/wx-decode` contains the MIT-licensed
`wdecode` data-read modules from https://github.com/jiangtejie/wx-decode
(version 0.0.5). The copy is trimmed to the reader closure: database
discovery, SQLCipher decryption, key-ring parsing, sessions/messages,
and media/export helpers. The CLI, key scanner, and Web UI modules are
not vendored; key acquisition remains the external `wdecode` tool.

The upstream `LICENSE` is included. This vendored copy is temporary
spike code; the P1 data service is expected to own the minimal reader
surface.

Local patch: `getMessagesData` in the vendored `dist/dbExplorer.js`
also returns `createTime`, `localId`, `serverId`, and `packedInfoBase64`
so the data service can expose stable message identity, timestamps, and
the media-file hint carried in `packed_info_data`.

Local patch: `searchFtsRowsData` in the vendored `dist/dbExplorer.js`
also returns `sessionIdRaw` (the raw session id from `name2id`) and
`sessionTitle` (the contact display name) on FTS hits, so the data
service can map message hits to stable session ids. `sessionId` keeps
its display-name meaning for the CLI.

Local patch: an additive `getMessagesAroundData` in the vendored
`dist/dbExplorer.js` returns a bounded window on both sides of a
millisecond timestamp by reading before/after rows from every message
table ref, merging across databases, and deduping by server id or
`localId|createTime`. Existing latest-message and CLI behavior are
unchanged.

Local patch: `getContactsData` and `contactColumns` also read the
optional `py_initial` and `quan_pin` contact columns when present, so the
data service can expose WeChat's own letter grouping and pinyin sort key
without guessing from the display name. Contact rows on builds without
those columns read them as null. The existing CLI display is unchanged.
