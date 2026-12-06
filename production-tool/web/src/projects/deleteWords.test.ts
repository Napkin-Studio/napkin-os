// Deleting a project, in one set of words (features/library-trash): the project's own menu says "Move to Trash…" and
// "You can restore it for 30 days".

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { deleteWords, TRASH_HINT, TRASH_LABEL, TRASH_SUB, trashQuestion } from './deleteWords'

describe('the words', () => {
  it('say Trash and 30 days, never "from this browser"', () => {
    expect(TRASH_LABEL).toBe('Move to Trash…')
    expect(TRASH_HINT).toBe('You can restore it for 30 days')
    expect(trashQuestion('Hollow Oak')).toBe('Move “Hollow Oak” to Trash?')
    expect(TRASH_SUB).toBe('You can restore it for 30 days.')
    expect(deleteWords('Hollow Oak')).toBe('Move “Hollow Oak” to Trash? You can restore it for 30 days.')
  })
  it('no menu still carries the stale wording, and the film menu imports the one set', () => {
    const ui = fileURLToPath(new URL('../ui', import.meta.url))
    const src: string[] = []
    const walk = (d: string) => readdirSync(d, { withFileTypes: true }).forEach((e) => { const p = join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.tsx?$/.test(e.name) && !/\.test\./.test(e.name)) src.push(p) })
    walk(ui)
    for (const f of src) expect(readFileSync(f, 'utf8'), f).not.toMatch(/server(’|')s copy is kept/)
    expect(readFileSync(join(ui, 'chrome/DocMenu.tsx'), 'utf8')).toMatch(/TRASH_LABEL/)
  })
})
