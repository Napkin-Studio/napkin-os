// @vitest-environment happy-dom
// A relaid size composed in the browser (owner, 2026-12-07): the master's layers drawn on a canvas as the size places
// them, shown only when every layer it draws is in this browser (until then the size's own picture stays under it), on
// the size's plain colour, and drawn again at once when the placement changes (a hide on this size).

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const here = new Set<string>()
vi.mock('../lib/blobs', async (orig) => ({ ...(await orig<object>()), getBlob: async (sha: string) => (here.has(sha) ? new Blob([sha], { type: 'image/png' }) : undefined) }))

import type { FormatSet, LayerStack, Size, StackLayer } from '../contracts/types'
import { SizeCompose } from './SizeCompose'

const sha = (c: string) => `sha256:${c.repeat(64)}`
const STACK = 'lstack_01JF8Z6Q000000000000000MST'
const L = (k: string) => `layer_01JF8Z6Q00000000000000M${k}`
const stack: LayerStack = { id: STACK, v: 1, field_v: {}, of: { kind: 'format_set', id: 'fset_x' }, w: 1000, h: 1000, source: sha('5') }
const lay = (k: string, rank: string, kind: StackLayer['kind'], box: StackLayer['box'], asset: string): StackLayer =>
  ({ id: L(k), v: 1, field_v: {}, stack_id: STACK, rank, kind, name: kind, asset, box, rotation: 0, opacity: 1, visible: true, locked: kind === 'background' })
const ms = { stack, layers: [lay('0BG', 'a0', 'background', { x: 0, y: 0, w: 1000, h: 1000 }, sha('1')), lay('0PK', 'a1', 'product', { x: 600, y: 200, w: 300, h: 600 }, sha('2'))] }
const set = { id: 'fset_x', master: { kind: 'ref', id: 'r', asset: sha('5'), w: 1000, h: 1000, stack_id: STACK } } as unknown as FormatSet
const size = (over: Partial<Size> = {}): Size => ({ id: 'size_01K7C00000000000000000CS01', v: 1, field_v: {}, set_id: 'fset_x', rank: 'a1', format: { pack_id: 'p', pack_version: 'x', format_id: 'uk-96-sheet' },
  aspect: { w: 4000, h: 1000 }, delivery: { width: 4000, height: 1000 }, method: 'relayout', media: 'image', status: 'making', asset: sha('6'),
  placed: { stack_id: STACK, layers: {} }, ...over })

const drawn: string[][] = []
let root: Root | null = null
let host: HTMLDivElement | null = null
beforeEach(() => {
  here.clear()
  drawn.length = 0
  vi.stubGlobal('createImageBitmap', async (b: Blob) => ({ width: 10, height: 10, src: await b.text() }))
  const ctx = {
    save: () => undefined, restore: () => undefined, translate: () => undefined, rotate: () => undefined,
    clearRect: () => { drawn.push([]) },
    drawImage: (src: { src: string }) => drawn.at(-1)!.push(src.src),
  }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    this.dataset.ctx = '1'
    return new Proxy(ctx, { set: () => true }) as never
  })
})
afterEach(() => { act(() => root?.unmount()); host?.remove(); root = null; host = null; vi.unstubAllGlobals(); vi.restoreAllMocks() })
async function mount(el: ReturnType<typeof createElement>) {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => { root!.render(el) })
  await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
  return host
}
const rerender = async (el: ReturnType<typeof createElement>) => {
  await act(async () => { root!.render(el) })
  await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
}

describe('a relaid size composed in the browser', () => {
  it('shows once every layer is here, on the size\'s plain colour', async () => {
    here.add(sha('1')).add(sha('2'))
    const el = await mount(createElement(SizeCompose, { ms, size: size({ placed: { stack_id: STACK, layers: {}, fill: '#F1E6D2' } }), set, w: 400, h: 100, typed: false }))
    const box = el.querySelector('[data-composed]') as HTMLElement
    expect(box.dataset.ready).toBe('')
    const c = el.querySelector('canvas.cb-compose') as HTMLCanvasElement
    expect(c.style.visibility).toBe('visible')
    expect(c.style.background.toLowerCase()).toMatch(/#f1e6d2|rgb\(241, 230, 210\)/)
    expect([c.width, c.height]).toEqual([400, 100])
  })
  it('stays hidden while a layer is not in this browser: the size\'s own picture shows', async () => {
    here.add(sha('1'))
    const away = { stack, layers: [ms.layers[0]!, { ...ms.layers[1]!, asset: sha('3') }] }
    const el = await mount(createElement(SizeCompose, { ms: away, size: size(), set, w: 400, h: 100, typed: false }))
    expect((el.querySelector('[data-composed]') as HTMLElement).dataset.ready).toBeUndefined()
    expect((el.querySelector('canvas') as HTMLCanvasElement).style.visibility).toBe('hidden')
  })
  it('is drawn again at once when the size hides a layer', async () => {
    here.add(sha('1')).add(sha('2'))
    const el = await mount(createElement(SizeCompose, { ms, size: size(), set, w: 400, h: 100, typed: false }))
    const c = el.querySelector('canvas') as HTMLCanvasElement
    const before = Number(c.dataset.drawn)
    await rerender(createElement(SizeCompose, { ms, size: size({ placed: { stack_id: STACK, layers: { [L('0PK')]: { hidden: true, by: 'person' } } } }), set, w: 400, h: 100, typed: false }))
    expect(Number(c.dataset.drawn)).toBe(before + 1)
    expect(drawn.at(-2)).toEqual([sha('1'), sha('2')])
    expect(drawn.at(-1)).toEqual([sha('1')]) // the carton hidden on this size
  })
})
