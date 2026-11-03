/**
 * `errorKind` / `ERROR_KIND_BY_CODE`: one coarse kind per catalogued wire code,
 * so a client branches on "validation vs. retry later vs. sign in again"
 * without a per-code switch. Exhaustiveness is also enforced at compile time
 * (the table's mapped type); this pins it at runtime and pins the status
 * fallback against arc's status-derived family.
 */

import { describe, expect, it } from 'vitest';
import {
  ARC_ERROR_CODES,
  ARC_REASON_CODES,
  CURSOR_ERROR_CODES,
  ERROR_CODES,
  ERROR_KIND_BY_CODE,
  type ErrorKind,
  errorKind,
  statusToErrorCode,
  VersionConflictError,
} from '../../../src/errors/index.js';

const KINDS: readonly ErrorKind[] = [
  'validation',
  'unauthorized',
  'forbidden',
  'not_found',
  'conflict',
  'precondition_failed',
  'rate_limited',
  'unavailable',
  'internal',
];

const catalogued = [
  ...Object.values(ERROR_CODES),
  ...Object.values(ARC_ERROR_CODES),
  ...Object.values(CURSOR_ERROR_CODES),
  'version_conflict',
];

describe('ERROR_KIND_BY_CODE', () => {
  it('has an entry for every catalogued code and nothing else', () => {
    for (const code of catalogued) expect(Object.hasOwn(ERROR_KIND_BY_CODE, code)).toBe(true);
    expect(Object.keys(ERROR_KIND_BY_CODE).sort()).toEqual([...new Set(catalogued)].sort());
  });

  it('every entry is a known kind, or null', () => {
    for (const kind of Object.values(ERROR_KIND_BY_CODE)) {
      if (kind !== null) expect(KINDS).toContain(kind);
    }
  });

  it('only arc.error is deliberately unclassified', () => {
    const nulls = Object.entries(ERROR_KIND_BY_CODE)
      .filter(([, kind]) => kind === null)
      .map(([code]) => code);
    expect(nulls).toEqual([ARC_ERROR_CODES.ERROR]);
  });

  it('is frozen', () => {
    expect(Object.isFrozen(ERROR_KIND_BY_CODE)).toBe(true);
  });

  it('a cross-cutting code and its arc twin share a kind', () => {
    const twins: [string, string][] = [
      [ERROR_CODES.VALIDATION, ARC_ERROR_CODES.VALIDATION_ERROR],
      [ERROR_CODES.NOT_FOUND, ARC_ERROR_CODES.NOT_FOUND],
      [ERROR_CODES.CONFLICT, ARC_ERROR_CODES.CONFLICT],
      [ERROR_CODES.UNAUTHORIZED, ARC_ERROR_CODES.UNAUTHORIZED],
      [ERROR_CODES.FORBIDDEN, ARC_ERROR_CODES.FORBIDDEN],
      [ERROR_CODES.RATE_LIMITED, ARC_ERROR_CODES.RATE_LIMITED],
      [ERROR_CODES.IDEMPOTENCY_CONFLICT, ARC_ERROR_CODES.IDEMPOTENCY_CONFLICT],
      [ERROR_CODES.PRECONDITION_FAILED, ARC_ERROR_CODES.PRECONDITION_FAILED],
      [ERROR_CODES.INTERNAL, ARC_ERROR_CODES.INTERNAL_ERROR],
      [ERROR_CODES.UNAVAILABLE, ARC_ERROR_CODES.SERVICE_UNAVAILABLE],
    ];
    for (const [plain, arc] of twins) {
      expect(errorKind(arc)).toBe(errorKind(plain));
    }
  });
});

