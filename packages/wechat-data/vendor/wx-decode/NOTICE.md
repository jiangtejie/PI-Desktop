# Third-party notice

`packages/wechat-data/vendor/wx-decode` contains the MIT-licensed
`wdecode` build from https://github.com/jiangtejie/wx-decode (version
0.0.5). It is vendored for the P0 spike to provide read-only WeChat
database discovery, decryption, and session/message reading.

The upstream `LICENSE` is included. This vendored copy is temporary
spike code; the P1 data service is expected to own the minimal reader
surface instead of loading the whole CLI distribution.

Local patch: `getMessagesData` in the vendored `dist/dbExplorer.js`
also returns `createTime`, `localId`, and `serverId` so the data
service can expose stable message identity and timestamps.
