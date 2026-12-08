/**
 * `identityMapPlugin` — no record is read twice in one unit of work (EF Core `Find` plus DataLoader batching).
 *
 * The key is (database, collection, effective branch, canonical id), looked up AFTER the policy hooks (tenant,
 * soft-delete) shaped the filter, within one transaction attempt; whatever else the policy filter holds is part of
 * the key, so a read under another visibility never shares an entry. A read is an identity read only when it is
 * lean, unpopulated and addresses one record by the id field or a declared alias. A company-wide read of a
 * tenant-scoped collection is cached only when the call says so (`bypassTenant: true`).
 *
 * Freshness: one read per identity between relevant writes within the unit of work. A write through this
 * repository evicts the id (or the whole collection when the ids are unknown) and every cached miss; a generation
 * counter keeps an older in-flight read from repopulating. A write made outside the repository, or an independent
 * request's concurrent commit, is not seen: pass `identityMap: false` on a read that must observe one.
 *
 * Opt-in: without the plugin, or when `resolve()` returns `undefined` (outside a unit of work), every read goes
 * straight to the database. Pinned by `tests/unit/identity-map/identity-map.test.ts`.
 */

import { stableStringify } from '../cache/stable-stringify.js';
import { HOOK_PRIORITY } from '../hooks/priority.js';
import type { RepositoryBase } from '../repository/base.js';
import type { Plugin } from '../repository/plugin-types.js';
import {
  FULL_SHAPE,
  type IdentityMapLayer,
  type IdentityMapRowEntry,
  type IdentityMapStore,
  type IdentityMapTransaction,
} from './store.js';

/** The store for the current unit of work, or `undefined` outside one. Injected by the host (arc's work scope). */
export type IdentityMapResolver = () => IdentityMapStore | undefined;

/** What a kit tells the plugin about its storage; a kit that honours the map exposes it as `repo.identityMapKit`. */
export interface IdentityMapKit {
  /** `<database>.<collection>`: two repositories over one collection share entries. */
  namespace(): string;
  /** The physical identity field (`_id`). */
  readonly idField: string;
  /** The canonical string of an id value, or `undefined` for a value that cannot be one. */
  canonicalId(value: unknown): string | undefined;
  /** The active transaction attempt a session belongs to, or `undefined` outside one. */
  transactionOf(session: unknown): IdentityMapTransaction | undefined;
  /** Paths a full read leaves out (`select: false`): a projection naming one is never served from a full row. */
  readonly hiddenPaths?: ReadonlySet<string>;
  /** The kit's mutating operations; each evicts on success and clears the collection on failure. */
  readonly writeOps: readonly string[];
}

export interface IdentityMapPluginOptions {
  readonly resolve: IdentityMapResolver;
  /** The branch field the tenant policy writes into the filter; `false` for a company-wide collection. Default `'organizationId'`. */
  readonly tenantField?: string | false;
  /** Fields unique within a branch (e.g. `orderNumber`): a read by one is an identity read, and every read row registers them. */
  readonly aliases?: readonly string[];
}

/** A row as the map holds it. */
export type IdentityRow = Record<string, unknown>;

/** One planned identity read: `read(fetch)` serves it from the map or runs `fetch` once for every concurrent caller. */
export interface IdentityRead {
  read(fetch: () => Promise<unknown>): Promise<{ value: IdentityRow | null; hit: boolean }>;
}

/** The surface the plugin attaches as `repo.identityMap`; a kit calls it from its identity reads. */
export interface IdentityMapHandle {
  /** The identity read this call is, or `undefined` when the map does not apply (no unit, not lean, populated, a range). */
  plan(
    context: Record<string, unknown>,
    lookup?: { field: string; value: unknown },
  ): IdentityRead | undefined;
  /**
   * A batch read by id (or alias): hits and joined in-flight reads are served, `fetchMissing` runs once for the rest.
   * `context` is the batch read's post-policy context and `requested` the filter value the kit put on `field`; a hook
   * that changed it (an added identity restriction) takes the batch off the map. `undefined` when the map does not apply.
   */
  planMany(
    context: Record<string, unknown>,
    field: string,
    requested: unknown,
  ):
    | {
        read(
          ids: readonly unknown[],
          fetchMissing: (ids: string[]) => Promise<readonly IdentityRow[]>,
        ): Promise<Map<string, IdentityRow>>;
      }
    | undefined;
  /** A write the kit made without hooks (raw, ids unknown): clears the collection in the current unit. */
  evictAll(): void;
  /** The current unit's write generation for this collection, or `undefined` outside a unit: a membership memo compares it. */
  generation(): number | undefined;
}

