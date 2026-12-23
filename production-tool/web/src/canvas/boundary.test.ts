// Excalidraw was removed (features/pt-cleanup.clan): no file under src names its packages, not an import, a type
// import, a re-export, a dynamic import(), a CSS import or a vi.mock string, and package.json does not depend on
// it. Lint catches the imports; this catches the rest. The name is built at runtime, so there are no exemptions.

import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const NEEDLE = '@' + 'excalidraw'

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = join(dir, d.name)
    return d.isDirectory() ? files(p) : [p]
  })
}

describe('no Excalidraw', () => {
  it('no file under src names its packages', () => {
    const leaks = files(SRC).filter((f) => readFileSync(f, 'utf8').includes(NEEDLE)).map((f) => relative(SRC, f))
    expect(leaks).toEqual([])
  })

  it('the app does not depend on it, and the build has no font plugin or define for it', () => {
    const pkg = JSON.parse(readFileSync(join(SRC, '..', 'package.json'), 'utf8')) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> }
    expect(Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).filter((n) => n.startsWith(NEEDLE))).toEqual([])
    const vite = readFileSync(join(SRC, '..', 'vite.config.ts'), 'utf8')
    expect(vite).not.toMatch(/excalidraw|IS_PREACT/i)
  })
})
