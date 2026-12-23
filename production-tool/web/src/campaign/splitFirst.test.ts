// Make all sizes with "Split the master into layers first" (UAT 2026-12-07, finding 3; features/delayering.clan): the
// master was split only after Make, so every size was planned without layers and made by redraw. With flags.layers on,
// Make splits first: the sizes wait on the split, its read lands the stack, then they are planned with it (re-lay or
// redraw per size). A split that fails plans them as before, and each plan says so. The Make button says what it is doing.
import { describe, expect, it, vi } from 'vitest'

vi.mock('../jobs/assets', () => ({ assetRef: async (_r: unknown, sha: string) => ({ sha256: sha, url: `https://relay.test/${sha.slice(7, 15)}`, mime: 'image/png' }), logoRef: async () => { throw new Error('no logo') } }))
vi.mock('../lib/blobs', () => ({ getBlob: async () => undefined, putBlobAs: async () => undefined }))

import type { DelayerResult, FormatSet, Job, JobInput, ProductionDocument, Size } from '../contracts/types'
import { SnapshotDocumentStore } from '../doc/store'
import { landSizePlan, withSaid } from './make'
import { advanceMasterSplit, planAfterFailedSplits, splitThenPlan, waitingOnSplit } from './masterLayers'
import { stageWords } from './boardWords'

const sha = (c: string) => `sha256:${c.repeat(64)}`
const ID = (n: number) => `size_01K7C00000000000000000SF${String(n).padStart(2, '0')}`
const SET: FormatSet = { id: 'fset_01K7C00000000000000000SF01', v: 1, field_v: {}, master: { kind: 'ref', id: 'r_master', asset: sha('5'), w: 1080, h: 1350 },
  pack: { pack_id: 'campaign-launch', pack_version: 'x' } }
const BILL = { format: { pack_id: 'ooh-uk-ie', pack_version: 'x', format_id: 'uk-96-sheet' }, aspect: { w: 4000, h: 1000 }, delivery: { width: 4000, height: 1000 } }

function size(n: number, over: Partial<Size> = {}): Size {
  return { id: ID(n), v: 1, field_v: {}, set_id: SET.id, rank: `a${n}`, format: { pack_id: 'social', pack_version: 'x', format_id: 'meta-reels-9x16' },
    aspect: { w: 1440, h: 2560 }, delivery: { width: 1440, height: 2560 }, method: 'regenerate', media: 'image', status: 'making', ...over }
}
const RESULT: DelayerResult = { w: 1080, h: 1350, source: sha('5'), model: 'seedream5.5_layers', layers: [
  { asset: sha('b'), px: { w: 1080, h: 1350 }, box: { x: 0, y: 0, w: 1080, h: 1350 }, z: 0, name: 'Background', kind: 'background', guessed: true },
  { asset: sha('c'), px: { w: 400, h: 616 }, box: { x: 680, y: 660, w: 400, h: 616 }, z: 1, name: 'Carton', kind: 'product' },
  { asset: sha('f'), px: { w: 247, h: 47 }, box: { x: 69, y: 55, w: 247, h: 47 }, z: 2, name: 'Logo', kind: 'logo' },
] }

function harness() {
  const d = { format_sets: { [SET.id]: SET }, sizes: { [ID(1)]: size(1, BILL), [ID(2)]: size(2) }, assets: {}, refs: {}, jobs: {}, frames: {}, links: {},
    project: { title: 'Kestrel' }, layer_stacks: {}, stack_layers: {} } as unknown as ProductionDocument
  const store = new SnapshotDocumentStore(d)
  const sent: { op: string; input: JobInput; ctx: { for: string; setId: string; step?: string }; jobId: string }[] = []
  const live: Record<string, string> = {}
  const local: Record<string, { layers?: DelayerResult }> = {}
  const deps = {
    doc: store, relay: {},
    runner: { submit: async (op: string, input: JobInput, _p: string[], ctx: never, jobId: string) => { sent.push({ op, input, ctx, jobId }); return jobId }, liveInfo: (id: string) => (live[id] ? { state: live[id] } : undefined) },
    ui: { get: () => ({ jobs: local }), update: () => undefined },
  } as never
  return { store, sent, live, local, deps }
}
const job = (id: string, step: 'split' | 'read', state: string, parents: string[] = [], error?: string) =>
  ({ id, purpose: `master_layers ${step}`, node: { kind: 'format_set', id: SET.id }, state, parent_ids: parents, created_at: step === 'split' ? '1' : '2', ...(error ? { error: { code: 'provider_error', message: error } } : {}) })