/** Result fields besides the kit's id field that name the written record (a delete result's `id`). */
const ID_OPS_RESULT_KEYS = ['_id', 'id'];

export function identityMapPlugin(options: IdentityMapPluginOptions): Plugin {
  const tenantField = options.tenantField === undefined ? 'organizationId' : options.tenantField;
  const aliases = new Set(options.aliases ?? []);
  return {
    name: 'identity-map',
    apply(repo: RepositoryBase): void {
      const kit = repo['identityMapKit'] as IdentityMapKit | undefined;
      if (!kit || typeof kit.namespace !== 'function') {
        throw new TypeError(
          `[repo-core] identityMapPlugin on "${repo.modelName}": the repository exposes no identityMapKit, so its reads would never consult the map. Use a kit that honours it (mongokit).`,
        );
      }
      if (tenantField !== false && aliases.has(tenantField)) {
        throw new TypeError(
          `[repo-core] identityMapPlugin on "${repo.modelName}": the tenant field cannot be an alias`,
        );
      }
      const engine = new IdentityEngine(kit, options.resolve, tenantField, aliases);
      (repo as RepositoryBase & { identityMap?: IdentityMapHandle }).identityMap = engine.handle();
      for (const op of kit.writeOps) engine.registerWrite(repo, op);
    },
  };
}

/** The scope one identity read runs in: everything but the identity value. */
interface ReadScope {
  store: IdentityMapStore;
  layer: IdentityMapLayer;
  ns: string;
  branch: string;
  fp: string;
  shape: string;
  rootLayer: boolean;
}

class IdentityEngine {
  constructor(
    private readonly kit: IdentityMapKit,
    private readonly resolve: IdentityMapResolver,
    private readonly tenantField: string | false,
    private readonly aliases: ReadonlySet<string>,
  ) {}

  handle(): IdentityMapHandle {
    return {
      plan: (context, lookup) => this.plan(context, lookup),
      planMany: (context, field, requested) => this.planMany(context, field, requested),
      evictAll: () => {
        const store = this.open();
        if (store) store.evict(this.kit.namespace(), undefined);
      },
      generation: () => this.open()?.generation(this.kit.namespace()),
    };
  }

  private open(): IdentityMapStore | undefined {
    const store = this.resolve();
    return store && !store.closed ? store : undefined;
  }

  private isIdentityField(field: string): boolean {
    return field === this.kit.idField || this.aliases.has(field);
  }

