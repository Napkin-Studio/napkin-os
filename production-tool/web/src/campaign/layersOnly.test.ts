// A change to the master's layers alone, then Update sizes (owner, 2026-12-07): a layer ticked off or on, or Set as type,
// leaves the master picture the planner read as it was, so each relaid size keeps its plan and is laid out again from the
// layers (free, no planner call), its paid background kept; a new master, What must stay, no plan, or a paid background
// not made yet: planned again as before. And a relaid size is shown at once, composed in the browser from the layers
// (make.browserPreview, relayout.sizeComposeSteps) while the relay makes its file, or until Update sizes when it is out
// of date by the layers alone.

import { describe, expect, it, vi } from 'vitest'

vi.mock('../jobs/assets', () => ({ assetRef: async (_r: unknown, sha: string) => ({ sha256: sha, url: `https://relay.test/${sha.slice(7, 15)}`, mime: 'image/png' }), logoRef: async () => { throw new Error('no logo') } }))
vi.mock('../lib/blobs', () => ({ getBlob: async () => undefined, putBlobAs: async () => undefined }))

import type { FormatSet, Job, JobInput, LayerStack, ProductionDocument, RelayoutPlan, Size, StackLayer } from '../contracts/types'
import { SnapshotDocumentStore } from '../doc/store'
import { browserPreview, hideLayerOnSize, landSize, placeLayersOnSize, planHolds, plansHolding, resetSizeToPlan, setProtect, staleSizes, updateSizes } from './make'
import { setMasterLayerAsType, setMasterLayerVisible } from './masterLayers'
import { masterStack, placementFromPlan, sizeComposeSteps } from './relayout'

const sha = (c: string) => `sha256:${c.repeat(64)}`
const STACK = 'lstack_01JF8Z6Q000000000000000MST'
const L = (k: string) => `layer_01JF8Z6Q00000000000000M${k}`
const ID = (n: number) => `size_01K7C00000000000000000CS${String(n).padStart(2, '0')}`
const SET: FormatSet = { id: 'fset_01K7C00000000000000000CF01', v: 1, field_v: {}, master: { kind: 'ref', id: 'r_master', asset: sha('5'), w: 1080, h: 1350, stack_id: STACK },
  pack: { pack_id: 'campaign-launch', pack_version: 'x' } }
const layer = (k: string, rank: string, kind: StackLayer['kind'], box: StackLayer['box'], asset: string, over: Partial<StackLayer> = {}): StackLayer =>
  ({ id: L(k), v: 1, field_v: {}, stack_id: STACK, rank, kind, name: kind, asset, box, rotation: 0, opacity: 1, visible: true, locked: kind === 'background', ...over })
const LAYERS: StackLayer[] = [
  layer('0BG', 'a0', 'background', { x: 0, y: 0, w: 1080, h: 1350 }, sha('b')),
  layer('0PK', 'a1', 'product', { x: 680, y: 660, w: 400, h: 616 }, sha('c')),
  layer('0HD', 'a2', 'text', { x: 64, y: 792, w: 629, h: 329 }, sha('d'), { text: { words: 'Oat milk that tastes like morning', read_by: 'claude', confirmed: false, as_type: false } }),
  layer('0SM', 'a3', 'text', { x: 64, y: 1270, w: 620, h: 79 }, sha('e'), { text: { words: 'Shake well.', read_by: 'claude', confirmed: false } }),
  layer('0MK', 'a4', 'logo', { x: 69, y: 55, w: 247, h: 47 }, sha('f')),
]
const STACK_E: LayerStack = { id: STACK, v: 1, field_v: {}, of: { kind: 'format_set', id: SET.id }, w: 1080, h: 1350, source: sha('5'), job_id: 'job_01K7C0000000000000000SPLT1' }
const BILL = { format: { pack_id: 'ooh-uk-ie', pack_version: 'x', format_id: 'uk-96-sheet' }, aspect: { w: 4000, h: 1000 }, delivery: { width: 4000, height: 1000 } }
const PLANNED: RelayoutPlan = { layers: { [L('0PK')]: { box: { x: 2600, y: 80, w: 547, h: 842 } }, [L('0SM')]: { hidden: true } }, background: { method: 'cover' } }
const REDRAWN: RelayoutPlan = { ...PLANNED, background: { method: 'regenerate', scene: 'A wide counter.' } }