describe('Make splits the master first, then plans the sizes with its layers', () => {
  it('sends the split and the sizes wait on it; nothing is planned yet', async () => {
    const { store, sent, deps } = harness()
    const splitId = await splitThenPlan(deps, SET.id, [ID(1), ID(2)], { max: 8, available: new Set(['regenerate']) })
    expect(splitId).toBeTruthy()
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ op: 'delayer', ctx: { for: 'master_layers', setId: SET.id, step: 'split' } })
    expect(sent[0]!.input.delayer).toMatchObject({ step: 'split', image: sha('5'), max_layers: 8 })
    expect(waitingOnSplit(store.get(), SET.id, splitId!)).toEqual([ID(1), ID(2)])
    expect(store.get().sizes[ID(1)]!.status).toBe('making')
  })

  it('when the read lands the stack, the waiting sizes are planned with it: re-lay or redraw per size', async () => {
    const { store, sent, live, local, deps } = harness()
    const splitId = (await splitThenPlan(deps, SET.id, [ID(1), ID(2)], { max: 8, available: new Set(['regenerate']) }))!
    await store.update((x) => { x.jobs[splitId] = job(splitId, 'split', 'completed') as never; x.jobs.job_R = job('job_R', 'read', 'completed', [splitId]) as never })
    live[splitId] = 'completed'
    live.job_R = 'completed'
    local[splitId] = { layers: RESULT }
    local.job_R = { layers: { ...RESULT, read: RESULT.layers.map((l) => ({ z: l.z, name: l.name, kind: l.kind })), read_by: 'claude' } }
    expect(await advanceMasterSplit(deps, SET.id)).toBe('landed')
    const plans = sent.filter((s) => s.input.resize?.step === 'plan')
    expect(plans.length).toBeGreaterThan(0)
    for (const p of plans) {
      expect(p.input.resize!.stack?.layers.map((l) => l.kind)).toEqual(['background', 'product', 'logo'])
      for (const s of p.input.resize!.sizes!) expect(s.methods).toEqual(['relayout', 'regenerate'])
    }
    expect(plans.flatMap((p) => p.input.resize!.sizes!.map((s) => s.sizeId)).sort()).toEqual([ID(1), ID(2)])
    // Planned once: the sizes now name their plan jobs, so a second landing plans nothing.
    expect(waitingOnSplit(store.get(), SET.id, splitId)).toEqual([])
  })

  it('a split that fails plans the sizes without layers, and each plan says so', async () => {
    const { store, sent, deps } = harness()
    const splitId = (await splitThenPlan(deps, SET.id, [ID(1), ID(2)], { max: 8 }))!
    await store.update((x) => { x.jobs[splitId] = job(splitId, 'split', 'failed', [], 'Runway refused the picture') as never })
    expect(await planAfterFailedSplits(deps, store.get())).toBe(2)
    expect(await planAfterFailedSplits(deps, store.get())).toBe(0) // once
    const plans = sent.filter((s) => s.input.resize?.step === 'plan')
    expect(plans.length).toBeGreaterThan(0)
    for (const p of plans) expect(p.input.resize!.stack).toBeUndefined()
    const planned = plans[0]!
    const ids = planned.input.resize!.sizes!.map((s) => s.sizeId)
    const landed = { jobId: planned.jobId, op: 'resize', state: 'completed', sizePlan: { by: 'claude', sizes: ids.map((id) => ({ sizeId: id, method: 'regenerate', words: 'Drawn again wide.' })) } } as unknown as Job
    await landSizePlan(deps, landed, { setId: SET.id })
    for (const id of ids) expect(store.get().sizes[id]!.plan?.words).toBe('Drawn again wide. The master could not be split into layers (Runway refused the picture), so this size was planned without them.')
  })

  it('a sentence added to a plan keeps within the document\'s 600 characters', () => {
    const out = withSaid('word '.repeat(150).trim(), 'The master could not be split into layers, so this size was planned without them.')
    expect(out.length).toBeLessThanOrEqual(600)
    expect(out.endsWith('planned without them.')).toBe(true)
  })
})

describe('the Make button says what Make is doing', () => {
  it('splitting, then the Producer planning N sizes (or the house rules), never just "Starting…" while it waits', () => {
    expect(stageWords(null)).toBe('Starting…')
    expect(stageWords({ kind: 'splitting' })).toBe('Splitting the master into layers…')
    expect(stageWords({ kind: 'planning', sizes: 6, by: 'claude' })).toBe('The Producer is planning 6 sizes…')
    expect(stageWords({ kind: 'planning', sizes: 1, by: 'rules' })).toBe('Planning 1 size by the house rules…')
  })
})
