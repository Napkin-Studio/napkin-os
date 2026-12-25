// Join or cut (features/join-or-cut-shots.clan): the gap toggles write a join or a cut through the one join
// model and Undo takes it back; the tip says what a flip does; a joined run with frames goes as ONE take_refs
// generation with every frame (shot order) beside the characters (characters first), capped at what the model
// carries, the left-out frame named; a text-only joined run goes from the words; a join past its model's
// limits is never sent, and its box offers the model that can and where to cut; a joined box keeps the
// earlier box's model; takes stay filed as the joins change.
import { describe, expect, it, vi } from 'vitest'
import { CONFIGS } from '../contracts/load'
import type { Config, JobInput, ModelChoice, ProductionDocument, Shot } from '../contracts/types'
import { SnapshotDocumentStore } from '../doc/store'
import { makeRuns } from '../jobs/runs'
import { joinHere, setBoxCuts, setGap, splitHere } from '../jobs/runView'
import { mainScript, mainVideo } from '../model/selectors'
import { MAYA, addRef, snapshotDoc } from '../test/jobFixtures'
import { SHA, addFrame, addShots } from '../test/model'
import { boxContinuous, boxHow, boxLimit, boxPictures, boxWords, flipWords, moveWait, pickedFor, roomBoxModel, otherModels, savedPicks, stripGaps, withPick, withPickAll } from './joinCut'
import { boxWindow, inBox, roomBoxes, roomGens, type Box } from './model'

vi.mock('../jobs/assets', () => ({ assetRef: async (_relay: unknown, sha: string) => ({ sha256: sha, url: `https://cdn.test/${sha}`, mime: 'image/png' }) }))

const on: Config = { ...CONFIGS.live, flags: { ...CONFIGS.live.flags, connectedVideo: true } }
const wan3: ModelChoice = { provider: 'runway', model: 'wan3' }
const omni: ModelChoice = { provider: 'runway', model: 'gemini_omni_flash_1.1' }
const ui = { jobs: {} }

/** Shots of `lengths` seconds, each with a storyboard frame (unless `words`), and @mira's four views linked
 *  into the Script (the live Mira project's shape): the front carries a swatch strip. */
function film(lengths: number[], opts: { words?: boolean; views?: number } = {}) {
  const d = structuredClone(snapshotDoc(MAYA).get()) as ProductionDocument
  const shots = addShots(d, lengths.length)
  // Each shot its own scene, so the crew cuts at every gap and only a person's joins join them.
  shots.forEach((s, i) => Object.assign(s, { duration_s: lengths[i], action: `@mira beat ${i + 1}.`, scene_id: `scene_${i}` }))
  if (!opts.words) shots.forEach((s, i) => addFrame(d, s, SHA('0123456789'[i]), { pick: true }))
  const script = mainScript(d)!.id
  const views = ['front', 'three-quarter', 'side', 'back'].slice(0, opts.views ?? 4).map((v, i) => addRef(d, 'mira', v, SHA('abcd'[i])))
  if (views[0]) views[0].swatches = [{ hex: '#c0392b', name: 'raincoat' }]
  for (const r of views) {
    d.links[`link_${r.id}`] = { id: `link_${r.id}`, v: 1, field_v: {}, from: { kind: 'ref', id: r.id }, to: { kind: 'script', id: script }, role: 'character' } as ProductionDocument['links'][string]
  }
  const store = new SnapshotDocumentStore(d, null, 0)
  const sent: { input: JobInput; modelChoice?: ModelChoice }[] = []
  let k = 0
  const runner = { submit: vi.fn(async (_op: string, input: JobInput, _p: string[], _purpose: unknown, _id?: string, modelChoice?: ModelChoice) => { sent.push({ input, modelChoice }); return `job_${++k}` }) }
  const deps = { relay: {} as never, doc: store as never, ui: { get: () => ({ jobs: {} }) } as never, runner: runner as never }
  const videoId = mainVideo(d)!.id
  const boxes = () => roomBoxes(store.get(), ui, videoId, on)
  return { store, shots, views, deps, sent, videoId, boxes }
}
const shape = (boxes: Box[]) => boxes.map((b) => b.shotIds.length)

