// The canvas controller on a sketch area (features/frame-aspect.clan), over a fake
// CanvasAdapter, a fake runner and the snapshot document store: what Generate sends,
// Fin's ask, the landing, the views' shape, and a person's frame becoming an area.

import { beforeEach, describe, expect, it, vi } from 'vitest'

// No FileReader in node: a picture's data URL is not read here.
vi.mock('./scene', async (importOriginal) => {
  const real = await importOriginal<typeof import('./scene')>()
  return {
    ...real,
    assetData: async (sha: string) => ({ sha256: sha, dataURL: 'data:image/png;base64,', mimeType: 'image/png' }),
    // No createImageBitmap in node: a drawing's picture is kept as exported.
    downscale: async (blob: Blob) => ({ blob, w: 512, h: 512, changed: false }),
  }
})
vi.mock('../jobs/assets', () => ({
  assetRef: async (_relay: unknown, sha: string) => ({ sha256: sha, url: `https://cdn.test/${sha}`, mime: 'image/png' }),
}))

import type { Services } from '../app/context'
import type { Job, JobInput, ProductionDocument } from '../contracts/types'
import { systemUpdate } from '../doc/store'
import { removeSketch, sketchDeleteText } from '../doc/remove'
import { applyFrame, croppedTo } from '../jobs/handlers'
import { putBlobAs } from '../lib/blobs'
import { framesOf, mainStoryboard } from '../model/selectors'
import { snapshotDoc } from '../test/jobFixtures'
import { addFrame, addShots, asset, job as docJob } from '../test/model'
import { answerLocally, LAYOUT_ONLY, SKETCH_ASK, sketchAsk } from '../ui/asks'
import { whereIs } from '../ui/tray'
import { describeWrite } from '../doc/describe'
import { lineage } from '../model/lineage'
import { purposeNode, purposeOf, purposeWords } from '../model/purpose'
import { mockImageSize } from '../relay/mockRender'
import { CanvasController, nodeSize, undoSpot } from './controller'
import type { CanvasAdapter, CanvasAsset, FrameIntent, ImageNodeIntent, RegionExport } from './core/canvasAdapter'
import type { El } from './scene'

type Rec = Record<string, unknown>
const SHA = (c: string) => `sha256:${c.repeat(64)}`

/** CanvasAdapter over plain objects: it records commits and region exports. */
class FakeCanvas implements CanvasAdapter {
  readonly engine = 'own' as const
  els: El[] = []
  commits: { undoable: boolean; n: number }[] = []
  exports: RegionExport[] = []
  assets = new Map<string, CanvasAsset>()
  private n = 0
  elements(opts: { includeDeleted?: boolean } = {}) { return opts.includeDeleted ? [...this.els] : this.els.filter((e) => !e.isDeleted) }
  transact(fn: (els: readonly El[]) => readonly El[], opts: { undoable: boolean }) {
    const els = fn(this.els)
    this.els = [...els]
    this.commits.push({ undoable: opts.undoable, n: els.length })
  }
  gesture<T>(fn: () => T) { return fn() }
  onStep() { return () => {} }
  patch(el: El, fields: Partial<El>) { return { ...el, ...fields } as El }
  childrenOf(id: string) { return this.elements().filter((e) => e.frameId === id) }
  anchors() { return [] }
  setEmphasis() {}
  emphasis() { return {} }
  addAssets(a: CanvasAsset[]) { for (const x of a) this.assets.set(x.sha256, x) }
  imageOf(el: El) {
    if (el.type !== 'image') return null
    const sha = (el as El & { assetSha?: string }).assetSha ?? (el.customData as { asset?: string } | undefined)?.asset ?? null
    return { sha256: sha, loaded: !!sha && this.assets.has(sha) }
  }
  imageDataURL() { return null }
  withAsset(el: El, sha: string) { return { ...el, assetSha: sha, status: 'saved' } as El }
  capabilities() { return { coalesced: false, predicted: false, tilt: false, pressure: false } }
  async exportSvg() { return '<svg/>' }
  serialize() { return { engine: 'own' as const, elements: this.elements(), files: {} } }
  setTheme() {}
  destroy() {}
  private make(o: Rec): El { return { id: `el${++this.n}`, x: 0, y: 0, width: 0, height: 0, isDeleted: false, frameId: null, ...o } as unknown as El }
  imageNode(i: ImageNodeIntent) { return this.make({ type: 'image', ...i, ...(i.id ? { id: i.id } : {}) }) }
  provenanceArrow(i: { origin: { x: number; y: number }; customData: unknown }) { return this.make({ type: 'arrow', x: i.origin.x, y: i.origin.y, points: [[0, 0], [1, 1]], customData: i.customData }) }
  bindArrow(els: readonly El[]) { return [...els] }
  frameAround(i: FrameIntent) { return this.make({ type: 'frame', ...i }) }
  node(i: { id?: string; x: number; y: number; width: number; height: number; customData: unknown }) { return this.make({ type: 'rectangle', ...i }) }
  link(i: { linkId: string }) { return this.make({ type: 'arrow', customData: { kind: 'link', id: i.linkId } }) }
  board(i: { id?: string; x: number; y: number; width: number; height: number; title: string; boardId: string }) {
    return this.make({ type: 'frame', x: i.x, y: i.y, width: i.width, height: i.height, name: i.title, customData: { kind: 'board', id: i.boardId } })
  }
  sketchArea(i: { x: number; y: number; w: number; h: number; sketchId: string }) {
    return this.make({ type: 'rectangle', x: i.x, y: i.y, width: i.w, height: i.h, backgroundColor: '#ffffff', customData: { kind: 'sketch', id: i.sketchId } })
  }
  view() { return { scrollX: 0, scrollY: 0, zoom: 1, offsetLeft: 0, offsetTop: 0, selectedIds: [] } }
  selected: string[] = []
  select(ids: readonly string[]) { this.selected = [...ids] }
  visibleBounds() { return { minX: 0, minY: 0, maxX: 2000, maxY: 2000 } }
  sceneToViewport(p: { x: number; y: number }) { return p }
  viewportToScene(p: { x: number; y: number }) { return p }
  version() { return 0 }
  bounds() { return { minX: 0, minY: 0, maxX: 0, maxY: 0, w: 0, h: 0 } }
  fit() {}
  refresh() {}
  onScroll() { return () => {} }
  onPointer() { return () => {} }
  onViewport() { return () => {} }
  isBusy() { return false }
  setActiveTool() {}
  async exportPng(_els?: readonly El[]) { return new Blob(['png']) }
  async exportRegion(req: RegionExport) { this.exports.push(req); return new Blob([`region ${this.exports.length}`], { type: 'image/png' }) }
}

interface Sent { op: string; input: JobInput; purpose: Rec; jobId: string }

function setup() {
  const canvas = new FakeCanvas()
  const doc = snapshotDoc()
  const sent: Sent[] = []
  const runner = {
    submit: vi.fn(async (op: string, input: JobInput, _parents: string[], purpose: Rec, jobId: string) => {
      sent.push({ op, input, purpose, jobId })
      return jobId
    }),
    cancel: vi.fn(),
  }
  const services = {
    doc, runner, relay: {}, project: { canvasKey: 'k' },
    ui: { get: () => ({ me: { participantId: 'p_1' } }) },
  } as unknown as Services
  const ctrl = new CanvasController(canvas, services)
  return { canvas, doc, sent, ctrl }
}

