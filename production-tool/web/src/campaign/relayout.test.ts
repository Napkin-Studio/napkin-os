// A size re-laid from the master's layers on the web (features/delayering.clan, phase 2c; owner Q3 2026-12-06): the
// precedence person > plan > rule of each layer's place on a size, the plan step carrying the master's stack, a plan
// landing that rewrites the plan's placements and keeps the person's (Update sizes), the person's method kept over a
// new plan, a drag or an eye on a size written as Size.placed (by person) and the size composed again, Reset to plan,
// the redrawn background first and then the free relayout, the master's split landing as the set's stack, the lettering
// check, and the mock relay's rules relayout.

import { describe, expect, it, vi } from 'vitest'

vi.mock('../jobs/assets', () => ({ assetRef: async (_r: unknown, sha: string) => ({ sha256: sha, url: `https://relay.test/${sha.slice(7, 15)}`, mime: 'image/png' }), logoRef: async () => { throw new Error('no logo') } }))
vi.mock('../lib/blobs', () => ({ getBlob: async () => undefined, putBlobAs: async () => undefined }))

import type { DelayerResult, FormatSet, Job, JobInput, LayerStack, ModelChoice, ProductionDocument, Size, StackLayer } from '../contracts/types'
import { SnapshotDocumentStore, systemUpdate } from '../doc/store'
import { purposeNode, purposeOf, purposeWords } from '../model/purpose'
import { changeMethod, hideLayerOnSize, landSize, landSizePlan, placeLayersOnSize, planSizes, resetSizeToPlan, sendSize } from './make'
import { landMasterStack, masterJobs, masterSplitState, setMasterLayerAsType, setMasterLayerVisible } from './masterLayers'
import { contrast, CONTRAST_MIN, freeArea, inkOn, layoutInput, layoutType } from './layout'
import { checksFor } from './checks'
import { boxOnSize, letteringCap, lineCapMin, masterStack, personPlaced, placementFromPlan, relayoutCopy, resetToPlan, ruleBox, smallOnSize, sizeStageLayers } from './relayout'
import { mockSizePlan } from '../relay/mock'
import { updateWords } from './rules'

const sha = (c: string) => `sha256:${c.repeat(64)}`
const STACK = 'lstack_01JF8Z6Q000000000000000MST'
const L = (k: string) => `layer_01JF8Z6Q00000000000000M${k}`
const ID = (n: number) => `size_01K7C00000000000000000CS${String(n).padStart(2, '0')}`
const SET: FormatSet = { id: 'fset_01K7C00000000000000000CF01', v: 1, field_v: {}, master: { kind: 'ref', id: 'r_master', asset: sha('5'), w: 1080, h: 1350, stack_id: STACK },
  pack: { pack_id: 'campaign-launch', pack_version: 'x' } }

function layer(k: string, rank: string, kind: StackLayer['kind'], box: StackLayer['box'], over: Partial<StackLayer> = {}): StackLayer {
  return { id: L(k), v: 1, field_v: {}, stack_id: STACK, rank, kind, name: over.name ?? kind, asset: sha(String(rank.length + rank.charCodeAt(1) % 10)), box, rotation: 0, opacity: 1, visible: true, locked: kind === 'background', ...over }
}
const LAYERS: StackLayer[] = [
  layer('0BG', 'a0', 'background', { x: 0, y: 0, w: 1080, h: 1350 }, { asset: sha('b') }),
  layer('0PK', 'a1', 'product', { x: 680, y: 660, w: 400, h: 616 }, { name: 'Carton', asset: sha('c') }),
  layer('0HD', 'a2', 'text', { x: 64, y: 792, w: 629, h: 329 }, { name: 'Headline', asset: sha('d'), text: { words: 'Oat milk that tastes like morning', read_by: 'claude', confirmed: false, as_type: false } }),
  layer('0SM', 'a3', 'text', { x: 64, y: 1270, w: 620, h: 79 }, { name: 'Small print', asset: sha('e'), text: { words: 'Kestrel Oat Drink. Shake well. Keep refrigerated after opening and use within 5 days.', read_by: 'claude', confirmed: false } }),
  layer('0MK', 'a4', 'logo', { x: 69, y: 55, w: 247, h: 47 }, { name: 'Logo', asset: sha('f') }),
]
const STACK_E: LayerStack = { id: STACK, v: 1, field_v: {}, of: { kind: 'format_set', id: SET.id }, w: 1080, h: 1350, source: sha('5'), job_id: 'job_01K7C0000000000000000SPLT1' }
const BILL = { format: { pack_id: 'ooh-uk-ie', pack_version: 'x', format_id: 'uk-96-sheet' }, aspect: { w: 4000, h: 1000 }, delivery: { width: 4000, height: 1000 } }