describe('a gap kept apart by a spoken line (UAT 2026-11-21, F6)', () => {
  it('names the shot that speaks, by its own number', () => {
    const a = film([2.5, 2.5, 3, 2.5])
    const d = a.store.get() as ProductionDocument
    d.beats = { ...(d.beats ?? {}), beat_x: { id: 'beat_x', v: 1, field_v: {}, shot_id: a.shots[2].id, kind: 'line', at_s: 1, text: 'Good boy.', speaker: 'MAYA', rank: 'a0' } as never }
    const gaps = stripGaps(d, a.boxes(), a.videoId, on)
    expect(gaps[1].blocked).toMatch(/^Shot 3 has a spoken line \(“Good boy\.”\)/)
    expect(gaps[2].blocked).toMatch(/^Shot 3 has a spoken line/)
  })
})

describe('the gap toggles', () => {
  it('every gap starts cut when nothing is joined; a flip writes a join, the next a cut, through the one join model', async () => {
    const a = film([3.5, 3.5, 4, 4])
    expect(stripGaps(a.store.get(), a.boxes(), a.videoId, on).map((g) => [g.n, g.joined])).toEqual([[2, false], [3, false], [4, false]])
    await joinHere(a.store, a.videoId, a.shots[1].id)
    expect(shape(a.boxes())).toEqual([2, 1, 1])
    expect(stripGaps(a.store.get(), a.boxes(), a.videoId, on).map((g) => g.joined)).toEqual([true, false, false])
    await joinHere(a.store, a.videoId, a.shots[2].id)
    expect(shape(a.boxes())).toEqual([3, 1])
    await splitHere(a.store, a.videoId, a.shots[1].id)
    expect(shape(a.boxes())).toEqual([1, 2, 1])
  })

  it('a flip changes that gap only, even where the crew joined a scene shown whole across new angles', async () => {
    const a = film([3, 3, 3, 3])
    // One scene, four camera sizes: the crew's own joins are cuts between new angles, yet the planner shows the
    // scene as one box. Cutting before shot 3 must leave shots 1-2 and 3-4 each one video.
    a.store.update((d) => { a.shots.forEach((s, i) => Object.assign(d.shots[s.id], { scene_id: 'scene_one', camera: { size: ['wide', 'close', 'medium', 'wide'][i] } })) })
    expect(shape(a.boxes())).toEqual([4])
    await setGap(a.store, a.videoId, a.shots[2].id, 'cut', a.boxes().map((b) => b.shotIds))
    expect(shape(a.boxes())).toEqual([2, 2])
    await setGap(a.store, a.videoId, a.shots[1].id, 'cut', a.boxes().map((b) => b.shotIds))
    expect(shape(a.boxes())).toEqual([1, 1, 2])
    await setGap(a.store, a.videoId, a.shots[2].id, 'continue', a.boxes().map((b) => b.shotIds))
    expect(shape(a.boxes())).toEqual([1, 3])
    const gaps = stripGaps(a.store.get(), a.boxes(), a.videoId, on)
    expect(flipWords(a.store.get(), ui, a.videoId, on, gaps[0], {}).sub).toBe('One video · 4 shots · 12 s, every frame a guide.')
  })

  it('a gap before an end card is always a cut, and says why', () => {
    const a = film([3, 3])
    a.store.update((d) => { Object.values(d.shots).find((s) => s.id === a.shots[1].id)!.kind = 'end_card' })
    const [g] = stripGaps(a.store.get(), a.boxes(), a.videoId, on)
    expect(g.blocked).toBe('An end card is always its own video')
    expect(flipWords(a.store.get(), ui, a.videoId, on, g, {}).head).toBe('Always a cut: shots 1 and 2')
  })

  it('the tip says what a flip makes, and warns when the join is past the model the box keeps', async () => {
    const a = film([3.5, 3.5, 4, 4])
    await joinHere(a.store, a.videoId, a.shots[1].id)
    const [g12, g23] = stripGaps(a.store.get(), a.boxes(), a.videoId, on)
    expect(flipWords(a.store.get(), ui, a.videoId, on, g12, {})).toEqual({ verb: 'Cut here', head: 'Cut here: two videos', sub: 'Shots 1 and 2 are made apart: shot 1 (3.5 s), then shot 2 (3.5 s).' })
    expect(flipWords(a.store.get(), ui, a.videoId, on, g23, {})).toEqual({ verb: 'Join', head: 'Join: shots 2 and 3 become one video', sub: 'One video · 3 shots · 11 s, every frame a guide.' })
    // Box 1 is on Omni Flash (10 s): joining shot 3 makes 11 s, past it; WAN 3 can.
    const models = withPick({}, a.boxes()[0], omni)
    expect(flipWords(a.store.get(), ui, a.videoId, on, g23, models).warn).toBe('11 s is longer than Gemini Omni Flash 1.1 makes in one go (10 s); WAN 3 can. The box will say so before Make.')
  })
})