const stroke = (id: string, x: number, y: number, w = 20, h = 20, frameId: string | null = null) =>
  ({ id, type: 'freedraw', x, y, width: w, height: h, isDeleted: false, frameId, points: [[0, 0], [w, h]] }) as unknown as El
const frame = (id: string, x: number, y: number, w: number, h: number) =>
  ({ id, type: 'frame', x, y, width: w, height: h, isDeleted: false, frameId: null, name: 'Frame' }) as unknown as El
const text = (id: string, x: number, y: number, words: string) =>
  ({ id, type: 'text', x, y, width: 80, height: 20, isDeleted: false, frameId: null, text: words, originalText: words }) as unknown as El

/** A person's 16:9 frame (320×180) with a stroke inside it and one crossing its right edge. */
function withFrame(t: ReturnType<typeof setup>, w = 320, h = 180) {
  t.canvas.els = [frame('F', 0, 0, w, h), stroke('in', 10, 10, 20, 20, 'F'), stroke('cross', w - 10, 40, 300, 10, 'F'), stroke('far', 2000, 2000)]
}

let t: ReturnType<typeof setup>
beforeEach(() => {
  t = setup()
})

describe('a person’s frame used in Generate becomes a sketch area', () => {
  it('in one undo step: the area at its exact bounds, the frame gone, its strokes unframed where they were', async () => {
    withFrame(t)
    await t.ctrl.generate(['F'], 'a jogger in the park')
    const area = t.canvas.els.find((e) => (e.customData as Rec | undefined)?.kind === 'sketch')!
    expect({ x: area.x, y: area.y, w: area.width, h: area.height }).toEqual({ x: 0, y: 0, w: 320, h: 180 })
    expect(t.canvas.els.find((e) => e.id === 'F')!.isDeleted).toBe(true)
    for (const id of ['in', 'cross']) {
      const s = t.canvas.els.find((e) => e.id === id)!
      expect(s.frameId).toBeNull()
    }
    expect(t.canvas.els.find((e) => e.id === 'in')!.x).toBe(10)
    expect(t.canvas.els.find((e) => e.id === 'cross')!.x).toBe(310)
    // The conversion is the first commit and an undoable one; the placing of the result is another.
    expect(t.canvas.commits[0].undoable).toBe(true)
    const sketchId = (area.customData as { id: string }).id
    const row = t.doc.get().sketches[sketchId]
    expect(row).toMatchObject({ aspect: { w: 320, h: 180 }, ratio: '16:9', drawn_by: 'human:p_1' })
  })

  it('the area goes under the strokes it frees: a frame sits after its children, so its own slot would hide the drawing', async () => {
    t.canvas.els = [stroke('before', 5, 5), stroke('in', 10, 10, 20, 20, 'F'), stroke('cross', 310, 40, 300, 10, 'F'), frame('F', 0, 0, 320, 180), stroke('after', 3, 3)]
    await t.ctrl.generate(['F'], 'a jogger in the park')
    const order = t.canvas.els.map((e) => e.id)
    const areaAt = t.canvas.els.findIndex((e) => (e.customData as Rec | undefined)?.kind === 'sketch')
    expect(areaAt).toBeLessThan(order.indexOf('in'))
    expect(areaAt).toBeLessThan(order.indexOf('cross'))
    expect(order.indexOf('before')).toBeLessThan(areaAt)
    expect(order.indexOf('after')).toBeGreaterThan(areaAt)
  })

  it('a stroke in the frame selected alone converts the frame too', async () => {
    withFrame(t)
    await t.ctrl.generate(['in'], 'a jogger')
    expect(t.sent).toHaveLength(1)
    expect(t.sent[0].purpose.for).toBe('sketch')
  })

  it('two areas in one Generate are refused', async () => {
    t.canvas.els = [frame('F', 0, 0, 320, 180), frame('G', 500, 0, 320, 180)]
    await expect(t.ctrl.generate(['F', 'G'], 'x')).rejects.toThrow('Pick one sketch area for one Generate.')
    expect(t.sent).toEqual([])
  })
})

describe('Generate reads the scope of the selection (features/claude-layer.clan item 1)', () => {
  it('the job is sent with the selection as its scope: the sketch area, and a note as its node', async () => {
    withFrame(t)
    t.canvas.els.push(text('T', 1000, 1000, 'warm light'))
    await t.ctrl.generate(['F', 'T'], 'a jogger in the park')
    const runner = (t.ctrl as unknown as { s: { runner: { submit: { mock: { calls: unknown[][] } } } } }).s.runner
    const extras = runner.submit.mock.calls[0][6] as { scopeFrom: { kind: string; id: string }[] }
    const kinds = extras.scopeFrom.map((e) => e.kind)
    expect(kinds).toContain('sketch')
    expect(kinds).toContain('note')
  })
})

describe('Generate on a sketch area', () => {
  it('sends one export of exactly the area as a layout, at its ratio, and makes no drawn frame', async () => {
    withFrame(t)
    await t.ctrl.generate(['F'], 'a jogger in the park')
    const [ex] = t.canvas.exports
    expect(ex.rect).toEqual({ x: 0, y: 0, w: 320, h: 180 })
    expect([...ex.elementIds].sort()).toEqual(['cross', 'in'])
    expect([ex.outW, ex.outH, ex.background]).toEqual([1536, 864, '#ffffff'])
    const [s] = t.sent
    expect(s.op).toBe('generate')
    expect(s.input.ratio).toBe('16:9')
    expect(s.input.aspect).toBeUndefined()
    expect(s.input.text).toBe('a jogger in the park')
    expect(s.input.refs).toHaveLength(1)
    expect(s.input.refs![0]).toMatchObject({ role: 'layout', kind: 'drawing' })
    expect(s.input.refs![0].id).toBe(s.purpose.sketchId)
    expect(t.canvas.els.some((e) => (e.customData as Rec | undefined)?.kind === 'drawn')).toBe(false)
    // The new node sits right of the area at the true shape.
    const gen = t.canvas.els.find((e) => e.id === s.jobId)!
    expect(gen.x).toBeGreaterThan(320)
    expect(gen.height / gen.width).toBeCloseTo(9 / 16, 2)
  })

  it('an area of an exact format shape sends its aspect, not a ratio', async () => {
    withFrame(t, 191, 100)
    await t.ctrl.generate(['F'], 'a banner')
    expect(t.sent[0].input.aspect).toEqual({ w: 191, h: 100 })
    expect(t.sent[0].input.ratio).toBeUndefined()
    expect([t.canvas.exports[0].outW, t.canvas.exports[0].outH]).toEqual([1536, 804])
  })

  it('a ratio named in the words wins over the area’s shape (UAT round 4 F15: "portrait 4:5" in a 16:9 area went 16:9)', async () => {
    withFrame(t)
    await t.ctrl.generate(['F'], 'Key visual, portrait 4:5: the bottle on a worktop')
    const [s] = t.sent
    expect(s.input.ratio).toBe('4:5')
    expect(s.input.aspect).toBeUndefined()
    // The area's drawing still goes as the layout, at the area's own shape.
    expect(s.input.refs![0]).toMatchObject({ role: 'layout', kind: 'drawing' })
    expect([t.canvas.exports[0].outW, t.canvas.exports[0].outH]).toEqual([1536, 864])
    // The new node is placed at the asked shape.
    const gen = t.canvas.els.find((e) => e.id === s.jobId)!
    expect(gen.height / gen.width).toBeCloseTo(5 / 4, 2)
  })

  it('words naming the area’s own ratio change nothing', async () => {
    withFrame(t)
    await t.ctrl.generate(['F'], 'a 16:9 banner')
    expect(t.sent[0].input.ratio).toBe('16:9')
  })

  it('words typed inside the area go as words', async () => {
    withFrame(t)
    t.canvas.els.push(text('label', 40, 120, 'golden hour'))
    await t.ctrl.generate(['F'], '')
    expect(t.sent[0].input.text).toBe('golden hour')
  })
})

