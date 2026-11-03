import { expect, it } from 'vitest';
import {
  createMemoryIdempotencyStore,
  type IdempotencyClaimStore,
  runIdempotent,
} from '../../../src/idempotency/index.js';

const identity = { operation: 'checkout', key: 'transaction-checkpoint' };
it('does not resurrect a transaction checkpoint after its side effect rolls back', async () => {
  const inner = createMemoryIdempotencyStore(),
    session = {};
  // A session-enlisted update was accepted, then its transaction aborted.
  const store: IdempotencyClaimStore = {
    ...inner,
    swap: (...args) => (args[3]?.session === session ? Promise.resolve(true) : inner.swap(...args)),
  };
  await expect(
    runIdempotent({
      store,
      identity,
      requestFingerprint: 'same',
      execute: async ({ checkpoint }) => {
        await checkpoint({ orderNumber: 'ROLLED-BACK' }, { session });
        throw Error('Order transaction aborted');
      },
    }),
  ).rejects.toThrow('Order transaction aborted');
  expect(await inner.get(identity)).toBeNull();
  let resumed: unknown;
  const retry = await runIdempotent({
    store,
    identity,
    requestFingerprint: 'same',
    execute: async ({ progress }) => {
      resumed = progress;
      return 'COMMITTED';
    },
  });
  expect(resumed).toBeUndefined();
  expect(retry).toMatchObject({ outcome: 'executed', value: 'COMMITTED' });
});
it('retains a session checkpoint that actually committed before a later failure', async () => {
  const store = createMemoryIdempotencyStore();
  await expect(
    runIdempotent({
      store,
      identity,
      requestFingerprint: 'same',
      execute: async ({ checkpoint }) => {
        await checkpoint({ orderNumber: 'COMMITTED' }, { session: {} });
        throw Error('Response lost after commit');
      },
    }),
  ).rejects.toThrow('Response lost after commit');
  expect((await store.get(identity))?.progress).toEqual({ orderNumber: 'COMMITTED' });
  const retry = await runIdempotent({
    store,
    identity,
    requestFingerprint: 'same',
    execute: async ({ progress }) => progress?.['orderNumber'],
  });
  expect(retry).toMatchObject({ value: 'COMMITTED' });
});
it('preserves earlier durable progress while dropping a later aborted checkpoint', async () => {
  const inner = createMemoryIdempotencyStore(),
    session = {};
  const store: IdempotencyClaimStore = {
    ...inner,
    swap: (...args) => (args[3]?.session === session ? Promise.resolve(true) : inner.swap(...args)),
  };
  await expect(
    runIdempotent({
      store,
      identity,
      requestFingerprint: 'same',
      execute: async ({ checkpoint }) => {
        await checkpoint({ paymentObserved: true });
        await checkpoint({ orderNumber: 'ROLLED-BACK' }, { session });
        throw Error('Order transaction aborted');
      },
    }),
  ).rejects.toThrow();
  expect((await inner.get(identity))?.progress).toEqual({ paymentObserved: true });
});
it('keeps the claim untouched and preserves the command error when durable recovery cannot be read', async () => {
  const inner = createMemoryIdempotencyStore(),
    session = {};
  let failRead = false;
  const store: IdempotencyClaimStore = {
    ...inner,
    get: (...args) =>
      failRead ? Promise.reject(Error('Recovery read unavailable')) : inner.get(...args),
    swap: (...args) => (args[3]?.session === session ? Promise.resolve(true) : inner.swap(...args)),
  };
  await expect(
    runIdempotent({
      store,
      identity,
      requestFingerprint: 'same',
      execute: async ({ checkpoint }) => {
        await checkpoint({ orderNumber: 'ROLLED-BACK' }, { session });
        failRead = true;
        throw Error('Original order failure');
      },
    }),
  ).rejects.toThrow('Original order failure');
  const claim = await inner.get(identity);
  expect(claim?.state).toBe('in_flight');
  expect(claim?.progress).toBeUndefined();
});
it('preserves a committed checkpoint even when its write acknowledgement is lost', async () => {
  const inner = createMemoryIdempotencyStore();
  let loseReply = true;
  const store: IdempotencyClaimStore = {
    ...inner,
    swap: async (...args) => {
      const saved = await inner.swap(...args);
      if (args[2].progress && loseReply) {
        loseReply = false;
        throw Error('Checkpoint acknowledgement lost');
      }
      return saved;
    },
  };
  await expect(
    runIdempotent({
      store,
      identity,
      requestFingerprint: 'same',
      execute: async ({ checkpoint }) => {
        await checkpoint({ orderNumber: 'COMMITTED' });
        return 'COMMITTED';
      },
    }),
  ).rejects.toThrow('Checkpoint acknowledgement lost');
  expect((await inner.get(identity))?.progress).toEqual({ orderNumber: 'COMMITTED' });
});