/** A relaid size made from the master with its plan: its compose job named and landed. */
function relaid(n: number, plan: RelayoutPlan = PLANNED, over: Partial<Size> = {}): Size {
  return { id: ID(n), v: 1, field_v: {}, set_id: SET.id, rank: `a${n}`, ...BILL, method: 'relayout', media: 'image', status: 'ready', asset: sha('6'), from_asset: sha('5'),
    job_id: `job_C${n}`, plan: { words: 'Re-laid.', method: 'relayout', model: 'gemini_image3_pro', relayout: plan, by: 'claude', at: 'x' },
    placed: placementFromPlan(undefined, plan, STACK), ...over }
}
function harness(sizes: Size[]) {
  const d = { format_sets: { [SET.id]: SET }, sizes: Object.fromEntries(sizes.map((s) => [s.id, s])), assets: {}, refs: {}, frames: {}, project: { title: 'Kestrel' },
    jobs: Object.fromEntries(sizes.map((s) => [s.job_id, { id: s.job_id, purpose: `size ${s.id}`, node: { kind: 'format_set', id: SET.id }, state: 'completed', parent_ids: [], created_at: '1' }])),
    layer_stacks: { [STACK]: STACK_E }, stack_layers: Object.fromEntries(structuredClone(LAYERS).map((l) => [l.id, l])) } as unknown as ProductionDocument
  const store = new SnapshotDocumentStore(d)
  const sent: { op: string; input: JobInput; ctx: { for: string; sizeId?: string }; jobId: string; pick?: unknown }[] = []
  const deps = { doc: store, relay: {}, canvas: { elements: () => [] }, runner: { submit: async (op: string, input: JobInput, _p: string[], ctx: never, jobId: string, pick?: unknown) => { sent.push({ op, input, ctx, jobId, pick }); return jobId }, liveInfo: () => undefined } } as never
  return { store, sent, deps }
}
const tick = () => new Promise((r) => setTimeout(r, 0))
const plans = (sent: { ctx: { for: string } }[]) => sent.filter((j) => j.ctx.for === 'size_plan')

