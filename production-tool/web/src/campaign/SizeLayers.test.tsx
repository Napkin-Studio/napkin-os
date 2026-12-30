// @vitest-environment happy-dom
// The layers on one relaid size (features/delayering.clan, phase 2c): on the stage (the Layers toggle) each layer is
// outlined at its box on the size, a press on one picks it with the shared layer stage, and a drag reports its new box in
// the size's pixels for Size.placed; in the Booth, "Layers on this size" hides a layer on this size alone and offers
// Reset to plan where the person placed it.

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/blobs', async (orig) => ({ ...(await orig<object>()), getBlob: async () => undefined }))

import type { LayerStack, Size, StackLayer } from '../contracts/types'
import type { Moved } from '../layers/LayerStage'
import { SizeLayersPanel, SizeLayerStage } from './SizeLayers'

const sha = (c: string) => `sha256:${c.repeat(64)}`
const STACK = 'lstack_01JF8Z6Q000000000000000MST'
const L = (k: string) => `layer_01JF8Z6Q00000000000000M${k}`
const stack: LayerStack = { id: STACK, v: 1, field_v: {}, of: { kind: 'format_set', id: 'fset_x' }, w: 1000, h: 1000, source: sha('5') }
const lay = (k: string, rank: string, kind: StackLayer['kind'], box: StackLayer['box'], name: string): StackLayer =>
  ({ id: L(k), v: 1, field_v: {}, stack_id: STACK, rank, kind, name, asset: sha(k.at(-1)!.toLowerCase()), box, rotation: 0, opacity: 1, visible: true, locked: kind === 'background' })
const layers = [lay('0BG', 'a0', 'background', { x: 0, y: 0, w: 1000, h: 1000 }, 'Background'), lay('0PK', 'a1', 'product', { x: 600, y: 200, w: 300, h: 600 }, 'Carton'),
  lay('0HD', 'a2', 'text', { x: 50, y: 400, w: 400, h: 200 }, 'Headline')]
const ms = { stack, layers }
const size = (over: Partial<Size> = {}): Size => ({ id: 'size_01K7C00000000000000000CS01', v: 1, field_v: {}, set_id: 'fset_x', rank: 'a1', format: { pack_id: 'p', pack_version: 'x', format_id: 'uk-96-sheet' },
  aspect: { w: 4000, h: 1000 }, delivery: { width: 4000, height: 1000 }, method: 'relayout', media: 'image', status: 'ready', asset: sha('6'),
  placed: { stack_id: STACK, layers: {} }, ...over })

let root: Root | null = null
let host: HTMLDivElement | null = null
afterEach(() => { act(() => root?.unmount()); host?.remove(); root = null; host = null })
function mount(el: ReturnType<typeof createElement>) {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => root!.render(el))
  return host
}
const pointer = (el: Element, type: string, x: number, y: number) => act(() => {
  el.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0, pointerId: 1, pointerType: 'mouse' }))
})

describe('the layers on a size, on the stage', () => {
  it('outlines each layer at its box (the rule: the master fitted whole in a 4:1) and a drag reports the new box in size pixels', () => {
    const moved: Moved[][] = []
    const picks: string[][] = []
    const el = mount(createElement(SizeLayerStage, { ms, size: size(), w: 400, h: 100, picked: [], onPick: (ids: string[]) => picks.push(ids), onMoved: (m: Moved[]) => moved.push(m) }))
    const stage = el.querySelector('.lyr-sizestage') as HTMLDivElement
    stage.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 100, right: 400, bottom: 100, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect
    const boxes = [...el.querySelectorAll('.lyr-sizebox')] as HTMLElement[]
    expect(boxes.map((b) => b.dataset.name)).toEqual(['Carton', 'Headline'])
    // The carton by the rule: the 1000 px master fitted at 1000 px tall, centred (x 1500), so at x 2100..2400 of 4000.
    expect(boxes[0]!.style.left).toBe('210px')
    // Press on the carton (screen 225, 50 = size 2250, 500), drag 100 screen px right (1000 size px), let go.
    pointer(stage, 'pointerdown', 225, 50)
    pointer(stage, 'pointermove', 275, 50)
    pointer(stage, 'pointermove', 325, 50)
    pointer(stage, 'pointerup', 325, 50)
    expect(moved).toHaveLength(1)
    expect(moved[0]).toEqual([{ id: L('0PK'), box: { x: 3100, y: 200, w: 300, h: 600 }, rotation: 0 }])
    expect(picks.at(-1)).toEqual([L('0PK')])
  })
  it('after a drop the live layers give way once the move is the size\'s placement (the size is then composed in the browser)', () => {
    const props = { ms, w: 400, h: 100, picked: [], onPick: () => undefined, onMoved: () => undefined }
    const el = mount(createElement(SizeLayerStage, { ...props, size: size() }))
    const stage = el.querySelector('.lyr-sizestage') as HTMLDivElement
    stage.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 100, right: 400, bottom: 100, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect
    pointer(stage, 'pointerdown', 225, 50)
    pointer(stage, 'pointermove', 325, 50)
    pointer(stage, 'pointerup', 325, 50)
    const live = () => (el.querySelector('canvas.lyr-stage') as HTMLCanvasElement).dataset.live
    expect(live()).toBe('')
    const placed = { stack_id: STACK, layers: { [L('0PK')]: { box: { x: 3100, y: 200, w: 300, h: 600 }, by: 'person' as const } } }
    act(() => root!.render(createElement(SizeLayerStage, { ...props, size: size({ status: 'making', placed }) })))
    expect(live()).toBeUndefined()
  })
  it('a press on the background picks nothing and moves nothing', () => {
    const moved: Moved[][] = []
    const el = mount(createElement(SizeLayerStage, { ms, size: size(), w: 400, h: 100, picked: [], onPick: () => undefined, onMoved: (m: Moved[]) => moved.push(m) }))
    const stage = el.querySelector('.lyr-sizestage') as HTMLDivElement
    stage.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 100, right: 400, bottom: 100, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect
    pointer(stage, 'pointerdown', 20, 50)
    pointer(stage, 'pointermove', 40, 50)
    pointer(stage, 'pointerup', 40, 50)
    expect(moved).toEqual([])
  })
})

describe('"Layers on this size" in the Booth', () => {
  it('the eye hides a layer on this size; Reset to plan shows where the person placed one', () => {
    const hides: [string, boolean][] = []
    const resets: (string | undefined)[] = []
    const s = size({ placed: { stack_id: STACK, layers: { [L('0PK')]: { box: { x: 3000, y: 0, w: 500, h: 1000 }, by: 'person' } } } })
    const el = mount(createElement(SizeLayersPanel, { ms, size: s, picked: [], onPick: () => undefined, onHide: (id: string, h: boolean) => hides.push([id, h]), onReset: (id?: string) => resets.push(id) }))
    expect([...el.querySelectorAll('.lyr-nm')].map((x) => x.textContent)).toEqual(['Headline', 'Carton'])
    act(() => (el.querySelector('[aria-label="Hide Headline"]') as HTMLButtonElement).click())
    expect(hides).toEqual([[L('0HD'), true]])
    const reset = [...el.querySelectorAll('button')].filter((b) => b.textContent === 'Reset to plan')
    expect(reset).toHaveLength(1)
    act(() => reset[0]!.click())
    expect(resets).toEqual([L('0PK')])
    expect(el.textContent).toContain('Placed by you')
  })
})