describe('The Camera agent’s ask on a sketch with no words and nothing linked', () => {
  it('asks first and sends nothing until it is answered', async () => {
    withFrame(t)
    const r = await t.ctrl.generate(['F'], '')
    expect('ask' in r).toBe(true)
    const ask = (r as { ask: { id: string } }).ask
    const row = t.doc.get().asks[ask.id]
    expect(row).toMatchObject({ crew: 'wren', state: 'open', node: { kind: 'sketch' }, question: { text: 'What is this sketch of?' } })
    expect(row.job_id).toBeUndefined()
    expect(row.question.options.map((o) => o.label)).toEqual(['Use it as a layout only', 'Describe it'])
    expect(t.sent).toEqual([])
    expect(t.canvas.exports).toEqual([])
    // Asking again on the same area finds the open ask, not a second one.
    const area = t.canvas.els.find((e) => (e.customData as Rec | undefined)?.kind === 'sketch')!
    const again = await t.ctrl.generate([area.id], '')
    expect((again as { ask: { id: string } }).ask.id).toBe(ask.id)
    expect(Object.keys(t.doc.get().asks)).toHaveLength(1)
  })

  it('a note linked into the area says what it is: no ask, its words go (UAT round 2 R2-2)', async () => {
    withFrame(t)
    await t.ctrl.generate(['F'], 'first')
    const area = t.canvas.els.find((e) => (e.customData as Rec | undefined)?.kind === 'sketch')!
    const sketchId = (t.sent[0].purpose as { sketchId: string }).sketchId
    await t.doc.update((d) => {
      d.texts = { tx1: { id: 'tx1', v: 1, field_v: {}, node: 'el_t', words: 'a puppy on the sand' } }
      d.links.link_t = { id: 'link_t', v: 1, field_v: {}, from: { kind: 'text', id: 'tx1' }, to: { kind: 'sketch', id: sketchId }, role: 'note' }
    })
    const r = await t.ctrl.generate([area.id], '')
    expect('ask' in r).toBe(false)
    expect(t.sent).toHaveLength(2)
    expect(Object.keys(t.doc.get().asks)).toHaveLength(0)
  })

  it('"Use it as a layout only" goes ahead with no words; "Describe it" sends its words', async () => {
    withFrame(t)
    await t.ctrl.generate(['F'], '')
    const area = t.canvas.els.find((e) => (e.customData as Rec | undefined)?.kind === 'sketch')!
    await t.ctrl.generate([area.id], '', { layoutOnly: true })
    expect(t.sent).toHaveLength(1)
    expect(t.sent[0].input.text).toBeUndefined()
    await t.ctrl.generate([area.id], 'a jogger crossing the path')
    expect(t.sent[1].input.text).toBe('a jogger crossing the path')
    expect(LAYOUT_ONLY).toBe('layout_only')
  })
})

describe('landing a sketch’s frame', () => {
  it('writes frames[id] with sketch_id, cropped_to and the crew, and sizes the node at the true shape', async () => {
    withFrame(t)
    await t.ctrl.generate(['F'], 'a jogger')
    const { jobId, purpose } = t.sent[0]
    const sketchId = purpose.sketchId as string
    await systemUpdate(t.doc, (d) => {
      d.jobs[jobId] = { ...docJob(d, 'generate', [], SHA('e')), id: jobId, purpose: 'sketch', node: { kind: 'sketch', id: sketchId } }
      d.assets[SHA('e')] = asset(SHA('e'), 'image', { w: 1344, h: 756 })
    }, 'sync')
    await putBlobAs(SHA('e'), new Blob(['png'], { type: 'image/png' }))
    const out = { sha256: SHA('e'), url: 'https://cdn.test/out', mime: 'image/png', w: 1344, h: 756, croppedFrom: { w: 1344, h: 768 } }
    await t.ctrl.land({ jobId, op: 'generate', state: 'completed', outputs: [out], kind: 'generated', crew: 'wren' } as unknown as Job)
    const frames = Object.values(t.doc.get().frames)
    expect(frames).toHaveLength(1)
    expect(frames[0]).toMatchObject({ sketch_id: sketchId, cropped_to: { from: { w: 1344, h: 768 }, to: { w: 16, h: 9 } }, crew: 'wren', version: 1, asset: SHA('e') })
    expect(frames[0].shot_id).toBeUndefined()
    const gen = t.canvas.els.find((e) => e.id === jobId)!
    expect(gen.height).toBe(Math.round((gen.width * 756) / 1344))
  })
})

describe('landing a sketch’s frame at the ratio the words asked for (UAT round 4 F15)', () => {
  it('cropped_to names the job’s 4:5, not the 16:9 area', async () => {
    withFrame(t)
    await t.ctrl.generate(['F'], 'Key visual, portrait 4:5')
    const { jobId, purpose } = t.sent[0]
    const sketchId = purpose.sketchId as string
    await systemUpdate(t.doc, (d) => {
      d.jobs[jobId] = { ...docJob(d, 'generate', [], SHA('e')), id: jobId, purpose: 'sketch', node: { kind: 'sketch', id: sketchId } }
      d.assets[SHA('e')] = asset(SHA('e'), 'image', { w: 896, h: 1120 })
    }, 'sync')
    await putBlobAs(SHA('e'), new Blob(['png'], { type: 'image/png' }))
    const out = { sha256: SHA('e'), url: 'https://cdn.test/out', mime: 'image/png', w: 896, h: 1120, croppedFrom: { w: 896, h: 1152 } }
    await t.ctrl.land({ jobId, op: 'generate', state: 'completed', outputs: [out], kind: 'generated', crew: 'wren' } as unknown as Job)
    const [frame] = Object.values(t.doc.get().frames)
    expect(frame.cropped_to).toEqual({ from: { w: 896, h: 1152 }, to: { w: 4, h: 5 } })
  })
})

