// The size planner on the web (features/art-director.clan, slices C and E): the plan step's request (one job per
// channel's chunk of at most 6, the methods kept to the person's consent), the plan landing on the sizes waiting on
// it and each sent with its scene and model, the layout's order (a person's box > the plan's > the rule's), Redo with
// words reaching the planner only, and the mock relay's rules plan.

import { describe, expect, it, vi } from 'vitest'

vi.mock('../jobs/assets', () => ({ assetRef: async (_r: unknown, sha: string) => ({ sha256: sha, url: `https://relay.test/${sha.slice(7, 15)}`, mime: 'image/png' }), logoRef: async () => { throw new Error('no logo') } }))
vi.mock('../lib/blobs', () => ({ getBlob: async () => undefined, putBlobAs: async () => undefined }))

import type { FormatSet, Job, JobInput, ModelChoice, ProductionDocument, Size } from '../contracts/types'
import { SnapshotDocumentStore } from '../doc/store'
import { purposeNode, purposeOf, purposeWords } from '../model/purpose'
import { applyPlan, isSuggestion, landSizePlan, planMethods, planSizes, PLAN_CHUNK, redoWithWords, resizeProviderOf, sendSize } from './make'
import { layoutInput, layoutType, type LayoutIn } from './layout'
import { methodModelChoices, methodModels, modelLabel } from './rules'
import { mockSizePlan } from '../relay/mock'

const sha = (c: string) => `sha256:${c.repeat(64)}`
const SET: FormatSet = { id: 'fset_01K7C00000000000000000CF01', v: 1, field_v: {}, master: { kind: 'ref', id: 'r_master', asset: sha('5'), w: 1536, h: 864 },
  pack: { pack_id: 'campaign-launch', pack_version: 'x' }, protect: { boxes: [{ role: 'product', label: 'can', x: 690, y: 300, w: 160, h: 360 }] }, copy: { line: 'First light. First sip.' } }
const ID = (n: number) => `size_01K7C00000000000000000CS${String(n).padStart(2, '0')}`

function size(n: number, over: Partial<Size> = {}): Size {
  return { id: ID(n), v: 1, field_v: {}, set_id: SET.id, rank: `a${n}`, format: { pack_id: 'social', pack_version: 'x', format_id: 'meta-reels-9x16' },
    aspect: { w: 1440, h: 2560 }, delivery: { width: 1440, height: 2560 }, method: 'crop', media: 'image', crop: { x: 525, y: 0, w: 486, h: 864 }, crop_by: 'rule',
    status: 'making', ...over }
}
const OOH = { format: { pack_id: 'ooh-uk-ie', pack_version: 'x', format_id: 'uk-96-sheet' }, aspect: { w: 14400, h: 3600 }, delivery: { width: 14400, height: 3600 } }
function doc(sizes: Size[]): ProductionDocument {
  return { format_sets: { [SET.id]: SET }, sizes: Object.fromEntries(sizes.map((s) => [s.id, s])), assets: {}, refs: {}, jobs: {}, frames: {}, project: { title: 'First Light' } } as unknown as ProductionDocument
}
function harness(sizes: Size[]) {
  const store = new SnapshotDocumentStore(doc(sizes))
  const sent: { op: string; input: JobInput; ctx: { for: string; setId: string; sizeId?: string }; jobId: string; pick?: ModelChoice }[] = []
  const deps = { doc: store, relay: {}, runner: { submit: async (op: string, input: JobInput, _p: unknown, ctx: never, jobId: string, pick?: ModelChoice) => { sent.push({ op, input, ctx, jobId, pick }); return jobId } } } as never
  return { store, sent, deps }
}

