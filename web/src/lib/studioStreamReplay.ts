export function isSupersededReplayTerminal(input: { terminal: boolean; isReplay: boolean; eventId: number | null; replayThroughId: number | null }): boolean {
  return input.terminal && input.isReplay && input.eventId !== null && input.replayThroughId !== null && input.eventId < input.replayThroughId;
}

/**
 * Replay is allowed to fill a partially persisted assistant message. Skip only
 * chunks that are already present; treating any existing content/tool call as
 * proof that the whole message was saved drops the rest of the SSE timeline.
 */
const SENTENCE_END_RE = /[。！？.!?…]["」』）)\]]*$/;
const NEW_SENTENCE_START_RE = /^[\p{L}\p{N}"「『（(]/u;

/** Join a later narration event onto the current transcript. Token fragments
 * stay glued together; a completed sentence followed by a new sentence gets a
 * paragraph break so Mike's plan updates do not collapse into one line. */
export function joinStudioNarrationChunk(existing: string, chunk: string): string {
  if (!existing) return chunk;
  if (!chunk) return existing;
  if (/\s$/.test(existing) || /^\s/.test(chunk)) return existing + chunk;
  if (SENTENCE_END_RE.test(existing) && NEW_SENTENCE_START_RE.test(chunk)) return `${existing}\n\n${chunk}`;
  return existing + chunk;
}

export function appendStudioStreamChunk(existing: string, chunk: string, isReplay: boolean): string {
  if (!chunk) return existing;
  if (isReplay && existing.includes(chunk)) return existing;
  return joinStudioNarrationChunk(existing, chunk);
}

/**
 * A reconnect is only healthy once the browser receives new runtime progress.
 * Synthetic handshake frames and replayed history are sent on every reconnect,
 * so treating either as recovery would allow a broken stream to retry forever.
 */
export function shouldResetStudioStreamReconnect(input: { eventType?: unknown; isReplay: boolean }): boolean {
  if (input.isReplay) return false;
  return input.eventType !== "stream_opened" && input.eventType !== "turn_active";
}
