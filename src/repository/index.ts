/**
 * Public entry for the `repository` subpath.
 *
 * This is the contract surface — types only, no runtime. Kits import these
 * types to declare conformance; arc imports `MinimalRepo` so its
 * `RepositoryLike` becomes "anything matching this shape."
 *
 * The abstract `RepositoryBase` class lands in a separate subpath later
 * (`@classytic/repo-core/repository/base`) — consumers who want the hook
 * machinery opt in explicitly rather than dragging it through
 * `RepositoryLike`.
 */

/**
 * Re-export the lookup IR from `repository/` too — consumers of
 * `@classytic/repo-core/repository` expect the full contract surface
 * there, and a separate `/lookup` subpath exists for kits that only
 * want the types without the broader contract.
 */
export type {
  LookupPopulateOptions,
  LookupPopulateResult,
  LookupRow,
  LookupSpec,
} from '../lookup/types.js';
/**
 * Re-export of `UpdateInput` for contract-surface convenience. The canonical
 * home is `@classytic/repo-core/update` (which also exports the builders and
 * compilers). Kits may import from either path — they name the same type.
 */
export type { UpdateInput } from '../update/types.js';
export { nestDottedKeys, nestDottedKeysAll } from './agg-output.js';
export {
  type ArchiveOptions,
  type ArchivePort,
  type ArchiveProgress,
  type ArchiveResult,
  type ArchiveSink,
  runChunkedArchive,
} from './archive.js';
export { RepositoryBase, type RepositoryBaseOptions } from './base.js';
export {
  BULK_UPSERT_ERROR_CODES,
  BULK_UPSERT_FAILURE_CODES,
  type BulkUpsertFailureCode,
  type BulkUpsertOptions,
  type BulkUpsertOutcome,
  type BulkUpsertResult,
  type BulkUpsertRowResult,
  bulkUpsertOptionsError,
  summarizeBulkUpsert,
} from './bulk-upsert.js';
export type { AggregateOpsSupport, RepoCapabilities } from './capabilities.js';
export {
  createDistributionGuard,
  type DistributionConfig,
  type DistributionMissHandler,
  filterReferencesKey,
} from './distribution.js';
export {
  STANDARD_REPO_OPTION_KEYS,
  type StandardRepoOptionKey,
} from './options.js';
export {
  PLUGIN_ORDER_CONSTRAINTS,
  type Plugin,
  type PluginFunction,
  type PluginType,
  validatePluginOrder,
} from './plugin-types.js';
export { type PurgePort, runChunkedPurge, type WritingPurgeStrategy } from './purge.js';
export {
  asReadOnlyRepo,
  isReadOnlyRepo,
  type ReadOnlyRepoOptions,
  ReadOnlyRepositoryError,
} from './read-only.js';
export { isTransientError, type RetryPolicy, throwIfAborted, withRetry } from './resilience.js';
export {
  type RetryingTransactionOptions,
  retryingTransaction,
} from './retrying-transaction.js';
export type {
  AggCacheOptions,
  AggDateBucket,
  AggDateBucketInterval,
  AggDateBucketUnit,
  AggExecutionHints,
  AggMeasure,
  AggPaginationRequest,
  AggRequest,
  AggResult,
  AggRow,
  AggTopN,
  AggTopNTies,
  BulkCreateResult,
  BulkWriteOperation,
  BulkWriteResult,
  ChangeEvent,
  ClaimTransition,
  ClaimVersionTransition,
  CursorOptions,
  DeleteManyResult,
  DeleteOptions,
  DeleteResult,
  FacetBucket,
  FacetCounts,
  FacetCountsRequest,
  FacetCountsResult,
  FacetSpec,
  FilterInput,
  FindAllOptions,
  FindOneAndUpdateOptions,
  InferDoc,
  KeysetAggPaginationResult,
  MinimalRepo,
  PaginationParams,
  QueryOptions,
  RepositorySession,
  StandardRepo,
  TenantPurgeOptions,
  TenantPurgeProgress,
  TenantPurgeResult,
  TenantPurgeStrategy,
  TransactionHandle,
  TransitionArgs,
  TransitionMachine,
  UpdateManyResult,
  WatchOptions,
  WriteOptions,
} from './types.js';
