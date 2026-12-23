// Apply as new version (ui-behaviour 3.12): v(n+1) kind edited with its edits, v(n) unchanged, the
// shot's frame now, its clip out of date, one undo step.
import { describe, expect, it } from 'vitest'
import { systemUpdate } from '../../doc/store'
import { currentFrame, framesOf, staleList } from '../../model/selectors'
import { addFrame, addShots, addTake, job, MAYA, modelStore, SHA } from '../../test/model'
import { applyEditedStep } from './apply'

async function world() {
  const s = modelStore()
  await s.create(MAYA, 'Image editor')
  let ids = { shot: '', v1: '' }
  await systemUpdate(s, (d) => {
    const [shot] = addShots(d, 1)
    const first = job(d, 'frame', [], SHA('a'), { node: { kind: 'shot', id: shot.id } })
    d.jobs[first.id] = first
    const v1 = addFrame(d, shot, SHA('a'), { pick: true, job: first })
    const clip = job(d, 'clip', [SHA('a')], SHA('c'), { node: { kind: 'shot', id: shot.id } })
    d.jobs[clip.id] = clip
    addTake(d, shot, SHA('c'), clip, { pick: true })
    ids = { shot: shot.id, v1: v1.id }
  })
  await s.flush()
  return { s, ...ids }
}

describe('Apply as new version', () => {
  it('saves v2 as an edit of v1, makes it the frame and puts the clip out of date', async () => {
    const w = await world()
    const made = await applyEditedStep(w.s, w.shot, w.v1, { sha: SHA('e'), bytes: 10, w: 1344, h: 768, edits: [{ op: 'text', params: { text: 'Hi' } }] })
    await w.s.flush()
    const d = w.s.get()
    expect(made).toMatchObject({ version: 2, kind: 'edited', parent_id: w.v1, asset: SHA('e'), crew: 'rhea', edits: [{ op: 'text' }] })
    expect(d.frames[w.v1]).toMatchObject({ version: 1, asset: SHA('a') })
    expect(currentFrame(d, w.shot)?.id).toBe(made!.id)
    expect(d.assets[SHA('e')]).toMatchObject({ origin: 'edited', w: 1344, h: 768 })
    expect(staleList(d).some((m) => m.target.kind === 'generation')).toBe(false) // takes are never marked
  })
  it('takes the rights its source picture states, and never makes rights up (UAT 2026-12-11 #65)', async () => {
    const w = await world()
    await systemUpdate(w.s, (d) => { d.assets[SHA('a')] = { ...d.assets[SHA('a')], rights: 'generated' } })
    await applyEditedStep(w.s, w.shot, w.v1, { sha: SHA('e'), bytes: 10, w: 1344, h: 768, edits: [] })
    await w.s.flush()
    expect(w.s.get().assets[SHA('e')]).toMatchObject({ origin: 'edited', rights: 'generated' })
    const bare = await world()
    await systemUpdate(bare.s, (d) => { const { rights: _r, ...a } = d.assets[SHA('a')]; d.assets[SHA('a')] = a })
    await applyEditedStep(bare.s, bare.shot, bare.v1, { sha: SHA('f'), bytes: 10, w: 1344, h: 768, edits: [] })
    await bare.s.flush()
    expect(bare.s.get().assets[SHA('f')].rights).toBeUndefined()
  })
  it('is one undo step', async () => {
    const w = await world()
    await applyEditedStep(w.s, w.shot, w.v1, { sha: SHA('e'), bytes: 10, w: 1344, h: 768, edits: [] })
    await w.s.flush()
    expect(w.s.undoLabels().undo).toMatch(/^apply edits as v2/)
    await w.s.undo()
    await w.s.flush()
    const d = w.s.get()
    expect(framesOf(d, w.shot)).toHaveLength(1)
    expect(currentFrame(d, w.shot)?.id).toBe(w.v1)
    expect(staleList(d)).toHaveLength(0)
  })
})

// features/delayering.clan, phase 2d: Apply on a picture split into layers keeps every layer (hidden ones too) as the new
// version's own stack, its composite the picture saved, in the same one undo step; the old version's stack is never changed.
describe('Apply with layers', () => {
  it('keeps every layer record, hidden ones too, on v2\'s own stack, in one undo step', async () => {
    const { ingestSplit, layersOf } = await import('../../layers/model')
    const { composedFrom } = await import('../../layers/compose')
    const read = (await import('../../../../contracts/examples/job.delayer.json')).default.layers as import('../../layers/types').DelayerResult
    const w = await world()
    const maps = ingestSplit(read, { of: { kind: 'frame', id: w.v1 }, jobId: undefined })
    const stackId = Object.keys(maps.layer_stacks)[0]
    await systemUpdate(w.s, (d) => {
      for (const l of read.layers) d.assets[l.asset] = { sha256: l.asset, kind: 'image', mime: 'image/png', bytes: 10, w: l.px.w, h: l.px.h, origin: 'generated' }
    })
    const layers = layersOf(maps, stackId).map((l, i) => (i === 1 ? { ...l, visible: false } : i === 2 ? { ...l, name: 'Renamed', box: { ...l.box, x: l.box.x + 5 } } : l))
    const made = await applyEditedStep(w.s, w.shot, w.v1, { sha: SHA('e'), bytes: 10, w: 1080, h: 1350, edits: [], stack: { maps, stackId, layers, composedFrom: composedFrom(layers) } })
    await w.s.flush()
    const d = w.s.get()
    expect(made!.stack_id).toBeTruthy()
    const kept = d.layer_stacks![made!.stack_id!]
    expect(kept).toMatchObject({ of: { kind: 'frame', id: made!.id }, w: read.w, h: read.h, composite: SHA('e'), composed_from: composedFrom(layers) })
    const keptLayers = layersOf({ stack_layers: d.stack_layers! }, kept.id)
    expect(keptLayers).toHaveLength(read.layers.length)
    expect(keptLayers.filter((l) => !l.visible)).toHaveLength(1)
    expect(keptLayers[2]).toMatchObject({ name: 'Renamed', from: layers[2].id })
    expect(keptLayers.every((l) => l.stack_id === kept.id && !(l.id in maps.stack_layers))).toBe(true)
    // v1 has no stack and is untouched.
    expect(d.frames[w.v1].stack_id).toBeUndefined()
    await w.s.undo()
    await w.s.flush()
    expect(Object.keys(w.s.get().layer_stacks ?? {})).toHaveLength(0)
    expect(Object.keys(w.s.get().stack_layers ?? {})).toHaveLength(0)
  })
})
