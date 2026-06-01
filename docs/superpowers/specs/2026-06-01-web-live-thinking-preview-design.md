# Design: Live thinking preview on the web

**Date:** 2026-06-01
**Status:** Approved (design), pending implementation plan
**Approach:** A — Live thinking preview (thinking-focused live streaming)

## Problem

On the CloudCLI web UI, when Claude is doing extended thinking on a hard
question, the interface goes silent for a long time. The user cannot tell
whether it is still working or has stopped.

### Root cause

The Claude Agent SDK is invoked **without** `includePartialMessages`
(see `mapCliOptionsToSDK` in [server/claude-sdk.js](../../../server/claude-sdk.js)).
As a result the SDK only emits a **complete** message at the end of each turn.
During a long extended-thinking phase the SDK emits nothing, so the web has
nothing to render — hence the silence.

The frontend already has a streaming-buffer mechanism
(`updateStreaming` / `finalizeStreaming` and a live `__streaming_<id>` message
in [src/stores/useSessionStore.ts](../../../src/stores/useSessionStore.ts)),
but it is never fed because partial streaming is off. The provider's existing
`content_block_delta` branch
([claude-sessions.provider.ts:300](../../../server/modules/providers/list/claude/claude-sessions.provider.ts))
checks `raw.type === 'content_block_delta'` directly, which never matches the
SDK's wrapped `stream_event` envelope.

## Goal & behavior

While Claude is in extended thinking, the web shows the reasoning **streaming
live** in an **expanded** "Thinking…" block with an elapsed/heartbeat
indicator, so it is obvious that work is happening. When the turn finishes the
live preview is **replaced** by the normal collapsible reasoning block (the
authoritative, persisted one).

Scope decisions (YAGNI):

- Assistant **text** replies are **unchanged** — still delivered as one
  complete message at the end of the turn. Only *thinking* streams live. This
  keeps the blast radius off the existing text-rendering path.
- The live preview honors the existing `showThinking` toggle. When thinking is
  hidden, the preview is suppressed and liveness comes from the existing status
  pill (`ClaudeStatus`).

## Data flow

```
Agent SDK (includePartialMessages: true)
  → SDKPartialAssistantMessage { type: 'stream_event',
       event: content_block_delta, delta: { type: 'thinking_delta', thinking } }
  → normalizeMessage unwraps raw.event → emits { kind: 'thinking_delta', content: chunk }
  → ws.send
  → frontend accumulates + debounces (~100ms)
  → ephemeral "__thinking_stream_<sid>" message (kind 'thinking', live: true, expanded)
  → final complete assistant message arrives (authoritative thinking block, collapsed)
  → ephemeral preview removed; normal thinking message persists
```

The SDK still emits the final complete assistant message in addition to the
partial stream events, so text, token-budget extraction, and API-error
detection paths are unaffected.

## Backend changes

1. **[server/claude-sdk.js](../../../server/claude-sdk.js)** — in
   `mapCliOptionsToSDK`, set `sdkOptions.includePartialMessages = true`.

2. **[claude-sessions.provider.ts](../../../server/modules/providers/list/claude/claude-sessions.provider.ts)**
   — add an unwrap branch at the top of `normalizeMessage` for
   `raw.type === 'stream_event'`:
   - `raw.event.type === 'content_block_delta'` &&
     `raw.event.delta.type === 'thinking_delta'`
     → emit `createNormalizedMessage({ kind: 'thinking_delta', content: raw.event.delta.thinking, sessionId, provider })`.
   - Ignore `text_delta`, `signature_delta`, and `content_block_start/stop`
     (text stays as the final complete message; signatures are not displayed).

3. **[server/shared/types.ts](../../../server/shared/types.ts)** — add
   `'thinking_delta'` to the `MessageKind` union.

## Frontend changes

1. **[src/stores/useSessionStore.ts](../../../src/stores/useSessionStore.ts)**
   — add `'thinking_delta'` to the store `MessageKind`, and add an
   ephemeral-buffer pair mirroring `updateStreaming` / `finalizeStreaming`,
   keyed `__thinking_stream_<sid>`, that upserts a message with
   `kind: 'thinking'` and a `live: true` flag. Add a remover used when the
   authoritative thinking content arrives or the turn ends.

2. **[useChatRealtimeHandlers.ts](../../../src/components/chat/hooks/useChatRealtimeHandlers.ts)**
   — handle `kind === 'thinking_delta'`: accumulate into a ref and upsert the
   ephemeral preview on a ~100ms debounce (same pattern as `stream_delta`).
   Clear the ephemeral preview when the authoritative thinking/text content for
   the turn is appended, and on `complete` / `error` / abort.

3. **[MessageComponent.tsx](../../../src/components/chat/view/subcomponents/MessageComponent.tsx)**
   — when a thinking message is `live`, render `<Reasoning defaultOpen={true}>`
   with a pulsing "Thinking…" header and elapsed time; otherwise the existing
   collapsed block. Respect `shouldHideThinkingMessage` (the `showThinking`
   setting).

4. **[src/components/chat/types/types.ts](../../../src/components/chat/types/types.ts)**
   and the `ChatMessage`/`NormalizedMessage` mapping
   ([useChatMessages.ts:128](../../../src/components/chat/hooks/useChatMessages.ts),
   [useChatSessionState.ts:64](../../../src/components/chat/hooks/useChatSessionState.ts))
   — thread the `live` flag through so the renderer can distinguish a live
   preview from a finalized thinking block.

## De-duplication contract (primary risk)

The live preview uses a **well-known ephemeral id** (`__thinking_stream_<sid>`)
and is **removed the moment the authoritative thinking block for that turn
arrives**, so reasoning is never shown twice. The preview never needs to
persist: refresh/reopen is already served by the history path
(JSONL → `kind: 'thinking'` → collapsed block), so the authoritative copy is
the persisted one.

Interleaved thinking (thinking → tool_use → tool_result → thinking → text)
works because each turn's real thinking block clears the current preview as it
lands, and a new `thinking_delta` stream starts a fresh preview.

## Edge cases

- **Abort / error mid-thinking:** clear the ephemeral preview on
  `complete` (incl. `aborted`) and `error`.
- **Large thinking output:** debounce upserts (~100ms) like the text stream to
  avoid render thrash.
- **Multiple thinking blocks in one turn:** preview resets cleanly between
  blocks; each authoritative block supersedes its preview.
- **`showThinking: false`:** preview hidden; status pill provides liveness.
- **Non-active / background sessions:** preview is best-effort for the active
  view; background sessions are not required to show a live preview.

## Testing

- **Backend unit test:** `stream_event` → `thinking_delta` normalization emits
  the chunk; `text_delta` and `signature_delta` are ignored; the final complete
  assistant message still normalizes as before.
- **Frontend test:** a sequence of `thinking_delta` events builds a single live
  preview message (expanded), and the preview is removed when the final
  thinking message is appended.
- **Manual:** an "ultrathink"/hard prompt shows reasoning streaming live, then
  collapsing to the normal block; verify no duplicate thinking; verify
  `showThinking: false` hides the preview but the pill stays alive.

## Out of scope

- Live streaming of assistant **text** (Approach B).
- Heartbeat-only changes to `ClaudeStatus` beyond what already exists
  (Approach C).
- Streaming thinking for non-Claude providers (cursor/codex/gemini/opencode).