function size(n: number, over: Partial<Size> = {}): Size {
  return { id: ID(n), v: 1, field_v: {}, set_id: SET.id, rank: `a${n}`, format: { pack_id: 'social', pack_version: 'x', format_id: 'meta-reels-9x16' },
    aspect: { w: 1440, h: 2560 }, delivery: { width: 1440, height: 2560 }, method: 'regenerate', media: 'image', status: 'ready', asset: sha('6'), ...over }
}
function doc(sizes: Size[], withStack = true): ProductionDocument {
  return { format_sets: { [SET.id]: withStack ? SET : { ...SET, master: { ...SET.master, stack_id: undefined } } }, sizes: Object.fromEntries(sizes.map((s) => [s.id, s])),
    assets: {}, refs: {}, jobs: {}, frames: {}, project: { title: 'Kestrel' },
    layer_stacks: withStack ? { [STACK]: STACK_E } : {}, stack_layers: withStack ? Object.fromEntries(structuredClone(LAYERS).map((l) => [l.id, l])) : {} } as unknown as ProductionDocument
}
function harness(sizes: Size[], withStack = true) {
  const store = new SnapshotDocumentStore(doc(sizes, withStack))
  const sent: { op: string; input: JobInput; ctx: { for: string; setId: string; sizeId?: string; step?: string }; jobId: string; pick?: ModelChoice; parents?: string[] }[] = []
  const deps = { doc: store, relay: {}, runner: { submit: async (op: string, input: JobInput, parents: string[], ctx: never, jobId: string, pick?: ModelChoice) => { sent.push({ op, input, ctx, jobId, pick, parents }); return jobId }, liveInfo: () => undefined } } as never
  return { store, sent, deps }
}
const tick = () => new Promise((r) => setTimeout(r, 0))
const planJob = (jobId: string, sizes: NonNullable<Job['sizePlan']>['sizes']) => ({ jobId, op: 'resize', state: 'completed', sizePlan: { by: 'claude', sizes } }) as unknown as Job
const PLANNED = { layers: { [L('0PK')]: { box: { x: 2600, y: 80, w: 547, h: 842 } }, [L('0SM')]: { hidden: true } }, background: { method: 'cover' as const } }

describe('a layer\'s place on a size: person > plan > rule', () => {
  const ms = { stack: STACK_E, layers: LAYERS }
  const space = { w: 4000, h: 1000 }
  it('the rule fits the master whole and centred, its background covering (the relay\'s rule_box)', () => {
    expect(ruleBox(STACK_E, LAYERS[1]!, space)).toEqual({ x: 1600 + 680 * (1000 / 1350), y: 660 * (1000 / 1350), w: 400 * (1000 / 1350), h: 616 * (1000 / 1350) })
    const bg = ruleBox(STACK_E, LAYERS[0]!, space)
    expect(bg.w).toBe(4000)
    expect(bg.y).toBeLessThan(0)
  })
  it('the plan\'s box wins over the rule\'s, the person\'s over the plan\'s; hidden is null', () => {
    const plan = placementFromPlan(undefined, PLANNED, STACK)
    expect(boxOnSize(STACK_E, LAYERS[1]!, plan, space)).toEqual({ x: 2600, y: 80, w: 547, h: 842 })
    expect(boxOnSize(STACK_E, LAYERS[2]!, plan, space)).toEqual(ruleBox(STACK_E, LAYERS[2]!, space))
    expect(boxOnSize(STACK_E, LAYERS[3]!, plan, space)).toBeNull()
    const person = personPlaced(plan, STACK, [{ id: L('0PK'), box: { x: 100, y: 100, w: 300, h: 460 } }])
    expect(boxOnSize(STACK_E, LAYERS[1]!, person, space)).toEqual({ x: 100, y: 100, w: 300, h: 460 })
    expect(person.layers[L('0PK')]!.by).toBe('person')
    void ms
  })
  it('a new plan rewrites the plan\'s placements and keeps the person\'s; its background is kept only while it asks for the same', () => {
    const was = { ...personPlaced(placementFromPlan(undefined, PLANNED, STACK), STACK, [{ id: L('0HD'), box: { x: 10, y: 10, w: 900, h: 470 } }]), background: sha('9') }
    const next = { layers: { [L('0PK')]: { box: { x: 3000, y: 100, w: 500, h: 770 } }, [L('0HD')]: { box: { x: 50, y: 50, w: 100, h: 52 } } }, background: { method: 'regenerate' as const, scene: 'A wide counter.' } }
    const out = placementFromPlan(was, next, STACK, { ...PLANNED, background: { method: 'regenerate', scene: 'A wide counter.' } })
    expect(out.layers[L('0HD')]).toEqual({ box: { x: 10, y: 10, w: 900, h: 470 }, by: 'person' })
    expect(out.layers[L('0PK')]).toEqual({ box: { x: 3000, y: 100, w: 500, h: 770 }, by: 'plan' })
    expect(out.layers[L('0SM')]).toBeUndefined() // the old plan's hide is gone with the old plan
    expect(out.background).toBe(sha('9'))
    expect(placementFromPlan(was, next, STACK, PLANNED).background).toBeUndefined() // the plan asks for another background
  })
  it('Reset to plan brings back the plan\'s box, or the rule\'s where the plan has none', () => {
    const placed = personPlaced(placementFromPlan(undefined, PLANNED, STACK), STACK, [{ id: L('0PK'), box: { x: 1, y: 1, w: 2, h: 3 } }, { id: L('0HD'), box: { x: 5, y: 5, w: 6, h: 3 } }])
    const one = resetToPlan(placed, PLANNED, STACK, L('0PK'))
    expect(one.layers[L('0PK')]).toEqual({ box: { x: 2600, y: 80, w: 547, h: 842 }, by: 'plan' })
    expect(one.layers[L('0HD')]!.by).toBe('person')
    const all = resetToPlan(placed, PLANNED, STACK)
    expect(all.layers[L('0HD')]).toBeUndefined()
  })
})