  /**
   * The scope of a read, or `undefined` when it is no identity read. `exclude` is the identity field; `allowed` the one
   * value the filter may carry on it (`NO_IDENTITY_IN_FILTER` when the kit passes the id beside the filter). Any other
   * identity restriction in the post-hook filter (a hook narrowing `_id`) takes the read off the map: the key could
   * not express it.
   */
  private scopeOf(
    context: Record<string, unknown>,
    exclude: string,
    allowed: unknown,
  ): ReadScope | undefined {
    if (context['identityMap'] === false) return undefined;
    if (context['lean'] !== true) return undefined;
    if (
      context['populate'] !== undefined &&
      context['populate'] !== null &&
      context['populate'] !== ''
    )
      return undefined;
    if (context['populateOptions'] !== undefined) return undefined;
    const store = this.open();
    if (!store) return undefined;
    const query = (context['query'] as Record<string, unknown> | undefined) ?? {};
    let branch: string;
    if (this.tenantField === false) {
      branch = '*';
    } else {
      const raw = query[this.tenantField];
      if (raw === undefined) {
        if (context['bypassTenant'] !== true) return undefined;
        branch = '*';
      } else {
        const value = scalar(raw);
        if (value === undefined) return undefined;
        branch = value;
      }
    }
    const rest: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(query)) {
      if (this.isIdentityField(k)) {
        if (k !== exclude || allowed === NO_IDENTITY_IN_FILTER) return undefined;
        if (stableStringify(v) !== stableStringify(allowed)) return undefined;
        continue;
      }
      if (k === this.tenantField) continue;
      rest[k] = v;
    }
    const shape = shapeOf(context['select']);
    if (shape === undefined) return undefined;
    const txn = this.kit.transactionOf(context['session']);
    const layer = store.layer(txn);
    const ns = this.kit.namespace();
    return {
      store,
      layer,
      ns,
      branch,
      fp: stableStringify(rest),
      shape,
      rootLayer: txn === undefined || !txn.active(),
    };
  }

  plan(
    context: Record<string, unknown>,
    lookup?: { field: string; value: unknown },
  ): IdentityRead | undefined {
    let field: string;
    let raw: unknown;
    if (lookup) {
      field = lookup.field;
      raw = lookup.value;
    } else {
      const query = (context['query'] as Record<string, unknown> | undefined) ?? {};
      const identity = Object.keys(query).filter((k) => this.isIdentityField(k));
      if (identity.length !== 1) return undefined;
      field = identity[0] as string;
      raw = query[field];
    }
    if (!this.isIdentityField(field)) return undefined;
    const value = field === this.kit.idField ? this.kit.canonicalId(raw) : scalar(raw);
    if (value === undefined) return undefined;
    const scope = this.scopeOf(context, field, lookup ? NO_IDENTITY_IN_FILTER : raw);
    if (!scope) return undefined;
    return { read: (fetch) => this.readOne(scope, field, value, fetch) };
  }

  private async readOne(
    scope: ReadScope,
    field: string,
    value: string,
    fetch: () => Promise<unknown>,
  ): Promise<{ value: IdentityRow | null; hit: boolean }> {
    const found = this.lookup(scope, field, value);
    const stats = scope.store.stats(scope.ns);
    if (found !== undefined) {
      stats.served++;
      return { value: found, hit: true };
    }
    const key = pendingKey(scope, field, value);
    const inflight = scope.layer.pending.get(scope.ns)?.get(key);
    if (inflight) {
      stats.served++;
      return { value: await inflight, hit: true };
    }
    // Synchronous probe first: nothing to join must not yield, or a concurrent reader would miss this one's pending.
    const join =
      field === this.kit.idField ? this.joinAcrossBranches(scope, field, value) : undefined;
    if (join) {
      const crossed = await join;
      if (crossed !== undefined) {
        stats.served++;
        return { value: crossed, hit: true };
      }
    }
    const generation = scope.store.generation(scope.ns);
    const dirty = scope.rootLayer && scope.store.isDirty(scope.ns);
    const pending = (async () => toRow(await fetch()))();
    const bucket = scope.layer.bucket(scope.layer.pending, scope.ns, () => new Map());
    bucket.set(key, pending);
    pending.catch(() => undefined);
    stats.fetched++;
    try {
      const row = await pending;
      if (!dirty && scope.store.generation(scope.ns) === generation) {
        this.register(scope, field, value, row);
      }
      return { value: row, hit: false };
    } finally {
      const live = scope.layer.pending.get(scope.ns);
      if (live?.get(key) === pending) live.delete(key);
    }
  }

  planMany(
    context: Record<string, unknown>,
    field: string,
    requested: unknown,
  ): ReturnType<IdentityMapHandle['planMany']> {
    if (!this.isIdentityField(field)) return undefined;
    const scope = this.scopeOf(context, field, requested);
    if (!scope) return undefined;
    // A projection that drops the lookup field returns rows the batch cannot index: it reads through.
    if (!projectionKeeps(scope.shape, field, this.kit.idField)) return undefined;
    return { read: (ids, fetchMissing) => this.readMany(scope, field, ids, fetchMissing) };
  }

  private async readMany(
    scope: ReadScope,
    field: string,
    ids: readonly unknown[],
    fetchMissing: (ids: string[]) => Promise<readonly IdentityRow[]>,
  ): Promise<Map<string, IdentityRow>> {
    const stats = scope.store.stats(scope.ns);
    const out = new Map<string, IdentityRow>();
    const waits: Promise<void>[] = [];
    const missing: string[] = [];
    const seen = new Set<string>();
    for (const raw of ids) {
      const value = field === this.kit.idField ? this.kit.canonicalId(raw) : scalar(raw);
      if (value === undefined || seen.has(value)) continue;
      seen.add(value);
      const found = this.lookup(scope, field, value);
      if (found !== undefined) {
        stats.served++;
        if (found) out.set(value, found);
        continue;
      }
      const inflight = scope.layer.pending.get(scope.ns)?.get(pendingKey(scope, field, value));
      if (inflight) {
        stats.served++;
        waits.push(
          inflight.then((row) => {
            if (row) out.set(value, row);
          }),
        );
        continue;
      }
      missing.push(value);
    }
    if (missing.length > 0) {
      const generation = scope.store.generation(scope.ns);
      const dirty = scope.rootLayer && scope.store.isDirty(scope.ns);
      let unindexed = 0;
      const batch = fetchMissing(missing).then((rows) => {
        const byValue = new Map<string, IdentityRow>();
        for (const row of rows) {
          const v =
            field === this.kit.idField ? this.kit.canonicalId(row[field]) : scalar(row[field]);
          if (v !== undefined) byValue.set(v, row);
          else unindexed++;
        }
        return byValue;
      });
      batch.catch(() => undefined);
      const bucket = scope.layer.bucket(scope.layer.pending, scope.ns, () => new Map());
      const mine = new Map<string, Promise<IdentityRow | null>>();
      for (const value of missing) {
        const p = batch.then((byValue) => byValue.get(value) ?? null);
        p.catch(() => undefined);
        mine.set(value, p);
        bucket.set(pendingKey(scope, field, value), p);
      }
      stats.fetched += missing.length;
      try {
        const byValue = await batch;
        // A row the batch could not index makes every absence unproven: nothing is recorded.
        const register =
          !dirty && unindexed === 0 && scope.store.generation(scope.ns) === generation;
        for (const value of missing) {
          const row = byValue.get(value) ?? null;
          if (row) out.set(value, row);
          if (register) this.register(scope, field, value, row);
        }
      } finally {
        const live = scope.layer.pending.get(scope.ns);
        for (const [value, p] of mine) {
          const key = pendingKey(scope, field, value);
          if (live?.get(key) === p) live.delete(key);
        }
      }
    }
    await Promise.all(waits);
    return out;
  }

  /**
   * An id read joining a read of the same id in flight under the other branch form (an id names one row): a branch
   * read takes a company-wide read's row when the row is its branch's, `null` when it is another's; a company-wide
   * read takes a branch read's row, and fetches itself when that read found nothing. `undefined`: nothing to join.
   */
  private joinAcrossBranches(
    scope: ReadScope,
    field: string,
    value: string,
  ): Promise<IdentityRow | null | undefined> | undefined {
    const pending = scope.layer.pending.get(scope.ns);
    if (!pending) return undefined;
    const suffix = [scope.fp, scope.shape, field, value].join(SEP);
    if (scope.branch !== '*') {
      const companyWide = pending.get(['*', suffix].join(SEP));
      if (!companyWide) return undefined;
      return companyWide.then(
        (row) => {
          if (!row) return null;
          if (this.tenantField === false) return row;
          const branch = scalar(row[this.tenantField]);
          if (branch === undefined) return undefined;
          return branch === scope.branch ? row : null;
        },
        () => undefined,
      );
    }
    const branchReads = [...pending]
      .filter(([key]) => key.slice(key.indexOf(SEP) + 1) === suffix)
      .map(([, p]) => p);
    if (branchReads.length === 0) return undefined;
    return Promise.all(branchReads.map((p) => p.catch(() => null))).then(
      (rows) => rows.find((r) => r) ?? undefined,
    );
  }

  /** A cached row (`null` for a cached miss) or `undefined` when the map does not know. */
  private lookup(scope: ReadScope, field: string, value: string): IdentityRow | null | undefined {
    if (scope.rootLayer && scope.store.isDirty(scope.ns)) return undefined;
    const { layer, ns } = scope;
    let id: string | undefined = value;
    if (field !== this.kit.idField) {
      id = layer.aliases.get(ns)?.get(aliasKey(scope.branch, field, value));
    }
    if (id !== undefined) {
      const entries = layer.rows.get(ns)?.get(id);
      if (entries) {
        for (const entry of entries) {
          if (entry.fp !== scope.fp) continue;
          if (scope.branch !== '*' && entry.branch !== scope.branch) continue;
          if (field !== this.kit.idField && scalar(entry.row[field]) !== value) continue;
          if (entry.shape === scope.shape) return entry.row;
          if (entry.shape === FULL_SHAPE) {
            const projected = this.project(entry.row, scope.shape);
            if (projected) return projected;
          }
        }
      }
    }
    const misses = layer.misses.get(ns);
    if (misses?.has(missKey(scope.branch, scope, field, value))) return null;
    if (scope.branch !== '*' && misses?.has(missKey('*', scope, field, value))) return null;
    return undefined;
  }

  /** A full row narrowed to an inclusion projection, or `undefined` when the projection cannot be derived. */
  private project(row: IdentityRow, shape: string): IdentityRow | undefined {
    const fields = shape.split(' ');
    const hidden = this.kit.hiddenPaths;
    for (const f of fields) {
      if (!/^[A-Za-z0-9_]+$/.test(f)) return undefined;
      if (hidden?.has(f)) return undefined;
    }
    const out: IdentityRow = {};
    if (this.kit.idField in row) out[this.kit.idField] = row[this.kit.idField];
    for (const f of fields) if (f in row) out[f] = row[f];
    return out;
  }

  private register(scope: ReadScope, field: string, value: string, row: IdentityRow | null): void {
    const { layer, ns } = scope;
    if (!row) {
      layer
        .bucket(layer.misses, ns, () => new Set())
        .add(missKey(scope.branch, scope, field, value));
      return;
    }
    const id = this.kit.canonicalId(row[this.kit.idField]);
    if (id === undefined) return;
    let branch: string | undefined = scope.branch;
    if (this.tenantField !== false && branch === '*') branch = scalar(row[this.tenantField]);
    const entry: IdentityMapRowEntry = { row, branch, fp: scope.fp, shape: scope.shape };
    const byId = layer.bucket(layer.rows, ns, () => new Map<string, IdentityMapRowEntry[]>());
    const entries = (byId.get(id) ?? []).filter(
      (e) => !(e.fp === entry.fp && e.shape === entry.shape && e.branch === entry.branch),
    );
    entries.push(entry);
    byId.set(id, entries);
    if (branch === undefined) return;
    const aliasMap = layer.bucket(layer.aliases, ns, () => new Map<string, string>());
    for (const alias of this.aliases) {
      const v = scalar(row[alias]);
      if (v !== undefined) aliasMap.set(aliasKey(branch, alias, v), id);
    }
  }

  registerWrite(repo: RepositoryBase, op: string): void {
    const ns = () => this.kit.namespace();
    const txnOf = (payload: unknown) => {
      const context =
        (payload as { context?: Record<string, unknown> } | undefined)?.context ??
        (payload as Record<string, unknown>);
      return this.kit.transactionOf(context?.['session']);
    };
    // Synchronous listeners: they finish before the write returns even when the hook engine does not await them.
    repo.on(
      `before:${op}`,
      () => {
        this.open()?.bump(ns());
      },
      { priority: HOOK_PRIORITY.CACHE },
    );
    repo.on(
      `after:${op}`,
      (payload: unknown) => {
        const store = this.open();
        if (!store) return;
        const txn = txnOf(payload);
        if (txn?.active()) store.markDirty(ns(), txn);
        const ids = this.writtenIds((payload as { result?: unknown }).result);
        if (ids === undefined) {
          store.evict(ns(), undefined);
          return;
        }
        for (const id of ids) store.evict(ns(), id);
        this.writeThrough(store, txn, op, payload);
      },
      { priority: HOOK_PRIORITY.CACHE },
    );
    repo.on(
      `error:${op}`,
      (payload: unknown) => {
        const store = this.open();
        if (!store) return;
        const txn = txnOf(payload);
        if (txn?.active()) store.markDirty(ns(), txn);
        store.evict(ns(), undefined);
      },
      { priority: HOOK_PRIORITY.CACHE },
    );
  }

  /**
   * A write that returned its whole post-image seeds the layer it ran in (the attempt's private layer inside a
   * transaction): the next read of that row in the unit, or in the attempt, is answered by it. A narrowed result
   * (`select`, `projection`, `populate`, `returnDocument: 'before'`) seeds nothing; hidden paths are dropped.
   */
  private writeThrough(
    store: IdentityMapStore,
    txn: IdentityMapTransaction | undefined,
    op: string,
    payload: unknown,
  ): void {
    if (!WRITE_THROUGH_OPS.has(op)) return;
    const { context, result } = (payload ?? {}) as {
      context?: Record<string, unknown>;
      result?: unknown;
    };
    const c = context ?? {};
    if (c['select'] || c['projection'] || c['populate'] || c['returnDocument'] === 'before') return;
    const ns = this.kit.namespace();
    const rootLayer = !txn?.active();
    if (rootLayer && store.isDirty(ns)) return;
    const scope: ReadScope = {
      store,
      layer: store.layer(txn),
      ns,
      branch: '*',
      fp: stableStringify({}),
      shape: FULL_SHAPE,
      rootLayer,
    };
    for (const written of Array.isArray(result) ? result : [result]) {
      const row = plainRow(written, this.kit.hiddenPaths);
      const id = row ? this.kit.canonicalId(row[this.kit.idField]) : undefined;
      if (row && id !== undefined) this.register(scope, this.kit.idField, id, row);
    }
  }

  /** The ids a write's result names, or `undefined` when it names none (a bulk or count result): evict the collection. */
  private writtenIds(result: unknown): string[] | undefined {
    const one = (r: unknown): string | undefined => {
      if (!r || typeof r !== 'object') return undefined;
      for (const k of [this.kit.idField, ...ID_OPS_RESULT_KEYS]) {
        const id = this.kit.canonicalId((r as Record<string, unknown>)[k]);
        if (id !== undefined) return id;
      }
      return undefined;
    };
    if (Array.isArray(result)) {
      const ids = result.map(one);
      return ids.every((id): id is string => id !== undefined) && ids.length > 0 ? ids : undefined;
    }
    const id = one(result);
    return id === undefined ? undefined : [id];
  }
}

