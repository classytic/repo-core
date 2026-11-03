/**
 * The control-frame vocabulary of a resumable realtime (SSE) stream: one owner, so the server
 * that sends the frames (`@classytic/arc`'s replay hub) and the client that reads them
 * (`@classytic/arc-next/sse`) can never drift. Contract only; no runtime beyond the constants.
 *
 * A control frame carries no `id:` and never reaches a client's `onEvent`.
 */

/** SSE control frame names. */
export const STREAM_FRAMES = {
  READY: 'ready',
  RESYNC: 'resync',
  REVOKED: 'revoked',
  RETRY: 'retry',
} as const;
export type StreamFrameName = (typeof STREAM_FRAMES)[keyof typeof STREAM_FRAMES];

/** Why a replay could not be served: the cursor is older than the horizon, the gap is too big, or it is malformed. */
export type ResyncReason = 'cursor_expired' | 'gap_too_large' | 'cursor_invalid';

/**
 * `event: ready` (no `id:`). The first frame on every connection. `cursor` is present only on a
 * replayable stream. A feed may carry extra fields next to these (arc's `realtimePlugin` adds
 * `resources` and `operations`).
 */
export interface ReadyFrame {
  cursor?: string;
  resumed: boolean;
}

/** `event: resync` (no `id:`). The gap could not be replayed: reload the snapshot, then continue from `cursor`. */
export interface ResyncFrame {
  cursor: string;
  reason: ResyncReason;
}

/** `event: revoked` (no `id:`). Access ended; the server closes the stream right after this frame. */
export interface RevokedFrame {
  reason: string;
}

/**
 * `event: retry` (no `id:`). NOT final: the server closes right after, and the client reconnects
 * promptly, without the backoff curve, resuming from its cursor so the stream is authorized
 * afresh. A client may add a short random wait (arc-next waits 0-500 ms) so a fleet does not
 * reconnect in lockstep. A client that does not know the frame reconnects on its normal backoff,
 * so the frame is safe to send to older clients.
 */
export interface RetryFrame {
  reason: string;
}