describe('the plan step with a split master', () => {
  it('carries the stack (no pixels) and offers relayout beside a redraw, relayout the rule; behind flags.layers', async () => {
    const { sent, deps } = harness([size(1, BILL), size(2)])
    await planSizes(deps, SET.id, [ID(1), ID(2)], { layers: true })
    const rz = sent.flatMap((x) => (x.input.resize ? [x.input.resize] : []))
    for (const r of rz) {
      expect(r.stack?.stack_id).toBe(STACK)
      expect(r.stack?.layers.map((l) => l.id)).toEqual(LAYERS.map((l) => l.id))
      expect(r.stack?.layers.every((l) => !l.asset)).toBe(true)
      expect(r.stack?.layers[2]!.words).toMatch(/^Oat milk/)
      for (const s of r.sizes!) expect([s.methods, s.rule]).toEqual([['relayout', 'regenerate'], 'relayout'])
    }
    const off = harness([size(1, BILL)])
    await planSizes(off.deps, SET.id, [ID(1)])
    expect(off.sent[0]!.input.resize?.stack).toBeUndefined()
  })
  it('a stack split from an earlier master is not offered', async () => {
    const { store, sent, deps } = harness([size(1, BILL)])
    await store.update((x) => { x.format_sets[SET.id]!.master.asset = sha('7') })
    await planSizes(deps, SET.id, [ID(1)], { layers: true })
    expect(sent[0]!.input.resize?.stack).toBeUndefined()
  })
  it('a method the person chose is the only one offered, and a new plan keeps it', async () => {
    const { store, deps } = harness([size(1, { ...BILL, method: 'regenerate', method_by: 'person', job_id: 'job_P' })])
    const sent: JobInput[] = []
    ;(deps as { runner: { submit: unknown } }).runner.submit = async (_op: string, input: JobInput, _p: unknown, _c: unknown, jobId: string) => { sent.push(input); return jobId }
    await planSizes(deps, SET.id, [ID(1)], { layers: true })
    expect(sent[0]!.resize!.sizes![0]).toMatchObject({ methods: ['regenerate'], rule: 'regenerate' })
    await store.update((x) => { x.sizes[ID(1)]!.job_id = 'job_P' })
    await landSizePlan(deps, planJob('job_P', [{ sizeId: ID(1), method: 'relayout', words: 'Re-laid.', relayout: PLANNED }]), { setId: SET.id })
    expect(store.get().sizes[ID(1)]!.method).toBe('regenerate')
  })
})