/** The canonical string of a scalar filter value (string, number, boolean, an id object), else `undefined`. */
function scalar(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint')
    return String(value);
  if (value && typeof value === 'object') {
    const hex = (value as { toHexString?: () => string }).toHexString;
    if (typeof hex === 'function') return hex.call(value);
  }
  return undefined;
}

/** The normalised projection, `FULL_SHAPE` for none, `undefined` for a shape the map cannot key. */
function shapeOf(select: unknown): string | undefined {
  if (select === undefined || select === null || select === '') return FULL_SHAPE;
  let tokens: string[];
  if (typeof select === 'string') tokens = select.split(/[\s,]+/).filter(Boolean);
  else if (Array.isArray(select)) tokens = select.map(String).filter(Boolean);
  else if (typeof select === 'object') {
    tokens = Object.entries(select as Record<string, unknown>).map(([k, v]) =>
      v === 1 || v === true ? k : v === 0 || v === false ? `-${k}` : `${k}=${stableStringify(v)}`,
    );
  } else return undefined;
  if (tokens.length === 0) return FULL_SHAPE;
  return [...new Set(tokens)].sort().join(' ');
}

/** The ops whose result is the written document (or documents): a whole one seeds the map. */
const WRITE_THROUGH_OPS: ReadonlySet<string> = new Set([
  'create',
  'createMany',
  'update',
  'findOneAndUpdate',
  'claim',
  'claimVersion',
  'restore',
]);

