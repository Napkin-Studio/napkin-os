// The Art Director node and screen's pure parts (features/art-director.clan, round 2): the card's rows and
// size, the strip's filter, the stage's picture box, and finding a round-1 Campaign board to convert.
import { describe, expect, it } from 'vitest'
import type { CanvasElement } from '../canvas/core/canvasAdapter'
import type { ProductionDocument, Size } from '../contracts/types'
import { filtered, masterLink, oldBoardOf, setElements, stageBox } from './artDirector'
import { CARD_W, cardGroups, cardSize, miniBox } from './card'

const size = (id: string, format_id: string, w: number, h: number, status?: Size['status'], media: Size['media'] = 'image'): Size => ({
  id, format: { format_id }, delivery: { width: w, height: h }, media, method: 'crop', status,
} as unknown as Size)

const sizes = [
  size('bb', 'uk-48-sheet', 6096, 3048, 'ready'),
  size('feed', 'meta-feed-image-4x5', 1440, 1800, 'look'),
  size('mpu', 'iab-300x250', 300, 250, 'making'),
  size('lead', 'iab-728x90', 728, 90, 'ready'),
  size('film', 'film-16x9', 1920, 1080, 'ready', 'video'),
]

describe('the Art Director card', () => {
  it('has one row per channel, in lane order, films first', () => {
    expect(cardGroups(sizes).map((g) => g.channel)).toEqual(['film', 'social', 'ooh', 'display'])
    expect(cardGroups(sizes).find((g) => g.channel === 'display')!.sizes.map((s) => s.id)).toEqual(['mpu', 'lead'])
  })
  it('is a fixed width and grows a row at a time', () => {
    const one = cardSize([sizes[0]!])
    const four = cardSize(sizes)
    expect(one.w).toBe(CARD_W)
    expect(four.w).toBe(CARD_W)
    expect(four.h - one.h).toBe(3 * 80)
  })
  it('draws a tile at its shape, never wider than the cap', () => {
    expect(miniBox({ delivery: { width: 1440, height: 1800 } } as Size)).toEqual({ w: 35, h: 44 })
    const banner = miniBox({ delivery: { width: 728, height: 90 } } as Size)
    expect(banner.w).toBe(132)
    expect(banner.h).toBe(16)
  })
})

describe('the Art Director screen', () => {
  it('shows every size in lane order, a channel, or only what needs a look', () => {
    expect(filtered(sizes, 'all').map((s) => s.id)).toEqual(['film', 'feed', 'bb', 'mpu', 'lead'])
    expect(filtered(sizes, 'display').map((s) => s.id)).toEqual(['mpu', 'lead'])
    expect(filtered(sizes, 'look').map((s) => s.id)).toEqual(['feed'])
  })
  it('fits the picture to the stage at its own shape', () => {
    expect(stageBox({ delivery: { width: 12192, height: 3048 } } as Size, { w: 800, h: 400 })).toEqual({ w: 800, h: 200 })
    expect(stageBox({ delivery: { width: 1080, height: 1920 } } as Size, { w: 800, h: 400 })).toEqual({ w: 225, h: 400 })
  })
})

describe('a round-1 Campaign board', () => {
  const el = (o: Partial<CanvasElement> & { id: string }): CanvasElement => ({ x: 0, y: 0, width: 10, height: 10, isDeleted: false, ...o } as CanvasElement)
  const doc = {
    format_sets: { fset_1: { id: 'fset_1' } },
    boards: { board_f: { id: 'board_f', purpose: 'formats' }, board_b: { id: 'board_b', purpose: 'brand' } },
  } as unknown as ProductionDocument
  const frame = el({ id: 'fr', customData: { kind: 'board', id: 'board_f' } })
  const brandFrame = el({ id: 'fb', customData: { kind: 'board', id: 'board_b' } })
  const inBoard = el({ id: 'n1', frameId: 'fr', customData: { kind: 'format_set', id: 'fset_1' } })

  it('is found from the set element inside a frame of purpose formats', () => {
    expect(oldBoardOf(inBoard, [frame, inBoard], doc)).toEqual({ frame, boardId: 'board_f' })
  })
  it('is not a card already on the canvas, nor a set inside another board', () => {
    expect(oldBoardOf(el({ id: 'n2', customData: { kind: 'format_set', id: 'fset_1' } }), [frame], doc)).toBeNull()
    expect(oldBoardOf(el({ id: 'n3', frameId: 'fb', customData: { kind: 'format_set', id: 'fset_1' } }), [brandFrame], doc)).toBeNull()
  })
  it('only sets still in the document are Art Director nodes', () => {
    const gone = el({ id: 'n4', customData: { kind: 'format_set', id: 'fset_gone' } })
    expect(setElements([inBoard, gone, frame], doc).map((e) => e.id)).toEqual(['n1'])
  })
})

describe('the master link', () => {
  const d = { refs: { ref_1: { id: 'ref_1', node: 'pic_named', key: 'k' } }, keys: {} } as unknown as ProductionDocument
  it('links a Film node as itself and a named picture as its reference', () => {
    expect(masterLink(d, { kind: 'video', id: 'video_1' }, 'fset_1')).toMatchObject({ from: { kind: 'video', id: 'video_1' }, to: { kind: 'format_set', id: 'fset_1' }, role: 'master' })
    expect(masterLink(d, { kind: 'picture', id: 'pic_named' }, 'fset_1')).toMatchObject({ from: { kind: 'ref', id: 'ref_1' }, role: 'master' })
  })
  it('has none for an unnamed picture', () => {
    expect(masterLink(d, { kind: 'picture', id: 'pic_plain' }, 'fset_1')).toBeNull()
  })
})
