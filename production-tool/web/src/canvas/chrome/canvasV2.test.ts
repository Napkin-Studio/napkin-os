// Canvas v2 (features/pt-producer.clan; owner 2026-12-11): the dot grid by zoom, every node's head at a readable size, the
// board's "Made for you" at the board's scale, and fit and reveal clear of the docked run box.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { boardTitleDrawRect, boardTitleRect, TITLE_PX } from '../../../../canvas-engine/src'
import { madeTagAt } from '../boards/boards'
import { bringIntoView } from '../boards/boards'
import { BOOST_MAX, nodeBoost, NODE_TEXT_MIN } from '../nodes/boost'
import type { CanvasAdapter, CanvasElement } from '../core/canvasAdapter'
import { BOX_COLUMN_PX, boxColumn, fitClear, fitTargets } from './boxColumn'
import { gridLook, GRID_MIN_PX } from './grid'
import { CARD_SIZE } from '../boards/layout'

describe('the dot grid by zoom', () => {
  it('is 24 px apart at 100%, never closer than 14 px on screen, and fainter zoomed out', () => {
    expect(gridLook({ scrollX: 0, scrollY: 0, zoom: 1 })).toEqual({ size: 24, x: 0, y: 0, alpha: 1 })
    for (const zoom of [0.66, 0.5, 0.3, 0.15, 0.1]) {
      const g = gridLook({ scrollX: 10, scrollY: -20, zoom })
      expect(g.size).toBeGreaterThanOrEqual(GRID_MIN_PX)
      expect(g.size).toBeLessThan(GRID_MIN_PX * 2)
      expect(g.alpha).toBeLessThan(1)
      expect([g.x, g.y]).toEqual([10 * zoom, -20 * zoom])
    }
    // Further out is never stronger; there is always a faint grid.
    expect(gridLook({ scrollX: 0, scrollY: 0, zoom: 0.3 }).alpha).toBeLessThanOrEqual(gridLook({ scrollX: 0, scrollY: 0, zoom: 0.6 }).alpha)
    expect(gridLook({ scrollX: 0, scrollY: 0, zoom: 0.05 }).alpha).toBe(0.35)
    const css = readFileSync(new URL('./canvas.css', import.meta.url), 'utf8')
    expect(css).toMatch(/--canvas-dot: color-mix\(in srgb, var\(--ink\) calc\(16% \* var\(--grid-o, 1\)\), transparent\)/)
  })
})

describe('every node’s head reads at any zoom that shows it', () => {
  it('never draws under 11 px on screen down to 55%, and grows at most 1.6x', () => {
    expect(nodeBoost(1)).toBe(1)
    expect(nodeBoost(2)).toBe(1)
    expect(nodeBoost(0.3)).toBe(BOOST_MAX)
    for (const zoom of [0.88, 0.75, 0.66, 0.55]) expect(12.5 * nodeBoost(zoom) * zoom).toBeGreaterThanOrEqual(NODE_TEXT_MIN - 1e-9)
    // The cards' heads, the Brief and route heads and the summary lines grow with it; "Made for you" sits in the head.
    const css = readFileSync(new URL('../nodes/nodes.css', import.meta.url), 'utf8')
    for (const sel of ['.node-layer .bl-cardhead {', '.node-layer .bl-cardhead b', '.node-layer .bn-head b', '.node-layer .bl-nb .bl-meta', '.bl-cardhead .bl-made']) {
      const rule = css.slice(css.lastIndexOf(sel))
      expect(rule.slice(0, rule.indexOf('}'))).toMatch(/var\(--boost, 1\)/)
    }
  })
})