/** A written document as the plain row a lean read returns, hidden paths dropped; `null` for anything else. */
function plainRow(value: unknown, hidden: ReadonlySet<string> | undefined): IdentityRow | null {
  if (!value || typeof value !== 'object') return null;
  const toObject = (value as { toObject?: (o?: object) => unknown }).toObject;
  const row = (
    typeof toObject === 'function' ? toObject.call(value, { depopulate: true }) : { ...value }
  ) as IdentityRow;
  if (hidden) for (const path of hidden) delete row[path];
  return row;
}

/** Marks a read whose filter must carry no identity field: the kit passed the id beside it. */
const NO_IDENTITY_IN_FILTER = Symbol('no-identity-in-filter');

/** Whether rows read under `shape` still carry `field` (the id unless `-_id`; an alias only when listed or not excluded). */
function projectionKeeps(shape: string, field: string, idField: string): boolean {
  if (shape === FULL_SHAPE) return true;
  const tokens = shape.split(' ').filter((t) => !t.startsWith('+'));
  if (tokens.length === 0) return true;
  if (tokens.some((t) => t.includes('='))) return false;
  if (tokens.some((t) => t.startsWith('-') && t !== `-${idField}`))
    return !tokens.includes(`-${field}`);
  if (field === idField) return !tokens.includes(`-${idField}`);
  return tokens.includes(field);
}

function toRow(value: unknown): IdentityRow | null {
  return value && typeof value === 'object' ? (value as IdentityRow) : null;
}

const SEP = '\u0000';
function aliasKey(branch: string, field: string, value: string): string {
  return [branch, field, value].join(SEP);
}
/** A miss is kept per visibility AND projection: an absence proven under one shape answers only that shape. */
function missKey(
  branch: string,
  scope: { fp: string; shape: string },
  field: string,
  value: string,
): string {
  return [branch, scope.fp, scope.shape, field, value].join(SEP);
}
function pendingKey(scope: ReadScope, field: string, value: string): string {
  return [scope.branch, scope.fp, scope.shape, field, value].join(SEP);
}
