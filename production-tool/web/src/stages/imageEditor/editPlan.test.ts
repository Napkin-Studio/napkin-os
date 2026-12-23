// Make N changes (features/claude-layer.clan item 11): which masks a plan takes, the rows a plan runs as, straight
// through, the History line, and the refs and notes every Fill carries (item 6).
import { describe, expect, it, vi } from 'vitest'
import type { EditPlan, ProductionDocument } from '../../contracts/types'
import { loadJson } from '../../test/schemas'
import { addEdit, EMPTY, hasFill, toggleHidden, undoEdit, unfilledMasks, type Edit, type EditSession, type MaskOp } from './edits'
import { editNotes, fillRefs, nextPlanStep, planHistory, planLabel, planMasks, planReady, planRows, stepsOf, unionOps } from './editPlan'
import { applyProblem, feather, plan } from './compose'

vi.mock('../../jobs/assets', () => ({ assetRef: async (_relay: unknown, sha: string) => ({ sha256: sha, url: `https://cdn.test/${sha}`, mime: 'image/png' }) }))

const op = (x: number): MaskOp => ({ t: 'lasso', mode: 'add', pts: [{ x, y: 0.1 }, { x: x + 0.1, y: 0.1 }, { x: x + 0.1, y: 0.3 }, { x, y: 0.3 }] })
const mask = (id: string, name: string, x: number, extra: Partial<Extract<Edit, { kind: 'mask' }>> = {}): Edit => ({ id, kind: 'mask', name, ops: [op(x)], ...extra })
const two = (): EditSession => addEdit(addEdit(EMPTY, mask('m1', 'Mask 1', 0.1, { words: 'a red scarf' })), mask('m2', 'Mask 2', 0.6, { remove: true }))

describe('which masks a plan takes', () => {
  it('two masks with words (or Remove) make a plan; one alone, an empty or a hidden one does not', () => {
    expect(planMasks(two()).map((m) => m.id)).toEqual(['m1', 'm2'])
    expect(planReady(two())).toBe(true)
    expect(planReady(addEdit(EMPTY, mask('m1', 'Mask 1', 0.1, { words: 'x' })))).toBe(false)
    expect(planReady(addEdit(two(), mask('m3', 'Mask 3', 0.4)))).toBe(true)
    expect(planMasks(toggleHidden(two(), 'm2')).map((m) => m.id)).toEqual(['m1'])
  })

  it('a plan on its way spends its masks: no "Next: Fill", no second plan', () => {
    const s = addEdit(two(), { id: 'p', kind: 'plan', jobId: 'job_plan', maskIds: ['m1', 'm2'] })
    expect(hasFill(s, 'm1')).toBe(true)
    expect(unfilledMasks(s)).toBe(0)
    expect(planReady(s)).toBe(false)
  })
})

