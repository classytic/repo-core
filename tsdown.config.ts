import { defineConfig } from 'tsdown';

export default defineConfig({
  // One entry per public subpath. Object form keeps the output key explicit,
  // so `dist/` mirrors the public subpath map regardless of how many entries exist.
  entry: {
    'hooks/index': 'src/hooks/index.ts',
    'sync/index': 'src/sync/index.ts',
    'operations/index': 'src/operations/index.ts',
    'errors/index': 'src/errors/index.ts',
    'pagination/index': 'src/pagination/index.ts',
    'repository/index': 'src/repository/index.ts',
    'filter/index': 'src/filter/index.ts',
    'update/index': 'src/update/index.ts',
    'query-parser/index': 'src/query-parser/index.ts',
    'context/index': 'src/context/index.ts',
    'cache/index': 'src/cache/index.ts',
    'identity-map/index': 'src/identity-map/index.ts',
    'hash/index': 'src/hash/index.ts',
    'events/index': 'src/events/index.ts',
    'schema/index': 'src/schema/index.ts',
    'testing/index': 'src/testing/index.ts',
    // The idempotency suite alone — the `./testing` barrel also loads the fast-check
    // property suites, which a store package proving only this contract need not install.
    'testing/idempotency': 'src/testing/idempotency-conformance.ts',
    'lookup/index': 'src/lookup/index.ts',
    'tenant/index': 'src/tenant/index.ts',
    'adapter/index': 'src/adapter/index.ts',
    'better-auth/index': 'src/better-auth/index.ts',
    'aggregate/index': 'src/aggregate/index.ts',
    'plugins/index': 'src/plugins/index.ts',
    'lock/index': 'src/lock/index.ts',
    'idempotency/index': 'src/idempotency/index.ts',
    'loader/index': 'src/loader/index.ts',
    'usage/index': 'src/usage/index.ts',
    'cleanup/index': 'src/cleanup/index.ts',
  },
  outputOptions: {
    preserveModules: true,
    preserveModulesRoot: 'src',
  },
  format: 'esm',
  platform: 'neutral',
  target: 'node22',
  fixedExtension: true, // emit `.mjs` / `.d.mts` — matches mongokit / Classytic house style
  // Types only — no declaration maps (no `.d.mts.map` files in the
  // published tarball). Declaration maps only help IDE "go-to-source"
  // during local development of this package; shipped consumers don't
  // need them and they double dist size.
  dts: { sourcemap: false },
  clean: true,
  unbundle: true, // 1:1 src → dist, no shared chunks
  // No source maps either — the runtime code ships as a single compiled
  // artifact per subpath; we have no production debugger that would
  // resolve back to the original `.ts`. Keep the tarball lean.
  sourcemap: false,
  // exports: false — hand-maintain package.json "exports". Auto-generation
  // collapses to a `"."` root entry when there's a single subpath, which
  // violates the no-root-barrel rule. See INFRA.md §4.
  deps: {
    // repo-core is the base every kit layers over, so it must never vendor a sibling —
    // two copies of a `@classytic/*` kernel in one process is a correctness bug (an
    // engine, registry or outbox relay silently gets a second instance), not a size
    // regression, and the build that does it still prints `✔ Build complete`.
    //
    // REGEX, never bare strings: a string in `neverBundle` matches only the EXACT
    // specifier, not subpaths — falsified in ../mongokit/tsdown.config.ts, where
    // `['@classytic/repo-core']` inlined `@classytic/repo-core/filter` wholesale while
    // the glob form `@classytic/repo-core/**` did not help either.
    //
    // `@spinekit/` is listed even though repo-core must never import the spine: a gate
    // that would not fire is cheap, and a gate that stops matching after a scope rename
    // reports success while protecting nothing (commerce/AGENTS.md §"eight things that
    // are NOT a source grep").
    // `vitest` is imported by the `./testing` conformance suites but is
    // deliberately NOT a dependency or a peer — it is the CONSUMER's test
    // runner, and anyone importing `./testing` is by definition inside a vitest
    // suite that already provides it. Declaring it as a peer (even
    // `optional: true`) only suppresses the "missing" error; npm still hard-fails
    // ERESOLVE on a version MISMATCH, so every consumer on a newer vitest broke
    // on install while never importing `./testing` at all. It lives in
    // devDependencies for this package's own tests, which means the bundler
    // would happily inline it — this gate keeps the import external.
    // `fast-check` (the property suites) stays external for the same reason as vitest.
    neverBundle: [/^@classytic\//, /^@spinekit\//, /^vitest$/, /^fast-check$/],
  },
  publint: 'ci-only',
  attw: 'ci-only',
});