describe('Update sizes on a layered master', () => {
  it('a relayout plan lands as the size\'s method and placement; a person\'s placement is kept over the next plan', async () => {
    const { store, sent, deps } = harness([size(1, { ...BILL, job_id: 'job_P1' })])
    await landSizePlan(deps, planJob('job_P1', [{ sizeId: ID(1), method: 'relayout', words: 'Re-laid from the layers.', relayout: PLANNED }]), { setId: SET.id })
    await tick()
    let s = store.get().sizes[ID(1)]!
    expect(s.method).toBe('relayout')
    expect(s.placed).toEqual({ stack_id: STACK, layers: { [L('0PK')]: { box: { x: 2600, y: 80, w: 547, h: 842 }, by: 'plan' }, [L('0SM')]: { hidden: true, by: 'plan' } } })
    expect(s.plan?.relayout).toEqual(PLANNED)
    // Sent as a free relayout, with each drawn layer's pixels and the size's placement.
    const job = sent.at(-1)!
    expect(job.input.resize?.method).toBe('relayout')
    expect(job.input.resize?.stack?.layers.every((l) => l.asset?.sha256 === l.asset?.sha256 && !!l.asset)).toBe(true)
    expect(job.input.resize?.placed).toEqual(s.placed)
    expect(job.pick).toBeUndefined()
    // The person drags the headline on this size: Size.placed by person, one undo step, composed again (free).
    await placeLayersOnSize(deps, ID(1), [{ id: L('0HD'), box: { x: 40, y: 200, w: 1500, h: 785 } }])
    s = store.get().sizes[ID(1)]!
    expect(s.placed!.layers[L('0HD')]).toEqual({ box: { x: 40, y: 200, w: 1500, h: 785 }, by: 'person' })
    expect(sent.at(-1)!.input.resize?.placed?.layers[L('0HD')]?.by).toBe('person')
    // Update sizes: a new plan lands; the person's headline stays, the plan's carton moves.
    await store.update((x) => { x.sizes[ID(1)]!.job_id = 'job_P2' })
    const moved = { ...PLANNED, layers: { [L('0PK')]: { box: { x: 3100, y: 60, w: 560, h: 862 } }, [L('0HD')]: { box: { x: 1, y: 1, w: 10, h: 5 } } } }
    await landSizePlan(deps, planJob('job_P2', [{ sizeId: ID(1), method: 'relayout', words: 'Re-laid again.', relayout: moved }]), { setId: SET.id })
    s = store.get().sizes[ID(1)]!
    expect(s.placed!.layers[L('0HD')]).toEqual({ box: { x: 40, y: 200, w: 1500, h: 785 }, by: 'person' })
    expect(s.placed!.layers[L('0PK')]).toEqual({ box: { x: 3100, y: 60, w: 560, h: 862 }, by: 'plan' })
    // Reset to plan: the plan's headline box comes back.
    await resetSizeToPlan(deps, ID(1), L('0HD'))
    expect(store.get().sizes[ID(1)]!.placed!.layers[L('0HD')]).toEqual({ box: { x: 1, y: 1, w: 10, h: 5 }, by: 'plan' })
  })
  it('the eye hides a layer on this size alone, the person\'s', async () => {
    const { store, deps } = harness([size(1, { ...BILL, method: 'relayout', plan: { words: 'x', method: 'relayout', by: 'rules', at: 'x', relayout: PLANNED }, placed: placementFromPlan(undefined, PLANNED, STACK) })])
    await hideLayerOnSize(deps, ID(1), L('0PK'), true)
    expect(store.get().sizes[ID(1)]!.placed!.layers[L('0PK')]).toEqual({ box: { x: 2600, y: 80, w: 547, h: 842 }, hidden: true, by: 'person' })
  })
  it('a redrawn background goes first, paid, on the background layer alone; it lands as the size\'s and the size is composed on it', async () => {
    const bgPlan = { ...PLANNED, background: { method: 'regenerate' as const, scene: 'A wide counter.' } }
    const { store, sent, deps } = harness([size(1, { ...BILL, job_id: 'job_P' })])
    await landSizePlan(deps, planJob('job_P', [{ sizeId: ID(1), method: 'relayout', model: 'gemini_image3_pro', words: 'Re-laid.', relayout: bgPlan }]), { setId: SET.id })
    await tick()
    const bg = sent.at(-1)!
    expect(bg.input.resize).toMatchObject({ method: 'regenerate', source: 'background', scene: 'A wide counter.', masterSize: { w: 1080, h: 1350 } })
    expect(bg.input.image?.sha256).toBe(sha('b'))
    expect(bg.pick).toEqual({ provider: 'runway', model: 'gemini_image3_pro' })
    const landed = { jobId: bg.jobId, op: 'resize', state: 'completed', kind: 'generated', outputs: [{ sha256: sha('a'), url: 'x', mime: 'image/png' }],
      resize: { method: 'regenerate', crop: { x: 0, y: 0, w: 1080, h: 1350 }, previewPx: { width: 2048, height: 512 }, plate: { sha256: sha('a'), url: 'x', mime: 'image/png', w: 2048, h: 512 } } } as unknown as Job
    await landSize(store, landed, { for: 'size', setId: SET.id, sizeId: ID(1) }, undefined, deps)
    expect(store.get().sizes[ID(1)]!.placed!.background).toBe(sha('a'))
    expect(store.get().sizes[ID(1)]!.status).toBe('making')
    expect(sent.at(-1)!.input.resize).toMatchObject({ method: 'relayout', placed: { background: sha('a') } })
  })
  it('the person may override the method per size: Redraw over the plan\'s relayout is theirs', async () => {
    const { store, deps } = harness([size(1, { ...BILL, method: 'relayout', plan: { words: 'x', method: 'relayout', by: 'rules', at: 'x', relayout: PLANNED }, placed: placementFromPlan(undefined, PLANNED, STACK) })])
    await changeMethod({ ...(deps as object), canvas: {} } as never, ID(1), 'regenerate', 'human:p_a')
    expect(store.get().sizes[ID(1)]).toMatchObject({ method: 'regenerate', method_by: 'person' })
    await changeMethod({ ...(deps as object), canvas: {} } as never, ID(1), 'relayout', 'human:p_a')
    expect(store.get().sizes[ID(1)]!.method_by).toBeUndefined()
  })
  it('Edit type on a relaid size edited by hand draws the type again on its edited plate, never re-lays it', async () => {
    const { sent, deps } = harness([size(1, { ...BILL, method: 'relayout', plate: sha('7'), edited: { frame: 'frame_x', at: 'x' }, placed: { stack_id: STACK, layers: {} } })])
    await sendSize(deps, SET.id, ID(1), undefined, { retype: true })
    expect(sent.at(-1)!.input.resize).toMatchObject({ method: 'crop' })
    expect(sent.at(-1)!.input.resize?.stack).toBeUndefined()
  })
  it('without the master\'s stack a relayout plan changes nothing', async () => {
    const { store, deps } = harness([size(1, { ...BILL, job_id: 'job_P' })], false)
    await landSizePlan(deps, planJob('job_P', [{ sizeId: ID(1), method: 'relayout', words: 'Re-laid.', relayout: PLANNED }]), { setId: SET.id })
    expect(store.get().sizes[ID(1)]!.method).toBe('regenerate')
  })
})

