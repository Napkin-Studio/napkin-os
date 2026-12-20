import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

// Unit tests, the golden counts and the contract decisions. The fuzz and the bench have their own configs.
// (Two workers at most: the machine and the CI runner are shared.) `three` is pinned to this package's copy, so the
// prototype's own modules (imported only by test/oracle/record.test.ts) load the same three.
export default defineConfig({
  resolve: { alias: [{ find: /^three$/, replacement: fileURLToPath(new URL('./node_modules/three/build/three.module.js', import.meta.url)) }] },
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    exclude: ['test/fuzz/**'],
    maxWorkers: 2,
    testTimeout: 60_000,
  },
})