describe('Update sizes after a change to the master\'s layers alone', () => {
  it('a layer ticked off: each relaid size is laid out again with its own plan, no planner call, nothing paid', async () => {
    const { store, sent, deps } = harness([relaid(1), relaid(2)])
    await setMasterLayerVisible(store, SET.id, L('0MK'), false)
    expect(staleSizes(store.get(), [], SET.id).map((s) => s.id)).toEqual([ID(1), ID(2)])
    expect(plansHolding(store.get(), [], SET, staleSizes(store.get(), [], SET.id), true)).toEqual(new Set([ID(1), ID(2)]))
    expect(await updateSizes(deps, SET.id, 'human:p_a', undefined, { layers: true })).toBe(2)
    await tick()
    expect(plans(sent)).toEqual([])
    expect(sent.map((j) => [j.ctx.sizeId, j.input.resize?.method, j.pick])).toEqual([[ID(1), 'relayout', undefined], [ID(2), 'relayout', undefined]])
    // The plan's placements, the logo off on the wire.
    expect(sent[0]!.input.resize?.placed?.layers[L('0PK')]).toEqual({ box: { x: 2600, y: 80, w: 547, h: 842 }, by: 'plan' })
    expect(sent[0]!.input.resize?.stack?.layers.find((l) => l.id === L('0MK'))?.visible).toBe(false)
    expect(store.get().sizes[ID(1)]!.status).toBe('making')
    expect(store.get().sizes[ID(1)]!.plan?.words).toBe('Re-laid.')
  })
  it('a background redrawn for the size (paid, kept) is reused, never drawn again', async () => {
    const { store, sent, deps } = harness([relaid(1, REDRAWN, { placed: { ...placementFromPlan(undefined, REDRAWN, STACK), background: sha('a') } })])
    await setMasterLayerVisible(store, SET.id, L('0SM'), false)
    await updateSizes(deps, SET.id, 'human:p_a', undefined, { layers: true })
    await tick()
    expect(sent).toHaveLength(1)
    expect(sent[0]!.input.resize).toMatchObject({ method: 'relayout', placed: { background: sha('a') } })
    expect(sent[0]!.pick).toBeUndefined()
  })
  it('Set as type: the same, laid out again with its plan', async () => {
    const { store, sent, deps } = harness([relaid(1)])
    await setMasterLayerAsType(store, SET.id, L('0HD'), 'Oat milk that tastes like morning', 'human:p_a')
    await updateSizes(deps, SET.id, 'human:p_a', undefined, { layers: true })
    await tick()
    expect(plans(sent)).toEqual([])
    expect(sent[0]!.input.resize?.stack?.layers.find((l) => l.id === L('0HD'))?.as_type).toBe(true)
  })
  it('planned again as before: a new master, What must stay changed since, no plan, a paid background not made yet', async () => {
    const newMaster = harness([relaid(1)])
    await setMasterLayerVisible(newMaster.store, SET.id, L('0MK'), false)
    await newMaster.store.update((x) => { x.sizes[ID(1)]!.from_asset = sha('4') })
    await updateSizes(newMaster.deps, SET.id, 'human:p_a', undefined, { layers: true })
    expect(plans(newMaster.sent)).toHaveLength(1)

    const protect = harness([relaid(1)])
    await setMasterLayerVisible(protect.store, SET.id, L('0MK'), false)
    await setProtect(protect.deps, SET.id, { boxes: [{ role: 'product', x: 600, y: 600, w: 400, h: 700 }] }, 'human:p_a')
    await updateSizes(protect.deps, SET.id, 'human:p_a', undefined, { layers: true })
    expect(plans(protect.sent)).toHaveLength(1)

    const unplanned = harness([relaid(1, PLANNED, { plan: undefined })])
    await setMasterLayerVisible(unplanned.store, SET.id, L('0MK'), false)
    await updateSizes(unplanned.deps, SET.id, 'human:p_a', undefined, { layers: true })
    expect(plans(unplanned.sent)).toHaveLength(1)

    const owed = harness([relaid(1, REDRAWN)])
    await setMasterLayerVisible(owed.store, SET.id, L('0MK'), false)
    expect(planHolds(owed.store.get(), SET, owed.store.get().sizes[ID(1)]!, sha('5'), true)).toBe(false)
    await updateSizes(owed.deps, SET.id, 'human:p_a', undefined, { layers: true })
    expect(plans(owed.sent)).toHaveLength(1)
  })
  it('a size out of date before the layers changed keeps its reason: What must stay, then a layer off, is planned again', async () => {
    const { store, sent, deps } = harness([relaid(1)])
    await setProtect(deps, SET.id, { boxes: [{ role: 'product', x: 600, y: 600, w: 400, h: 700 }] }, 'human:p_a')
    await setMasterLayerVisible(store, SET.id, L('0MK'), false)
    await updateSizes(deps, SET.id, 'human:p_a', undefined, { layers: true })
    expect(plans(sent)).toHaveLength(1)
  })
})