describe('"Deleted · Undo" lands clear of what is still there (UAT round 4 F16)', () => {
  it('the middle of what went, or just below a card that covers that spot', () => {
    const b = { minX: 0, minY: 0, w: 200, h: 100 }
    expect(undoSpot(b, [])).toEqual({ x: 100, y: 50 })
    expect(undoSpot(b, [{ x: 400, y: 0, width: 100, height: 100 }])).toEqual({ x: 100, y: 50 })
    expect(undoSpot(b, [{ x: 50, y: 20, width: 300, height: 140 }])).toEqual({ x: 100, y: 184 })
  })
  it('deleting an area under the Brief card puts the chip under the card', () => {
    const area = { id: 'A', type: 'rectangle', x: 0, y: 0, width: 320, height: 180, isDeleted: false, frameId: null, customData: { kind: 'sketch', id: 'sketch_1' } } as unknown as El
    const card = { id: 'B', type: 'rectangle', x: 40, y: 20, width: 240, height: 120, isDeleted: false, frameId: null, customData: { kind: 'brief', id: 'brief_1' } } as unknown as El
    t.canvas.els = [area, card]
    const out = t.ctrl.deleteElements(['A'])!
    expect(out.at).toEqual({ x: 160, y: 164 })
  })
})

describe('the board a picture sits on (UAT round 4 F19)', () => {
  it('says the board’s purpose, so naming on the Brand board starts from logo', async () => {
    const bid = 'board_01K7A00000000000000000BRD1'
    await systemUpdate(t.doc, (d) => {
      d.boards = { ...(d.boards ?? {}), [bid]: { id: bid, v: 1, field_v: {}, title: 'Brand', purpose: 'brand', rank: 'a0' } }
    }, 'sync')
    t.canvas.els = [
      { id: 'BF', type: 'frame', x: 0, y: 0, width: 600, height: 400, isDeleted: false, frameId: null, customData: { kind: 'board', id: bid } } as unknown as El,
      { id: 'L', type: 'image', x: 40, y: 40, width: 200, height: 80, isDeleted: false, frameId: 'BF', customData: { kind: 'pic', id: 'node_logo', asset: SHA('l') } } as unknown as El,
      { id: 'X', type: 'image', x: 900, y: 0, width: 200, height: 80, isDeleted: false, frameId: null, customData: { kind: 'pic', id: 'node_free', asset: SHA('x') } } as unknown as El,
    ]
    expect(t.ctrl.boardPurposeOf('node_logo')).toBe('brand')
    expect(t.ctrl.boardPurposeOf('node_free')).toBeUndefined()
  })
})

/** Maya's front (896×1120), named, on the canvas as node_f. */
async function mayaFront(t: ReturnType<typeof setup>) {
  await systemUpdate(t.doc, (d: ProductionDocument) => {
    d.assets[SHA('f')] = asset(SHA('f'), 'image', { w: 896, h: 1120, origin: 'generated' })
    const kid = 'key_01K7A00000000000000000KEY1'
    d.keys[kid] = { id: kid, v: 1, field_v: {}, key: 'maya', role: 'character' }
    const rid = 'ref_01K7A00000000000000000REF1'
    d.refs[rid] = { id: rid, v: 1, field_v: {}, key: 'maya', variant: 'front', role: 'character', asset: SHA('f'), node: 'node_f' }
  }, 'sync')
  t.canvas.els = [{ id: 'Fr', type: 'image', x: 0, y: 0, width: 300, height: 375, isDeleted: false, frameId: null, customData: { kind: 'pic', id: 'node_f', asset: SHA('f') } } as unknown as El]
}

describe('the shape of a Generate without an area, and of the views', () => {
  it('a picture’s shape snapped to the nearest of the four; words only, the storyboard’s ratio', async () => {
    await systemUpdate(t.doc, (d) => { d.assets[SHA('p')] = asset(SHA('p'), 'image', { w: 600, h: 800, origin: 'uploaded' }) }, 'sync')
    t.canvas.els = [{ id: 'P', type: 'image', x: 0, y: 0, width: 300, height: 400, isDeleted: false, frameId: null, customData: { kind: 'pic', id: 'node_p', asset: SHA('p') } } as unknown as El]
    await t.ctrl.generate(['P'], 'in red')
    expect(t.sent[0].input.ratio).toBe('4:5')
    await t.ctrl.generate([], 'a lighthouse at dusk')
    expect(t.sent[1].input.ratio).toBe(mainStoryboard(t.doc.get())?.ratio ?? '16:9')
    expect(JSON.stringify(t.sent.map((s) => s.input))).not.toContain("'4:5' as const")
  })

  it('a ratio the person wrote wins over the linked picture’s shape and the storyboard’s (UAT round 3: "4:5" came out 16:9)', async () => {
    await systemUpdate(t.doc, (d) => { d.assets[SHA('w')] = asset(SHA('w'), 'image', { w: 1600, h: 900, origin: 'uploaded' }) }, 'sync')
    t.canvas.els = [{ id: 'W', type: 'image', x: 0, y: 0, width: 320, height: 180, isDeleted: false, frameId: null, customData: { kind: 'pic', id: 'node_w', asset: SHA('w') } } as unknown as El]
    await t.ctrl.generate(['W'], 'Key visual, 4:5 portrait poster: the bag on a table')
    expect(t.sent[0].input.ratio).toBe('4:5')
    await t.ctrl.generate([], 'a square 1:1 sticker of a lighthouse')
    expect(t.sent[1].input.ratio).toBe('1:1')
    await t.ctrl.generate(['W'], 'at 3:45 pm, in red')
    expect(t.sent[2].input.ratio).toBe('16:9')
  })

  it('the views send the front’s own aspect', async () => {
    await systemUpdate(t.doc, (d: ProductionDocument) => {
      d.assets[SHA('f')] = asset(SHA('f'), 'image', { w: 896, h: 1120, origin: 'generated' })
      const kid = 'key_01K7A00000000000000000KEY1'
      d.keys[kid] = { id: kid, v: 1, field_v: {}, key: 'maya', role: 'character' }
      const rid = 'ref_01K7A00000000000000000REF1'
      d.refs[rid] = { id: rid, v: 1, field_v: {}, key: 'maya', variant: 'front', role: 'character', asset: SHA('f'), node: 'node_f' }
    }, 'sync')
    t.canvas.els = [{ id: 'Fr', type: 'image', x: 0, y: 0, width: 300, height: 375, isDeleted: false, frameId: null, customData: { kind: 'pic', id: 'node_f', asset: SHA('f') } } as unknown as El]
    await t.ctrl.makeViews('maya', ['side'])
    expect(t.sent[0].op).toBe('view')
    expect(t.sent[0].input.aspect).toEqual({ w: 896, h: 1120 })
    expect(t.sent[0].input.ratio).toBeUndefined()
    // Who the views are of (UAT round 1 IMG-11): the relay sends a character's front as a person.
    expect(t.sent[0].input.subject).toEqual({ role: 'character', name: 'maya' })
  })

  it('every view is written down before any is answered: a reload mid-way left the others never sent (2026-10-15)', async () => {
    await mayaFront(t)
    // The first answer never comes (the page closes while Wren directs it).
    t.ctrl['s'].runner.submit = vi.fn((op: string, input: JobInput, _p: string[], purpose: Rec, jobId: string) => {
      t.sent.push({ op, input, purpose, jobId })
      return new Promise<string>(() => {})
    }) as never
    void t.ctrl.makeViews('maya')
    await vi.waitFor(() => expect(t.sent.map((x) => x.input.view)).toEqual(['three-quarter', 'side', 'back']))
    const gens = t.canvas.els.filter((e) => (e.customData as { kind?: string } | undefined)?.kind === 'gen').map((e) => e.id)
    expect(t.sent.map((x) => x.jobId)).toEqual(gens)
  })

  it('a placeholder nothing is making is asked of the relay; one that never started is made into itself', async () => {
    await mayaFront(t)
    const adopt = vi.fn(async () => 'unstarted' as const)
    Object.assign(t.ctrl['s'].runner, { adopt, liveInfo: () => undefined })
    t.canvas.els.push({ id: 'job_side', type: 'image', x: 400, y: 0, width: 300, height: 375, isDeleted: false, frameId: null, status: 'pending',
      customData: { kind: 'gen', id: 'job_side', op: 'view', parentIds: ['node_f'], state: 'queued', view: 'side' } } as unknown as El)
    expect(await t.ctrl.recoverPlaceholders()).toBe(1)
    expect(adopt).toHaveBeenCalledWith('job_side', ['node_f'])
    await t.ctrl.remakeView('job_side')
    expect(t.sent).toHaveLength(1)
    expect(t.sent[0]).toMatchObject({ op: 'view', jobId: 'job_side', purpose: { for: 'canvas' } })
    expect(t.sent[0].input).toMatchObject({ view: 'side', aspect: { w: 896, h: 1120 } })
  })

  it('a node’s size keeps 300 wide, at most 400 tall', () => {
    expect(nodeSize({ w: 16, h: 9 })).toEqual({ w: 300, h: 169 })
    expect(nodeSize({ w: 4, h: 5 })).toEqual({ w: 300, h: 375 })
    expect(nodeSize({ w: 9, h: 16 })).toEqual({ w: 225, h: 400 })
  })
})

