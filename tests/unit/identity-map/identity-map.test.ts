/**
 * The identity map's contract, one rule per test, over an in-memory repository that honours the handle the way a kit
 * does (policy hooks first, then the map, then the driver).
 */
import { describe, expect, it } from 'vitest';
import { HOOK_PRIORITY } from '../../../src/hooks/priority.js';
import {
  createIdentityMapStore,
  type IdentityMapHandle,
  type IdentityMapKit,
  type IdentityMapStore,
  type IdentityMapTransaction,
  identityMapPlugin,
} from '../../../src/identity-map/index.js';
import { RepositoryBase } from '../../../src/repository/base.js';
import type { PluginType } from '../../../src/repository/plugin-types.js';

type Row = Record<string, unknown>;

class Txn implements IdentityMapTransaction {
  readonly attempt = {};
  open = true;
  active(): boolean {
    return this.open;
  }
}

/** Tenant + soft-delete policy, at POLICY priority, writing into `context.query` as mongokit's plugins do. */
const policy: PluginType = {
  name: 'policy',
  apply(repo) {
    for (const op of ['getById', 'getByQuery', 'findAll']) {
      repo.on(
        `before:${op}`,
        (ctx: Row) => {
          const query = { ...((ctx['query'] as Row | undefined) ?? {}) };
          if (ctx['bypassTenant'] !== true && ctx['organizationId'] !== undefined)
            query['organizationId'] = ctx['organizationId'];
          if (ctx['includeDeleted'] !== true) query['deletedAt'] = null;
          // A row-level policy that narrows the identities a caller may read.
          if (Array.isArray(ctx['restrictTo'])) query['_id'] = { $in: ctx['restrictTo'] };
          ctx['query'] = query;
        },
        { priority: HOOK_PRIORITY.POLICY },
      );
    }
  },
};

const tick = () => new Promise((r) => setTimeout(r, 1));

class MemRepo extends RepositoryBase {
  declare identityMap?: IdentityMapHandle;
  readonly docs = new Map<string, Row>();
  /** One per driver round trip; `ids` is what each one asked for. */
  readonly trips: { op: string; ids: string[] }[] = [];
  failNext = false;
  /** Extra latency on the next driver answer, to land a write while a read is in flight. */
  slowNext = 0;
  /** The next answer's rows come back without `_id`, as a kit transform or a stray projection might return them. */
  stripIdNext = false;
  /** A getter: the base constructor applies plugins before subclass fields exist. */
  get identityMapKit(): IdentityMapKit {
    return {
      namespace: () => 'db.items',
      idField: '_id',
      canonicalId: (v) => (typeof v === 'string' && /^i\d+$/.test(v) ? v : undefined),
      transactionOf: (s) => (s instanceof Txn ? s : undefined),
      hiddenPaths: new Set(['secret']),
      writeOps: ['create', 'update', 'updateMany', 'rawWrite'],
    };
  }

  constructor(plugins: PluginType[]) {
    super({ name: 'Item', plugins: [policy, ...plugins] });
  }

  private match(row: Row, query: Row): boolean {
    return Object.entries(query).every(([k, v]) => {
      if (v && typeof v === 'object' && '$in' in (v as Row))
        return (v as { $in: unknown[] }).$in.includes(row[k]);
      return v === null ? row[k] === null || row[k] === undefined : row[k] === v;
    });
  }

  private project(row: Row, select: unknown): Row {
    if (typeof select !== 'string' || select === '') {
      const { secret: _s, ...rest } = row;
      return { ...rest };
    }
    const tokens = select.split(' ');
    const out: Row = tokens.includes('-_id') ? {} : { _id: row['_id'] };
    for (const f of tokens) if (f in row) out[f] = row[f];
    return out;
  }

