# Live Thinking Preview (Web) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stream Claude's extended-thinking content live to the CloudCLI web UI so a long thinking pause shows visible reasoning instead of looking frozen.

**Architecture:** Enable the Agent SDK's partial-message stream, normalize only `thinking_delta` events into a new `thinking_delta` message kind, and render them as an ephemeral live "Thinking…" preview (keyed `__thinking_stream_<sid>`) that is removed when the authoritative thinking block for the turn arrives. Assistant text is unchanged (still one complete message). The existing `Reasoning` UI component already handles `isStreaming` (auto-open, shimmer, duration, auto-collapse), so rendering is mostly wiring.

**Tech Stack:** Node.js + TypeScript (Express/WebSocket backend, `@anthropic-ai/claude-agent-sdk` v0.2.116), React + TypeScript frontend. Tests use Node's built-in `node:test` run via `tsx`.

**Spec:** [docs/superpowers/specs/2026-06-01-web-live-thinking-preview-design.md](../specs/2026-06-01-web-live-thinking-preview-design.md)

---

## File Structure

**Backend**
- Modify: `server/shared/types.ts` — add `'thinking_delta'` to `MessageKind`.
- Modify: `server/modules/providers/list/claude/claude-sessions.provider.ts` — unwrap `stream_event` → emit `thinking_delta`.
- Modify: `server/claude-sdk.js` — enable `includePartialMessages`.
- Create: `server/modules/providers/tests/claude-thinking-stream.test.ts` — normalization tests.

**Frontend**
- Create: `src/stores/thinkingStream.ts` — pure upsert/remove helpers for the ephemeral preview.
- Create: `src/stores/thinkingStream.test.ts` — helper tests.
- Modify: `src/stores/useSessionStore.ts` — add `'thinking_delta'` kind, `live` field, `updateThinkingStream`/`clearThinkingStream`.
- Modify: `src/components/chat/hooks/useChatRealtimeHandlers.ts` — handle `thinking_delta`, clear preview on authoritative content / complete / error.
- Modify: `src/components/chat/hooks/useChatMessages.ts` — thread `live` → `isThinkingLive`.
- Modify: `src/components/chat/types/types.ts` — add `isThinkingLive?: boolean`.
- Modify: `src/components/chat/view/subcomponents/MessageComponent.tsx` — render live thinking with `isStreaming`.

---

## Task 1: Backend — normalize `thinking_delta` from partial stream events

**Files:**
- Modify: `server/shared/types.ts:162-176`
- Modify: `server/modules/providers/list/claude/claude-sessions.provider.ts:294-305`
- Test: `server/modules/providers/tests/claude-thinking-stream.test.ts`

- [ ] **Step 1: Add the new kind to the shared union**

In `server/shared/types.ts`, add `'thinking_delta'` to the `MessageKind` union (after `'stream_delta'`):

```typescript
export type MessageKind =
  | 'text'
  | 'tool_use'
  | 'tool_result'
  | 'thinking'
  | 'thinking_delta'
  | 'stream_delta'
  | 'stream_end'
  | 'error'
  | 'complete'
  | 'status'
  | 'permission_request'
  | 'permission_cancelled'
  | 'session_created'
  | 'interactive_prompt'
  | 'task_notification';
```

- [ ] **Step 2: Write the failing test**

Create `server/modules/providers/tests/claude-thinking-stream.test.ts`:

