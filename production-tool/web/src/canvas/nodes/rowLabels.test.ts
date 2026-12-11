// The Characters and Locations boards' row labels (mock producer-v1; features/pt-producer.clan): one per key with a single
// picture there ("@tom · in 1 shot"), none for a key whose views make a group (its chip says "Maeve · 4 views").
import { describe, expect, it } from 'vitest'
import type { ProductionDocument } from '../../contracts/types'
import type { CanvasElement } from '../core/canvasAdapter'
import { addRef, addShots, planned, snapshotDoc } from '../../test/jobFixtures'
import { castRowLabels, shotsNaming } from './keyGroups'

const pic = (id: string, x: number, y: number, frameId: string | null): CanvasElement =>
  ({ id, type: 'image', x, y, width: 300, height: 375, frameId, customData: { kind: 'gen', id, op: 'generate', parentIds: [], state: 'completed' } }) as unknown as CanvasElement
const frame = (id: string, boardId: string, y = 0): CanvasElement => ({ id, type: 'frame', x: 0, y, width: 1400, height: 1200, customData: { kind: 'board', id: boardId } }) as unknown as CanvasElement

function project() {
  const d = structuredClone(snapshotDoc().get()) as ProductionDocument
  addShots(d, [planned('Maeve pours the tea.'), planned('Old Tom waves from his boat.'), planned('Maeve and Tom at the harbour.')])
  d.boards.b_chars = { id: 'b_chars', v: 1, field_v: {}, title: 'Characters', purpose: 'character', rank: 'a' }
  d.boards.b_locs = { id: 'b_locs', v: 1, field_v: {}, title: 'Locations', purpose: 'location', rank: 'b' }
  d.boards.b_none = { id: 'b_none', v: 1, field_v: {}, title: 'Moodboard', purpose: 'none', rank: 'c' }
  const ref = (key: string, variant: string, node: string, role: 'character' | 'location' = 'character') => Object.assign(addRef(d, key, variant, `sha256:${node.padEnd(64, '0').slice(0, 64)}`, role), { node })
  ref('maeve', 'front', 'm1'); ref('maeve', 'side', 'm2'); ref('tom', 'front', 't1'); ref('harbour', 'wide', 'h1', 'location'); ref('kettle', 'main', 'k1', 'other' as never)
  const els = [frame('f_chars', 'b_chars'), frame('f_locs', 'b_locs', 1400), frame('f_none', 'b_none', 3000),
    pic('m1', 40, 80, 'f_chars'), pic('m2', 380, 80, 'f_chars'), pic('t1', 40, 600, 'f_chars'), pic('h1', 40, 1480, 'f_locs'), pic('k1', 40, 3100, 'f_none')]
  return { d, els }
}

describe('row labels on the cast boards', () => {
  it('labels each key with one picture on a Characters or Locations board, with how many shots name it', () => {
    const { d, els } = project()
    const labels = castRowLabels(els, d).map((r) => [r.key, r.label, r.end]).sort()
    expect(labels).toEqual([['harbour', '@harbour_wide · in 1 shot', false], ['tom', '@tom · in 2 shots', false]])
    // A picture in its board's top row: the label at the row's right end, clear of the board's title chip.
    const top = castRowLabels(els.map((e) => (e.id === 'h1' ? { ...e, y: 1420 } : e)), d).find((r) => r.key === 'harbour')!
    expect(top.end).toBe(true)
  })

  it('counts a shot by the key\'s pictures, its @name or its label', () => {
    const { d } = project()
    expect(shotsNaming(d, 'maeve')).toBe(2)
    expect(shotsNaming(d, 'oldtom', 'Old Tom')).toBe(1)
    expect(shotsNaming(d, 'kettle')).toBe(0)
  })
})