  private async driver(op: string, query: Row, select: unknown, ids: string[]): Promise<Row[]> {
    this.trips.push({ op, ids });
    // The snapshot is taken when the command reaches the server; the answer arrives a tick later.
    const rows = [...this.docs.values()]
      .filter((d) => this.match(d, query))
      .map((d) => this.project(d, select));
    if (this.stripIdNext) {
      this.stripIdNext = false;
      for (const r of rows) delete r['_id'];
    }
    const extra = this.slowNext;
    this.slowNext = 0;
    await (extra > 0 ? new Promise((r) => setTimeout(r, extra)) : tick());
    if (this.failNext) {
      this.failNext = false;
      throw new Error('driver down');
    }
    return rows;
  }

  async getById(id: string, options: Row = {}): Promise<Row | null> {
    const field = (options['idField'] as string | undefined) ?? '_id';
    const ctx = await this._buildContext('getById', { id, lean: true, ...options });
    const fetch = async () =>
      (
        await this.driver('getById', { [field]: id, ...(ctx.query as Row) }, ctx['select'], [id])
      )[0] ?? null;
    const plan = this.identityMap?.plan(ctx, { field, value: id });
    return plan ? (await plan.read(fetch)).value : fetch();
  }

  async getByQuery(query: Row, options: Row = {}): Promise<Row | null> {
    const ctx = await this._buildContext('getByQuery', { query, lean: true, ...options });
    const fetch = async () =>
      (await this.driver('getByQuery', ctx.query as Row, ctx['select'], []))[0] ?? null;
    const plan = this.identityMap?.plan(ctx);
    return plan ? (await plan.read(fetch)).value : fetch();
  }

  async getByIds(ids: string[], options: Row = {}): Promise<Map<string, Row>> {
    const requested = { $in: ids };
    const ctx = await this._buildContext('findAll', {
      query: { _id: requested },
      lean: true,
      ...options,
    });
    const fetchMissing = async (missing: string[]) => {
      const base = { ...(ctx.query as Row) };
      const narrowed = base['_id'] === requested ? { $in: missing } : base['_id'];
      return this.driver('getByIds', { ...base, _id: narrowed }, ctx['select'], missing);
    };
    const plan = this.identityMap?.planMany(ctx, '_id', requested);
    if (plan) return plan.read(ids, fetchMissing);
    return new Map((await fetchMissing(ids)).map((r) => [String(r['_id']), r]));
  }

  async write(op: 'create' | 'update', id: string, patch: Row, options: Row = {}): Promise<Row> {
    const ctx = await this._buildContext(op, { id, data: patch, ...options });
    await tick();
    const next = { ...(this.docs.get(id) ?? { _id: id }), ...patch };
    this.docs.set(id, next);
    await this._emitAfter(op, ctx, { ...next });
    return next;
  }

  async updateMany(patch: Row): Promise<{ modifiedCount: number }> {
    const ctx = await this._buildContext('updateMany', { data: patch });
    for (const [id, d] of this.docs) this.docs.set(id, { ...d, ...patch });
    const result = { modifiedCount: this.docs.size };
    await this._emitAfter('updateMany', ctx, result);
    return result;
  }
}

/** `null` = no unit of work (a default parameter would swallow `undefined`). */
function setup(store: IdentityMapStore | null = createIdentityMapStore()) {
  let current: IdentityMapStore | undefined = store ?? undefined;
  const repo = new MemRepo([
    identityMapPlugin({ resolve: () => current, aliases: ['orderNumber'] }),
  ]);
  repo.docs.set('i1', {
    _id: 'i1',
    organizationId: 'A',
    orderNumber: 'N-1',
    name: 'one',
    price: 10,
    secret: 's1',
  });
  repo.docs.set('i2', {
    _id: 'i2',
    organizationId: 'A',
    orderNumber: 'N-2',
    name: 'two',
    price: 20,
  });
  repo.docs.set('i3', {
    _id: 'i3',
    organizationId: 'B',
    orderNumber: 'N-1',
    name: 'three',
    price: 30,
  });
  return { repo, store, setStore: (s: IdentityMapStore | undefined) => (current = s) };
}

const A = { organizationId: 'A' };
const B = { organizationId: 'B' };

