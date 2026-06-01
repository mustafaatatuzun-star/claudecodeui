import assert from 'node:assert/strict';
import test from 'node:test';

import { upsertThinkingStream, removeThinkingStream, thinkingStreamId } from './thinkingStream';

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
  assert.equal(rt[0].sessionId, 'sess-1');
  assert.equal(rt[0].provider, 'claude');

  rt = upsertThinkingStream(rt, 'sess-1', 'Think harder', 'claude', '2026-06-01T00:00:01.000Z');
  assert.equal(rt.length, 1);
  assert.equal(rt[0].content, 'Think harder');
  // Original creation timestamp is preserved across updates (stable identity).
  assert.equal(rt[0].timestamp, '2026-06-01T00:00:00.000Z');
});

test('upsert preserves other realtime messages and order', () => {
  const existing = [{ id: 'u1', sessionId: 'sess-1', timestamp: 't', provider: 'claude' as const, kind: 'text' as const, role: 'user' as const, content: 'hi' }];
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

test('upsert does not mutate the input array', () => {
  const original = upsertThinkingStream([], 'sess-1', 'Think', 'claude', '2026-06-01T00:00:00.000Z');
  const updated = upsertThinkingStream(original, 'sess-1', 'Think harder', 'claude', '2026-06-01T00:00:01.000Z');
  assert.notEqual(updated, original);
  assert.equal(original[0].content, 'Think');
});
