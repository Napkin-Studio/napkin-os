// `npm run bench` (and `npm run bench:baseline` to record bench/baseline.json): what festival v1, v2 and the big
// fuzz plans cost, against the budgets and the recorded baseline. Node only: draw calls are counted as the batches
// the build makes (every batch in view, plus the crowd's), so a camera can only cost less.
import { defineConfig } from 'vitest/config'
import { fileURLToPath } from 'node:url'

export default defineConfig({
  resolve: { alias: [{ find: /^three$/, replacement: fileURLToPath(new URL('../node_modules/three/build/three.module.js', import.meta.url)) }] },
  test: { root: fileURLToPath(new URL('..', import.meta.url)), environment: 'node', include: ['bench/**/*.bench.test.ts'], maxWorkers: 1, testTimeout: 600000 },
})