describe('identityMapPlugin — reads', () => {
  it('outside a unit of work every read goes to the database', async () => {
    const { repo } = setup(null);
    await repo.getById('i1', A);
    await repo.getById('i1', A);
    expect(repo.trips).toHaveLength(2);
  });

  it('one read per identity: the second read in the unit is served the same row', async () => {
    const { repo } = setup();
    const first = await repo.getById('i1', A);
    const second = await repo.getById('i1', A);
    expect(repo.trips).toHaveLength(1);
    expect(second).toBe(first);
  });

  it('the branch is part of the key: a row read in A never answers a read in B', async () => {
    const { repo } = setup();
    expect(await repo.getById('i1', A)).not.toBeNull();
    expect(await repo.getById('i1', B)).toBeNull();
    expect(repo.trips).toHaveLength(2);
  });

  it('the key is taken after the policy hooks: another visibility is another entry', async () => {
    const { repo } = setup();
    repo.docs.set('i4', { _id: 'i4', organizationId: 'A', deletedAt: new Date(0), name: 'gone' });
    expect(await repo.getById('i4', { ...A, includeDeleted: true })).not.toBeNull();
    expect(await repo.getById('i4', A)).toBeNull();
    expect(await repo.getById('i4', { ...A, includeDeleted: true })).not.toBeNull();
    expect(await repo.getById('i4', A)).toBeNull();
    expect(repo.trips).toHaveLength(2);
  });

  it('a tenant-scoped read naming no branch is never cached unless it says company-wide', async () => {
    const { repo } = setup();
    await repo.getById('i1');
    await repo.getById('i1');
    expect(repo.trips).toHaveLength(2);
    await repo.getById('i1', { bypassTenant: true });
    await repo.getById('i1', { bypassTenant: true });
    expect(repo.trips).toHaveLength(3);
  });

  it('a company-wide read serves a later read in the row’s own branch, not in another', async () => {
    const { repo } = setup();
    await repo.getById('i1', { bypassTenant: true });
    await repo.getById('i1', A);
    expect(repo.trips).toHaveLength(1);
    expect(await repo.getById('i1', B)).toBeNull();
    expect(repo.trips).toHaveLength(2);
  });

  it('a read row registers its trusted aliases: by-number after by-id is served, per branch', async () => {
    const { repo } = setup();
    const byId = await repo.getById('i1', A);
    expect(await repo.getByQuery({ orderNumber: 'N-1' }, A)).toBe(byId);
    expect(repo.trips).toHaveLength(1);
    const otherBranch = await repo.getByQuery({ orderNumber: 'N-1' }, B);
    expect(otherBranch?.['_id']).toBe('i3');
    expect(repo.trips).toHaveLength(2);
    expect(await repo.getById('i3', B)).toBe(otherBranch);
    expect(repo.trips).toHaveLength(2);
  });

  it('getById by an alias id field is an alias read', async () => {
    const { repo } = setup();
    const row = await repo.getById('N-2', { ...A, idField: 'orderNumber' });
    expect(await repo.getById('i2', A)).toBe(row);
    expect(repo.trips).toHaveLength(1);
  });

  it('a company-wide alias read is never served one branch’s row (numbers repeat across branches)', async () => {
    const { repo } = setup();
    await repo.getById('i3', B);
    await repo.getByQuery({ orderNumber: 'N-1' }, { bypassTenant: true });
    await repo.getByQuery({ orderNumber: 'N-1' }, { bypassTenant: true });
    expect(repo.trips).toHaveLength(3);
  });

  it('concurrent reads of one identity share one pending fetch', async () => {
    const { repo } = setup();
    const [a, b, c] = await Promise.all([
      repo.getById('i1', A),
      repo.getById('i1', A),
      repo.getByQuery({ _id: 'i1' }, A),
    ]);
    expect(repo.trips).toHaveLength(1);
    expect(b).toBe(a);
    expect(c).toBe(a);
  });

  it('concurrent company-wide and branch reads of one id share one fetch', async () => {
    const { repo } = setup();
    const [wide, branch] = await Promise.all([
      repo.getById('i1', { bypassTenant: true }),
      repo.getById('i1', A),
    ]);
    expect(repo.trips).toHaveLength(1);
    expect(branch).toBe(wide);
    const [branch2, wide2] = await Promise.all([
      repo.getById('i2', A),
      repo.getById('i2', { bypassTenant: true }),
    ]);
    expect(repo.trips).toHaveLength(2);
    expect(wide2).toBe(branch2);
  });

  it('a branch read joining a company-wide read of another branch’s row answers null, no fetch', async () => {
    const { repo } = setup();
    const [wide, other] = await Promise.all([
      repo.getById('i1', { bypassTenant: true }),
      repo.getById('i1', B),
    ]);
    expect(wide?.['_id']).toBe('i1');
    expect(other).toBeNull();
    expect(repo.trips).toHaveLength(1);
  });

  it('a company-wide read joining a branch read that found nothing fetches for itself', async () => {
    const { repo } = setup();
    const [branch, wide] = await Promise.all([
      repo.getById('i1', B),
      repo.getById('i1', { bypassTenant: true }),
    ]);
    expect(branch).toBeNull();
    expect(wide?.['_id']).toBe('i1');
    expect(repo.trips).toHaveLength(2);
  });

  it('a batch fetches only the ids the map does not hold, and records misses', async () => {
    const { repo } = setup();
    await repo.getById('i1', A);
    const out = await repo.getByIds(['i1', 'i2', 'i9'], A);
    expect([...out.keys()].sort()).toEqual(['i1', 'i2']);
    expect(repo.trips.map((t) => t.ids)).toEqual([['i1'], ['i2', 'i9']]);
    expect(await repo.getById('i9', A)).toBeNull();
    expect(await repo.getById('i2', A)).toBe(out.get('i2'));
    expect(repo.trips).toHaveLength(2);
  });

  it('single and batch reads share pending promises both ways', async () => {
    const { repo } = setup();
    const [single, batch] = await Promise.all([
      repo.getById('i1', A),
      repo.getByIds(['i1', 'i2'], A),
    ]);
    expect(repo.trips.map((t) => t.ids)).toEqual([['i1'], ['i2']]);
    expect(batch.get('i1')).toBe(single);
    const [batch2, single2] = await Promise.all([repo.getByIds(['i5'], A), repo.getById('i5', A)]);
    expect(repo.trips).toHaveLength(3);
    expect(batch2.size).toBe(0);
    expect(single2).toBeNull();
  });

  it('a partial row never satisfies a full read; a full row serves an inclusion projection', async () => {
    const { repo } = setup();
    const partial = await repo.getById('i1', { ...A, select: 'name' });
    expect(partial).toEqual({ _id: 'i1', name: 'one' });
    const full = await repo.getById('i1', A);
    expect(full?.['price']).toBe(10);
    expect(repo.trips).toHaveLength(2);
    expect(await repo.getById('i1', { ...A, select: 'price name' })).toEqual({
      _id: 'i1',
      name: 'one',
      price: 10,
    });
    expect(repo.trips).toHaveLength(2);
  });

  it('a projection naming a hidden path is never derived from a full row', async () => {
    const { repo } = setup();
    await repo.getById('i1', A);
    await repo.getById('i1', { ...A, select: 'secret' });
    expect(repo.trips).toHaveLength(2);
  });

  it('a rejected read is discarded: its waiters see the error, the next read retries', async () => {
    const { repo } = setup();
    repo.failNext = true;
    const results = await Promise.allSettled([repo.getById('i1', A), repo.getById('i1', A)]);
    expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected']);
    expect(repo.trips).toHaveLength(1);
    expect(await repo.getById('i1', A)).not.toBeNull();
    expect(repo.trips).toHaveLength(2);
  });

  it('a hydrated (non-lean) or opted-out read goes to the database', async () => {
    const { repo } = setup();
    await repo.getById('i1', { ...A, lean: false });
    await repo.getById('i1', { ...A, lean: false });
    await repo.getById('i1', A);
    await repo.getById('i1', { ...A, identityMap: false });
    expect(repo.trips).toHaveLength(4);
  });

  it('a closed store reads straight through', async () => {
    const { repo, store } = setup();
    await repo.getById('i1', A);
    store?.close();
    await repo.getById('i1', A);
    await repo.getById('i1', A);
    expect(repo.trips).toHaveLength(3);
  });
});