describe('the plan step', () => {
  it('keeps its purpose on the set', () => {
    const p = { for: 'size_plan' as const, setId: SET.id }
    expect(purposeOf({ purpose: purposeWords(p), node: purposeNode(doc([]), p, 'job_x'), inputs: [] })).toEqual(p)
  })

  it('sends one job per channel, at most 6 sizes each, and the sizes name their plan job', async () => {
    const sizes = [...Array.from({ length: 8 }, (_, i) => size(i + 1)), size(20, { ...OOH, method: 'regenerate' })]
    const { store, sent, deps } = harness(sizes)
    const jobs = await planSizes(deps, SET.id, sizes.map((s) => s.id))
    expect(jobs).toHaveLength(3)
    expect(sent.map((x) => x.input.resize?.sizes?.length)).toEqual([PLAN_CHUNK, 2, 1])
    for (const x of sent) {
      expect(x.op).toBe('resize')
      expect(x.input.resize?.step).toBe('plan')
      expect(x.input.resize?.method).toBeUndefined()
      expect(x.input.image?.sha256).toBe(sha('5'))
      expect(x.input.resize?.copy?.line).toBe('First light. First sip.')
      expect(x.ctx).toEqual({ for: 'size_plan', setId: SET.id })
    }
    const ooh = sent[2].input.resize!.sizes![0]
    expect(ooh.channel).toBe('ooh')
    expect(ooh.rule).toBe('regenerate')
    expect(ooh.readAt).toBe('50m') // format-packs read_at (slice F)
    expect(sent[0].input.resize!.sizes![0].readAt).toBe('phone')
    expect(ooh.safe!.w).toBeGreaterThan(0)
    expect(store.get().sizes[ID(20)].job_id).toBe(jobs[2])
    expect(store.get().sizes[ID(1)].status).toBe('making')
  })

  it('offers the paid methods that fit to a free size too (owner, 2026-12-06); a paid size may move to a crop', () => {
    const wideCrop = size(1, { ...OOH, method: 'crop' })
    expect(planMethods(SET, wideCrop)).toContain('crop')
    expect(planMethods(SET, wideCrop)).toContain('regenerate')
    const paid = size(2, { ...OOH, method: 'regenerate' })
    const m = planMethods(SET, paid)
    expect(m).toContain('regenerate')
    expect(m.every((x) => ['crop', 'extend', 'regenerate'].includes(x))).toBe(true)
    // Extend off for the agency: never offered.
    expect(planMethods(SET, paid, new Set(['crop', 'layout', 'regenerate']))).not.toContain('extend')
  })
})

describe('the plan landing', () => {
  const planJob = (jobId: string, sizes: Job['sizePlan']) => ({ jobId, op: 'resize', state: 'completed', sizePlan: sizes }) as unknown as Job

  it('writes each waiting size\'s plan and sends it with its scene and the model the plan chose', async () => {
    const { store, sent, deps } = harness([size(1, { job_id: 'job_P' }), size(2, { ...OOH, method: 'regenerate', job_id: 'job_P' }), size(3, { job_id: 'job_OTHER' })])
    await landSizePlan(deps, planJob('job_P', { by: 'claude', sizes: [
      { sizeId: ID(1), method: 'crop', words: 'Cropped round the can.', boxes: { line: { x: 0.1, y: 0.15, w: 0.8, h: 0.08 } } },
      { sizeId: ID(2), method: 'regenerate', model: 'gemini_image3_pro', scene: 'The road runs far right.', product: { anchor: 'right', scale: 0.5 }, words: 'Drawn again wide.' },
      { sizeId: ID(3), method: 'crop', words: 'Not mine.' },
    ] }), { setId: SET.id }, 'human:p_a')
    await new Promise((r) => setTimeout(r, 0))
    const d = store.get()
    expect(d.sizes[ID(1)].plan).toMatchObject({ words: 'Cropped round the can.', method: 'crop', by: 'claude' })
    expect(d.sizes[ID(3)].plan).toBeUndefined()
    const two = sent.find((x) => x.ctx.sizeId === ID(2))!
    expect(two.input.resize?.method).toBe('regenerate')
    expect(two.input.resize?.scene).toBe('The road runs far right.')
    expect(two.input.resize?.product).toEqual({ anchor: 'right', scale: 0.5 })
    expect(two.pick).toEqual({ provider: 'runway', model: 'gemini_image3_pro' })
    const one = sent.find((x) => x.ctx.sizeId === ID(1))!
    expect(one.pick).toBeUndefined()
    expect(one.input.resize?.scene).toBeUndefined()
    // The plan's line box is the layout's.
    expect(one.input.resize?.layers?.find((l) => l.kind === 'line')?.box).toEqual({ x: 0.1, y: 0.15, w: 0.8, h: 0.08 })
    expect(sent.some((x) => x.ctx.sizeId === ID(3))).toBe(false)
  })

  it('a method the plan changed takes the crop it needs', () => {
    const d = doc([size(1, { method: 'extend', crop: undefined, job_id: 'job_P' })])
    applyPlan(d, 'job_P', { sizeId: ID(1), method: 'crop', words: 'A crop holds it.' }, 'claude')
    expect(d.sizes[ID(1)].method).toBe('crop')
    expect(d.sizes[ID(1)].crop?.w).toBeGreaterThan(0)
  })

  it('a resize model names its provider', () => {
    expect(resizeProviderOf('gemini_image3_pro')).toBe('runway')
    expect(resizeProviderOf('ideogram_4_5')).toBe('runway')
    expect(resizeProviderOf('nope')).toBeUndefined()
  })

  it('a regenerate may run on Gemini 3 Pro or Gemini 3.1 Flash (slice D); the plan\'s Flash goes as the job\'s pick', async () => {
    const choices = methodModelChoices()
    expect(choices.regenerate?.map((m) => m.model)).toEqual(['gemini_image3_pro', 'gemini_image3.1_flash'])
    expect(choices.extend?.map((m) => m.model)).toEqual(['ideogram_4_5'])
    expect(methodModels().regenerate?.model).toBe('gemini_image3_pro') // the default stays
    expect(modelLabel('gemini_image3.1_flash')).toBe('Gemini 3.1 Flash')
    const { sent, deps } = harness([size(2, { ...OOH, method: 'regenerate', job_id: 'job_P' })])
    await landSizePlan(deps, planJob('job_P', { by: 'claude', sizes: [{ sizeId: ID(2), method: 'regenerate', model: 'gemini_image3.1_flash', words: 'Drawn at 4:1.' }] }), { setId: SET.id })
    await new Promise((r) => setTimeout(r, 0))
    expect(sent[0].pick).toEqual({ provider: 'runway', model: 'gemini_image3.1_flash' })
  })

  it('the mock\'s plan sends a 4:1 redraw to Flash and a 4:5 one to Pro', () => {
    const plan = mockSizePlan({ resize: { step: 'plan', masterSize: { w: 1, h: 1 }, sizes: [
      { sizeId: ID(1), formatId: 'a', channel: 'ooh', delivery: { width: 4000, height: 1000 }, methods: ['regenerate'], rule: 'regenerate' },
      { sizeId: ID(2), formatId: 'b', channel: 'social', delivery: { width: 1440, height: 1800 }, methods: ['regenerate'], rule: 'regenerate' }] } })
    expect(plan.sizes.map((s) => s.model)).toEqual(['gemini_image3.1_flash', 'gemini_image3_pro'])
  })
})

