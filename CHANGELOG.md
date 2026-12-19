# Changelog

All notable changes to `@classytic/repo-core` are documented here.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## Unreleased

## 0.42.0 — 2026-12-19

- `./testing` imports `fast-check` as a namespace (`import * as fc`), so it loads with fast-check 5, which dropped the default export the peer range `>=4.10.2` admits. Consumers: none to change.
- Added `defineExpiryStep({ id, resource, repo, parameter = 'before', dateField, minAgeDays, filter?, strategy? })` (`./cleanup`): a `CleanupStep` that removes rows whose `dateField` is older than the earlier of the run's `before` parameter and `now − minAgeDays`, through `purgeByFilter` with the cutoff inside the filter every chunk's write re-asserts, so a row younger than the cutoff is never removed. A missing or unparseable `before` (`CLEANUP_INVALID_CUTOFF`) or an absent repository is a blocker; `minAgeDays` below 0 throws at construction; strategy is `hard` (default) or `soft`; verification recounts at the cutoff and fails if a row older than it remains (a host passes execute's `now` to verify; arc does). Consumers: replace hand-rolled cutoff sweeps. Test: `tests/unit/cleanup/define-expiry-step.test.ts`.
- Built with tsdown 0.23 and TypeScript 7 (declarations keep their docblocks), tested on vitest 5; installs with pnpm; release notes come from changesets. Consumers: none to change.
- Docs: "Performance rules (every kit, every host)" in the README: index every filter and sort a resource exposes (its default sort included), no count on lists nobody counts, projection and lean, batch fan-out, gate it in CI (mongokit `watchQueryPlans`, arc `assertRouteBudget`). From the IMS load lab S1 (2026-12-12). No code change.
- `classytic.clientSafe` in package.json (0.41.1) names the subpaths a browser bundle may load: `./errors`, `./query-parser`, `./sync`. Their built graph reaches no server module or Node builtin, checked by the commerce workspace guard `scripts/check-client-safe.mjs`. Consumers: none to change.

## 0.41.0 — 2026-12-09

### Fixed - `toCanonicalList` keeps a paginated envelope's type; tests are type-checked

- `toCanonicalList(paginated)` was typed `PaginatedResult`, a union that includes the bare `{ data }` list, so `out.method` did not compile although the runtime always keeps it. The paginated overload now returns the input's own envelope type (method, page fields and extras). Type test: `tests/unit/pagination/canonical.test.ts`.
- `tsconfig.test.json` inherited the base `exclude: ["tests"]` and compiled no test file; it now checks all of `tests/**`, and `npm run typecheck` runs it (replacing the `tsconfig.harness.json` stopgap). The type errors it surfaced were fixed in the tests.

### Fixed - lock conformance expiry scenarios no longer race the wall clock

- The expiry scenarios held a 1 ms lease against `Date.now()`, so under load the lease lapsed before the adapter's own acquire returned and `tryAcquire(name, A, 1)` reported `false`. `BaseLockAdapterOptions` gains `now?: () => number` (default `Date.now`), the memory adapter reads it, and `runLockAdapterConformance` hands `createAdapter(clock)` a manual clock: a harness that passes `clock.now` and declares `injectsClock: true` lapses leases by `advance`, never by sleeping. Consumer action: a kit's lock adapter accepts `now` and its harness passes `clock.now`.
- **BREAKING** (`./testing`): the clock is no longer opt-in. `injectsClock` is removed from `LockConformanceHarness` and the wall-clock scenarios are deleted: every expiry scenario lapses a 1 s lease by `clock.advance`, so `createAdapter(clock)` must wire `clock.now` into the adapter. A harness still declaring `injectsClock` fails to compile; an adapter left on the wall clock fails the four expiry scenarios deterministically (a 1 s lease never lapses on its own), never intermittently. `tsconfig.harness.json`, run by `npm run typecheck`, type-checks the memory harness (`tsconfig.test.json` inherits the base `tests` exclude and compiles no test file). Consumer action: drop `injectsClock` and pass `now: clock.now`; mongokit and sqlitekit are updated.

### Added - `UnsupportedOptionError` and the "`ifVersion` is honoured or refused" conformance case

- New `UnsupportedOptionError` / `isUnsupportedOptionError` (`./errors`; `code: 'unsupported_option'`, `status: 501`, `option`, `operation`): a kit throws it for a write option it cannot honour, before touching the backend. New conformance case `ifVersion is honoured or refused, never ignored`: `update` with a stale `ifVersion` throws `VersionConflictError` on a CAS kit and `UnsupportedOptionError` elsewhere, and `create`, `createMany` and `updateMany` refuse `ifVersion` with `UnsupportedOptionError`; nothing is written in either case. Consumer action: a kit that ignored `ifVersion` fails the case until it refuses it. Test: `tests/unit/errors/unsupported-option.test.ts`.

### Added - `countStrategy: 'capped'` in the shared contract

- New `CountStrategy = 'exact' | 'none' | 'capped'` (`./pagination`). `PaginationParams` gains `countStrategy` and `countLimit`; `AggPaginationRequest.countStrategy` and `LookupPopulateOptions.countStrategy` take `CountStrategy`. `'capped'` counts at most `countLimit` rows and flags a total at the ceiling with `totalIsEstimate: true`; a kit with no bounded count answers exactly with `totalIsEstimate: false`. Consumer action: none for callers; a kit that ignored `countStrategy` now fails the conformance case `pagination edges > countStrategy: 'capped' is accepted` until its offset envelope carries `totalIsEstimate`.

### Changed - `validateKeysetSort` appends `_id` in the LAST sort key's direction

- An absent `_id` tiebreaker took the PRIMARY key's direction, while offset pages in the kits append it in the last key's direction, so a mixed sort (`{ createdAt: -1, name: 1 }`) ordered ties differently on keyset and offset pages. It now follows the last key; a caller-given `_id` direction is kept. Uniform-direction sorts are unchanged. Consumer action: a keyset cursor minted for a MIXED sort before this release is refused by `validateCursorSort` (the client restarts from page one); kits with their own copy of the rule (mongokit `src/pagination/utils/sort.ts`) follow it separately. Test: `tests/unit/pagination/keyset-mixed-direction.test.ts`.

### Added - `identityMapPlugin` and the per-unit-of-work identity map (`./identity-map`)

- `identityMapPlugin({ resolve, tenantField?, aliases? })`: one read per record per unit of work. The host injects `resolve` (arc: `requestIdentityMap`); `createIdentityMapStore()` is the per-unit store. Keyed after policy on (database, collection, branch, canonical id) within one transaction attempt; trusted aliases, shared pending reads for single and batch (`planMany`), projection- and visibility-aware, misses cached, a write evicts (bulk or unknown ids clear the collection), a generation counter blocks an older in-flight read. Opt-in: no plugin or no store means every read goes to the database, unchanged. A kit honours it by exposing `identityMapKit` and calling `repo.identityMap.plan(...)` in its identity reads. Test: `tests/unit/identity-map/identity-map.test.ts`.
- The identity map takes a write's whole returned row (`create`, `update`, `findOneAndUpdate`, `claim`, `claimVersion`, `restore`, `createMany`; plain or hydrated, hidden paths dropped) into the layer the write ran in, so the next read of that row in the unit, or in the same transaction attempt, is answered by it. A narrowed result seeds nothing.
- An id read joins a read of the same id already in flight under the other branch form: a branch read takes a company-wide read's row (or `null` when it is another branch's), and a company-wide read takes a branch read's row.

### Added - `ARC_ERROR_CODES.RATE_LIMIT_UNAVAILABLE` (`./errors`)

- `arc.rate_limit_unavailable` (HTTP 503, kind `unavailable`): arc refuses a request on a route whose rate limit is `onOutage: 'deny'` while the shared store is down. Retry after `Retry-After`.

## 0.40.0 — 2026-11-30

### Changed - a dotted `fieldRules` key with a write or schema rule is refused (`./schema`)

- `fieldRules['items.status'] = { systemManaged: true }` (or `immutable`, `optional`, `nullable`, a value constraint, any unrecognised flag) now throws `NestedFieldRuleError` (`code: 'repo_core.field_rule.nested_path'`) from every helper that reads rules (`collectFieldsToOmit`, `mergeFieldRuleConstraints`, `getImmutableFields`, `getSystemManagedFields`, `validateUpdateBody`), so the schema build at resource registration fails naming the key. Those rules apply by top-level name only and were silently ignored. `hidden` / `aggregable` on a dotted key stay allowed (arc enforces them by path segment). New exports: `assertFieldRulePaths`, `NestedFieldRuleError`. Consumer action: move a nested constraint into the model schema or `create/update.schemaOverrides` of the parent field. Test: `tests/unit/schema/field-rules-nested-path.test.ts`.

## 0.39.0 - 2026-11-27

### Added - optional `StandardRepo.facetCounts` and the facet types (`./repository`)

- `facetCounts(req, options)`: row counts per distinct value of each facet field, one grouped read per facet, under the scope a list read applies (`FacetSpec`, `FacetCountsRequest`, `FacetBucket`, `FacetCounts`, `FacetCountsResult`). Additive; a kit that does not implement it is unchanged. arc's resource `facets` route calls it.
- `ARC_ERROR_CODES.FACETS_FIELDS_REQUIRED` / `FACETS_FIELD_NOT_ALLOWED` (`arc.facets.*`, kind `validation`): the closed codes that route answers a refused request with.

## [0.38.0] - 2026-11-03

### Fixed - `runIdempotent` recovers a failed run from the persisted claim, not from its own memory of checkpoints

- A checkpoint written inside the command's database transaction (`checkpoint(progress, { session })`) rolls back with that transaction when the command throws, but `runIdempotent` still held the progress in memory and marked the claim `ambiguous`, so a retry would resume from progress that no longer existed. After a failure with a checkpoint attempted it now re-reads the claim and classifies from what persisted: a rolled-back checkpoint leaves the claim retryable (released), and a checkpoint that committed but lost its acknowledgement is kept (`ambiguous`, progress preserved).
- If the claim cannot be read back, or no longer belongs to this attempt, the claim is left to lapse with its lease and the command's own error is still the one thrown. Runs that never checkpoint are unchanged.

### Added - `STREAM_FRAMES` and the stream frame types (`./sync`)

- The control-frame vocabulary of a resumable SSE stream, owned here so the server (`@classytic/arc` replay hub) and the client (`@classytic/arc-next/sse`) cannot drift: `STREAM_FRAMES` (`READY`, `RESYNC`, `REVOKED`, `RETRY`), `StreamFrameName`, `ResyncReason`, `ReadyFrame`, `ResyncFrame`, `RevokedFrame`, `RetryFrame`.
- Additive; nothing existing changes. arc and arc-next each carried a copy of these (their `retry` docs had drifted: "reconnect at once" vs "after a random 0-500 ms wait"); both become re-exports of this once their repo-core floor includes this release.

## [0.37.0] - 2026-11-03

### Changed - dev toolchain

TypeScript 7-era toolchain: tsdown 0.23, vitest 5, Biome 2.6. No runtime change.

### Added - usage contract scenario: kinds named like `Object.prototype` members (`./testing`)