describe('identityMapPlugin — writes', () => {
  it('a write evicts the id: the next read sees the written row', async () => {
    const { repo } = setup();
    await repo.getById('i1', A);
    await repo.write('update', 'i1', { price: 11 });
    expect((await repo.getById('i1', A))?.['price']).toBe(11);
    expect(repo.trips).toHaveLength(2);
  });

  it('a write invalidates the old alias: the old number is not served the renumbered row', async () => {
    const { repo } = setup();
    await repo.getByQuery({ orderNumber: 'N-2' }, A);
    await repo.write('update', 'i2', { orderNumber: 'N-20' });
    await repo.getById('i2', A);
    expect(await repo.getByQuery({ orderNumber: 'N-2' }, A)).toBeNull();
    expect((await repo.getByQuery({ orderNumber: 'N-20' }, A))?.['_id']).toBe('i2');
  });

  it('a create invalidates cached misses', async () => {
    const { repo } = setup();
    expect(await repo.getByQuery({ orderNumber: 'N-7' }, A)).toBeNull();
    await repo.write('create', 'i7', { organizationId: 'A', orderNumber: 'N-7' });
    expect((await repo.getByQuery({ orderNumber: 'N-7' }, A))?.['_id']).toBe('i7');
  });

  it('a bulk write with unknown ids clears the collection in scope', async () => {
    const { repo } = setup();
    await repo.getByIds(['i1', 'i2'], A);
    await repo.updateMany({ price: 0 });
    const after = await repo.getByIds(['i1', 'i2'], A);
    expect(after.get('i1')?.['price']).toBe(0);
    expect(repo.trips).toHaveLength(2);
  });

  it('a raw write the kit reports with evictAll clears the collection', async () => {
    const { repo } = setup();
    await repo.getById('i1', A);
    repo.docs.set('i1', { ...(repo.docs.get('i1') as Row), price: 99 });
    repo.identityMap?.evictAll();
    expect((await repo.getById('i1', A))?.['price']).toBe(99);
  });

  it('an older in-flight read does not repopulate after a write landed', async () => {
    const { repo } = setup();
    repo.slowNext = 20;
    const inflight = repo.getById('i1', A);
    await repo.write('update', 'i1', { price: 12 });
    expect((await inflight)?.['price']).toBe(10);
    expect((await repo.getById('i1', A))?.['price']).toBe(12);
    expect(repo.trips).toHaveLength(2);
  });

  it('the handle reports the unit’s write generation, undefined outside a unit', async () => {
    const { repo, setStore } = setup();
    const before = repo.identityMap?.generation();
    await repo.write('update', 'i1', { price: 13 });
    expect(repo.identityMap?.generation()).toBeGreaterThan(before as number);
    setStore(undefined);
    expect(repo.identityMap?.generation()).toBeUndefined();
  });
});

