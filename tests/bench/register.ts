import { type BenchRunOptions, test } from 'vitest';

/** One vitest-5 benchmark per test: registers a test that runs `fn` through the test context's `bench`. */
export function bench(name: string, fn: () => unknown, runOptions?: BenchRunOptions): void {
  test(name, async ({ bench: run }) => {
    await run(name, fn).run(runOptions);
  });
}