describe('what the type engine lays on a relaid size', () => {
  it('only words a person set as type, and the Brand logo only when the master\'s own logo is off', () => {
    const d = doc([size(1, { ...BILL, method: 'relayout' })])
    d.format_sets[SET.id] = { ...SET, copy: { line: 'Oat milk that tastes like morning' } }
    d.refs = { r_logo: { id: 'r_logo', role: 'logo', asset: sha('8') } } as never
    let inp = layoutInput(d, d.format_sets[SET.id]!, d.sizes[ID(1)]!)
    expect(inp.copy).toEqual({})
    expect(inp.brand.logo).toBeUndefined()
    d.stack_layers![L('0HD')]!.text = { words: 'Oat milk that tastes like morning', read_by: 'person', confirmed: true, as_type: true }
    d.stack_layers![L('0MK')]!.visible = false
    inp = layoutInput(d, d.format_sets[SET.id]!, d.sizes[ID(1)]!)
    expect(inp.copy).toEqual({ line: 'Oat milk that tastes like morning' })
    expect(inp.brand.logo?.sha256).toBe(sha('8'))
    expect(relayoutCopy(masterStack(d, SET)!).legal).toBeUndefined()
  })
})

describe('the line on a relaid size reads and keeps off the kept layers (UAT 2026-12-07, round 2)', () => {
  // The 728x90 of 09-leader-after.png: the carton at the left end, the logo at the right, the headline lettering hidden by
  // the plan (so the engine sets the line), on a plain cream; the brand's light colour is white.
  const LEADER = { format: { pack_id: 'display', pack_version: 'x', format_id: 'iab-728x90' }, aspect: { w: 728, h: 90 }, delivery: { width: 728, height: 90 } }
  const CREAM = '#F1E9DC'
  const placed = { stack_id: STACK, fill: CREAM, layers: {
    [L('0PK')]: { box: { x: 17, y: 4, w: 54, h: 83 }, by: 'plan' as const },
    [L('0MK')]: { box: { x: 560, y: 25, w: 150, h: 40 }, by: 'plan' as const },
    [L('0HD')]: { hidden: true, by: 'plan' as const }, [L('0SM')]: { hidden: true, by: 'plan' as const }, [L('0BG')]: { hidden: true, by: 'plan' as const } } }
  const px = (b: { x: number; y: number; w: number; h: number }) => ({ x: b.x * 728, y: b.y * 90, w: b.w * 728, h: b.h * 90 })
  const hit = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) =>
    a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

  it('the line is set in the free part between the carton and the logo, dark on the cream', () => {
    const d = doc([size(1, { ...LEADER, method: 'relayout', placed })])
    d.refs = { r_pal: { id: 'r_pal', role: 'palette', swatches: [{ hex: '#FFFFFF' }, { hex: '#1F3B2D' }] } } as never
    const inp = layoutInput(d, d.format_sets[SET.id]!, d.sizes[ID(1)]!)
    expect(inp.copy.line).toBe('Oat milk that tastes like morning')
    expect(inp.ground).toBe(CREAM)
    expect(inp.kept).toHaveLength(2)
    const line = layoutType(inp).find((l) => l.kind === 'line')!
    expect(line.colour).toBe('#1F3B2D') // the brand's dark, not its white
    expect(contrast(line.colour!, CREAM)).toBeGreaterThanOrEqual(CONTRAST_MIN)
    const box = px(line.box)
    expect(hit(box, placed.layers[L('0PK')].box!)).toBe(false)
    expect(hit(box, placed.layers[L('0MK')].box!)).toBe(false)
    expect(box.x).toBeGreaterThan(71)
    expect(box.x + box.w).toBeLessThan(560)
    expect(line.sizeFrac! * 90).toBeLessThanOrEqual((box.h / 1.18) * 0.72 + 1e-6) // shrunk to its box
  })

  it('the headline layer\'s own colour wins when it reads on the ground; else the best of near black and white', () => {
    expect(inkOn(CREAM, ['#B03A2E', '#1F3B2D'])).toBe('#B03A2E')
    expect(inkOn(CREAM, ['#FFFFFF', '#F5F0E0'])).toBe('#141414')
    expect(inkOn('#102030', ['#203040', undefined])).toBe('#FFFFFF')
    expect(contrast('#FFFFFF', CREAM)).toBeLessThan(CONTRAST_MIN)
  })

  it('a line a person placed stays where they put it; with no free part, the line stays where it was', () => {
    const d = doc([size(1, { ...LEADER, method: 'relayout', placed, layers: { line: { box: { x: 0, y: 0, w: 0.5, h: 1 } } } })])
    const line = layoutType(layoutInput(d, d.format_sets[SET.id]!, d.sizes[ID(1)]!)).find((l) => l.kind === 'line')!
    expect(line.box).toEqual({ x: 0, y: 0, w: 0.5, h: 1 })
    expect(freeArea({ x: 0, y: 0, w: 1, h: 1 }, [{ x: -0.1, y: -0.1, w: 1.2, h: 1.2 }])).toBeNull()
    expect(freeArea({ x: 0, y: 0, w: 1, h: 1 }, [{ x: 0, y: 0, w: 0.3, h: 1 }])).toEqual({ x: 0.3, y: 0, w: 0.7, h: 1 })
  })

  it('a size on a cover background keeps the brand\'s colour (its ground is a picture)', () => {
    const d = doc([size(1, { ...LEADER, method: 'relayout', placed: { ...placed, fill: undefined } })])
    const inp = layoutInput(d, d.format_sets[SET.id]!, d.sizes[ID(1)]!)
    expect(inp.ground).toBeUndefined()
    expect(layoutType(inp).find((l) => l.kind === 'line')!.colour).toBe(inp.brand.colour)
  })
})