describe('identityMapPlugin — write-through', () => {
  const ALL = { ...A, includeDeleted: true };

  it('a write that returns its whole row seeds the map: the next read takes it, hidden paths dropped', async () => {
    const { repo } = setup();
    await repo.write('update', 'i1', { price: 15 });
    const row = await repo.getById('i1', ALL);
    expect(repo.trips).toHaveLength(0);
    expect(row?.['price']).toBe(15);
    expect(row && 'secret' in row).toBe(false);
  });

  it('a narrowed write result seeds nothing', async () => {
    const { repo } = setup();
    await repo.write('update', 'i1', { price: 16 }, { select: 'price' });
    await repo.getById('i1', ALL);
    expect(repo.trips).toHaveLength(1);
  });

  it('a write inside an attempt seeds only that attempt', async () => {
    const { repo } = setup();
    const txn = new Txn();
    await repo.write('update', 'i2', { price: 21 }, { session: txn });
    expect((await repo.getById('i2', { ...ALL, session: txn }))?.['price']).toBe(21);
    expect(repo.trips).toHaveLength(0);
    await repo.getById('i2', ALL);
    expect(repo.trips).toHaveLength(1);
  });
});

describe('identityMapPlugin — transaction attempts', () => {
  it('an attempt keeps private entries: it neither reads nor feeds the unit’s layer', async () => {
    const { repo } = setup();
    await repo.getById('i1', A);
    const txn = new Txn();
    await repo.getById('i1', { ...A, session: txn });
    await repo.getById('i1', { ...A, session: txn });
    expect(repo.trips).toHaveLength(2);
    await repo.getById('i2', { ...A, session: txn });
    txn.open = false;
    await repo.getById('i2', A);
    expect(repo.trips).toHaveLength(4);
  });

  it('a write in an attempt invalidates the unit’s layer, which stays uncached until the attempt ends', async () => {
    const { repo } = setup();
    await repo.getById('i1', A);
    const txn = new Txn();
    await repo.write('update', 'i1', { price: 14 }, { session: txn });
    await repo.getById('i1', A);
    await repo.getById('i1', A);
    expect(repo.trips).toHaveLength(3);
    txn.open = false;
    await repo.getById('i1', A);
    await repo.getById('i1', A);
    expect(repo.trips).toHaveLength(4);
  });

  it('a retried attempt starts with an empty layer', async () => {
    const { repo } = setup();
    const first = new Txn();
    await repo.getById('i1', { ...A, session: first });
    first.open = false;
    const retry = new Txn();
    await repo.getById('i1', { ...A, session: retry });
    expect(repo.trips).toHaveLength(2);
  });
});