describe('errorKind', () => {
  it('classifies by code first', () => {
    expect(errorKind('validation_error')).toBe('validation');
    expect(errorKind('arc.org.access_denied')).toBe('forbidden');
    expect(errorKind('arc.auth.token_revoked')).toBe('unauthorized');
    expect(errorKind('arc.circuit_open')).toBe('unavailable');
    expect(errorKind('repo.cursor.scope_mismatch')).toBe('validation');
    expect(errorKind('arc.mcp.tool_name_collision')).toBe('internal');
    // The code wins over a disagreeing status.
    expect(errorKind('not_found', 500)).toBe('not_found');
  });

  it('classifies by meaning where the status would mislead the client', () => {
    // A fail-closed 401 for a revocation-store outage: signing in again fails the same check.
    expect(errorKind(ARC_ERROR_CODES.AUTH_REVOCATION_CHECK_FAILED, 401)).toBe('unavailable');
    // A 403 for a host misconfiguration, like arc.realtime.unfilterable.
    expect(errorKind(ARC_ERROR_CODES.JOBS_POLICY_UNSUPPORTED, 403)).toBe('internal');
    expect(errorKind(ARC_ERROR_CODES.JOBS_POLICY_UNSUPPORTED)).toBe(
      errorKind(ARC_ERROR_CODES.REALTIME_UNFILTERABLE),
    );
    // A 409 + Retry-After for "the same key is still running": retry the same request.
    expect(errorKind(ERROR_CODES.IDEMPOTENCY_CONFLICT, 409)).toBe('rate_limited');
    expect(errorKind(ARC_ERROR_CODES.IDEMPOTENCY_CONFLICT, 409)).toBe('rate_limited');
  });

  it('a VersionConflictError code is a conflict', () => {
    expect(errorKind(new VersionConflictError({ expectedVersion: 1 }).code)).toBe('conflict');
  });

  it('an unknown code falls back to the status', () => {
    expect(errorKind('order.already_paid', 409)).toBe('conflict');
    expect(errorKind(ARC_REASON_CODES.ORG_CONTEXT_REQUIRED, 403)).toBe('forbidden');
    expect(errorKind(undefined, 404)).toBe('not_found');
  });

  it('arc.error (unclassified) falls back to the status', () => {
    expect(errorKind(ARC_ERROR_CODES.ERROR, 429)).toBe('rate_limited');
    expect(errorKind(ARC_ERROR_CODES.ERROR)).toBeUndefined();
  });

  it('an unknown code with no usable status is undefined', () => {
    expect(errorKind('order.already_paid')).toBeUndefined();
    expect(errorKind(undefined)).toBeUndefined();
    expect(errorKind(undefined, 200)).toBeUndefined();
    expect(errorKind(undefined, 302)).toBeUndefined();
    expect(errorKind(undefined, 600)).toBeUndefined();
    expect(errorKind(undefined, Number.NaN)).toBeUndefined();
    expect(errorKind(undefined, 404.5)).toBeUndefined();
  });

  it('inherited object keys are not codes', () => {
    expect(errorKind('toString')).toBeUndefined();
    expect(errorKind('__proto__', 409)).toBe('conflict');
  });

  it('every status statusToErrorCode names agrees with the code it derives', () => {
    for (let status = 400; status < 600; status++) {
      const code = statusToErrorCode(status);
      if (code === ERROR_CODES.INTERNAL && status !== 500) continue; // its fallback, not a name
      if (status === 502) continue; // arc names it bad_gateway: unavailable
      expect(errorKind(undefined, status)).toBe(errorKind(code));
    }
  });

  it('a bare status classifies like the arc code arc derives from it', () => {
    // A copy of arc's STATUS_CODE_MAP (arc src/utils/errors.ts): status -> arc.* code.
    // If arc adds a status there, add it here and to STATUS_KIND_OVERRIDES if needed.
    const arcStatusFamily: [number, string][] = [
      [400, ARC_ERROR_CODES.BAD_REQUEST],
      [401, ARC_ERROR_CODES.UNAUTHORIZED],
      [403, ARC_ERROR_CODES.FORBIDDEN],
      [404, ARC_ERROR_CODES.NOT_FOUND],
      [409, ARC_ERROR_CODES.CONFLICT],
      [412, ARC_ERROR_CODES.PRECONDITION_FAILED],
      [413, ARC_ERROR_CODES.PAYLOAD_TOO_LARGE],
      [415, ARC_ERROR_CODES.UNSUPPORTED_MEDIA_TYPE],
      [422, ARC_ERROR_CODES.UNPROCESSABLE_ENTITY],
      [429, ARC_ERROR_CODES.RATE_LIMITED],
      [500, ARC_ERROR_CODES.INTERNAL_ERROR],
      [501, ARC_ERROR_CODES.NOT_IMPLEMENTED],
      [502, ARC_ERROR_CODES.BAD_GATEWAY],
      [503, ARC_ERROR_CODES.SERVICE_UNAVAILABLE],
      [504, ARC_ERROR_CODES.GATEWAY_TIMEOUT],
    ];
    for (const [status, code] of arcStatusFamily) {
      expect(errorKind(undefined, status)).toBe(errorKind(code));
    }
  });

  it('a 4xx with a known client action gets that kind', () => {
    expect(errorKind(undefined, 408)).toBe('unavailable'); // request timeout: retry
    expect(errorKind(undefined, 425)).toBe('unavailable'); // too early: retry
    expect(errorKind(undefined, 410)).toBe('not_found');
    expect(errorKind(undefined, 423)).toBe('conflict'); // locked
    expect(errorKind(ARC_ERROR_CODES.ERROR, 408)).toBe('unavailable');
  });

  it('any other 4xx is a bad request (validation), never a server bug', () => {
    for (const status of [402, 405, 406, 411, 414, 416, 418, 421, 428, 431, 451, 499]) {
      expect(errorKind(undefined, status)).toBe('validation');
    }
    for (let status = 400; status < 500; status++) {
      expect(errorKind(undefined, status)).not.toBe('internal');
    }
  });

  it('an unmapped 5xx is internal', () => {
    expect(errorKind(undefined, 505)).toBe('internal');
    expect(errorKind(undefined, 599)).toBe('internal');
  });
});
