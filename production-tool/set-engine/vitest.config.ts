import { defineConfig } from 'vitest/config'

// Unit tests, the golden counts and the contract decisions. The fuzz and the bench have their own configs.
// (Two workers at most: the machine and the CI runner are shared.)
export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    exclude: ['test/fuzz/**'],
    maxWorkers: 2,
    testTimeout: 60_000,
  },
})