describe('what a box says it will make', () => {
  it('frames: "One continuous move · N shots · S s / From frame to frame, no cuts"; one shot: "Separate video"', async () => {
    const a = film([3.5, 3.5, 4])
    await joinHere(a.store, a.videoId, a.shots[1].id)
    const [b1, b2] = a.boxes()
    expect(boxWords(a.store.get(), b1)).toEqual({ title: 'One continuous move · 2 shots · 7 s', sub: 'From frame to frame, no cuts' })
    expect(boxContinuous(a.store.get(), b1, wan3)).toBe(true)
    expect(boxHow(a.store.get(), b1)).toMatch(/^One camera move with no cuts, with .*: it starts on the first shot’s frame and lands on the second’s\./)
    expect(boxWords(a.store.get(), b2)).toEqual({ title: 'Separate video', sub: '4 s' })
  })

  it('One take with cuts, chosen for the box: "One video · N shots · S s / Every frame used as a guide", kept when the box changes', async () => {
    const a = film([3.5, 3.5, 4])
    await joinHere(a.store, a.videoId, a.shots[1].id)
    await setBoxCuts(a.store, a.videoId, a.boxes()[0].shotIds, true)
    expect(boxWords(a.store.get(), a.boxes()[0])).toEqual({ title: 'One video · 2 shots · 7 s', sub: 'Every frame used as a guide' })
    await joinHere(a.store, a.videoId, a.shots[2].id) // the box grows: its choice goes with it
    expect(boxContinuous(a.store.get(), a.boxes()[0])).toBe(false)
    await setBoxCuts(a.store, a.videoId, a.boxes()[0].shotIds, false)
    expect(boxContinuous(a.store.get(), a.boxes()[0])).toBe(true)
    expect(moveWait(a.boxes()[0])).toEqual({ parts: 2, minutes: '4–6' })
  })

  it('a shot with no frame yet keeps the box one take (a move runs from frame to frame)', async () => {
    const a = film([3, 3], { words: true })
    await joinHere(a.store, a.videoId, a.shots[1].id)
    expect(boxContinuous(a.store.get(), a.boxes()[0])).toBe(false)
  })

  it("text only: \"One video from the words / … with @mira's pictures\"", async () => {
    const a = film([3, 3, 3.5], { words: true })
    await joinHere(a.store, a.videoId, a.shots[1].id)
    const [b1, b2] = a.boxes()
    expect(boxWords(a.store.get(), b1)).toEqual({ title: 'One video from the words', sub: '2 shots · 6 s · with @mira’s pictures' })
    expect(boxWords(a.store.get(), b2)).toEqual({ title: 'Separate video', sub: '3.5 s · its words' })
  })
})

