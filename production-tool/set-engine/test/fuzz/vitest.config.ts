// `npm run fuzz`: the engine's invariant fuzzer in Node (no browser). FUZZ_SEEDS (default 250) random plans from
// gen.js plus the stored corpus (test/golden/corpus.json); the browser bars (long tasks, budgets, the newest build
// on screen) are the acceptance suite's fuzzer (acceptance/fuzz).
import { defineConfig } from 'vitest/config'
import { fileURLToPath } from 'node:url'

export default defineConfig({
  resolve: { alias: [{ find: /^three$/, replacement: fileURLToPath(new URL('../../node_modules/three/build/three.module.js', import.meta.url)) }] },
  test: { root: fileURLToPath(new URL('../..', import.meta.url)), environment: 'node', include: ['test/fuzz/**/*.fuzz.ts'], maxWorkers: 2, testTimeout: 600000 },
})
