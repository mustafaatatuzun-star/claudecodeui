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
    // Rendered as a thinking block (kind === 'thinking'); `live: true` is
    // available to the renderer to distinguish an in-progress preview from a
    // finalized thinking message.
    kind: 'thinking',
    content: accumulatedText,
    live: true,
  };
  const idx = realtime.findIndex((m) => m.id === id);
  if (idx >= 0) {
    // Preserve the original creation timestamp across delta updates so the
    // preview keeps a stable identity (and the renderer's duration timer can
    // accumulate) instead of re-stamping "now" on every chunk.
    const next = [...realtime];
    next[idx] = { ...msg, timestamp: realtime[idx].timestamp };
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
