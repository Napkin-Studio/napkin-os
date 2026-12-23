// A Set's view is a plan of the shot, never a picture in the video (#547). The live run: box 1 joined shots 1 and 2, shot 2
// "laid out as @set_shot-4"; the view went to WAN 3 beside the two frames, and the take cut to the placeholder render.
import { describe, expect, it } from 'vitest'
import type { Generation, Id, JobInput, ProductionDocument, Shot } from '../contracts/types'
import { SnapshotDocumentStore, SnapshotStore } from '../doc/store'
import { initialUi, type UiState } from '../doc/ui'
import { putBlob } from '../lib/blobs'
import { mainStoryboard, mainVideo } from '../model/selectors'
import { MockRelay } from '../relay/mock'
import { boxModelCant } from '../rooms/boxModel'
import { boxPictures } from '../rooms/joinCut'
import type { Box } from '../rooms/model'
import { setStartFrame, startPicture } from '../rooms/newBox'
import { MAYA, addRef, snapshotDoc } from '../test/jobFixtures'
import { addFrame, addShots, asset } from '../test/model'
import { newSet } from '../set/model'
import { makeClip, makeTake } from './clips'
import type { FrameDeps } from './frames'
import { isLayoutGuide, LAYOUT_NOT_A_FRAME, namesVideoPicture, withoutLayoutGuides } from './layoutGuides'
import { remakeWith } from './remake'
import { JobRunner } from './runner'

const WORDS = ['The guest walks in under the arch, laid out as @set_shot-1.', '@mia_front crosses the lawn (laid out as @set_shot-4), past the marquees.']

/** Two shots drawn from two Set views, joined, with a person's picture named in shot 2. `frames`: drawn already. */
async function joined(frames = true) {
  const d = structuredClone(snapshotDoc(MAYA).get()) as ProductionDocument
  const [f1, f2, v1, v4, mia] = await Promise.all(['f1', 'f2', 'view 1', 'view 4', 'mia'].map((w) => putBlob(new Blob([w], { type: 'image/png' }))))
  for (const s of [f1, f2, v1, v4, mia]) d.assets[s] = asset(s)
  const shots = addShots(d, 2)
  shots.forEach((s, i) => { Object.assign(s, { duration_s: 4, action: WORDS[i] }); if (frames) addFrame(d, s, [f1, f2][i], { pick: true }) })
  const views = ([['shot-1', v1], ['shot-4', v4]] as const).map(([cam, sha]) => {
    const r = addRef(d, 'set', cam, sha, 'layout')
    r.label = `Lawn · ${cam === 'shot-4' ? 'Marquees' : 'Arrival'}`
    return [cam, { ref: r.id, at: '2026-12-21T10:00:00.000Z' }] as const
  })
  const front = addRef(d, 'mia', 'front', mia, 'character')
  const set = newSet('Lawn')
  d.sets = { [set.id]: { ...set, cameras: { 'shot-1': { rank: 'a0', name: 'Arrival' }, 'shot-4': { rank: 'a1', name: 'Marquees' } }, views: Object.fromEntries(views) } } as never
  const sb = mainStoryboard(d)!
  d.links.link_set = { id: 'link_set', v: 1, field_v: {}, from: { kind: 'set', id: set.id }, to: { kind: 'storyboard', id: sb.id }, role: 'made_for' } as never
  const videoId = mainVideo(d)!.id
  d.videos[videoId].runs = { run_1: { shot_ids: shots.map((s) => s.id), mode: 'take_refs', model: 'wan3', state: 'planned', planned_by: 'human' } }
  const doc = new SnapshotDocumentStore(d, null, 0)
  const relay = new MockRelay({ renderer: { async render() { return [] } }, persistKey: null })
  const ui = new SnapshotStore<UiState>(initialUi())
  const runner = new JobRunner(relay, doc, ui)
  const deps: FrameDeps = { relay, doc, ui, runner }
  const sent = (jobId: string) => ui.get().jobs[jobId].request!.input
  const box = { key: 'b1', n: 1, shotIds: shots.map((s) => s.id), together: true, endCard: false, lengthS: 8 } as Box
  return { d: () => doc.get(), doc, deps, sent, shots, videoId, box, shas: { f1, f2, v1, v4 }, view: views[1][1].ref as Id, front }
}

const pictures = (i: JobInput) => [i.image, ...(i.refs ?? []).map((r) => r.asset), ...(i.offered ?? []).map((r) => r.asset)].flatMap((a) => (a ? [a.sha256] : []))

