// A track under the film (features/pt-media-inputs.clan part 3): the tracks a Film carries, the one that times it, the
// plan the preview plays and Render ad sends, and the writes from the Edit room (one undo step each, said in History).

import { describe, expect, it, vi } from 'vitest'
import type { AssetRef, Link, ProductionDocument } from '../contracts/types'
import { snapshotDoc } from '../test/jobFixtures'
import { mainScript, mainStoryboard, mainVideo } from '../model/selectors'
import { filmTarget } from '../jobs/plan'
import { makeAjv, SCHEMA } from '../test/schemas'
import { compileFor, renderPlan } from './timelineModel'
import {
  dbWords, filmTracks, laneWords, removeTrack, setTrackLevel, setTrackStart, targetOfTrack, timingTrack, trackRender, trackTarget,
} from './tracks'

const SHA = (c: string) => `sha256:${c.repeat(64)}` as never
const VO = 'media_01K7A0000000000000000000MA'
const BED = 'media_01K7A0000000000000000000MB'
const L1 = 'link_01K7A00000000000000000TK01'
const L2 = 'link_01K7A00000000000000000TK02'
const GEN = 'gen_01K7A00000000000000000000G'
const ITEM = 'item_01K7A0000000000000000000I1'

function withFilm() {
  const store = snapshotDoc()
  const d = store.get()
  const video = mainVideo(d)!.id
  d.assets[SHA('a')] = { sha256: SHA('a'), kind: 'video', mime: 'video/mp4', bytes: 9, duration_s: 16, origin: 'generated' } as never
  d.assets[SHA('d')] = { sha256: SHA('d'), kind: 'audio', mime: 'audio/mpeg', bytes: 9, duration_s: 20.3, origin: 'uploaded', rights: 'unknown' }
  d.assets[SHA('c')] = { sha256: SHA('c'), kind: 'audio', mime: 'audio/mpeg', bytes: 9, duration_s: 48, origin: 'uploaded', rights: 'unknown' }
  d.media = {
    [VO]: { id: VO, v: 1, field_v: {}, kind: 'audio', title: 'vo-take', file_name: 'vo-take.mp3', asset: SHA('d'), duration_s: 20.3, words: { text: 'Every morning, the same hill.' }, read: { state: 'read' } },
    [BED]: { id: BED, v: 1, field_v: {}, kind: 'audio', title: 'music-bed', file_name: 'music-bed.mp3', asset: SHA('c'), duration_s: 48, has_speech: false, read: { state: 'read' } },
  }
  d.generations[GEN] = { id: GEN, v: 1, field_v: {}, asset: SHA('a'), state: 'ready', duration_s: 16 } as never
  d.videos[video].timeline = { [ITEM]: { track: 'V1', start_s: 0, source: { generation_id: GEN, in_s: 0, out_s: 16 } } }
  store.replace(d)
  return { store, video }
}
const track = (id: string, media: string, to: Link['to'], extra: Partial<Link> = {}): Link => ({ id, v: 1, field_v: {}, from: { kind: 'media', id: media }, to, role: 'track', ...extra })
function link(store: ReturnType<typeof snapshotDoc>, l: Link) {
  const d = store.get()
  d.links[l.id] = l
  store.replace(d)
}

