# Agent Note: Webui context meter under the composer

Status: implemented

Issue: #939

Related: [`/status` 显示跨会话累计用量](2026-11-11-status-cross-session-usage-totals.md)

## Problem

The webui's billed totals sat above the composer, while the live context
estimate was only in the TUI footer. Issue #939 asked for used/window context
text and a colored bar below the input, with the segments users can act on
listed on click. The transcript's token sum cannot answer this: it counts what
was billed across turns, not what the next request will carry.

## Decision

The daemon sends a live context estimate with the session detail response. The
`AgentSession` already computes it with `getContextUsage()`, which uses the
projection's token estimate rather than summing historical usage. The webui
renders that estimate as `used / window` and a stacked bar; the click-to-expand
list comes from a per-segment breakdown built on the server.

### Wire contract

- `SessionStats.context_usage` carries `tokens`, `context_window`, `percent`,
  an optional `breakdown` of `{ key, label, tokens, color }` segments, and the
  dialog's extra rows: `message_count`, `compact_threshold`, `provider_input`.
- `ModelInfo.context_window` and `WebuiModelInfo.context_window` publish the
  active model's prompt budget. Both are optional so older daemons and older
  browsers keep working; the meter hides when the window is unknown.
- A restored compacted transcript has no reliable estimate, so the field stays
  absent there. The previous `stats_unavailable` line keeps explaining why.

### Segment accounting

The breakdown uses the current session projection, not the whole transcript.
Each tagged section of the replayed system message is counted by name, so the
TUI `/context` rows — system prompt, workspace rules, workspace memory, skills
and tools definition — keep the same labels in the browser. Labels and colors
are wire data; the browser does not re-derive them. Conversation and tool
messages are sized with the compaction estimator and printed as separate rows,
matching the dialog and the reference image.

The last valid assistant usage's prompt is `provider_input`, printed as
`供应商输入`. Any amount it reports beyond the visible replay is `其他上下文`
rather than an invented category. Output reserve comes from
`settingsManager.getCompactionReserveTokens(model)`; the auto-compact threshold
is `contextWindow - reserveTokens`. Cache hit rate and Cache read come from the
billed session totals already on the wire, as they do in the dialog. The
expanded panel prints these rows in the same order as the TUI dialog and the
reference image.

The segment widths are a share of the whole bar, including reserve and free
space. They express proportion, not percentage of the context window; the
`used / window` text carries the absolute scale.

## Alternatives considered

- Reuse the existing transcript `stats` in the bar: rejected. Those tokens are
  billed over the session, so after several turns they exceed the context
  window and the bar cannot say what fits in the next request.
- Compute the breakdown in the browser from the message list: rejected. The
  session detail endpoint does not send system sections, and the browser has
  no access to the model's effective compaction reserve or the tokenizer.
- Keep a smaller breakdown than the TUI dialog: rejected. The user asked the
  webui to print what the TUI prints; omitting rows just moves the question back
  to the terminal.
- Add a separate context endpoint: rejected. The detail response is already
  fetched on session open and after each settled turn; a second round trip
  would add latency for data the same handler can compute.

## Consequences

- Benefit: the meter answers "how full is the context" with the same estimate
  the compaction gate uses, and the expanded rows name the sections a user can
  change through rules, skills and workspace memory. The readout and expanded
  panel now carry the same rows as the TUI `/context` dialog, so the browser and
  terminal agree on what "context" means.
- Cost: one optional field on the session detail wire and one on `/models`.
  A browser built before this change ignores them; a browser built after it
  hides the meter when paired with an older daemon.
- The breakdown runs a token estimate over the projection on every session
  detail read. It reuses the cached tokenizer and skips when `tokens` is null.

## Testing

- `packages/webui/test/context-meter.test.ts`
- `packages/webui/test/context-usage-contract.test.ts`
