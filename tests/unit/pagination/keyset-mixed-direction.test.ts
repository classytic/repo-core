/**
 * `validateKeysetSort` accepts mixed directions: the keyset predicate is a
 * per-position tuple comparison, so the directions need not agree. An absent
 * `_id` takes the LAST sort key's direction — the same tie rule offset pages
 * use, so a keyset walk and an offset walk order ties alike.
 */

import { describe, expect, it } from 'vitest';
import { validateKeysetSort } from '../../../src/pagination/keyset.js';
import type { SortSpec } from '../../../src/pagination/types.js';

describe('validateKeysetSort — mixed directions', () => {
  it('accepts a mixed-direction compound sort', () => {
    expect(() => validateKeysetSort({ priority: 1, createdAt: -1 })).not.toThrow();
  });

  it('keeps the caller-given _id direction', () => {
    expect(validateKeysetSort({ score: 1, _id: -1 })).toEqual({ score: 1, _id: -1 });
  });

  it('an absent _id follows the last sort key', () => {
    expect(validateKeysetSort({ priority: 1, createdAt: -1 })).toEqual({
      priority: 1,
      createdAt: -1,
      _id: -1,
    });
    expect(validateKeysetSort({ createdAt: -1, name: 1 })).toEqual({
      createdAt: -1,
      name: 1,
      _id: 1,
    });
  });
});

describe('keyset walk over -createdAt, +name', () => {
  interface Row {
    _id: string;
    createdAt: number;
    name: string;
  }
  // 3 timestamps x 3 names x 4 ids: every page boundary lands inside a full tie.
  const rows: Row[] = [];
  for (let i = 0; i < 36; i++) {
    rows.push({
      _id: `r${String((i * 7) % 36).padStart(2, '0')}`,
      createdAt: i % 3,
      name: `n${i % 9 < 3 ? 'a' : i % 9 < 6 ? 'b' : 'c'}`,
    });
  }

  const compare = (sort: SortSpec) => (a: Row, b: Row) => {
    for (const [field, dir] of Object.entries(sort)) {
      const x = a[field as keyof Row];
      const y = b[field as keyof Row];
      if (x !== y) return (x < y ? -1 : 1) * dir;
    }
    return 0;
  };

  /** Rows strictly after `last` in `sort`, by per-position tuple comparison. */
  const after = (sort: SortSpec, last: Row) => (row: Row) => compare(sort)(row, last) > 0;

  it('visits every row once, in the order an offset ORDER BY with the id last-key tiebreak gives', () => {
    const sort = validateKeysetSort({ createdAt: -1, name: 1 });
    const seen: string[] = [];
    let last: Row | undefined;
    for (let guard = 0; guard < 50; guard++) {
      const page = rows
        .filter((row) => (last ? after(sort, last)(row) : true))
        .sort(compare(sort))
        .slice(0, 5);
      if (page.length === 0) break;
      seen.push(...page.map((r) => r._id));
      last = page[page.length - 1];
    }
    expect(new Set(seen).size).toBe(rows.length);
    expect(seen).toHaveLength(rows.length);
    // Offset pages append _id in the LAST key's direction (+name -> ascending).
    const offset = [...rows].sort(compare({ createdAt: -1, name: 1, _id: 1 })).map((r) => r._id);
    expect(seen).toEqual(offset);
  });
});
