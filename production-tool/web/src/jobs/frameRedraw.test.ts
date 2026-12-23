import { describe, expect, it } from 'vitest'
import type { UiState } from '../doc/ui'
import { initialUi } from '../doc/ui'
import { SnapshotStore, updateDoc } from '../doc/store'
import { putBlob } from '../lib/blobs'
import { currentFrame, shotsOf } from '../model/selectors'
import { purposeOf, purposeWords } from '../model/purpose'
import { MockRelay, mockShotList, type MockRenderer } from '../relay/mock'
import { addKey, addRef, addScene, addShots as planShots, snapshotDoc } from '../test/jobFixtures'
import {
  applyFrameEditStep, cameBackSame, castFrameFor, changeFrame, frameEditCopy, frameEditInput, frameEditMode, frameEditOf,
  landFrameEdit, proposalOf, wasRedrawn,
} from './frameEdit'
import { mockFrameEdit, mockRecasts } from './frameWords'
import { drawFrame, type FrameDeps } from './frames'
import { JobRunner } from './runner'
import { wireJobs } from './wire'

// Change this frame: Edit parts, or Redraw frame (features/frame-edit-or-redraw.clan, mock frame-edit-or-redraw-v2).

const SWAP = 'An Indian seller is selling the cloth to Nigerian buyers'
const flush = () => new Promise((r) => setTimeout(r, 0))

async function onMock(shots = 1) {
  let t = 1_000_000
  let same = false
  const renderer: MockRenderer = {
    async render() { return [{ blob: new Blob([same ? 'same' : `pic-${Math.random()}`], { type: 'image/png' }), mime: 'image/png', w: 16, h: 9 }] },
  }
  const relay = new MockRelay({ renderer, now: () => t, delayMs: 2000, persistKey: null })
  const doc = snapshotDoc()
  const ui = new SnapshotStore<UiState>(initialUi())
  const runner = new JobRunner(relay, doc, ui)
  const deps: FrameDeps = { relay, doc, ui, runner }
  wireJobs(deps)
  const front = await putBlob(new Blob(['front'], { type: 'image/png' }))
  const script = 'Behind them, a line of shoppers waits, arms full of colour.'
  await updateDoc(doc, (d) => {
    addKey(d, 'hero')
    addRef(d, 'hero', 'front', front)
    addScene(d, script)
    const [one] = mockShotList(script, 5, ['hero_front'])
    planShots(d, Array.from({ length: shots }, (_, i) => (i ? { ...one, action: `Shot ${i + 1} at the stall.` } : one)))
  })
  const land = async () => {
    t += 5000
    await runner.pollNow()
    await relay.settled()
    await runner.pollNow()
    await flush()
  }
  for (let i = 0; i < shots; i++) {
    await drawFrame(deps, i, i ? 'next' : 'first')
    await land()
  }
  return { deps, doc, ui, runner, relay, land, shotId: shotsOf(doc.get())[0].id, sameNext: () => { same = true } }
}

describe('the words and the price', () => {
  it('say each mode as the mock does', () => {
    expect(frameEditCopy.mode).toEqual({ edit: 'Edit parts', redraw: 'Redraw frame' })
    expect(frameEditCopy.hint.redraw(5)).toMatch(/^Draws frame 5 again from the shot\./)
    expect(frameEditCopy.send).toEqual({ edit: 'Send', redraw: 'Redraw' })
    expect(frameEditCopy.recast.redraw).toBe('Redraw frame instead')
    expect(frameEditCopy.nothingMade).toBe('Nothing in it changed. Say it another way, or redraw the frame.')
  })
  it('names no price: what a change cost is in Decisions only (features/production-new-ui.clan)', () => {
    expect(JSON.stringify(frameEditCopy)).not.toMatch(/\$|≈|charged/)
  })
})

