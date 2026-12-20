import { defineConfig } from 'vitest/config';

/**
 * Tests run in Node against the same Web APIs the Worker uses, with the
 * upstream fetch injected as a fake: no network, no real secrets. The
 * entry point (`src/index.ts`) only wires the real clock, nonce, and
 * fetch into the tested handler, so coverage is measured over the rest
 * of `src/`.
 */
export default defineConfig({
  test: {
    globals: false,
    environment: 'node',
    include: ['test/**/*.test.ts'],
    clearMocks: true,
    restoreMocks: true,
    coverage: {
      provider: 'v8',
      enabled: true,
      reporter: ['text', 'json-summary'],
      include: ['src/**/*.ts'],
      exclude: ['src/index.ts'],
      thresholds: { lines: 80, functions: 80, branches: 80, statements: 80 },
    },
  },
});
