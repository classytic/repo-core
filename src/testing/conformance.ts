/**
 * `runStandardRepoConformance` — the cross-kit contract suite.
 *
 * Wires a kit-specific `ConformanceHarness` to a canonical set of
 * scenarios that every `StandardRepo<TDoc>` implementation should pass.
 * Each describe block probes one behavior of the contract; scenarios
 * the backend doesn't support (D1 transactions, Mongo standalone
 * transactions, optional methods) are `it.skip`ped via feature flags.
 *
 * The goal is to make "swap mongokit for sqlitekit" a provable claim:
 * when both kits' conformance suites stay green, controller code can
 * move between backends without behavior drift.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isUnsupportedOptionError, isVersionConflictError } from '../errors/index.js';
import {
  and,
  contains,
  endsWith,
  eq,
  gt,
  in_,
  isNull,
  like,
  ne,
  or,
  startsWith,
} from '../filter/index.js';
import type { OffsetPaginationResult } from '../pagination/types.js';
import type { RepoCapabilities } from '../repository/capabilities.js';
import type { KeysetAggPaginationResult } from '../repository/types.js';
import type { ConformanceContext, ConformanceDoc, ConformanceHarness } from './types.js';

// ──────────────────────────────────────────────────────────────────────
// Helpers
// ──────────────────────────────────────────────────────────────────────

/** Read the primary key from a doc regardless of backend convention. */
function idOf<TDoc extends ConformanceDoc>(
  doc: TDoc | null | undefined,
  idField: string,
): string | undefined {
  if (!doc) return undefined;
  const value = (doc as Record<string, unknown>)[idField];
  return value == null ? undefined : String(value);
}

/** ISO timestamp N seconds offset from now — deterministic ordering fixture. */
function isoAt(offsetSeconds: number): string {
  return new Date(Date.UTC(2026, 3, 1) + offsetSeconds * 1000).toISOString();
}

// ──────────────────────────────────────────────────────────────────────
// Main entry
// ──────────────────────────────────────────────────────────────────────

