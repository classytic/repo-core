import { defineConfig } from 'vitest/config';

/** Benchmarks run only through `npm run bench`; `vitest run` (vitest.config.ts) never collects them. */
export default defineConfig({
  test: {
    globals: true,
    benchmark: {
      include: ['tests/bench/**/*.bench.ts'],
    },
    testTimeout: 60_000,
    hookTimeout: 30_000,
  },
});
