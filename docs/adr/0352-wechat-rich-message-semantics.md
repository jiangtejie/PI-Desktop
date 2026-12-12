# ADR 0352: WeChat messages keep their rich semantics at read time

- Status: Accepted
- Date: 2026-12-12
- Related: [P1-A data path §5.2](../spec/01-product/05-wechat-assistant-p1a-data-path.md), [team console §4.3](../spec/01-product/06-wechat-team-console.md), [ADR 0348](0348-wechat-data-service-ownership.md), [ADR 0349](0349-host-owned-wechat-tool-provider.md), [ADR 0351](0351-wechat-issue-engine-read-only.md)

## Context

The WeChat data service flattened most non-text messages into `other` or a
raw appmsg XML body. Quotes lost the quoted context, merged forwards became
an opaque row, system events could look like customer messages to the waiting
rule and the issue engine, and transfer/red-packet/mini-program/live cards
and stickers had no semantic presentation. The operator and the read-only AI
tools therefore saw less of the conversation than WeChat itself shows.

Moect (GPL-3.0) demonstrates the value of rich local parsing. Its code is not
copied; this decision defines a clean-room, bounded projection in PI-Desktop's
existing read path.

## Decision

Extend the shared `WechatMessageSummary` with optional `quote`, `forward`,
`app`, `system`, `sticker`, and `displayText` fields, and the session summary
with an optional `lastMessageSemantic`. The existing `WechatMessageKind`
values, link/file cards, storage schema, and permissions do not change.

- The WeChat data service parses these fields at read time from bounded local
  appmsg/system content. No new database, migration, or background store is
  introduced.
- A quote keeps the quoted sender and bounded text separately from the reply
  text. A merged forward exposes only its title, count, and up to three
  first-level preview entries; nested records are not expanded recursively.
  App cards keep local text only; remote URLs are never rendered or delivered.
- `displayText` is a bounded flat line for non-rich consumers: the AI tools
  and the issue prompt. System events carry a `[system]` marker, are omitted
  from issue extraction, and never enter the waiting queue. Customer forwards,
  app cards, and stickers remain reply targets.
- The renderer uses the structured fields and its own localized labels; it
  never renders appmsg XML as text. This batch labels stickers without
  decoding their assets.

## Consequences

- The operator, the reply-suggestion agent, and the issue engine see quoted,
  forwarded, app-card, system, and sticker context without exposing raw XML.
- The tool text and issue prompt change in a bounded way; parser, tool,
  waiting, prompt, renderer, and locale tests pin the behavior.
- No storage migration or permission change is required. Older rows and
  fixtures without the optional fields keep their existing presentation.
- Recursive forward expansion, sticker/emoji asset decoding, Moments, and
  export stay out of scope; they can build on these fields later.

## Alternatives

- New `WechatMessageKind` values: rejected because existing switches, labels,
  and consumers would need a broader breaking change for the same context.
- Full recursive merged-forward expansion: rejected for unbounded content,
  nested XML risk, and a larger privacy surface in the first slice.
- A second persisted message table: rejected; the data service is a read-only
  projection, and host-core owns application persistence.