describe('the layout\'s order: a person\'s box, then the plan\'s, then the rule\'s', () => {
  const base: LayoutIn = { w: 1080, h: 1920, channel: 'social', fracs: [0.06, 0.14, 0.06, 0.35], copy: { line: 'First light.' }, brand: { logo: { sha256: sha('a'), w: 600, h: 200 }, colour: '#FFFFFF', field: '#141414' } }
  const planned = { line: { x: 0.1, y: 0.2, w: 0.8, h: 0.06 }, logo: { x: 0.7, y: 0.55, w: 0.2, h: 0.05 } }
  it('the plan wins over the rule, and the logo keeps its shape inside the plan\'s box', () => {
    const rule = layoutType(base).find((l) => l.kind === 'line')!.box
    const laid = layoutType({ ...base, plan: planned })
    expect(laid.find((l) => l.kind === 'line')!.box).toEqual(planned.line)
    expect(rule).not.toEqual(planned.line)
    const logo = laid.find((l) => l.kind === 'logo')!.box
    expect(logo.x).toBeGreaterThanOrEqual(0.7 - 1e-9)
    expect(logo.y + logo.h).toBeLessThanOrEqual(0.6 + 1e-9)
  })
  it('a person\'s box wins over the plan', () => {
    const mine = { x: 0.2, y: 0.3, w: 0.5, h: 0.05 }
    const laid = layoutType({ ...base, plan: planned, overrides: { line: { box: mine } } })
    expect(laid.find((l) => l.kind === 'line')!.box).toEqual(mine)
  })
  it('keepOff moves the plan\'s line off what must stay, never a person\'s', () => {
    const keep = [{ x: 0.05, y: 0.15, w: 0.9, h: 0.15 }]
    const top = { ...planned, logo: { x: 0.7, y: 0.16, w: 0.2, h: 0.03 } }
    const moved = layoutType({ ...base, plan: top, keep }).find((l) => l.kind === 'line')!.box
    expect(moved.y).not.toBeCloseTo(planned.line.y)
    const mine = { x: 0.1, y: 0.2, w: 0.8, h: 0.06 }
    const kept = layoutType({ ...base, plan: top, keep, overrides: { line: { box: mine } } }).find((l) => l.kind === 'line')!.box
    expect(kept).toEqual(mine)
  })
  it('a method changed by hand is laid out by the rule', () => {
    const s = size(1, { method: 'extend', plan: { words: 'x', method: 'crop', boxes: planned, by: 'claude', at: '2026-12-05T00:00:00Z' } })
    expect(layoutInput(doc([s]), SET, s).plan).toBeUndefined()
    expect(layoutInput(doc([s]), SET, { ...s, method: 'crop' }).plan).toEqual(planned)
  })
})