describe('lettering too small to read', () => {
  it('estimates cap height from the box and the words, as the relay does', () => {
    expect(letteringCap(700, 100, 'Morning')).toBe(72)
    expect(Math.round(letteringCap(640, 200, 'x'.repeat(64)) * 10) / 10).toBe(42.3)
    expect(letteringCap(100, 50)).toBe(30)
  })
  it('flags it on the size (type_size, Needs a look) by the format guide\'s least cap height; hidden is fine', () => {
    expect(lineCapMin('uk-96-sheet', 'ooh')).toBe(0.12)
    const s = size(1, { ...BILL, method: 'relayout', placed: { stack_id: STACK, layers: {} } })
    const d = doc([s])
    const ms = masterStack(d, SET)!
    expect(smallOnSize(ms, s.placed, { w: 4000, h: 1000 }, 0.12).map((l) => l.id)).toEqual([L('0HD'), L('0SM')])
    expect(checksFor(s, SET, d).type_size?.result).toBe('flag')
    const hidden = { stack_id: STACK, layers: { [L('0HD')]: { hidden: true, by: 'person' as const }, [L('0SM')]: { hidden: true, by: 'plan' as const } } }
    expect(checksFor({ ...s, placed: hidden }, SET, d).type_size?.result).toBe('pass')
  })
})