describe('identityMapPlugin — what the key cannot express reads through', () => {
  it('a hook-added identity restriction on a by-id read is never answered from the map', async () => {
    const { repo } = setup();
    await repo.getById('i1', A);
    const restricted = await repo.getById('i1', { ...A, restrictTo: ['i2'] });
    expect(repo.trips).toHaveLength(2);
    expect(restricted?.['_id']).not.toBe('i1');
  });

  it('a hook that changes a batch’s identity filter takes the batch off the map', async () => {
    const { repo } = setup();
    await repo.getByIds(['i1', 'i2'], A);
    const restricted = await repo.getByIds(['i1', 'i2'], { ...A, restrictTo: ['i2'] });
    expect(repo.trips).toHaveLength(2);
    expect([...restricted.keys()]).toEqual(['i2']);
  });

  it('a batch projection that drops the lookup field records nothing a full read could take as a miss', async () => {
    const { repo, store } = setup();
    await repo.getByIds(['i1'], { ...A, select: 'name -_id' });
    expect(store?.stats('db.items').fetched, 'the batch read through').toBe(0);
    expect((await repo.getById('i1', A))?.['_id']).toBe('i1');
  });

  it('a batch row it cannot index makes every absence in that batch unproven', async () => {
    const { repo } = setup();
    repo.stripIdNext = true;
    await repo.getByIds(['i1'], A);
    expect((await repo.getById('i1', A))?.['_id']).toBe('i1');
  });

  it('a miss proven under one projection does not answer another', async () => {
    const { repo } = setup();
    expect(await repo.getById('i9', { ...A, select: 'name' })).toBeNull();
    repo.docs.set('i9', { _id: 'i9', organizationId: 'A', name: 'late' });
    expect((await repo.getById('i9', A))?.['name']).toBe('late');
  });
});

describe('identityMapPlugin — installation', () => {
  it('refuses a repository whose kit does not honour the map', () => {
    class Bare extends RepositoryBase {}
    expect(
      () => new Bare({ name: 'Bare', plugins: [identityMapPlugin({ resolve: () => undefined })] }),
    ).toThrow(/identityMapKit/);
  });
});