describe('a continuous move on a model that lands on every frame (owner 2026-12-25: Kling O3)', () => {
  const kling: ModelChoice = { provider: 'runway', model: 'klingO3_standard' }

  it('is the default for a joined box with every frame, has no take limits, and leaves One take with cuts to a model that takes', async () => {
    const a = film([5, 5, 5, 5])
    for (const s of a.shots.slice(1)) await joinHere(a.store, a.videoId, s.id)
    const box = a.boxes()[0]
    expect(roomBoxModel(a.store.get(), box, on, {})).toEqual(kling)
    expect(boxContinuous(a.store.get(), box, kling)).toBe(true)
    expect(boxLimit(a.store.get(), box, kling, on)).toBeUndefined() // 20 s: no take's 15 s
    await setBoxCuts(a.store, a.videoId, box.shotIds, true)
    expect(roomBoxModel(a.store.get(), a.boxes()[0], on, {})).not.toEqual(kling) // cuts: one take, Kling makes none
  })

  it('sends one continuous move on Kling O3 for a 20 s box, the frames pinned, not split at 15 s', async () => {
    const a = film([5, 5, 5, 5])
    for (const s of a.shots.slice(1)) await joinHere(a.store, a.videoId, s.id)
    const failed = await makeRuns(a.deps, { videoId: a.videoId, shotIds: [a.shots[0].id], config: on, again: true, modelChoice: kling })
    expect(failed).toEqual([])
    expect(a.sent).toHaveLength(1)
    expect(a.sent[0].input.mode).toBe('continuous')
    expect(a.sent[0].input.shots).toHaveLength(4)
    expect(a.sent[0].modelChoice).toEqual(kling)
  })
})

describe('a joined run is one generation with every frame as a guide', () => {
  it('on WAN 3 (10 pictures): take_refs, no frame pinned, the characters first (clean views before the swatch sheet), then every frame in shot order', async () => {
    const a = film([3, 3, 3])
    await joinHere(a.store, a.videoId, a.shots[1].id)
    await joinHere(a.store, a.videoId, a.shots[2].id)
    await setBoxCuts(a.store, a.videoId, a.shots.map((s) => s.id), true) // One take with cuts (the default is one continuous move)
    const failed = await makeRuns(a.deps, { videoId: a.videoId, shotIds: [a.shots[0].id], config: on, again: true, modelChoice: wan3 })
    expect(failed).toEqual([])
    expect(a.sent).toHaveLength(1)
    const { input } = a.sent[0]
    expect(input.mode).toBe('take_refs')
    expect(input.image).toBeUndefined()
    expect(input.shots).toHaveLength(3)
    // A bare @mira asks for her front; her other views ride as candidates (features/pt-claude-picks.clan).
    expect(input.refs!.map((r) => r.role === 'composition' ? r.label : `@${a.store.get().refs[r.id].variant}`)).toEqual(
      ['@front', 'Shot 1 frame', 'Shot 2 frame', 'Shot 3 frame'])
    expect(input.offered!.map((r) => a.store.get().refs[r.id]?.variant).sort()).toEqual(['back', 'side', 'three-quarter'])
    expect(input.refs!.filter((r) => r.role === 'composition').map((r) => r.asset.sha256)).toEqual([SHA('0'), SHA('1'), SHA('2')])
  })

  it('on Omni Flash (5 pictures): the front and every frame fit, since the views are candidates and never count', async () => {
    const a = film([3, 3, 3])
    await joinHere(a.store, a.videoId, a.shots[1].id)
    await joinHere(a.store, a.videoId, a.shots[2].id)
    await setBoxCuts(a.store, a.videoId, a.shots.map((s) => s.id), true)
    await makeRuns(a.deps, { videoId: a.videoId, shotIds: [a.shots[0].id], config: on, again: true, modelChoice: omni })
    const refs = a.sent[0].input.refs!
    expect(refs).toHaveLength(4)
    expect(refs.filter((r) => r.role === 'character')).toHaveLength(1)
    expect(refs.filter((r) => r.role === 'composition').map((r) => r.label)).toEqual(['Shot 1 frame', 'Shot 2 frame', 'Shot 3 frame'])
    const [box] = a.boxes()
    expect(boxLimit(a.store.get(), box, omni, on)).toBeUndefined()
    expect(boxLimit(a.store.get(), box, wan3, on)).toBeUndefined()
  })

  it('a text-only joined run is one take_refs generation from the words and the characters', async () => {
    const a = film([3, 3], { words: true })
    await joinHere(a.store, a.videoId, a.shots[1].id)
    await makeRuns(a.deps, { videoId: a.videoId, shotIds: [a.shots[0].id], config: on, again: true, modelChoice: wan3 })
    const { input } = a.sent[0]
    expect(input.mode).toBe('take_refs')
    expect(input.image).toBeUndefined()
    expect(input.refs!.every((r) => r.role === 'character')).toBe(true)
    expect(input.cuts!.map((c) => c.text)).toEqual(['@mira beat 1.', '@mira beat 2.'])
  })

  it('a single-shot box still starts on its frame', async () => {
    const a = film([3, 3])
    await splitHere(a.store, a.videoId, a.shots[1].id)
    await makeRuns(a.deps, { videoId: a.videoId, shotIds: [a.shots[0].id], config: on, again: true, modelChoice: wan3 })
    expect(a.sent[0].input.mode).not.toBe('take_refs')
    expect(a.sent[0].input.image?.sha256).toBe(SHA('0'))
  })
})