describe('the master split into layers', () => {
  const result: DelayerResult = { w: 1080, h: 1350, source: sha('5'), model: 'seedream5.5_layers', layers: [
    { asset: sha('b'), px: { w: 1080, h: 1350 }, box: { x: 0, y: 0, w: 1080, h: 1350 }, z: 0, name: 'Background', kind: 'background', guessed: true },
    { asset: sha('c'), px: { w: 400, h: 616 }, box: { x: 680, y: 660, w: 400, h: 616 }, z: 1, name: 'Carton', kind: 'product' },
  ], read: [{ z: 0, name: 'Background', kind: 'background' }, { z: 1, name: 'Kestrel carton', kind: 'product' }], read_by: 'claude' }

  it('keeps its purpose on the set, the split and its read', () => {
    for (const step of ['split', 'read'] as const) {
      const p = { for: 'master_layers' as const, setId: SET.id, step }
      expect(purposeOf({ purpose: purposeWords(p), node: purposeNode(doc([]), p, 'job_x'), inputs: [] })).toEqual(p)
    }
  })
  it('lands as one stack of the set\'s that the master names; the old stack goes, and the sizes are out of date', async () => {
    const { store } = harness([size(1, { ...BILL, method: 'relayout', placed: { stack_id: STACK, layers: {} } }), size(2, { locked: true })])
    await landMasterStack(store, SET.id, result, 'job_01K7C0000000000000000SPLT2', 'runway', '2026-12-06T10:00:00Z')
    const d = store.get()
    const id = d.format_sets[SET.id]!.master.stack_id!
    expect(id).not.toBe(STACK)
    expect(d.layer_stacks![id]).toMatchObject({ of: { kind: 'format_set', id: SET.id }, w: 1080, h: 1350, job_id: 'job_01K7C0000000000000000SPLT2' })
    expect(d.layer_stacks![STACK]).toBeUndefined()
    expect(Object.values(d.stack_layers!).map((l) => [l.stack_id, l.name])).toEqual([[id, 'Background'], [id, 'Kestrel carton']])
    expect(d.sizes[ID(1)]!.placed).toBeUndefined()
    expect(d.sizes[ID(1)]!.status).toBe('stale')
    expect(d.sizes[ID(2)]!.status).toBe('ready') // locked: never changed
  })
  it('says where the split stands from the set\'s jobs', () => {
    const d = doc([], false)
    expect(masterSplitState(d, SET.id, () => undefined)).toEqual({ kind: 'none' })
    d.jobs = { job_S: { id: 'job_S', purpose: 'master_layers split', node: { kind: 'format_set', id: SET.id }, state: 'running', parent_ids: [], created_at: '1' } } as never
    expect(masterSplitState(d, SET.id, () => undefined)).toEqual({ kind: 'splitting' })
    d.jobs.job_S!.state = 'completed'
    d.jobs.job_R = { id: 'job_R', purpose: 'master_layers read', node: { kind: 'format_set', id: SET.id }, state: 'running', parent_ids: ['job_S'], created_at: '2' } as never
    expect(masterJobs(d, SET.id).read?.id).toBe('job_R')
    expect(masterSplitState(d, SET.id, () => undefined)).toEqual({ kind: 'reading' })
  })
  it('a layer ticked off or set as type changes every relaid size: they are out of date', async () => {
    const { store } = harness([size(1, { ...BILL, method: 'relayout' }), size(2)])
    await setMasterLayerVisible(store, SET.id, L('0SM'), false)
    expect(store.get().stack_layers![L('0SM')]!.visible).toBe(false)
    expect(store.get().sizes[ID(1)]!.status).toBe('stale')
    expect(store.get().sizes[ID(2)]!.status).toBe('ready')
    await setMasterLayerAsType(store, SET.id, L('0HD'), 'Oat milk that tastes like mornings', 'human:p_a')
    expect(store.get().stack_layers![L('0HD')]!.text).toEqual({ words: 'Oat milk that tastes like mornings', read_by: 'person', confirmed: true, as_type: true })
  })
})

describe('the layer stage on a size', () => {
  it('shows each visible layer at its box on the size; the background is locked and the size\'s own when it has one', () => {
    const s = size(1, { ...BILL, method: 'relayout', placed: { stack_id: STACK, background: sha('a'), layers: { [L('0SM')]: { hidden: true, by: 'plan' } } } })
    const layers = sizeStageLayers({ stack: STACK_E, layers: LAYERS }, s)
    expect(layers.map((l) => l.id)).toEqual([L('0BG'), L('0PK'), L('0HD'), L('0MK')])
    expect(layers[0]).toMatchObject({ asset: sha('a'), box: { x: 0, y: 0, w: 4000, h: 1000 }, locked: true })
    expect(layers[1]!.locked).toBe(false)
  })
})

describe('the mock relay\'s plan of a layered master', () => {
  it('re-lays every size that lists relayout by the rules, the lettering too small flagged', () => {
    const d = doc([])
    const stack = { stack_id: STACK, w: 1080, h: 1350, layers: LAYERS.map((l) => ({ id: l.id, rank: l.rank, kind: l.kind, name: l.name, box: l.box, ...(l.text ? { words: l.text.words } : {}) })) }
    void d
    const plan = mockSizePlan({ resize: { step: 'plan', masterSize: { w: 1080, h: 1350 }, stack, sizes: [
      { sizeId: ID(1), formatId: 'uk-96-sheet', channel: 'ooh', delivery: { width: 4000, height: 1000 }, methods: ['relayout', 'regenerate'], rule: 'relayout' },
      { sizeId: ID(2), formatId: 'x', channel: 'social', delivery: { width: 1440, height: 1440 }, methods: ['regenerate'], rule: 'regenerate' },
    ] } } as never)
    expect(plan.sizes[0]).toMatchObject({ method: 'relayout', relayout: { layers: {}, background: { method: 'cover' }, small: [L('0HD'), L('0SM')] } })
    expect(plan.sizes[0]!.words).toMatch(/too small/)
    expect(plan.sizes[1]!.method).toBe('regenerate')
  })
})