export function runStandardRepoConformance<TDoc extends ConformanceDoc = ConformanceDoc>(
  harness: ConformanceHarness<TDoc>,
): void {
  // Gate helpers — read once at suite-build time for `it.skipIf`.
  // Each gate is `true` when the feature should be tested. The
  // top-level `aggregate` flag is required for any aggregate
  // scenario; per-op flags AND-into the top-level gate so a kit
  // that flips `aggregate: false` skips all of them with one switch.
  const ops = harness.features.aggregateOps;
  const aggGate = harness.features.aggregate;
  const skipNoAgg = !aggGate;
  const skipNoTopN = !aggGate || !ops?.topN;
  const skipNoPercentile = !aggGate || !ops?.percentile;
  const skipNoCustomBuckets = !aggGate || !ops?.customDateBuckets;
  const skipNoSubMinuteBuckets = !aggGate || !ops?.dateBucketSubMinute;
  const skipNoStddev = !aggGate || !ops?.stddev;
  const skipNoCache = !aggGate || !ops?.cache;
  const skipNoPurge = !harness.features.purgeByField;
  const skipNoArchive = !harness.features.archiveByFilter;
  const skipNoStreaming = !harness.features.streaming;
  // String-op gates default to SUPPORTED (undefined → run): every kit
  // that predates the flags already passes, so only an explicit `false`
  // opts out.
  const skipNoCaseSensitive = harness.features.caseSensitiveStringOps === false;
  const skipNoLikeWildcards = skipNoCaseSensitive || harness.features.likeWildcards === false;

  describe(`[conformance] ${harness.name}`, () => {
    let ctx: ConformanceContext<TDoc>;

    beforeEach(async () => {
      ctx = await harness.setup();
    });

    afterEach(async () => {
      await ctx.cleanup();
    });

    // ──────────────────────────────────────────────────────────────────
    // CRUD basics — MinimalRepo floor
    // ──────────────────────────────────────────────────────────────────

    describe('CRUD basics', () => {
      it('create → getById round-trips all scalar fields', async () => {
        const input = harness.makeDoc({
          name: 'Alice',
          email: 'alice@example.com',
          category: 'admin',
          count: 42,
          active: true,
          notes: 'seed note',
          createdAt: isoAt(0),
        });
        const created = await ctx.repo.create(input);
        const id = idOf(created, harness.idField);
        expect(id).toBeDefined();

        const fetched = await ctx.repo.getById(id!);
        expect(fetched).not.toBeNull();
        expect(fetched?.name).toBe('Alice');
        expect(fetched?.email).toBe('alice@example.com');
        expect(fetched?.category).toBe('admin');
        expect(fetched?.count).toBe(42);
        expect(fetched?.active).toBe(true);
        expect(fetched?.notes).toBe('seed note');
        expect(fetched?.createdAt).toBe(isoAt(0));
      });

      it('getById miss returns null', async () => {
        const result = await ctx.repo.getById('does-not-exist-xyz');
        expect(result).toBeNull();
      });

      it('update by id returns updated doc; miss returns null', async () => {
        const created = await ctx.repo.create(harness.makeDoc({ name: 'Bob', count: 1 }));
        const id = idOf(created, harness.idField)!;

        const updated = await ctx.repo.update(id, { count: 99 } as Partial<TDoc>);
        expect(updated?.count).toBe(99);

        const miss = await ctx.repo.update('no-such-id', { count: 1 } as Partial<TDoc>);
        expect(miss).toBeNull();
      });

      it('delete by id succeeds; second delete returns null (miss)', async () => {
        const created = await ctx.repo.create(harness.makeDoc({ name: 'Carol' }));
        const id = idOf(created, harness.idField)!;

        const first = await ctx.repo.delete(id);
        expect(first).not.toBeNull();
        expect(first?.message).toBeDefined();

        const second = await ctx.repo.delete(id);
        expect(second).toBeNull();
      });
    });

    // ──────────────────────────────────────────────────────────────────
    // claim — CAS guards in Filter IR (the portable `where` form)
    // ──────────────────────────────────────────────────────────────────

    describe('claim with a Filter IR `where`', () => {
      let first: string;
      let second: string;
      beforeEach(async () => {
        const make = (name: string) =>
          ctx.repo.create(
            harness.makeDoc({ name, email: `${name}@x.com`, category: 'queued', active: true }),
          );
        first = idOf(await make('c1'), harness.idField) as string;
        second = idOf(await make('c2'), harness.idField) as string;
      });

      type Claimable = { claim?: (...a: unknown[]) => Promise<ConformanceDoc | null> };
      const guarded = (where: unknown, from = 'queued') => ({
        field: 'category',
        from,
        to: 'running',
        where,
      });

      // The IR guard is ANDed with the id + state match — never replaces it. A kit that
      // let an IR `where` stand in for the whole CAS filter transitioned whichever row
      // matched the guard first; one that spread it raw dropped it or matched nothing.
      it('claims exactly the requested row, only from its source state', async () => {
        const repo = ctx.repo as Claimable;
        if (!repo.claim) return;
        const won = await repo.claim(second, guarded(and(eq('active', true), eq('count', 0))));
        expect(idOf(won, harness.idField)).toBe(second);
        expect(won?.category).toBe('running');
        expect((await ctx.repo.getById(first))?.category).toBe('queued');
        // Wrong source state: the guard passing must not win the CAS.
        expect(await repo.claim(first, guarded(eq('active', true), 'running'))).toBeNull();
        expect((await ctx.repo.getById(first))?.category).toBe('queued');
      });

      it('a failing IR guard returns null and writes nothing', async () => {
        const repo = ctx.repo as Claimable;
        if (!repo.claim) return;
        expect(await repo.claim(first, guarded(eq('active', false)))).toBeNull();
        expect((await ctx.repo.getById(first))?.category).toBe('queued');
        expect((await ctx.repo.getById(second))?.category).toBe('queued');
      });
    });

    // ──────────────────────────────────────────────────────────────────
    // findOneAndUpdate — atomic CAS
    // ──────────────────────────────────────────────────────────────────

    describe('findOneAndUpdate', () => {
      beforeEach(async () => {
        await ctx.repo.createMany!([
          harness.makeDoc({
            name: 'u1',
            email: 'u1@x.com',
            category: 'reader',
            createdAt: isoAt(1),
          }),
          harness.makeDoc({
            name: 'u2',
            email: 'u2@x.com',
            category: 'reader',
            createdAt: isoAt(2),
          }),
          harness.makeDoc({
            name: 'u3',
            email: 'u3@x.com',
            category: 'reader',
            createdAt: isoAt(3),
          }),
        ]);
      });

      it('sort claims oldest row first (FIFO)', async () => {
        if (!ctx.repo.findOneAndUpdate) return;
        const claimed = await ctx.repo.findOneAndUpdate(
          { category: 'reader' },
          { category: 'claimed' },
          { sort: { createdAt: 1 } },
        );
        expect(claimed?.name).toBe('u1');
        expect(claimed?.category).toBe('claimed');
      });

      it('returnDocument: "before" returns pre-update state', async () => {
        if (!ctx.repo.findOneAndUpdate) return;
        const before = await ctx.repo.findOneAndUpdate(
          { name: 'u2' },
          { category: 'archived' },
          { returnDocument: 'before' },
        );
        expect(before?.category).toBe('reader');
      });

      it('no match, no upsert → returns null', async () => {
        if (!ctx.repo.findOneAndUpdate) return;
        const result = await ctx.repo.findOneAndUpdate(
          { name: 'does-not-exist' },
          { category: 'x' },
        );
        expect(result).toBeNull();
      });

      it.skipIf(!harness.features.upsert)('upsert inserts when no row matches', async () => {
        if (!ctx.repo.findOneAndUpdate) return;
        const inserted = await ctx.repo.findOneAndUpdate(
          { email: 'brand-new@x.com' },
          harness.makeDoc({
            name: 'Zed',
            email: 'brand-new@x.com',
            category: 'reader',
            createdAt: isoAt(100),
          }),
          { upsert: true },
        );
        expect(inserted?.name).toBe('Zed');
        expect(inserted?.email).toBe('brand-new@x.com');
      });
    });

    // ──────────────────────────────────────────────────────────────────
    // updateMany / deleteMany
    // ──────────────────────────────────────────────────────────────────

    describe('updateMany / deleteMany', () => {
      beforeEach(async () => {
        await ctx.repo.createMany!([
          harness.makeDoc({ name: 'a', category: 'reader', count: 1 }),
          harness.makeDoc({ name: 'b', category: 'reader', count: 2 }),
          harness.makeDoc({ name: 'c', category: 'admin', count: 3 }),
        ]);
      });

      it('updateMany affects only matching rows', async () => {
        if (!ctx.repo.updateMany) return;
        const result = await ctx.repo.updateMany(
          { category: 'reader' },
          { category: 'former-reader' },
        );
        expect(result.matchedCount).toBe(2);
        expect(result.modifiedCount).toBe(2);

        const admins = await ctx.repo.findAll!({ category: 'admin' });
        expect(admins).toHaveLength(1);
      });

      it('updateMany with no match returns matchedCount 0', async () => {
        if (!ctx.repo.updateMany) return;
        const result = await ctx.repo.updateMany({ category: 'nonexistent' }, { category: 'x' });
        expect(result.matchedCount).toBe(0);
        expect(result.modifiedCount).toBe(0);
      });

      it('deleteMany removes matching rows and reports count', async () => {
        if (!ctx.repo.deleteMany) return;
        const result = await ctx.repo.deleteMany({ category: 'reader' }, { mode: 'hard' });
        expect(result.deletedCount).toBe(2);
        const remaining = await ctx.repo.findAll!();
        expect(remaining).toHaveLength(1);
      });

      it('deleteMany with empty match returns deletedCount 0', async () => {
        if (!ctx.repo.deleteMany) return;
        const result = await ctx.repo.deleteMany({ category: 'nope' }, { mode: 'hard' });
        expect(result.deletedCount).toBe(0);
      });
    });

    // ──────────────────────────────────────────────────────────────────
    // findAll — FindAllOptions.sort + limit
    //
    // Rows are inserted OUT of order so natural/insertion order can never
    // satisfy a sort assertion by accident. Sort MUST be applied before
    // limit: `{ sort: { count: -1 }, limit: 1 }` is "the newest/max row",
    // not "the first row, then sorted".
    // ──────────────────────────────────────────────────────────────────

    describe('findAll sort + limit', () => {
      beforeEach(async () => {
        await ctx.repo.createMany!([
          harness.makeDoc({ name: 's20', category: 'a', count: 20 }),
          harness.makeDoc({ name: 's5', category: 'b', count: 5 }),
          harness.makeDoc({ name: 's30', category: 'a', count: 30 }),
          harness.makeDoc({ name: 's10', category: 'b', count: 10 }),
        ]);
      });

      const counts = (rows: TDoc[]): unknown[] => rows.map((r) => r.count);

      it('sort asc returns ascending order across out-of-order rows', async () => {
        const rows = await ctx.repo.findAll!({}, { sort: { count: 1 } });
        expect(counts(rows)).toEqual([5, 10, 20, 30]);
      });

      it('sort desc returns descending order', async () => {
        const rows = await ctx.repo.findAll!({}, { sort: { count: -1 } });
        expect(counts(rows)).toEqual([30, 20, 10, 5]);
      });

      it('sort desc + limit 1 returns the max (sort applied before limit)', async () => {
        const rows = await ctx.repo.findAll!({}, { sort: { count: -1 }, limit: 1 });
        expect(counts(rows)).toEqual([30]);
      });

      it('sort asc + limit 2 returns the two smallest', async () => {
        const rows = await ctx.repo.findAll!({}, { sort: { count: 1 }, limit: 2 });
        expect(counts(rows)).toEqual([5, 10]);
      });

      it('filter + sort desc + limit 1 returns the max within the filter', async () => {
        const rows = await ctx.repo.findAll!(eq('category', 'b'), {
          sort: { count: -1 },
          limit: 1,
        });
        expect(rows.map((r) => r.name)).toEqual(['s10']);
      });

      it('multi-key sort orders by the first key, then the second', async () => {
        const rows = await ctx.repo.findAll!({}, { sort: { category: 1, count: -1 } });
        expect(rows.map((r) => r.name)).toEqual(['s30', 's20', 's10', 's5']);
      });

      it('string sort form ("-count", "category,-count") is honoured', async () => {
        const top = await ctx.repo.findAll!({}, { sort: '-count', limit: 1 });
        expect(counts(top)).toEqual([30]);
        const multi = await ctx.repo.findAll!({}, { sort: 'category,-count' });
        expect(multi.map((r) => r.name)).toEqual(['s30', 's20', 's10', 's5']);
      });
    });

    // ──────────────────────────────────────────────────────────────────
    // distinct / count / exists
    // ──────────────────────────────────────────────────────────────────

    describe('projections', () => {
      beforeEach(async () => {
        await ctx.repo.createMany!([
          harness.makeDoc({ name: 'a', category: 'reader' }),
          harness.makeDoc({ name: 'b', category: 'reader' }),
          harness.makeDoc({ name: 'c', category: 'admin' }),
          harness.makeDoc({ name: 'd', category: null }),
          harness.makeDoc({ name: 'e', category: null }),
        ]);
      });

      it.skipIf(!harness.features.distinct)(
        'distinct returns each unique value exactly once',
        async () => {
          if (!ctx.repo.distinct) return;
          const categories = await ctx.repo.distinct<string | null>('category');
          const set = new Set(categories);
          // Every backend should include 'reader' and 'admin' exactly once.
          expect(set.has('reader')).toBe(true);
          expect(set.has('admin')).toBe(true);
          // Null handling: backends either include null or omit it — both
          // are common. Assert that it appears at most once if present.
          const nullCount = categories.filter((v) => v === null).length;
          expect(nullCount).toBeLessThanOrEqual(1);
        },
      );

      it.skipIf(!harness.features.countAndExists)(
        'count with filter matches expected rows',
        async () => {
          if (!ctx.repo.count) return;
          const readers = await ctx.repo.count({ category: 'reader' });
          expect(readers).toBe(2);
          const none = await ctx.repo.count({ category: 'no-such' });
          expect(none).toBe(0);
        },
      );

      it.skipIf(!harness.features.countAndExists)(
        'exists is truthy when filter matches, falsy when it does not',
        async () => {
          if (!ctx.repo.exists) return;
          const hit = await ctx.repo.exists({ category: 'reader' });
          const miss = await ctx.repo.exists({ category: 'no-such' });
          // Backends may return boolean or { _id } — both truthy-friendly.
          expect(Boolean(hit)).toBe(true);
          expect(Boolean(miss)).toBe(false);
        },
      );
    });

    // ──────────────────────────────────────────────────────────────────
    // aggregate — portable group-by IR
    // ──────────────────────────────────────────────────────────────────

    describe('aggregate', () => {
      beforeEach(async () => {
        await ctx.repo.createMany!([
          harness.makeDoc({ name: 'a', category: 'reader', count: 10, active: true }),
          harness.makeDoc({ name: 'b', category: 'reader', count: 20, active: true }),
          harness.makeDoc({ name: 'c', category: 'admin', count: 30, active: false }),
          harness.makeDoc({ name: 'd', category: 'admin', count: 40, active: true }),
        ]);
      });

      it.skipIf(skipNoAgg)('empty result set returns { rows: [] } (no throw)', async () => {
        if (!ctx.repo.aggregate) return;
        const result = await ctx.repo.aggregate({
          filter: { category: 'does-not-exist' },
          groupBy: 'category',
          measures: { total: { op: 'sum', field: 'count' } },
        });
        expect(result.rows).toEqual([]);
      });

      it.skipIf(skipNoAgg)(
        'groupBy + sum produces one row per group with correct totals',
        async () => {
          if (!ctx.repo.aggregate) return;
          const result = await ctx.repo.aggregate<{ category: string; total: number }>({
            groupBy: 'category',
            measures: { total: { op: 'sum', field: 'count' } },
            sort: { category: 1 },
          });
          expect(result.rows).toHaveLength(2);
          const byCategory: Record<string, number> = {};
          for (const row of result.rows) {
            byCategory[row.category as string] = Number(row.total);
          }
          expect(byCategory['admin']).toBe(70);
          expect(byCategory['reader']).toBe(30);
        },
      );

      it.skipIf(skipNoAgg)('scalar aggregate (no groupBy) returns single row', async () => {
        if (!ctx.repo.aggregate) return;
        const result = await ctx.repo.aggregate<{ total: number; n: number }>({
          measures: {
            total: { op: 'sum', field: 'count' },
            n: { op: 'count' },
          },
        });
        expect(result.rows).toHaveLength(1);
        expect(Number(result.rows[0]?.total)).toBe(100);
        expect(Number(result.rows[0]?.n)).toBe(4);
      });

      it.skipIf(skipNoAgg)('having filters aggregated rows by measure alias', async () => {
        if (!ctx.repo.aggregate) return;
        const result = await ctx.repo.aggregate<{ category: string; total: number }>({
          groupBy: 'category',
          measures: { total: { op: 'sum', field: 'count' } },
          having: gt('total', 50),
        });
        expect(result.rows).toHaveLength(1);
        expect((result.rows[0] as { category: string }).category).toBe('admin');
      });

      // ── Filtered measures ─────────────────────────────────────────
      // Per-measure `where` predicates scope the aggregate to a subset
      // of rows within each group — equivalent to SQL's
      // `SUM(amount) FILTER (WHERE status = 'paid')`. Same input
      // AggRequest produces the same rows on every kit; cross-kit
      // dashboards stay byte-stable.

      it.skipIf(skipNoAgg)('filtered sum/count: KPI tiles side-by-side', async () => {
        if (!ctx.repo.aggregate) return;
        // Seeded fixture from the parent describe:
        //   a (reader, active, 10), b (reader, active, 20)
        //   c (admin, INACTIVE, 30), d (admin, active, 40)
        const result = await ctx.repo.aggregate<{
          category: string;
          activeCount: number;
          inactiveCount: number;
          activeTotal: number;
          grandTotal: number;
        }>({
          groupBy: 'category',
          measures: {
            activeCount: { op: 'count', where: eq('active', true) },
            inactiveCount: { op: 'count', where: eq('active', false) },
            activeTotal: {
              op: 'sum',
              field: 'count',
              where: eq('active', true),
            },
            grandTotal: { op: 'sum', field: 'count' },
          },
          sort: { category: 1 },
        });
        expect(result.rows).toEqual([
          {
            category: 'admin',
            activeCount: 1,
            inactiveCount: 1,
            activeTotal: 40,
            grandTotal: 70,
          },
          {
            category: 'reader',
            activeCount: 2,
            inactiveCount: 0,
            activeTotal: 30,
            grandTotal: 30,
          },
        ]);
      });

      it.skipIf(skipNoAgg)(
        'filtered avg ignores non-matching rows (no bias toward 0)',
        async () => {
          if (!ctx.repo.aggregate) return;
          // Avg count of admin rows where active=true should be 40
          // (only `d` qualifies) — `c` (inactive, 30) must NOT pull
          // the average down. Naive impls coerce non-matches to 0 and
          // divide, getting 35; the right answer is 40.
          const result = await ctx.repo.aggregate<{ avgActive: number | null }>({
            filter: eq('category', 'admin'),
            measures: {
              avgActive: {
                op: 'avg',
                field: 'count',
                where: eq('active', true),
              },
            },
          });
          expect(Number(result.rows[0]?.avgActive)).toBe(40);
        },
      );

      // ── Top-N-per-group ──────────────────────────────────────────
      // Same input AggRequest produces the same per-partition slice
      // on every kit. Mongokit uses `$setWindowFields`; sqlitekit
      // uses an in-memory post-processor; cross-kit row shape stays
      // byte-identical. Gated on `aggregateOps.topN` so kits without
      // a window-function path can opt out cleanly.

      it.skipIf(skipNoTopN)('top-N: keep top 1 per category by count', async () => {
        if (!ctx.repo.aggregate) return;
        // Parent fixture: a/b in reader (count 10/20), c/d in admin
        // (count 30/40). Top 1 per category by count desc → b + d.
        const result = await ctx.repo.aggregate<{
          category: string;
          name: string;
          n: number;
        }>({
          groupBy: ['category', 'name'],
          measures: { n: { op: 'sum', field: 'count' } },
          topN: {
            partitionBy: 'category',
            sortBy: { n: -1 },
            limit: 1,
          },
          sort: { category: 1 },
        });
        expect(result.rows).toEqual([
          { category: 'admin', name: 'd', n: 40 },
          { category: 'reader', name: 'b', n: 20 },
        ]);
      });

      it.skipIf(skipNoTopN)(
        'top-N: row_number ties strategy yields exactly N rows per partition',
        async () => {
          if (!ctx.repo.aggregate) return;
          const result = await ctx.repo.aggregate<{
            category: string;
            name: string;
          }>({
            groupBy: ['category', 'name'],
            measures: { n: { op: 'count' } },
            topN: {
              partitionBy: 'category',
              sortBy: { name: 1 },
              limit: 1,
              ties: 'row_number',
            },
            sort: { category: 1 },
          });
          // First name alphabetically per category: reader→a, admin→c.
          expect(result.rows.map((r) => `${r.category}:${r.name}`)).toEqual([
            'admin:c',
            'reader:a',
          ]);
        },
      );

      it.skipIf(skipNoTopN)(
        'top-N: throws on partitionBy referencing an unknown column',
        async () => {
          if (!ctx.repo.aggregate) return;
          await expect(
            ctx.repo.aggregate({
              groupBy: 'category',
              measures: { n: { op: 'count' } },
              topN: {
                partitionBy: 'does-not-exist',
                sortBy: { n: -1 },
                limit: 1,
              },
            }),
          ).rejects.toThrow(/topN\.partitionBy "does-not-exist"/);
        },
      );

      // ── Percentile measure ───────────────────────────────────────
      // Asymmetric: mongokit (Mongo 7+) supports it via `$percentile`,
      // sqlitekit throws by design. Gated on `aggregateOps.percentile`.
      // This is the first scenario type where cross-kit IR portability
      // breaks down — pin the kit you target if percentile is a
      // critical dashboard requirement.

      it.skipIf(skipNoPercentile)(
        'percentile: P50 / P95 / P99 over a uniform distribution',
        async () => {
          if (!ctx.repo.aggregate) return;
          // Reset and seed 100 evenly-distributed counts (1..100). P50
          // ≈ 50, P95 ≈ 95, P99 ≈ 99 within the t-digest tolerance.
          for (let i = 1; i <= 100; i++) {
            await ctx.repo.create(harness.makeDoc({ name: `p${i}`, category: 'pct', count: i }));
          }
          const result = await ctx.repo.aggregate<{
            p50: number;
            p95: number;
            p99: number;
          }>({
            filter: eq('category', 'pct'),
            measures: {
              p50: { op: 'percentile', field: 'count', p: 0.5 },
              p95: { op: 'percentile', field: 'count', p: 0.95 },
              p99: { op: 'percentile', field: 'count', p: 0.99 },
            },
          });
          const row = result.rows[0]!;
          expect(Number(row.p50)).toBeGreaterThanOrEqual(48);
          expect(Number(row.p50)).toBeLessThanOrEqual(52);
          expect(Number(row.p95)).toBeGreaterThanOrEqual(93);
          expect(Number(row.p95)).toBeLessThanOrEqual(97);
          expect(Number(row.p99)).toBeGreaterThanOrEqual(97);
          expect(Number(row.p99)).toBeLessThanOrEqual(100);
        },
      );

      it.skipIf(skipNoPercentile)('percentile: rejects p outside [0, 1]', async () => {
        if (!ctx.repo.aggregate) return;
        await expect(
          ctx.repo.aggregate({
            measures: {
              bad: { op: 'percentile', field: 'count', p: 1.5 },
            },
          }),
        ).rejects.toThrow(/percentile/);
      });

      // ── Stddev / stddevPop ───────────────────────────────────────
      // Asymmetric like percentile — mongokit native, sqlitekit
      // throws. Gated on `aggregateOps.stddev`.

      it.skipIf(skipNoStddev)(
        'stddev (sample) matches numpy.std(ddof=1) over [2, 4, 4, 4, 5, 5, 7, 9]',
        async () => {
          if (!ctx.repo.aggregate) return;
          // Wikipedia's classic stddev sample. Result ≈ 2.138.
          for (const value of [2, 4, 4, 4, 5, 5, 7, 9]) {
            await ctx.repo.create(
              harness.makeDoc({ name: `s${value}`, category: 'std', count: value }),
            );
          }
          const result = await ctx.repo.aggregate<{ s: number }>({
            filter: eq('category', 'std'),
            measures: { s: { op: 'stddev', field: 'count' } },
          });
          expect(Number(result.rows[0]?.s)).toBeCloseTo(2.138, 2);
        },
      );

      it.skipIf(skipNoStddev)(
        'stddevPop (population) matches numpy.std(ddof=0) over the same set',
        async () => {
          if (!ctx.repo.aggregate) return;
          for (const value of [2, 4, 4, 4, 5, 5, 7, 9]) {
            await ctx.repo.create(
              harness.makeDoc({ name: `p${value}`, category: 'pop', count: value }),
            );
          }
          const result = await ctx.repo.aggregate<{ s: number }>({
            filter: eq('category', 'pop'),
            measures: { s: { op: 'stddevPop', field: 'count' } },
          });
          expect(Number(result.rows[0]?.s)).toBeCloseTo(2.0, 6);
        },
      );

      // ── Per-request cache ────────────────────────────────────────
      // Uses `ctx.cachedRepo` (separate from `ctx.repo`) so cache
      // state is hermetic to this scenario. Harness wires the adapter;
      // scenarios just exercise the API contract.

      it.skipIf(skipNoCache)(
        'cache hit: same call within staleTime returns cached value (no DB re-read)',
        async () => {
          const cachedRepo = ctx.cachedRepo;
          if (!cachedRepo || !cachedRepo.aggregate) return;
          await cachedRepo.create(harness.makeDoc({ name: 'c1', category: 'cache', count: 100 }));

          const first = await cachedRepo.aggregate<{ sum: number }>({
            filter: eq('category', 'cache'),
            measures: { sum: { op: 'sum', field: 'count' } },
            cache: { staleTime: 60 },
          });
          expect(Number(first.rows[0]?.sum)).toBe(100);

          // Repeat the same call — cached value served, no DB hit.
          // (Verified by spying isn't portable across kits, so we
          //  rely on identical-result assertion under freshness window.)
          const second = await cachedRepo.aggregate<{ sum: number }>({
            filter: eq('category', 'cache'),
            measures: { sum: { op: 'sum', field: 'count' } },
            cache: { staleTime: 60 },
          });
          expect(Number(second.rows[0]?.sum)).toBe(100);
        },
      );

      it.skipIf(skipNoCache)(
        'write invalidates the cache: subsequent read sees the fresh result',
        async () => {
          const cachedRepo = ctx.cachedRepo;
          if (!cachedRepo || !cachedRepo.aggregate) return;
          await cachedRepo.create(harness.makeDoc({ name: 'wi1', category: 'wi', count: 100 }));
          const first = await cachedRepo.aggregate<{ sum: number }>({
            filter: eq('category', 'wi'),
            measures: { sum: { op: 'sum', field: 'count' } },
            cache: { staleTime: 60 },
          });
          expect(Number(first.rows[0]?.sum)).toBe(100);

          // Write through the repo — cache plugin's `after:create` hook
          // bumps the model version, orphaning the cached aggregate.
          await cachedRepo.create(harness.makeDoc({ name: 'wi2', category: 'wi', count: 999 }));
          const second = await cachedRepo.aggregate<{ sum: number }>({
            filter: eq('category', 'wi'),
            measures: { sum: { op: 'sum', field: 'count' } },
            cache: { staleTime: 60 },
          });
          // Auto-invalidation: write between calls busts the cache.
          expect(Number(second.rows[0]?.sum)).toBe(1099);
        },
      );

      it.skipIf(skipNoCache)('bypass: forces fresh fetch + overwrites cached entry', async () => {
        const cachedRepo = ctx.cachedRepo;
        if (!cachedRepo || !cachedRepo.aggregate) return;
        await cachedRepo.create(harness.makeDoc({ name: 'b1', category: 'bp', count: 50 }));
        await cachedRepo.aggregate({
          filter: eq('category', 'bp'),
          measures: { sum: { op: 'sum', field: 'count' } },
          cache: { staleTime: 60 },
        });
        await cachedRepo.create(harness.makeDoc({ name: 'b2', category: 'bp', count: 100 }));
        const fresh = await cachedRepo.aggregate<{ sum: number }>({
          filter: eq('category', 'bp'),
          measures: { sum: { op: 'sum', field: 'count' } },
          cache: { staleTime: 60, bypass: true },
        });
        expect(Number(fresh.rows[0]?.sum)).toBe(150);
      });

      it.skipIf(skipNoCache)(
        'tag invalidation via repo.cache.invalidateByTags clears matching entries',
        async () => {
          const cachedRepo = ctx.cachedRepo;
          if (!cachedRepo || !cachedRepo.aggregate) return;
          await cachedRepo.create(harness.makeDoc({ name: 'i1', category: 'inv', count: 10 }));
          await cachedRepo.aggregate({
            filter: eq('category', 'inv'),
            measures: { sum: { op: 'sum', field: 'count' } },
            cache: { staleTime: 60, tags: ['inv-tag'] },
          });

          // Plugin attaches `repo.cache` handle exposing invalidateByTags.
          const handle = (
            cachedRepo as unknown as {
              cache?: { invalidateByTags(tags: readonly string[]): Promise<number> };
            }
          ).cache;
          if (!handle) return; // older kit without the unified plugin
          const cleared = await handle.invalidateByTags(['inv-tag']);
          expect(cleared).toBeGreaterThanOrEqual(1);
        },
      );
    });

    // ──────────────────────────────────────────────────────────────────
    // aggregate — date buckets + keyset pagination
    //
    // Lives in its own describe with its own seed because the cross-kit
    // assertions need varied `createdAt` values (the parent seed leaves
    // createdAt at the harness default — fine for groupBy by category,
    // useless for bucketing). New docs use categories the parent doesn't
    // — so the seeds coexist without needing a deleteMany cleanup that
    // some kits refuse on an empty filter.
    // ──────────────────────────────────────────────────────────────────

    describe('aggregate — date buckets + keyset', () => {
      // Bucket-test categories. Distinct from the parent describe's
      // `'reader'` / `'admin'` so we can filter to JUST these rows.
      const BUCKET_CATS = ['bk-paid', 'bk-pending'] as const;

      // Keyset-test categories. Five values so the tests can walk
      // multiple pages.
      const KEYSET_CATS = ['ks-a', 'ks-b', 'ks-c', 'ks-d', 'ks-e'] as const;

      beforeEach(async () => {
        // Bucket fixture: 5 paid docs spread across Jan/Feb/Apr/Jul +
        // 1 pending in Feb. Identical timestamps + counts cross-kit.
        await ctx.repo.createMany!([
          harness.makeDoc({
            name: 'bk1',
            category: 'bk-paid',
            count: 100,
            createdAt: '2026-01-15T10:00:00Z',
          }),
          harness.makeDoc({
            name: 'bk2',
            category: 'bk-paid',
            count: 200,
            createdAt: '2026-01-22T10:00:00Z',
          }),
          harness.makeDoc({
            name: 'bk3',
            category: 'bk-paid',
            count: 300,
            createdAt: '2026-02-05T10:00:00Z',
          }),
          harness.makeDoc({
            name: 'bk4',
            category: 'bk-pending',
            count: 50,
            createdAt: '2026-02-05T10:00:00Z',
          }),
          harness.makeDoc({
            name: 'bk5',
            category: 'bk-paid',
            count: 400,
            createdAt: '2026-04-10T10:00:00Z',
          }),
          harness.makeDoc({
            name: 'bk6',
            category: 'bk-paid',
            count: 500,
            createdAt: '2026-07-20T10:00:00Z',
          }),
        ]);
        // Keyset fixture: 5 distinct categories, one doc each. Counts
        // are 10/11/30/40/50 so sum-by-category sort is well-defined.
        for (let i = 0; i < KEYSET_CATS.length; i++) {
          const cat = KEYSET_CATS[i] as string;
          await ctx.repo.create(harness.makeDoc({ name: cat, category: cat, count: 10 + i * 10 }));
        }
      });

      // ── Date buckets ─────────────────────────────────────────────
      // Same AggRequest → same bucketed rows on every kit. Bucket
      // labels are canonical ISO-shaped: `YYYY-MM` / `YYYY-MM-DD` /
      // `YYYY-Qn` / `YYYY` — byte-stable across backends so dashboards
      // render identically.

      it.skipIf(skipNoAgg)('date bucket month groups rows under YYYY-MM labels', async () => {
        if (!ctx.repo.aggregate) return;
        const result = await ctx.repo.aggregate<{ month: string; revenue: number }>({
          filter: { category: 'bk-paid' },
          dateBuckets: { month: { field: 'createdAt', interval: 'month' } },
          measures: { revenue: { op: 'sum', field: 'count' } },
          sort: { month: 1 },
        });
        expect(result.rows).toEqual([
          { month: '2026-01', revenue: 300 },
          { month: '2026-02', revenue: 300 },
          { month: '2026-04', revenue: 400 },
          { month: '2026-07', revenue: 500 },
        ]);
      });

      it.skipIf(skipNoAgg)('date bucket day emits YYYY-MM-DD', async () => {
        if (!ctx.repo.aggregate) return;
        const result = await ctx.repo.aggregate<{ day: string; n: number }>({
          filter: { category: 'bk-paid' },
          dateBuckets: { day: { field: 'createdAt', interval: 'day' } },
          measures: { n: { op: 'count' } },
          sort: { day: 1 },
        });
        expect(result.rows.map((r) => (r as { day: string }).day)).toEqual([
          '2026-01-15',
          '2026-01-22',
          '2026-02-05',
          '2026-04-10',
          '2026-07-20',
        ]);
      });

      it.skipIf(skipNoAgg)('date bucket quarter emits YYYY-Qn', async () => {
        if (!ctx.repo.aggregate) return;
        const result = await ctx.repo.aggregate<{ q: string; n: number }>({
          filter: { category: 'bk-paid' },
          dateBuckets: { q: { field: 'createdAt', interval: 'quarter' } },
          measures: { n: { op: 'count' } },
          sort: { q: 1 },
        });
        // Q1: Jan/Feb (3 docs); Q2: Apr (1 doc); Q3: Jul (1 doc).
        expect(result.rows).toEqual([
          { q: '2026-Q1', n: 3 },
          { q: '2026-Q2', n: 1 },
          { q: '2026-Q3', n: 1 },
        ]);
      });

      it.skipIf(skipNoAgg)('date bucket year emits YYYY', async () => {
        if (!ctx.repo.aggregate) return;
        const result = await ctx.repo.aggregate<{ year: string; n: number }>({
          filter: { category: 'bk-paid' },
          dateBuckets: { year: { field: 'createdAt', interval: 'year' } },
          measures: { n: { op: 'count' } },
        });
        expect(result.rows).toEqual([{ year: '2026', n: 5 }]);
      });

      // ── Custom-bin intervals ────────────────────────────────────
      // `{ every: N, unit }` form for arbitrary intervals like
      // 15-minute or 6-hour bins. Both kits emit identical labels
      // for the same input so cross-kit dashboards stay byte-stable.

      it.skipIf(skipNoCustomBuckets)('custom 15-minute bins', async () => {
        if (!ctx.repo.aggregate) return;
        // Seed 5 docs in JAN where we control timestamps tightly.
        // Categories tagged `bk2-*` so they don't collide with
        // existing bucket fixtures from the parent beforeEach.
        await ctx.repo.createMany!([
          harness.makeDoc({
            name: 'q1',
            category: 'bk2',
            count: 1,
            createdAt: '2026-04-15T10:00:00Z',
          }),
          harness.makeDoc({
            name: 'q2',
            category: 'bk2',
            count: 1,
            createdAt: '2026-04-15T10:14:00Z',
          }),
          harness.makeDoc({
            name: 'q3',
            category: 'bk2',
            count: 1,
            createdAt: '2026-04-15T10:15:00Z',
          }),
          harness.makeDoc({
            name: 'q4',
            category: 'bk2',
            count: 1,
            createdAt: '2026-04-15T10:29:00Z',
          }),
          harness.makeDoc({
            name: 'q5',
            category: 'bk2',
            count: 1,
            createdAt: '2026-04-15T10:30:00Z',
          }),
        ]);
        const result = await ctx.repo.aggregate<{ bin: string; n: number }>({
          filter: eq('category', 'bk2'),
          dateBuckets: {
            bin: { field: 'createdAt', interval: { every: 15, unit: 'minute' } },
          },
          measures: { n: { op: 'count' } },
          sort: { bin: 1 },
        });
        expect(result.rows).toEqual([
          { bin: '2026-04-15T10:00', n: 2 },
          { bin: '2026-04-15T10:15', n: 2 },
          { bin: '2026-04-15T10:30', n: 1 },
        ]);
      });

      it.skipIf(skipNoSubMinuteBuckets)('named hour bucket emits YYYY-MM-DDTHH:00', async () => {
        if (!ctx.repo.aggregate) return;
        await ctx.repo.createMany!([
          harness.makeDoc({
            name: 'h1',
            category: 'bk3',
            count: 1,
            createdAt: '2026-04-15T10:15:00Z',
          }),
          harness.makeDoc({
            name: 'h2',
            category: 'bk3',
            count: 1,
            createdAt: '2026-04-15T10:45:00Z',
          }),
          harness.makeDoc({
            name: 'h3',
            category: 'bk3',
            count: 1,
            createdAt: '2026-04-15T11:05:00Z',
          }),
        ]);
        const result = await ctx.repo.aggregate<{ hour: string; n: number }>({
          filter: eq('category', 'bk3'),
          dateBuckets: { hour: { field: 'createdAt', interval: 'hour' } },
          measures: { n: { op: 'count' } },
          sort: { hour: 1 },
        });
        expect(result.rows).toEqual([
          { hour: '2026-04-15T10:00', n: 2 },
          { hour: '2026-04-15T11:00', n: 1 },
        ]);
      });

      it.skipIf(skipNoAgg)('date bucket combines with groupBy column', async () => {
        if (!ctx.repo.aggregate) return;
        const result = await ctx.repo.aggregate<{
          month: string;
          category: string;
          n: number;
        }>({
          filter: in_('category', [...BUCKET_CATS]),
          dateBuckets: { month: { field: 'createdAt', interval: 'month' } },
          groupBy: 'category',
          measures: { n: { op: 'count' } },
          sort: { month: 1, category: 1 },
        });
        expect(result.rows).toEqual([
          { month: '2026-01', category: 'bk-paid', n: 2 },
          { month: '2026-02', category: 'bk-paid', n: 1 },
          { month: '2026-02', category: 'bk-pending', n: 1 },
          { month: '2026-04', category: 'bk-paid', n: 1 },
          { month: '2026-07', category: 'bk-paid', n: 1 },
        ]);
      });

      // ── Keyset pagination ────────────────────────────────────────
      // Cursor format is opaque + kit-specific (cross-kit byte
      // stability NOT promised), but the page-walking contract is
      // universal: chaining `next` → `after` walks the full result
      // set with no overlaps and no gaps.

      it.skipIf(skipNoAgg)('aggregatePaginate keyset walks all groups via cursor', async () => {
        if (!ctx.repo.aggregatePaginate) return;
        type Row = { category: string; n: number };
        type PaginateResult = OffsetPaginationResult<Row> | KeysetAggPaginationResult<Row>;
        const seen: string[] = [];
        let cursor: string | null = null;
        // Bind through a non-optional alias so TS sees a concrete
        // signature (the contract types `aggregatePaginate?` as
        // optional, which loses the union return when read inline).
        // `.bind(repo)` preserves `this` — kits implement the method
        // on their Repository class and rely on `this._buildContext`.
        const aggregatePaginate = ctx.repo.aggregatePaginate.bind(ctx.repo) as NonNullable<
          typeof ctx.repo.aggregatePaginate
        >;

        for (let i = 0; i < 10; i++) {
          const result: PaginateResult = await aggregatePaginate<Row>({
            filter: in_('category', [...KEYSET_CATS]),
            groupBy: 'category',
            measures: { n: { op: 'count' } },
            sort: { category: 1 },
            pagination: 'keyset',
            limit: 2,
            ...(cursor ? { after: cursor } : {}),
          });
          expect(result.method).toBe('keyset');
          if (result.method !== 'keyset') throw new Error('expected keyset envelope');
          for (const row of result.data) seen.push(row.category);
          cursor = result.next;
          if (!result.hasMore) break;
        }
        expect(seen).toEqual([...KEYSET_CATS]);
      });

      it.skipIf(skipNoAgg)(
        'aggregatePaginate keyset hasMore is false on the final page',
        async () => {
          if (!ctx.repo.aggregatePaginate) return;
          type Row = { category: string; n: number };
          // Bind through a non-optional alias so TS sees a concrete
          // signature (the contract types `aggregatePaginate?` as
          // optional, which loses the union return when read inline).
          // `.bind(repo)` preserves `this` — kits implement the method
          // on their Repository class and rely on `this._buildContext`.
          const aggregatePaginate = ctx.repo.aggregatePaginate.bind(ctx.repo) as NonNullable<
            typeof ctx.repo.aggregatePaginate
          >;

          type PaginateResult = OffsetPaginationResult<Row> | KeysetAggPaginationResult<Row>;
          const result: PaginateResult = await aggregatePaginate<Row>({
            filter: in_('category', [...KEYSET_CATS]),
            groupBy: 'category',
            measures: { n: { op: 'count' } },
            sort: { category: 1 },
            pagination: 'keyset',
            limit: 100, // larger than result set
          });
          expect(result.method).toBe('keyset');
          if (result.method !== 'keyset') throw new Error('expected keyset envelope');
          expect(result.data).toHaveLength(KEYSET_CATS.length);
          expect(result.hasMore).toBe(false);
          expect(result.next).toBeNull();
        },
      );
    });

    // ──────────────────────────────────────────────────────────────────
    // Pagination edges
    // ──────────────────────────────────────────────────────────────────

    describe('pagination edges', () => {
      beforeEach(async () => {
        for (let i = 0; i < 5; i++) {
          await ctx.repo.create(harness.makeDoc({ name: `p${i}`, count: i, createdAt: isoAt(i) }));
        }
      });

      it('page beyond last returns empty docs array, total reflects real count', async () => {
        const out = (await ctx.repo.getAll({
          page: 99,
          limit: 10,
          sort: 'createdAt',
        })) as { data?: unknown[]; total?: number };
        // Offset envelope — every kit returns { data, total, ... }
        expect(Array.isArray(out.data)).toBe(true);
        expect(out.data).toHaveLength(0);
        expect(out.total).toBe(5);
      });

      it('limit larger than dataset returns all rows, no error', async () => {
        const out = (await ctx.repo.getAll({
          page: 1,
          limit: 1000,
          sort: 'createdAt',
        })) as { data: unknown[]; total: number };
        expect(out.data).toHaveLength(5);
        expect(out.total).toBe(5);
      });

      it('explicit filter in pagination narrows results consistently', async () => {
        const out = (await ctx.repo.getAll({
          filters: { count: 3 } as Partial<TDoc> & Record<string, unknown>,
          page: 1,
          limit: 10,
        })) as { data: unknown[]; total: number };
        expect(out.data).toHaveLength(1);
        expect(out.total).toBe(1);
      });

      // ────────────────────────────────────────────────────────────
      // `pages` on an EMPTY result — one answer, every envelope.
      //
      // This field had NO assertion anywhere in this suite, and two
      // kits drifted in the gap: the primary offset path computed a
      // plain `ceil` (empty ⇒ 0) while the aggregate and lookup paths
      // computed `Math.max(1, ceil(...))` (empty ⇒ 1). The formulas
      // differ ONLY when `total` is 0, which is why every existing
      // pagination test agreed — the case above has `total: 5`, where
      // both answer 1.
      //
      // It reached a consumer as golden-fixture drift: adding a
      // `lookups` join to an unchanged list read reroutes it onto the
      // divergent path and flipped `pages` from 0 to 1.
      //
      // 0 is the contract. `pages` is "how many pages of results
      // exist", and zero rows fill zero pages; it is also what every
      // kit's primary path already returned, what `countStrategy:
      // 'none'` returns, and what arc's published empty-envelope
      // test double asserts.
      // ────────────────────────────────────────────────────────────

      // arc's list routes default to `countStrategy: 'capped'`. Every kit accepts it:
      // under the ceiling the total is exact and says so; at the ceiling the kit either
      // flags a floor or counts exactly. `hasNext` never depends on the count.
      it("countStrategy: 'capped' is accepted (exact under the ceiling, a flagged floor or exact at it)", async () => {
        type Page = { data: unknown[]; total: number; hasNext: boolean; totalIsEstimate?: boolean };
        const under = (await ctx.repo.getAll({
          page: 1,
          limit: 2,
          sort: 'createdAt',
          countStrategy: 'capped',
          countLimit: 100,
        })) as Page;
        expect(under.data).toHaveLength(2);
        expect(under.total).toBe(5);
        expect(under.totalIsEstimate).toBe(false);
        expect(under.hasNext).toBe(true);

        const at = (await ctx.repo.getAll({
          page: 1,
          limit: 2,
          sort: 'createdAt',
          countStrategy: 'capped',
          countLimit: 3,
        })) as Page;
        expect(at.data).toHaveLength(2);
        expect(typeof at.totalIsEstimate).toBe('boolean');
        expect(at.total).toBe(at.totalIsEstimate ? 3 : 5);
        expect(at.hasNext).toBe(true);
      });

      it('empty result reports pages: 0 (offset envelope)', async () => {
        const out = (await ctx.repo.getAll({
          filters: { count: 999_999 } as Partial<TDoc> & Record<string, unknown>,
          page: 1,
          limit: 10,
        })) as { data: unknown[]; total: number; pages: number };
        expect(out.data).toHaveLength(0);
        expect(out.total).toBe(0);
        expect(out.pages).toBe(0);
      });

      it.skipIf(skipNoAgg)(
        'empty result reports pages: 0 (aggregatePaginate offset envelope)',
        async () => {
          if (!ctx.repo.aggregatePaginate) return;
          type Row = { category: string; n: number };
          // Bind through a non-optional alias — same reason as the
          // keyset cases above: the contract types the method as
          // optional, which loses the union return when read inline.
          const aggregatePaginate = ctx.repo.aggregatePaginate.bind(ctx.repo) as NonNullable<
            typeof ctx.repo.aggregatePaginate
          >;
          const result = await aggregatePaginate<Row>({
            filter: eq('category', '__no_such_category__'),
            groupBy: 'category',
            measures: { n: { op: 'count' } },
            page: 1,
            limit: 10,
          });
          expect(result.method).toBe('offset');
          if (result.method !== 'offset') throw new Error('expected offset envelope');
          expect(result.data).toHaveLength(0);
          expect(result.total).toBe(0);
          expect(result.pages).toBe(0);
        },
      );
    });

    // ──────────────────────────────────────────────────────────────────
    // Filter IR corner cases
    // ──────────────────────────────────────────────────────────────────

    describe('Filter IR compilation parity', () => {
      beforeEach(async () => {
        await ctx.repo.createMany!([
          harness.makeDoc({ name: 'plain', category: 'a', count: 1, notes: 'hello world' }),
          harness.makeDoc({ name: 'pct', category: 'a', count: 2, notes: '50% off' }),
          harness.makeDoc({ name: 'under', category: 'b', count: 3, notes: 'file_name.txt' }),
          harness.makeDoc({ name: 'back', category: 'b', count: 4, notes: 'back\\slash' }),
          harness.makeDoc({ name: 'nullnote', category: null, count: 5, notes: null }),
        ]);
      });

      it('in_([]) matches nothing (not everything)', async () => {
        const rows = await ctx.repo.findAll!(in_('category', []));
        expect(rows).toHaveLength(0);
      });

      it('in_ with non-empty list matches those values', async () => {
        const rows = await ctx.repo.findAll!(in_('category', ['a']));
        expect(rows).toHaveLength(2);
      });

      it('eq null matches rows where the field is null', async () => {
        const rows = await ctx.repo.findAll!(isNull('category'));
        expect(rows).toHaveLength(1);
        expect(rows[0]?.name).toBe('nullnote');
      });

      it('ne does not include null-valued rows (SQL 3VL / Mongo parity)', async () => {
        // Both SQL (3-valued logic) and Mongo exclude null rows from
        // `field != 'a'` — the parity is what matters here.
        const rows = await ctx.repo.findAll!(ne('category', 'a'));
        const names = rows.map((r) => r.name).sort();
        // 'nullnote' row has category=null — excluded by ne semantics.
        expect(names).toEqual(['back', 'under']);
      });

      it('like with % metacharacter in the value matches literally', async () => {
        // '50% off' should match '50\\% off' with a literal percent.
        // Delegates escape responsibility to the compiler — if either
        // backend fails to escape, all rows come back (false positive).
        const rows = await ctx.repo.findAll!(like('notes', '50\\% off'));
        expect(rows.map((r) => r.name)).toEqual(['pct']);
      });

      it('like with _ metacharacter in the value matches literally', async () => {
        const rows = await ctx.repo.findAll!(like('notes', 'file\\_name.txt'));
        expect(rows.map((r) => r.name)).toEqual(['under']);
      });

      // Case sensitivity — `'sensitive'` must be EXACT on every backend.
      // SQLite LIKE folds ASCII case; MySQL `_ci` collations fold case and
      // accents; `LIKE BINARY` matches bytes, so `_` hits half a multi-byte
      // char. Each bit a kit once.
      describe("case-sensitive string ops ('sensitive')", () => {
        beforeEach(async () => {
          await ctx.repo.createMany!(
            ['run:a', 'Run:a', 'RUN:B', 'Élan', 'élan', 'qé', 'qz', 'a*b', 'q?', '[x]'].map(
              (notes, i) =>
                harness.makeDoc({ name: `cs${i}`, category: 'cs', count: 100 + i, notes }),
            ),
          );
        });
        const notesOf = async (filter: Parameters<NonNullable<typeof ctx.repo.findAll>>[0]) =>
          (await ctx.repo.findAll!(and(eq('category', 'cs'), filter as never)))
            .map((r) => r.notes)
            .sort();

        it.skipIf(skipNoCaseSensitive)('startsWith matches exact case only', async () => {
          expect(await notesOf(startsWith('notes', 'run:', 'sensitive'))).toEqual(['run:a']);
        });
        // Ungated: every kit must fold ASCII case under the default.
        it('the insensitive default still folds ASCII case', async () => {
          expect(await notesOf(startsWith('notes', 'run:'))).toEqual(
            ['RUN:B', 'Run:a', 'run:a'].sort(),
          );
        });
        it.skipIf(skipNoCaseSensitive)('endsWith and contains match exact case only', async () => {
          expect(await notesOf(endsWith('notes', ':B', 'sensitive'))).toEqual(['RUN:B']);
          expect(await notesOf(contains('notes', 'UN', 'sensitive'))).toEqual(['RUN:B']);
        });
        it.skipIf(skipNoCaseSensitive)('non-ASCII case is exact', async () => {
          expect(await notesOf(startsWith('notes', 'É', 'sensitive'))).toEqual(['Élan']);
          expect(await notesOf(startsWith('notes', 'é', 'sensitive'))).toEqual(['élan']);
        });
        it.skipIf(skipNoLikeWildcards)(
          "like's `_` is one character, even a multi-byte one",
          async () => {
            expect(await notesOf(like('notes', 'q_', 'sensitive'))).toEqual(
              ['q?', 'qz', 'qé'].sort(),
            );
          },
        );
        it.skipIf(skipNoCaseSensitive)(
          'glob / regex metacharacters in the value are literal',
          async () => {
            expect(await notesOf(startsWith('notes', 'a*', 'sensitive'))).toEqual(['a*b']);
            expect(await notesOf(endsWith('notes', '?', 'sensitive'))).toEqual(['q?']);
            expect(await notesOf(startsWith('notes', '[x', 'sensitive'))).toEqual(['[x]']);
          },
        );
      });

      it('nested and/or composes correctly', async () => {
        // (category = a AND count > 1) OR name = 'back'
        const rows = await ctx.repo.findAll!(
          or(and(eq('category', 'a'), gt('count', 1)), eq('name', 'back')),
        );
        const names = rows.map((r) => r.name).sort();
        expect(names).toEqual(['back', 'pct']);
      });
    });

    // ──────────────────────────────────────────────────────────────────
    // isDuplicateKeyError classification
    // ──────────────────────────────────────────────────────────────────

    describe.skipIf(!harness.features.duplicateKeyError)('isDuplicateKeyError', () => {
      it('returns true for a unique-constraint / E11000 violation', async () => {
        await ctx.repo.create(harness.makeDoc({ name: 'dup', email: 'dup@x.com' }));
        let caught: unknown;
        try {
          await ctx.repo.create(harness.makeDoc({ name: 'dup2', email: 'dup@x.com' }));
        } catch (err) {
          caught = err;
        }
        expect(caught).toBeDefined();
        expect(ctx.repo.isDuplicateKeyError?.(caught)).toBe(true);
      });

      it('returns false for unrelated errors', async () => {
        const notDup = new Error('something else');
        expect(ctx.repo.isDuplicateKeyError?.(notDup)).toBe(false);
        expect(ctx.repo.isDuplicateKeyError?.(null)).toBe(false);
        expect(ctx.repo.isDuplicateKeyError?.('plain string')).toBe(false);
      });
    });

    // ──────────────────────────────────────────────────────────────────
    // getOrCreate
    // ──────────────────────────────────────────────────────────────────

    describe.skipIf(!harness.features.getOrCreate)('getOrCreate', () => {
      it('inserts when no row matches filter (created: true)', async () => {
        if (!ctx.repo.getOrCreate) return;
        const result = await ctx.repo.getOrCreate(
          { email: 'fresh@x.com' },
          harness.makeDoc({ name: 'Fresh', email: 'fresh@x.com' }),
        );
        expect((result.doc as { name: string }).name).toBe('Fresh');
        expect(result.created).toBe(true);
        const all = await ctx.repo.findAll!();
        expect(all).toHaveLength(1);
      });

      it('returns existing row when filter matches (created: false, no insert)', async () => {
        if (!ctx.repo.getOrCreate) return;
        await ctx.repo.create(harness.makeDoc({ name: 'Existing', email: 'existing@x.com' }));
        const result = await ctx.repo.getOrCreate(
          { email: 'existing@x.com' },
          harness.makeDoc({ name: 'WouldOverwrite', email: 'existing@x.com' }),
        );
        expect((result.doc as { name: string }).name).toBe('Existing');
        expect(result.created).toBe(false);
        const all = await ctx.repo.findAll!();
        expect(all).toHaveLength(1);
      });
    });

    // ──────────────────────────────────────────────────────────────────
    // withTransaction — commit + rollback
    // ──────────────────────────────────────────────────────────────────

    describe.skipIf(!harness.features.transactions)('withTransaction', () => {
      it('commits when callback resolves', async () => {
        await ctx.repo.withTransaction!(async (txRepo) => {
          await txRepo.create(harness.makeDoc({ name: 'tx-committed', email: 'c@x.com' }));
        });
        const rows = await ctx.repo.findAll!({ name: 'tx-committed' });
        expect(rows).toHaveLength(1);
      });

      it('rolls back on thrown error — no row persists', async () => {
        const err = new Error('boom');
        let caught: unknown;
        try {
          await ctx.repo.withTransaction!(async (txRepo) => {
            await txRepo.create(harness.makeDoc({ name: 'tx-rollback', email: 'r@x.com' }));
            throw err;
          });
        } catch (e) {
          caught = e;
        }
        expect(caught).toBe(err);
        const rows = await ctx.repo.findAll!({ name: 'tx-rollback' });
        expect(rows).toHaveLength(0);
      });

      it('the callback receives a TransactionHandle — the outbox join point', async () => {
        // `uow.session` is how work OUTSIDE the repository joins the same
        // transaction (outbox rows, most importantly). Driver-session kits
        // populate it; connection-bound kits pass an empty handle — but the
        // ARGUMENT itself is contract: omitting it strands transactional
        // outbox writes with no way to enlist.
        let handle: unknown = 'never-called';
        await ctx.repo.withTransaction!(async (_txRepo, uow) => {
          handle = uow;
        });
        expect(typeof handle).toBe('object');
        expect(handle).not.toBeNull();
      });

      it('reads inside the txRepo see writes inside the same callback', async () => {
        await ctx.repo.withTransaction!(async (txRepo) => {
          const created = await txRepo.create(
            harness.makeDoc({ name: 'tx-read', email: 'rr@x.com' }),
          );
          const id = idOf(created, harness.idField)!;
          const back = await txRepo.getById(id);
          expect(back?.name).toBe('tx-read');
        });
      });

      // ────────────────────────────────────────────────────────────────
      // Declared capability vs OBSERVED behaviour.
      //
      // A capability descriptor is a promise made to callers who cannot
      // see the implementation. Two of them are cheap to verify here and
      // were each wrong in a shipped kit: `nestedTransactions: true` on a
      // tx-bound repo that throws on nesting, and an undeclared
      // `transactionRetry` under an envelope that then added a second
      // retry policy on top of a self-retrying driver.
      // ────────────────────────────────────────────────────────────────

      it('declares WHO retries a transient conflict — undeclared ownership stacks retry policies', () => {
        const caps = (ctx.repo as { capabilities?: RepoCapabilities }).capabilities;
        expect(
          caps?.transactionRetry,
          'a repository exposing withTransaction must declare capabilities.transactionRetry: ' +
            "'managed' (the kit retries internally, callers invoke it once) or 'caller' " +
            '(single attempt, an outer envelope owns the loop)',
        ).toMatch(/^(managed|caller)$/);
      });

      it('nestedTransactions matches what a nested call ACTUALLY does', async () => {
        const caps = (ctx.repo as { capabilities?: RepoCapabilities }).capabilities;
        let nestedWorked: boolean;
        try {
          await ctx.repo.withTransaction!(async (txRepo) => {
            await (
              txRepo as { withTransaction?: (fn: () => Promise<void>) => Promise<void> }
            ).withTransaction?.(async () => {});
          });
          nestedWorked = true;
        } catch {
          nestedWorked = false;
        }
        expect(
          nestedWorked,
          `capabilities.nestedTransactions is ${String(caps?.nestedTransactions)} but a nested ` +
            `withTransaction ${nestedWorked ? 'succeeded' : 'threw'} — the descriptor must ` +
            'describe THIS repository, not the underlying driver',
        ).toBe(caps?.nestedTransactions === true);
      });
    });

    // ──────────────────────────────────────────────────────────────────
    // Optimistic concurrency — ifVersion CAS
    //
    // The contract's teeth: a stale version THROWS VersionConflictError —
    // never returns null (null means not-found, and collapsing the two
    // invites a blind retry that clobbers the concurrent write). Gated on
    // the capability; kits without it skip, and the ifVersion doc requires
    // them to throw on the option rather than ignore it.
    // ──────────────────────────────────────────────────────────────────

    describe.skipIf(!harness.features.optimisticConcurrency)('ifVersion CAS', () => {
      const versionOf = (doc: unknown): number =>
        Number((doc as Record<string, unknown>)[harness.versionField ?? 'version']);

      it('a matching version applies the write and increments the version', async () => {
        const created = await ctx.repo.create(
          harness.makeDoc({ name: 'cas-ok', email: 'cas@x.com' }),
        );
        const id = idOf(created, harness.idField)!;
        const v0 = versionOf(created);
        const updated = await ctx.repo.update(id, { name: 'cas-ok-2' } as Partial<TDoc>, {
          ifVersion: v0,
        });
        expect(updated?.name).toBe('cas-ok-2');
        expect(versionOf(updated)).toBe(v0 + 1);
      });

      it('a STALE version throws VersionConflictError — never null', async () => {
        const created = await ctx.repo.create(
          harness.makeDoc({ name: 'cas-stale', email: 'stale@x.com' }),
        );
        const id = idOf(created, harness.idField)!;
        const v0 = versionOf(created);
        // Concurrent writer moves the version forward.
        await ctx.repo.update(id, { name: 'cas-stale-2' } as Partial<TDoc>, { ifVersion: v0 });

        let caught: unknown;
        try {
          await ctx.repo.update(id, { name: 'cas-stale-3' } as Partial<TDoc>, { ifVersion: v0 });
        } catch (e) {
          caught = e;
        }
        expect(isVersionConflictError(caught)).toBe(true);
        // The losing write must not have applied.
        const current = await ctx.repo.getById(id);
        expect(current?.name).toBe('cas-stale-2');
      });

      it('not-found stays null — a missing record is NOT a version conflict', async () => {
        const ghost = harness.missingId ?? '000000000000000000000000';
        const out = await ctx.repo.update(ghost, { name: 'x' } as Partial<TDoc>, { ifVersion: 1 });
        expect(out).toBeNull();
      });
    });

    // `ifVersion` is honoured or refused, never ignored: an ignored guard is a lost
    // update that looks like success. CAS is defined for `update` only, so every other
    // write refuses it; a kit without the capability refuses it on `update` too.
    describe('ifVersion is honoured or refused, never ignored', () => {
      const casKit = harness.features.optimisticConcurrency === true;
      const caught = async (write: () => Promise<unknown>): Promise<unknown> => {
        try {
          await write();
        } catch (e) {
          return e;
        }
        return undefined;
      };

      it('update with a stale ifVersion writes nothing', async () => {
        const created = await ctx.repo.create(
          harness.makeDoc({ name: 'ifv-update', email: 'ifv-update@x.com' }),
        );
        const id = idOf(created, harness.idField)!;
        const stored = Number(
          (created as Record<string, unknown>)[harness.versionField ?? 'version'],
        );
        const stale = Number.isFinite(stored) ? stored + 7 : 7;
        const err = await caught(() =>
          ctx.repo.update(id, { name: 'ifv-ignored' } as Partial<TDoc>, { ifVersion: stale }),
        );
        expect(
          casKit ? isVersionConflictError(err) : isUnsupportedOptionError(err),
          `update({ ifVersion }) must ${casKit ? 'throw VersionConflictError' : 'throw UnsupportedOptionError'}, got ${String(err)}`,
        ).toBe(true);
        expect((await ctx.repo.getById(id))?.name).toBe('ifv-update');
      });

      it('create, createMany and updateMany refuse ifVersion and write nothing', async () => {
        const seeded = await ctx.repo.create(
          harness.makeDoc({ name: 'ifv-seed', email: 'ifv-seed@x.com' }),
        );
        const seedId = idOf(seeded, harness.idField)!;
        const before = (await ctx.repo.findAll!()).length;

        const writes: [string, () => Promise<unknown>][] = [
          [
            'create',
            () =>
              ctx.repo.create(harness.makeDoc({ name: 'ifv-c', email: 'ifv-c@x.com' }), {
                ifVersion: 1,
              }),
          ],
          [
            'updateMany',
            () => ctx.repo.updateMany({ name: 'ifv-seed' }, { name: 'ifv-um' }, { ifVersion: 1 }),
          ],
        ];
        if (ctx.repo.createMany) {
          const createMany = ctx.repo.createMany.bind(ctx.repo);
          writes.push([
            'createMany',
            () =>
              createMany([harness.makeDoc({ name: 'ifv-cm', email: 'ifv-cm@x.com' })], {
                ifVersion: 1,
              }),
          ]);
        }
        for (const [op, write] of writes) {
          const err = await caught(write);
          expect(
            isUnsupportedOptionError(err),
            `${op}({ ifVersion }) must throw UnsupportedOptionError, got ${String(err)}`,
          ).toBe(true);
        }
        expect((await ctx.repo.findAll!()).length).toBe(before);
        expect((await ctx.repo.getById(seedId))?.name).toBe('ifv-seed');
      });
    });

    // ────────────────────────────────────────────────────────────────
    // Tenant purge — compliance-grade cleanup primitive
    // ────────────────────────────────────────────────────────────────
    //
    // Scenarios use the `category` field as a tenant-id proxy — it's
    // declared on ConformanceDoc and every kit's schema accepts it.
    // The `soft` strategy is deliberately NOT exercised here: it requires
    // writable `deleted` / `deletedAt` fields that aren't part of the
    // shared doc shape. Each kit covers `soft` in its own integration
    // tests against its actual schema.
    describe('purgeByField (tenant cleanup)', () => {
      const seedTwoTenants = async () => {
        await ctx.repo.create(harness.makeDoc({ name: 'a-1', category: 'org-a' }));
        await ctx.repo.create(harness.makeDoc({ name: 'a-2', category: 'org-a' }));
        await ctx.repo.create(harness.makeDoc({ name: 'a-3', category: 'org-a' }));
        await ctx.repo.create(harness.makeDoc({ name: 'b-1', category: 'org-b' }));
        await ctx.repo.create(harness.makeDoc({ name: 'b-2', category: 'org-b' }));
      };

      it.skipIf(skipNoPurge)('hard: removes every matching row, leaves others intact', async () => {
        await seedTwoTenants();

        const result = await ctx.repo.purgeByField!('category', 'org-a', { type: 'hard' });

        expect(result.ok).toBe(true);
        expect(result.strategy).toBe('hard');
        expect(result.processed).toBe(3);
        expect(typeof result.durationMs).toBe('number');

        expect(await ctx.repo.count!({ category: 'org-a' })).toBe(0);
        expect(await ctx.repo.count!({ category: 'org-b' })).toBe(2);
      });

      it.skipIf(skipNoPurge)('hard: empty match completes ok with processed: 0', async () => {
        const result = await ctx.repo.purgeByField!('category', 'nonexistent', { type: 'hard' });
        expect(result.ok).toBe(true);
        expect(result.processed).toBe(0);
      });

      it.skipIf(skipNoPurge)('anonymize: overwrites declared fields, keeps the row', async () => {
        await seedTwoTenants();

        const result = await ctx.repo.purgeByField!('category', 'org-a', {
          type: 'anonymize',
          fields: { name: '[REDACTED]', notes: null },
        });

        expect(result.ok).toBe(true);
        expect(result.strategy).toBe('anonymize');
        expect(result.processed).toBe(3);

        // Rows still exist (count by category unchanged) but PII fields cleared.
        expect(await ctx.repo.count!({ category: 'org-a' })).toBe(3);
        const redacted = await ctx.repo.findAll!({ category: 'org-a' });
        for (const row of redacted) {
          expect(row.name).toBe('[REDACTED]');
          expect(row.notes).toBeNull();
        }

        // Other tenant untouched.
        const others = await ctx.repo.findAll!({ category: 'org-b' });
        for (const row of others) {
          expect(row.name).not.toBe('[REDACTED]');
        }
      });

      it.skipIf(skipNoPurge)('skip: no-op, returns reason and processed: 0', async () => {
        await seedTwoTenants();

        const result = await ctx.repo.purgeByField!('category', 'org-a', {
          type: 'skip',
          reason: 'audit-retained-per-SOX',
        });

        expect(result.ok).toBe(true);
        expect(result.strategy).toBe('skip');
        expect(result.processed).toBe(0);
        expect(result.skipReason).toBe('audit-retained-per-SOX');

        // Nothing changed.
        expect(await ctx.repo.count!({ category: 'org-a' })).toBe(3);
        expect(await ctx.repo.count!({ category: 'org-b' })).toBe(2);
      });

      it.skipIf(skipNoPurge)(
        'chunking: batchSize honored, onProgress fires per chunk',
        async () => {
          // Seed 25 rows for org-a so a batchSize of 10 yields 3 chunks (10 + 10 + 5).
          for (let i = 0; i < 25; i++) {
            await ctx.repo.create(harness.makeDoc({ name: `chunk-${i}`, category: 'org-chunk' }));
          }

          const progressEvents: Array<{ processed: number; chunkSize: number }> = [];
          const result = await ctx.repo.purgeByField!(
            'category',
            'org-chunk',
            { type: 'hard' },
            {
              batchSize: 10,
              onProgress: (event) => {
                progressEvents.push({ processed: event.processed, chunkSize: event.chunkSize });
              },
            },
          );

          expect(result.processed).toBe(25);
          expect(progressEvents.length).toBe(3);
          expect(progressEvents[0]).toEqual({ processed: 10, chunkSize: 10 });
          expect(progressEvents[1]).toEqual({ processed: 20, chunkSize: 10 });
          expect(progressEvents[2]).toEqual({ processed: 25, chunkSize: 5 });
          expect(await ctx.repo.count!({ category: 'org-chunk' })).toBe(0);
        },
      );

      it.skipIf(skipNoPurge)('idempotent: re-running on the same tenant is a no-op', async () => {
        await seedTwoTenants();

        const first = await ctx.repo.purgeByField!('category', 'org-a', { type: 'hard' });
        expect(first.processed).toBe(3);

        const second = await ctx.repo.purgeByField!('category', 'org-a', { type: 'hard' });
        expect(second.ok).toBe(true);
        expect(second.processed).toBe(0);
      });

      it.skipIf(skipNoPurge)('scoping: only rows matching field=value are affected', async () => {
        // Cross-tenant safety check — the most important invariant.
        await seedTwoTenants();
        const totalBefore = await ctx.repo.count!({});

        await ctx.repo.purgeByField!('category', 'org-a', { type: 'hard' });

        const totalAfter = await ctx.repo.count!({});
        expect(totalAfter).toBe(totalBefore - 3);
        expect(await ctx.repo.count!({ category: 'org-b' })).toBe(2);
      });

      it.skipIf(skipNoPurge)(
        'abort signal: stops between chunks, returns partial count',
        async () => {
          for (let i = 0; i < 25; i++) {
            await ctx.repo.create(harness.makeDoc({ name: `abort-${i}`, category: 'org-abort' }));
          }

          const controller = new AbortController();
          const result = await ctx.repo.purgeByField!(
            'category',
            'org-abort',
            { type: 'hard' },
            {
              batchSize: 10,
              signal: controller.signal,
              onProgress: (event) => {
                // Abort after the first chunk lands.
                if (event.processed === 10) controller.abort();
              },
            },
          );

          // Aborted runs report ok: false; the chunks that did commit stay committed.
          expect(result.ok).toBe(false);
          expect(result.processed).toBe(10);
          const remaining = await ctx.repo.count!({ category: 'org-abort' });
          expect(remaining).toBe(15);
        },
      );

      it.skipIf(skipNoPurge)(
        'retry policy is plumbed through (default no retry, opt-in works)',
        async () => {
          // Smoke test for the retry surface: pass a never-firing
          // `shouldRetry` (defaults to retry-all) with maxAttempts=1 to
          // verify the option is at least accepted by the orchestrator.
          // The actual retry behavior — exponential backoff, transient
          // detection — gets per-kit coverage in unit tests where the
          // driver can be made to fail deterministically.
          await seedTwoTenants();
          const result = await ctx.repo.purgeByField!(
            'category',
            'org-a',
            { type: 'hard' },
            {
              retry: { maxAttempts: 1, baseDelayMs: 10 },
            },
          );
          expect(result.ok).toBe(true);
          expect(result.processed).toBe(3);
        },
      );
    });

    // ────────────────────────────────────────────────────────────────
    // archiveByFilter — cold-storage extraction (write-before-delete)
    // ────────────────────────────────────────────────────────────────
    describe('archiveByFilter (cold-storage extraction)', () => {
      /** In-memory sink — duplicate-tolerant by keying on the id field. */
      const makeSink = () => {
        const byId = new Map<string, TDoc>();
        let flushes = 0;
        return {
          sink: {
            write: async (docs: readonly TDoc[]) => {
              for (const doc of docs) {
                byId.set(String((doc as Record<string, unknown>)[harness.idField]), doc);
              }
            },
            flush: async () => {
              flushes += 1;
            },
          },
          get docs() {
            return [...byId.values()];
          },
          get flushes() {
            return flushes;
          },
        };
      };

      const seedTenants = async (hot: number, keep: number) => {
        for (let i = 0; i < hot; i++) {
          await ctx.repo.create(harness.makeDoc({ name: `arch-${i}`, category: 'org-cold' }));
        }
        for (let i = 0; i < keep; i++) {
          await ctx.repo.create(harness.makeDoc({ name: `keep-${i}`, category: 'org-hot' }));
        }
      };

      it.skipIf(skipNoArchive)(
        'moves matching rows into the sink and removes them from the hot store',
        async () => {
          if (!ctx.repo.archiveByFilter) return;
          await seedTenants(3, 2);
          const memory = makeSink();

          const result = await ctx.repo.archiveByFilter({ category: 'org-cold' }, memory.sink);

          expect(result.ok).toBe(true);
          expect(result.processed).toBe(3);
          expect(memory.docs).toHaveLength(3);
          expect(await ctx.repo.count!({ category: 'org-cold' })).toBe(0);
          expect(await ctx.repo.count!({ category: 'org-hot' })).toBe(2);
          expect(memory.flushes).toBe(1);
        },
      );

      it.skipIf(skipNoArchive)(
        'write-before-delete: a failing sink aborts with every row still hot',
        async () => {
          if (!ctx.repo.archiveByFilter) return;
          await seedTenants(3, 0);

          const result = await ctx.repo.archiveByFilter(
            { category: 'org-cold' },
            {
              write: async () => {
                throw new Error('sink unavailable');
              },
            },
          );

          expect(result.ok).toBe(false);
          expect(result.error?.phase).toBe('sink');
          expect(result.processed).toBe(0);
          // Nothing left the hot store — the delete never ran.
          expect(await ctx.repo.count!({ category: 'org-cold' })).toBe(3);
        },
      );

      it.skipIf(skipNoArchive)(
        'chunking: batchSize honored, cumulative progress, all rows sunk',
        async () => {
          if (!ctx.repo.archiveByFilter) return;
          await seedTenants(25, 0);
          const memory = makeSink();
          const events: Array<{ processed: number; chunkSize: number }> = [];

          const result = await ctx.repo.archiveByFilter({ category: 'org-cold' }, memory.sink, {
            batchSize: 10,
            onProgress: (event) => {
              events.push({ processed: event.processed, chunkSize: event.chunkSize });
            },
          });

          expect(result.processed).toBe(25);
          expect(memory.docs).toHaveLength(25);
          expect(events).toEqual([
            { processed: 10, chunkSize: 10 },
            { processed: 20, chunkSize: 10 },
            { processed: 25, chunkSize: 5 },
          ]);
        },
      );

      it.skipIf(skipNoArchive)('idempotent: a second run archives 0', async () => {
        if (!ctx.repo.archiveByFilter) return;
        await seedTenants(3, 0);
        const memory = makeSink();

        const first = await ctx.repo.archiveByFilter({ category: 'org-cold' }, memory.sink);
        expect(first.processed).toBe(3);

        const second = await ctx.repo.archiveByFilter({ category: 'org-cold' }, memory.sink);
        expect(second.ok).toBe(true);
        expect(second.processed).toBe(0);
      });

      it.skipIf(skipNoArchive)(
        'abort signal stops between chunks; archived chunks stay archived',
        async () => {
          if (!ctx.repo.archiveByFilter) return;
          await seedTenants(25, 0);
          const memory = makeSink();
          const controller = new AbortController();

          const result = await ctx.repo.archiveByFilter({ category: 'org-cold' }, memory.sink, {
            batchSize: 10,
            signal: controller.signal,
            onProgress: (event) => {
              if (event.processed === 10) controller.abort();
            },
          });

          expect(result.ok).toBe(false);
          expect(result.processed).toBe(10);
          expect(memory.docs).toHaveLength(10);
          expect(await ctx.repo.count!({ category: 'org-cold' })).toBe(15);
        },
      );
    });

    // ────────────────────────────────────────────────────────────────
    // cursor — streaming reads over batch boundaries
    // ────────────────────────────────────────────────────────────────
    describe('cursor (streaming reads)', () => {
      it.skipIf(skipNoStreaming)(
        'iterates every matching row exactly once across batch boundaries',
        async () => {
          if (!ctx.repo.cursor) return;
          for (let i = 0; i < 7; i++) {
            await ctx.repo.create(harness.makeDoc({ name: `stream-${i}`, category: 'streamable' }));
          }
          await ctx.repo.create(harness.makeDoc({ name: 'other', category: 'not-streamable' }));

          const seen: string[] = [];
          for await (const doc of ctx.repo.cursor({ category: 'streamable' }, { batchSize: 3 })) {
            seen.push(String((doc as Record<string, unknown>)[harness.idField]));
          }

          expect(seen).toHaveLength(7);
          expect(new Set(seen).size).toBe(7);
        },
      );

      it.skipIf(skipNoStreaming)('breaking out early releases the iterator cleanly', async () => {
        if (!ctx.repo.cursor) return;
        for (let i = 0; i < 5; i++) {
          await ctx.repo.create(harness.makeDoc({ name: `brk-${i}` }));
        }

        let taken = 0;
        for await (const _doc of ctx.repo.cursor({}, { batchSize: 2 })) {
          taken += 1;
          if (taken === 2) break;
        }
        expect(taken).toBe(2);

        // The repo remains fully usable after an abandoned iterator.
        expect(await ctx.repo.count!({})).toBe(5);
      });
    });
  });
}
