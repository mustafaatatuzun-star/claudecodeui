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

test('stream_event thinking_delta with empty thinking string is ignored', () => {
  const out = provider.normalizeMessage(
    {
      type: 'stream_event',
      event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '' } },
    },
    'sess-1',
  );
  assert.equal(out.length, 0);
});

test('stream_event with a non-content_block_delta inner type returns empty', () => {
  const out = provider.normalizeMessage(
    { type: 'stream_event', event: { type: 'message_start', message: {} } },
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