// UAT 2026-12-07: the plan's choices are what is drawn. A 728x90 whose plan hid the headline lettering and said "the
// engine sets the line" showed no line; its plain cream background showed the kitchen; a 96-sheet whose plan left the
// small print off had it laid in large type; the Update sizes tray said Regenerate for sizes then re-laid free.
describe('the plan\'s choices are what is drawn', () => {
  const LEADER = { format: { pack_id: 'display', pack_version: 'x', format_id: 'iab-728x90' }, aspect: { w: 728, h: 90 }, delivery: { width: 728, height: 90 } }
  it('a headline the plan hides on a relaid size is set by the type engine: the set\'s line, else its own words', () => {
    const placed = { stack_id: STACK, layers: { [L('0HD')]: { hidden: true, by: 'plan' as const }, [L('0SM')]: { hidden: true, by: 'plan' as const } } }
    const d = doc([size(1, { ...LEADER, method: 'relayout', placed })])
    const ms = masterStack(d, SET)!
    expect(relayoutCopy(ms, placed, 'Oat milk, really.')).toEqual({ line: 'Oat milk, really.' })
    expect(relayoutCopy(ms, placed)).toEqual({ line: 'Oat milk that tastes like morning' })  // small print is not set again
    d.format_sets[SET.id] = { ...SET, copy: { line: 'Oat milk, really.' } }
    expect(layoutInput(d, d.format_sets[SET.id]!, d.sizes[ID(1)]!).copy).toEqual({ line: 'Oat milk, really.' })
    // Shown as lettering, or hidden by the person rather than the plan: never typed twice, never typed unasked.
    expect(relayoutCopy(ms, { stack_id: STACK, layers: {} }, 'Oat milk, really.')).toEqual({})
    expect(relayoutCopy(ms, { stack_id: STACK, layers: { [L('0HD')]: { hidden: true, by: 'person' } } }, 'x')).toEqual({})
  })
  it('a plain background hides the master\'s background and draws the size on its colour, with no paid job', async () => {
    const plain = { layers: { [L('0BG')]: { hidden: true }, [L('0PK')]: { box: { x: 10, y: 4, w: 60, h: 82 } } }, background: { method: 'plain' as const, colour: '#F1E6D2' } }
    const placed = placementFromPlan(undefined, plain, STACK)
    expect(placed.fill).toBe('#F1E6D2')
    expect(placed.layers[L('0BG')]).toEqual({ hidden: true, by: 'plan' })
    expect(sizeStageLayers(masterStack(doc([]), SET)!, size(1, { ...LEADER, method: 'relayout', placed })).map((l) => l.id)).not.toContain(L('0BG'))
    const { store, sent, deps } = harness([size(1, { ...LEADER, job_id: 'job_P' })])
    await landSizePlan(deps, planJob('job_P', [{ sizeId: ID(1), method: 'relayout', words: 'Re-laid on a plain cream background.', relayout: plain }]), { setId: SET.id })
    await tick()
    expect(store.get().sizes[ID(1)]!.placed?.fill).toBe('#F1E6D2')
    const jobs = sent.filter((j) => j.ctx.sizeId === ID(1))
    expect(jobs).toHaveLength(1)
    expect(jobs[0]!.input.resize).toMatchObject({ method: 'relayout', placed: { fill: '#F1E6D2' } })
    expect(jobs[0]!.pick).toBeUndefined()
  })
  it('the set\'s legal is not laid on a size whose plan left it off, unless a person wrote it there', async () => {
    const { store, deps } = harness([size(1, { ...BILL, job_id: 'job_P' })])
    await updateSet(store, { line: 'Oat milk that tastes like morning', legal: 'Shake well. Keep refrigerated.' })
    await landSizePlan(deps, planJob('job_P', [{ sizeId: ID(1), method: 'regenerate', model: 'gemini_image3_pro', words: 'Small print left off.', legalOff: true }]), { setId: SET.id })
    const d = store.get()
    expect(d.sizes[ID(1)]!.plan?.legalOff).toBe(true)
    expect(layoutInput(d, d.format_sets[SET.id]!, d.sizes[ID(1)]!).copy).toEqual({ line: 'Oat milk that tastes like morning' })
    const asked = { ...d.sizes[ID(1)]!, layers: { legal: { text: 'Shake well.' } } } as Size
    expect(layoutInput(d, d.format_sets[SET.id]!, asked).copy.legal).toBe('Shake well. Keep refrigerated.')
  })
  it('the Update sizes tray says what each size will be: planned first with layers, else its method', () => {
    const models = { regenerate: { provider: 'runway', model: 'gemini_image3_pro', label: 'Gemini 3 Pro' } } as never
    expect(updateWords({ method: 'regenerate', media: 'image' }, true, models)).toEqual({ words: 'Planned first: Re-lay layers, or Regenerate · Gemini 3 Pro', paid: true })
    expect(updateWords({ method: 'relayout', media: 'image' }, true, {})).toEqual({ words: 'Re-lay layers', paid: false })
    expect(updateWords({ method: 'regenerate', method_by: 'person', media: 'image' }, true, models)).toEqual({ words: 'Regenerate · Gemini 3 Pro', paid: true })
    expect(updateWords({ method: 'regenerate', media: 'image' }, false, models)).toEqual({ words: 'Regenerate · Gemini 3 Pro', paid: true })
  })
})

async function updateSet(store: SnapshotDocumentStore, copy: { line?: string; legal?: string }) {
  await systemUpdate(store, (x) => { x.format_sets[SET.id]!.copy = copy }, 'sync')
}
