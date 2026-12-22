import { describe, expect, it } from 'vitest'
import type { SetItem } from '../model'
import { applyPatch, planDiff, type DocPlan } from './diff'
import { heedNotes, sizesIn } from './heed'

const plan = (items: Record<string, Partial<SetItem>>): DocPlan => ({
  name: 'Show', version: 4, site: { w: 500, d: 400 },
  items: Object.fromEntries(Object.entries(items).map(([id, it], i) => [id, { rank: `a${i}`, kind: 'stall', ...it } as SetItem])),
})
const base = plan({
  north_track: { kind: 'path', points: [[-63, 0], [63, 0]], width: 6, label: 'North trackway' },
  hall: { kind: 'tent', at: [0, 60], w: 75, d: 30 },
  tap: { kind: 'prop', at: [0, 1], w: 1.2, d: 1.2, pinned: true },
  kiosk: { kind: 'stall', at: [20, 20], w: 3, d: 3 },
})
const notes = (patch: Parameters<typeof applyPatch>[1], o: Parameters<typeof heedNotes>[3] = {}) => {
  const after = applyPatch(base, patch)
  return heedNotes(planDiff(base, after), base, after, o)
}

describe('what to see before applying (UAT 2026-12-21)', () => {
  it('says when a road or a large structure moves, whatever the words say; its look and small things are not named', () => {
    const [n, ...rest] = notes({ set: { north_track: { points: [[-63, -3], [63, -3]] }, kiosk: { at: [21, 20] } } }, { words: 'Get the tap off the trackway' })
    expect(n).toBe('Changes infrastructure: “North trackway” (path: moved 3 m north (126 m long)). Untick what should stay as it is.')
    expect(rest).toEqual([])
    expect(notes({ set: { hall: { yaw: 40 } } })[0]).toContain('“hall” (tent: turned 40° anticlockwise)')
    expect(notes({ remove: ['hall'] })[0]).toContain('“hall” (tent: taken out)')
    expect(notes({ set: { hall: { color: '#ffffff' }, kiosk: { at: [21, 20] } } })).toEqual([])
  })
  it('says how many changes are outside the focus; none when all are in it', () => {
    const patch = { set: { kiosk: { at: [21, 20] as [number, number] } }, add: [{ id: 'bin', kind: 'prop', at: [1, 1] as [number, number] }] }
    expect(notes(patch, { scope: ['kiosk'] })).toEqual(['Your focus was “kiosk”: 1 of the 2 changes are to other items.'])
    expect(notes(patch, { scope: ['kiosk', 'bin'] })).toEqual([])
  })
  it('says when a size asked for is on nothing: a 14 x 8 m bench area made 5.75 x 4 m', () => {
    const area = (w: number, d: number) => ({ add: [{ id: 'benches', kind: 'crowd_zone', zone: { at: [40, 40], w, d }, n: 110 }] })
    const words = 'Add a 14 x 8 m bench area for about 110 seated, near the 75 x 30 m hall'
    expect(notes(area(5.75, 4), { words })).toEqual(['The ask says 14 × 8 m: nothing on the plan is that size with these changes. The sizes it has are in the list below.'])
    expect(notes(area(14, 8), { words })).toEqual([])
    expect(notes(area(8, 14), { words })).toEqual([])
    // a grid's size is made of its pieces, so nothing is claimed of it
    expect(notes({ add: [{ id: 'food', kind: 'stall_grid', at: [0, 100] as [number, number], cols: 6, rows: 2, pitch: 4 }] }, { words })).toEqual([])
  })
  it('reads sizes in metres only', () => {
    expect(sizesIn('14 x 8 m, 75m × 30m, 40 by 15 metres, 3 x 4 stalls, 10 x 2 m²')).toEqual([[14, 8], [75, 30], [40, 15]])
  })
  it('a new site laid out has nothing to heed', () => {
    const empty = plan({}), after = applyPatch(empty, { add: [{ id: 'p', kind: 'path', points: [[0, 0], [9, 0]] }] })
    expect(heedNotes(planDiff(empty, after), empty, after, { layout: true, words: '14 x 8 m' })).toEqual([])
  })
})
