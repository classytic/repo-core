/**
 * `defineExpiryStep` tests, run against an in-memory repository that evaluates the real Filter IR
 * the step builds (`matchFilter`), so "removed" and "survived" are facts about rows, not about
 * which arguments a mock received.
 *
 *   1. The cutoff is the earlier of `before` and `now − minAgeDays`; a row newer than it survives.
 *   2. The cutoff is inside the filter the repository's write receives (the guard is in the filter).
 *   3. Fail-closed: no `before`, an unparseable one, or no repository is a blocker, never a sweep.
 *   4. Verification recounts at the cutoff and fails when a row older than it remains.
 */
import { describe, expect, it } from 'vitest';
import {
  defineExpiryStep,
  type ExpiryStepRepository,
  INVALID_CUTOFF,
  REPOSITORY_UNAVAILABLE,
  SCOPE_REQUIRED,
} from '../../../src/cleanup/index.js';
import { recordToFilter } from '../../../src/filter/from-record.js';
import { matchFilter } from '../../../src/filter/match.js';
import type { FilterInput, StandardRepo } from '../../../src/repository/index.js';

const NOW = new Date('2026-07-27T00:00:00.000Z');
const DAY = 86_400_000;
const daysAgo = (n: number) => new Date(NOW.getTime() - n * DAY);

interface Row {
  _id: string;
  expiresAt: Date;
  status: string;
}

/** A repository over an array of rows, deleting exactly what the filter matches. */
function memRepo(rows: Row[], opts: { failPurge?: boolean; skipWrites?: boolean } = {}) {
  const writes: FilterInput[] = [];
  const repo: ExpiryStepRepository = {
    async count(filter) {
      const f = recordToFilter(filter ?? {});
      return rows.filter((r) => matchFilter(r, f)).length;
    },
    async purgeByFilter(filter, strategy, options) {
      writes.push(filter);
      if (opts.failPurge) return { processed: 0, ok: false, error: { message: 'disk full' } };
      if (strategy.type !== 'hard') throw new Error('test repo only hard-deletes');
      const f = recordToFilter(filter);
      const doomed = opts.skipWrites ? [] : rows.filter((r) => matchFilter(r, f));
      for (const r of doomed) rows.splice(rows.indexOf(r), 1);
      await options?.onProgress?.({
        processed: doomed.length,
        chunkSize: doomed.length,
        elapsedMs: 0,
      });
      return { processed: doomed.length, ok: true };
    },
  };
  return { repo, rows, writes };
}

const ctx = (parameters?: Record<string, unknown>) => ({
  now: NOW,
  ...(parameters ? { parameters } : {}),
});

function seed(): Row[] {
  return [
    { _id: 'old-expired', expiresAt: daysAgo(30), status: 'expired' },
    { _id: 'old-active', expiresAt: daysAgo(30), status: 'active' },
    { _id: 'week-old', expiresAt: daysAgo(8), status: 'expired' },
    { _id: 'yesterday', expiresAt: daysAgo(1), status: 'expired' },
  ];
}

const base = { id: 'holds.expired', resource: 'expired holds', dateField: 'expiresAt' };

