import { defineConfig } from 'vitest/config';

// Is this product fit to deliver under the Gate 0 counterexamples (Issue #1847)? Run on its own, never by `pnpm test` or a shard:
//   pnpm exec vitest run --config tests/service/product-verdict.vitest.config.ts             both halves
//   pnpm exec vitest run --config tests/service/product-verdict.vitest.config.ts tests/unit   the fast half
// It exits 0 only when every contract holds. The ordinary suites pass when the framework catches a known defect; that is a different
// fact, and this command is the one a repair has to turn green. A known defect here is a failure with its codes, never a skip.
export default defineConfig({
  test: {
    include: ['tests/unit/product-verdict.verdict.ts', 'tests/service/product-verdict.verdict.ts'],
    environment: 'node',
    setupFiles: ['tests/support/development-renderer.ts'],
    isolate: true,
    watch: false,
    testTimeout: 60_000,
    hookTimeout: 30_000,
  },
});