describe('Redo with words', () => {
  it('the words go to the planner for this size only; the size is then made without them', async () => {
    const { store, sent, deps } = harness([size(1, { status: 'ready', asset: sha('1') }), size(2, { status: 'ready', asset: sha('2') })])
    const job = await redoWithWords(deps, ID(1), 'move the line to the top')
    expect(job).toBeTruthy()
    expect(sent).toHaveLength(1)
    expect(sent[0].input.resize?.notes).toBe('move the line to the top')
    expect(sent[0].input.resize?.sizes?.map((s) => s.sizeId)).toEqual([ID(1)])
    expect(store.get().sizes[ID(2)].job_id).toBeUndefined()
    await landSizePlan(deps, { jobId: job!, op: 'resize', state: 'completed', sizePlan: { by: 'claude', sizes: [{ sizeId: ID(1), method: 'crop', words: 'Line at the top now.', boxes: { line: { x: 0.1, y: 0.15, w: 0.8, h: 0.06 } } }] } } as unknown as Job, { setId: SET.id })
    await new Promise((r) => setTimeout(r, 0))
    expect(store.get().sizes[ID(1)].plan?.notes).toBe('move the line to the top')
    const made = sent.at(-1)!
    expect(made.ctx.sizeId).toBe(ID(1))
    expect(JSON.stringify(made.input)).not.toContain('move the line')
  })
  it('sendSize alone never carries a plan\'s notes', async () => {
    const { sent, deps } = harness([size(1, { method: 'regenerate', ...OOH, plan: { words: 'w', method: 'regenerate', scene: 'A road.', notes: 'make it pink', by: 'claude', at: '2026-12-05T00:00:00Z' } })])
    await sendSize(deps, SET.id, ID(1))
    expect(JSON.stringify(sent[0].input)).not.toContain('pink')
    expect(sent[0].input.resize?.scene).toBe('A road.')
  })
})

describe('the mock relay\'s plan', () => {
  it('is the rules, in words, and echoes the person\'s words', () => {
    const plan = mockSizePlan({ resize: { step: 'plan', masterSize: { w: 1, h: 1 }, notes: 'bigger can', sizes: [
      { sizeId: ID(1), formatId: 'x', channel: 'social', delivery: { width: 1, height: 1 }, methods: ['crop', 'extend'], rule: 'extend' }] } })
    expect(plan.by).toBe('rules')
    expect(plan.sizes[0]).toMatchObject({ sizeId: ID(1), method: 'extend' })
    expect(plan.sizes[0].words).toContain('bigger can')
  })
})

describe('a paid plan for a free size (owner, 2026-12-06)', () => {
  it('is kept as a suggestion: the size stays free until the person sends it', () => {
    const d = doc([size(1, { ...OOH, method: 'crop', job_id: 'job_S' })])
    applyPlan(d, 'job_S', { sizeId: ID(1), method: 'regenerate', model: 'gemini_image3.1_flash', words: 'Drawn again wide.' }, 'claude')
    expect(d.sizes[ID(1)]!.method).toBe('crop')
    expect(d.sizes[ID(1)]!.plan?.method).toBe('regenerate')
    expect(isSuggestion(d.sizes[ID(1)]!)).toBe(true)
  })
  it('is not a suggestion when the size was sent paid: the plan moves it', () => {
    const d = doc([size(1, { ...OOH, method: 'extend', job_id: 'job_T' })])
    applyPlan(d, 'job_T', { sizeId: ID(1), method: 'regenerate', words: 'Drawn again.' }, 'claude')
    expect(d.sizes[ID(1)]!.method).toBe('regenerate')
    expect(isSuggestion(d.sizes[ID(1)]!)).toBe(false)
  })
})