describe('a relaid size shown at once, composed in the browser', () => {
  const ms = { stack: STACK_E, layers: LAYERS }
  it('draws what the relay\'s relayout step draws: the size\'s placement, nothing set as type, its own background and colour', () => {
    const s = relaid(1, PLANNED, { placed: { ...placementFromPlan(undefined, PLANNED, STACK), background: sha('a'), fill: '#F1E6D2' } })
    const typed = { stack: STACK_E, layers: LAYERS.map((l) => (l.id === L('0HD') ? { ...l, text: { ...l.text!, as_type: true } } : l)) }
    const { steps, fill } = sizeComposeSteps(typed, s, { w: 2000, h: 500 })
    expect(steps.map((x) => x.asset)).toEqual([sha('a'), sha('c'), sha('f')]) // the small print hidden by the plan, the headline set as type
    expect(steps[0]).toMatchObject({ x: 0, y: 0, w: 2000, h: 500 })
    expect(steps[1]).toMatchObject({ x: 1300, y: 40, w: 273.5, h: 421 })
    expect(fill).toBe('#F1E6D2')
    expect(sizeComposeSteps(ms, relaid(1), { w: 400, h: 100 }).fill).toBe('#FFFFFF')
  })
  it('a hide on one size shows at once ("updating") while the relay makes it; its picture replaces the preview when it lands', async () => {
    const { store, sent, deps } = harness([relaid(1)])
    const d0 = store.get()
    expect(browserPreview(d0, SET, d0.sizes[ID(1)]!, masterStack(d0, SET))).toBeNull()
    // Just placed, before it is sent: the size still names its last compose job.
    const placing = hideLayerOnSize(deps, ID(1), L('0PK'), true)
    await placing
    const d = store.get()
    expect(d.sizes[ID(1)]!.status).toBe('making')
    expect(browserPreview(d, SET, d.sizes[ID(1)]!, masterStack(d, SET))).toBe('updating')
    const job = sent.at(-1)!
    expect(job.input.resize?.placed?.layers[L('0PK')]?.hidden).toBe(true)
    await landSize(store, { jobId: job.jobId, op: 'resize', state: 'completed', kind: 'generated', outputs: [{ sha256: sha('7'), url: 'x', mime: 'image/png' }], resize: { method: 'relayout' } } as unknown as Job,
      { for: 'size', setId: SET.id, sizeId: ID(1) })
    const after = store.get()
    expect(after.sizes[ID(1)]!.asset).toBe(sha('7'))
    expect(browserPreview(after, SET, after.sizes[ID(1)]!, masterStack(after, SET))).toBeNull()
  })
  it('a move and Reset to plan show at once too', async () => {
    const { store, deps } = harness([relaid(1)])
    await placeLayersOnSize(deps, ID(1), [{ id: L('0PK'), box: { x: 100, y: 100, w: 300, h: 460 } }])
    expect(browserPreview(store.get(), SET, store.get().sizes[ID(1)]!, masterStack(store.get(), SET))).toBe('updating')
    await resetSizeToPlan(deps, ID(1), L('0PK'))
    expect(browserPreview(store.get(), SET, store.get().sizes[ID(1)]!, masterStack(store.get(), SET))).toBe('updating')
  })
  it('out of date by the layers alone: composed as Update sizes will lay it ("stale"); never a size waiting on its plan or a paid background', async () => {
    const { store, deps } = harness([relaid(1), relaid(2, REDRAWN)])
    await setMasterLayerVisible(store, SET.id, L('0MK'), false)
    let d = store.get()
    const ms2 = masterStack(d, SET)
    expect(browserPreview(d, SET, d.sizes[ID(1)]!, ms2, { stale: true })).toBe('stale')
    expect(browserPreview(d, SET, d.sizes[ID(1)]!, ms2, { stale: false })).toBeNull()
    expect(browserPreview(d, SET, d.sizes[ID(2)]!, ms2, { stale: true })).toBeNull() // its redrawn background is not made yet
    expect(browserPreview(d, SET, d.sizes[ID(1)]!, undefined, { stale: true })).toBeNull() // no layered master
    // Planned again (What must stay changed): it waits on its plan, the old picture stays.
    await setProtect(deps, SET.id, { boxes: [{ role: 'product', x: 600, y: 600, w: 400, h: 700 }] }, 'human:p_a')
    d = store.get()
    expect(browserPreview(d, SET, d.sizes[ID(1)]!, ms2, { stale: true })).toBeNull()
    await updateSizes(deps, SET.id, 'human:p_a', undefined, { layers: true })
    d = store.get()
    expect(d.sizes[ID(1)]!.status).toBe('making')
    expect(browserPreview(d, SET, d.sizes[ID(1)]!, ms2)).toBeNull()
  })
})