```typescript
import assert from 'node:assert/strict';
import test from 'node:test';

import { ClaudeSessionsProvider } from '@/modules/providers/list/claude/claude-sessions.provider.js';

const provider = new ClaudeSessionsProvider();

test('stream_event thinking_delta normalizes to a thinking_delta message', () => {
  const out = provider.normalizeMessage(
    {
      type: 'stream_event',
      event: {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'thinking_delta', thinking: 'Let me think' },
      },
    },
    'sess-1',
  );
  assert.equal(out.length, 1);
  assert.equal(out[0].kind, 'thinking_delta');
  assert.equal(out[0].content, 'Let me think');
  assert.equal(out[0].sessionId, 'sess-1');
});

test('stream_event text_delta is ignored so text stays a final message', () => {
  const out = provider.normalizeMessage(
    {
      type: 'stream_event',
      event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'hi' } },
    },
    'sess-1',
  );
  assert.equal(out.length, 0);
});

test('stream_event signature_delta is ignored', () => {
  const out = provider.normalizeMessage(
    {
      type: 'stream_event',
      event: { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'abc' } },
    },
    'sess-1',
  );
  assert.equal(out.length, 0);
});

test('final assistant message with a thinking block still normalizes to a thinking message', () => {
  const out = provider.normalizeMessage(
    { message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'final reasoning' }] } },
    'sess-1',
  );
  assert.equal(out.length, 1);
  assert.equal(out[0].kind, 'thinking');
  assert.equal(out[0].content, 'final reasoning');
});
```

- [ ] **Step 3: Run the test to verify it fails**

Run: `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/claude-thinking-stream.test.ts`
Expected: the first test FAILS (`out.length` is `0`, not `1`) because `stream_event` is not yet handled. The "ignored" and "final assistant" tests already pass.

- [ ] **Step 4: Implement the unwrap branch**

In `server/modules/providers/list/claude/claude-sessions.provider.ts`, inside `normalizeMessage`, immediately after the `if (!raw) { return []; }` guard (currently around line 298) and **before** the existing `if (raw.type === 'content_block_delta' ...)` line, add:

```typescript
    // Partial streaming (includePartialMessages): the SDK wraps each raw
    // Anthropic stream event as { type: 'stream_event', event: {...} }.
    // Forward only thinking deltas as a live preview; text/signature deltas
    // are intentionally ignored so assistant text stays a single final message.
    if (raw.type === 'stream_event') {
      const event = readObjectRecord(raw.event);
      if (event?.type === 'content_block_delta') {
        const delta = readObjectRecord(event.delta);
        if (delta?.type === 'thinking_delta' && typeof delta.thinking === 'string' && delta.thinking) {
          return [createNormalizedMessage({ kind: 'thinking_delta', content: delta.thinking, sessionId, provider: PROVIDER })];
        }
      }
      return [];
    }
```

(`readObjectRecord`, `createNormalizedMessage`, and `PROVIDER` are already imported/used in this file.)

- [ ] **Step 5: Run the test to verify it passes**

Run: `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/claude-thinking-stream.test.ts`
Expected: all 4 tests PASS.

- [ ] **Step 6: Typecheck**

Run: `npm run typecheck`
Expected: no errors.

- [ ] **Step 7: Commit**

```bash
git add server/shared/types.ts server/modules/providers/list/claude/claude-sessions.provider.ts server/modules/providers/tests/claude-thinking-stream.test.ts
git commit -m "feat(claude): normalize thinking_delta from partial stream events"
```

---

## Task 2: Backend — enable partial messages on the SDK query

**Files:**
- Modify: `server/claude-sdk.js:219-226`

- [ ] **Step 1: Enable partial messages**

In `server/claude-sdk.js`, in `mapCliOptionsToSDK`, add the option just before `return sdkOptions;` (after the `settingSources` / `resume` block, around line 224):

```javascript
  // Emit SDKPartialAssistantMessage stream events so the web can render
  // extended-thinking content live. The final complete message still arrives,
  // so text, token-budget, and error handling are unaffected.
  sdkOptions.includePartialMessages = true;
```

- [ ] **Step 2: Typecheck**

Run: `npm run typecheck`
Expected: no errors.

- [ ] **Step 3: Commit**

```bash
git add server/claude-sdk.js
git commit -m "feat(claude): enable includePartialMessages for live thinking"
```

---

## Task 3: Frontend — pure helpers for the ephemeral thinking preview

**Files:**
- Create: `src/stores/thinkingStream.ts`
- Test: `src/stores/thinkingStream.test.ts`

- [ ] **Step 1: Write the failing test**

Create `src/stores/thinkingStream.test.ts`:

