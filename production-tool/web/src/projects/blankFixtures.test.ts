// The blank-film fixtures (contracts/examples/film-*.data.json) the studio shell reads too (features/prod-gallery.clan): the shell keeps its own copy of
// "is this film blank" for its Production page (app/src/shell/nui/productionBlank.ts), and both sides agree on these
// two documents. If a map is added to the document, the blank fixture must gain it, or this test says so.

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { newProjectData } from '../../../clan-store/src/store'
import type { ProductionDocument } from '../contracts/types'
import { hasContent, UNTITLED } from './summary'

const fixture = (name: string) =>
  JSON.parse(readFileSync(new URL(`../../../contracts/examples/${name}.data.json`, import.meta.url), 'utf8')) as ProductionDocument

describe('the blank-film fixtures', () => {
  it('a new blank film has no content, and one shot is content', () => {
    expect(hasContent(fixture('film-blank'))).toBe(false)
    expect(hasContent(fixture('film-one-shot'))).toBe(true)
  })

  it('the blank fixture has every top-level key a new blank film is written with, and the untitled title', () => {
    const made = newProjectData({
      person: { id: 'p_maya001', tenant_id: 'ten_napkin' } as Parameters<typeof newProjectData>[0]['person'],
      title: UNTITLED, newId: (p) => `${p}_x`, now: '2026-12-04T10:00:00Z', blank: true,
    })
    const blank = fixture('film-blank')
    expect(Object.keys(blank).sort()).toEqual(Object.keys(made).sort())
    expect(blank.project.title).toBe(UNTITLED)
  })
})
