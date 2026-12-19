/**
 * `defineExpiryStep` — a `CleanupStep` that removes rows older than a cutoff.
 *
 * The cutoff is the EARLIER of the run's `before` parameter and `now − minAgeDays`, so an operator
 * (or a nightly job passing `before = now`) can narrow a sweep but never reach a row younger than
 * the step's floor. The cutoff sits inside the filter handed to `purgeByFilter`, which every kit
 * re-asserts on each chunk's write: a row that is not older than the cutoff cannot be removed, even
 * by a chunk that selected it a moment earlier. Pinned by `tests/unit/cleanup/define-expiry-step.test.ts`.
 *
 * Verification recounts at the cutoff derived from the verify context's `now`; a host passes the
 * same `now` to execute and verify (arc's cleanup service does), so rows that age past the floor
 * after the run do not read as left behind.
 */

import { and, lt } from '../filter/builders.js';
import { recordToFilter } from '../filter/from-record.js';
import type { Filter } from '../filter/types.js';
import type { FilterInput, TenantPurgeOptions, TenantPurgeStrategy } from '../repository/types.js';
import { REPOSITORY_UNAVAILABLE, SCOPE_REQUIRED } from './define-purge-step.js';
import type {
  CleanupStep,
  CleanupStepCheck,
  CleanupStepContext,
  CleanupStepEstimate,
  CleanupStepExecuteContext,
  CleanupStepOutcome,
} from './types.js';

/** Structural subset of `StandardRepo` an expiry step needs (`purgeByFilter` + `count`). */
export interface ExpiryStepRepository {
  purgeByFilter?(
    filter: FilterInput,
    strategy: TenantPurgeStrategy,
    options?: TenantPurgeOptions,
  ): Promise<{ processed: number; ok: boolean; error?: { message: string } }>;
  count?(filter?: FilterInput): Promise<number>;
}

export interface ExpiryStepSpec {
  /** Stable machine id, unique within a recipe. */
  id: string;
  /** Business record class for the preview (e.g. `'expired holds'`). */
  resource: string;
  /** The repository holding the rows; absent ⇒ a `CLEANUP_REPOSITORY_UNAVAILABLE` blocker. */
  repo: ExpiryStepRepository | undefined;
  /** Run parameter carrying the operator's ISO cutoff. Default `'before'`. */
  parameter?: string;
  /** Date field compared against the cutoff (must be indexed, leading the filter). */
  dateField: string;
  /** Floor: a row younger than this many days is never removed, whatever `before` says. */
  minAgeDays: number;
  /** Extra predicate ANDed with the cutoff (e.g. `{ status: 'expired' }`). */
  filter?: FilterInput;
  /**
   * Removal only (`hard`, default, or `soft`): verification proves the step by absence, which an
   * anonymize or skip cannot give.
   */
  strategy?: ExpiryStrategy;
  /** What survives — surfaced in the preview. */
  retained?: string;
  /** Non-blocking operator warnings. */
  warnings?: readonly string[];
  /** Rows per chunk. Kit default when omitted. */
  batchSize?: number;
}

/** The strategies an expiry step accepts. */
export type ExpiryStrategy = Extract<TenantPurgeStrategy, { type: 'hard' } | { type: 'soft' }>;

/** Prefix for the blocker raised when the cutoff parameter is not a parseable date. */
export const INVALID_CUTOFF = 'CLEANUP_INVALID_CUTOFF';

const DAY_MS = 86_400_000;

type Cutoff = { ok: true; at: Date } | { ok: false; blocker: string; error: string };

/**
 * Build a `CleanupStep` that removes rows whose `dateField` is older than
 * `min(parameters[parameter], now − minAgeDays)`.
 *
 * Throws at construction on a negative or non-finite `minAgeDays` (a floor that cannot hold is an
 * authoring error, never a run-time no-op).
 */
