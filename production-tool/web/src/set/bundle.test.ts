// three stays out of the main bundle (features/set-node.clan guard): the Set engine, which builds with three, is
// reached only by dynamic import (set/engine.ts loadSetEngine), and the room loads as its own chunk (SetLayer).
// A source check, so it runs with the unit tests; `npm run build` shows the chunks themselves.

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..')

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f)
    if (statSync(p).isDirectory()) return files(p)
    return /\.(ts|tsx)$/.test(f) && !/\.test\.tsx?$/.test(f) ? [p] : []
  })
}

/** The static imports of a file (import … from '…' and export … from '…'), not import('…'). */
const staticImports = (text: string) => [...text.matchAll(/^\s*(?:import|export)\s[^'"`;]*?from\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]!)

describe('three and the Set engine stay out of the main bundle', () => {
  const all = files(SRC).map((p) => ({ path: relative(SRC, p), imports: staticImports(readFileSync(p, 'utf8')) }))

  it('only set/engineSet.ts imports the engine’s compile and proposal, and nothing imports three', () => {
    const heavy = all.filter((f) => f.imports.some((i) => i === 'three' || i.startsWith('three/') || /set-engine\/src\/(plan\/(compile|proposal)|kit|art)/.test(i)))
    expect(heavy.map((f) => f.path)).toEqual(['set/engineSet.ts'])
  })

  it('the 3D view (set/orbitView.ts, the engine’s SetView) is reached only through set/engineSet.ts', () => {
    const view = all.filter((f) => f.imports.some((i) => /set-engine\/src\/(view|render)/.test(i))).map((f) => f.path)
    expect(view.filter((p) => !p.startsWith('set/views/'))).toEqual(['set/orbitView.ts'])
    expect(all.filter((f) => f.imports.some((i) => /\/orbitView$/.test(i))).map((f) => f.path)).toEqual(['set/engineSet.ts'])
  })

  it('nothing imports set/engineSet.ts statically; the room is a lazy chunk', () => {
    expect(all.filter((f) => f.imports.some((i) => /\/engineSet$/.test(i))).map((f) => f.path)).toEqual([])
    expect(readFileSync(join(SRC, 'set/engine.ts'), 'utf8')).toMatch(/import\('\.\/engineSet'\)/)
    expect(all.filter((f) => f.imports.some((i) => /\/SetRoom$/.test(i))).map((f) => f.path)).toEqual([])
  })
})