describe('a view made again takes back its name (owner, 2026-10-15: no Stack, no link to the Script)', () => {
  const KID = 'key_01K7A00000000000000000KEY1'
  const view = (id: string, v: string, asset?: string) => ({ id, type: 'image', x: 400, y: 0, width: 300, height: 375, isDeleted: false, frameId: null,
    customData: { kind: 'gen', id, op: 'view', parentIds: ['node_f'], state: asset ? 'completed' : 'running', view: v, ...(asset ? { asset } : {}) } }) as unknown as El
  async function named(sideNode: string) {
    await systemUpdate(t.doc, (d: ProductionDocument) => {
      d.keys[KID] = { id: KID, v: 1, field_v: {}, key: 'maya', role: 'character' }
      d.refs.ref_01K7A00000000000000000REF1 = { id: 'ref_01K7A00000000000000000REF1', v: 1, field_v: {}, key: 'maya', variant: 'front', role: 'character', asset: SHA('f'), node: 'node_f' }
      d.refs.ref_01K7A00000000000000000REF2 = { id: 'ref_01K7A00000000000000000REF2', v: 1, field_v: {}, key: 'maya', variant: 'side', role: 'character', asset: SHA('o'), node: sideNode }
    }, 'sync')
    t.canvas.els = [{ id: 'Fr', type: 'image', x: 0, y: 0, width: 300, height: 375, isDeleted: false, frameId: null, customData: { kind: 'pic', id: 'node_f', asset: SHA('f') } } as unknown as El]
  }
  const sideRef = () => Object.values(t.doc.get().refs).filter((r) => r.key === 'maya' && r.variant === 'side')

  it('the name of a deleted view moves to the new one, on open as on landing', async () => {
    await named('job_old')
    t.canvas.els.push(view('job_new', 'side', SHA('n')))
    expect(t.ctrl.claimViewNames()).toBe(1)
    await vi.waitFor(() => expect(sideRef().map((r) => r.node)).toEqual(['job_new']))
    expect(sideRef()[0].asset).toBe(SHA('n'))
  })

  it('a name a picture on the canvas still holds stays; an unfinished view takes none', async () => {
    await named('job_old')
    t.canvas.els.push(view('job_old', 'side', SHA('o')), view('job_new', 'side', SHA('n')), view('job_back', 'back'))
    expect(t.ctrl.claimViewNames()).toBe(0)
    expect(sideRef().map((r) => r.node)).toEqual(['job_old'])
  })
})

describe('deleting a sketch area takes the ink drawn in it (owner, 2026-10-15)', () => {
  it('its strokes go with it; ink elsewhere and on another frame stays', () => {
    const area = { id: 'A', type: 'rectangle', x: 0, y: 0, width: 320, height: 180, isDeleted: false, frameId: null, customData: { kind: 'sketch', id: 'sketch_1' } } as unknown as El
    t.canvas.els = [area, stroke('in', 40, 40), stroke('far', 900, 900), frame('F', 600, 0, 200, 200), stroke('framed', 650, 50, 20, 20, 'F')]
    expect(t.ctrl.deletable([area]).map((e) => e.id).sort()).toEqual(['A', 'in'])
  })
})

describe('an area’s lifecycle', () => {
  it('deleting it removes sketches[id]; the frames made from it stay without their sketch_id', async () => {
    withFrame(t)
    await t.ctrl.generate(['F'], 'a jogger')
    const sketchId = t.sent[0].purpose.sketchId as string
    await systemUpdate(t.doc, (d) => {
      const out = { sha256: SHA('a'), url: 'https://x', mime: 'image/png', w: 1344, h: 756, croppedFrom: { w: 1344, h: 768 } }
      d.frames['frame_01K7A00000000000000000FRM1'] = {
        id: 'frame_01K7A00000000000000000FRM1', v: 1, field_v: {}, sketch_id: sketchId, version: 1, kind: 'generated', asset: SHA('a'), crew: 'wren',
        cropped_to: croppedTo(out as never, { w: 16, h: 9 }),
      }
    }, 'sync')
    const d = structuredClone(t.doc.get())
    const r = removeSketch(d, sketchId)
    expect(d.sketches[sketchId]).toBeUndefined()
    expect(d.frames['frame_01K7A00000000000000000FRM1'].sketch_id).toBeUndefined()
    expect(r.note).toBe('the 1 frame made from it stay')
    expect(sketchDeleteText(2)).toBe('Delete this sketch area? The 2 frames made from it stay.')
    expect(sketchDeleteText(1)).toBe('Delete this sketch area? The frame made from it stays.')
  })

  it('the canvas sync takes the row out when the area goes and puts it back when it comes back', async () => {
    withFrame(t)
    await t.ctrl.generate(['F'], 'a jogger')
    const sketchId = t.sent[0].purpose.sketchId as string
    const area = t.canvas.els.find((e) => (e.customData as Rec | undefined)?.kind === 'sketch')!
    t.canvas.els = t.canvas.els.map((e) => (e.id === area.id ? ({ ...e, isDeleted: true } as El) : e))
    await t.ctrl.sync.sketches(t.canvas.els)
    expect(t.doc.get().sketches[sketchId]).toBeUndefined()
    t.canvas.els = t.canvas.els.map((e) => (e.id === area.id ? ({ ...e, isDeleted: false } as El) : e))
    await t.ctrl.sync.sketches(t.canvas.els)
    expect(t.doc.get().sketches[sketchId]).toMatchObject({ ratio: '16:9' })
  })
})