describe('a video job never carries a Set view (#547)', () => {
  it('a joined box sends the two frames and the person, and says the views in words', async () => {
    const s = await joined()
    const input = s.sent(await makeTake(s.deps, s.videoId, 'run_1', { refsMax: 10 }))
    expect(input.refs!.map((r) => r.role)).toEqual(['character', 'composition', 'composition'])
    expect(pictures(input)).not.toContain(s.shas.v1)
    expect(pictures(input)).not.toContain(s.shas.v4)
    // The relay refuses an @name it was sent no picture for: none is left, in the words or the shots' names.
    expect(JSON.stringify(input)).not.toContain('set_shot')
    expect(input.cuts!.map((c) => c.text)).toEqual(['The guest walks in under the arch.', '@mia_front crosses the lawn, past the marquees.'])
  })

  it('the views take no place from the frames when the model carries few pictures', async () => {
    const s = await joined()
    const input = s.sent(await makeTake(s.deps, s.videoId, 'run_1', { refsMax: 3 }))
    expect(input.refs!.map((r) => r.label ?? r.name)).toEqual(['mia_front', 'Shot 1 frame', 'Shot 2 frame'])
  })

  it('a clip of one shot, from its frame or its words, sends none either', async () => {
    const s = await joined()
    expect(JSON.stringify(s.sent(await makeClip(s.deps, s.shots[1].id)))).not.toMatch(new RegExp(`set_shot|${s.shas.v4}`))
    const w = await joined(false)
    const input = w.sent(await makeClip(w.deps, w.shots[0].id, { fromWords: true }))
    expect(pictures(input)).toEqual([])
    expect(input.shot!.action).toBe('The guest walks in under the arch.')
  })

  it('a request kept from before, sent again, goes without the view', async () => {
    const s = await joined()
    const old: JobInput = { mode: 'take_refs', refs: [{ id: s.view, name: 'set_shot-4', role: 'layout', kind: 'picture', asset: { sha256: s.shas.v4, url: 'https://cdn.test/v', mime: 'image/png' } }] }
    expect(withoutLayoutGuides(s.d(), 'clip', old).refs).toBeUndefined()
    // Given another role since, or no name at all, it is still the Set's view.
    expect(withoutLayoutGuides(s.d(), 'clip', { refs: [{ ...old.refs![0], role: 'style' }, { ...old.refs![0], id: 'x', role: 'composition' }] }).refs).toBeUndefined()
    // The storyboard frame is drawn from it: a frame keeps it.
    expect(withoutLayoutGuides(s.d(), 'frame', old)).toBe(old)
  })

  it('is never the first or the last frame', async () => {
    const s = await joined(false)
    const at = { sha256: s.shas.v4, url: 'https://cdn.test/v', mime: 'image/png' } as const
    expect(() => withoutLayoutGuides(s.d(), 'clip', { image: at })).toThrow(LAYOUT_NOT_A_FRAME)
    expect(() => withoutLayoutGuides(s.d(), 'clip', { lastFrame: at })).toThrow(LAYOUT_NOT_A_FRAME)
    await expect(setStartFrame(s.doc, s.shots[0].id, s.view)).rejects.toThrow(LAYOUT_NOT_A_FRAME)
    // One linked before it was refused does not start the video.
    const d = structuredClone(s.d())
    d.links.old = { id: 'old', v: 1, field_v: {}, from: { kind: 'ref', id: s.view }, to: { kind: 'shot', id: s.shots[0].id }, role: 'frame' } as never
    expect(startPicture(d, s.shots[0].id)).toBeUndefined()
  })

  it('an old joined take with a view in it is not changed into another', async () => {
    const s = await joined()
    const d = structuredClone(s.d())
    d.jobs.job_old = { id: 'job_old', v: 1, field_v: {}, op: 'clip', state: 'completed', inputs: [{ kind: 'ref', ref: s.view, used_as: 'layout', included: true }] } as never
    d.generations.gen_old = { id: 'gen_old', state: 'ready', job_id: 'job_old', shot_ids: s.shots.map((x: Shot) => x.id) } as unknown as Generation
    const doc = new SnapshotDocumentStore(d, null, 0)
    const change = (delta: Parameters<typeof remakeWith>[1]['delta']) => remakeWith({ ...s.deps, doc }, { videoId: s.videoId, parentId: 'gen_old', delta })
    await expect(change([{ field: 'camera.movement', to: 'handheld' } as never])).rejects.toThrow(/made with a Set view/)
  })
})

describe('the Make room says what a box really sends', () => {
  it('lists no view among the pictures, and a view alone does not grey a model', async () => {
    const s = await joined()
    expect(boxPictures(s.d(), s.box).map((p) => p.kind)).toEqual(['character', 'frame', 'frame'])
    expect(isLayoutGuide(s.d(), s.view)).toBe(true)
    expect(namesVideoPicture(s.d(), WORDS[0])).toBe(false)
    expect(namesVideoPicture(s.d(), WORDS[1])).toBe(true)
    const w = await joined(false)
    const lone = { ...w.box, shotIds: [w.shots[0].id], together: false } as Box
    expect(boxModelCant(w.d(), lone, { provider: 'runway', model: 'veo3.1' })).toBeUndefined()
  })
})