describe('limits before Make', () => {
  it('a join longer than the box keeps on its model stays one box, says so, offers the model that can and where to cut, and is never sent', async () => {
    const a = film([3.5, 3.5, 4, 4], { views: 2 })
    await joinHere(a.store, a.videoId, a.shots[1].id)
    let models = withPick({}, a.boxes()[0], omni)
    await joinHere(a.store, a.videoId, a.shots[2].id)
    await joinHere(a.store, a.videoId, a.shots[3].id)
    const [box] = a.boxes()
    expect(box.shotIds).toHaveLength(4) // a person's join is never split by the planner
    // The joined box keeps the earlier box's model.
    expect(roomBoxModel(a.store.get(), box, on, models)).toEqual(omni)
    const lim = boxLimit(a.store.get(), box, omni, on)!
    expect(lim.hard).toBe(true)
    expect(lim.why).toBe('15 s is longer than Gemini Omni Flash 1.1 makes in one go (10 s).') // the views are candidates now, never counted (pt-claude-picks)
    expect(lim.alt).toEqual({ choice: wan3, label: 'WAN 3', maxS: 15 })
    expect(lim.cutBefore).toBe(a.shots[2].id)
    // Use WAN 3: the box is on it and fits.
    models = withPick(models, box, lim.alt!.choice)
    expect(pickedFor(models, box)).toEqual(wan3)
    expect(boxLimit(a.store.get(), box, roomBoxModel(a.store.get(), box, on, models), on)).toBeUndefined()
    // Cut before shot 3: two boxes, the first keeps Omni and fits it.
    await splitHere(a.store, a.videoId, lim.cutBefore!)
    expect(shape(a.boxes())).toEqual([2, 2])
    const first = a.boxes()[0]
    expect(boxLimit(a.store.get(), first, roomBoxModel(a.store.get(), first, on, withPick({}, first, omni)), on)).toBeUndefined()
  })

  it('more shots than any model makes in one go: no model to offer, only the cut; the planner never sends it', async () => {
    const a = film([1, 1, 1, 1, 1, 1, 1], { views: 1 })
    for (const s of a.shots.slice(1)) await joinHere(a.store, a.videoId, s.id)
    const [box] = a.boxes()
    expect(box.shotIds).toHaveLength(7)
    const lim = boxLimit(a.store.get(), box, wan3, on)!
    expect(lim.why).toBe('7 shots is more than WAN 3 makes in one go (6).')
    expect(lim.alt).toBeUndefined()
    expect(lim.cutBefore).toBe(a.shots[6].id)
    const failed = await makeRuns(a.deps, { videoId: a.videoId, shotIds: [a.shots[0].id], config: on, again: true, modelChoice: wan3 })
    expect(a.sent).toHaveLength(0)
    expect(failed).toEqual(['Shots 1–7: 7 shots is more than WAN 3 makes in one go (6). Cut it into two videos first.'])
  })

  it('what the Camera agent sends lists the character asked for (its front: its views are candidates), then Image k for each shot', async () => {
    const a = film([3, 3], { views: 2 })
    await joinHere(a.store, a.videoId, a.shots[1].id)
    expect(boxPictures(a.store.get(), a.boxes()[0]).map((p) => p.label)).toEqual(['@mira · front', 'Image 1', 'Image 2'])
  })
})