```typescript
import assert from 'node:assert/strict';
import test from 'node:test';

import { upsertThinkingStream, removeThinkingStream, thinkingStreamId } from './thinkingStream.ts';

test('thinkingStreamId is a stable, session-scoped well-known id', () => {
  assert.equal(thinkingStreamId('sess-1'), '__thinking_stream_sess-1');
});

test('upsert creates one live thinking message and replaces it on update', () => {
  let rt = upsertThinkingStream([], 'sess-1', 'Think', 'claude', '2026-06-01T00:00:00.000Z');
  assert.equal(rt.length, 1);
  assert.equal(rt[0].id, thinkingStreamId('sess-1'));
  assert.equal(rt[0].kind, 'thinking');
  assert.equal(rt[0].live, true);
  assert.equal(rt[0].content, 'Think');

  rt = upsertThinkingStream(rt, 'sess-1', 'Think harder', 'claude', '2026-06-01T00:00:01.000Z');
  assert.equal(rt.length, 1);
  assert.equal(rt[0].content, 'Think harder');
});

test('upsert preserves other realtime messages and order', () => {
  const existing = [{ id: 'u1', sessionId: 'sess-1', timestamp: 't', provider: 'claude', kind: 'text' as const, role: 'user' as const, content: 'hi' }];
  const rt = upsertThinkingStream(existing, 'sess-1', 'Think', 'claude', '2026-06-01T00:00:00.000Z');
  assert.equal(rt.length, 2);
  assert.equal(rt[0].id, 'u1');
  assert.equal(rt[1].id, thinkingStreamId('sess-1'));
});

test('remove deletes the live thinking message; absent is a no-op (same ref)', () => {
  const rt = upsertThinkingStream([], 'sess-1', 'Think', 'claude', '2026-06-01T00:00:00.000Z');
  const removed = removeThinkingStream(rt, 'sess-1');
  assert.equal(removed.length, 0);

  const again = removeThinkingStream(removed, 'sess-1');
  assert.equal(again, removed);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx tsx --test src/stores/thinkingStream.test.ts`
Expected: FAIL — `Cannot find module './thinkingStream.ts'`.

- [ ] **Step 3: Implement the helpers**

Create `src/stores/thinkingStream.ts`:

```typescript
/**
 * Pure helpers for the ephemeral live-thinking preview.
 *
 * The preview is a single realtime message with a well-known, session-scoped
 * id so successive deltas replace it in place. It carries `live: true` so the
 * renderer shows an open, streaming "Thinking…" block. It is removed the moment
 * the authoritative thinking block for the turn arrives, so reasoning is never
 * shown twice.
 */
import type { NormalizedMessage } from './useSessionStore';
import type { LLMProvider } from '../types/app';

export function thinkingStreamId(sessionId: string): string {
  return `__thinking_stream_${sessionId}`;
}

export function upsertThinkingStream(
  realtime: NormalizedMessage[],
  sessionId: string,
  accumulatedText: string,
  provider: LLMProvider,
  timestamp: string,
): NormalizedMessage[] {
  const id = thinkingStreamId(sessionId);
  const msg: NormalizedMessage = {
    id,
    sessionId,
    timestamp,
    provider,
    // Rendered as a thinking block (the converter's `case 'thinking'`); the
    // `live` flag is what distinguishes it from a finalized thinking message.
    kind: 'thinking',
    content: accumulatedText,
    live: true,
  };
  const idx = realtime.findIndex((m) => m.id === id);
  if (idx >= 0) {
    const next = [...realtime];
    next[idx] = msg;
    return next;
  }
  return [...realtime, msg];
}

export function removeThinkingStream(
  realtime: NormalizedMessage[],
  sessionId: string,
): NormalizedMessage[] {
  const id = thinkingStreamId(sessionId);
  if (!realtime.some((m) => m.id === id)) return realtime;
  return realtime.filter((m) => m.id !== id);
}
```