describe('storyboard frames', () => {
  it('a cropped frame writes cropped_to; framesOf ignores frames with no shot', async () => {
    const d = t.doc.get()
    const draft = structuredClone(d)
    const [shot] = addShots(draft, 1)
    const out = { sha256: SHA('b'), url: 'https://x', mime: 'image/png', w: 756, h: 1344, croppedFrom: { w: 768, h: 1344 } }
    const f = applyFrame(draft, { jobId: 'job_01K7A00000000000000000JOB1', op: 'frame', outputs: [out], kind: 'generated' } as unknown as Job, { shotId: shot.id })!
    expect(f.cropped_to).toEqual({ from: { w: 768, h: 1344 }, to: { w: 9, h: 16 } })
    const g = addFrame(draft, shot, SHA('c'))
    expect(g.cropped_to).toBeUndefined()
    draft.frames['frame_01K7A00000000000000000SKF1'] = { id: 'frame_01K7A00000000000000000SKF1', v: 1, field_v: {}, version: 1, kind: 'generated', asset: SHA('d'), crew: 'wren' }
    expect(framesOf(draft, shot.id).map((x) => x.id).sort()).toEqual([f.id, g.id].sort())
  })
})

describe('what the document says about sketches', () => {
  it('a sketch job’s purpose round-trips through the document', () => {
    const p = { for: 'sketch' as const, sketchId: 'sketch_01K7A00000000000000000SK01' }
    const d = t.doc.get()
    expect(purposeWords(p)).toBe('sketch')
    expect(purposeNode(d, p, 'job_x')).toEqual({ kind: 'sketch', id: p.sketchId })
    expect(purposeOf({ purpose: 'sketch', node: { kind: 'sketch', id: p.sketchId }, inputs: [] })).toEqual(p)
    expect(purposeOf({ purpose: 'sketch', node: { kind: 'shot', id: 'shot_1' }, inputs: [] })).toBeNull()
    expect(whereIs({ op: 'generate' }, { ...p } as never)).toEqual({ stage: 'character' })
  })

  it('a frame made from a sketch hangs under the sketch’s decision in the tree', () => {
    const docId = 'doc_1'
    const d = structuredClone(t.doc.get())
    const sk = 'sketch_01K7A00000000000000000SK01'
    const fr = 'frame_01K7A00000000000000000FR01'
    d.sketches[sk] = { id: sk, v: 1, field_v: {}, aspect: { w: 16, h: 9 }, ratio: '16:9', drawn_by: 'human:p_1' }
    d.frames[fr] = { id: fr, v: 1, field_v: {}, sketch_id: sk, version: 1, kind: 'generated', asset: SHA('a'), crew: 'wren' }
    const chain = [
      { id: 'd_2', agent: 'wren', action: 'render frames[v1] from the sketch', timestamp: '2026-10-13T10:01:00Z', targets: [`${docId}#frames[${fr}]`] },
      { id: 'd_1', agent: 'human:p_1', action: 'create sketch area 16:9', timestamp: '2026-10-13T10:00:00Z', targets: [`${docId}#sketches[${sk}]`] },
    ]
    const tree = lineage(chain, d, docId)
    expect(tree.byId.get('d_2')!.parent).toBe('d_1')
  })

  it('the chain says what happened to an area, its ask and the answer', () => {
    const before = t.doc.get()
    const after = structuredClone(before)
    const sk = 'sketch_01K7A00000000000000000SK01'
    after.sketches[sk] = { id: sk, v: 1, field_v: {}, aspect: { w: 191, h: 100 }, drawn_by: 'human:p_1' }
    expect(describeWrite('sketch area', before, after)?.action).toBe('create sketch area 191:100')
    const ask = sketchAsk(sk)
    const asked = structuredClone(after)
    asked.asks[ask.id] = ask
    expect(describeWrite(SKETCH_ASK, after, asked)?.action).toBe('ask What is this sketch of?')
    const answered = structuredClone(asked)
    answered.asks[ask.id] = { ...ask, state: 'answered', answers: [{ option_id: LAYOUT_ONLY, by: 'human:p_1', at: '2026-10-13T10:00:00Z' }] }
    expect(describeWrite('answer', asked, answered)).toMatchObject({ action: 'answer What is this sketch of?', rationale: expect.stringContaining('Use it as a layout only') })
  })

  it('an ask with no job is answered in the document, as the person', async () => {
    withFrame(t)
    const r = await t.ctrl.generate(['F'], '')
    const ask = (r as { ask: { id: string } }).ask
    await answerLocally(t.doc, ask.id, { text: 'a jogger' }, 'human:p_1', '2026-10-13T10:00:00Z')
    expect(t.doc.get().asks[ask.id]).toMatchObject({ state: 'answered', answers: [{ text: 'a jogger', by: 'human:p_1', at: '2026-10-13T10:00:00Z' }] })
  })

  it('the browser-only mock draws the cropped size and says what it was cut from', () => {
    expect(mockImageSize({ ratio: '16:9' }, { w: 768, h: 1024 })).toEqual({ w: 1344, h: 756, croppedFrom: { w: 1344, h: 768 } })
    expect(mockImageSize({ aspect: { w: 9, h: 16 } }, { w: 768, h: 1024 })).toEqual({ w: 756, h: 1344, croppedFrom: { w: 768, h: 1344 } })
    expect(mockImageSize({ ratio: '1:1' }, { w: 768, h: 1024 })).toEqual({ w: 1024, h: 1024 })
    expect(mockImageSize({}, { w: 768, h: 1024 })).toEqual({ w: 768, h: 1024 })
  })
})

describe('a resized area keeps its shape', () => {
  it('is put back on its aspect as one system write, and a correct one is left alone', async () => {
    withFrame(t)
    await t.ctrl.generate(['F'], 'a jogger')
    const area = t.canvas.els.find((e) => (e.customData as Rec | undefined)?.kind === 'sketch')!
    t.canvas.els = t.canvas.els.map((e) => (e.id === area.id ? ({ ...e, width: 640, height: 200 } as El) : e))
    const commits = t.canvas.commits.length
    expect(t.ctrl.lockAreas()).toBe(1)
    const now = t.canvas.els.find((e) => e.id === area.id)!
    expect({ x: now.x, y: now.y, w: now.width, h: now.height }).toEqual({ x: 0, y: 0, w: 640, h: 360 })
    expect(t.canvas.commits.slice(commits)).toEqual([{ undoable: false, n: t.canvas.els.length }])
    expect(t.ctrl.lockAreas()).toBe(0)
  })
})