describe('a board’s title and its "Made for you" at the board’s scale', () => {
  const board = { x: 100, y: 200, width: 600, height: 400, name: 'Characters' }
  it('draws the title at canvas scale at every zoom; its hit area stays 20 px tall on screen', () => {
    const r = { x: 100, y: 200, w: 600, h: 400, props: { name: 'Characters' } }
    const drawn = boardTitleDrawRect(r)
    expect(drawn).toEqual(boardTitleDrawRect(r))
    expect(drawn.y + drawn.h / 2).toBe(200)
    for (const zoom of [0.2, 0.5, 1]) expect(boardTitleRect(r, zoom).h * zoom).toBeGreaterThanOrEqual(TITLE_PX - 1e-9)
  })
  it('puts the tag just after the drawn title, the same place at every zoom', () => {
    const t = boardTitleDrawRect({ x: 100, y: 200, w: 600, h: 400, props: { name: 'Characters' } })
    expect(madeTagAt(board)).toEqual({ x: t.x + t.w + 6, y: 200 })
  })
})

describe('fit and reveal keep the docked box’s column clear', () => {
  it('fits the work into what is left of the view', () => {
    const b = { minX: 0, minY: 0, w: 1000, h: 500 }
    const vp = { width: 1280, height: 700 }
    const open = fitClear(b, vp, { zoomFactor: 1, clear: { right: BOX_COLUMN_PX } })
    // The box's right edge on screen stops at the column.
    expect((b.minX + b.w + open.scrollX) * open.zoom).toBeCloseTo(1280 - BOX_COLUMN_PX)
    expect((b.minX + open.scrollX) * open.zoom).toBeCloseTo(0)
    const none = fitClear(b, vp, { zoomFactor: 1 })
    expect(none.zoom).toBeGreaterThan(open.zoom)
  })
  it('frames the things on the canvas, never the links between them (a link at 0,0 stretched it)', () => {
    const els = [
      { id: 'n', type: 'rectangle', customData: { kind: 'storyboard', id: 's' } },
      { id: 'l', type: 'arrow', customData: { kind: 'link', id: 'k' } },
      { id: 'p', type: 'arrow', customData: { kind: 'provenance' } },
      { id: 'i', type: 'image' },
      { id: 'a', type: 'arrow' },
    ]
    expect(fitTargets(els).map((e) => e.id)).toEqual(['n', 'i', 'a'])
  })
  it('a box open takes the column; closed, none', () => {
    expect(boxColumn.get()).toBe(0)
    boxColumn.set('producer', true)
    expect(boxColumn.get()).toBe(BOX_COLUMN_PX)
    boxColumn.set('producer', false)
    expect(boxColumn.get()).toBe(0)
  })
  it('reveal moves what is under the column out from under it', () => {
    let view = { zoom: 1, scrollX: 0, scrollY: 0 }
    const fitted: CanvasElement[][] = []
    const canvas = {
      view: () => view,
      visibleBounds: () => ({ minX: -view.scrollX, minY: -view.scrollY, maxX: -view.scrollX + 1280, maxY: -view.scrollY + 700 }),
      fit: (els: CanvasElement[]) => { fitted.push(els) },
    } as unknown as CanvasAdapter
    // In view, but under the box: brought out.
    expect(bringIntoView(canvas, { minX: 1000, minY: 100, maxX: 1200, maxY: 300 }, 0, false, BOX_COLUMN_PX)).toBe(true)
    const [a, z] = fitted[0]
    // The new view's centre is left of the old one: the picture moves left, clear of the column.
    expect((a.x + z.x) / 2).toBeGreaterThan(640)
    // Without the column it was in view already.
    view = { zoom: 1, scrollX: 0, scrollY: 0 }
    expect(bringIntoView(canvas, { minX: 1000, minY: 100, maxX: 1200, maxY: 300 }, 0, false, 0)).toBe(false)
  })
})

describe('new cards at the mock’s widths', () => {
  it('a new Script, Storyboard and Film are 236, 480 and 252 wide (old cards keep their size: a card fills its element)', () => {
    expect([CARD_SIZE.script.w, CARD_SIZE.storyboard.w, CARD_SIZE.video.w]).toEqual([236, 480, 252])
    const css = readFileSync(new URL('../nodes/nodes.css', import.meta.url), 'utf8')
    expect(css).toMatch(/\.node-layer \.bl-card \{ container-type: inline-size; \}/)
    expect(css).toMatch(/@container \(max-width: 300px\)/)
  })
})