Note: the preview message uses `kind: 'thinking'` (not `'thinking_delta'`) so the existing converter renders it. `'thinking_delta'` is only the **wire** kind that arrives over the WebSocket and is consumed by the realtime handler in Task 5 — it is never stored or rendered directly. The test in Step 1 already asserts `kind === 'thinking'`; no change needed.

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx tsx --test src/stores/thinkingStream.test.ts`
Expected: all tests PASS.

- [ ] **Step 5: Commit**

```bash
git add src/stores/thinkingStream.ts src/stores/thinkingStream.test.ts
git commit -m "feat(web): add pure helpers for ephemeral thinking preview"
```

---

## Task 4: Frontend — store kind, `live` field, and stream methods

**Files:**
- Modify: `src/stores/useSessionStore.ts:17-31` (MessageKind), `:33-81` (NormalizedMessage), `:520-569` (after `finalizeStreaming`), `:677-690` (returned object)

- [ ] **Step 1: Add the kind and `live` field**

In `src/stores/useSessionStore.ts`, add `'thinking_delta'` to the `MessageKind` union (after `'thinking'`):

```typescript
  | 'thinking'
  | 'thinking_delta'
  | 'stream_delta'
```

In the `NormalizedMessage` interface, add the `live` flag (e.g. after `isFinal?: boolean;` near line 77):

```typescript
  /** True while this thinking message is a live streaming preview. */
  live?: boolean;
```

- [ ] **Step 2: Import the helpers**

Near the top imports of `src/stores/useSessionStore.ts`, add:

```typescript
import { upsertThinkingStream, removeThinkingStream } from './thinkingStream';
```

- [ ] **Step 3: Add the store methods**

In `src/stores/useSessionStore.ts`, immediately after the `finalizeStreaming` `useCallback` (around line 569), add:

```typescript
  /**
   * Update or create the live thinking preview (accumulated reasoning so far).
   * Uses a well-known ephemeral id so successive deltas replace it in place.
   */
  const updateThinkingStream = useCallback((sessionId: string, accumulatedText: string, msgProvider: LLMProvider) => {
    const resolvedSessionId = resolveSessionId(sessionId) ?? sessionId;
    const slot = getSlot(resolvedSessionId);
    slot.realtimeMessages = upsertThinkingStream(
      slot.realtimeMessages,
      resolvedSessionId,
      accumulatedText,
      msgProvider,
      new Date().toISOString(),
    );
    recomputeMergedIfNeeded(slot);
    notify(resolvedSessionId);
  }, [getSlot, notify, resolveSessionId]);

  /**
   * Remove the live thinking preview (the authoritative thinking block has
   * arrived, or the turn ended). No-op when no preview exists.
   */
  const clearThinkingStream = useCallback((sessionId: string) => {
    const resolvedSessionId = resolveSessionId(sessionId) ?? sessionId;
    const slot = storeRef.current.get(resolvedSessionId);
    if (!slot) return;
    const next = removeThinkingStream(slot.realtimeMessages, resolvedSessionId);
    if (next === slot.realtimeMessages) return;
    slot.realtimeMessages = next;
    recomputeMergedIfNeeded(slot);
    notify(resolvedSessionId);
  }, [notify, resolveSessionId]);
```

- [ ] **Step 4: Expose the methods**

In the returned object of `useSessionStore` (around line 677, next to `updateStreaming`/`finalizeStreaming`), add `updateThinkingStream,` and `clearThinkingStream,`. If there is an explicit `useMemo`/`useCallback` dependency array listing the returned functions (around line 686), add `updateThinkingStream, clearThinkingStream` there too.

- [ ] **Step 5: Typecheck**

Run: `npm run typecheck`
Expected: no errors.

- [ ] **Step 6: Re-run helper tests (guard against signature drift)**

Run: `npx tsx --test src/stores/thinkingStream.test.ts`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add src/stores/useSessionStore.ts
git commit -m "feat(web): add thinking-stream store methods and live field"
```

---

## Task 5: Frontend — handle `thinking_delta` in the realtime handler