describe('loose strokes become a Drawing', () => {
  it('Generate leaves the new Drawing selected, not its strokes (features/container-select.clan)', async () => {
    t.canvas.els = [stroke('a', 100, 100), stroke('b', 140, 120)]
    await t.ctrl.generate(['a', 'b'], 'a jogger')
    const drawn = t.canvas.els.find((e) => (e.customData as Rec | undefined)?.kind === 'drawn')!
    expect(t.canvas.selected).toEqual([drawn.id])
    expect(t.canvas.els.filter((e) => e.frameId === drawn.id).map((e) => e.id).sort()).toEqual(['a', 'b'])
    expect(t.sent).toHaveLength(1)
  })

  it('an unnamed drawing, generated image or picture goes as role other, never a character (pt-dex-context)', async () => {
    t.canvas.els = [stroke('a', 100, 100), stroke('b', 140, 120)]
    await t.ctrl.generate(['a', 'b'], 'a bottle of olive oil')
    expect(t.sent[0].input.refs).toEqual([expect.objectContaining({ role: 'other', kind: 'drawing' })])
    await systemUpdate(t.doc, (d) => { d.assets[SHA('g')] = asset(SHA('g'), 'image', { w: 600, h: 800, origin: 'generated' }) }, 'sync')
    t.canvas.els = [{ id: 'G', type: 'image', x: 0, y: 0, width: 300, height: 400, isDeleted: false, frameId: null, customData: { kind: 'gen', id: 'node_g', op: 'generate', parentIds: [], state: 'completed', asset: SHA('g') } } as unknown as El]
    await t.ctrl.generate(['G'], 'the same lamp, in brass')
    expect(t.sent[1].input.refs).toEqual([expect.objectContaining({ role: 'other', kind: 'generated' })])
  })

  it('counts people and things against the model before anything is uploaded (pt-canvas-r1 IMG-6/7/8)', async () => {
    await systemUpdate(t.doc, (d) => { for (const c of 'pqrstu') d.assets[SHA(c)] = asset(SHA(c), 'image', { w: 600, h: 800, origin: 'uploaded' }) }, 'sync')
    t.canvas.els = [...'pqrstu'].map((c, i) => ({ id: c.toUpperCase(), type: 'image', x: i * 320, y: 0, width: 300, height: 400, isDeleted: false, frameId: null, customData: { kind: 'pic', id: `node_${c}`, asset: SHA(c) } } as unknown as El))
    const upload = vi.fn()
    ;(t.ctrl as unknown as { s: { relay: unknown } }).s.relay = { upload }
    await expect(t.ctrl.generate(['P', 'Q', 'R', 'S', 'T', 'U'], 'a still life', { limits: { max: 14, characters: 5, objects: 4 } }))
      .rejects.toThrow('This model takes at most 4 things (objects, drawings, layouts); 6 are ticked as things. Untick 2.')
    await expect(t.ctrl.generate(['P', 'Q'], 'two friends', { limits: { max: 14, characters: 1, objects: 9 }, people: ['node_p', 'node_q'] }))
      .rejects.toThrow(/at most 1 person \(characters\); 2 are ticked as people/)
    await expect(t.ctrl.generate(['P', 'Q', 'R'], 'x', { limits: { max: 2, characters: 2 } })).rejects.toThrow('This model takes at most 2 pictures at once; 3 are ticked. Untick 1.')
    expect(upload).not.toHaveBeenCalled()
    expect(t.sent).toHaveLength(0)
  })

  it('an unnamed picture marked as a person goes as a character', async () => {
    await systemUpdate(t.doc, (d) => { d.assets[SHA('g')] = asset(SHA('g'), 'image', { w: 600, h: 800, origin: 'generated' }) }, 'sync')
    t.canvas.els = [{ id: 'G', type: 'image', x: 0, y: 0, width: 300, height: 400, isDeleted: false, frameId: null, customData: { kind: 'gen', id: 'node_g', op: 'generate', parentIds: [], state: 'completed', asset: SHA('g') } } as unknown as El]
    await t.ctrl.generate(['G'], 'her, at the cafe', { people: ['node_g'] })
    expect(t.sent[0].input.refs).toEqual([expect.objectContaining({ id: 'node_g', role: 'character', kind: 'generated' })])
  })

  it('a Drawing whose strokes changed gets a new picture; moving it whole does not', async () => {
    t.canvas.exportPng = async (els: readonly El[]) => new Blob([els.map((e) => `${e.id}@${e.x - Math.min(...els.map((x) => x.x))}`).join(' ')], { type: 'image/png' })
    t.canvas.els = [stroke('a', 100, 100), stroke('b', 140, 120)]
    await t.ctrl.generate(['a', 'b'], 'a jogger')
    const id = t.canvas.els.find((e) => (e.customData as Rec | undefined)?.kind === 'drawn')!.id
    const asset = () => (t.canvas.els.find((e) => e.id === id)!.customData as { asset: string }).asset
    await t.ctrl.refreshDrawings()
    const first = asset()
    // The whole Drawing moved: the same picture.
    t.canvas.els = t.canvas.els.map((e) => (e.id === id || e.frameId === id ? ({ ...e, x: e.x + 50 } as El) : e))
    await t.ctrl.refreshDrawings()
    expect(asset()).toBe(first)
    // One stroke left it: a new picture, made of the stroke that stayed.
    t.canvas.els = t.canvas.els.map((e) => (e.id === 'b' ? ({ ...e, frameId: null, x: 900 } as El) : e))
    await t.ctrl.refreshDrawings()
    expect(asset()).not.toBe(first)
    expect(t.canvas.commits.at(-1)).toMatchObject({ undoable: false })
  })
})

describe('a canvas picture shows its current version (edit-canvas-pictures)', () => {
  it('puts the version picked on the element, in place and at its width, never as a canvas undo step', async () => {
    const node = 'node_pic01'
    t.canvas.els = [{ id: 'P', type: 'image', x: 40, y: 60, width: 300, height: 400, isDeleted: false, frameId: null, assetSha: SHA('a'),
      customData: { kind: 'pic', id: node, asset: SHA('a') } } as unknown as El]
    await putBlobAs(SHA('b'), new Blob(['b'], { type: 'image/png' }))
    await systemUpdate(t.doc, (d) => {
      d.assets[SHA('b')] = asset(SHA('b'), 'image', { w: 600, h: 600 })
      d.frames.frame_v1 = { id: 'frame_v1', v: 1, field_v: {}, node, picked_at: '2026-10-15T10:00:00Z', version: 1, kind: 'original', asset: SHA('a') }
      d.frames.frame_v2 = { id: 'frame_v2', v: 1, field_v: {}, node, picked_at: '2026-10-15T10:01:00Z', version: 2, parent_id: 'frame_v1', kind: 'edited', asset: SHA('b'), crew: 'rhea' }
    })
    expect(await t.ctrl.syncPictureVersions()).toBe(1)
    const p = t.canvas.els[0] as El & { assetSha?: string }
    expect({ x: p.x, y: p.y, w: p.width, h: p.height, sha: p.assetSha, c: (p.customData as Rec).asset }).toEqual({ x: 40, y: 60, w: 300, h: 300, sha: SHA('b'), c: SHA('b') })
    expect(t.canvas.commits.at(-1)?.undoable).toBe(false)
    expect(t.canvas.assets.has(SHA('b'))).toBe(true)
    // The document's undo of the Apply: v2 goes, and the picture shows v1 again.
    await systemUpdate(t.doc, (d) => { delete d.frames.frame_v2 })
    await t.ctrl.syncPictureVersions()
    expect((t.canvas.els[0].customData as Rec).asset).toBe(SHA('a'))
    expect(await t.ctrl.syncPictureVersions()).toBe(0)
  })
})