- `runUsageStoreContract` gains "kinds named like Object.prototype members are plain counters": `constructor`, `toString` and `__proto__` are summed as own keys. A store that sums into `{}` read the inherited member as its starting value (mongokit's did; fixed in mongokit [Unreleased]). The memory reference passes unchanged. Test: `tests/unit/usage/memory-conformance.test.ts`.

### Added - optional `LockAdapter.acquire` and `LockAcquisition` (`./lock`)

- `acquire?(name, holderId, leaseMs)`: the same atomic rule as `tryAcquire` (take a free or lapsed lock, or extend one's own), answering `{ acquired, holder, previousHolder?, acquiredAt, expiresAt }` from the SAME atomic step. `previousHolder` is the holder before the call (the caller on an extension, another holder on a takeover of its lapsed lease, absent when the lock was free); on a refusal `holder` and the times are the live holder's. A caller that records a change of holder (leader election, a "master" role) no longer reads `inspect` first, which left a window where the holder it read was not the one it replaced.
- Optional, feature-detected (`adapter.acquire?.(...)`); `tryAcquire` is unchanged. `createMemoryLockAdapter` implements it (a lapsed entry is still named as `previousHolder`). `runLockAdapterConformance` gains an "acquire (optional)" group (free, extension keeps `acquiredAt`, refusal names the live holder, takeover names the lapsed holder, release frees, parallel acquirers: one winner named by every loser), skipped for adapters without the method. `@classytic/mongokit/lock` implements it (mongokit [Unreleased]). Tests: `tests/unit/lock/memory-adapter.test.ts`, `tests/unit/lock/memory-conformance.test.ts`.
- FLOW OCC (G-MON-4): the console's sound-master lease uses mongokit's `acquire` (see mongokit's entry).

### Added - `errorKind` and `ERROR_KIND_BY_CODE` (`./errors`)

- `ErrorKind`: `validation`, `unauthorized`, `forbidden`, `not_found`, `conflict`, `precondition_failed`, `rate_limited`, `unavailable`, `internal`. One coarse class per wire code, naming the client's next action ("fix the input / sign in / retry later"), so a client needs no per-code switch.
- `ERROR_KIND_BY_CODE` classifies every value of `ERROR_CODES`, `ARC_ERROR_CODES` and `CURSOR_ERROR_CODES`, plus `version_conflict` (`VersionConflictError`). Its type is a mapped type over those unions, so a code added to a catalog without a kind fails typecheck. `arc.error` maps to `null` (arc's fallback for a status it has no code for).
- `errorKind(code, status?)`: the table entry for a catalogued code; otherwise (domain code, `ARC_REASON_CODES`, `arc.error`, no code) the kind of a 4xx/5xx `status`: 413/415/422 `validation` and 502 `unavailable` (as arc's status family maps them), 408/425 `unavailable`, 410 `not_found`, 423 `conflict`, the rest through `statusToErrorCode`, where a status it does not name is `validation` for a 4xx and `internal` for a 5xx; otherwise `undefined`.
- The kind follows a code's meaning where its wire status would send the client the wrong way (arc emit sites checked; the wire statuses do not change):
  - `arc.auth.revocation_check_failed` (a fail-closed 401 for a revocation-store outage) is `unavailable`: signing in again fails the same check.
  - `arc.jobs.policy_unsupported` (a 403 for a host misconfiguration) is `internal`, like `arc.realtime.unfilterable`. `arc.purge.chunked_required` is `internal` (the adapter lacks `purgeByField`).
  - `idempotency_conflict` / `arc.idempotency_conflict` (a 409 with `Retry-After`: the same key is still running) are `rate_limited`: retry the same request with the same key after `Retry-After`, never a new key.
- Additive; nothing existing changes. **arc-next:** once its `@classytic/repo-core` peer floor includes this release it can add a separate kind helper (for example `getErrorKind(error)`); `isValidationError` and the other existing checks must keep matching their exact codes, because `validation` also covers codes that carry no `fieldErrors` (`arc.bad_request`, `arc.payload_too_large`, `repo.cursor.*`, ...).
- **Migration (replacing a local `errorKind`):** an unknown code returns `undefined`, not `null`; there are nine kinds, so an exhaustive `switch` needs `precondition_failed` and `internal`; the second argument (`status`) classifies codes the table does not know.

### Added - `isCursorExpiredError` (`./sync`)

- Duck-typed `CursorExpiredError` check (`name`, `message`, plus string `cursor` and `horizon`) that survives two repo-core copies in one graph, like `isVersionConflictError`. A feed reader (a replaying SSE hub) treats a match as "resync from the head" and any other `since` failure as an error.

### Docs - the change feed (`./sync`) for realtime replay

- No code change: `ChangeLogStore`, `ChangeEntry`, `ChangesSinceOptions`, `ChangesPage`, `CursorExpiredError` and `MemoryChangeLogStore` were already exported from `./sync`, with `runChangeLogStoreConformance` in `./testing`. README and the skill now document the feed rules for a replaying SSE hub: read options built on the server (a tenant reader fails closed without `tenantId`, which otherwise reads every tenant; `scopes` / `sharedScopes` from server config; platform view gated separately), a gap-free replay-to-live hand-off, at-least-once delivery applied by version, the resync signals (an expired, malformed or ahead-of-head cursor) with the head taken before the snapshot reload, and fixed error bodies that never echo `since` errors.

## [0.36.0] - 2026-10-29

### Changed - `where` on `ClaimTransition` / `ClaimVersionTransition` / `TransitionArgs` is `FilterInput`

- The docs promised Filter IR there; the type said `Record<string, unknown>`, so callers cast. Filter IR is the portable form; a plain record stays kit-native.

### Added - claim-with-IR-guard cases in `runStandardRepoConformance`

- Two rows, an IR `where`: the claim must transition exactly the requested row, only from its source state, and a failing guard writes nothing. mongokit ≤ 3.43.1 let an IR `where` stand in for the whole CAS match — it transitioned whichever row matched the guard first, so a kit that has not shipped that fix fails these two cases. Verified passing on mongokit (with the fix), sqlitekit, pgkit, mysqlkit and prismakit.

### Added - `./testing/idempotency`

- `runIdempotencyStoreConformance` / `idempotencyStoreCases` alone. The `./testing` barrel also loads the fast-check property suites; a store package proving only this contract need not install fast-check.

## [0.35.0] - 2026-10-29

### Added - `RepoCapabilities.caseSensitiveStringOps` and `likeWildcards`

Two optional flags. `caseSensitiveStringOps`: `like` / `startsWith` / `endsWith` / `contains` with `'sensitive'` match exactly (case and accents). `likeWildcards`: arbitrary `like` patterns (unescaped `_`, mid-pattern `%`) work. Absent means supported, so existing kits declare nothing; prismakit declares `false` where Prisma cannot express the match (SQLite, MySQL, SQL Server).

### Added - case-sensitive string ops in the standard conformance suite (`./testing`)

`runStandardRepoConformance` checks `'sensitive'` `startsWith` / `endsWith` / `contains` / `like` (exact case, non-ASCII case, `_` as one multi-byte character, glob/regex metacharacters literal) and that the insensitive default still folds ASCII case. The `'sensitive'` scenarios skip when `caseSensitiveStringOps === false`; the `like('q_')` scenario also skips when `likeWildcards === false`; the insensitive-default scenario always runs. Verified on mongokit, sqlitekit (both drivers), mysqlkit, pgkit and prismakit.

## [0.34.0] - 2026-10-27

### Added - `findAll` sort and limit in the standard conformance suite (`./testing`)

`runStandardRepoConformance` now checks `findAll` with `sort` and `limit`: ascending and descending order over rows inserted out of order, sort applied before limit (`{ sort: { count: -1 }, limit: 1 }` is the max row), a filter combined with sort and limit, a multi-key sort, and the string sort form (`"-count"`, `"category,-count"`). Test-only: no runtime change. Verified passing on mongokit, sqlitekit (better-sqlite3 and sqlite-wasm), pgkit, prismakit and mysqlkit.

## [0.33.0] - 2026-10-27

### Changed - BREAKING: `PurgeStepRepository.countDocuments` renamed to `count` (`./cleanup`)

`definePurgeStep` now counts through `count`, the `StandardRepo` name every kit implements; no kit has a `countDocuments` method. Before, a kit repository passed in (usually via an `as PurgeStepRepository` cast) previewed `estimated: 0` and failed every verify check with "could not verify". A test now checks that a `StandardRepo` is a `PurgeStepRepository` with no adapter. Migration: drop any `countDocuments: (f) => repo.count(f)` shim and pass the kit repository directly; in custom repositories and test stubs, rename `countDocuments` to `count`.

## [0.32.0] - 2026-10-23

### Added - `formatQuery` / `stringifyQuery` (`./query-parser`)

The inverse of `parseUrl`: typed filter terms `{ field, op?, value, flags? }` plus `sort`, `page`, `limit`, `search` become the flat bracket params the parser accepts. Operators come from `URL_OPERATORS`; `between` is sent as `gte` + `lte`; `in`/`nin` take arrays; Dates go as ISO; empty values are no filter; a value the grammar cannot carry (comma in a list value, the text `null`, a repeated field and operator) throws `QueryGrammarError`. Round-trip tests cover every operator. Types: `FilterTerm`, `FilterOperator`, `FormatQueryInput`, `QueryParams`.

### Added - agent skill and `llms.txt`

`skills/repo-core` and `llms.txt` ship in the package, and `npm run check:skills` (part of `prepublishOnly`) verifies that every import, subpath and API name they mention exists in the built package.

### Changed - peer floor to the latest published

`fast-check` `^4.10.2` (optional peer of `./testing`).

## [0.31.1] - 2026-10-13

### Fixed — `fast-check` is an optional peer of `./testing`
`./testing` imports `fast-check` at runtime (`runMergeKeysetConformance`, the pagination and read-model property suites) but 0.31.0 declared it only as a devDependency, so a kit running its conformance suite failed to load with `Cannot find package 'fast-check'`. It is now an optional peer (`^4.7.0`): only a consumer that imports `./testing` installs it; the other entries still carry zero dependencies.

### Changed — dev toolchain
Biome 2.5.15 (config migrated; two test lines tightened for `noUnsafeOptionalChaining`). No runtime change.

## [0.31.0] - 2026-10-11

### Added — `mergeKeysetPages` (`./pagination`) and `runMergeKeysetConformance` (`./testing`)

One keyset page over several sources sharing a total order, with ONE composite cursor (all sources resume from
the merge frontier; bound to source names + scopes + sort; HMAC-signed with `secret`). `CURSOR_ERROR_CODES` (`repo.cursor.invalid`, `repo.cursor.scope_mismatch`, 400) is the ONE vocabulary for every
kit's keyset-cursor refusals, merged or not. It lives in the browser-safe `./errors` catalogue (no `node:` import is
reachable from that entry; pinned by `tests/unit/errors/browser-safe.test.ts`) and is re-exported by `./pagination`. fast-check properties in
the unit suite; the kit-level property is gated by `RepoCapabilities.mergeKeyset`. `ARC_ERROR_CODES` gains
`PAGINATION_INVALID_MODE` (`arc.pagination.invalid_mode`).

### Added — `runReadModelPropertyConformance` (`./testing`, fast-check, gated by `readModel`)

Random increments with random replays equal the source (zero drift); a rebuild keeps zero drift; corrupting one grain
yields exactly one drift row naming it.

### Added — `bulkUpsert` IR (`./repository`)

`StandardRepo.bulkUpsert?(rows, { key, set, inc, setOnInsert, ordered })` returns `{ results: [{ index, key, outcome,
code? }], inserted, updated, unchanged, failed }`; closed `BULK_UPSERT_FAILURE_CODES` / `BULK_UPSERT_ERROR_CODES`;
`bulkUpsertOptionsError`, `summarizeBulkUpsert`. Gated conformance groups `bulkUpsert` and `readModel`
(`RepoCapabilities.bulkUpsert?` / `readModel?`). The data-access suite owns each group's fixture lifecycle once.

### Changed — `before` and `mode` are reserved (`./query-parser`)

`STANDARD_RESERVED_PARAMS` gains `before` and `mode`; `readPageRequest` returns them (`PageRequest.before`,
`.mode`), refusing both cursors at once and any mode other than `offset` / `keyset`. A kit that treated
`?before=` / `?mode=` as filters stops doing so.

### Added — capability-gated data-access conformance (`./testing`)

- **`runDataAccessConformance(harness)`**: behaviour groups a kit opts into through
  `RepoCapabilities`. An undeclared capability is reported as a skipped group whose title names
  it (never a silent pass); a declared capability without its fixture FAILS.
  `dataAccessGroupState` is that decision, unit-tested.
- Groups: **`getByIdsOrdered`** (`getByIds(ids, { preserveOrder: true, chunkSize })` aligned with
  the input, the same answer at any chunk size) and **`scopedJoins`** (a join reads only the
  caller tenant's live rows of the joined collection; an unresolvable join is refused).
- **`runPaginationPropertyConformance(harness)`** (fast-check, gated by
  `RepoCapabilities.paginationProperties`): a full keyset walk equals an in-memory sort (nulls,
  ties); under concurrent inserts / deletes / key moves every untouched row is returned exactly
  once (a moved row may repeat; no keyset scheme can promise more); an offset page never repeats.
  The consumer provides `fast-check` (like `vitest`); it is never bundled.
- **`RepoCapabilities.getByIdsOrdered?` / `scopedJoins?` / `paginationProperties?`** — optional, so kits that do not declare
  them (sqlitekit, pgkit, mysqlkit, prismakit, webdb-kit) keep passing unchanged.

## [0.30.0] - 2026-10-06

### Added — command streams and a shared catalog in `./sync`

- **`CommandStreamStore`**: the server side of a command-sync protocol. It records one verdict per
  sequence number (carrying the command's `fingerprint`) and a per-stream watermark bound to a
  tenant, all in the transaction of the command's effects. `createMemoryCommandStreamStore` is
  the reference implementation; mongokit ships the durable one.
- **Resolutions and aliases** on the same contract:
  - outcome `resolved`;
  - a refused verdict keeps its `body` and `dependsOn`;
  - `resolution` attribution;
  - `record` replaces;
  - `blockedOn(commandId)`;
  - `alias` / `aliasOf`: tenant-scoped, and one local id names one record.
- **`runCommandStreamStoreConformance`** (`./testing`): eight cases. One of them is serialisation:
  twenty concurrent advances of one stream must reach 20.
- **`runChangeLogStoreConformance`** (`./testing`): eleven cases. These include commit order: an
  entry that commits after a reader's checkpoint must still reach that reader.
- **`ChangesSinceOptions.sharedScopes`**: company-wide scopes (a catalog) that every tenant reads,
  whatever tenant their entries carry.

### Removed

- `PushMutation`, `PushVerdict`, `PushVerdictStatus`. Nothing consumed them; command streams
  replace them.

## [0.29.0] - 2026-09-23

### ⚠ Changed — ONE list-query grammar, held to by every parser (`./query-parser`)

The URL grammar is now an explicit contract in repo-core, and arc's `ArcQueryParser` and
mongokit's `QueryParser` read requests through it, so a query means the same thing everywhere.
Before, the three parsers disagreed on 32 of 43 probed query strings. A few disagreements were
security holes (`$where` passing through `parseUrl`, malformed keys dropped), and some silently
returned wrong rows (date ranges compared as strings, `007` read as `7`).

- **`readFilterClauses` / `clausesToFilter`**: keys are `field` or `field[op]` (a dot path).
  Operators are closed: `eq ne gt gte lt lte in nin exists contains startsWith endsWith ieq
  regex`, plus `like` (= `contains`), `between=a,b` and `options` (regex flags). A kit adds its
  own via `extensionOperators`.
  - Text operators match LITERAL text case-insensitively; only `regex` is a pattern, and an unsafe
    one is refused.
  - `ne` / `nin` / `exists` follow the IR: null and missing never match a value.
  - Membership is a union: `status=a&status=b`, repeated `[in]` and `eq`+`in` become one `in`.
  - An empty value is no filter.
- **`coerceQueryValue`** replaces `coerceValue` / `coerceList`. A declared type is exact, and a
  value that doesn't fit is refused. Without one: `null`, `true`/`false`, safe numbers without
  leading zeros (15 chars max for equality, any length for a range bound), and ISO dates for
  range operands only.
- **`readPageRequest` / `readSort` / `readSelect` / `readSearch`**:
  - `limit` and `page` are positive integers; a limit over the cap is clamped.
  - An invalid or disallowed sort/select field is refused, and an over-long search is refused,
    never truncated. Sort/select accept commas or Mongoose's spaces.
- **`QueryGrammarError`** (400, `INVALID_QUERY_INPUT`, `validationErrors[0].path`) carries a
  `kind` of `syntax` | `policy` | `value`, so a lenient parser can relax allowlists without
  tolerating smuggled operators. `onInvalid` is drop mode, and structural refusals reach it too.
- **`parseUrl`** is rebuilt on the grammar: allowlists refuse rather than drop, populate `match`
  is field equality only, and `maxFilterDepth` is removed (the flat grammar has no nesting to
  bound). The default `maxLimit` is 1000, matching arc and mongokit.
- **`filter`** is a reserved param (the envelope).

### Added — `runQueryGrammarConformance` (`./testing`)

A semantic suite: one fixture (nulls, missing fields, codes, dates, `.` and `%` in text) and
every case must select the same rows or be refused with a 400. arc and mongokit run it, mongokit
also against a real MongoDB, and sqlitekit against a real SQLite. A new parser passes by agreeing
on RESULTS. `unsupportedOperators` lets a backend that cannot run an operator (SQLite without
REGEXP) be held to REFUSING it with a 400 instead.

### Fixed — the in-memory matcher disagreed with every kit's compiler

- `matchFilter`: `ne` / `nin` now exclude null and missing (SQL three-valued logic, pinned by
  `runStandardRepoConformance`), and `eq null` matches missing as well as null. Before, an
  in-memory policy check could admit a row the same filter excluded in the database. `in` with a
  `null` member likewise matches a missing field (IS NULL), as Mongo and SQL do.
- `matchFilter`'s LIKE now honours the `\` escape every kit uses, so `contains('note', '50%')`
  matches the literal `%`. `escapeLikePattern` escapes `\` itself.
- `policyRecordToFilter` keeps the Mongo record dialect's own meaning: `$ne: v` becomes
  `not(eq)` (a missing field matches, as in Mongo). A `$nin` listing `null` becomes the strict
  IR `nin`, which compiles back to a single `$nin`.

### Added — the wire error-code catalog (`./errors`)

`ARC_ERROR_CODES` and `ARC_REASON_CODES` join `ERROR_CODES` in `src/errors/codes.ts`: every code
arc puts on `ErrorContract.code`, owned by the contract package so a client SDK reads the wire
vocabulary without depending on the server. Arc emits from these constants and its test suite
fails on an uncatalogued `arc.*` literal. `DUPLICATE_KEY_DETAIL_CODE` names the `details[].code`
`toErrorContract` already emitted. `ERROR_CODES` moved out of `types.ts` (same export path).

### Added — `assessRegex` / `escapeRegex` (`./query-parser`): the one ReDoS analyser

Structural, not a regex over the regex: the pattern is walked with a group stack, so a repeated
group containing a VARIABLE repetition or an alternation — `(a+)+`, `(a*)*`, `(.*)*`, `(a|aa)+` —
is refused however it is spelled, as are backreferences, more than 20 unbounded quantifiers, a
complexity budget (more than 8 groups, more than 10 alternations, quantifiers × groups over 40)
and invalid syntax. `(a{2})+` is allowed (a fixed count is unambiguous). `parseUrl` drops an
unsafe `regex` leaf; mongokit's and arc's parsers now use it instead of their own heuristics,
which both missed `(a*)*`.

### Fixed — invalidation could be undone by timing

- `createTtlMemo`: a load in flight when `invalidate()` ran wrote its superseded result back, and a
  `get` after the invalidation could join that stale load. Slots now carry a generation, so an old
  load writes where nothing reads.
- `addToSet` kept a set's CREATION expiry (`NX`), so a tag index could expire while newer tagged
  entries lived on and tag invalidation missed them. The contract is now `GT` — extend, never
  shorten (Redis ≥ 7: `EXPIRE key ttl GT`) — and the GET/SET fallback refreshes a re-cached
  entry's index too.

Pinned in `tests/unit/cache/invalidation-races.test.ts`.

### ⚠ Fixed — `stableStringify` / `contentHash` collided on dates and regexes

Every `Date` serialised as `{}` (it has no enumerable keys), so two payloads differing only by a
date had the SAME `contentHash` — contradicting its own contract — and every `RegExp` collided the
same way in cache keys. It now has wire semantics: `toJSON` applied (a `Date` is its ISO string, an
ObjectId its hex), `undefined` absent, a `RegExp` as `{"$regex","$options"}`, and keys ordered by
code unit instead of `localeCompare`. `fingerprintRequest` already normalised its input and is
unchanged. Digests of values holding dates, regexes or ObjectIds change once.

### Fixed — single-flight could hand one scope's result to another

`CacheEngine`'s in-flight map was keyed by cache-key alone while the STORE was resolved per scope
(`adapter: () => requestScopedCache()`), so two concurrent reads of one key in different scopes
coalesced and the second received the first's result. In-flight fetches are now partitioned by
the resolved adapter, and a read with no store in scope (or bypassed) never joins another
caller's fetch. Dedup within one scope is unchanged. Pinned in
`tests/unit/cache/single-flight-scope.test.ts`.

### Added — `@classytic/repo-core/idempotency`: run a command at most once per key

The one claim contract for every layer, beside `./lock` for the same reason: the store
contract is driver-free and every kit already depends on this package. Kernels, spine modules,
arc and hosts had kept at least four claims tables, each re-deriving the decision.

- `runIdempotent({ store, identity, requestFingerprint, execute, … })` — claim → execute →
  complete. Outcomes `executed | replayed | in_flight | exhausted`; the same key with a
  different body throws `FINGERPRINT_MISMATCH`; a terminal failure replays as
  `IdempotentReplayError`. `execute` gets `{ progress, context, checkpoint }` — recovery points
  a takeover resumes from; `checkpoint(progress, { session })` commits one inside the side
  effect's own transaction. `classifyFailure` → `terminal | transient | ambiguous` (ambiguous
  keeps the claim and lapses its lease now). `maxAttempts` → `exhausted`. `storeOptions.session`
  joins the caller's transaction.
- `IdempotencyClaimStore` — `get`, `insert` (iff absent), `swap` / `release` (iff the in-flight
  lease matches), `listLapsed` (for sweeps). `createMemoryIdempotencyStore()` is the reference.
- `runIdempotencyStoreConformance` / `idempotencyStoreCases` (`./testing`) — every kit's store
  runs it; its concurrency cases reject a read-then-write store.
- `decideClaim`, `identityKey` (code-point ordered — never locale-sensitive), `fingerprintRequest`
  (`contentHash` of the wire form; `undefined` dropped, `toJSON` honoured, refuses past 100 levels
  with `UNFINGERPRINTABLE`).

### Added — `KeysetPaginationResultCore.end`

The cursor at a page's LAST row, minted whether or not more rows exist. Feed it back as
`after` to resume later: a change feed that walked to its end (`next: null`) continues from
`end` and reads only what changed since, instead of re-reading everything. Optional —
absent means the kit does not mint it.

### Fixed — `fieldRules` value constraints on ARRAY fields

`mergeFieldRuleConstraints` wrote `enum`, `pattern`, `minLength`, `maxLength`,
`min` and `max` onto the property regardless of its type. On an array property
that is wrong in two directions, and neither one throws:

- **`enum` refused every write.** It compares the WHOLE array to each member, and
  a list of strings never equals a string. A body that omitted the field was
  refused too, with an error naming a field the caller never sent. This made an
  admin settings screen unable to save a single row.
- **`pattern` / `minLength` / `maxLength` / `min` / `max` validated nothing.**
  They are string and number keywords, and JSON Schema ignores them on an array —
  so a rule read as enforced while checking nothing. A typed-in email address was
  never validated at the API.

Value constraints now land on the ELEMENT schema of an array (every position of a
tuple `items`, every array branch of an `anyOf`), and an array with no `items`
gets one so the constraint is never dropped. `description` and `nullable` still
describe the field itself: a nullable array may be `null`, its elements may not.

`min` / `max` bound each element's VALUE, not the item count — one meaning per
keyword, rather than one that depends on a type the author never wrote.

**Behaviour change for every kit** (mongokit, sqlitekit, pgkit, mysqlkit): array
fields carrying a `pattern`/`minLength`/`maxLength`/`min`/`max` rule are now
actually enforced, so a write that previously slipped through may be refused.
That write was always invalid by the rule's own definition.

This function had no tests. It now has 16, compiled against a validator rather
than compared as shapes — a schema can look right and still accept what it
exists to refuse.

## [0.28.0] - 2026-09-14

### Changed — BREAKING: `RetryPolicy.shouldRetry` no longer defaults to retrying everything

`shouldRetry` defaulted to `() => true`, with a comment conceding it was unsafe
and asking callers to pass their own. That is a documented hazard, not a fence:
a policy added for network blips also re-ran the write on a duplicate key, a
validation failure and a permission denial — three times, with backoff. Against
a slow-but-succeeding server and a non-idempotent write, that is a double write.

The default is now **`isTransientError`** (exported from `./repository`): retry
a failure that MAY not have happened — failover, write conflict, lock timeout,
socket error — never one the server answered deterministically. A 4xx-shaped
`statusCode` is treated as final, since `HttpError` carries one and every kit
maps validation and permission failures onto it.

**Migration:** a caller relying on retry-everything passes `shouldRetry: () => true`
explicitly. The point is that it is now a decision rather than an inheritance.
Tests exercising retry MECHANICS should pass a predicate too, so they stop
depending on how a generic `Error` happens to be classified.

### Added

- **`resumeToken` on `ChangeEvent`, `startAfter` on `WatchOptions`.** `watch()`
  already accepted a resume token but a consumer had no way to obtain one, so
  the documented at-least-once-across-restarts contract was unfulfillable.
  Persist the last event's `resumeToken` and hand it back as `resumeAfter` (or
  `startAfter`, which also resumes past an invalidate event) to continue from
  that point. Additive — a kit whose feed is not resumable leaves the field
  absent.

- **`AggRequest.countDistinctStrategy`** — `'accumulator'` (default) or
  `'grouped'`. The default holds every distinct value of a group in that
  group's accumulator, so memory grows with the data and MongoDB caps it at
  100MB; `'grouped'` pre-groups by the distinct field so each value becomes a
  row instead, and nothing accumulates. Results are identical — including that
  a missing field is not a distinct value while an explicit `null` is. Kits
  refuse the measure combinations they cannot recombine (`avg`, `percentile`,
  `stddev`, a second `countDistinct`) rather than approximating them.

- **`prev` / `hasPrev` on `KeysetPaginationResultCore`** — the backward half of
  cursor pagination, for kits that implement a `before` cursor (mongokit does,
  >= 3.39.0). Both are OPTIONAL, so a kit that only pages forward is unchanged.

  `prev === undefined` means *"this kit does not answer the question"*, NOT
  *"there is no previous page"*. A UI must read `hasPrev` to decide whether to
  offer the control and treat absent as unknown — reading `undefined` as `false`
  hides a control that should be there.

### Changed

- **`validateKeysetSort` accepts mixed sort directions.** `{ priority: 1,
  createdAt: -1 }` — the ESR-shaped compound index — used to throw. The keyset
  predicate is a tuple comparison whose operator is chosen per position, so the
  directions never needed to agree; rejecting them pushed callers onto offset
  `skip(n)`, the cost keyset exists to avoid. `_id` now keeps the direction the
  caller gave it, and still follows the primary field when absent.

  **A kit's filter builder must read the direction PER FIELD** to consume this
  safely. mongokit's `buildKeysetFilter` does (>= 3.39.0). A kit that derives
  one operator from the primary field will now silently mis-paginate a
  mixed-direction sort instead of being protected by the throw — audit yours
  before upgrading.

### Fixed

- **A cached `getAll` page was served to a caller that asked for a different
  count strategy.** `countStrategy` / `countLimit` were missing from
  `DEFAULT_SHAPE_KEYS_BY_OP.getAll`, so every strategy shared one cache key —
  and the strategies disagree about `total` BY DESIGN: `'none'` reports `0`,
  `'capped'` reports a flagged ceiling, `'exact'` reports the truth. A list
  asking for an exact count could therefore render `0 results` over a full page
  of rows, with nothing reporting an error. Both keys are now on the allowlist.

  `mode` remains off it deliberately — it selects which ENVELOPE comes back, and
  offset vs keyset are already separated by `page` vs `after`.

  **On deploy this invalidates existing `getAll` cache entries once** (the key
  shape changed); the next read repopulates them.

  Pinned by mongokit's `plugin-composition-security.test.ts`, whose
  `countStrategy` case had been `it.skip`ped with a comment documenting the hole
  rather than closing it.

## [0.27.1] - 2026-09-11

### Fixed

- **A failed single-flight fetch with no concurrent waiter raised an
  `unhandledRejection`** — in addition to the error the caller had already
  caught. `claimPending` creates a deferred for waiters that may never arrive;
  rejecting it for nobody made a working `try/catch` a process crash under
  `--unhandled-rejections=strict`. Reached from `CacheEngine.prefetch`, so from
  every `createTtlMemo` consumer, and from the plugin read path. The deferred is
  now marked observed at creation; a waiter that does exist still receives the
  rejection. `tests/unit/cache/single-flight-unobserved-rejection.test.ts` pins
  the single-caller case the existing two-caller test could never reach.

## [0.27.0] - 2026-09-09

### Added

- **`createTtlMemo(load, { ttlMs, keyOf?, maxEntries? })`** on `./cache` — the
  one way to memoise a keyed async load for a while. It is `CacheEngine.prefetch`
  over the memory adapter, so concurrent misses for one key share ONE load, a
  thrown load caches nothing, and a `null` result is an answer.

  Four packages had each hand-rolled `Map<key, { at, value }>` with a TTL, and
  every one wrote its entry AFTER the await. Under parallel event dispatch N
  callers reach the await together, all miss, and the cache only ever helps the
  caller after them — a 30 s TTL that measured nine reads of one row per event.
  `tests/unit/cache/ttl-memo.test.ts` pins single flight, expiry, invalidation,
  `ttlMs: 0` = off, and refuses an object key without `keyOf` (an
  identity-compared key never hits and reads as a caching bug).

## [0.26.1] - 2026-09-08

### Fixed

- **`vitest` is no longer declared as a peer dependency.** It was
  `peerDependencies: { vitest: "^3.0.0 || ^4.0.0" }` with
  `peerDependenciesMeta.optional: true` — and that combination does not do what
  it looks like. `optional: true` only silences the *missing* case; npm still
  hard-fails `ERESOLVE` on a version **mismatch**. So every consumer on a newer
  vitest could not install repo-core at all, even though nothing they imported
  touched it.

  Measured: `@classytic/arc` could not move to vitest 5 — `npm install` failed
  with `Conflicting peer dependency: vitest@5.0.0`, sourced to this package.
  Widening the range to `|| ^5.0.0` would only have moved the wall to vitest 6.

  `vitest` is the CONSUMER's test runner. Anyone importing
  `@classytic/repo-core/testing` is by definition already inside a vitest suite
  that provides it, so the import resolves from their install; anyone who does
  not import it should never have been constrained. It stays in
  `devDependencies` for this package's own suite, and `tsdown`'s `neverBundle`
  now lists `vitest` so the bundler keeps the import external instead of
  inlining a dev-only dependency into shipped output.

  Any vitest exposing the standard `describe` / `it` / `expect` / `beforeEach` /
  `afterEach` API works with the `/testing` conformance suites.

## [0.26.0] - 2026-09-02

### Added

- **`@classytic/repo-core/loader` — `createBatchLoader`.** Read-side counterpart
  of a kit's `bulkWrite`: keys issued anywhere in one tick coalesce into a single
  `batch()` call, so a per-item read in a loop costs one round trip instead of N.
  Create one per operation — it caches, so its lifetime is a correctness
  property and the caller owns it.

  Refuses rather than guesses, in three places that otherwise return a plausible
  wrong answer with nothing reported:
  - a `batch()` result whose length differs from the keys (a short array shifts
    every later value onto the wrong key, and each value is individually valid);
  - an object key with no `keyOf` (`String({})` is `[object Object]` for every
    object, so the default would merge unrelated keys AND report the collisions
    as cache hits);
  - a non-integer or `< 1` `maxBatchSize` (`Math.max(1, NaN)` is `NaN`, and a
    `NaN` stride abandons every waiter with no error) — same validation
    `repository/purge.ts` already applies to this parameter.

  Known limits: chunks beyond `maxBatchSize` run concurrently with no cap, and a
  sequential `for … await loader.load(x)` loop batches nothing by construction
  (each `await` closes the microtask window). Use `loadMany` or `Promise.all`,
  and read `stats.batches` to confirm the round-trip count you expected.

## [0.25.0] - 2026-08-24

### Added

- **`CacheAdapterResolver = () => CacheAdapter | undefined`** — a function consulted per call that returns the store for the current scope, or `undefined` for "no cache right now". `undefined` is inert — identical to `enabled: false` — and never falls back to a shared store, because that fallback is the cross-scope leak the scoping exists to prevent.
- **`CacheAdapterSource = CacheAdapter | CacheAdapterResolver`** — `CacheEngine` and `cachePlugin` now accept either a fixed process-lifetime adapter (unchanged behaviour) or a resolver. A bare adapter is sugar for `() => adapter`; normalised at construction so every call site is on one path.
- **`CacheAdapterResolver` and `CacheAdapterSource` exported from `@classytic/repo-core/cache`** and re-exported from the plugin index.

## [0.24.0] - 2026-08-17

Version bump only — republished 0.23.1's contents under a minor so consumers pinning `>=0.24.0` get the tenant guard by a floor rather than a patch. No source changes over 0.23.1.

## [0.23.1] - 2026-08-17

### Added — `assertNoLegacyTenantKeys(config, pkg, extra?)` (`/tenant`)

Refuses a config still carrying a pre-consolidation tenant key (`multiTenant`, plus any package-specific retirees passed via `extra`) instead of ignoring it.

The rename onto `TenantConfig` under `tenant` is trivial; the failure mode when a CALLER misses it is not. Every kernel resolver reads `resolveTenantConfig(config.tenant ?? false)`, so an absent `tenant` resolves to `strategy: 'none'` — no tenant field, no tenant filter, every read spanning ALL tenants, no error, and figures that look plausible. A host that asked for tenancy silently gets none.

The guard lives beside the resolver every one of those packages already calls, rather than being hand-rolled nine times — nine chances to forget, and the one that forgets ships the leak. Additive and non-breaking: nothing calls it until a package renames.

## [0.23.0] - 2026-08-13

### Added — transactional-core contracts (Phase 1a + 1d) + fencing (Phase 2, first slice)

- **Concurrency-conflict taxonomy** (`/errors`): `IsTransientConflictFn` + `neverTransient` default + `conservativeMongoIsTransientConflict` — same ownership rule as `isDuplicateKeyError` (the kit knows its driver; repositories expose `isTransientConflictError`). The default is NO retry: re-running side effects on an unclassified failure is the unsafe direction.
- **`VersionConflictError`** (`/errors`) + `isVersionConflictError` (survives duplicated copies): the optimistic-CAS violation, 409-shaped, distinct from not-found by contract — a stale version THROWS, never returns `null`, because collapsing the two invites a blind retry that clobbers the concurrent write.
- **`WriteOptions.ifVersion`** + `RepoCapabilities.optimisticConcurrency`: CAS write contract — apply only at the expected version, increment on success, throw on the option when the capability is absent (a silently dropped guard is the defect, not a degraded mode).
- **`retryingTransaction(repo, fn, opts)`** (`/repository`): the transactional retry envelope — `withTransaction` re-run on TRANSIENT conflicts only, bounded attempts, full-jitter backoff, abort-aware, classification from the kit predicate. Refuses (throws) a repository without `withTransaction` — no silent degrade. Contains no backoff math of its own: rides `withRetry`.
- **`withRetry` gains `maxDelayMs` + `jitter` + an abortable sleep** — an aborted caller no longer waits out its backoff (mutation-proven: a plain `setTimeout` there times the pinning test out). Defaults unchanged.
- **`TransactionHandle`**: `withTransaction`'s callback gains a second argument `{ session? }` — the raw driver handle, so work OUTSIDE the repository (the outbox writer, canonically) can join the same transaction. Kits MUST pass a handle object (possibly empty, for connection-bound backends); a conformance case pins the argument's presence. `retryingTransaction` forwards it structurally.
- **`LockAdapter.tryAcquireFenced?`** (additive): a successful acquire returns a MONOTONIC token minted by the STORE — a process cannot fence itself. Token increments per ownership CHANGE (extension keeps it; epochs, not heartbeats), so a downstream store can reject a stale ex-holder after lease loss — the overlap serialized renewal narrows but cannot close. `LockState.token`; memory adapter implements it (monotonic for the adapter lifetime — the honest memory limit, documented). Boolean `tryAcquire` unchanged.
- **`RepoCapabilities.transactionRetry: 'managed' | 'caller'`** — WHO owns retry of a conflict-aborted transaction. `retryingTransaction` used to wrap EVERY kit in its own 5-attempt loop, including MongoDB's convenient transaction API, which already re-runs the callback internally on `TransientTransactionError` / `UnknownTransactionCommitResult` for up to 120s. Two stacked policies: the callback's execution count stopped being bounded by `maxAttempts`, `onRetry` reported a fraction of real attempts, every outer attempt opened a NEW session, and misplaced side effects repeated unpredictably. Retry ownership is now DECLARED — `'managed'` is invoked exactly once, `'caller'` gets the envelope's loop. **Absent means `'managed'`**: a missing retry surfaces a conflict as a 409, a nested one re-runs side effects without bound, so silence must mean "don't" (same posture as `neverTransient`). `retryOwner` overrides for repositories that cannot declare.
- **`retryingTransaction` is capability-aware** — a repository that publishes a descriptor is held to it (`transactions !== true` → throw, which `'unknown'` reports, failing closed). Method presence was never the test: kits expose `withTransaction` unconditionally and fail at BEGIN.
- **`asReadOnlyRepo(repo, { reason })` + `RepoCapabilities.readOnly`** (`/repository`) — seal a repository whose rows another writer owns (Better Auth's identity collections, a SQL view, a read replica). Writes throw `ReadOnlyRepositoryError` (synchronously, so a forgotten `await` still crashes); reads pass through. A Proxy rather than a wrapper so a kit method this module has never heard of is sealed BY DEFAULT instead of leaking. `readOnly` lets a host refuse write ROUTES at boot rather than surfacing the wall on the first request.
- **`TransactionHandle` is exported from `/repository`** — it was defined in `types.ts` but never re-exported, so consumers restated it structurally as `{ session?: unknown }` and would silently miss any field added to the contract.
- **Conformance: capability-vs-behaviour assertions** — a transactional repo must declare `transactionRetry`, and `nestedTransactions` must match what a nested `withTransaction` call ACTUALLY does. Both were wrong in a shipped kit: mongokit declared `nestedTransactions: true` while its tx-bound proxy threw on the very same call.
- **Conformance: `ifVersion CAS` block** (gated on `optimisticConcurrency`): matching version applies + increments, stale version throws `VersionConflictError` and the losing write does not apply, not-found stays `null`. New optional harness fields `versionField` / `missingId`.

## [0.22.0] - 2026-08-12

### Added — `pages: 0` conformance tests for empty results

- `runStandardRepoConformance` now asserts `pages: 0` for empty offset envelopes (both the primary `getAll` path and the `aggregatePaginate` path). The field had no assertion anywhere in the suite; two kit paths diverged silently: the primary offset path computed `ceil(0/limit) = 0` while aggregate and lookup paths used `Math.max(1, ceil(...)) = 1`. The contract is `0` — zero rows fill zero pages — and it is what every kit's primary path already returned. The missing assertion let the drift reach a consumer as golden-fixture breakage when a `lookups` join rerouted a list read onto the divergent path.

## [0.21.0] - 2026-08-10

### Added — LRU-bounded `createMemoryCacheAdapter`

- `createMemoryCacheAdapter(options?)` now accepts `MemoryCacheAdapterOptions` with a `maxEntries` cap (default `10,000`). Past the cap the least-recently-used entry is evicted — read promotion (delete + re-insert) keeps the map ordered by recency so eviction is O(1). A TTL alone does not bound the map: entries only expire when read, so a high-cardinality keyspace (per-tenant, per-commit, per-filter keys) grows monotonically until the process dies. Eviction is always safe for a cache, so the bound is on by default. Set `maxEntries: 0` to restore the previous unbounded behaviour.
- `MemoryCacheAdapterOptions` exported from `@classytic/repo-core/cache`.

### Added — timezone-aware date buckets (`AggDateBucket.timezone`)

- `AggDateBucket.timezone` — IANA zone the bucket boundaries are drawn in; absent means UTC. A UTC day is not a business day in any non-UTC deployment: rows from 18:00 to midnight local fall in the previous UTC day, silently reporting the wrong period in daily/monthly rollups.
- `AggregateOpsSupport.dateBucketTimezone` capability flag — a kit that cannot draw DST-correct boundaries (e.g. SQLite, no tz database) MUST declare `dateBucketTimezone: false` and throw when the field is set rather than silently bucketing in UTC. Mongokit (`$dateTrunc` / `$dateToString` both accept `timezone`) declares `true`.

## [0.20.0] - 2026-08-04

### Added

- **`ResolveBetterAuthCollectionsOptions.exclude`** — canonical collection names
  to omit from `resolveBetterAuthCollections()` output. Applied before
  `modelOverrides` / `usePlural` so a caller names the canonical collection
  (`'user'`) and never has to predict the final model name. Solves the collision
  when a host registers stub models for BA collections it merely references and a
  full `createBetterAuthOverlay` for the one it exposes CRUD on — both for the
  same collection would cause mongoose to lock the schema on first `model()`,
  silently dropping `additionalFields` and causing the overlay to refuse.

## [0.19.0] - 2026-07-29

### Added — `coerceFilterDates` + ISO date helpers (`./filter`)

- **`coerceFilterDates(filter)`** — walks a record-shape filter (Mongo-dialect or bare bracket-op syntax) and coerces ISO-8601 strings on range operators (`gt`/`gte`/`lt`/`lte` and `$`-prefixed equivalents) to `Date`, recursing through `$and`/`$or`/`$nor`/`$not` logical wrappers. Returns a new object; the input is never mutated. Equality operators are deliberately excluded — a string that happens to look like a date is far more likely a string id than a date equality predicate. Fixes silent empty results on aggregation `$match` stages: MongoDB `$match` (unlike `find`) performs no schema casting, so a string compared to a Date column matches nothing.
- **`tryCoerceIsoDate(value)`** — coerces one unknown value to a `Date` when it is an unambiguous ISO-8601 string; returns anything else untouched. Safe to apply unconditionally.
- **`ISO_DATE_PATTERN`** — the single regex source of truth for tight ISO-8601 detection (date-only through millisecond precision + optional timezone). `query-parser/coerce.ts` now imports this instead of keeping a duplicate pattern — one definition means the URL boundary and the compile boundary can never disagree on what "looks like a date".

All three are exported from `@classytic/repo-core/filter`. Purely additive.

## [0.18.0] - 2026-07-27

### Added — `definePurgeStep` builder (`./cleanup`) and `resolveTenantField` (`./tenant`)

#### `./cleanup` — `definePurgeStep`

- **`definePurgeStep(repository, spec)`** — standard builder for the most common
  `CleanupStep` shape: a chunked `purgeByField` over a single scope value.
  Nearly every provider step in a domain kernel is this pattern; the builder owns
  the invariant core so callers only declare what differs:
  - **fail-closed scoping** — missing scope value or unavailable repository is a
    `BLOCKER` (not a silent no-op and never an unscoped purge that would hit every
    tenant); blocked by `SCOPE_REQUIRED:<param>` / `REPOSITORY_UNAVAILABLE:<id>`.
  - **cancellation** — `throwIfCancelled` is called before work starts and the
    `signal` is threaded to the kit so a cancel lands between committed chunks.
  - **honest failure** — a failing purge returns `ok: false` so the recipe composer
    stops (retention §8); thrown errors are caught and reported, never swallowed.
  - **verification** — absence is re-queried after the run via `countDocuments`
    (`spec.verifyFilter` for steps whose match filter differs from the absence proof).
- **`PurgeStepSpec`** — declaration object: `id`, `resource`, `parameter`, `field`,
  `strategy`, optional `retained`, `warnings`, `batchSize`, `guard(scope, ctx)`,
  `verifyFilter(scope)`, `verifyName`.
- **`PurgeStepRepository`** — structural subset of `StandardRepo` satisfied by any
  kit repository that implements `purgeByField` + `countDocuments`.
- **`SCOPE_REQUIRED`** / **`REPOSITORY_UNAVAILABLE`** — blocker-code prefix constants.

#### `./tenant` — `resolveTenantField`

- **`resolveTenantField(config?)`** — returns the single `tenantField` string a
  resource layer needs for `defineResource({ tenantField })`, or `false` when the
  config disables tenant scoping (`false` / `{ enabled: false }` / `{ strategy: 'none' }`).
  Four spine modules hand-rolled equivalent logic independently, each re-deriving
  `'organizationId'` as the default; one copy omitted the disable branch, making
  that package silently un-configurable. This function is the single definition.

Both additions are purely additive — no breaking changes.

## [0.17.0] - 2026-07-25

### Added — `./cleanup`: framework-free cleanup provider step contract

- **`@classytic/repo-core/cleanup`** — new subpath (pure types, no runtime).
  Domain kernels (`@classytic/flow`, `@classytic/order`, `@classytic/facts`,
  `@classytic/ledger`, …) export `CleanupStep[]` for the data they own; a host
  framework (`@classytic/arc/cleanup`) folds them into a Cleanup Center recipe.
  The contract lives in repo-core so kernels stay framework-free: kernels already
  depend on repo-core (the chunked-purge mechanics) and MUST NOT depend on arc.
- **`CleanupStep`** — the core provider interface: `id`, `resource`, `destructive`,
  optional `rebuildActions`; and three lifecycle methods: `estimate(ctx)` (preview
  without mutating), `execute(ctx)` (chunked, idempotent, cancellation-aware),
  and optional `verify(ctx)` (post-checks — a delete count alone is never success).
- **Supporting types**: `CleanupStepContext` (injected `now`, `signal`, `ambient`,
  `parameters`, `logger`), `CleanupStepExecuteContext` (adds `onProgress` +
  `throwIfCancelled`), `CleanupStepEstimate` (row count, `retained`, `blockers`,
  `warnings`), `CleanupStepOutcome` (`processed`, `ok`, `error`, `cursor`),
  `CleanupStepCheck` (`name`, `ok`, `detail`), `CleanupStepProgress`, `CleanupStepLogger`.

Purely additive — zero runtime code, type-only subpath export.

## [0.16.0] - 2026-07-24

### Added — `runPurgeConformance`: cross-kit chunked-purge contract suite

- **`runPurgeConformance(harness)`** (from `@classytic/repo-core/testing`) —
  proves a kit's purge port makes **stable progress for every strategy** when
  the match set exceeds `batchSize`. Every scenario seeds more rows than one
  batch; a chunk budget converts a non-progressing port's infinite loop into a
  crisp assertion failure. Scenarios: hard drain, soft multi-batch WITHOUT
  caller-supplied exclusion predicates, anonymize static + function-form,
  exact-batch boundary, skip, empty scope, abort-between-chunks.
- **`PurgePort` progression contract (documented, mandatory)** — successive
  `purgeChunk` calls MUST advance through the match set for every strategy via
  stable keyset progression (`pk > lastSeen`, advanced only after the chunk's
  write succeeds). Re-running the bare predicate only self-advances for
  `hard`; `soft`/`anonymize` re-select the same first chunk forever. Offsets
  are explicitly ruled out. A port instance is single-run state.

### Fixed

- `purgeByField` docstring no longer claims soft/anonymized rows "simply don't
  match the next pass" — they generally DO still match; idempotency holds by
  outcome convergence, and within-run progression is the port's keyset
  responsibility.

## [0.15.0] - 2026-07-24

### Added — `purgeByFilter`: range/filter-scoped purge + anonymize

- **`StandardRepo.purgeByFilter?(filter, strategy, options)`** — the
  range/filter-scoped sibling of `purgeByField`. Where `purgeByField` matches
  a single `field = value` equality, this optional method takes the full
  portable `FilterInput` (Filter IR or a plain kit-native record) and runs any
  `TenantPurgeStrategy` (`hard` / `soft` / `anonymize` / `skip`) over the
  matched slice. THE compliance primitive for "purge/anonymize a dimension
  across a RANGE while RETAINING measures" — redact a PII column across a
  `civilDate` window, hard-delete rows past a retention cutoff, soft-delete a
  compound cohort. Returns the same `TenantPurgeResult` envelope; chunking,
  index requirement, idempotency, plugin composition, and narrowed-write
  re-assertion are identical to `purgeByField`. Gate on the new
  `capabilities.purgeByFilter`.
- **`RepoCapabilities.purgeByFilter?: boolean`** — feature-detection flag,
  mirroring `purgeByField`.
- **`PurgePort` doc** clarifies the two bound-predicate forms (equality-bound
  vs filter-bound) both satisfy the single port interface, so `runChunkedPurge`
  drives both unchanged.

Strictly additive: `purgeByField`, `TenantPurgeStrategy`, and `runChunkedPurge`
are unchanged; both new members are optional.

## [0.14.0] - 2026-07-16

### Added — canonical `matchesRecordFilter` (the `DataAdapter.matchesFilter` home)

- **`matchesRecordFilter(item, record)`** + **`policyRecordToFilter(record)`**
  (`@classytic/repo-core/filter`) — THE single, shared implementation of the
  `DataAdapter.matchesFilter` seam. Evaluates arc's Mongo-record `_policyFilters`
  (`{ ownerId }`, `{ organizationId }`, `{ $or: [{ ownerId }, { _id: { $in } }] }`)
  against an already-fetched document IN PROCESS, by converting to the portable
  `Filter` IR and delegating to `matchFilter` — the SAME IR kits compile to
  SQL/Mongo, so in-memory and DB enforcement agree by construction. Every kit's
  adapter now delegates here; **no per-kit matcher, one contract, one IR.**
  Operator scope: `$or`/`$and`/`$nor`/`$not`, `$eq`/`$ne`/`$gt`/`$gte`/`$lt`/`$lte`,
  `$in`/`$nin`, `$exists`, implicit-eq; fails LOUD on anything else. (Distinct from
  `recordToFilter`, the bare-operator query normalizer that does not accept
  `$`-prefixed or logical operators.)
- **`matchFilter` is now fully array + id + date aware** (additive superset;
  primitive/Date-vs-Date behavior unchanged — strict cases still short-circuit):
  - **id coercion** — an id-like object with a meaningful `toString` (Mongo
    `ObjectId`, `Buffer`, `Decimal128`) matches its string form, so one shared
    matcher serves Mongo (`ObjectId` `_id`) and SQL (primitive ids) alike.
  - **array semantics** — dot-paths fan out over subdocument arrays
    (`items.sku` on `[{sku},{sku}]`), and a scalar condition on a leaf array
    field matches when ANY element satisfies it (`{ tags: 'x' }`,
    `{ scores: { $gt: 5 } }`, regex on array elements). All array unwrapping is
    concentrated in one helper; the comparators stay pure scalar.
  - **Date⇄ISO-string range** — `compare` coerces the string side to a date
    instant when the other side is a genuine `Date` (mirrors `equals`), and
    never claims ordering across a number/string type boundary (fails closed
    instead of matching spuriously).
  - **prototype-pollution-safe reads** — path resolution uses `Object.hasOwn`,
    so a crafted `{ '__proto__.x': … }` / `{ constructor.name: … }` filter can
    never traverse the prototype chain.
- **Ability parity across kits**: mongokit's earlier standalone matcher
  (subdocument-array fan-out, array-contains, `$regex`, ObjectId coercion) is now
  fully covered by the shared engine — nothing was lost in consolidation.
- **MongoDB-parity hardening** (validated against the MongoDB manual + sift.js +
  mingo — the two industry-standard in-memory matchers). The authorization-critical
  rule "an absent field participates in comparisons as null/undefined" is now
  fully honored:
  - `{ field: null }`, `$ne`, `$nin`, and a `null` MEMBER of `$in`/`$nin` all
    match a MISSING field (a policy filter `{ status: { $ne: 'archived' } }`
    correctly returns docs that lack the field, exactly as MongoDB does — the top
    silent-authorization-divergence trap). `$ne: null` remains the exception
    (requires present + non-null).
  - `$in` accepts RegExp-literal members (`{ name: { $in: [/^a/] } }`).
  - Comparison ops are type-bracketed (no cross-type ordering; `$gt: null` matches
    nothing); NaN equals NaN for `$eq` (via `Object.is`, not `===`).
  - Numeric dot-path segments resolve as positional array indices (`items.0.sku`).
  - Documented DELIBERATE divergences: `$exists` = present-and-non-null (matches
    the IR `exists` op + SQL `IS NOT NULL` + sift; Mongo/mingo count present-null
    as existing); `Date`⇄ISO-string range leniency; array-literal operands are
    element-matched not exact-matched.
- New: 41-case matcher suite incl. the 11 researched MongoDB gotchas + adversarial
  (prototype pollution, NaN/Infinity, boolean/zero/empty-string, empty
  `$in`/`$or`/`$and`/`$nor`, fail-loud on unsupported operators) + a 100k-doc
  performance smoke (linear, cached regex).
- **Security hardening** (from a review against sift.js/mingo CVEs + the OWASP
  NoSQL-injection / ReDoS / prototype-pollution literature):
  - **Prototype-key denylist** on path segments — `__proto__` / `constructor` /
    `prototype` resolve to nothing (fail-closed), string-normalized (the
    object-path CVE-2021-23434 lesson: an array-typed segment bypassed a `===`
    check). Closes the "match an inherited member → wrong auth answer" case and
    the `JSON.parse('{"__proto__":…}')` own-property vector, on top of the
    already-`Object.hasOwn` reads.
  - **`$regex` input-length cap** (64 KiB) — ReDoS is `pattern × input`; a field
    value longer than the cap is treated as no-match (fail-closed) so one slow
    match can't stall the event loop and amplify across a realtime fan-out
    (matcher runs once per subscriber per record). Pattern-side ReDoS is a
    non-issue for framework-supplied (trusted) patterns.
  - Reaffirmed **fail-closed** posture: comparisons never coerce across a
    number/string type boundary (return no-match rather than JS-coerced nonsense
    — the classic over-visibility leak), and unsupported operators throw.

## [0.13.0] - 2026-07-15

### Added — `StandardRepo.applyTransition?()` contract (state-machine CAS with history)

- **`TransitionMachine`** — the canonical structural contract for the state
  machine (`{ name, assertTransition }`). Primitives'
  `defineStateMachine()` output and mongokit's local `TransitionMachine`
  are structurally identical by design; nobody imports anybody (same
  policy as `ClaimTransition`).
- **`TransitionArgs`** — `{ from, to, field?, set?, push?, where?, by?,
  note?, history?, at? }`.
- **`StandardRepo.applyTransition?(id, machine, args, options)`** — OPTIONAL
  member declaring the state-machine-backed CAS transition mongokit 3.22
  ships as a class primitive: legality pre-flight via the machine (which
  throws the domain's typed error), CAS via `claim`, `$push`ed status
  history, and accurate race-loss diagnosis (machine error from the row's
  CURRENT state / 404 `TRANSITION_TARGET_MISSING` / 409
  `TRANSITION_RACE_LOST`). Unlike `claim`/`claimVersion` it THROWS rather
  than returning `null` — it owns the error liturgy domain packages used
  to copy-paste. Promote to required once sqlitekit implements it.

### Added — `./usage` subpath (period-bucketed counter contract)

- **`UsageStore`** — driver-agnostic interface for atomic period-bucketed counters: `increment(bucket, amount)` + `summary(actor, period)`. The storage seam under platform accounting (quotas, plan enforcement, usage-based billing). One cell = `(actor, period, kind)`; one write = atomic upsert; one read = all counters for an actor-period pair. Kits ship adapters (`@classytic/mongokit/usage`, `@classytic/sqlitekit/usage`, …) without depending on arc; `@classytic/arc/usage` consumes this contract structurally.
- **`UsageBucket`** — `{ actor, period, kind }` tuple. `kind` is dot-namespaced: `api.requests`, `ai.tokens.input`, `storage.egress.bytes`.
- **`usagePeriod(date?)`** — canonical UTC calendar-month key (`"2026-07"`). Monthly is the billing-native granularity.
- **`createMemoryUsageStore()`** — in-process reference implementation for tests and single-instance apps. Returns `UsageStore & { clear() }`. Multi-replica deployments need a shared adapter.

### Added — `runUsageStoreContract` in `./testing`

- **`runUsageStoreContract(harness)`** — cross-kit conformance suite. Kits import once and pass their adapter; all canonical scenarios run automatically. Same pattern as `runLockAdapterConformance`. `UsageConformanceHarness` is exported from `./testing` for harness typing.

## [0.10.0] - 2026-07-13

### Added — `ValidationErrorMeta.path` + `.meta` (field-scoped validation errors)

- **`ValidationErrorMeta.path?: string`** — dot-path to the offending field
  (e.g. `'journalItems.2.account'`). Set by kits with field-scoped validation
  (ledger's `FieldError`, Mongoose `ValidationError`). Absent when the kit doesn't
  have a field path.
- **`ValidationErrorMeta.meta?: Readonly<Record<string, unknown>>`** — non-PII
  structured extra for the field (e.g. `{ value: 'bad' }`). Never include secrets.
- **`toErrorContract`** now forwards `path` and `meta` from each `validationErrors`
  entry onto the wire `ErrorDetail`. Previously only `code` and `message` were mapped;
  field paths were silently dropped. No breaking change — both fields are optional and
  additive. Kits that don't set them produce the same wire shape as before.

## [0.9.0] - 2026-07-11

### Added — `StandardRepo.getByIds` (batch point-read)

- **`getByIds?(ids: readonly string[], options?: FindAllOptions): Promise<Map<string, TDoc>>`**
  added to `StandardRepo` — the `$in` / `IN (...)` counterpart to `getById`. The N+1
  killer for callers resolving many ids in one tick (order-line snapshotting, dashboard
  row enrichment, reference expansion).

  **Contract:**
  - Kit de-duplicates ids before the driver round-trip.
  - Ids with no matching doc are ABSENT from the returned `Map` — never throw on a miss.
  - Structurally invalid ids are treated as misses (one malformed id must never fail the
    batch).
  - Tenant scoping, soft-delete, and hooks apply exactly as they would to `getById`.
  - Empty input → empty Map, no round-trip.
  - Optional: kits adopt incrementally. Callers feature-detect
    (`repo.getByIds ?? per-id fallback`) until their kit floor ships it.
  - Sizing is backend-bound (Mongo: 16 MB query document); keep batches ≤ ~10k ids and
    chunk beyond.

- **`events.ts` clarification** — `getByIds` has no `BEFORE_GET_BY_IDS` event by design.
  It routes through `findAll`, so observers see the batch as `before:findAll` / `after:findAll`
  with an `$in` filter. The comment guards against accidentally adding a separate event.

- **New type-level contract test** (`tests/unit/repository/get-by-ids-contract.test.ts`) —
  pins the `getByIds` shape for kits implementing it: `Map<string, TDoc>` keyed by
  stringified id, `readonly string[]` input. Verifies that kits without `getByIds` still
  conform (the member is optional).

### Changed

- `ChangesPage.changes` type: `ReadonlyArray<ChangeEntry<TDoc>>` → `readonly ChangeEntry<TDoc>[]`
  (canonical form — functionally identical).
- devDeps: `tsdown ^0.21.8 → ^0.22.5`, `typescript ^6.0.3 → ^7.0.2`.

## [0.8.1] - 2026-07-11

### Docs — `DataAdapter.close()` ownership rule

- Clarified the `close?()` contract (doc-only, no type/runtime change): the adapter does **not** own the database connection — the host does, and `close()` must release only adapter/kit-owned resources (TTL/vacuum timers, change streams), never disconnect a shared client/pool. Kits that genuinely own a connection gate its disposal behind an explicit opt-in. This standardizes cleanup semantics across mongokit/sqlitekit/pgkit/prismakit.

## [0.8.0] - 2026-07-08

### Added — data-lifecycle contract (archive, streaming, distribution awareness)

Additive release: existing kits on 0.7 semantics compile and pass conformance unchanged (new scenarios are capability-gated and default to skipped).

- **`archiveByFilter` + `runChunkedArchive`** (`repository/archive.ts`) — the cold-storage twin of `purgeByField`. Hosts provide an `ArchiveSink` (archive table/collection, JSONL, warehouse loader); kits provide an `ArchivePort` (`readChunk` in stable PK order / `deleteChunk` by docs). The orchestrator enforces **write-before-delete** (a crash re-archives, never loses; sinks must be duplicate-tolerant — at-least-once by design), chunked `batchSize` (default 1000), per-step retry via the shared `RetryPolicy`, abort between chunks, cumulative progress, and phase-tagged errors (`read` / `sink` / `delete` — a `sink` failure guarantees rows are still hot). New capability flag: `archiveByFilter`.
- **`cursor()` declared on `StandardRepo`** (+ `CursorOptions`) — the streaming-reads method mongokit and sqlitekit already implement is now part of the portable contract (`AsyncIterable<TDoc>`, internal `batchSize` fetching, non-snapshot semantics documented). Gated by the existing `streaming` capability.
- **Distribution-key awareness** (`repository/distribution.ts`) — `DistributionConfig` (`key`, `onMissingKey: 'warn' | 'throw' | 'off'`, `exemptOperations`) + `createDistributionGuard` + `filterReferencesKey` (Filter IR via `collectFields`, raw records incl. `$and`/`$or`/`AND`/`OR` branches). Catches shard/partition-key-missing scatter-gather queries at the access layer; deliberately does NOT implement routing/rebalancing/partition DDL — those stay database-native (Mongo sharding, pg_partman/Timescale).
- **Conformance**: new capability-gated scenario groups — `archiveByFilter` (sink round-trip, write-before-delete on sink failure, chunking + progress, idempotent re-run, abort partial) and `cursor` (exact-once iteration across batch boundaries, early-break safety).

## [0.7.0] - 2026-07-04

### Added — `./sync` change-log / cursor contract

Storage-agnostic data-sync spine for offline-first + incremental replication:
`ChangeLogStore`, `ChangeEntry` (tombstone deletes), pull `ChangesPage`
(opaque exclusive cursors, `hasMore` paging), Replicache-style `PushMutation`
/ `PushVerdict` (idempotent client mutation ids, server-authoritative
conflicts), `CursorExpiredError` (compaction horizon → full resync), and the
`MemoryChangeLogStore` reference impl pinning the contract semantics.

Synthesized from CouchDB `_changes` (tombstones/checkpoints), Drive/Graph
delta APIs (opaque server-issued cursors), Mongo change-stream resume tokens,
and Replicache push/pull. Contract only — kits (mongokit/prismakit/sqlitekit)
implement capture + durable stores via repository plugins; arc re-exports the
surface at `@classytic/arc/sync`; sync HTTP endpoints are an arc module.

## [0.6.1] - 2026-07-04

### Changed — `TenantConfig` optionals widened to `T | undefined` (P10)

Every optional prop on `TenantConfig` (`strategy`, `enabled`, `tenantField`,
`fieldType`, `ref`, `contextKey`, `required`, `resolve`) is now typed
`T | undefined`, so downstream packages compiling with
`exactOptionalPropertyTypes: true` can extend it without redeclaring props
(unblocks `@classytic/ledger`'s `MultiTenantConfig.required` exception).

`resolveTenantConfig` strips explicit-`undefined` keys before spreading
over `DEFAULT_TENANT_CONFIG`, so `{ required: maybeUndefined }` can never
clobber a default with `undefined` — previously the un-widened type made
that unrepresentable; now it's handled at runtime and pinned by tests.
`DEFAULT_TENANT_CONFIG`'s annotation moved from `Required<Pick<...>>` to an
`Exclude<..., undefined>` mapping (`-?` does not strip an explicit
undefined union member). No runtime behavior change for existing callers.

## [0.6.0] - 2026-06-11

Standardization release. Coordinated with mongokit 3.16 + sqlitekit 0.6.

### Added

- **`StandardRepo.capabilities: RepoCapabilities`** (required) — runtime feature detection (`arrayOperators`, `changeStreams`, `regexFilter`, `lean`, `streaming`, `lookupPopulate`, + conformance flags). `ConformanceFeatures` is now an alias of the same type — runtime declaration and conformance gating cannot drift.
- **Standard Schema validation** — `RepositoryBaseOptions.schema` / `updateSchema` accept any Zod / Valibot / ArkType / Effect schema; runs at new `HOOK_PRIORITY.VALIDATION` (150). Failures throw `HttpError` 400 with `validationErrors`. Vendored `StandardSchemaV1` types + `validateStandardSchema()` on `/schema`.
- **Domain events** (`/events` subpath) — `RepositoryBaseOptions.events: { transport }` publishes `<resource>.<verb>` events through any arc/primitives-compatible transport. Publish failures never fail the op (routed to `error:events`).
- **Change feed contract** — optional `StandardRepo.watch?()` returning `AsyncIterable<ChangeEvent<TDoc>>`; gated by `capabilities.changeStreams`.
- **Resilience** — `QueryOptions.signal` + `QueryOptions.retryPolicy`; shared `withRetry()` / `throwIfAborted()` helpers.
- **`recordToFilter()`** on `/filter` — promoted from per-kit copies.
- `STANDARD_REPO_OPTION_KEYS` gains `'traceId'`.

### Changed

- `PurgeRetryPolicy` → **`RetryPolicy`** (rename, identical shape; was declared twice — now once). Clean break, no alias.
- `AggregateOpsSupport` moved to `repository/capabilities.ts` (still re-exported from `/testing`).

## [0.5.0] - 2026-05-17

### Added — compliance-grade tenant cleanup primitive

Cross-kit foundation for "what happens to this data on org-delete?" —
GDPR right-to-be-forgotten, SOC 2 deletion timelines, HIPAA / PCI
retention rules. Every kit (mongokit, sqlitekit, future pgkit) gets
the same surface; arc's `cascadeDeleteForOrganization` runner composes
on top.

- **`StandardRepo.purgeByField?(field, value, strategy, options)`** — new optional method. Processes every row matching `field = value` under a declared strategy, chunked under the hood. Optional because not every store needs the surface; arc's cascade runner checks for the method at boot.
- **`TenantPurgeStrategy`** discriminated union — four variants:
  - `{ type: 'hard' }` — permanent removal (GDPR right-to-be-forgotten).
  - `{ type: 'soft', deletedField?, deletedAtField? }` — recoverable; pairs with TTL indexes for eventual hard-purge.
  - `{ type: 'anonymize', fields }` — retain rows but overwrite declared fields (HIPAA / PCI / SOX-compatible).
  - `{ type: 'skip', reason }` — explicit opt-out with **mandatory** `reason` (compliance forcing function — silent skips are leaks).
- **`TenantPurgeOptions`** — `batchSize`, `session`, `onProgress`, `signal`. Chunking is mandatory (10M-row tenants can't run as a single `deleteMany`); abort signal is checked between chunks (never mid-write); aborted runs return `ok: false` with cumulative `processed` count (at-least-once cleanup semantics).
- **`TenantPurgeResult`** + **`TenantPurgeProgress`** — typed result envelope + per-chunk progress event.

### Added — kit-agnostic orchestrator (`runChunkedPurge`)

The chunk-loop logic — abort handling, progress emission, error-wrapping into result envelope, natural-exit on non-full batch — is identical across kits. Extracting it here means a single bug fix lands for every kit, and the surface a new kit has to implement shrinks to ~80 lines.

- **`runChunkedPurge(strategy, options, port)`** — pure orchestrator (130 lines, no I/O).
- **`PurgePort`** interface — the driving port. Each kit implements a single closure: `purgeChunk(strategy, limit)` — one method lets each driver pick its own round-trip shape (sqlite hard-strategy compiles to one `DELETE … LIMIT`; a two-method `selectChunkIds` + `applyStrategy` split would force 2 round-trips per chunk for every kit).
- **`WritingPurgeStrategy`** — strategy union with `skip` excluded (orchestrator handles `skip` before the port is consulted, so ports only see `hard` / `soft` / `anonymize`).

Hexagonal pattern: orchestrator is the use-case, `PurgePort` is the driving port, each kit's port factory is the adapter. Adding a new strategy (e.g. `archive`) = one union member + one case per port. Adding a new kit = one port file + ~10-line method.

### Added — 8 cross-kit conformance scenarios

In `src/testing/conformance.ts`, gated by the new `ConformanceFeatures.purgeByField?: boolean` flag. When both mongokit and sqlitekit pass the same scenarios, cross-kit byte-stability for tenant cleanup is provable:

1. `hard` removes every matching row, leaves others intact
2. `hard` empty match → `processed: 0`, `ok: true`
3. `anonymize` overwrites declared fields, keeps the row
4. `skip` is a no-op, returns reason
5. Chunking: `batchSize` honored, `onProgress` fires per chunk
6. Idempotent: re-running on the same tenant is a no-op
7. Scoping: only matching rows affected (cross-tenant safety)
8. Abort signal: stops between chunks, returns partial count + `ok: false`

The `soft` strategy is intentionally NOT in the conformance suite — it requires writable `deleted` / `deletedAt` fields not present on the shared `ConformanceDoc`; each kit covers `soft` in its own integration tests.

### Migration notes

- **Existing kits:** the new method is optional — kits don't break. mongokit 3.14.0 and sqlitekit 0.4.0 ship implementations; older kit versions continue to work, they just can't honor a `purgeByField` call.
- **Existing hosts:** no breaking changes. Hosts using arc's `cascadeDeleteForOrganization` automatically pick up the new strategy surface once arc 2.16.0 lands.
- **Build sync (workspace dev):** kits need `cp -r dist/* ../mongokit/node_modules/@classytic/repo-core/dist/` etc. after a workspace bump until npm publish.

## [0.4.0] - 2026-05-04

### Added — kit-shared building blocks (consolidation)

- **`@classytic/repo-core/aggregate`** (new subpath) — kit-neutral aggregate IR helpers that every backend's compiler consumes identically: `normalizeGroupBy`, `validateMeasures`, `encodeAggCursor`, `decodeAggCursor`, `isKeysetMode`, `DecodedCursor`. mongokit + sqlitekit shipped byte-identical copies of these for the prior several releases; promoting them here keeps the IR contract honest. The driver-specific predicate builders (`buildKeysetPredicate` in mongokit, `buildKeysetHaving` in sqlitekit) stay kit-local.
- **`@classytic/repo-core/plugins`** (new subpath) — kit-neutral plugin building blocks. Currently exports `payloadHasTenantField` (handles all 5 policy keys: data, dataArray, query, filters, operations) and `adminBypass` (skipWhen-compatible role-bypass factory). Both kits now consume these instead of shipping their own copies. Sqlitekit gains `adminBypass` for free as a side effect.

### ⚠️ BREAKING — `cache/deferred.ts` removed (use `Promise.withResolvers()`)

- **`createDeferred()` and `Deferred<T>` no longer exported from `@classytic/repo-core/cache`.** Both were thin wrappers around `Promise.withResolvers()`, which Node 22+ ships natively (the package's platform floor). The cache engine's single-flight map now uses the native primitive directly with zero indirection.
- **Migration:** if you imported them, replace `import { createDeferred } from '@classytic/repo-core/cache'` with `Promise.withResolvers<T>()`. Same shape (`{ promise, resolve, reject }`); behavior is identical.

### Fixed — security & robustness hardening

- **DoS surface in URL parser**: `parseUrl` now drops parameter keys longer than 256 chars before bracket-regex parsing. Without the cap, a hostile 1MB key forced repeated full-string regex scans. Legitimate URL params don't approach the bound. (`src/query-parser/parse-url.ts`)
- **Cursor payload type validation**: `decodeCursor` now type-checks every payload field, not just presence. A corrupted token shaped `{ v: { evil: true } }` previously slipped past the `'v' in p` guard and produced opaque errors downstream. (`src/pagination/cursor.ts`)
- **Regex compile-per-doc on in-memory filter**: `matchFilter`'s `like` and `regex` cases now use a bounded LRU cache (256 entries) keyed by `(pattern, flags)`. Prior implementation compiled a fresh `RegExp` on every call — measurable cost when `asPredicate(filter)` runs over 100k docs. (`src/filter/match.ts`)

### Cache hash upgrade (djb2 → FNV-1a 64-bit)

- **`buildCacheKey` now uses FNV-1a 64-bit** (was djb2 32-bit). At multi-tenant fleet scale (10k tenants × dozens of cached aggregations each), djb2's 32-bit space hit ~50% birthday-paradox collision around 65k distinct keys. FNV-1a 64-bit pushes that threshold to ~4B keys. Same call site, same key shape, same regex-compatible base-36 output.
- **Operational note for deployment:** existing Redis entries hash differently after the swap, so cold cache for one TTL cycle post-deploy. The collection-version orphan path already handles this for write-driven invalidation.

### Cache layer — atomic counters, parallel invalidation, prefetch, timeout

- **`CacheAdapter.increment(key, by, ttl)`** — optional atomic counter primitive. When the adapter ships it (Redis `INCRBY`, in-memory `Map`, future driver-native impls), `bumpModelVersion` produces strictly-monotonic versions across concurrent multi-pod writes — no lost bumps. Adapters without `increment` (Cloudflare KV, etc.) fall back to `get → max → set`; correct in single-pod, accepts a tiny race window in multi-pod (mitigated by `Date.now()` floor).
- **Parallelized `invalidateByTags`** — fan-out reads + fan-out deletes via `Promise.all`. For Redis-backed adapters with pipelining, 5 tags × 100 keys completes in ~2 RTTs instead of 510. ~10× speedup on hot tags.
- **`CacheEngine.prefetch(key, opts, fetcher)`** — TanStack-equivalent cache warming. Single-flight semantics: 100 concurrent prefetches for the same key run the fetcher exactly once. Returns cached on hit, fetches + stores on miss, dedupes via the engine's pending map.
- **`withTimeout(adapter, { ms, onTimeout, onSlow })`** — adapter decorator that fail-fasts on slow backends. `onTimeout: 'miss'` (default) makes slow gets behave as cache misses (kit serves uncached); `'throw'` propagates `CacheTimeoutError`. `onSlow` callback for observability.
- **`scheduleBackground`** is now a public export from `@classytic/repo-core/cache` — hosts can use the same cross-runtime primitive for their own post-response work.

### Cache layer — production hardening (TanStack-aligned) + cross-runtime

Six gaps in the v1 unified cache layer fixed before any prod traffic:

1. **Single-flight on miss** — `CacheEngine.claimPending()` / `getPending()` / `resolvePending()` / `rejectPending()`. Concurrent misses for the same key wait on the first claimer's promise instead of running N redundant fetches. Cache-stampede prevention; TanStack `QueryClient`-equivalent.
2. **Per-scope version-bump** — `bumpModelVersion(model, scopeKey?)` and `getModelVersion(model, scopeKey?)`. Writes inside `org:abc` no longer invalidate `org:xyz`'s cached reads. Targeted invalidation; matches TanStack's "exact match" semantics.
3. **Cross-runtime SWR scheduling** — new `runtime.ts` exposes `scheduleBackground` that picks `setImmediate` on Node / Bun and `setTimeout(0)` on Cloudflare Workers / Deno Deploy / browser. Either way the callback fires after the current sync block + microtask queue, ensuring the user's response writes to the socket BEFORE the bg fetch's first await. (Old impl used `setImmediate` directly — `ReferenceError` on edge runtimes.)
4. **TTL-bounded tag index** — index entries inherit their cached entries' TTLs (capped at 24h). Old impl used `ttlSeconds: 0` ("never expire" in Redis); side-index grew unboundedly on hot tags.
5. **`error:<op>` rejects pending** — when the claimer's executor errors, the plugin's `error:<op>` hook rejects the deferred so single-flight waiters fail-fast. No hanging promises, no double-fetch on transient backend failures.
6. **Allowlist-per-op shape keys** — `DEFAULT_SHAPE_KEYS_BY_OP` maps each read op to the fields that actually affect result shape. Only those fields participate in the cache key. Replaces the prior denylist (which would silently include any new context field a kit added — exploding miss rates if e.g. `requestId` slipped through). Hosts can override per-op via `cachePlugin({ shapeKeysByOp })`.

### Code organization

The unified plugin (`@classytic/repo-core/cache`) is now split into focused modules:

```
cache/
  plugin/
    index.ts                  # cachePlugin factory + types + handle (~200 LOC)
    context.ts                # typed context slots + extraction + shape-keys (~170 LOC)
    read-hooks.ts             # before/after/error for read ops (~180 LOC)
    invalidation-hooks.ts     # after for write ops (~60 LOC)
    swr.ts                    # background-refresh scheduler (~50 LOC)
  engine.ts                   # TTL + SWR + tag + version + single-flight (~220 LOC)
  runtime.ts                  # cross-runtime scheduleBackground (~50 LOC)
  ...
```

Each module has one purpose. Replaces the prior 564-LOC `plugin.ts` mega-file.

### Added — `Deferred<T>` utility

`createDeferred<T>()` exported from `@classytic/repo-core/cache` — a Promise plus its `resolve`/`reject` handles, externalized. Same primitive `Promise.withResolvers()` provides natively in Node 22+; we ship our own to keep the contract explicit and support older runtimes.

### Added — Unified cache layer (`@classytic/repo-core/cache`)

One `cachePlugin({ adapter })` for every kit + arc + Express/Nest hosts. Replaces three independent SWR/TTL/tag implementations (mongokit's CRUD `cachePlugin` + aggregate `withAggCache`, sqlitekit's local `cachePlugin`, arc's `QueryCache`) with one canonical hook integration.

#### Public surface (`@classytic/repo-core/cache`)

```ts
import {
  cachePlugin,                  // hook integration — plugs into RepositoryBase
  CacheEngine,                   // direct SWR + TTL + tag flow over a CacheAdapter
  buildEnvelope, inspectEnvelope, type CacheEnvelope,
  buildCacheKey, extractScopeTags, type BuildKeyInput,
  appendKeyToTags, invalidateByTags as invalidateByTagsImpl,
  bumpModelVersion, getModelVersion,
  resolveCacheOptions, type CacheOptions, type ResolvedCacheOptions, type CacheReadResult,
  // already shipped:
  type CacheAdapter, createMemoryCacheAdapter, stableStringify,
} from '@classytic/repo-core/cache';
```

#### TanStack Query-shaped per-call options

Same shape across CRUD + aggregate, kit-agnostic:

```ts
{
  staleTime?: number;     // seconds fresh
  gcTime?: number;        // seconds retained past stale (default 60)
  swr?: boolean;          // serve-stale + bg refresh
  tags?: readonly string[];
  bypass?: boolean;
  enabled?: boolean;
  key?: string;           // explicit override
}
```

#### What the plugin does

1. Subscribes to `before:<op>` / `after:<op>` for every read op (`getById`, `getAll`, `getOne`, `getByQuery`, `count`, `exists`, `distinct`, `aggregate`, `aggregatePaginate`) — configurable via `enabled: [...]`.
2. Subscribes to `after:<op>` for every mutating op (`create`, `update`, `delete`, `claim`, ...) — configurable via `invalidating: [...]`. Bumps the model's version (orphans every cached read in O(1)) AND invalidates the model-tag (cross-aggregation invalidation).
3. Auto-injects scope tags (`org:<id>`, `user:<id>`) from `context.filter` so cross-tenant cache poisoning is structurally impossible.
4. Hooks register at `HOOK_PRIORITY.CACHE` (200) — multi-tenant + soft-delete (POLICY = 100) run first so their filter mutations land in the cache key.
5. Attaches `repo.cache` handle exposing `invalidateByTags(tags)`, `bumpModelVersion(model)`, `clear()`.

#### Strictly-monotonic version bumps

`bumpModelVersion` uses `max(Date.now(), previous + 1)` so same-millisecond writes (cache prime + write hit at the same ms) don't collide, fixing a real correctness gap the prior `Date.now()`-only impl had.

#### `AggCacheOptions` is now an alias for `CacheOptions`

Same shape across CRUD + aggregate. Old field names (`ttl`, `staleWhileRevalidate`) removed — migrate to `staleTime`, `swr`. Ecosystem packages (mongokit, sqlitekit, arc) all consume the unified type.

#### Removed

- `/aggregate-cache` subpath — superseded by the unified `/cache` plugin (which handles aggregate ops natively via the `before:aggregate` hook).

#### Migration (kit + host)

```ts
// Before — kit-specific cache plugins + constructor option
new Repository(model, [cachePlugin({ adapter, ttlSeconds: 60 })], {}, {
  aggregateCache: adapter,  // separate constructor option
});
repo.aggregate({ measures, cache: { ttl: 60, staleWhileRevalidate: true } });

// After — one plugin, one shape
new Repository(model, [
  multiTenantPlugin({ tenantField: 'orgId' }),
  cachePlugin({ adapter, defaults: { staleTime: 60, gcTime: 300, swr: true } }),
]);
repo.aggregate({ measures, cache: { staleTime: 60, swr: true, tags: ['orders'] } });
repo.getAll(filter, { cache: { staleTime: 30 } });
await repo.cache?.invalidateByTags(['orders']);
```

### Added — `StandardRepo.claim()` and `claimVersion()` (atomic CAS, REQUIRED on the contract)

Standardizes the canonical state-machine write that every domain package was hand-rolling on top of `findOneAndUpdate`:

```ts
const claimed = await repo.claim?.(runId, { from: 'waiting', to: 'running' }, {
  lastHeartbeat: new Date(),
  workerId: 'worker-12',
});
if (!claimed) return; // someone else got it
```

**Cross-kit portable.** Mongokit compiles to `findOneAndUpdate({ _id, status: from }, { $set: { status: to, ...patch } })`. SQL kits compile to `UPDATE x SET ... WHERE id = ? AND status = <from> RETURNING *`. Prismakit compiles to `prisma.x.updateMany({ where: { id, status: from }, data: ... })` followed by a `findUnique` when `count > 0`. Same input, same null-on-race semantics across every backend.

**Pairs with `@classytic/primitives/state-machine`** — different layers:
- `defineStateMachine()` answers "is `from → to` legal in the model?" (compile-time table + early throw)
- `claim()` answers "did we win the transition vs concurrent writers?" (runtime null on race)

The state field defaults to `'status'` (matches the convention across `streamline`, `@classytic/order`, `revenue`, `invoice`); pass `{ field: 'phase', from, to }` for state machines keyed off a different column.

#### New types exported from `@classytic/repo-core/repository`

- `ClaimTransition` — `{ field?, from, to, where? }` argument shape for `claim` (`where` is the compound-CAS predicate slot — see below).
- `ClaimVersionTransition` — `{ field?, from: number | undefined, by?, where? }` argument shape for `claimVersion`. `from === undefined` is admitted for first-write CAS (matches docs whose version field is null OR missing).

#### Added to `StandardRepo<TDoc>` — REQUIRED methods (not optional)

```ts
claim(
  id: string,
  transition: ClaimTransition,
  patch?: Partial<TDoc>,
  options?: WriteOptions,
): Promise<TDoc | null>;

claimVersion(
  id: string,
  transition: ClaimVersionTransition,
  update: Record<string, unknown>,
  options?: WriteOptions,
): Promise<TDoc | null>;
```

**Required, not optional.** During pre-release dev iterations, `claim?` was optional as scaffolding while kits implemented. Both mongokit and sqlitekit ship them as concrete class primitives, and downstream domain packages (~10 in the classytic codebase) carry FSM verbs depending on them — none gracefully degrade. Required-on-the-contract removes the `if (repo.claim) { ... }` boilerplate at every call site and surfaces missing implementations at the conformance gate instead of at runtime.

#### `ClaimTransition.where` — compound-CAS predicate

Real-world audit (streamline, commission, yard, revenue, order, invoice): the bare `{ [idField]: id, [field]: from }` filter shape fits ~5% of atomic-claim sites in production. The other 95% carry compound predicates — paused guards, retry-time guards, heartbeat-staleness, sub-document `$elemMatch`, `$or` for missing-or-stale fields. Without a way to express those, `claim()` covered the textbook example but couldn't replace the hand-rolled CAS calls in production.

`ClaimTransition.where` AND-merges arbitrary predicates alongside the canonical id + state-field match:

```ts
const claimed = await repo.claim?.(runId, {
  from: 'waiting',
  to: 'running',
  where: {
    paused: { $ne: true },
    'scheduling.retryAfter': { $lte: new Date() },
  },
}, { lastHeartbeat: new Date() });
```

Cross-kit notes:
- Mongokit: ANDed into the `findOneAndUpdate` filter.
- SQL kits: ANDed into the `WHERE` clause (raw column literals accepted; portable Filter IR is compiled).
- Prismakit: merged as additional keys on the `where` object.

Null-on-race semantics unchanged — if no doc matches the full compound filter (state OR any `where` predicate), `claim` returns `null`. The caller can't distinguish "lost race" from "guard predicate failed"; both mean "don't proceed."

Driven by streamline's audit (1 of 21 sites fit the bare shape; 21 of 21 fit the compound shape). Same pattern across the other audited packages.

#### `ClaimTransition.from` widened to `unknown | readonly unknown[]` — multi-source CAS

Single-value `from` covers the textbook one-source transition (`waiting → running`). Real-world state machines also need to claim from one of multiple source states — commission's `voidRecord` / `markClawedBack` / `endAgreement` / `_transition` (4 sites), media-kit's `pending|processing → error` catch-block. `from` now accepts an array; kit compilers emit `[stateField] IN (...)` (SQL) or `[stateField]: { $in: [...] }` (mongo).

```ts
// "From any non-terminal state to voided"
await repo.claim?.(id, { from: ['pending', 'approved', 'sent'], to: 'voided' });
```

Single-value `from` is unchanged (back-compatible). Array form is opt-in — pass an array to enable.

**`from === to` is allowed** — the documented idempotent re-claim semantic. Yard's `reviseDeparture` writes `departed → departed` to atomically refresh the row's payload while asserting it hasn't moved on. The CAS still returns `null` if the row left the source state, so race-loss semantics hold.

#### Migration

Pre-0.4.0 callers wrote:

```ts
const claimed = await repo.findOneAndUpdate(
  { _id: id, status: 'waiting' },
  { $set: { status: 'running', lastHeartbeat: new Date() }, },
);
```

Post-0.4.0:

```ts
const claimed = await repo.claim?.(id, { from: 'waiting', to: 'running' }, { lastHeartbeat: new Date() });
```

The old form keeps working — `claim()` is an additive optional method, not a rename.

## [0.3.0] - 2026-04-29

### Added — Aggregate pagination shapes

- `AggregatePaginationResultCore<TDoc>` and `AggregatePaginationResult<TDoc, TExtra>` join `Offset*` / `Keyset*` as the third pagination shape every kit reports. Mirrors offset (page / total / pages / hasNext / hasPrev) with `method: 'aggregate'` discriminant. Mongokit's existing local `AggregatePaginationResult` (3.10.x) becomes redundant — to be deleted in mongokit 4.0.
- `AnyPaginationResult<TDoc, TExtra>` — union over the three result shapes. Use as the input type to anything that converts repo results into HTTP envelopes.

### Added — HTTP wire envelopes

The repository result shapes (`OffsetPaginationResult`, etc.) carry the `method` discriminant, so the corresponding HTTP wire envelope is just `{ success: true } & Result`. Adding the literal here closes the **server/client envelope mismatch** — arc's HTTP server was emitting flattened paginated responses without the `method` field while arc-next's typed responses required it.

- `OffsetPaginationResponse<TDoc, TExtra>` = `{ success: true } & OffsetPaginationResult<TDoc, TExtra>`
- `KeysetPaginationResponse<TDoc, TExtra>` = same for keyset
- `AggregatePaginationResponse<TDoc, TExtra>` = same for aggregate
- `BareListResponse<TDoc>` = `{ success: true; docs: TDoc[] }` for endpoints that don't paginate
- `PaginatedResponse<TDoc, TExtra>` = union over all four. The discriminated-union contract is `success: true` literal first, `method` second — typed clients (arc-next, SDKs) narrow with `if (res.success && 'method' in res && res.method === 'offset')`.

### Added — `toCanonicalList()` runtime normalizer

```ts
import { toCanonicalList } from '@classytic/repo-core/pagination';

const result = await userRepo.getAll(query);
reply.send(toCanonicalList(result));   // → PaginatedResponse<User>

reply.send(toCanonicalList([u1, u2])); // → BareListResponse<User>
```

The single point where an internal `Result` becomes an external `Response`. Three overloads route bare arrays / paginated results to the right wire shape; `TExtra` fields (mongokit's `warning?: string`, etc.) flow through.

**Subtle behavior**: `success: true` is stamped *after* the spread, so a stale `success: false` accidentally present on the input cannot override the literal — paginated success path is always `success: true`. Tested.

### Added — `isPaginatedResult()` type guard

Branches on the `method` discriminant rather than `Array.isArray`, so an empty paginated result still routes through the paginated branch. Used internally by `toCanonicalList`; exported for consumers writing custom envelope logic.

### Test delta

230 → 303 tests across 0.3.0. New coverage includes `tests/unit/pagination/canonical.test.ts` and the type-level coverage extensions in `result-types.test.ts` (35 tests landed with the aggregate / wire-envelope / `toCanonicalList` work), plus `tests/unit/repository/base-plugin-validation.test.ts` (6 tests for the `assertValidPlugin` guard).

### Added — `SchemaGenerator<TModel>` interface in `/schema`

Canonical contract for repository kits' CRUD-schema generators. Mongokit's `buildCrudSchemasFromModel` and sqlitekit's `buildCrudSchemasFromTable` (and any future kit's equivalent) `satisfies SchemaGenerator<TKitModel>` at the call site, so arc's `MongooseAdapter.schemaGenerator` / `DrizzleAdapter.schemaGenerator` accept them by structural typing — no glue, no inheritance, no inline function signatures duplicated in every adapter.

- `SchemaGenerator<TModel = unknown>` — `(model, options?, context?) => CrudSchemas | Record<string, unknown>`.
- `SchemaGeneratorContext` — resource-level context threaded at boot (`idField`, `resourceName`).
- `isSchemaGenerator(value)` — runtime predicate (arity 1-3 functions). Conservative — doesn't invoke.

Each kit ships a compile-time conformance check (same playbook as mongokit's `RepositoryLike` conformance gate):

```ts
const _conformance: SchemaGenerator<Model<unknown>> = buildCrudSchemasFromModel;
```

Drift surfaces in the kit's typecheck immediately, before any consumer sees it.

10 new tests in `tests/unit/schema/generator.test.ts`. Total repo-core: 293 → 303.

### Added — `errors` module: canonical wire + throwable error contract

`@classytic/repo-core/errors` is now the single source of truth for error contracts across the org. Two complementary shapes:

- **`HttpError extends Error`** — the *throwable* shape. Plain `Error` with `status`, optional `code`, `meta`, `validationErrors`, `duplicate`. Kits classify their driver-specific errors into this shape; framework layers (arc) catch and serialize. Existing `HttpError` extended in 0.3 with `code?: string` and `meta?: Record<string, unknown>` (mongokit had these locally pre-3.12).
- **`ErrorContract`** — the *wire* shape (RFC 7807 / Stripe-style). What gets serialized to JSON responses, dead-letter records, audit trails, inter-service envelopes. Flat top-level `code` / `message` / `status` matches the org-wide `{ success, ... }` envelope convention.
- **`ErrorDetail`** — single field-scoped error (path / code / message). `ErrorContract.details` is `ReadonlyArray<ErrorDetail>`.
- **`ERROR_CODES` + `ErrorCode`** — canonical lowercase + snake_case codes (`'validation_error'`, `'not_found'`, `'conflict'`, `'unauthorized'`, `'forbidden'`, `'rate_limited'`, `'idempotency_conflict'`, `'precondition_failed'`, `'internal_error'`, `'service_unavailable'`, `'timeout'`). Domain packages extend hierarchically (`'order.validation.missing_line'`).
- **`toErrorContract(error)`** — converts any `Error` / `HttpError` / non-`Error` value to the canonical wire `ErrorContract`. `code` cascade: explicit `error.code` → status-derived → `'internal_error'`. Flattens mongokit-shaped `validationErrors` and `duplicate.fields` into the canonical `details[]` array.
- **`statusToErrorCode(status)`** — well-known HTTP status → canonical code. Conservative mapping; unknown statuses fall through to `'internal_error'` so domain handlers explicitly opt in.

Consumed by mongokit (drops local `HttpError`), arc (`ArcError implements HttpError` with `status` getter), and any future kit / service. Relocated from `@classytic/primitives/errors` (which had `ErrorContract` + `ERROR_CODES` but not the throwable contract) — same playbook as the pagination, tenant, and events relocations: errors are infrastructure-shaped, not domain primitives.

14 new tests in `tests/unit/errors/contract.test.ts`. Total repo-core: 279 → 293.

### Added — `tenant` subpath (canonical home for tenant scope contract)

New subpath `@classytic/repo-core/tenant` ships:
- `TenantConfig` — static config (`strategy`, `enabled`, `tenantField`, `fieldType`, `ref`, `contextKey`, `required`, `resolve`).
- `TenantStrategy = 'field' | 'none' | 'custom'`, `TenantFieldType = 'objectId' | 'string'`.
- `ResolvedTenantConfig` — the resolved-with-defaults shape returned by `resolveTenantConfig`.
- `DEFAULT_TENANT_CONFIG` — sensible org-wide defaults (`tenantField: 'organizationId'`, `fieldType: 'objectId'`, `ref: 'organization'`, `required: true`).
- `resolveTenantConfig(config?)` — normaliser; validates `'custom'` strategy requires `resolve`.

Relocated from `@classytic/primitives/tenant` (which has been removed in primitives 0.3 cleanup). Tenant scope is **infrastructure-shaped** — describes how queries get scoped, not a domain primitive like Money or Address. Repo-core is its proper home: it sits next to `context`, `filter`, `hooks`, `schema`, `cache` — every other repository contract — and lets mongokit / sqlitekit / future kits consume it through the existing `@classytic/repo-core` peer dep without pulling primitives just for one type.

**Custom tenancy escape hatch** unchanged: `strategy: 'custom'` + `resolve: (ctx) => filterShape` covers multi-field composites, region+partner shards, hash-derived filters, anything that doesn't fit `field === id`.

14 new tests in `tests/unit/tenant/resolve.test.ts` (ported from primitives' suite). Total repo-core: 265 → 279 tests.

### Added — schema-builder vocabulary

- **`SchemaBuilderOptions.excludeFields`** — global field exclusion. Fields listed here are dropped from create / update / response schemas in one place. Equivalent to setting `create.omitFields`, `update.omitFields`, AND `response.omitFields` to the same list. Use for fields that should never appear in any HTTP-facing schema.
- **`SchemaBuilderOptions.response`** with `omitFields?: string[]` — response-schema overrides. Drops extra fields from the response shape without marking them globally hidden.
- **`CrudSchemas.response?: JsonSchema`** — optional response-shape schema. Includes server-set fields (`createdAt`, `updatedAt`, `_id`, immutable / readonly / systemManaged) since those ARE returned to clients. Only `fieldRules[field].hidden: true` strips automatically. Set `additionalProperties: true` so virtuals / computed fields pass through.
- **`FieldRule.hidden?: boolean`** — strips the field from the response shape. Distinct from `systemManaged` (request-body concern). Use for passwords, secrets, internal scoring.
- **`collectFieldsToOmit(options, 'response')`** — third purpose alongside `'create'` / `'update'`. Implements the response policy (only `hidden` + `excludeFields` + `response.omitFields`).

These are the contracts mongokit 3.12 implements, arc 2.12's MongooseAdapter consumes, and any future kit (sqlitekit, prismakit) inherits for free.

### Hardened — `RepositoryBase` plugin-shape validation

`RepositoryBase.use()` and the constructor's plugin loop now reject malformed plugin entries up front via `assertValidPlugin()`. The motivating field bug: `new Repository(Model, ['organizationId'], opts)` — passing a tenant-field string array where the constructor expected `plugins[]` — used to crash deep in the call site with `TypeError: plugin.apply is not a function`, cascade-failing every test that booted the app. The validator now throws a single descriptive `TypeError` at construction with the offending index and a hint about the common `tenantField`-in-the-wrong-slot mistake:

```
[repo-core] Repository "Foo": plugin at index 0 has wrong type.
Expected a function or { name, apply(repo) } object — got string 'organizationId'.
Common cause: `new Repository(Model, [tenantField], opts)` — second argument must be a plugins array.
```

Lock-in: `tests/unit/repository/base-plugin-validation.test.ts` (6 cases covering string/null/object-without-apply/function/object/post-construction `use()` paths).

### Migration — mongokit 4.0, arc 2.12, arc-next 0.6

Three downstream changes drop their local copies and import directly:

1. **mongokit 4.0** — deletes its local `AggregatePaginationResult` declaration and `PaginationResult` union; consumers that imported them from `@classytic/mongokit` must switch to `@classytic/repo-core/pagination`. (Breaking.)
2. **arc 2.12** — `fastifyAdapter` calls `toCanonicalList()` once instead of inline-flattening offset and falling through keyset/aggregate as nested `data`. Closes a real wire-envelope-mismatch bug.
3. **arc-next 0.6** — adds `@classytic/repo-core` as peer dep, deletes its local `OffsetPaginationResponse` / `KeysetPaginationResponse` / `AggregatePaginationResponse` / `PaginatedResponse` types. Server and client now share one declaration — the `method` field asymmetry is impossible by construction.

No breaking changes inside `@classytic/repo-core` itself — purely additive.

## [0.2.0] - 2026-04-22

### Added — Update IR (portable write-side primitive)

- **New `@classytic/repo-core/update` subpath.** The write-side counterpart to `@classytic/repo-core/filter`. Plugins and arc's infrastructure stores compose an `UpdateSpec` once; each kit compiles it to its native shape.
  - **Types:** `UpdateSpec` (tagged union on `op: 'update'`, four buckets: `set` / `unset` / `setOnInsert` / `inc`), `UpdateInput` (union of `UpdateSpec` | kit-native `Record<string, unknown>` | Mongo pipeline `Record<string, unknown>[]`).
  - **Builders:** `update({ set, unset, setOnInsert, inc })` (root), `setFields`, `unsetFields(...f)`, `setOnInsertFields`, `incFields`, `combineUpdates(...specs)` (later-wins merge, `unset` de-duplicates).
  - **Guards:** `isUpdateSpec` (routes portable IR to the compiler), `isUpdatePipeline` (lets SQL kits short-circuit with `UnsupportedOperationError`).
  - **Compilers:** `compileUpdateSpecToMongo(spec)` emits `{ $set, $unset, $setOnInsert, $inc }`. `compileUpdateSpecToSql(spec)` emits a `SqlUpdatePlan` with `data` / `unset` / `inc` / `insertDefaults` buckets, leaving SQL generation (quoting, `ON CONFLICT`, parameter binding) to the kit.
- **`StandardRepo.findOneAndUpdate` + `updateMany` widened to `UpdateInput`.** Accepts all three forms — portable `UpdateSpec`, kit-native record, Mongo aggregation pipeline. Kits dispatch with `isUpdateSpec`. The existing raw-record and pipeline paths remain unchanged; the IR is purely additive so consumers don't need to migrate. Arc's infrastructure stores (outbox, idempotency, audit) will switch to the IR over a subsequent release to close the "Mongo-shaped store" gap flagged in the April 2026 cross-surface review.

**Motivation (Arc April 2026 review):** arc's `EventOutbox`, `IdempotencyStore`, and `AuditStore` adapters use Mongo operator records (`$set`, `$inc`, `$unset`, `$setOnInsert`, `$or`, `$lte`, ...) directly against `RepositoryLike.findOneAndUpdate`. That works on mongokit but fails on sqlitekit — whose `findOneAndUpdate` treats `data` as flat column overwrites and would literally set a column named `$set`. The Update IR closes the gap without forcing every kit to ship its own Mongo-operator compatibility layer.

**Rationale for scope:** the IR covers the subset every backend supports (atomic set / unset / inc / insert-default). Kit-native features — Mongo `$push`/`$pull`/`$addToSet`, aggregation pipeline updates, Postgres `jsonb_set`, SQL `CASE` expressions — stay on the kit-native path via `UpdateInput`'s raw-record and pipeline forms. No lowest-common-denominator bloat; no feature loss for kits that already offer more.

**Test delta**: 193 → 230 tests (37 new across `tests/unit/update/builders`, `/guard`, `/compile`).

### Changed — breaking: `StandardRepo` write signatures

`StandardRepo.findOneAndUpdate(filter, update, ...)` and `updateMany(filter, data, ...)` — the second parameter is now typed `UpdateInput` (was `Record<string, unknown> | Record<string, unknown>[]` and `Record<string, unknown>` respectively). Every call site that compiled against 0.1.0 keeps compiling: `Record<string, unknown>` and `Record<string, unknown>[]` are subtypes of `UpdateInput`. The break is on the **implementer** side — any kit that declared only the old parameter type no longer structurally satisfies `StandardRepo` under strict contravariance. mongokit 3.11.0 and sqlitekit 0.1.1 already ship with the widened signatures; third-party kits need to widen before bumping their `@classytic/repo-core` peer dep.

### Changed — breaking: `updateMany` + `deleteMany` promoted to required members of `StandardRepo`

Both methods were optional (`updateMany?` / `deleteMany?`) in 0.1.0; they're required in 0.2.0. Rationale: every real backend has a native bulk-update and bulk-delete primitive, and arc's infrastructure stores (outbox, idempotency, audit cleanup) assume both are callable without feature-detection. Leaving them optional invited the "forgot to wire `batchOperationsPlugin`" runtime `TypeError` footgun that earlier releases of mongokit shipped — with the promotion, the type system catches missing implementations at the kit boundary.

**Impact**:
- **Kits**: any kit declaring `class FooRepo<T> implements StandardRepo<T>` must provide `updateMany` and `deleteMany` or fail to compile. mongokit 3.11.0 and sqlitekit 0.1.1 both ship these as class primitives, so their conformance stays green.
- **Consumers of `RepositoryLike<T> = MinimalRepo<T> & Partial<StandardRepo<T>>`** (arc's pattern) are unaffected — `Partial` reimposes optionality for feature detection at the arc adapter boundary. `if (repo.updateMany)` guards keep working.
- `bulkWrite` stays optional — the mongoose-shaped `BulkWriteOperation` has no clean SQL analogue, and every kit would ship an uninteresting fan-out wrapper otherwise.

### Naming — `UpdateInput` collision with mongokit

`@classytic/repo-core/update` exports `UpdateInput` as the union `UpdateSpec | Record<string, unknown> | Record<string, unknown>[]`. `@classytic/mongokit` currently **also** exports a type named `UpdateInput<TDoc> = Partial<Omit<TDoc, '_id' | 'createdAt' | '__v'>>` — a completely different, document-typed shape used by `repo.update(id, data)`. If you write `import { UpdateInput } from '@classytic/mongokit'`, you get mongokit's generic; if you write `import type { UpdateInput } from '@classytic/repo-core/update'`, you get the union. Both names may appear in the same consumer file — import at least one with an alias (`import type { UpdateInput as UpdatePatch } from '@classytic/mongokit'`). mongokit will rename its local type in a follow-up release to close the collision permanently.

### Added
- Phase 0 scaffold: package.json, tsconfig, tsdown, biome, vitest (4-tier), knip
- `@classytic/repo-core/hooks` — `HOOK_PRIORITY` constants + `HookPriority` type
- `@classytic/repo-core/operations` — `CORE_OP_REGISTRY`, `extendRegistry`, `listOperations`, `mutatingOperations`, `readOperations`, `operationsByPolicyKey`, `describe`; 17 core ops, driver-free
- `@classytic/repo-core/errors` — `HttpError`, `createError`, `isHttpError`, `conservativeMongoIsDuplicateKey`, `toDuplicateKeyHttpError`
- `@classytic/repo-core/pagination` — `encodeCursor`/`decodeCursor` (URL-safe base64, mongokit ≤3.x compat), `validateCursorSort`, `validateCursorVersion`, `normalizeSort`, `validateKeysetSort`, `invertSort`, `getPrimaryField`, `validateLimit`, `validatePage`, `shouldWarnDeepPagination`, `calculateSkip`, `calculateTotalPages`
- INFRA.md tracking doc + 4-tier test structure per monorepo testing-infrastructure.md
- 74 unit tests across 6 files, full suite runs in ~360 ms
- `@classytic/repo-core/filter` — Filter IR types (`Filter` discriminated union), combinators (`eq`, `ne`, `gt`/`gte`/`lt`/`lte`, `in_`/`anyOf`, `nin`/`noneOf`, `like`, `regex`, `exists`, `and`, `or`, `not`/`invert`), constants (`TRUE`, `FALSE`), runtime guard (`isFilter`), traversal (`walkFilter`, `mapFilter`, `collectFields`), in-memory evaluator (`matchFilter`, `asPredicate`). Boolean absorbing/identity elimination baked in.
- `@classytic/repo-core/repository` — arc-aligned contract types: `MinimalRepo<TDoc>` (5-method floor), `StandardRepo<TDoc>` (recommended surface), option/result types (`QueryOptions`, `WriteOptions`, `DeleteOptions`, `FindOneAndUpdateOptions`, `DeleteResult`, `DeleteManyResult`, `UpdateManyResult`, `PaginationParams`), `RepositorySession`, `InferDoc<R>`.
- 43 additional unit tests (builders, walk, match) bringing total to 117.
- **Filter IR expansion** — sugar builders: `between`, `startsWith`, `endsWith`, `contains`, `iEq`, `isNull`, `isNotNull` (desugar to existing ops); new `raw` escape-hatch op for driver-native fragments (e.g. pgvector `<=>`, SQLite JSON1 path, Mongo `$geoWithin`).
- `@classytic/repo-core/query-parser` — URL → `ParsedQuery<Filter>` driver-agnostic parser. Bracket grammar (`field[gte]=18`, `field[in]=a,b`, `field[contains]=text`). Shared types (`ParsedQuery`, `ParsedSort`, `ParsedSelect`, `ParsedPopulate`, `QueryParserOptions`, `BracketOperator`) consumed identically by every kit and both frontends (arc-next, fluid).
- 36 more unit tests covering sugar builders + QueryParser. Total: **153 tests, 11 files, green on vitest 4**.
- Upgraded to **vitest 4.1**, **typescript 6.0**, **biome 2.4.12**. Vitest config migrated to new `pool` / `fileParallelism` top-level API.
- **M3 landed: `RepositoryBase` abstract class** at `@classytic/repo-core/repository`. Owns `HookEngine`, plugin installation, context builder, `_emitAfter` / `_emitError`, and the `_cachedValue` cache-short-circuit helper. Kits extend it instead of reinventing the hook layer.
- **M4 landed: 5 portable plugins** — `@classytic/repo-core/plugins/timestamp`, `/multi-tenant`, `/soft-delete`, `/audit`, `/cache`. All Filter-IR-native. Multi-tenant + soft-delete inject scope via `and(existing, eq(...))` / `and(existing, isNull(...))` — no Mongo-specific `$`-operators. Cache includes pluggable `CacheAdapter` interface + reference `createMemoryCacheAdapter`.
- **Tightened the scope rule for plugins** — skipped observability / validation-chain / field-filter / cascade / custom-id. Rule: a plugin lives in repo-core only if every backend needs it AND no backend provides it natively. The skipped ones are either arc's job (field-filter), host cookbook (observability, custom-id), zod's job (validation-chain), or SQL-native (cascade).
- **`StandardRepo.withTransaction` signature fixed** — was `(session) => T`, mongoose leak. Now `(txRepo: this) => T` — caller writes `await txRepo.create(...)`, never touches session. SQL / Prisma kits bind the tx connection to a new repo; mongokit returns a session-threaded proxy.
- `QueryOptions.session` re-documented as mongoose-specific.
- `RepositoryBase.on` / `off` now generic over listener-data type so typed plugins (`(ctx: RepositoryContext) => void`) don't need casts.
- **HookEngine** exposed at `@classytic/repo-core/hooks` — `DEFAULT_LISTENER_PRIORITY`, `HookEngine` class, `HookListener`, `HookMode`, `PrioritizedHook`, `EventPhase` types.
- **Context subpath** at `@classytic/repo-core/context` — `RepositoryContext` type exposed independently for plugin authors.
- **`HookEngine.listeners()`** — read-only snapshot of the listener registry (frozen buckets). Lets kits expose a back-compat `_hooks: Map<event, PrioritizedHook[]>` getter without handing out mutable internal state. Used by mongokit 3.10's read-through `_hooks` shim.
- **`RepositoryBase._buildContext` always awaits `before:*` hooks** regardless of engine mode — policy plugins must mutate context synchronously before the driver call fires. After- and error-hooks still honor `hooks: 'sync'` for fire-and-forget observability. Previous behavior (fire-and-forget in sync mode) would let driver calls race ahead of tenant/soft-delete scope injection; tracked as a latent bug surfaced by the mongokit 3.10 migration.

### Changed — plugins move out, primitives move in

- **All 5 plugins deleted from `@classytic/repo-core/plugins/*`** — `timestamp`, `soft-delete`, `multi-tenant`, `audit`, `cache` no longer ship from this package. Rationale: end-users install a kit, never repo-core directly, so plugins belong in the namespace users actually import. Each kit (mongokit, sqlitekit, pgkit, prismakit) owns its own plugin implementations, which lets each use driver-native features (mongoose native timestamps, SQLite triggers, Postgres `now()`, Prisma `@default`) instead of a lowest-common-denominator JS emulation.
- **New `@classytic/repo-core/cache` subpath** — the plugin-composition primitives that every kit's cachePlugin shares:
  - `CacheAdapter` interface (get / set / del / delByPattern)
  - `stableStringify` — deterministic JSON keying for cache buckets
  - `createMemoryCacheAdapter` — reference in-memory adapter for tests + single-process apps
- **New scope helpers in `@classytic/repo-core/filter`** — `buildTenantScope(existing, tenantField, tenantId)` and `mergeScope(existing, scope)`. Every policy plugin (multi-tenant / soft-delete / org-boundary) AND-s a predicate into an existing filter while handling three shapes (undefined / Filter IR / flat record). Lifted into `/filter` so each kit's plugin composes the same merge semantics.
- **Architectural principle codified** — "Repo-core is invisible infrastructure. End-users install a kit; repo-core exists for kit authors." See INFRA.md §3.

### Arc integration review — 2026-04-19

Changes landed in response to the Arc 2.10 maintainer's end-to-end integration report (see `ARC_INTEGRATION_REPORT.md`). All three non-blocking enhancements adopted; sqlitekit-side blockers are tracked on the sqlitekit package, not here.

- **`OffsetPaginationResult<TDoc, TExtra>` + `KeysetPaginationResult<TDoc, TExtra>`** — added an optional second generic so kits can surface typed extras alongside the core envelope (mongokit emits `warning?: string` on deep-page reads, pgkit could surface `queryPlan`, sqlitekit could surface vacuum hints). Defaults to `Record<string, never>` so existing consumers (`OffsetPaginationResult<User>`) see zero behavioral change. Both types also export their core interface (`OffsetPaginationResultCore` / `KeysetPaginationResultCore`) for StandardRepo contract references. The `method` discriminant carries through the intersection so `if (result.method === 'offset')` narrowing keeps working.
- **`HOOK_EVENTS` constant + `HookEventName` type** at `@classytic/repo-core/hooks` — canonical string-constant registry for every `before:* / after:* / error:*` event across the MinimalRepo + StandardRepo op set (17 ops × 3 phases = 51 events). Plugin authors subscribe via `HOOK_EVENTS.BEFORE_CREATE` instead of raw strings so typos become compile errors instead of silent no-ops. Kits with additional native ops (mongokit's `aggregate` / `bulkWrite`) compose their own extended constant on top. Cross-kit plugins written against `HOOK_EVENTS` work identically on every kit for the shared op set.
- **`CacheAdapter.clear?(pattern?)`** replaces the previous `delByPattern?(pattern)` — aligns with mongokit's `CacheAdapter` and Arc's `CacheStore` so one Redis / KV / Memcached implementation plugs into every consumer. `clear()` with no argument wipes everything; `clear('prefix:*')` is glob-matched. `createMemoryCacheAdapter` reference impl updated. Breaking change for anything calling `adapter.delByPattern` directly — sqlitekit's cache plugin (the only in-tree caller) migrated in the same commit.
- **`CacheAdapter.delete(key)`** — renamed from `del(key)` for consistency with JavaScript's native `Map.delete` / `Set.delete`, `MinimalRepo.delete(id)` in this same package, arc's `RepositoryLike.delete`, and every higher-level cache library (Keyv, etc.). Redis clients keep their own `.del()` — the adapter implementation translates. Applied across `@classytic/repo-core/cache` (interface + `createMemoryCacheAdapter`) and `@classytic/mongokit` (its own `CacheAdapter` type + `createMemoryCache` reference impl + every test adapter). The rename arrived **before first publish**, so no migration cost for external consumers — it's simply the shipping name.
- **TTL unit stays seconds** (`ttlSeconds`) — matches Redis `SET EX seconds` and mongokit's existing `ttl` semantics. Arc's `ttlMs` was the outlier; the Arc team agreed to align on seconds.
- **Sync-or-async return types preserved** on `CacheAdapter` — memory-backed adapters return synchronously without a microtask hop; Redis adapters return Promises. Consumers `await` either way at no runtime cost.

**Test delta**: 153 → 177 tests (24 new covering HOOK_EVENTS exhaustiveness, pagination TExtra narrowing, and CacheAdapter + stableStringify round-trip).

### Unified `withTransaction` contract — mongokit caught up

The `StandardRepo.withTransaction` contract at `@classytic/repo-core/repository` has always specified `fn: (txRepo: this) => Promise<T>` — the bound-tx shape sqlitekit has implemented since 0.1. Mongokit 3.9 deviated from the contract and passed a raw `ClientSession` instead. Mongokit 3.10 fixes that: its `withTransaction` now hands over a session-threaded proxy repository matching the canonical signature. Cross-kit plugins and apps that depend on `StandardRepo.withTransaction` now work identically against mongokit and sqlitekit — one contract, no kit-specific branches.

The contract docstring in `src/repository/types.ts` was already accurate; this is the mongokit-side implementation catching up. See `@classytic/mongokit` 3.10 release notes for the migration diff — this is a **breaking change for mongokit 3.x users** but repo-core's shape is unchanged.

### Consumed by

- **`@classytic/mongokit`** — `Repository extends RepositoryBase`; hook engine, plugin-order validator, and `HOOK_PRIORITY` sourced from repo-core. Ships its own Mongo-optimized plugins (unchanged from 3.9).
- **`@classytic/sqlitekit`** — extends `RepositoryBase`; ships its own SQLite-optimized plugins at `@classytic/sqlitekit/plugins/{timestamp,soft-delete,multi-tenant,audit,cache}`. Imports `CacheAdapter` + `stableStringify` + `buildTenantScope` from repo-core.
