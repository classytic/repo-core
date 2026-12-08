/**
 * Error KINDS: one coarse class per wire code, so a client decides "show the
 * field errors / sign in again / retry later" without a per-code switch.
 *
 * The table is keyed by every catalogued code ({@link ERROR_CODES},
 * {@link ARC_ERROR_CODES}, {@link CURSOR_ERROR_CODES}, plus
 * `VersionConflictError`'s `version_conflict`). Its type is a mapped type over
 * those unions, so adding a code to a catalog without classifying it fails
 * typecheck here.
 *
 * Domain codes (`order.already_paid`) and `ARC_REASON_CODES` are not in the
 * table: they travel with an HTTP status, and {@link errorKind} classifies them
 * by that status.
 */

import {
  ARC_ERROR_CODES as A,
  type ArcErrorCode,
  type CursorErrorCode,
  ERROR_CODES as E,
  type ErrorCode,
  CURSOR_ERROR_CODES as R,
} from './codes.js';
import { statusToErrorCode } from './contract.js';

export type ErrorKind =
  /**
   * The request itself is wrong: fix it, do not retry it unchanged (400, 413, 415, 422, and
   * any other 4xx with no kind of its own: 405, 406, 451, ...).
   */
  | 'validation'
  /** No usable credential: sign in (again). */
  | 'unauthorized'
  /** Authenticated, but not allowed. */
  | 'forbidden'
  | 'not_found'
  /** Lost a race or a duplicate: re-read, then re-decide. */
  | 'conflict'
  /** A stale `If-Match`: re-read the `ETag` and retry. */
  | 'precondition_failed'
  /**
   * Too many requests, or the same idempotent request is still running: retry the SAME request
   * (same idempotency key) after `Retry-After`.
   */
  | 'rate_limited'
  /**
   * The server or a dependency is down, at capacity or timed out: retry later. Includes a
   * fail-closed 401 from an unreachable token-revocation store (signing in again would not help).
   */
  | 'unavailable'
  /** A server-side bug or misconfiguration (whatever the status): retrying will not help. */
  | 'internal';

/** Every code {@link ERROR_KIND_BY_CODE} classifies. */
export type ClassifiedErrorCode = ErrorCode | ArcErrorCode | CursorErrorCode | 'version_conflict';

/**
 * Kind for every catalogued code. `null` means deliberately unclassified:
 * `arc.error` is arc's fallback for a status it has no code for, so its status
 * says more than its code ({@link errorKind} falls back to the status).
 *
 * The kind is the client's next action, so where a code's status and its meaning
 * disagree the meaning wins (the table exists to be more precise than the status):
 * `arc.auth.revocation_check_failed` is a fail-closed 401 for a revocation-store
 * outage (`unavailable`: a new sign-in fails the same check);
 * `arc.jobs.policy_unsupported` is a 403 for a host misconfiguration (`internal`,
 * like `arc.realtime.unfilterable`); `idempotency_conflict` /
 * `arc.idempotency_conflict` are a 409 meaning "the same key is still running"
 * (`rate_limited`: retry the same request after `Retry-After`, never a new key).
 */