describe('defineExpiryStep', () => {
  it('accepts a StandardRepo without an adapter', () => {
    const standard: Pick<StandardRepo<unknown>, 'purgeByFilter' | 'count'> = {
      purgeByFilter: async (_filter, strategy) => ({
        strategy: strategy.type,
        processed: 0,
        ok: true,
        durationMs: 0,
      }),
      count: async () => 0,
    };
    const asRepo: ExpiryStepRepository = standard;
    expect(defineExpiryStep({ ...base, repo: asRepo, minAgeDays: 7 }).destructive).toBe(true);
  });

  it('accepts a kit repository whose count takes an optional record query, as StandardRepo allows', () => {
    class KitRepo {
      async count(
        _query?: Record<string, unknown>,
        _options?: { lean?: boolean },
      ): Promise<number> {
        return 0;
      }
      async purgeByFilter(_filter: FilterInput, strategy: { type: string }) {
        return { strategy: strategy.type, processed: 0, ok: true, durationMs: 0 };
      }
    }
    const asRepo: ExpiryStepRepository = new KitRepo();
    expect(defineExpiryStep({ ...base, repo: asRepo, minAgeDays: 7 }).id).toBe('holds.expired');
  });

  it('refuses a floor that cannot hold at construction', () => {
    const { repo } = memRepo([]);
    expect(() => defineExpiryStep({ ...base, repo, minAgeDays: -1 })).toThrow(/minAgeDays/);
    expect(() => defineExpiryStep({ ...base, repo, minAgeDays: Number.NaN })).toThrow(/minAgeDays/);
  });

  describe('the cutoff', () => {
    it('a row newer than now − minAgeDays survives even when `before` is now', async () => {
      const { repo, rows } = memRepo(seed());
      const step = defineExpiryStep({ ...base, repo, minAgeDays: 7 });
      const run = ctx({ before: NOW.toISOString() });

      expect((await step.estimate(run)).estimated).toBe(3);
      const outcome = await step.execute(run);

      expect(outcome).toMatchObject({ ok: true, processed: 3 });
      expect(rows.map((r) => r._id)).toEqual(['yesterday']);
      expect(await step.verify?.(run)).toEqual([expect.objectContaining({ ok: true })]);
    });

    it('a row newer than an earlier `before` survives even when past the floor', async () => {
      const { repo, rows } = memRepo(seed());
      const step = defineExpiryStep({ ...base, repo, minAgeDays: 7 });

      await step.execute(ctx({ before: daysAgo(10).toISOString() }));

      expect(rows.map((r) => r._id).sort()).toEqual(['week-old', 'yesterday']);
    });

    it('ANDs the declared filter with the cutoff', async () => {
      const { repo, rows } = memRepo(seed());
      const step = defineExpiryStep({
        ...base,
        repo,
        minAgeDays: 7,
        filter: { status: 'expired' },
      });

      await step.execute(ctx({ before: NOW.toISOString() }));

      expect(rows.map((r) => r._id).sort()).toEqual(['old-active', 'yesterday']);
    });

    it('puts the cutoff in the filter the write receives', async () => {
      const { repo, writes } = memRepo(seed());
      const step = defineExpiryStep({ ...base, repo, minAgeDays: 7 });

      await step.execute(ctx({ before: NOW.toISOString() }));

      expect(writes).toEqual([{ op: 'lt', field: 'expiresAt', value: daysAgo(7) }]);
    });

    it('reads a custom parameter name', async () => {
      const { repo, rows } = memRepo(seed());
      const step = defineExpiryStep({ ...base, repo, minAgeDays: 0, parameter: 'olderThan' });

      await step.execute(ctx({ olderThan: daysAgo(20).toISOString() }));

      expect(rows).toHaveLength(2);
    });
  });

  describe('fail-closed', () => {
    it('blocks without `before`, and execute refuses rather than sweeping', async () => {
      const { repo, rows, writes } = memRepo(seed());
      const step = defineExpiryStep({ ...base, repo, minAgeDays: 7 });

      expect((await step.estimate(ctx())).blockers).toEqual([`${SCOPE_REQUIRED}:before`]);
      expect(await step.execute(ctx())).toMatchObject({ ok: false, processed: 0 });
      expect(writes).toEqual([]);
      expect(rows).toHaveLength(4);
    });

    it('blocks on an unparseable `before`', async () => {
      const { repo } = memRepo(seed());
      const step = defineExpiryStep({ ...base, repo, minAgeDays: 7 });
      const estimate = await step.estimate(ctx({ before: 'last tuesday' }));
      expect(estimate.blockers).toEqual([`${INVALID_CUTOFF}:before`]);
    });

    it('blocks when the repository is absent', async () => {
      const step = defineExpiryStep({ ...base, repo: undefined, minAgeDays: 7 });
      const estimate = await step.estimate(ctx({ before: NOW.toISOString() }));
      expect(estimate.blockers).toEqual([`${REPOSITORY_UNAVAILABLE}:holds.expired`]);
    });

    it('reports a failing purge as ok:false', async () => {
      const { repo } = memRepo(seed(), { failPurge: true });
      const step = defineExpiryStep({ ...base, repo, minAgeDays: 7 });
      expect(await step.execute(ctx({ before: NOW.toISOString() }))).toMatchObject({
        ok: false,
        error: 'disk full',
      });
    });
  });

  it('verification fails when a row older than the cutoff remains', async () => {
    const { repo } = memRepo(seed(), { skipWrites: true });
    const step = defineExpiryStep({ ...base, repo, minAgeDays: 7 });
    const run = ctx({ before: NOW.toISOString() });

    await step.execute(run);

    expect(await step.verify?.(run)).toEqual([
      expect.objectContaining({ name: 'holds.expired.verified', ok: false }),
    ]);
  });

  it('streams progress and checks cancellation before work', async () => {
    const { repo } = memRepo(seed());
    const step = defineExpiryStep({ ...base, repo, minAgeDays: 7 });
    const progress: number[] = [];
    let probed = 0;

    await step.execute({
      ...ctx({ before: NOW.toISOString() }),
      onProgress: (u) => {
        progress.push(u.processed);
      },
      throwIfCancelled: () => {
        probed++;
      },
    });

    expect(probed).toBe(1);
    expect(progress).toEqual([3]);
  });
});