**Files:**
- Modify: `src/components/chat/hooks/useChatRealtimeHandlers.ts:99-101` (refs), `:184-216` (stream handling), `:260-323` (complete/error), add a `case 'thinking'`

- [ ] **Step 1: Add local refs for the thinking buffer**

In `src/components/chat/hooks/useChatRealtimeHandlers.ts`, just after `const lastProcessedMessageRef = useRef<LatestChatMessage | null>(null);` (line 100), add:

```typescript
  const accumulatedThinkingRef = useRef('');
  const thinkingTimerRef = useRef<number | null>(null);

  const clearThinkingPreview = useCallback((sid: string | null | undefined) => {
    if (thinkingTimerRef.current) {
      clearTimeout(thinkingTimerRef.current);
      thinkingTimerRef.current = null;
    }
    accumulatedThinkingRef.current = '';
    if (sid) sessionStore.clearThinkingStream(sid);
  }, [sessionStore]);
```

Ensure `useCallback` is imported from `react` in this file (add it to the existing react import if missing).

- [ ] **Step 2: Handle `thinking_delta` deltas**

In the same file, add a handler immediately **before** the `if (msg.kind === 'stream_delta') {` block (line 184):

```typescript
    // --- Live thinking preview: buffer like stream_delta ---
    if (msg.kind === 'thinking_delta') {
      const text = msg.content || '';
      if (!text) return;
      accumulatedThinkingRef.current += text;
      if (!thinkingTimerRef.current) {
        thinkingTimerRef.current = window.setTimeout(() => {
          thinkingTimerRef.current = null;
          if (sid) sessionStore.updateThinkingStream(sid, accumulatedThinkingRef.current, provider);
        }, 100);
      }
      return;
    }
```

- [ ] **Step 3: Clear the preview when the authoritative thinking arrives**

In the `switch (msg.kind)` block, add a new case (place it next to the other cases, e.g. before `case 'permission_request':`):

```typescript
      case 'thinking': {
        // Authoritative thinking block for this turn has landed — drop the
        // ephemeral live preview so reasoning is not shown twice.
        clearThinkingPreview(sid);
        break;
      }
```

(The authoritative thinking message itself is already appended by the generic `appendRealtime` path at line 226 because its id differs from the ephemeral preview id.)

- [ ] **Step 4: Clear the preview on complete and error**

In `case 'complete': {` (line 260), after the existing stream-flush block that resets `accumulatedStreamRef`, add:

```typescript
        clearThinkingPreview(sid);
```

In `case 'error': {` (line 315), after `setClaudeStatus(null);`, add:

```typescript
        clearThinkingPreview(sid);
```

- [ ] **Step 5: Typecheck**

Run: `npm run typecheck`
Expected: no errors.

- [ ] **Step 6: Commit**

```bash
git add src/components/chat/hooks/useChatRealtimeHandlers.ts
git commit -m "feat(web): stream live thinking deltas and clear on turn end"
```

---

## Task 6: Frontend — thread the `live` flag into the rendered message

**Files:**
- Modify: `src/components/chat/types/types.ts:35`
- Modify: `src/components/chat/hooks/useChatMessages.ts:128-138`

- [ ] **Step 1: Add the ChatMessage field**

In `src/components/chat/types/types.ts`, add to the `ChatMessage` interface after `isThinking?: boolean;` (line 35):

```typescript
  isThinkingLive?: boolean;
```

- [ ] **Step 2: Thread `live` through the converter**

In `src/components/chat/hooks/useChatMessages.ts`, update the `case 'thinking':` block (line 128-138) to carry the flag:

```typescript
      case 'thinking':
        if (msg.content?.trim()) {
          converted.push({
            type: 'assistant',
            content: unescapeWithMathProtection(msg.content),
            timestamp: msg.timestamp,
            isThinking: true,
            isThinkingLive: msg.live === true,
            ...sharedMetadata,
          });
        }
        break;
```

