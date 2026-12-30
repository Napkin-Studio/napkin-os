#!/usr/bin/env node
// Bundles the Producer's Set worker (production-tool/relay/producer/set/worker/main.ts; features/producer-run-host.clan)
// into one Node file: the engine (src/plan), three, and the needs check the browser uses (web/src/set/needs/check.ts),
// at the commit it is built from. The run's fingerprint holds the file's sha256, so a run never carries on under
// another engine.
//
//   node production-tool/set-engine/scripts/producer-worker.mjs [out.mjs]
//
// Built with this package's own vite (a devDependency already), as an SSR bundle for Node with every import inlined:
// no new dependency. The room's document store (web/src/doc/store.ts) is reached only through model.ts's writers,
// which the worker never calls; it is replaced here by a module whose every export throws, so IndexedDB, the wasm
// store and the editor never enter the bundle. The default out is relay/producer/set/worker/dist/worker.mjs (not
// committed: the relay's Lambda package leaves the folder out, tests/test_deploy_package.py).

import { mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const PT = join(HERE, '..', '..')
const ENTRY = join(PT, 'relay', 'producer', 'set', 'worker', 'main.ts')
const STORE = join(PT, 'web', 'src', 'doc', 'store.ts')
const STUB = '\0producer-worker-no-store'

export async function bundle(out = join(PT, 'relay', 'producer', 'set', 'worker', 'dist', 'worker.mjs')) {
  const require = createRequire(join(HERE, '..', 'package.json'))
  const { build } = await import(require.resolve('vite'))
  out = resolve(out)
  mkdirSync(dirname(out), { recursive: true })
  await build({
    configFile: false,
    logLevel: 'warn',
    root: PT,
    resolve: { alias: [{ find: /^three$/, replacement: join(HERE, '..', 'node_modules', 'three', 'build', 'three.module.js') }] },
    plugins: [{
      name: 'producer-worker-no-store',
      enforce: 'pre',
      async resolveId(source, importer) {
        if (!importer || !/doc\/store(\.ts)?$/.test(source)) return null
        const r = await this.resolve(source, importer, { skipSelf: true })
        return r && r.id === STORE ? STUB : null
      },
      load(id) {
        if (id !== STUB) return null
        return `const no = () => { throw new Error('the document store is not in the Producer worker') }
export const updateDoc = no, systemUpdate = no, emptyDocument = no, idbPersister = no, memoryPersister = no`
      },
    }],
    ssr: { noExternal: true, target: 'node' },
    build: {
      ssr: ENTRY,
      outDir: dirname(out),
      emptyOutDir: false,
      minify: false,
      sourcemap: false,
      target: 'node20',
      rollupOptions: { output: { entryFileNames: out.split('/').pop(), format: 'es', codeSplitting: false } },
    },
  })
  return out
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = await bundle(process.argv[2])
  process.stdout.write(`${out}\n`)
}