describe('the mode is kept with the job', () => {
  it('a redraw purpose is "frame_edit redraw" and reads back', () => {
    const words = purposeWords({ for: 'frame_edit', shotId: 'shot_x', mode: 'redraw' })
    expect(words).toBe('frame_edit redraw')
    expect(purposeOf({ purpose: words, node: { kind: 'shot', id: 'shot_x' }, inputs: [] })).toEqual({ for: 'frame_edit', shotId: 'shot_x', mode: 'redraw' })
    expect(purposeWords({ for: 'frame_edit', shotId: 'shot_x' })).toBe('frame_edit')
  })
  it('a job is a redraw when its purpose says so, or the Director agent read it so', () => {
    expect(frameEditMode({ purpose: 'frame_edit redraw' })).toBe('redraw')
    expect(frameEditMode({ purpose: 'frame_edit', director: { model: 'm', promptVersion: 'director.v9.1', rationale: '', output: { frameEdit: { reading: 'redraw', runAs: 'frame' } } } } as never)).toBe('redraw')
    expect(frameEditMode({ purpose: 'frame_edit' })).toBe('edit')
  })
})

describe("the mock relay's reading (as the passthrough and the Director agent)", () => {
  const input = { text: SWAP, shot: { id: 'shot_x', kind: 'shot', duration_s: 2, camera: { size: 'medium_wide' }, action: '', refs: [] } } as never
  it('asks a recast for words that swap the people, redraw recommended, nothing to type', () => {
    const q = mockFrameEdit(input).question!
    expect(q.kind).toBe('recast')
    expect(q.recommended_option_id).toBe('redraw')
    expect(q.options.map((o) => [o.id, o.label])).toEqual([['redraw', 'Redraw frame instead'], ['edit', 'Edit anyway']])
  })
  it('redraws when asked to, or when the answer is redraw; edits when the answer is edit', () => {
    expect(mockFrameEdit({ ...(input as object), mode: 'redraw' } as never).edit).toMatchObject({ reading: 'redraw', runAs: 'frame' })
    expect(mockFrameEdit(input, 'redraw').edit?.reading).toBe('redraw')
    expect(mockFrameEdit(input, 'edit').edit?.reading).toBe('local')
    expect(mockRecasts({ text: 'make her scarf red', shot: {} } as never)).toBe(false)
    expect(mockRecasts({ text: SWAP } as never)).toBe(false) // not a shot's frame
  })
})

describe('Redraw frame on the mock relay', () => {
  it('sends mode redraw with the frame and the shot, keeps it in the purpose, and lands a proposal the Director agent read as redraw', async () => {
    const m = await onMock()
    const v1 = currentFrame(m.doc.get(), m.shotId)!
    const jobId = await changeFrame(m.deps, m.shotId, SWAP, { mode: 'redraw' })
    const req = m.ui.get().jobs[jobId].request!
    expect(req.input.mode).toBe('redraw')
    expect(req.input.image?.sha256).toBe(v1.asset)
    expect(req.input.previousFrame).toBeUndefined()
    expect(m.doc.get().jobs[jobId].purpose).toBe('frame_edit redraw')
    await m.land()
    const d = m.doc.get()
    expect(frameEditOf(d.jobs[jobId])).toMatchObject({ reading: 'redraw', runAs: 'frame' })
    expect(frameEditMode(d.jobs[jobId])).toBe('redraw')
    const p = proposalOf(d, jobId)!
    expect(p.parent_id).toBe(v1.id)
    await applyFrameEditStep(m.doc, jobId, m.shotId)
    expect(currentFrame(m.doc.get(), m.shotId)?.id).toBe(p.id)
  })

  it('an edit that swaps the people waits on the recast; Redraw frame instead resumes the same job as a redraw', async () => {
    const m = await onMock()
    const jobId = await changeFrame(m.deps, m.shotId, SWAP)
    await m.land()
    expect(m.doc.get().jobs[jobId].state).toBe('needs_input')
    expect(Object.values(m.doc.get().asks).find((a) => a.job_id === jobId)?.question.kind).toBe('recast')
    expect(proposalOf(m.doc.get(), jobId)).toBeUndefined()
    await m.runner.answer(jobId, { optionId: 'redraw' })
    await m.land()
    await m.land()
    expect(frameEditOf(m.doc.get().jobs[jobId])?.reading).toBe('redraw')
    expect(proposalOf(m.doc.get(), jobId)).toBeDefined()
  })

  it('Edit anyway resumes the same job as an edit', async () => {
    const m = await onMock()
    const jobId = await changeFrame(m.deps, m.shotId, SWAP)
    await m.land()
    await m.runner.answer(jobId, { optionId: 'edit' })
    await m.land()
    await m.land()
    expect(frameEditOf(m.doc.get().jobs[jobId])?.reading).toBe('local')
  })

  it('a picture that came back the same lands marked, so no Apply is offered', async () => {
    const m = await onMock()
    const jobId = await changeFrame(m.deps, m.shotId, 'make her scarf red [same]')
    await m.land()
    const p = proposalOf(m.doc.get(), jobId)!
    expect(cameBackSame(p)).toBe(true)
    const other = await changeFrame(m.deps, m.shotId, 'make her scarf red')
    await m.land()
    expect(cameBackSame(proposalOf(m.doc.get(), other))).toBe(false)
  })
})

