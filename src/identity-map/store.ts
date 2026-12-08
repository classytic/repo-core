/**
 * One unit of work's identity map: the rows its identity reads returned, the misses, and the reads in flight.
 *
 * Created per request or event delivery by whoever owns that lifetime (arc's work scope) and handed to repositories
 * through `identityMapPlugin({ resolve })`; this module never decides the lifetime. `close()` ends it: every later
 * plan against a closed store reads straight through. Rows are shared by every reader in the unit: treat them as
 * read-only.
 */

/** Marks a row read with no projection: the only shape that can serve a narrower inclusion projection. */
export const FULL_SHAPE = '*';

/** A transaction attempt as a kit reports it: the attempt object is new per attempt, `active` is live. */
export interface IdentityMapTransaction {
  readonly attempt: object;
  active(): boolean;
}

/** A cached row and the scope that read it. */
export interface IdentityMapRowEntry {
  readonly row: Record<string, unknown>;
  /** The row's branch, or `undefined` when neither the read nor the row named one. `'*'` on a company-wide collection. */
  readonly branch: string | undefined;
  /** The visibility filter the read applied beyond identity and branch, stably stringified. */
  readonly fp: string;
  /** `FULL_SHAPE`, or the normalised projection. */
  readonly shape: string;
}

/** The entries of one collection inside one layer (the unit itself, or one transaction attempt). */
export class IdentityMapLayer {
  readonly rows = new Map<string, Map<string, IdentityMapRowEntry[]>>();
  readonly aliases = new Map<string, Map<string, string>>();
  readonly misses = new Map<string, Set<string>>();
  readonly pending = new Map<string, Map<string, Promise<Record<string, unknown> | null>>>();

  bucket<V>(map: Map<string, V>, ns: string, make: () => V): V {
    let found = map.get(ns);
    if (!found) {
      found = make();
      map.set(ns, found);
    }
    return found;
  }

  /** Evict one id (every shape and visibility of it) and every cached miss of the collection. */
  evictId(ns: string, id: string): void {
    this.rows.get(ns)?.delete(id);
    this.misses.delete(ns);
    this.pending.delete(ns);
  }

  clearNamespace(ns: string): void {
    this.rows.delete(ns);
    this.aliases.delete(ns);
    this.misses.delete(ns);
    this.pending.delete(ns);
  }

  clear(): void {
    this.rows.clear();
    this.aliases.clear();
    this.misses.clear();
    this.pending.clear();
  }
}

/** Per-collection counters: `fetched` ids went to the database, `served` were answered from the map. */
export interface IdentityMapStats {
  fetched: number;
  served: number;
}

export class IdentityMapStore {
  readonly #root = new IdentityMapLayer();
  readonly #attempts = new Map<object, { txn: IdentityMapTransaction; layer: IdentityMapLayer }>();
  readonly #generation = new Map<string, number>();
  readonly #dirty = new Map<string, IdentityMapTransaction[]>();
  readonly #stats = new Map<string, IdentityMapStats>();
  #closed = false;

  get closed(): boolean {
    return this.#closed;
  }

  /** The layer a read or write belongs to: the attempt's private layer inside an active transaction, else the unit's. */
  layer(txn: IdentityMapTransaction | undefined): IdentityMapLayer {
    if (!txn || !txn.active()) return this.#root;
    let slot = this.#attempts.get(txn.attempt);
    if (!slot) {
      this.#pruneAttempts();
      slot = { txn, layer: new IdentityMapLayer() };
      this.#attempts.set(txn.attempt, slot);
    }
    return slot.layer;
  }

  /** Bumped by every write to the collection; a read that saw a different value at its start does not populate. */
  generation(ns: string): number {
    return this.#generation.get(ns) ?? 0;
  }

  bump(ns: string): void {
    this.#generation.set(ns, this.generation(ns) + 1);
  }

  /** A transaction attempt wrote the collection: the unit's layer neither serves nor stores it until that attempt ends. */
  markDirty(ns: string, txn: IdentityMapTransaction): void {
    const list = this.#dirty.get(ns) ?? [];
    if (!list.some((t) => t.attempt === txn.attempt)) list.push(txn);
    this.#dirty.set(ns, list);
  }

  isDirty(ns: string): boolean {
    const list = this.#dirty.get(ns);
    if (!list) return false;
    const live = list.filter((t) => t.active());
    if (live.length === 0) {
      this.#dirty.delete(ns);
      return false;
    }
    this.#dirty.set(ns, live);
    return true;
  }

  /** Evict an id from every layer, or the whole collection when the written ids are unknown. */
  evict(ns: string, id: string | undefined): void {
    this.bump(ns);
    for (const layer of this.#layers()) {
      if (id === undefined) layer.clearNamespace(ns);
      else layer.evictId(ns, id);
    }
  }

  /** Counters for one collection, created on first use. */
  stats(ns: string): IdentityMapStats {
    let found = this.#stats.get(ns);
    if (!found) {
      found = { fetched: 0, served: 0 };
      this.#stats.set(ns, found);
    }
    return found;
  }

  /** End the unit: drop every entry; every later read through this store goes to the database. */
  close(): void {
    this.#closed = true;
    for (const layer of this.#layers()) layer.clear();
    this.#attempts.clear();
    this.#dirty.clear();
  }

  *#layers(): Iterable<IdentityMapLayer> {
    yield this.#root;
    for (const { layer } of this.#attempts.values()) yield layer;
  }

  #pruneAttempts(): void {
    for (const [attempt, { txn }] of this.#attempts)
      if (!txn.active()) this.#attempts.delete(attempt);
  }
}

/** A fresh, open store for one unit of work. */
export function createIdentityMapStore(): IdentityMapStore {
  return new IdentityMapStore();
}