export function defineExpiryStep(spec: ExpiryStepSpec): CleanupStep {
  if (!Number.isFinite(spec.minAgeDays) || spec.minAgeDays < 0) {
    throw new Error(
      `defineExpiryStep('${spec.id}'): minAgeDays must be a finite number >= 0, got ${spec.minAgeDays}`,
    );
  }
  const parameter = spec.parameter ?? 'before';
  const strategy: ExpiryStrategy = spec.strategy ?? { type: 'hard' };
  const extra: Filter | undefined = spec.filter ? recordToFilter(spec.filter) : undefined;
  const verifyName = `${spec.id}.verified`;
  const repo = spec.repo;

  const cutoffOf = (ctx: CleanupStepContext): Cutoff => {
    const raw = ctx.parameters?.[parameter];
    if (raw === undefined || raw === null || raw === '') {
      return {
        ok: false,
        blocker: `${SCOPE_REQUIRED}:${parameter}`,
        error: `missing run parameter '${parameter}'`,
      };
    }
    const before = raw instanceof Date ? raw : typeof raw === 'string' ? new Date(raw) : undefined;
    if (!before || Number.isNaN(before.getTime())) {
      return {
        ok: false,
        blocker: `${INVALID_CUTOFF}:${parameter}`,
        error: `run parameter '${parameter}' is not a date`,
      };
    }
    const floor = ctx.now.getTime() - spec.minAgeDays * DAY_MS;
    return { ok: true, at: new Date(Math.min(before.getTime(), floor)) };
  };

  const filterAt = (cutoff: Date): Filter =>
    extra ? and(lt(spec.dateField, cutoff), extra) : lt(spec.dateField, cutoff);

  return {
    id: spec.id,
    resource: spec.resource,
    destructive: true,

    async estimate(ctx: CleanupStepContext): Promise<CleanupStepEstimate> {
      const cutoff = cutoffOf(ctx);
      if (!cutoff.ok) return { resource: spec.resource, estimated: 0, blockers: [cutoff.blocker] };
      if (!repo?.purgeByFilter) {
        return {
          resource: spec.resource,
          estimated: 0,
          blockers: [`${REPOSITORY_UNAVAILABLE}:${spec.id}`],
        };
      }
      const estimated = (await repo.count?.(filterAt(cutoff.at))) ?? 0;
      return {
        resource: spec.resource,
        estimated,
        ...(spec.retained === undefined ? {} : { retained: spec.retained }),
        ...(spec.warnings === undefined ? {} : { warnings: [...spec.warnings] }),
      };
    },

    async execute(ctx: CleanupStepExecuteContext): Promise<CleanupStepOutcome> {
      await ctx.throwIfCancelled?.();
      const cutoff = cutoffOf(ctx);
      if (!cutoff.ok || !repo?.purgeByFilter) {
        // The host refuses a plan carrying blockers, so arriving here means it was bypassed.
        return {
          resource: spec.resource,
          processed: 0,
          ok: false,
          error: cutoff.ok ? `repository for '${spec.id}' is unavailable` : cutoff.error,
        };
      }
      try {
        const result = await repo.purgeByFilter(filterAt(cutoff.at), strategy, {
          ...(spec.batchSize === undefined ? {} : { batchSize: spec.batchSize }),
          ...(ctx.signal ? { signal: ctx.signal } : {}),
          onProgress: async (event) => {
            await ctx.onProgress?.({ resource: spec.resource, processed: event.processed });
          },
        });
        return {
          resource: spec.resource,
          processed: result.processed,
          ok: result.ok,
          ...(result.ok ? {} : { error: result.error?.message ?? 'purge reported failure' }),
        };
      } catch (error) {
        return {
          resource: spec.resource,
          processed: 0,
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },

    async verify(ctx: CleanupStepContext): Promise<readonly CleanupStepCheck[]> {
      const cutoff = cutoffOf(ctx);
      if (!cutoff.ok || !repo?.count) {
        return [
          {
            name: verifyName,
            ok: false,
            detail: 'could not verify — no cutoff or no count support',
          },
        ];
      }
      const remaining = await repo.count(filterAt(cutoff.at));
      return [
        {
          name: verifyName,
          ok: remaining === 0,
          detail:
            remaining === 0
              ? `no ${spec.resource} older than the cutoff remain`
              : `${remaining} row(s) older than the cutoff remain — cleanup incomplete`,
        },
      ];
    },
  };
}