export const ERROR_KIND_BY_CODE: { readonly [K in ClassifiedErrorCode]: ErrorKind | null } =
  Object.freeze({
    // Cross-cutting.
    [E.VALIDATION]: 'validation',
    [E.NOT_FOUND]: 'not_found',
    [E.CONFLICT]: 'conflict',
    [E.UNAUTHORIZED]: 'unauthorized',
    [E.FORBIDDEN]: 'forbidden',
    [E.RATE_LIMITED]: 'rate_limited',
    [E.IDEMPOTENCY_CONFLICT]: 'rate_limited',
    [E.PRECONDITION_FAILED]: 'precondition_failed',
    [E.INTERNAL]: 'internal',
    [E.UNAVAILABLE]: 'unavailable',
    [E.TIMEOUT]: 'unavailable',
    version_conflict: 'conflict',

    // Cursors (400; restart paging).
    [R.INVALID]: 'validation',
    [R.SCOPE_MISMATCH]: 'validation',

    // arc: status-derived family.
    [A.ERROR]: null,
    [A.BAD_REQUEST]: 'validation',
    [A.UNAUTHORIZED]: 'unauthorized',
    [A.FORBIDDEN]: 'forbidden',
    [A.NOT_FOUND]: 'not_found',
    [A.CONFLICT]: 'conflict',
    [A.PAYLOAD_TOO_LARGE]: 'validation',
    [A.UNSUPPORTED_MEDIA_TYPE]: 'validation',
    [A.UNPROCESSABLE_ENTITY]: 'validation',
    [A.RATE_LIMITED]: 'rate_limited',
    [A.INTERNAL_ERROR]: 'internal',
    [A.NOT_IMPLEMENTED]: 'internal',
    [A.BAD_GATEWAY]: 'unavailable',
    [A.SERVICE_UNAVAILABLE]: 'unavailable',
    [A.GATEWAY_TIMEOUT]: 'unavailable',

    // arc: request shape.
    [A.VALIDATION_ERROR]: 'validation',
    [A.INVALID_ID]: 'validation',
    [A.INVALID_ACTION]: 'validation',
    [A.UNSUPPORTED_API_VERSION]: 'validation',
    [A.PRECONDITION_FAILED]: 'precondition_failed',

    // arc: authentication.
    [A.AUTH_INVALID_TOKEN_TYPE]: 'unauthorized',
    [A.AUTH_TOKEN_REVOKED]: 'unauthorized',
    [A.AUTH_REVOCATION_CHECK_FAILED]: 'unavailable',
    [A.AUTH_MISCONFIGURED]: 'internal',
    [A.AUTH_SERVICE_ERROR]: 'internal',
    [A.ELEVATION_AUTH_REQUIRED]: 'unauthorized',
    [A.ELEVATION_FORBIDDEN]: 'forbidden',

    // arc: tenancy and entitlement.
    [A.ORG_SELECTION_REQUIRED]: 'forbidden',
    [A.ORG_ACCESS_DENIED]: 'forbidden',
    [A.TIER_REQUIRED]: 'forbidden',

    // arc: idempotency.
    [A.IDEMPOTENCY_KEY_REQUIRED]: 'validation',
    [A.IDEMPOTENCY_KEY_REUSED]: 'validation',
    [A.IDEMPOTENCY_BODY_UNFINGERPRINTABLE]: 'validation',
    [A.IDEMPOTENCY_CONFLICT]: 'rate_limited',

    // arc: capacity.
    [A.CIRCUIT_OPEN]: 'unavailable',
    [A.UNAVAILABLE]: 'unavailable',
    [A.RATE_LIMIT_UNAVAILABLE]: 'unavailable',

    [A.WRITE_VERB_CONTRACT_VIOLATION]: 'internal',

    // arc: adapter capability (501 / a purge result, never the caller's fault).
    [A.ADAPTER_CAPABILITY_REQUIRED]: 'internal',
    [A.NO_ADAPTER]: 'internal',

    [A.PAGINATION_INVALID_MODE]: 'validation',

    [A.FACETS_FIELDS_REQUIRED]: 'validation',
    [A.FACETS_FIELD_NOT_ALLOWED]: 'validation',

    // arc: aggregation (400 / 422: narrow the query).
    [A.AGGREGATION_MAX_GROUPS_EXCEEDED]: 'validation',
    [A.AGGREGATION_REQUIRED_FILTER_MISSING]: 'validation',
    [A.AGGREGATION_REQUIRED_DATE_RANGE_MISSING]: 'validation',
    [A.AGGREGATION_DATE_RANGE_EXCEEDED]: 'validation',

    // arc: events, realtime, jobs, workflows, purge, MCP.
    [A.EVENT_VALIDATION_ERROR]: 'validation',
    [A.REALTIME_UNFILTERABLE]: 'internal',
    [A.JOBS_POLICY_UNSUPPORTED]: 'internal',
    [A.STREAMLINE_INVALID_BODY]: 'validation',
    [A.STREAMLINE_MISSING_INPUT_ENVELOPE]: 'validation',
    [A.STREAMLINE_UNKNOWN_ENVELOPE_KEYS]: 'validation',
    [A.PURGE_CHUNKED_REQUIRED]: 'internal',
    [A.PURGE_UNSUPPORTED_STRATEGY]: 'internal',
    [A.PURGE_NO_BULK_OP]: 'internal',
    [A.MCP_TOOL_NAME_COLLISION]: 'internal',
  });

/**
 * Statuses classified more precisely than {@link statusToErrorCode} (which sends
 * every status it does not name to `internal_error`): arc's status-derived family
 * (413/415/422, 502), plus the 4xx statuses whose client action is known.
 */
const STATUS_KIND_OVERRIDES: Readonly<Record<number, ErrorKind>> = {
  408: 'unavailable',
  410: 'not_found',
  413: 'validation',
  415: 'validation',
  422: 'validation',
  423: 'conflict',
  425: 'unavailable',
  502: 'unavailable',
};

function kindOfStatus(status: number | undefined): ErrorKind | undefined {
  if (status === undefined || !Number.isInteger(status) || status < 400 || status > 599) {
    return undefined;
  }
  const override = STATUS_KIND_OVERRIDES[status];
  if (override) return override;
  const code = statusToErrorCode(status);
  // A 4xx is the caller's request, never a server bug: `internal` is for 5xx only.
  if (code === E.INTERNAL && status < 500) return 'validation';
  return ERROR_KIND_BY_CODE[code] as ErrorKind;
}

/**
 * The {@link ErrorKind} of a wire error.
 *
 * 1. A catalogued `code` gives its {@link ERROR_KIND_BY_CODE} entry.
 * 2. Otherwise (unknown code, a domain or reason code, `arc.error`, no code) a
 *    4xx/5xx `status` decides: through {@link statusToErrorCode}, except
 *    413/415/422 (`validation`) and 502 (`unavailable`), as arc maps them, and
 *    408/425 (`unavailable`), 410 (`not_found`), 423 (`conflict`). Any other
 *    4xx is `validation`; any other 5xx is `internal`.
 * 3. Otherwise `undefined`.
 *
 * ```ts
 * errorKind(body.code, body.status) === 'validation'
 * ```
 */
export function errorKind(code: string | undefined, status?: number): ErrorKind | undefined {
  if (code !== undefined && Object.hasOwn(ERROR_KIND_BY_CODE, code)) {
    const kind = ERROR_KIND_BY_CODE[code as ClassifiedErrorCode];
    if (kind !== null) return kind;
  }
  return kindOfStatus(status);
}