describe('a picture deleted on the canvas stops counting, and its undo brings it back (owner, 2026-10-21)', () => {
  it('its reference leaves the storyboard’s scope and what a frame sends, with nothing written; undelete restores both', async () => {
    const { modelStore, MAYA, addShots, id } = await import('../test/model')
    const { liveGet } = await import('../model/live')
    const { scopeOf } = await import('../model/scope')
    const { shotRefSet } = await import('../jobs/select')
    const s = modelStore()
    await s.create(MAYA, 'Kapi')
    let shotId = ''
    await systemUpdate(s, (d) => {
      const k = id('key')
      d.keys[k] = { id: k, v: 1, field_v: {}, key: 'home', role: 'location' }
      for (const [variant, node, c] of [['front', 'node_front', 'a'], ['side', 'node_side', 'b']] as const) {
        const r = id('ref')
        d.refs[r] = { id: r, v: 1, field_v: {}, key: 'home', variant, role: 'location', asset: SHA(c), node }
        d.assets[SHA(c)] = { sha256: SHA(c), kind: 'image', mime: 'image/png', origin: 'uploaded', locations: [] }
      }
      const sb = mainStoryboard(d)!
      d.links[id('link')] = { id: id('link'), v: 1, field_v: {}, from: { kind: 'key', id: k }, to: { kind: 'storyboard', id: sb.id }, role: 'location' }
      const [shot] = addShots(d, 1)
      shot.action = 'Dusk at @home.'
      shotId = shot.id
    }, 'sync')
    await s.flush()
    const canvas = new FakeCanvas()
    const pic = (elId: string, node: string, c: string) => ({ id: elId, type: 'image', x: 0, y: 0, width: 300, height: 300, isDeleted: false, frameId: null, customData: { kind: 'pic', id: node, asset: SHA(c) } }) as unknown as El
    canvas.els = [pic('elF', 'node_front', 'a'), pic('elS', 'node_side', 'b')]
    const services = { doc: s, runner: { submit: vi.fn(), cancel: vi.fn() }, relay: {}, project: { canvasKey: 'k' }, ui: { get: () => ({ me: { participantId: 'p_1' } }) } } as unknown as Services
    const ctrl = new CanvasController(canvas, services)
    const sb = mainStoryboard(s.get())!.id
    const inScope = () => scopeOf(liveGet(s), sb).filter((it) => it.kind === 'ref').map((it) => it.name)
    const sends = () => shotRefSet(liveGet(s), liveGet(s).shots[shotId]).map((x) => `${x.ref.key}_${x.ref.variant}`)
    expect(inScope()).toEqual(['home_front', 'home_side'])
    expect(sends()).toEqual(['home_front', 'home_side'])
    const refsBefore = structuredClone(s.get().refs)
    const gone = ctrl.deleteElements(['elS'])!
    expect(inScope()).toEqual(['home_front'])
    expect(sends()).toEqual(['home_front'])
    expect(s.get().refs).toEqual(refsBefore) // derived from the canvas: the document keeps the row for undo
    ctrl.undelete(gone.ids)
    expect(inScope()).toEqual(['home_front', 'home_side'])
    expect(sends()).toEqual(['home_front', 'home_side'])
    await s.close()
  })
})

// The Producer's cast boards (features/pt-producer.clan; live test 2026-12-11: one tall column, labels on captions, the
// Locations board under the Script node).
describe('the Producer places its cast on boards', () => {
  it('makes a new board in free canvas, clear of the nodes there', async () => {
    const t = setup()
    // A node where + New board would put the board (the middle of the view).
    t.canvas.els = [{ id: 'script', type: 'rectangle', x: 700, y: 700, width: 600, height: 600, isDeleted: false, frameId: null, customData: { kind: 'script', id: 's1' } } as unknown as El]
    const b = await t.ctrl.boardFor('location')
    const f = t.canvas.els.find((e) => e.id === b.frameId)!
    const hit = (a: El, c: El) => a.x < c.x + c.width && c.x < a.x + a.width && a.y < c.y + c.height && c.y < a.y + a.height
    expect(hit(f, t.canvas.els.find((e) => e.id === 'script')!)).toBe(false)
    expect(t.doc.get().boards[b.boardId]).toMatchObject({ title: 'Locations', purpose: 'location' })
  })

  it('gives each person a row of their own, wide enough for their views, with room above it for its label', async () => {
    const t = setup()
    const b = await t.ctrl.boardFor('character')
    const f0 = t.canvas.els.find((e) => e.id === b.frameId)!
    t.ctrl.placeReference(b.frameId, 'job_maeve', { key: 'maeve', variant: 'front', role: 'character' }, { w: 4, h: 5 })
    t.ctrl.placeReference(b.frameId, 'job_tom', { key: 'tom', variant: 'front', role: 'character' }, { w: 4, h: 5 })
    const el = (id: string) => t.canvas.els.find((e) => e.id === id)!
    const maeve = el('job_maeve')
    const tom = el('job_tom')
    const f = el(b.frameId)
    // Rows, one under the other, each with room for its label above it.
    expect(tom.y).toBeGreaterThanOrEqual(maeve.y + maeve.height + 80)
    expect(maeve.y).toBeGreaterThanOrEqual(f0.y + 80)
    // The board holds a whole row: the front and three views side by side.
    expect(f.x + f.width).toBeGreaterThanOrEqual(maeve.x + 4 * maeve.width + 3 * 40)
    expect([maeve.frameId, tom.frameId]).toEqual([b.frameId, b.frameId])
    // Her views, made later, land in her row beside her front.
    await systemUpdate(t.doc, (d) => { d.refs.r_m = { id: 'r_m', v: 1, field_v: {}, key: 'maeve', variant: 'front', role: 'character', asset: SHA('a'), node: 'job_maeve' } })
    t.ctrl.placeViews('maeve', ['three-quarter', 'side', 'back'], { 'three-quarter': 'v1', side: 'v2', back: 'v3' })
    const views = ['v1', 'v2', 'v3'].map(el)
    expect(views.map((v) => v.y)).toEqual([maeve.y, maeve.y, maeve.y])
    expect(views.map((v) => v.frameId)).toEqual([b.frameId, b.frameId, b.frameId])
    expect(views[0].x).toBeGreaterThan(maeve.x + maeve.width - 1)
  })

  it('puts the wides of the places side by side in one row', async () => {
    const t = setup()
    const b = await t.ctrl.boardFor('location')
    t.ctrl.placeReference(b.frameId, 'job_a', { key: 'harbour', variant: 'wide', role: 'location' }, { w: 16, h: 9 })
    t.ctrl.placeReference(b.frameId, 'job_b', { key: 'kitchen', variant: 'wide', role: 'location' }, { w: 16, h: 9 })
    const a = t.canvas.els.find((e) => e.id === 'job_a')!
    const c = t.canvas.els.find((e) => e.id === 'job_b')!
    expect(c.y).toBe(a.y)
    expect(c.x).toBeGreaterThan(a.x + a.width)
  })
})
