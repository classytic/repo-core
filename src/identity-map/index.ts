/**
 * `@classytic/repo-core/identity-map` — one read per record per unit of work. The host owns the lifetime and injects
 * a resolver; kits honour the plugin's handle in their identity reads. See `./plugin.ts`.
 */
export {
  type IdentityMapHandle,
  type IdentityMapKit,
  type IdentityMapPluginOptions,
  type IdentityMapResolver,
  type IdentityRead,
  type IdentityRow,
  identityMapPlugin,
} from './plugin.js';
export {
  createIdentityMapStore,
  type IdentityMapStats,
  IdentityMapStore,
  type IdentityMapTransaction,
} from './store.js';