describe('the rows a plan runs as', () => {
  const byN = (s: EditSession) => (n: number) => s.edits.find((e): e is Extract<Edit, { kind: 'mask' }> => e.id === ['m1', 'm2'][n - 1] && e.kind === 'mask')
  const provider = () => 'runway'

  it('steps: one fill per step with its masks\' union, kept outside, on the plan\'s model, with its refs', () => {
    const p: EditPlan = { mode: 'steps', by: 'claude', words: 'Two separate areas.', steps: [
      { n: 1, masks: [1], model: 'ideogram_4_5', prompt: 'A red wool scarf around her neck.', refs: ['scarf_main'] },
      { n: 2, masks: [2], model: 'ideogram_4_5', prompt: '', remove: true },
    ] }
    const rows = planRows(p, { jobId: 'job_plan', maskIds: ['m1', 'm2'] }, byN(two()), provider)
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({ kind: 'fill', maskId: 'm1', maskIds: ['m1'], words: 'A red wool scarf around her neck.', keepOutside: true, plan: { jobId: 'job_plan', step: 1, provider: 'runway', model: 'ideogram_4_5', refs: ['scarf_main'] } })
    expect(rows[1]).toMatchObject({ kind: 'fill', maskId: 'm2', remove: true, plan: { step: 2 } })
  })

  it('one pass: one whole row on the whole-picture model, pasted back inside both masks only', () => {
    const p: EditPlan = { mode: 'one_pass', by: 'claude', model: 'gemini_image3_pro', prompt: 'Warm evening light; a red scarf; the bin gone.', words: 'The light touches both.' }
    const [row] = planRows(p, { jobId: 'job_plan', maskIds: ['m1', 'm2'] }, byN(two()), provider)
    expect(row).toMatchObject({ kind: 'whole', words: 'Warm evening light; a red scarf; the bin gone.', plan: { step: 1, model: 'gemini_image3_pro' } })
    expect((row as Extract<Edit, { kind: 'whole' }>).keepOps).toEqual(unionOps([{ ops: [op(0.1)] }, { ops: [op(0.6)] }]))
  })

  it('runs straight through: step 2 goes once step 1 is ready; a failed step leaves the rest waiting, said plainly', () => {
    let s = addEdit(two(), { id: 'p', kind: 'plan', jobId: 'job_plan', maskIds: ['m1', 'm2'] })
    const p: EditPlan = { mode: 'steps', by: 'rules', words: '', steps: [1, 2, 3].map((n) => ({ n, masks: [n === 3 ? 2 : n], model: 'm', prompt: `s${n}` })) }
    for (const r of planRows(p, { jobId: 'job_plan', maskIds: ['m1', 'm2'] }, byN(s), provider)) s = addEdit(s, { ...r, jobId: `job_s${r.plan.step}`, unsent: true } as Edit)
    const steps = stepsOf(s, 'job_plan')
    const states: Record<string, string> = { job_s1: 'waiting', job_s2: 'waiting', job_s3: 'waiting' }
    const stateOf = (e: Edit) => states[(e as { jobId: string }).jobId] as never
    expect(nextPlanStep(steps, stateOf).send?.jobId).toBe('job_s1')
    states.job_s1 = 'running'
    expect(nextPlanStep(steps, stateOf)).toEqual({})
    states.job_s1 = 'ready'
    expect(nextPlanStep(steps, stateOf).send?.jobId).toBe('job_s2')
    states.job_s2 = 'failed'
    expect(nextPlanStep(steps, stateOf)).toEqual({ note: 'Step 2 did not work; step 3 is waiting.' })
    // Undoing the plan takes its steps with it.
    expect(stepsOf(undoEdit(s, 'p'), 'job_plan')).toEqual([])
  })

  it('says the plan in the row and in History, one line', () => {
    const steps: EditPlan = { mode: 'steps', by: 'claude', words: 'Separate areas.', steps: [{ n: 1, masks: [1], model: 'm', prompt: 'a' }, { n: 2, masks: [2], model: 'm', prompt: 'b' }] }
    const e = { id: 'p', kind: 'plan' as const, jobId: 'j', maskIds: ['m1', 'm2', 'm3'] }
    expect(planLabel(e, undefined, true)).toBe('Plan · 3 changes · working')
    expect(planLabel(e, steps, false)).toBe('Plan · 2 steps')
    expect(planLabel(e, { mode: 'one_pass', by: 'claude', model: 'gemini_image3_pro', prompt: 'x', words: '' }, false)).toBe('Plan · one pass on Gemini 3 Pro')
    expect(planHistory(steps, 3)).toEqual({ action: 'planned 3 changes in 2 steps', rationale: 'Separate areas.' })
    expect(planHistory({ mode: 'one_pass', by: 'claude', model: 'gemini_image3_pro', prompt: 'x', words: 'They touch.' }, 3).action).toBe('planned 3 changes: one pass on Gemini 3 Pro')
  })
})

