/**
 * `isCursorExpiredError`: the resync signal a feed reader (a replaying SSE hub,
 * a sync client) branches on. Duck-typed so it survives two repo-core copies in
 * one dependency graph, where `instanceof` fails across the boundary.
 */

import { describe, expect, it } from 'vitest';
import { CursorExpiredError, isCursorExpiredError } from '../../../src/sync/index.js';

describe('isCursorExpiredError', () => {
  it('matches the class', () => {
    expect(isCursorExpiredError(new CursorExpiredError('0001', '0005'))).toBe(true);
  });

  it('matches a copy from another repo-core instance by name and cursor fields', () => {
    const foreign = Object.assign(new Error('expired'), {
      name: 'CursorExpiredError',
      cursor: '0001',
      horizon: '0005',
    });
    expect(isCursorExpiredError(foreign)).toBe(true);
  });

  it('rejects everything else', () => {
    expect(isCursorExpiredError(new Error('boom'))).toBe(false);
    expect(isCursorExpiredError({ name: 'CursorExpiredError' })).toBe(false);
    // A narrowed value must really carry an Error's message.
    expect(
      isCursorExpiredError({ name: 'CursorExpiredError', cursor: '0001', horizon: '0005' }),
    ).toBe(false);
    expect(isCursorExpiredError(null)).toBe(false);
    expect(isCursorExpiredError('CursorExpiredError')).toBe(false);
  });
});