describe('takes stay filed when the joins change', () => {
  it("a take of shots 1-3 made together stays one of each box's takes when shot 3 is cut off, and plays only that box's window", async () => {
    const a = film([3, 3, 3])
    await joinHere(a.store, a.videoId, a.shots[1].id)
    await joinHere(a.store, a.videoId, a.shots[2].id)
    a.store.update((d) => {
      d.generations.gen_t = { id: 'gen_t', v: 1, field_v: {}, kind: 'together', shot_ids: a.shots.map((s: Shot) => s.id), asset: SHA('v'), duration_s: 9, state: 'ready', created_at: '2026-11-16T10:00:00Z', by: 'human:x',
        segments: a.shots.map((s: Shot, i: number) => ({ shot_id: s.id, in_s: i * 3, out_s: i * 3 + 3, by: 'detected' as const })) } as ProductionDocument['generations'][string]
    })
    const g = () => roomGens(a.store.get(), ui, a.videoId, a.boxes()).find((x) => x.id === 'gen_t')!
    expect(inBox(g(), a.boxes()[0].key)).toBe(true)
    await splitHere(a.store, a.videoId, a.shots[2].id)
    const [b12, b3] = a.boxes()
    expect([inBox(g(), b12.key), inBox(g(), b3.key)]).toEqual([true, true])
    expect(boxWindow(g(), b3)).toEqual({ inS: 6, outS: 9 })
  })
})

describe('one model for all boxes (#546)', () => {
  it('sets every box the model can make, keeps the rest, and says why', () => {
    const f = film([3, 3, 3], { views: 0 })
    const veo = roomBoxModel(f.store.get(), f.boxes()[1], on, {})!
    const one = withPick({}, f.boxes()[0], wan3)
    expect(otherModels(f.store.get(), f.boxes(), f.boxes()[0], on, one)).toBeTruthy()
    const all = withPickAll(f.store.get(), f.boxes(), one, wan3)
    expect(all.left).toEqual([])
    expect(f.boxes().map((b) => roomBoxModel(f.store.get(), b, on, all.models))).toEqual([wan3, wan3, wan3])
    expect(otherModels(f.store.get(), f.boxes(), f.boxes()[0], on, all.models)).toBeUndefined()
    // A joined box on a model that makes no several shots as one video keeps its own.
    const joined: Box = { ...f.boxes()[0], shotIds: f.boxes().slice(0, 2).flatMap((b) => b.shotIds), together: true, lengthS: 6 }
    const some = withPickAll(f.store.get(), [joined, f.boxes()[2]], {}, veo)
    expect(some.left.map((x) => x.why)).toEqual(["Can't make several shots as one video"])
    expect(Object.values(some.models)).toEqual([veo])
  })

  it('kept picks come back, less a model the agency no longer offers', () => {
    const kept = { boxModels: { v1: { s1: wan3, s2: { provider: 'runway', model: 'gone_9' } as ModelChoice } } }
    expect(savedPicks(kept, 'v1', on)).toEqual({ s1: wan3 })
    expect(savedPicks({}, 'v1', on)).toEqual({})
  })
})