Note: both the live preview and the authoritative thinking block arrive at the converter with `kind: 'thinking'` (the preview is created with that kind in Task 3). They are told apart only by the `live` flag — the preview has `live: true` → `isThinkingLive: true`; the finalized/historical block has `live` undefined → `isThinkingLive: false`. The wire kind `'thinking_delta'` is consumed earlier (Task 5) and never reaches this converter.

- [ ] **Step 3: Typecheck**

Run: `npm run typecheck`
Expected: no errors.

- [ ] **Step 4: Commit**

```bash
git add src/components/chat/types/types.ts src/components/chat/hooks/useChatMessages.ts
git commit -m "feat(web): mark live thinking messages for streaming render"
```

---

## Task 7: Frontend — render live thinking with the streaming Reasoning UI

**Files:**
- Modify: `src/components/chat/view/subcomponents/MessageComponent.tsx:394-406`

- [ ] **Step 1: Pass `isStreaming` to the Reasoning block**

In `src/components/chat/view/subcomponents/MessageComponent.tsx`, replace the thinking branch (line 394-406):

```tsx
            ) : message.isThinking ? (
              /* Thinking messages — Reasoning component (ai-elements pattern) */
              <Reasoning defaultOpen={false}>
```

with:

```tsx
            ) : message.isThinking ? (
              /* Thinking messages — Reasoning component (ai-elements pattern).
                 Live previews stream open with a shimmer "Thinking…" header;
                 finalized blocks render collapsed as before. */
              <Reasoning
                isStreaming={Boolean(message.isThinkingLive)}
                defaultOpen={message.isThinkingLive ? undefined : false}
              >
```

(Leave `<ReasoningTrigger />`, `<ReasoningContent>`, and the rest of the block unchanged.)

- [ ] **Step 2: Typecheck and lint**

Run: `npm run typecheck && npm run lint`
Expected: no errors.

- [ ] **Step 3: Commit**

```bash
git add src/components/chat/view/subcomponents/MessageComponent.tsx
git commit -m "feat(web): render live thinking preview with streaming Reasoning"
```

---

## Task 8: Full test + manual verification

- [ ] **Step 1: Run the backend test suite touched by this change**

Run: `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/claude-thinking-stream.test.ts`
Expected: 4 PASS.

- [ ] **Step 2: Run the frontend helper test**

Run: `npx tsx --test src/stores/thinkingStream.test.ts`
Expected: all PASS.

- [ ] **Step 3: Typecheck the whole project**

Run: `npm run typecheck`
Expected: no errors.

- [ ] **Step 4: Manual end-to-end check**

```bash
npm run dev
```

Open the web UI, start (or resume) a Claude session, and send a prompt that forces extended thinking, e.g.:

> "ultrathink: prove there are infinitely many primes, then double-check your proof."

Verify:
- During the thinking pause, an **open** "Thinking…" block appears and its text **grows live** (no long silence).
- When the reply starts, the live block collapses to "Thought for N seconds" and the normal (collapsible) reasoning block is present — with **no duplicated** thinking.
- The assistant **text** reply renders normally (unchanged).
- Toggle the `showThinking` setting OFF and repeat: no thinking block shows, but the status pill still indicates work is happening.
- Press STOP mid-thinking: the live preview disappears and loading clears.

- [ ] **Step 5: Final commit (if any manual-fix tweaks were needed)**

```bash
git add -A
git commit -m "chore(web): polish live thinking preview after manual verification"
```

---

## Notes for the implementer

- The SDK still emits the final complete assistant message in addition to partial `stream_event`s, so token-budget extraction, API-error detection, and text rendering are unaffected.
- The old dead `content_block_delta` / `content_block_stop` branches in the provider (around line 300-305) are intentionally **left untouched** — they never match the wrapped `stream_event` shape and are out of scope.
- Ordering: the ephemeral preview is appended to `realtimeMessages` and `computeMerged` preserves insertion order, so the thinking preview (arriving before text) renders above the reply — same mechanism the text `__streaming_<sid>` buffer uses.
- This change targets the Claude provider only. Other providers (cursor/codex/gemini/opencode) are out of scope.
