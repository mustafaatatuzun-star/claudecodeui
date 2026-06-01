import assert from 'node:assert/strict';
import test from 'node:test';

import { getClaudeApiErrorContent, isUnmodifiableThinkingError } from './claude-sdk.js';

// Claude Code surfaces Anthropic API errors as a streamed assistant message
// carrying a structured `error` code (SDKAssistantMessageError) — not as a
// thrown error. getClaudeApiErrorContent() is what turns those into a clean
// error event instead of leaking the raw "API Error: …" text into the chat.

test('returns null for a normal assistant message (no error code)', () => {
  const msg = { type: 'assistant', message: { content: [{ type: 'text', text: 'hello' }] } };
  assert.equal(getClaudeApiErrorContent(msg), null);
});

test('returns null for non-assistant / empty messages', () => {
  assert.equal(getClaudeApiErrorContent({ type: 'result', subtype: 'success' }), null);
  assert.equal(getClaudeApiErrorContent(null), null);
  assert.equal(getClaudeApiErrorContent(undefined), null);
});

test('surfaces the friendly message for the un-resumable extended-thinking 400', () => {
  const msg = {
    type: 'assistant',
    error: 'invalid_request',
    message: {
      content: [{
        type: 'text',
        text: 'API Error: 400 {"type":"error","error":{"type":"invalid_request_error","message":"messages.13.content.48: thinking or redacted_thinking blocks in the latest assistant message cannot be modified. These blocks must remain as they were in the original response."}}',
      }],
    },
  };
  const content = getClaudeApiErrorContent(msg);
  assert.match(content, /can't be continued/);
  assert.match(content, /start a new conversation/);
  // The raw API error string must NOT leak through to the user.
  assert.doesNotMatch(content, /API Error: 400/);
});

test('passes through other API errors verbatim (string content)', () => {
  const msg = { type: 'assistant', error: 'server_error', message: { content: 'API Error: 500 overloaded' } };
  assert.equal(getClaudeApiErrorContent(msg), 'API Error: 500 overloaded');
});

test('falls back to the error code when the message has no text', () => {
  const msg = { type: 'assistant', error: 'rate_limit', message: { content: [] } };
  assert.equal(getClaudeApiErrorContent(msg), 'Claude API error (rate_limit).');
});

test('isUnmodifiableThinkingError matches the raw 400 (string or Error)', () => {
  assert.equal(isUnmodifiableThinkingError('thinking blocks ... cannot be modified'), true);
  assert.equal(isUnmodifiableThinkingError(new Error('redacted_thinking blocks cannot be modified')), true);
  assert.equal(isUnmodifiableThinkingError('some other 400 error'), false);
});
