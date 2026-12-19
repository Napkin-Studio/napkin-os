// three stays out of the main bundle (features/set-views.clan, with set-node's guard in set/bundle.test.ts): the studio
// that renders stills (views/studio.ts) is the only file that imports the engine's view, and it is reached only by
// dynamic import (views/send.ts loadStudio).

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const SRC = join(dirname(fileURLToPath(import.meta.url)), '../..')

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f)
    if (statSync(p).isDirectory()) return files(p)
    return /\.(ts|tsx)$/.test(f) && !/\.test\.tsx?$/.test(f) ? [p] : []
  })
}

const staticImports = (text: string) => [...text.matchAll(/^\s*(?:import|export)\s[^'"`;]*?from\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]!)

describe('the stills studio is its own chunk', () => {
  const all = files(SRC).map((p) => ({ path: relative(SRC, p), text: readFileSync(p, 'utf8') })).map((f) => ({ ...f, imports: staticImports(f.text) }))

  it('only set/views/studio.ts imports the engine’s view or renderer (and the room’s Orbit view, set/bundle.test.ts)', () => {
    expect(all.filter((f) => f.imports.some((i) => /set-engine\/src\/(view|render|index)/.test(i))).map((f) => f.path).sort()).toEqual(['set/orbitView.ts', 'set/views/studio.ts'])
  })

  it('nothing imports the studio statically; send.ts loads it by import()', () => {
    expect(all.filter((f) => f.imports.some((i) => /\/studio$/.test(i))).map((f) => f.path)).toEqual([])
    expect(all.find((f) => f.path === 'set/views/send.ts')!.text).toMatch(/import\('\.\/studio'\)/)
  })
})