describe('the tracks under a film', () => {
  it('a lane per audio file linked into the Film as a track, the first linked Track 1, with its start and level', () => {
    const { store, video } = withFilm()
    link(store, track(L2, BED, { kind: 'video', id: video }, { gain_db: -14 }))
    link(store, track(L1, VO, { kind: 'video', id: video }, { start_s: 0.5, gain_db: -6 }))
    const t = filmTracks(store.get(), video)
    expect(t.map((x) => [x.n, x.fileName, x.startS, x.gainDb])).toEqual([[1, 'vo-take.mp3', 0.5, -6], [2, 'music-bed.mp3', 0, -14]])
    expect(t[0].words).toBe('Every morning, the same hill.')
    // A link with a level validates; the same level on a script's track does not (document.schema link).
    const ajv = makeAjv()
    expect(ajv.validate(`${SCHEMA('document')}#/$defs/link`, store.get().links[L1])).toBe(true)
    expect(ajv.validate(`${SCHEMA('document')}#/$defs/link`, track(L1, VO, { kind: 'script', id: mainScript(store.get())!.id }, { gain_db: -6 }))).toBe(false)
  })

  it('the plan lays each under the film, cut to end with it; Render ad names each file as it is', async () => {
    const { store, video } = withFilm()
    link(store, track(L1, VO, { kind: 'video', id: video }, { start_s: 0.5, gain_db: -6 }))
    link(store, track(L2, BED, { kind: 'video', id: video }, { gain_db: -14 }))
    const plan = compileFor(store.get(), video)
    expect(plan.lengthS).toBe(16)
    expect(plan.tracks?.map((t) => [t.startS, t.inS, t.outS, t.gainDb])).toEqual([[0.5, 0, 15.5, -6], [0, 0, 16, -14]])
    expect(laneWords(filmTracks(store.get(), video)[0], 15.5)).toBe('vo-take.mp3 · from 0:00.5 · first 15.5 s of 20.3')
    expect(laneWords(filmTracks(store.get(), video)[1], 16)).toBe('music-bed.mp3 · first 16 s of 48')
    const ref = (mime: string) => async (sha: string): Promise<AssetRef> => ({ sha256: sha as never, url: `https://cdn.test/${sha.slice(7, 11)}`, mime: mime as never })
    const track1 = vi.fn(ref('audio/mpeg'))
    const sent = await renderPlan(plan, ref('video/mp4'), ref('image/png'), track1)
    expect(track1).toHaveBeenCalledTimes(2)
    expect(sent.tracks).toEqual([
      { asset: { sha256: SHA('d'), url: 'https://cdn.test/dddd', mime: 'audio/mpeg' }, startS: 0.5, inS: 0, outS: 15.5, gainDb: -6 },
      { asset: { sha256: SHA('c'), url: 'https://cdn.test/cccc', mime: 'audio/mpeg' }, startS: 0, inS: 0, outS: 16, gainDb: -14 },
    ])
    const ajv = makeAjv()
    expect(ajv.validate(`${SCHEMA('relay-api')}#/$defs/TimelinePlan`, sent) || ajv.errors).toBe(true)
    // No track: the plan and the request are as before.
    expect('tracks' in compileFor(withFilm().store.get(), video)).toBe(false)
  })

  it('a track that would start after the film ends plays nothing and is left out of the plan', () => {
    const { store, video } = withFilm()
    link(store, track(L1, VO, { kind: 'video', id: video }, { start_s: 30 }))
    expect(filmTracks(store.get(), video)).toHaveLength(1)
    expect(compileFor(store.get(), video).tracks).toBeUndefined()
  })
})

describe('the film is timed to its track', () => {
  it('a track on the script wins, then the storyboard, then the Film’s Track 1; its length rounded up is the target', () => {
    const { store, video } = withFilm()
    const d0 = store.get()
    const sb = mainStoryboard(d0)!.id
    expect(trackTarget(d0, { storyboardId: sb })).toBeUndefined()
    const own = filmTarget(d0, sb)
    link(store, track(L2, BED, { kind: 'video', id: video }))
    expect(timingTrack(store.get(), { videoId: video })).toMatchObject({ fileName: 'music-bed.mp3', on: 'video' })
    expect(filmTarget(store.get(), sb)).toBe(48)
    link(store, track(L1, VO, { kind: 'storyboard', id: sb }))
    expect(timingTrack(store.get(), { storyboardId: sb })).toMatchObject({ fileName: 'vo-take.mp3', on: 'storyboard' })
    expect(filmTarget(store.get(), sb)).toBe(21)
    expect(trackTarget(store.get(), { videoId: video })).toBe(21)
    expect([targetOfTrack(20.3), targetOfTrack(15.02), targetOfTrack(0.2), targetOfTrack(900)]).toEqual([21, 15, 1, 600])
    const d = store.get()
    delete d.links[L1]
    delete d.links[L2]
    store.replace(d)
    expect(filmTarget(store.get(), sb)).toBe(own)  // unlinked: the person's own target again
  })
})