describe('a one pass is pasted back inside its masks (compose)', () => {
  const FRAME = { sha: 'sha256:frame', w: 1344, h: 768 }
  it('a whole result with keepOps is a feathered fill over the picture, not a new base', () => {
    const s = addEdit(EMPTY, { id: 'w', kind: 'whole', words: 'x', jobId: 'job_w', keepOps: [op(0.1)], plan: { jobId: 'p', step: 1, provider: 'runway', model: 'g' } })
    const p = plan(s, FRAME, () => ({ sha: 'sha256:pass', w: 1344, h: 768 }))
    expect(p.steps.map((x) => x.kind)).toEqual(['base', 'fill'])
    expect(p.steps[1]).toMatchObject({ kind: 'fill', keepOutside: true, feather: true })
    expect(applyProblem(addEdit(EMPTY, { id: 'w', kind: 'whole', words: 'x', jobId: 'job_w', keepOps: [] }), FRAME, () => FRAME)).toMatch(/no area left/)
  })
  it('feather softens an edge and keeps the inside and the far outside', () => {
    const w = 40, h = 4
    const m = new Uint8Array(w * h)
    for (let y = 0; y < h; y++) for (let x = 0; x < 20; x++) m[y * w + x] = 255
    const f = feather(m, w, h, 2)
    expect(f[1 * w + 5]).toBe(255)
    expect(f[1 * w + 35]).toBe(0)
    expect(f[1 * w + 19]).toBeGreaterThan(0)
    expect(f[1 * w + 19]).toBeLessThan(255)
  })
})

describe('what every Fill carries (items 6 and 11)', () => {
  const d = (): ProductionDocument => {
    const x = structuredClone(loadJson<ProductionDocument>('examples/document.ad.json'))
    return x
  }
  it('the @names in the words; an unknown @name is refused before anything is sent', async () => {
    const doc = d()
    const named = Object.values(doc.refs).find((r) => r.asset && r.role === 'character')!
    const got = await fillRefs({} as never, doc, `put @${named.key}_${named.variant} on the bench`, { kind: 'picture', nodeId: 'node_x' })
    expect(got.refs.map((r) => r.id)).toContain(named.id)
    await expect(fillRefs({} as never, doc, 'a scarf like @nobody_here', { kind: 'picture', nodeId: 'node_x' })).rejects.toThrow('@nobody_here is not a name')
  })
  it('a product linked into the edited node is offered, for the Producer to add with a reason', async () => {
    const doc = d()
    const product = Object.values(doc.refs).find((r) => r.asset)!
    product.role = 'product'
    doc.links.link_prod = { id: 'link_prod', v: 1, field_v: {}, from: { kind: 'ref', id: product.id }, to: { kind: 'shot', id: 'shot_01K7A000000000000000000015' }, role: 'product' } as never
    const got = await fillRefs({} as never, doc, 'a red label', { kind: 'shot', shotId: 'shot_01K7A000000000000000000015' })
    expect(got.offered).toContainEqual(expect.objectContaining({ id: product.id, from: 'linked to the picture' }))
    expect(got.refs.some((r) => r.id === product.id)).toBe(false)
  })
  it('the Review agent\'s flag and a size\'s plan words go as notes', () => {
    const doc = d()
    expect(editNotes(doc, { kind: 'shot', shotId: 's' }, { note: 'The logo is cut off.' })).toEqual([{ kind: 'note', title: 'Review flag', text: 'The logo is cut off.' }])
    doc.sizes = { size_1: { plan: { words: 'Crop to the bottle.', scene: 'A kitchen at dawn', method: 'crop', by: 'claude', at: '2026-12-06T00:00:00Z' } } } as never
    expect(editNotes(doc, { kind: 'size', sizeId: 'size_1' })).toEqual([{ kind: 'note', title: 'Size plan', text: 'Crop to the bottle. Scene: A kitchen at dawn' }])
  })
})
