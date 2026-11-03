import { describe, expect, it } from 'vitest';
import {
  type ReadyFrame,
  type ResyncFrame,
  STREAM_FRAMES,
  type StreamFrameName,
} from '../../../src/sync/index.js';

describe('stream frames', () => {
  it('pins the wire names every arc server and client shares', () => {
    expect(STREAM_FRAMES).toEqual({
      READY: 'ready',
      RESYNC: 'resync',
      REVOKED: 'revoked',
      RETRY: 'retry',
    });
  });

  it('names a frame by its value type', () => {
    const names: StreamFrameName[] = Object.values(STREAM_FRAMES);
    expect(names).toHaveLength(4);
  });

  it('shapes the ready and resync payloads', () => {
    const ready: ReadyFrame = { resumed: false };
    const resync: ResyncFrame = { cursor: '0000000000000007', reason: 'cursor_expired' };
    expect(ready.cursor).toBeUndefined();
    expect(resync.reason).toBe('cursor_expired');
  });
});