describe('landFrameEdit keeps the mark', () => {
  it('writes unchanged into the edit, with the reading', async () => {
    const m = await onMock()
    const d = structuredClone(m.doc.get())
    const f = landFrameEdit(d, { jobId: 'job_x', op: 'frame_edit', crew: 'dex', outputs: [{ sha256: currentFrame(d, m.shotId)!.asset, url: 'x', mime: 'image/png' }], unchanged: true,
      director: { model: 'm', promptVersion: 'director.v9.1', rationale: '', output: { frameEdit: { reading: 'local', runAs: 'frame' } } } } as never, { shotId: m.shotId })!
    expect(f.edits?.[0]).toEqual({ op: 'frame_edit', params: { reading: 'local', unchanged: true } })
    expect(cameBackSame(f)).toBe(true)
  })
})


// A redraw keeps a redrawn neighbour's people (features/frame-edit-or-redraw.clan, 2026-11-17: shot 4 of the market).
describe('the cast frame', () => {
  const markRedrawn = (doc: ReturnType<typeof snapshotDoc>, shotId: string) =>
    updateDoc(doc, (d) => { currentFrame(d, shotId)!.edits = [{ op: 'frame_edit', params: { reading: 'redraw' } }] })

  it('is the picked frame of the nearest redrawn shot, the one before before the one after, and none otherwise', async () => {
    const { doc } = await onMock(4)
    const ids = shotsOf(doc.get()).map((s) => s.id)
    expect(ids).toHaveLength(4)
    expect(castFrameFor(doc.get(), ids[1])).toBeUndefined()
    await markRedrawn(doc, ids[2])
    expect(wasRedrawn(currentFrame(doc.get(), ids[2]))).toBe(true)
    expect(castFrameFor(doc.get(), ids[1])?.id).toBe(currentFrame(doc.get(), ids[2])!.id)
    await markRedrawn(doc, ids[0])
    expect(castFrameFor(doc.get(), ids[1])?.id).toBe(currentFrame(doc.get(), ids[0])!.id)
    expect(castFrameFor(doc.get(), ids[3])?.id).toBe(currentFrame(doc.get(), ids[2])!.id)
  })

  it('goes only with a redraw, as castFrame', async () => {
    const { doc, relay } = await onMock(2)
    const [first, second] = shotsOf(doc.get()).map((s) => s.id)
    await markRedrawn(doc, second)
    const edit = await frameEditInput(relay, doc.get(), first, SWAP)
    expect(edit.castFrame).toBeUndefined()
    const redraw = await frameEditInput(relay, doc.get(), first, SWAP, { mode: 'redraw' })
    expect(redraw.castFrame?.sha256).toBe(currentFrame(doc.get(), second)!.asset)
  })

  it('a redraw next to a redrawn shot sends it, and the result says who is where', async () => {
    const { deps, doc, ui, land } = await onMock(2)
    const [first, second] = shotsOf(doc.get()).map((s) => s.id)
    await markRedrawn(doc, second)
    const id = await changeFrame(deps, first, SWAP, { mode: 'redraw' })
    expect(ui.get().jobs[id].request!.input.castFrame?.sha256).toBe(currentFrame(doc.get(), second)!.asset)
    await land()
    await land()
    const job = doc.get().jobs[id]
    expect(frameEditOf(job)?.who).toBe(`${SWAP}, as in the frame redrawn next to it.`)
    expect(frameEditCopy.newWhat(frameEditOf(job)?.who)).toBe(`${SWAP}, as in the frame redrawn next to it.`)
    expect(frameEditCopy.newWhat(undefined)).toBe('who is in it and where they stand')
  })
})