describe('the Edit room’s writes to a track', () => {
  it('level, start and Take it out of the film are each one step, said in History', async () => {
    const { store, video } = withFilm()
    link(store, track(L1, VO, { kind: 'video', id: video }))
    const said = vi.spyOn(store, 'change')
    await setTrackLevel(store, L1, -6.4)
    await setTrackStart(store, L1, 0.54)
    expect(store.get().links[L1]).toMatchObject({ gain_db: -6, start_s: 0.5 })
    await setTrackLevel(store, L1, 40)
    expect(store.get().links[L1].gain_db).toBe(6)  // the slider's top
    await setTrackLevel(store, L1, 0)
    expect('gain_db' in store.get().links[L1]).toBe(false)
    await removeTrack(store, L1)
    expect(store.get().links[L1]).toBeUndefined()
    expect(said.mock.calls.map((c) => (c[1] as { action: string }).action)).toEqual([
      'set “vo-take.mp3” under the film to −6 dB', 'start “vo-take.mp3” at 0.5 s under the film',
      'set “vo-take.mp3” under the film to +6 dB', 'set “vo-take.mp3” under the film to 0 dB', 'take “vo-take.mp3” out of the film',
    ])
    expect([dbWords(-14), dbWords(0), dbWords(3)]).toEqual(['−14 dB', '0 dB', '+3 dB'])
  })
})

describe('where a track stands against the renders', () => {
  const stitch = (d: ProductionDocument, id: string, state: string, hashes: string[]) => {
    d.jobs[id] = { id, v: 1, field_v: {}, op: 'stitch', state, node: { kind: 'video', id: mainVideo(d)!.id }, purpose: 'stitch', started_by: 'human:p_maya' as never, tenant_id: 't' as never, nonce: 'n', crew: 'edie', parent_ids: [], input_hashes: hashes as never, created_at: '2026-12-11T10:00:00Z' } as never
  }
  it('mixing while a render runs; in the render that holds its file at its level; failed; not in one yet', () => {
    const { store, video } = withFilm()
    const d = store.get()
    const t = { sha256: SHA('d'), startS: 0.5, gainDb: -6 }
    const ui = { jobs: {} as Record<string, never> }
    expect(trackRender(d, ui, video, t)).toEqual({ state: 'none' })
    stitch(d, 'job_01K7A0000000000000000000S1', 'running', [SHA('a'), SHA('d')])
    expect(trackRender(d, ui, video, t)).toEqual({ state: 'busy' })
    d.jobs.job_01K7A0000000000000000000S1.state = 'completed'
    d.renders.render_01K7A00000000000000000000R = { id: 'render_01K7A00000000000000000000R', v: 1, field_v: {}, video_id: video, version: 3, asset: SHA('f'), job_id: 'job_01K7A0000000000000000000S1' }
    expect(trackRender(d, ui, video, t)).toEqual({ state: 'done', version: 3 })
    // This browser's request had another level: not in a render at this one.
    const asked = { jobs: { job_01K7A0000000000000000000S1: { request: { input: { timeline: { tracks: [{ asset: { sha256: SHA('d') }, startS: 0.5, gainDb: -14 }] } } } } } }
    expect(trackRender(d, asked as never, video, t)).toEqual({ state: 'none' })
    stitch(d, 'job_01K7A0000000000000000000S2', 'failed', [SHA('a'), SHA('d')])
    expect(trackRender(d, ui, video, t)).toEqual({ state: 'failed' })
  })
})
