// @vitest-environment happy-dom
// The viewport's pointer (UAT 2026-12-21 #534: in Orbit, a drag meant to turn the camera moved and pinned the item under
// it), and what shows when a view cannot draw (#562).

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Built, SetEngine, ViewMode } from './engine'
import { newSet, type SetEntity } from './model'
import { buildItem } from './planView'
import { ViewBoundary } from './SetBoundary'
import { SetViewport, type Tool } from './SetViewport'

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const set = { ...newSet('Show'), items: { walk: { kind: 'deck', at: [0, 0], w: 8, d: 8, rank: 'a0' } } } as unknown as SetEntity
const built = { items: new Map([['walk', buildItem({ ...set.items.walk!, id: 'walk' })]]), issues: [], people: 0, ms: 0 } as Built

/** A view one pixel to the metre, with the item under the left half of the canvas. */
const view = {
  modes: ['plan', 'orbit'], draw: vi.fn(), pick: (x: number) => (x < 100 ? 'walk' : null), ground: (x: number, y: number) => [x, y], screen: (x: number, z: number) => ({ x, y: z }),
  frame: vi.fn(), orbit: vi.fn(), pan: vi.fn(), zoom: vi.fn(), resize: vi.fn(), subscribe: () => () => {}, version: () => 0, stats: vi.fn(), snapshot: vi.fn(), dispose: vi.fn(),
  problem: vi.fn((): string | null => null),
}
const engine = { view: () => view, outline: (it: Parameters<typeof buildItem>[0]) => buildItem(it) } as unknown as SetEngine
const actions = { select: vi.fn(), place: vi.fn(), turn: vi.fn(), resize: vi.fn() }

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  vi.clearAllMocks()
  view.problem.mockReturnValue(null)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks() })

const viewport = (mode: ViewMode, selected: string[], tool: Tool = 'move') => createElement(SetViewport, {
  engine, set, built, tool, frameReq: { n: 0, ids: null }, onView: vi.fn(), actions,
  state: { mode, selected, hover: null, hidden: new Set<string>(), issue: null, lane: 4, dark: false, boxes: false },
})
const show = (mode: ViewMode, selected: string[], tool?: Tool) => act(() => root.render(viewport(mode, selected, tool)))
const drag = (from: [number, number], to: [number, number], init: MouseEventInit = {}) => {
  const c = host.querySelector('canvas')!
  const fire = (type: string, [clientX, clientY]: [number, number]) => act(() => { c.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, clientX, clientY, pointerId: 1, ...init })) })
  fire('pointerdown', from)
  if (to[0] !== from[0] || to[1] !== from[1]) { fire('pointermove', [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2]); fire('pointermove', to) }
  fire('pointerup', to)
}

describe('a drag in Orbit', () => {
  it('on an item that is not selected turns the camera: nothing moves, nothing is selected or pinned', () => {
    show('orbit', [])
    drag([50, 50], [90, 60])
    expect(view.orbit).toHaveBeenCalled()
    expect(actions.place).not.toHaveBeenCalled()
    expect(actions.select).not.toHaveBeenCalled()
  })
  it('the same with Turn and Size', () => {
    for (const tool of ['rotate', 'size'] as const) { show('orbit', [], tool); drag([50, 50], [90, 60]) }
    expect(actions.turn).not.toHaveBeenCalled()
    expect(actions.resize).not.toHaveBeenCalled()
  })
  it('a click on it selects it; a drag then moves it', () => {
    show('orbit', [])
    drag([50, 50], [50, 50])
    expect(actions.select).toHaveBeenCalledWith(['walk'], 'only')
    show('orbit', ['walk'])
    drag([50, 50], [90, 60])
    expect(actions.place).toHaveBeenCalledWith({ walk: { at: [40, 10] } })
    expect(view.orbit).not.toHaveBeenCalled()
  })
  it('on empty ground turns the camera and keeps the selection; a click there clears it', () => {
    show('orbit', ['walk'])
    drag([150, 50], [190, 60])
    expect(view.orbit).toHaveBeenCalled()
    expect(actions.select).not.toHaveBeenCalled()
    drag([150, 50], [150, 50])
    expect(actions.select).toHaveBeenCalledWith([], 'only')
  })
})

describe('a drag in Plan', () => {
  it('still picks up the item under it in one go', () => {
    show('plan', [])
    drag([50, 50], [90, 60])
    expect(actions.select).toHaveBeenCalledWith(['walk'], 'only')
    expect(actions.place).toHaveBeenCalledWith({ walk: { at: [40, 10] } })
  })
})

describe('a view that cannot draw (#562)', () => {
  const report = vi.fn(async () => undefined), go = vi.fn()
  const guarded = () => act(() => root.render(createElement(ViewBoundary, { what: 'The Set\'s orbit view', report, back: { label: 'Go to Plan', go }, children: viewport('orbit', []) })))
  const button = (name: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === name)!
  beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}) })

  it('says so in its place, logs why, and Try again brings it back', () => {
    view.problem.mockReturnValue('boom')
    guarded()
    expect(host.textContent).toContain('This view stopped working')
    expect(host.textContent).toContain('Your set and shots are safe')
    expect(report).toHaveBeenCalledWith(expect.objectContaining({ level: 'error', message: 'The Set\'s orbit view stopped: boom' }))
    view.problem.mockReturnValue(null)
    act(() => button('Try again').click())
    expect(host.querySelector('canvas')).not.toBeNull()
  })
  it('the browser taking the 3D canvas away shows the message, not a blank view; the way back works', () => {
    guarded()
    act(() => { host.querySelector('canvas')!.dispatchEvent(new Event('webglcontextlost')) })
    expect(host.querySelector('[data-view-failed]')).not.toBeNull()
    act(() => button('Go to Plan').click())
    expect(go).toHaveBeenCalled()
  })
})