// features/pt-storyboard-continuity.clan (flags.storyboardContinuity): a redraw is offered the storyboard's frames like any
// frame, with @anchor and the frame before; a camera the Director agent reads from the person's framing words changes the
// shot's camera on Apply, and a camera the shot already has is no error.
describe('a redraw that follows on (flags.storyboardContinuity)', () => {
  it('carries @anchor, the frame before, the earlier frames offered and the staging; never the frame being redrawn', async () => {
    const m = await onMock(4)
    m.runner.flags = () => ({ storyboardContinuity: true })
    const ids = shotsOf(m.doc.get()).map((s) => s.id)
    await updateDoc(m.doc, (d) => { d.shots[ids[3]].staging = 'The stall at dusk; the shoppers two deep behind the seller.' })
    const id = await changeFrame(m.deps, ids[3], SWAP, { mode: 'redraw' })
    const input = m.ui.get().jobs[id].request!.input
    const frame = (i: number) => currentFrame(m.doc.get(), ids[i])!.asset
    expect(input.image?.sha256).toBe(frame(3))
    expect(input.anchorFrame?.sha256).toBe(frame(0))
    expect(input.previousFrame?.sha256).toBe(frame(2))
    expect((input.offered ?? []).filter((o) => o.role === 'composition').map((o) => [o.from, o.asset.sha256])).toEqual([['this storyboard, shot 2\'s frame', frame(1)]])
    expect((input.offered ?? []).some((o) => o.asset.sha256 === frame(3))).toBe(false)
    expect(input.shot?.staging).toBe('The stall at dusk; the shoppers two deep behind the seller.')
  })

  it('an edit, or the flag off, sends none of them, as before', async () => {
    const m = await onMock(3)
    const ids = shotsOf(m.doc.get()).map((s) => s.id)
    await updateDoc(m.doc, (d) => { d.shots[ids[2]].staging = 'The stall at dusk.' })
    const offId = await changeFrame(m.deps, ids[2], SWAP, { mode: 'redraw' })
    const off = m.ui.get().jobs[offId].request!.input
    m.runner.flags = () => ({ storyboardContinuity: true })
    const editId = await changeFrame(m.deps, ids[2], 'Make her scarf red', {})
    const edit = m.ui.get().jobs[editId].request!.input
    for (const input of [off, edit]) {
      expect([input.anchorFrame, input.previousFrame, input.shot?.staging]).toEqual([undefined, undefined, undefined])
      expect((input.offered ?? []).some((o) => o.from.startsWith('this storyboard'))).toBe(false)
    }
  })

  it('a camera read from the person\'s framing words changes the shot\'s camera on Apply; the camera it has already is no error', async () => {
    const m = await onMock(1)
    const land = (camera: object, jobId: string) => updateDoc(m.doc, (d) => {
      d.jobs[jobId] = { ...structuredClone(Object.values(d.jobs)[0]), id: jobId, op: 'frame_edit', purpose: 'frame_edit redraw',
        director: { model: 'm', promptVersion: 'director.v22', rationale: '', output: { frameEdit: { reading: 'redraw', runAs: 'frame', camera } } } }
      landFrameEdit(d, { jobId, op: 'frame_edit', crew: 'dex', outputs: [{ sha256: `sha256:${jobId.slice(-1).repeat(64)}`, url: 'x', mime: 'image/png' }], director: d.jobs[jobId].director } as never, { shotId: m.shotId })
    })
    await land({ size: 'close_up' }, 'job_redraw_a')
    await applyFrameEditStep(m.doc, 'job_redraw_a', m.shotId)
    expect(m.doc.get().shots[m.shotId].camera.size).toBe('close_up')
    expect(currentFrame(m.doc.get(), m.shotId)?.id).toBe(proposalOf(m.doc.get(), 'job_redraw_a')!.id)
    // The same camera again: the new frame is picked, the camera stays, nothing refused.
    const camera = structuredClone(m.doc.get().shots[m.shotId].camera)
    await land({ size: 'close_up' }, 'job_redraw_b')
    await expect(applyFrameEditStep(m.doc, 'job_redraw_b', m.shotId)).resolves.toBeDefined()
    expect(m.doc.get().shots[m.shotId].camera).toEqual(camera)
    expect(currentFrame(m.doc.get(), m.shotId)?.id).toBe(proposalOf(m.doc.get(), 'job_redraw_b')!.id)
  })
})
