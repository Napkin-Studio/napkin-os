// The Producer's run (features/pt-producer.clan): Make it for me on a Film, up to clips. The real store, runner and mock
// relay; a stand-in canvas that records where pictures go.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { rankBetween } from '../../../clan-store/src'
import type { Board, JobRequest, ProductionDocument } from '../contracts/types'
import { SnapshotDocumentStore, SnapshotStore, systemUpdate, updateDoc } from '../doc/store'
import { putBlob } from '../lib/blobs'
import { initialUi, type ProducerItem, type ProducerRun, type UiState } from '../doc/ui'
import type { DocumentStore } from '../doc/types'
import { newId } from '../lib/ulid'
import { currentFrame, jobsList, mainStoryboard, mainVideo, refNamed, scriptText, shotsOf } from '../model/selectors'
import { MockRelay, type MockOptions, type MockRenderer } from '../relay/mock'
import { RelayError } from '../relay'
import { addKey, addRef, addScene, addShots, planned, snapshotDoc } from '../test/jobFixtures'
import { MAYA, modelStore, seedStages } from '../test/model'
import { newBrief } from '../brief/model'
import { checkOfInput, storyboardCheckOfInput, type CheckInput, type PictureCheck } from './check'
import { planFor, startFollow } from './follow'
import { drawFrame, type FrameDeps } from './frames'
import { ageOf, lookShot, names } from './looks'
import { scopeOf } from '../model/scope'
import { PRODUCER_STEPS, scriptLineCount } from './producer'
import { plannedWords, planOrJoin } from './plan'
import { linkInput } from '../canvas/nodes/nodes'
import { setScriptTarget, statedSeconds } from '../script/length'
import { CanvasController } from '../canvas/controller'
import { producerCanvasOf } from '../canvas/producerCanvas'
import type { El } from '../canvas/scene'
import { FakeCanvas } from '../test/fakeCanvas'
import type { Services } from '../app/context'
import {
  carryOn, castKeys, closeProducer, continueProducer, continueToClips, filmInputs, frameExpect, goProducer, itemState, itemWords, keyOfName, onlySentNames, openProducer, personWords,
  castOnly, checkedWords, claudeUnavailable, touchedBySelection, filmStages, openStep, setStopAt, stageAfter, stagesOf, stepBlocked, stepCounts, STORYBOARD_STEP, VIDEO_STEP, cameraViews, viewShotNeeds, landmarkOf, NO_ONE, placeLook, plainWords, filmedWords, pictureMarks, placeSaid, placeWords, PLAN_WORDS, producerBlocked, producerDoing, producerProgress, producerView, reopenLast, shortName, stopProducer, usedYours, viewItems, viewsNamed,
} from './producer'
import { producerCanvas, type ProducerCanvas } from './producerCanvas'
import { JobRunner } from './runner'
import { resumeChains, wireJobs } from './wire'

const flush = async () => {
  for (let i = 0; i < 30; i++) await new Promise<void>((r) => setImmediate(r))
  // Hashing and the blob store answer off the event loop's immediate queue: a moment of real time for them.
  await new Promise<void>((r) => setTimeout(r, 2))
}

// Maeve is in two shots (she gets her views); Tom in one (a front only); the harbour is a place (one wide).
const SCRIPT = [
  'Maeve, a woman in her sixties with a yellow raincoat, walks along the quay.',
  'Maeve pours the tea at the window.',
  'Tom, an old man with a white beard, waves from his boat.',
].join(' ')

let off: (() => void) | null = null
afterEach(() => { off?.(); off = null })

interface Placed { kind: 'reference' | 'views' | 'settle' | 'remove'; frameId?: string; key?: string; variant?: string; ids: string[] }

/** The canvas, as the run sees it: boards in the document, every placement written down. */
function fakeCanvas(doc: DocumentStore, placed: Placed[] = []): ProducerCanvas {
  return {
    async board(purpose) {
      const there = Object.values(doc.get().boards).find((b) => b.purpose === purpose)
      if (there) return { boardId: there.id, frameId: `frame_${there.id}`, made: false }
      const id = newId('board')
      const b: Board = { id, v: 1, field_v: {}, title: purpose === 'character' ? 'Characters' : 'Locations', purpose, rank: rankBetween(null, null) }
      await systemUpdate(doc, (d) => { d.boards[id] = b }, 'add a board')
      return { boardId: id, frameId: `frame_${id}`, made: true }
    },
    placeReference: (frameId, jobId, name) => void placed.push({ kind: 'reference', frameId, key: name.key, variant: name.variant, ids: [jobId] }),
    placeViews: (key, views, ids) => void placed.push({ kind: 'views', key, ids: views.map((v) => ids[v]!) }),
    arrange: () => {},
    settle: (old, next) => void placed.push({ kind: 'settle', ids: [old, next] }),
    remove: (id) => void placed.push({ kind: 'remove', ids: [id] }),
    placeholders: () => [],
    has: () => true,
    reveal: () => {},
    revealClear: () => {},
    focus: () => {},
  }
}

async function setup(opts: {
  check?: (c: CheckInput, req: JobRequest) => PictureCheck | undefined; script?: string; canvas?: (deps: FrameDeps) => ProducerCanvas
  /** features/pt-storyboard-continuity.clan: the flag on, the storyboard check's answer, the plan as the director says it. */
  continuity?: boolean; storyboardCheck?: MockOptions['storyboardCheck']; shotList?: MockOptions['shotList']
} = {}) {
  let t = 1_000_000
  let renders = 0
  const renderer: MockRenderer = {
    async render(req) {
      renders++
      return [{ blob: new Blob([`${req.op}-${renders}-${Math.random()}`], { type: 'image/png' }), mime: 'image/png', w: 16, h: 9 }]
    },
  }
  const relay = new MockRelay({
    renderer, now: () => t, delayMs: 2000, persistKey: null, ...(opts.check ? { check: opts.check } : {}),
    ...(opts.storyboardCheck ? { storyboardCheck: opts.storyboardCheck } : {}), ...(opts.shotList ? { shotList: opts.shotList } : {}),
  })
  const doc = snapshotDoc()
  const ui = new SnapshotStore<UiState>(initialUi())
  const runner = new JobRunner(relay, doc, ui)
  if (opts.continuity) runner.flags = () => ({ storyboardContinuity: true })
  const deps: FrameDeps = { relay, doc, ui, runner }
  wireJobs(deps)
  await updateDoc(doc, (d) => { addScene(d, opts.script ?? SCRIPT, 'EXT. HARBOUR - DAWN') })

  // The canvas, as the run sees it: boards in the document, every placement written down.
  const placed: Placed[] = []
  const canvas = opts.canvas?.(deps) ?? fakeCanvas(doc, placed)
  off = producerCanvas.register(canvas)

  let current = runner
  const land = async () => {
    t += 5000
    await current.pollNow()
    await relay.settled()
    await current.pollNow()
    await flush()
  }
  /** A reload: the page makes its stores again from what was kept, and a new runner; the old page is gone. */
  const reload = async () => {
    runner.stop()
    const doc2 = new SnapshotDocumentStore(structuredClone(doc.get()), null, 0)
    const ui2 = new SnapshotStore<UiState>(structuredClone(ui.get()))
    current = new JobRunner(relay, doc2, ui2)
    const next: FrameDeps = { relay, doc: doc2, ui: ui2, runner: current }
    wireJobs(next)
    current.resume()
    await resumeChains(next)
    const settle2 = async () => {
      for (let i = 0; i < 60; i++) {
        await flush()
        const r = ui2.get().producer
        if (!r || r.stage === 'done' || r.stopped) return
        await land()
      }
    }
    await settle2()
    return next
  }
  const run = () => ui.get().producer
  const running = () => jobsList(doc.get()).filter((j) => !['completed', 'failed', 'cancelled'].includes(j.state))
  /** Land jobs until the run is done or stopped (each landing may start the next step). */
  const settle = async (max = 150) => {
    for (let i = 0; i < max; i++) {
      await flush()
      const r = run()
      if (!r || r.stage === 'done' || (r.stopped && !running().length)) return
      await land()
    }
    throw new Error(`the run did not finish: ${JSON.stringify({ stage: run()?.stage, stopped: run()?.stopped, items: run()?.items.map((i) => [i.id, i.tries, i.skipped]), jobs: jobsList(doc.get()).map((j) => [j.id, j.op, j.state, j.purpose]), frames: Object.values(doc.get().frames).map((f) => [f.job_id, f.shot_id]), t: Date.now() }, null, 1)}`)
  }
  const videoId = mainVideo(doc.get())!.id
  const stages: string[] = []
  ui.subscribe(() => { const s = ui.get().producer?.stage; if (s && stages.at(-1) !== s) stages.push(s) })
  const ops = () => jobsList(doc.get()).sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0)).map((j) => j.op)
  const go = async () => {
    openProducer(deps, videoId)
    await goProducer(deps)
  }
  return { deps, doc, ui, runner, relay, land, settle, run, running, videoId, placed, stages, ops, go, canvas, reload }
}

type Setup = Awaited<ReturnType<typeof setup>>

const refs = (s: Setup) => Object.values(s.doc.get().refs).map((r) => `${r.key}_${r.variant}`).sort()
const checks = (s: Setup) => jobsList(s.doc.get()).filter((j) => j.purpose === 'picture_check')
const sent = (s: Setup, id: string) => s.ui.get().jobs[id]?.request

describe('Make it for me: the whole run, up to clips', () => {
  it('opens on the steps, starts nothing until Go, and Cancel makes nothing', async () => {
    const s = await setup()
    openProducer(s.deps, s.videoId)
    expect(s.run()).toMatchObject({ reviewing: true, stage: 'script', items: [] })
    await s.land()
    expect(jobsList(s.doc.get())).toHaveLength(0)
    await stopProducer(s.deps)
    expect(s.run()).toBeUndefined()
  })

  it('runs its stages in order: script, plan, cast and sets, plan again, frames, then stops before clips', async () => {
    const s = await setup()
    await s.go()
    await s.settle()
    expect(s.stages).toEqual(['script', 'plan', 'cast', 'replan', 'views', 'frames', 'done'])
    // The plan, the cast's pictures, the plan again, then the frames; never a clip.
    const ops = s.ops()
    expect(ops[0]).toBe('shot_list')
    const second = ops.indexOf('shot_list', 1)
    expect(second).toBeGreaterThan(ops.indexOf('generate'))
    expect(ops.slice(1, second).every((o) => o === 'generate' || o === 'view' || o === 'frame')).toBe(true)
    expect(ops).not.toContain('clip')
    expect(s.run()?.stage).toBe('done')
    // Every shot has its frame, made by the run.
    const shots = shotsOf(s.doc.get())
    expect(shots.length).toBeGreaterThan(0)
    for (const sh of shots.filter((x) => x.kind !== 'end_card')) expect(currentFrame(s.doc.get(), sh)).toBeDefined()
  })

  it('makes the cast and sets: views only for people in two shots or more, named, on their boards, linked into the storyboard', async () => {
    const s = await setup()
    await s.go()
    await s.settle()
    const d = s.doc.get()
    // Maeve is in two shots: a front and three views. Tom is in one: a front. The harbour: one wide.
    expect(refs(s)).toEqual(['harbour_wide', 'maeve_back', 'maeve_front', 'maeve_side', 'maeve_three-quarter', 'tom_front'])
    // Each named picture is the picture its job made, on the node its placeholder is.
    for (const name of ['maeve_front', 'tom_front', 'harbour_wide']) {
      const r = refNamed(d, name)!
      expect(d.jobs[r.node!]?.outputs?.[0]).toBe(r.asset)
    }
    // Characters and Locations boards, made, each picture placed in its key's row there.
    const boards = Object.values(d.boards)
    const chars = boards.find((b) => b.purpose === 'character')!
    const places = boards.find((b) => b.purpose === 'location')!
    expect([chars.title, places.title]).toEqual(['Characters', 'Locations'])
    expect(s.placed.filter((p) => p.kind === 'reference').map((p) => [p.frameId, p.key, p.variant])).toEqual([
      [`frame_${chars.id}`, 'maeve', 'front'], [`frame_${chars.id}`, 'tom', 'front'], [`frame_${places.id}`, 'harbour', 'wide'],
    ])
    expect(s.placed.filter((p) => p.kind === 'views').map((p) => p.key)).toEqual(['maeve'])
    // Both boards are linked into the storyboard as inputs.
    const sb = mainStoryboard(d)!
    const links = Object.values(d.links).filter((l) => l.from.kind === 'board' && l.to.kind === 'storyboard' && l.to.id === sb.id)
    expect(links.map((l) => [l.from.id, l.role]).sort()).toEqual([[chars.id, 'input'], [places.id, 'input']].sort())
    // A person's picture is made from the sheet's look; a place's says no people. The brief and Brand Clan come in
    // through the Film's scope, as for any generate.
    const front = sent(s, refNamed(d, 'maeve_front')!.node!)!
    expect(front.input.text).toMatch(/Maeve: a woman in her sixties with a yellow raincoat/)
    expect(sent(s, refNamed(d, 'harbour_wide')!.node!)!.input.text).toMatch(/No people or animals/)
    // The views come from Maeve's front.
    const view = sent(s, refNamed(d, 'maeve_side')!.node!)!
    expect(view.op).toBe('view')
    expect(view.input.image?.sha256).toBe(refNamed(d, 'maeve_front')!.asset)
    // The plan again was sent with them, so the shots name them.
    const plans = jobsList(d).filter((j) => j.op === 'shot_list')
    expect(plans).toHaveLength(2)
    const again = sent(s, plans.sort((a, b) => (a.created_at < b.created_at ? -1 : 1))[1].id)!
    expect(again.input.text).toMatch(/@maeve, @tom, @harbour_wide/)
    expect((again.input.refs ?? []).map((r) => r.name)).toEqual(expect.arrayContaining(['maeve_front', 'tom_front', 'harbour_wide']))
    // Nodes and boards it made are tagged for the person.
    expect(s.ui.get().madeForYou).toEqual(expect.arrayContaining([chars.id, places.id]))
  })

  it('makes nothing a linked picture covers, and says it used it', async () => {
    const s = await setup()
    const sha = await putBlob(new Blob(['maeve, as the person drew her'], { type: 'image/png' }))
    await updateDoc(s.doc, (d) => {
      const r = addRef(d, 'maeve', 'front', sha)
      const id = newId('link')
      d.links[id] = { id, v: 1, field_v: {}, from: { kind: 'ref', id: r.id }, to: { kind: 'video', id: s.videoId }, role: 'character' }
    })
    await s.go()
    await s.settle()
    expect(refs(s)).toEqual(['harbour_wide', 'maeve_front', 'tom_front'])
    expect(s.run()!.reused).toEqual([{ of: 'Maeve', name: '@maeve_front' }])
    expect(s.placed.some((p) => p.key === 'maeve')).toBe(false)
  })

  it('checks every picture once it lands, against what it should show', async () => {
    const s = await setup()
    await s.go()
    await s.settle()
    const d = s.doc.get()
    const items = s.run()!.items
    const pictures = items.filter((i) => !i.skipped)
    expect(checks(s)).toHaveLength(pictures.length)
    for (const it of pictures) expect(itemState(d, it)).toBe('passed')
    const front = items.find((i) => i.id === 'ref:maeve:front')!
    const c = checkOfInput(sent(s, front.tries[0].check!)!.input)!
    expect(c).toMatchObject({ kind: 'reference', picture: { sha256: refNamed(d, 'maeve_front')!.asset } })
    expect(c.expect).toMatch(/@maeve_front, Maeve: a woman in her sixties/)
    // A view is checked against its front; a frame against its shot's words and the references it was sent.
    const side = items.find((i) => i.id === 'ref:maeve:side')!
    expect(checkOfInput(sent(s, side.tries[0].check!)!.input)!.refs?.map((r) => r.name)).toEqual(['maeve_front'])
    const frame = items.find((i) => i.kind === 'frame')!
    const fc = checkOfInput(sent(s, frame.tries[0].check!)!.input)!
    expect(fc.kind).toBe('frame')
    expect(fc.expect).toMatch(/^Shot 1\./)
    // A check is never sent on Auto: there is nothing to pick a model for.
    expect(sent(s, front.tries[0].check!)!.autoModel).toBeUndefined()
  })

  it('makes a wrong picture again once with the check\'s words, then keeps it and flags it', async () => {
    const s = await setup({
      // The check's words name people by @name, as the live check does (live test 2026-12-11: the relay refused the redo).
      check: (c) => (c.expect.includes('@tom_front') ? { verdict: 'fix', problems: ['Tom has no beard.'], fixWords: '@tom, keep his face as it is. Give him a full white beard; @maeve is not here.', by: 'claude' } : undefined),
    })
    await s.go()
    await s.settle()
    const tom = s.run()!.items.find((i) => i.id === 'ref:tom:front')!
    expect(tom.tries).toHaveLength(2)
    expect(itemState(s.doc.get(), tom)).toBe('flagged')
    // Made again as an edit of the first: the first picture goes as @tom_front, the words name only what is sent
    // (@tom stands for it; @maeve, not sent, loses its @), and the second check knew the first's problems.
    const second = sent(s, tom.tries[1].job)!
    expect(second.op).toBe('generate')
    expect(second.input.refs?.map((r) => [r.name, r.asset.sha256])).toEqual([['tom_front', s.doc.get().jobs[tom.tries[0].job].outputs![0]]])
    expect(second.input.text).toMatch(/^Edit @tom_front: keep it exactly as it is except: @tom, keep his face as it is\. Give him a full white beard; maeve is not here\./)
    expect(second.input.text).toMatch(/No text, captions, labels, signs or logos/)
    // It went beside the first, in Tom's row; once it landed it took the first one's place.
    expect(s.placed.filter((p) => p.kind === 'reference' && p.key === 'tom').map((p) => p.ids[0])).toEqual([tom.tries[0].job, tom.tries[1].job])
    expect(s.placed.find((p) => p.kind === 'settle')?.ids).toEqual([tom.tries[0].job, tom.tries[1].job])
    expect(checkOfInput(sent(s, tom.tries[1].check!)!.input)!.previous).toEqual({ problems: ['Tom has no beard.'] })
    // The name moved to the picture made again.
    expect(refNamed(s.doc.get(), 'tom_front')!.node).toBe(tom.tries[1].job)
    // The report flags it; the run still finished.
    expect(producerView(s.doc.get(), s.run()!).flagged.map((i) => i.id)).toEqual(['ref:tom:front'])
    expect(s.run()!.stage).toBe('done')
  })

  it('makes a frame again once with the check\'s words, as a new version of it', async () => {
    let n = 0
    const s = await setup({ check: (c) => (c.kind === 'frame' && c.expect.startsWith('Shot 1.') && n++ === 0 ? { verdict: 'fix', problems: ['Two Maeves.'], fixWords: 'Only one Maeve.', by: 'claude' } : undefined) })
    await s.go()
    await s.settle()
    const f = s.run()!.items.find((i) => i.kind === 'frame')!
    expect(f.tries).toHaveLength(2)
    expect(itemState(s.doc.get(), f)).toBe('passed')
    const again = sent(s, f.tries[1].job)!
    // An edit of the frame it replaces: that frame goes with it, and the check's words.
    expect(again.input.text).toMatch(/keep it exactly as it is except: Only one Maeve\.$/)
    const was = Object.values(s.doc.get().frames).find((x) => x.job_id === f.tries[0].job)!
    expect(again.input.refs?.some((r) => r.role === 'composition' && r.asset.sha256 === was.asset)).toBe(true)
    expect(again.purpose).toBe('frame again')
    expect(currentFrame(s.doc.get(), f.shotId)!.job_id).toBe(f.tries[1].job)
  })

  it('never makes a picture again when the check could not tell', async () => {
    const s = await setup({ check: () => ({ verdict: 'unverifiable', problems: [], by: 'none' }) })
    await s.go()
    await s.settle()
    const items = s.run()!.items.filter((i) => !i.skipped)
    for (const it of items) expect(it.tries).toHaveLength(1)
    expect(producerView(s.doc.get(), s.run()!).unchecked).toBe(items.length)
  })

  it('a check that fails reads as not checked and is never a reason to make it again', async () => {
    const s = await setup()
    const create = s.relay.createJob.bind(s.relay)
    vi.spyOn(s.relay, 'createJob').mockImplementation(async (req) => {
      if (req.op === 'frame' && checkOfInput(req.input)) throw new RelayError({ code: 'internal', message: 'The check timed out.', retryable: false }, 400)
      return create(req)
    })
    await s.go()
    await s.settle()
    expect(s.run()!.stage).toBe('done')
    for (const it of s.run()!.items.filter((i) => !i.skipped)) {
      expect(it.tries).toHaveLength(1)
      expect(itemState(s.doc.get(), it)).toBe('unchecked')
    }
  })
})

describe('stop, carry on, reload', () => {
  it('Stop ends after the jobs running now; Carry on finishes without making anything twice', async () => {
    const s = await setup()
    await s.go()
    for (let i = 0; i < 4 && s.run()!.stage !== 'cast'; i++) await s.land()
    expect(s.run()!.stage).toBe('cast')
    await flush()
    const before = jobsList(s.doc.get()).length
    await stopProducer(s.deps)
    expect(s.run()!.cancel).toBe(true)
    await s.settle()
    expect(s.run()!.stopped).toEqual({})
    // Nothing new started after Stop: only what was running landed (and nothing else was sent).
    const afterStop = jobsList(s.doc.get()).length
    expect(afterStop).toBe(before)
    await s.land()
    expect(jobsList(s.doc.get()).length).toBe(afterStop)
    await carryOn(s.deps)
    await s.settle()
    expect(s.run()!.stage).toBe('done')
    for (const it of s.run()!.items.filter((i) => !i.skipped)) expect(it.tries).toHaveLength(1)
    expect(jobsList(s.doc.get()).filter((j) => j.op === 'generate')).toHaveLength(3)
  })

  it('a reload carries on from the jobs it wrote down, and never makes the same picture twice', async () => {
    const s = await setup()
    await s.go()
    for (let i = 0; i < 3 && !s.run()!.items.some((it) => it.tries.length); i++) await s.land()
    const inFlight = s.run()!.items.flatMap((it) => it.tries.map((t) => t.job))
    expect(inFlight.length).toBeGreaterThan(0)
    // The page closes and opens again: its stores from what was kept, a new runner.
    const next = await s.reload()
    const run = next.ui.get().producer!
    expect(run.stage).toBe('done')
    for (const it of run.items.filter((x) => !x.skipped)) expect(it.tries).toHaveLength(1)
    expect(jobsList(next.doc.get()).filter((j) => j.op === 'generate')).toHaveLength(3)
    for (const id of inFlight) expect(next.doc.get().jobs[id]?.state).toBe('completed')
  })

  it('a try written down and never sent is sent under the same id', async () => {
    const s = await setup()
    await s.go()
    for (let i = 0; i < 4 && s.run()!.stage !== 'cast'; i++) await s.land()
    await flush()
    // As if the page closed between writing the try down and sending it.
    const lost = newId('job')
    s.ui.update((u) => {
      const it = u.producer!.items.find((x) => x.id === 'ref:harbour:wide')!
      it.tries = [{ job: lost }]
    })
    await continueProducer(s.deps)
    await s.settle()
    const harbour = s.run()!.items.find((x) => x.id === 'ref:harbour:wide')!
    expect(harbour.tries.map((t) => t.job)).toEqual([lost])
    expect(s.doc.get().jobs[lost]?.op).toBe('generate')
    expect(refNamed(s.doc.get(), 'harbour_wide')!.node).toBe(lost)
  })
})

describe('one run per film', () => {
  it('refuses a second run while one is open, and a run while Update what follows runs', async () => {
    const s = await setup()
    await s.go()
    expect(() => openProducer(s.deps, s.videoId)).not.toThrow() // the same film: the box is open already
    const other = newId('video')
    await updateDoc(s.doc, (d) => {
      d.videos[other] = { ...structuredClone(d.videos[s.videoId]), id: other }
      const l = newId('link')
      d.links[l] = { id: l, v: 1, field_v: {}, from: { kind: 'script', id: Object.values(d.scripts)[0].id }, to: { kind: 'video', id: other }, role: 'drives' }
    })
    expect(producerBlocked(s.doc.get(), s.ui.get(), other)).toMatch(/making another film/)
    expect(() => openProducer(s.deps, other)).toThrow(/making another film/)
    // Update what follows refuses while the run is making the film.
    await expect(startFollow(s.deps, undefined, { scope: { kind: 'missing' } })).rejects.toThrow(/The Producer is making this film/)
    await s.settle()
    closeProducer(s.deps)
    // And the run refuses while an update runs.
    s.ui.update((u) => { u.following = { id: 'follow_x', startedAt: '', ad: false, clipShots: [], framesDone: [], clipsDone: [], adDone: false } })
    expect(producerBlocked(s.doc.get(), s.ui.get(), s.videoId)).toMatch(/An update is running/)
    expect(() => openProducer(s.deps, s.videoId)).toThrow(/An update is running/)
  })

  it('passes by a shot the person draws themselves', async () => {
    const s = await setup()
    await s.go()
    for (let i = 0; i < 20 && s.run()!.stage !== 'frames'; i++) await s.land()
    await flush()
    // The person draws shot 2 by hand before the run reaches it.
    const shots = shotsOf(s.doc.get())
    // Shot 2 waits for shot 1's frame, so the run has not started it.
    expect(s.run()!.items.find((i) => i.shotId === shots[1].id)!.tries).toEqual([])
    await drawFrame(s.deps, 1, 'next', { loose: true })
    await s.settle()
    expect(s.run()!.items.find((i) => i.shotId === shots[1].id)!.skipped).toBe('yours')
    expect(s.run()!.stage).toBe('done')
    expect(jobsList(s.doc.get()).filter((j) => j.op === 'frame' && j.node.kind === 'shot' && j.node.id === shots[1].id)).toHaveLength(1)
  })

  it('a job the relay refuses stops the run with its reason, and what was made stays', async () => {
    const s = await setup()
    const create = s.relay.createJob.bind(s.relay)
    vi.spyOn(s.relay, 'createJob').mockImplementation(async (req) => {
      if (req.op === 'generate' && /harbour/i.test(req.input.text ?? '')) throw new RelayError({ code: 'spend_stop', message: 'Your agency has reached its spending limit for now.', retryable: false }, 402)
      return create(req)
    })
    await s.go()
    await s.settle()
    const run = s.run() as ProducerRun
    expect(run.stopped?.reason).toMatch(/^The harbour: .*spending limit/)
    expect(run.stage).toBe('cast')
    // What was made stays, named.
    expect(refNamed(s.doc.get(), 'maeve_front')?.asset).toBeDefined()
  })
})

describe('the script', () => {
  it('with no script, the Script agent drafts one from the linked brief and the run keeps it, then plans from it', async () => {
    const store = modelStore()
    await store.create(MAYA, 'Stay a while')
    await store.flush()
    await seedStages(store)
    const d0 = store.get() as unknown as ProductionDocument
    const videoId = mainVideo(d0)!.id
    const brief = newBrief({ documentId: 'doc-kilbeg', title: 'Stay a while', appId: 'ie.napkin.brief-maker', dataSha256: `sha256:${'c'.repeat(64)}`, version: 1,
      data: { title: 'Stay a while', proposition: 'The kettle is always on at the lighthouse.' } } as never, 'link')
    await systemUpdate(store, (d) => {
      d.briefs ??= {}
      d.briefs[brief.id] = brief
      const l = newId('link')
      d.links[l] = { id: l, v: 1, field_v: {}, from: { kind: 'brief', id: brief.id }, to: { kind: 'video', id: videoId }, role: 'brief' }
    }, 'seed')
    await store.flush()
    let t = 1_000_000
    const relay = new MockRelay({ renderer: { async render(req) { return [{ blob: new Blob([`${req.op}-${Math.random()}`], { type: 'image/png' }), mime: 'image/png', w: 16, h: 9 }] } }, now: () => t, delayMs: 2000, persistKey: null })
    const ui = new SnapshotStore<UiState>(initialUi())
    const runner = new JobRunner(relay, store, ui)
    const deps: FrameDeps = { relay, doc: store, ui, runner }
    wireJobs(deps)
    off = producerCanvas.register(fakeCanvas(store))
    expect(producerBlocked(store.get() as unknown as ProductionDocument, ui.get(), videoId)).toBeNull()
    openProducer(deps, videoId)
    await goProducer(deps)
    for (let i = 0; i < 200 && ui.get().producer?.stage !== 'done' && !ui.get().producer?.stopped; i++) {
      t += 5000
      await runner.pollNow()
      await relay.settled()
      await runner.pollNow()
      await flush()
      await store.flush()
    }
    const run = ui.get().producer!
    expect(run.stopped).toBeUndefined()
    expect(run.stage).toBe('done')
    const d = store.get() as unknown as ProductionDocument
    // The draft was a write job from the brief, kept: the script has its words and no open draft is left.
    const write = jobsList(d).find((j) => j.op === 'write')!
    expect(ui.get().jobs[write.id].request!.input.write).toMatchObject({ intent: 'draft', mode: 'draft' })
    expect(run.scriptJob).toBe(write.id)
    expect(run.made.script).toBe(true)
    expect(scriptText(d, run.scriptId!)).toMatch(/kettle|lighthouse|Stay a while/i)
    expect(Object.values(d.suggestions ?? {}).filter((x) => x.state === 'open')).toHaveLength(0)
    // Then the plan, from those words.
    const plan = jobsList(d).find((j) => j.op === 'shot_list')!
    expect(ui.get().jobs[plan.id].request!.input.script).toMatch(/kettle|lighthouse|Stay a while/i)
    expect(shotsOf(d, run.storyboardId).length).toBeGreaterThan(0)
    // The box says the script's lines as it was kept (round 3: 9 lines while planning, 5 after).
    expect(run.lines).toBeGreaterThan(0)
    expect(producerView(d, run).rows.find((r) => r.key === 'script')!.sub).toBe(`${run.lines} ${run.lines === 1 ? 'line' : 'lines'}, kept on the Script node.`)
  })
})

describe('the film\'s length the line or brief states (final click-through 2026-12-12: "A 20-second film" made 15 s)', () => {
  async function lineRun(words: string, before?: (store: ReturnType<typeof modelStore>, videoId: string) => Promise<void>) {
    const store = modelStore()
    await store.create(MAYA, 'Stay a while')
    await store.flush()
    await seedStages(store)
    const videoId = mainVideo(store.get() as unknown as ProductionDocument)!.id
    await systemUpdate(store, (d) => {
      const t = newId('text')
      d.texts ??= {}
      d.texts[t] = { id: t, v: 1, field_v: {}, node: 'el_line', words }
      const l = newId('link')
      d.links[l] = { id: l, v: 1, field_v: {}, from: { kind: 'text', id: t }, to: { kind: 'video', id: videoId }, role: 'note' }
    }, 'seed')
    if (before) await before(store, videoId)
    await store.flush()
    let t = 1_000_000
    const relay = new MockRelay({ renderer: { async render(req) { return [{ blob: new Blob([`${req.op}-${Math.random()}`], { type: 'image/png' }), mime: 'image/png', w: 16, h: 9 }] } }, now: () => t, delayMs: 2000, persistKey: null })
    const ui = new SnapshotStore<UiState>(initialUi())
    const runner = new JobRunner(relay, store, ui)
    const deps: FrameDeps = { relay, doc: store, ui, runner }
    wireJobs(deps)
    off = producerCanvas.register(fakeCanvas(store))
    openProducer(deps, videoId)
    await flush()
    const review = ui.get().producer!
    await goProducer(deps)
    const planned = () => jobsList(store.get() as unknown as ProductionDocument).some((j) => j.op === 'shot_list')
    for (let i = 0; i < 60 && !planned() && !ui.get().producer?.stopped; i++) {
      t += 5000
      await runner.pollNow()
      await relay.settled()
      await runner.pollNow()
      await flush()
      await store.flush()
    }
    return { store, ui, videoId, review, run: ui.get().producer! }
  }

  it('reads the length next to a film word, never a moment\'s', () => {
    expect(statedSeconds('Kilbeg Tea, \'Stay a while\'. A 20-second film. Maeve, in her sixties.')).toBe(20)
    expect(statedSeconds('a :30 spot for the harbour')).toBe(30)
    expect(statedSeconds('The film runs 20 seconds.')).toBe(20)
    expect(statedSeconds('Shot 2 lasts 3 seconds. A 20 s film.')).toBe(20)
    expect(statedSeconds('Maeve pauses 3 seconds at the window.')).toBeNull()
    expect(statedSeconds('30 seconds, 16:9', { format: true })).toBe(30)
  })

  it('a 20-second line sets the script, the storyboard, the Film and the plan to 20 s; the box says it before Go', async () => {
    const { store, ui, videoId, review, run } = await lineRun('Kilbeg Tea, \'Stay a while\'. A 20-second film. Maeve pours the tea at the window. End line: Stay a while.')
    expect(review.length).toMatchObject({ read: true, s: 20, from: 'line' })
    expect(run.stopped).toBeUndefined()
    const d = store.get() as unknown as ProductionDocument
    expect(d.scripts[run.scriptId!].target_s).toBe(20)
    expect(d.storyboards[run.storyboardId!].target_s).toBe(20)
    expect(d.videos[videoId].target_s).toBe(20)
    // The draft was asked for 20 s, and so was the plan.
    const write = jobsList(d).find((j) => j.op === 'write')!
    expect(JSON.stringify(ui.get().jobs[write.id].request!.input)).toMatch(/"target_s":20/)
    const plan = jobsList(d).find((j) => j.op === 'shot_list')!
    expect(ui.get().jobs[plan.id].request!.input.targetS).toBe(20)
  })

  it('a length the person set stands', async () => {
    const { store, videoId, review } = await lineRun('A 20-second film. Maeve pours the tea.', async (store, videoId) => {
      const d = store.get() as unknown as ProductionDocument
      const script = Object.values(d.scripts)[0]
      await updateDoc(store, (x) => setScriptTarget(x, script.id, mainStoryboard(x)?.id, 30), 'set the script length to 30 s')
      expect(store.get().videos[videoId].target_s).toBe(30)
    })
    expect(review.length).toEqual({ read: true })
    expect(store.get().videos[videoId].target_s).toBe(30)
  })
})

describe('the box\'s and the cards\' words (final click-through 2026-12-12)', () => {
  it('a plan of 3 shots and an end card says so, never "4 shots"', () => {
    expect(plannedWords([{ kind: 'shot' }, { kind: 'shot' }, { kind: 'shot' }, { kind: 'end_card' }])).toBe('3 shots and an end card')
    expect(plannedWords([{ kind: 'shot' }])).toBe('1 shot')
  })

  it('a script the run wrote says the lines it kept, on its card and on a storyboard it drives', async () => {
    const s = await setup()
    await s.go()
    await s.settle()
    const run = s.run()!
    const d = s.doc.get()
    const sc = Object.values(d.scripts)[0]
    // A run that did not write it: its lines now.
    expect(scriptLineCount(d, run, sc.id)).toBe(scriptText(d, sc.id).split('\n').filter((l) => l.trim()).length)
    const wrote = { ...run, made: { ...run.made, script: true }, scriptId: sc.id, lines: 8 }
    expect(scriptLineCount(d, wrote, sc.id)).toBe(8)
  })
})

describe('what a reference is made from (live test 2026-12-11)', () => {
  it('carries the look only: no line, no brief, no end line, no props; and says no text', async () => {
    const s = await setup()
    await updateDoc(s.doc, (d) => {
      const t = newId('text')
      d.texts ??= {}
      d.texts[t] = { id: t, v: 1, field_v: {}, node: 'el_line', words: 'Kilbeg Tea. A 20-second film. End line: Stay a while.' }
      const l = newId('link')
      d.links[l] = { id: l, v: 1, field_v: {}, from: { kind: 'text', id: t }, to: { kind: 'video', id: s.videoId }, role: 'note' }
    })
    await s.go()
    await s.settle()
    const d = s.doc.get()
    for (const name of ['maeve_front', 'tom_front', 'harbour_wide']) {
      const req = sent(s, refNamed(d, name)!.node!)!
      expect(req.input.text, name).not.toMatch(/Stay a while|Kilbeg|End line/)
      expect(req.input.brief, name).toBeUndefined()
      expect((req.input.context ?? []).every((c) => c.kind === 'imagery' || c.kind === 'palette'), name).toBe(true)
      expect(req.input.text, name).toMatch(/No text, captions, labels, signs or logos/)
    }
  })

  it('a person\'s words leave their props out and fit an animal as well', () => {
    const w = personWords({ name: 'Tom', look: 'an old fisherman with a white beard', wardrobe: 'a yellow oilskin', props: 'his boat' }, 'tom')
    expect(w.words).not.toMatch(/carries|boat/)
    expect(w.words).toMatch(/wearing a yellow oilskin/)
    expect(w.words).toMatch(/One subject alone/)
    expect(w.words).not.toMatch(/person/)
  })

  it('a redo names only what it sends', () => {
    const names = new Set(['maeve_front'])
    expect(onlySentNames('@maeve, keep her face. @biscuit sits by @maeve_front; @old_tom waves; mail@x.ie', names))
      .toBe('@maeve, keep her face. biscuit sits by @maeve_front; old tom waves; mail@x.ie')
  })
})

describe('a redo that fails', () => {
  it('keeps the first picture, takes off the failed placeholder, flags it, and the run goes on', async () => {
    const s = await setup({ check: (c) => (c.expect.includes('@tom_front') ? { verdict: 'fix', problems: ['Tom has no beard.'], fixWords: 'Give @tom a beard.', by: 'claude' } : undefined) })
    const create = s.relay.createJob.bind(s.relay)
    vi.spyOn(s.relay, 'createJob').mockImplementation(async (req) => {
      if (req.op === 'generate' && /^Edit @tom_front/.test(req.input.text ?? '')) throw new RelayError({ code: 'invalid_input', message: 'The provider would not take it.', retryable: false }, 400)
      return create(req)
    })
    await s.go()
    await s.settle()
    const run = s.run()!
    expect(run.stopped).toBeUndefined()
    expect(run.stage).toBe('done')
    const tom = run.items.find((i) => i.id === 'ref:tom:front')!
    expect(tom.tries).toHaveLength(2)
    expect(itemState(s.doc.get(), tom)).toBe('flagged')
    // The first stays named and on the board; the redo's placeholder went.
    expect(refNamed(s.doc.get(), 'tom_front')!.node).toBe(tom.tries[0].job)
    expect(s.placed.some((p) => p.kind === 'remove' && p.ids[0] === tom.tries[1].job)).toBe(true)
    expect(s.placed.some((p) => p.kind === 'settle')).toBe(false)
  })
})

describe('the box\'s words', () => {
  it('"now" names only a picture whose job is moving; the storyboard by its name, else "the storyboard"', async () => {
    const s = await setup()
    await s.go()
    for (let i = 0; i < 6 && s.run()!.stage !== 'cast'; i++) await s.land()
    const d = s.doc.get()
    const run = s.run()!
    // While the fronts are being made, the views (not sent) are never "now".
    const doing = producerDoing(d, run)
    expect(doing).not.toMatch(/three-quarter|side|back/)
    const rows = producerView(d, run).rows
    expect(rows.find((r) => r.key === 'plan')!.sub).toMatch(/on the storyboard\.$/)
    expect(producerView(d, run, 'Stay a while').rows.find((r) => r.key === 'plan')!.sub).toMatch(/on the Stay a while storyboard\.$/)
  })

  it('counts a picture as made once it is named, whatever the page heard of its job', async () => {
    const s = await setup()
    await s.go()
    await s.settle()
    const run = structuredClone(s.run()!)
    const d = structuredClone(s.doc.get())
    // As after a reload: the jobs not landed in this page yet, the names written.
    for (const it of run.items) for (const t of it.tries) if (d.jobs[t.job]) d.jobs[t.job].state = 'fetching'
    run.stage = 'cast'
    expect(producerView(d, run).rows.find((r) => r.key === 'cast')!.sub).toMatch(/, 6 made\.$/)
  })

  it('takes off a placeholder on its own board that no try knows (a reload between placing and writing it down)', async () => {
    const s = await setup()
    const orphan = newId('job')
    s.canvas.placeholders = () => [orphan]
    await s.go()
    await s.settle()
    expect(s.placed.filter((p) => p.kind === 'remove').map((p) => p.ids[0])).toContain(orphan)
  })
})

describe('live test round 2 (2026-12-11)', () => {
  it('lists the views after the plan again, from who is in two shots of the final plan', async () => {
    const s = await setup()
    await s.go()
    for (let i = 0; i < 20 && s.run()!.stage !== 'cast'; i++) await s.land()
    expect(s.run()!.items.some((i) => i.view)).toBe(false)
    // The person rewrites shot 2 before the plan again: Tom pours the tea, Maeve is in one shot now.
    const shot2 = shotsOf(s.doc.get())[1]
    await updateDoc(s.doc, (d) => { Object.assign(d.shots[shot2.id], { action: 'Tom pours the tea at the window.', last_writer: 'human:p_test01' }) })
    await s.settle()
    expect(s.run()!.items.filter((i) => i.view).map((i) => i.id).sort()).toEqual(['ref:tom:back', 'ref:tom:side', 'ref:tom:three-quarter'])
    // The views were sent after the plan again.
    const plans = jobsList(s.doc.get()).filter((j) => j.op === 'shot_list').map((j) => j.created_at).sort()
    for (const j of jobsList(s.doc.get()).filter((x) => x.op === 'view')) expect(j.created_at >= plans[1]).toBe(true)
  })

  it('a frame sends only the pictures of the people and place its shot names', async () => {
    const s = await setup()
    await s.go()
    await s.settle()
    const d = s.doc.get()
    const shots = shotsOf(d)
    const frameOf = (i: number) => sent(s, s.run()!.items.find((x) => x.shotId === shots[i].id)!.tries[0].job)!
    const keys = (i: number) => [...new Set((frameOf(i).input.refs ?? []).map((r) => r.name?.split('_')[0]).filter(Boolean))].sort()
    // Shot 3 is Tom's; shot 1 Maeve's. The harbour is every shot's place (its scene heading).
    expect(shots[2].action).toMatch(/Tom/)
    expect(keys(2)).not.toContain('maeve')
    expect(keys(0)).not.toContain('tom')
    expect(keys(0)).toContain('maeve')
  })

  it('a frame is checked against its shot and the looks, never the sheet\'s props', () => {
    const d = structuredClone(snapshotDoc().get()) as ProductionDocument
    addShots(d, [planned('Biscuit sleeps at Maeve\'s feet.')])
    const sb = mainStoryboard(d)!
    sb.continuity = { people: [{ name: 'Maeve', look: 'a woman in her sixties', wardrobe: 'navy corduroy trousers', props: 'a mug of tea' }] }
    const e = frameExpect(d, sb.id, shotsOf(d)[0])
    expect(e).toMatch(/^Shot 1\.\nBiscuit sleeps at Maeve's feet\./)
    expect(e).toMatch(/Look: Maeve, a woman in her sixties \(60 to 69 years old\); wears navy corduroy trousers\./)
    expect(e).not.toMatch(/mug|carries/)
  })

  it('a place is one view; the plan asks for each set to be its own place', async () => {
    const w = placeWords({ name: 'Lighthouse', look: 'white tower; inside, an old kitchen' }, 'lighthouse')
    expect(w.words).toMatch(/One single continuous view: no insets, split panels or collage\./)
    expect(w.expect).toMatch(/no insets, split panels or collage/)
    const s = await setup()
    await s.go()
    await s.settle()
    const plans = jobsList(s.doc.get()).filter((j) => j.op === 'shot_list')
    for (const p of plans) expect(sent(s, p.id)!.input.text).toContain(PLAN_WORDS)
  })

  it('"Used yours" never lists the run\'s own pictures', async () => {
    const s = await setup()
    await s.go()
    await s.settle()
    const used = usedYours(s.doc.get(), s.run()!)
    expect(used).not.toMatch(/@maeve|@tom|@harbour/)
  })

  it('"Used yours" says what was linked at Go, not what is linked after (final click-through 2026-12-12)', async () => {
    const s = await setup()
    await s.go()
    await s.settle()
    const before = usedYours(s.doc.get(), s.run()!)
    expect(s.run()!.used).toBeDefined()
    // A picture linked into the Film after the run is not what it used.
    const sha = await putBlob(new Blob(['sorcha'], { type: 'image/png' }))
    let rid = ''
    await updateDoc(s.doc, (d) => { rid = addRef(d, 'sorcha', 'front', sha).id })
    await linkInput(s.doc, s.doc.get(), { kind: 'ref', id: rid }, { kind: 'video', id: s.videoId })
    expect(filmInputs(s.doc.get(), s.videoId).pictures).toContain('@sorcha_front')
    expect(usedYours(s.doc.get(), s.run()!)).toBe(before)
  })

  it('keeps the last run\'s report after Continue to clips, until a new run starts; the Film reopens it', async () => {
    const s = await setup()
    await s.go()
    await s.settle()
    const id = s.run()!.id
    await continueToClips(s.deps)
    expect(s.ui.get().producer).toBeUndefined()
    expect(s.ui.get().producerLast?.id).toBe(id)
    s.ui.update((u) => { u.following = undefined })
    expect(reopenLast(s.deps, s.videoId)).toBe(true)
    expect(s.ui.get().producer?.id).toBe(id)
    closeProducer(s.deps)
    openProducer(s.deps, s.videoId)
    expect(s.ui.get().producerLast).toBeUndefined()
  })

  it('names the storyboard after the film: the script\'s title, the brief\'s, or a quoted title in the line', () => {
    const d = structuredClone(snapshotDoc().get()) as ProductionDocument
    const t = newId('text')
    d.texts = { [t]: { id: t, v: 1, field_v: {}, node: 'el', words: "Kilbeg Tea, 'Stay a while'. A 20-second film." } }
    const v = mainVideo(d)!.id
    const l = newId('link')
    d.links[l] = { id: l, v: 1, field_v: {}, from: { kind: 'text', id: t }, to: { kind: 'video', id: v }, role: 'note' }
    expect(shortName(d, { videoId: v })).toBe('Stay a while')
  })
})

describe('names', () => {
  it('a sheet name becomes a key: lower case, letters and digits, its telling words', () => {
    expect(keyOfName('Maeve')).toBe('maeve')
    expect(keyOfName('Old Tom')).toBe('tom')
    expect(keyOfName('The harbour')).toBe('harbour')
    expect(keyOfName('Lamp room')).toBe('lamproom')
    expect(keyOfName('3')).toBe('xx')
    // Whole words up to the 24 letters a key may have; never cut in a word.
    expect(keyOfName('LIGHTHOUSE KITCHEN')).toBe('lighthousekitchen')
    expect(keyOfName('The lighthouse keeper\'s cottage kitchen')).toBe('lighthousekeeperscottage')
  })

  it('a taken key gets the next number, so a person\'s front stays front', async () => {
    const s = await setup()
    const sha = await putBlob(new Blob(['another tom'], { type: 'image/png' }))
    await updateDoc(s.doc, (d) => { addRef(d, 'tom', 'front', sha) })
    await s.go()
    await s.settle()
    expect(refs(s)).toEqual(expect.arrayContaining(['tom2_front', 'tom_front']))
  })
})

// Round 3 (2026-12-11), on invented material: a shot of Nora alone said "an old kettle", and Old Sam's look and four
// pictures went with its frame; Sam got views for being in one shot; the places got long keys.
describe('live test round 3 (2026-12-11)', () => {
  /** Nora in two shots, Pepper the dog and Old Sam in one, each with a picture the run made, as the plan again names them. */
  function cast() {
    const d = structuredClone(snapshotDoc().get()) as ProductionDocument
    addShots(d, [
      planned('Inside, an old kettle hums on the stove. Nora pours two mugs of tea.'),
      planned('Pepper, her scruffy terrier, trots to the window. Out on the water, Old Sam raises a hand from his boat.'),
      planned('Nora lifts her mug to him and settles into her chair.'),
    ])
    const sb = mainStoryboard(d)!
    sb.continuity = { people: [
      { name: 'Nora', look: 'a woman in her sixties', props: 'two mugs of tea' },
      { name: 'Pepper', look: 'a scruffy terrier' },
      { name: 'Old Sam', look: 'a fisherman with a white beard', props: 'his boat' },
    ] }
    const key = (k: string, label: string) => {
      const e = addKey(d, k)
      const r = addRef(d, k, 'front', `sha256:${k.padEnd(64, '0')}`)
      r.label = label
      return e.id
    }
    const [nora, pepper, sam] = [key('nora', 'Nora'), key('pepper', 'Pepper'), key('sam', 'Old Sam')]
    const [s1, s2, s3] = shotsOf(d)
    Object.assign(d.shots[s1.id], { refs: [nora], direction: 'Shows @nora.' })
    Object.assign(d.shots[s2.id], { refs: [pepper, sam], direction: 'Shows @pepper, @sam.' })
    Object.assign(d.shots[s3.id], { refs: [nora], direction: 'Shows @nora.' })
    const item = (k: string, of: string): ProducerItem => ({ id: `ref:${k}:front`, kind: 'reference', key: k, variant: 'front', role: 'character', of, expect: '', tries: [] })
    const run = { items: [item('nora', 'Nora'), item('pepper', 'Pepper'), item('sam', 'Old Sam')] }
    return { d: d as ProductionDocument, sb, run, shots: shotsOf(d) }
  }

  it('a person is in a shot when it @-names them: no look of anyone else, whatever its words say', () => {
    const { d, sb, shots } = cast()
    // "an old kettle" is not Old Sam.
    expect(names(shots[0], 'Old Sam')).toBe(false)
    expect(names(shots[1], 'Old Sam')).toBe(true)
    const e = frameExpect(d, sb.id, shots[0])
    expect(e).toMatch(/Look: Nora, a woman in her sixties \(60 to 69 years old\)\./)
    expect(e).not.toMatch(/Sam|Pepper/)
    const js = { id: shots[0].id, kind: 'shot' as const, duration_s: 5, camera: shots[0].camera, action: shots[0].action ?? '', direction: shots[0].direction, refs: [] }
    const dir = lookShot(d, sb.id, shots[0], js).direction ?? ''
    expect(dir).toMatch(/Look: Nora/)
    expect(dir).not.toMatch(/Old Sam|his boat/)
    // Which pictures each frame sends is jobCandidates' now (features/pt-claude-picks.clan; candidates.test.ts carries
    // the Producer's case): a shot of Nora asks for her front only, and nobody else's picture is asked for.
  })

  it('views go to who the shots @-name twice or more: Old Sam, named once, gets none', () => {
    const { d, sb, run } = cast()
    expect(viewItems(d, run, sb.id).map((i) => i.id).sort()).toEqual(['ref:nora:back', 'ref:nora:side', 'ref:nora:three-quarter'])
  })

  it('places get short keys that tell them apart; people their first name', () => {
    expect(castKeys(['Lighthouse, West Coast of Ireland (exterior)', 'Lighthouse, West Coast of Ireland (interior)'], 'location')).toEqual(['exterior', 'interior'])
    expect(castKeys(["Nora's kitchen", 'The cliffs above the harbour', 'West coast cliffs'], 'location')).toEqual(['kitchen', 'harbourcliffs', 'westcliffs'])
    expect(castKeys(['Harbour wall', 'Lamp room'], 'location')).toEqual(['harbourwall', 'lamproom'])
    expect(castKeys(['Old Sam', 'Nora', 'Pepper', 'Dr. Ana Ruiz'], 'character')).toEqual(['sam', 'nora', 'pepper', 'ana'])
    for (const k of castKeys(['A very long name of a place that goes on and on', '12 Main Street'], 'location')) expect(k).toMatch(/^[a-z][a-z0-9]{1,23}$/)
  })

  it('the box says what it is making in words, never a raw handle', () => {
    const d = structuredClone(snapshotDoc().get()) as ProductionDocument
    expect(placeSaid('Lighthouse, West Coast of Ireland (interior)')).toBe('the lighthouse interior')
    expect(placeSaid("Nora's kitchen")).toBe("Nora's kitchen")
    expect(itemWords(d, { id: 'x', kind: 'reference', key: 'interior', expect: '', variant: 'wide', role: 'location', of: 'Lighthouse, West Coast of Ireland (interior)', tries: [] })).toBe('the lighthouse interior')
    expect(itemWords(d, { id: 'y', kind: 'reference', key: 'sam', expect: '', variant: 'side', view: 'side', role: 'character', of: 'Old Sam', tries: [] })).toBe("Old Sam's side view")
    expect(itemWords(d, { id: 'z', kind: 'reference', key: 'pepper', expect: '', variant: 'front', role: 'character', of: 'Pepper', tries: [] })).toBe('Pepper')
  })

  it('the script\'s line count is the one it had when it was kept, whatever planning leaves on the script', () => {
    const d = structuredClone(snapshotDoc().get()) as ProductionDocument
    const scriptId = Object.keys(d.scripts)[0]
    const run = { id: 'r', videoId: mainVideo(d)!.id, startedAt: '', stage: 'frames', scriptId, lines: 9, made: { script: true, boards: {} }, reused: [], items: [] } as unknown as ProducerRun
    expect(producerView(d, run).rows.find((r) => r.key === 'script')!.sub).toBe('9 lines, kept on the Script node.')
  })

  it('a dog is a character, never a person, in the box\'s words', () => {
    const d = structuredClone(snapshotDoc().get()) as ProductionDocument
    const run = { id: 'r', videoId: mainVideo(d)!.id, startedAt: '', stage: 'cast', made: { boards: {} }, reused: [], cast: { people: 3, places: 2 }, items: [{ id: 'ref:pepper:front', kind: 'reference', key: 'pepper', variant: 'front', role: 'character', of: 'Pepper', tries: [] }] } as unknown as ProducerRun
    const sub = producerView(d, run).rows.find((r) => r.key === 'cast')?.sub ?? ''
    expect(sub).toMatch(/^3 characters, 2 places/)
    expect(sub).not.toMatch(/person|people/)
    expect(personWords({ name: 'Pepper', look: 'a scruffy terrier' }, 'pepper').expect).not.toMatch(/person/i)
  })
})

// The cast boards through the real canvas controller and board fitting (round 3: the fronts of three people shared one row,
// Maeve's views came after Tom's front, Tom's views made a row of their own above with no front, and the labels sat over
// the wrong pictures; the stand-in canvas above only wrote placements down, so its tests passed).
describe('canvas v2 (owner 2026-12-11)', () => {
  it('marks only a flagged picture of the run; one that passed shows nothing', async () => {
    const s = await setup({
      check: (c) => (c.expect.includes('@tom_front') ? { verdict: 'fix', problems: ['Tom has no beard.'], fixWords: 'Give him a white beard.', by: 'claude' } : undefined),
    })
    await s.go()
    await s.settle()
    const d = s.doc.get()
    const marks = pictureMarks(d, s.run())
    const tom = s.run()!.items.find((i) => i.id === 'ref:tom:front')!
    const maeve = s.run()!.items.find((i) => i.id === 'ref:maeve:front')!
    expect(itemState(d, tom)).toBe('flagged')
    expect(marks.get(tom.tries.at(-1)!.job)).toBe('flag')
    expect(marks.get(maeve.tries[0].job)).toBe('pass')
    // Not the run's: no mark at all.
    expect(marks.get('job_someone_else')).toBeUndefined()
  })

  it("the Film card's bar says how far the run is", async () => {
    const s = await setup()
    await s.go()
    let seen = 0
    for (let i = 0; i < 80 && s.run()!.stage !== 'done'; i++) {
      await s.land()
      const p = producerProgress(s.doc.get(), s.run()!)
      expect(p.share).toBeGreaterThanOrEqual(seen)
      seen = p.share
      if (s.run()!.stage === 'cast') expect(p.words).toMatch(/^Cast and sets: \d+ of \d+ pictures? made\. Frames next\.$/)
    }
    expect(producerProgress(s.doc.get(), s.run()!).share).toBe(1)
  })
})

describe('the cast boards, laid out by the real canvas', () => {
  const SCRIPT3 = [
    'Maeve, a woman in her sixties with a yellow raincoat, walks along the quay.',
    'Pepper, a small dog with a scruffy coat, trots to the window.',
    'Maeve pours the tea at the window.',
    'Tom, an old man with a white beard, waves from his boat.',
  ].join(' ')

  /** The real controller on a canvas of plain objects; under each board it makes, something it cannot grow onto (the
   *  Storyboard node sat right under the Characters board in round 3). */
  function realCanvas(adapter: FakeCanvas) {
    return (deps: FrameDeps) => {
      const services = { ...deps, project: { canvasKey: 'k' } } as unknown as Services
      const ctrl = new CanvasController(adapter, services)
      const real = producerCanvasOf(ctrl)
      return {
        ...real,
        async board(purpose: 'character' | 'location', slots?: { cols: number; rows: number }) {
          const b = await real.board(purpose, slots)
          const f = adapter.els.find((e) => e.id === b.frameId)!
          adapter.els.push({ id: `under_${purpose}`, type: 'rectangle', x: f.x, y: f.y + f.height + 30, width: f.width, height: 600, isDeleted: false, frameId: null, customData: { kind: 'storyboard', id: `sb_${purpose}` } } as unknown as El)
          return b
        },
      } satisfies ProducerCanvas
    }
  }

  const el = (a: FakeCanvas, id: string) => a.els.find((e) => !e.isDeleted && (e.id === id || (e.customData as { id?: string } | undefined)?.id === id))
  const overlap = (p: El, q: El) => p.x < q.x + q.width && q.x < p.x + p.width && p.y < q.y + q.height && q.y < p.y + p.height

  it('one row a person: the front first, then their three-quarter, side and back, each row with room for its label', async () => {
    const adapter = new FakeCanvas()
    const s = await setup({ script: SCRIPT3, canvas: realCanvas(adapter) })
    await s.go()
    await s.settle()
    const d = s.doc.get()
    const chars = s.run()!.made.boards.character!
    const frame = el(adapter, chars.frameId)!
    const pic = (name: string) => el(adapter, refNamed(d, name)!.node!)!
    const people = ['maeve', 'pepper', 'tom'].filter((k) => refNamed(d, `${k}_front`))
    expect(people).toEqual(['maeve', 'pepper', 'tom'])
    const rows = people.map((k) => ['front', 'three-quarter', 'side', 'back'].filter((v) => refNamed(d, `${k}_${v}`)).map((v) => pic(`${k}_${v}`)))
    // Maeve is in two shots: her row is her front and three views; the others have their front alone.
    expect(rows.map((r) => r.length)).toEqual([4, 1, 1])
    for (const r of rows) {
      // One row, the front first, the views after it in order, on the Characters board and inside it.
      expect(new Set(r.map((e) => e.y)).size).toBe(1)
      for (let i = 1; i < r.length; i++) expect(r[i].x).toBeGreaterThanOrEqual(r[i - 1].x + r[i - 1].width)
      for (const e of r) {
        expect(e.frameId).toBe(chars.frameId)
        expect(e.x >= frame.x && e.y >= frame.y && e.x + e.width <= frame.x + frame.width && e.y + e.height <= frame.y + frame.height).toBe(true)
      }
    }
    // The rows one under the other in the sheet's order, each with room above it for its label.
    expect(rows[0][0].y).toBeGreaterThanOrEqual(frame.y + 64)
    for (let i = 1; i < rows.length; i++) expect(rows[i][0].y).toBeGreaterThanOrEqual(rows[i - 1][0].y + rows[i - 1][0].height + 64)
    // At the reference size (canvas v2, owner 2026-12-11): 104 x 130 a person's picture, the views too.
    for (const e of rows.flat()) expect([e.width, e.height]).toEqual([104, 130])
    // The fronts line up on the left.
    expect(new Set(rows.map((r) => r[0].x)).size).toBe(1)
    // The board kept clear of what was under it.
    expect(overlap(frame, el(adapter, 'under_character')!)).toBe(false)
  })

  it('a picture made again on Locations leaves no empty place once it has settled', async () => {
    const adapter = new FakeCanvas()
    let fixed = false
    const s = await setup({
      script: SCRIPT3, canvas: realCanvas(adapter),
      check: (c) => (c.expect.includes('@harbour_wide') && !fixed ? ((fixed = true), { verdict: 'fix', problems: ['A sign says HARBOUR.'], fixWords: 'Take the sign off.', by: 'claude' }) : undefined),
    })
    await s.go()
    await s.settle()
    const places = s.run()!.made.boards.location!
    const frame = el(adapter, places.frameId)!
    const on = adapter.els.filter((e) => !e.isDeleted && e.frameId === places.frameId && e.type === 'image')
    // One wide, the redo's, in the first place; the board no wider than one wide and its padding.
    expect(on).toHaveLength(1)
    // A place's wide at the reference size: 168 x 95.
    expect([on[0].width, on[0].height]).toEqual([168, 95])
    expect(on[0].id).toBe(s.run()!.items.find((i) => i.id === 'ref:harbour:wide')!.tries[1].job)
    expect(frame.width).toBeLessThanOrEqual(on[0].width + 2 * 16 + 1)
    expect(on[0].x).toBe(frame.x + 16)
  })
})

// Live round 4 (2026-12-11), on invented material: Maeve "sixties" looked 40; "a door where Biscuit waits" put a dog in
// the kitchen; "lifts her mug to him" drew a man's arm; the lighthouse changed from one wide to the next.
describe('live round 4 (2026-12-11)', () => {
  it('a person\'s age is said in years, must show, and the check holds it', () => {
    expect(ageOf('sixties')).toEqual({ words: 'in their sixties, 60 to 69 years old', from: 60, to: 69 })
    expect(ageOf('a man in his 40s with a beard')?.from).toBe(40)
    expect(ageOf('aged 72')).toMatchObject({ from: 68, to: 76 })
    expect(ageOf('scruffy terrier')).toBeUndefined()
    const w = personWords({ name: 'Nora', look: 'sixties' }, 'nora')
    expect(w.words).toMatch(/Age: in their sixties, 60 to 69 years old; the age shows clearly in the face, skin and hair\./)
    expect(w.expect).toMatch(/Apparent age 60 to 69: a subject who clearly looks younger or older is wrong\./)
    // The frame's look line and its check carry it too.
    const d = structuredClone(snapshotDoc().get()) as ProductionDocument
    addShots(d, [planned('Nora pours the tea.')])
    const sb = mainStoryboard(d)!
    sb.continuity = { people: [{ name: 'Nora', look: 'sixties' }] }
    expect(frameExpect(d, sb.id, shotsOf(d)[0])).toMatch(/Look: Nora, sixties \(60 to 69 years old\)\./)
    const js = { id: shotsOf(d)[0].id, kind: 'shot' as const, duration_s: 5, camera: shotsOf(d)[0].camera, action: 'Nora pours the tea.', refs: [] }
    expect(lookShot(d, sb.id, shotsOf(d)[0], js).direction).toMatch(/Look: Nora, sixties \(60 to 69 years old\)\./)
  })

  it('a place reference shows no people or animals: the characters come out of its look', () => {
    const cast = ['Nora', 'Pepper', 'Old Sam']
    expect(placeLook('kitchen with a stove and kettle, a door where Pepper waits', cast)).toBe('kitchen with a stove and kettle, a door')
    expect(placeLook("sea with Old Sam's boat", cast)).toBe('sea with a boat')
    expect(placeLook('Nora at the window', cast)).toBe('')
    const w = placeWords({ name: 'Bakery (interior)', look: 'ovens, a door where Pepper waits' }, 'interior', cast)
    expect(w.words).not.toMatch(/Pepper/)
    expect(w.words).toContain(NO_ONE)
    expect(w.expect).toContain(NO_ONE)
    // The plan is asked to keep characters out of a place's look.
    expect(PLAN_WORDS).toMatch(/A place's look describes the place only, never a person or animal in it\./)
  })

  it('a frame shows only who its shot @-names: the check lists them, the frame is told, the plan names no one off screen', async () => {
    expect(castOnly(['Nora'])).toBe('Only Nora is in the picture. Nobody else, not even partly: no other hand, arm, back or figure, even at the edge.')
    expect(castOnly([])).toBe('No people or animals in the picture, not even partly.')
    expect(PLAN_WORDS).toMatch(/never someone off screen \(no "to him"/)
    const s = await setup()
    await s.go()
    await s.settle()
    const d = s.doc.get()
    const shots = shotsOf(d)
    const first = (i: number) => s.run()!.items.find((x) => x.shotId === shots[i].id)!.tries[0].job
    // Shot 1 is Maeve's: its frame was sent "Only Maeve…", and its check expects it.
    expect(sent(s, first(0))!.input.text).toMatch(/^Only Maeve is in the picture\./)
    expect(frameExpect(d, s.run()!.storyboardId, shots[0])).toMatch(/Only Maeve is in the picture\./)
  })

  it('a place that shows an earlier place\'s landmark is made after it, with its wide as a reference', async () => {
    const places = [
      { name: 'Lighthouse, West Coast (exterior)', look: 'whitewashed lighthouse above the sea' },
      { name: 'Lighthouse, West Coast (interior)', look: 'kitchen with a stove' },
      { name: 'The water below the lighthouse', look: 'calm sea' },
    ]
    expect(landmarkOf(places, 2)).toEqual({ from: 0, what: 'lighthouse' })
    expect(landmarkOf(places, 1)).toBeUndefined()
    const s = await setup()
    await updateDoc(s.doc, (d) => { addScene(d, 'Tom waves from his boat.', 'EXT. WATER BELOW THE HARBOUR - DAWN') })
    await s.go()
    await s.settle()
    const d = s.doc.get()
    const water = s.run()!.items.find((i) => i.role === 'location' && i.of === 'Water Below The Harbour')!
    expect(water.withPlace).toBe('harbour')
    const req = sent(s, water.tries[0].job)!
    expect((req.input.refs ?? []).map((r) => r.name)).toEqual(['harbour_wide'])
    expect(req.input.text).toMatch(/The harbour is the one in @harbour_wide: the same building, shape and colour\./)
    // Made after the harbour's wide was named.
    expect(d.jobs[water.tries[0].job].created_at >= d.jobs[refNamed(d, 'harbour_wide')!.node!].created_at).toBe(true)
  })

  it('the box and the storyboard count characters; the step says characters', async () => {
    expect(PRODUCER_STEPS[3].sub).toBe('Each with only the characters and places named in that shot.')
    const s = await setup()
    await s.go()
    await s.settle()
    const d = s.doc.get()
    const boards = scopeOf(d, s.run()!.storyboardId!).filter((x) => x.kind === 'board').map((x) => x.label).sort()
    expect(boards).toEqual(['Characters · 2', 'Locations · 1'])
  })

  it('the Update box reads shot words with names, not handles; the report says what is filmed', () => {
    const d = structuredClone(snapshotDoc().get()) as ProductionDocument
    const a = addRef(d, 'nora', 'front', `sha256:${'a'.repeat(64)}`); a.label = 'Nora'
    const b = addRef(d, 'interior', 'wide', `sha256:${'b'.repeat(64)}`, 'location'); b.label = 'Bakery (interior)'
    // The shot's own words: a place's handle is left out, not swapped for its description (live round 5).
    expect(plainWords(d, 'Inside @interior_wide, an oven hums. Nora @nora lifts a tray.')).toBe('Inside, an oven hums. Nora lifts a tray.')
    expect(plainWords(d, 'Soft light over the harbour. @interior_wide')).toBe('Soft light over the harbour.')
    expect(plainWords(d, '@interior_wide: soft gold light spills over the counter.')).toBe('Soft gold light spills over the counter.')
    expect(plainWords(d, '@nora waves.')).toBe('Nora waves.')
    addShots(d, [planned('One.'), planned('Two.')])
    const shots = shotsOf(d)
    expect(filmedWords(d, shots)).toMatch(/^Nothing is filmed yet\./)
    const g = newId('gen')
    d.generations[g] = { id: g, v: 1, field_v: {}, kind: 'clip', shot_ids: [shots[0].id], state: 'ready', created_at: '', by: 'human:p' } as never
    expect(filmedWords(d, shots)).toBe('1 of 2 clips filmed. Continue to clips shows the rest with their frames and models before anything is made.')
  })
})

// Live round 5 (2026-12-11): Claude hit a usage limit and the run carried on quietly; the Script lost its tag; Old Tom
// looked about 50.
describe('live round 5 (2026-12-11)', () => {
  it('says when the Producer is back, on a 24-hour clock', () => {
    expect(claudeUnavailable("You've hit your 5-hour limit · resets 1:10pm")).toBe("The Producer isn't available right now (it resets at 13:10). What's made stays; Carry on when it's back.")
    expect(claudeUnavailable('the call took too long')).toBe("The Producer isn't available right now (the call took too long). What's made stays; Carry on when it's back.")
  })

  it('a check the Producer could not run stops the run after what is in flight, says why, and never says "checked"', async () => {
    const s = await setup({ check: () => ({ verdict: 'unverifiable', problems: [], by: 'none', why: "You've hit your 5-hour limit · resets 1:10pm" }) })
    await s.go()
    await s.settle()
    const run = s.run()!
    expect(run.stopped?.reason).toBe("The Producer isn't available right now (it resets at 13:10). What's made stays; Carry on when it's back.")
    expect(run.stage).not.toBe('done')
    expect(checkedWords(s.doc.get(), run)).toMatch(/not checked$/)
    expect(checkedWords(s.doc.get(), run)).not.toMatch(/could not be checked/)
    // Carry on goes on from where it was: it does not stop again for the same check.
    const stoppedFor = [...(run.noted ?? [])]
    await carryOn(s.deps)
    await s.land()
    expect(s.run()!.noted).toEqual(expect.arrayContaining(stoppedFor))
  })

  it('a picture the relay made without the Producer (it was unavailable) stops the run, once', async () => {
    const s = await setup()
    await s.go()
    for (let i = 0; i < 30 && !s.run()!.items.some((it) => it.kind === 'reference' && it.tries.some((t) => s.doc.get().jobs[t.job]?.state === 'completed')); i++) await s.land()
    const done = s.run()!.items.flatMap((it) => it.tries).find((t) => s.doc.get().jobs[t.job]?.state === 'completed')!
    await updateDoc(s.doc, (d) => {
      d.jobs[done.job].director = { model: 'passthrough', promptVersion: 'passthrough', output: {}, rationale: '', fallback: { reason: "You've hit your 5-hour limit · resets 1:10pm", unavailable: true } }
    })
    await continueProducer(s.deps)
    await s.settle()
    expect(s.run()!.stopped?.reason).toMatch(/^The Producer isn't available right now \(it resets at 13:10\)/)
  })

  it('only a selection the person makes takes a tag off, never the run\'s own while it works', () => {
    const made = ['script_1', 'sb_1']
    // The run shows (selects) the Script it made while it works: no tag goes.
    expect(touchedBySelection([], [{ el: 'e1', node: 'script_1' }], made, true)).toEqual([])
    // Still selected after the run: not a new selection, the tag stays.
    expect(touchedBySelection(['e1'], [{ el: 'e1', node: 'script_1' }], made, false)).toEqual([])
    // The person selects it anew: it is theirs.
    expect(touchedBySelection([], [{ el: 'e1', node: 'script_1' }], made, false)).toEqual(['script_1'])
  })

  it('"Old" with no number is in their seventies, in the words and the check', () => {
    expect(ageOf(undefined, 'Old Tom')).toEqual({ words: 'in their seventies, 70 to 79 years old', from: 70, to: 79 })
    expect(ageOf('an old fisherman')?.from).toBe(70)
    // A number in the look wins.
    expect(ageOf('aged 62', 'Old Tom')?.from).toBe(58)
    const w = personWords({ name: 'Old Sam', props: 'his boat' }, 'sam')
    expect(w.words).toMatch(/Age: in their seventies, 70 to 79 years old/)
    expect(w.expect).toMatch(/Apparent age 70 to 79/)
  })
})

export type { ProductionDocument }

// ── The same controls on every step (features/pt-step-controls.clan, phase 2): one run engine, each step its stages ──

describe('the steps: one run engine, each step a list of its stages', () => {
  it('Make it for me is the storyboard step and the video step chained, each stage once; Stop at the frames leaves the clips out', () => {
    expect(STORYBOARD_STEP).toEqual(['plan', 'cast', 'replan', 'views', 'frames'])
    expect(VIDEO_STEP).toEqual(['cast', 'views', 'frames', 'clips'])
    const chained = ['script', ...STORYBOARD_STEP, ...VIDEO_STEP].filter((x, i, xs) => xs.indexOf(x) === i)
    expect(filmStages('film')).toEqual(chained)
    expect(filmStages('frames')).toEqual(chained.filter((x) => x !== 'clips'))
    expect(stagesOf({})).toEqual(filmStages(undefined)) // a run from before the step controls: to the frames
    expect(stageAfter({ step: 'storyboard' }, 'frames')).toBe('done')
    expect(stageAfter({ step: 'video' }, 'cast')).toBe('views')
    expect(stageAfter({ step: 'film', stopAt: 'film' }, 'frames')).toBe('clips')
    expect(stageAfter({ step: 'film', stopAt: 'frames' }, 'frames')).toBe('done')
  })

  it('a step says why it cannot start: no script for the storyboard step, no shots for the video step, one run at a time', async () => {
    const s = await setup()
    const sb = mainStoryboard(s.doc.get())!.id
    expect(stepBlocked(s.doc.get(), s.ui.get(), 'video', s.videoId)).toBe('No shots yet: make the storyboard first.')
    expect(stepBlocked(s.doc.get(), s.ui.get(), 'storyboard', sb)).toBeNull()
    openStep(s.deps, 'storyboard', sb)
    expect(s.run()).toMatchObject({ step: 'storyboard', stage: 'plan', reviewing: true, storyboardId: sb, videoId: s.videoId })
    expect(producerBlocked(s.doc.get(), s.ui.get(), s.videoId)).toBe('The Producer is making a storyboard. Let it finish or stop it first.')
    expect(() => openProducer(s.deps, s.videoId, { steps: true })).toThrow('The Producer is making a storyboard')
    await stopProducer(s.deps)
    expect(s.run()).toBeUndefined()
  })

  it('the storyboard step plans (the Producer decides how many), makes the cast, draws and checks the frames, then stops: never a clip', async () => {
    const s = await setup()
    const sb = mainStoryboard(s.doc.get())!.id
    openStep(s.deps, 'storyboard', sb)
    const planInputs: JobRequest['input'][] = []
    await goProducer(s.deps)
    await s.settle()
    expect(s.stages).toEqual(['plan', 'cast', 'replan', 'views', 'frames', 'done'])
    expect(s.ops()).not.toContain('clip')
    // Claude decides is on: the plan sends no count and may add coverage (no addShots false).
    for (const j of jobsList(s.doc.get()).filter((x) => x.op === 'shot_list')) planInputs.push(sent(s, j.id)!.input)
    expect(planInputs.every((i) => i.shotCount === undefined && i.addShots === undefined)).toBe(true)
    // The references are on boards, linked into the storyboard.
    expect(refs(s)).toContain('maeve_front')
    expect(producerView(s.doc.get(), s.run()!).rows.map((r) => r.key)).toEqual(['plan', 'cast', 'frames', 'check'])
  })

  it('the video step after it: makes only what is missing (nothing), then every clip on the Producer\'s model, then the ad, and stops', async () => {
    const s = await setup()
    const sb = mainStoryboard(s.doc.get())!.id
    openStep(s.deps, 'storyboard', sb)
    await goProducer(s.deps)
    await s.settle()
    closeProducer(s.deps)
    const madeBefore = refs(s)
    const frameJobs = jobsList(s.doc.get()).filter((j) => j.op === 'frame').length
    s.stages.length = 0
    openStep(s.deps, 'video', s.videoId)
    expect(stepCounts(s.doc.get(), s.run()!)).toMatchObject({ clips: shotsOf(s.doc.get()).filter((x) => x.kind !== 'end_card').length, references: 0, frames: 0 })
    await goProducer(s.deps)
    await s.settle(300)
    expect(s.stages).toEqual(['cast', 'views', 'frames', 'clips', 'done'])
    expect(refs(s)).toEqual(madeBefore)
    expect(jobsList(s.doc.get()).filter((j) => j.op === 'frame').length).toBe(frameJobs)
    const clips = jobsList(s.doc.get()).filter((j) => j.op === 'clip')
    expect(clips.length).toBe(shotsOf(s.doc.get()).filter((x) => x.kind !== 'end_card').length)
    // Claude picks each clip's model: no pick is sent (Auto), and the update was not steered.
    expect(clips.every((j) => !sent(s, j.id)?.modelChoice)).toBe(true)
    expect(s.ui.get().following).toBeUndefined()
  })

  it('Make it for me goes on to the film by default, and stops at the frames when that is ticked', async () => {
    const a = await setup()
    openProducer(a.deps, a.videoId, { steps: true })
    expect(a.run()).toMatchObject({ step: 'film', stopAt: 'film' })
    setStopAt(a.deps, 'frames')
    expect(a.run()?.stopAt).toBe('frames')
    await goProducer(a.deps)
    await a.settle()
    expect(a.stages).toEqual(['script', 'plan', 'cast', 'replan', 'views', 'frames', 'done'])
    expect(a.ops()).not.toContain('clip')
    const b = await setup()
    openProducer(b.deps, b.videoId, { steps: true })
    await goProducer(b.deps)
    await b.settle(300)
    expect(b.stages).toEqual(['script', 'plan', 'cast', 'replan', 'views', 'frames', 'clips', 'done'])
    expect(b.ops()).toContain('clip')
  })

  it('Ask me at each clip: the clips stage waits in the update box for each clip, and Stop ends it after the clip made now', async () => {
    const s = await setup()
    const sb = mainStoryboard(s.doc.get())!.id
    openStep(s.deps, 'storyboard', sb)
    await goProducer(s.deps)
    await s.settle()
    closeProducer(s.deps)
    openStep(s.deps, 'video', s.videoId)
    setStopAt(s.deps, 'film', true)
    await goProducer(s.deps)
    for (let i = 0; i < 20 && !s.ui.get().following?.awaiting; i++) await s.land()
    expect(s.run()?.stage).toBe('clips')
    expect(s.ui.get().following).toMatchObject({ steer: true })
    expect(s.ui.get().following?.awaiting?.kind).toBe('clip')
    await stopProducer(s.deps)
    await s.settle()
    expect(s.run()?.stopped).toBeDefined()
    expect(s.ui.get().following).toBeUndefined()
    expect(jobsList(s.doc.get()).filter((j) => j.op === 'clip')).toHaveLength(0)
  })
})

// ── The owner's answers (2026-12-12, features/pt-step-controls.clan) ──

describe('the video step makes the view a shot\'s camera needs of an existing reference', () => {
  it('reads the angle a shot asks for from its words', () => {
    expect(viewShotNeeds({ action: '@tom walks past the window' })).toBe('side')
    expect(viewShotNeeds({ action: '@maeve, seen from behind, looks out to sea' })).toBe('back')
    expect(viewShotNeeds({ action: 'A three-quarter shot of @tom smiling' })).toBe('three-quarter')
    expect(viewShotNeeds({ action: '@tom smiles at the camera' })).toBeUndefined()
  })

  it('counts it before Go, makes it from the front in the character\'s row, checks it, then films', async () => {
    const s = await setup()
    const sb = mainStoryboard(s.doc.get())!.id
    openStep(s.deps, 'storyboard', sb)
    await goProducer(s.deps)
    await s.settle()
    closeProducer(s.deps)
    expect(refs(s)).toContain('tom_front')
    expect(refs(s)).not.toContain('tom_side')
    // A shot now shows Tom crossing the frame: the camera needs his side view, which nobody made.
    const shot = shotsOf(s.doc.get()).find((x) => x.kind !== 'end_card')!
    await updateDoc(s.doc, (d) => { d.shots[shot.id].action = '@tom walks past the window and waves.' }, 'words')
    expect(cameraViews(s.doc.get(), { items: [] }, sb).map((i) => i.id)).toEqual(['ref:tom:side'])
    openStep(s.deps, 'video', s.videoId)
    expect(stepCounts(s.doc.get(), s.run()!).references).toBe(1)
    await goProducer(s.deps)
    await s.settle(300)
    expect(refs(s)).toContain('tom_side')
    // Placed beside Tom's front (his row), and checked like the run's own.
    expect(s.placed.some((p) => p.kind === 'views' && p.key === 'tom')).toBe(true)
    const it = s.run()!.items.find((i) => i.id === 'ref:tom:side')!
    expect(it.tries.some((t) => !!t.check)).toBe(true)
  })

  it('the storyboard step makes no such view: only the video step, or Make it for me to the film', async () => {
    const s = await setup()
    const sb = mainStoryboard(s.doc.get())!.id
    openStep(s.deps, 'storyboard', sb)
    expect(stagesOf(s.run()!)).not.toContain('clips')
    await stopProducer(s.deps)
  })
})

describe('Make clips with Producer decides off films a shot with no frame from its words', () => {
  it('plans every unmade clip, a shot with no frame only from its words, and sends it so', async () => {
    const s = await setup()
    await updateDoc(s.doc, (d) => { addShots(d, [{ kind: 'shot', duration_s: 5, camera: { size: 'medium' }, action: 'Maeve pours the tea.', refs: [] }, { kind: 'shot', duration_s: 5, camera: { size: 'wide' }, action: 'The harbour at dawn.', refs: [] }]) })
    expect(planFor(s.doc.get(), { kind: 'unmade' }).clips).toEqual([])
    expect(planFor(s.doc.get(), { kind: 'unmade', words: true }).clips).toHaveLength(2)
    await startFollow(s.deps, undefined, { scope: { kind: 'unmade', words: true } })
    expect(s.ui.get().following?.fromWords).toBe(true)
    await s.land()
    const clip = jobsList(s.doc.get()).find((j) => j.op === 'clip')!
    expect(sent(s, clip.id)?.input.image).toBeUndefined()
  })
})

// ── storyboard frames that follow on (features/pt-storyboard-continuity.clan; flags.storyboardContinuity) ──

/** The plan as the director with the flag says it: staging for each shot, shot 3 continuing from shot 2, and the plan
 *  again saying shot 1 needs Maeve's back view and Tom's (Tom is in one shot, so only the plan gives him one). */
const staged: MockOptions['shotList'] = (shots, req) => shots.map((p, i) => ({
  ...p,
  staging: i === 1 ? 'Maeve at the window, the harbour behind her; the quay is busy with fishermen.' : `Shot ${i + 1}: Maeve and Tom as the words say.`,
  ...(i === 2 ? { continues_from: 2 } : {}),
  ...(i === 0 && /Name the references/.test(req.input.text ?? '') ? { needs_views: ['maeve_back', 'tom_back'] } : {}),
}))

describe('castOnly and frameExpect with staging', () => {
  it('a staging with unnamed people lets them in, the named once each; otherwise the line is as it was', () => {
    expect(castOnly(['Maeve'], 'The quay is busy with fishermen mending nets.')).toBe('Maeve is in the picture, each once: no double or lookalike. Everyone else is an unnamed background person the staging puts there, none of them in focus.')
    expect(castOnly(['Maeve', 'Tom'], 'The pub is packed with fans.')).toMatch(/^Maeve and Tom are in the picture, each once/)
    expect(castOnly([], 'The bar fills with fans in green jerseys.')).toBe('No named character is in the picture. The people the staging puts there are unnamed background people, none of them in focus.')
    // Only the named in the staging: as it was.
    expect(castOnly(['Maeve'], 'Maeve alone at the window; her coat on the stool.')).toBe(castOnly(['Maeve']))
    expect(castOnly(['Nora'], undefined)).toBe('Only Nora is in the picture. Nobody else, not even partly: no other hand, arm, back or figure, even at the edge.')
  })

  it('a frame is checked against its staging with the flag; without it, as before', async () => {
    const s = await setup()
    await s.go()
    await s.settle()
    const d = structuredClone(s.doc.get())
    const sb = s.run()!.storyboardId!
    const shot = shotsOf(d, sb)[1]
    d.shots[shot.id].staging = 'The quay is busy with fishermen.'
    const on = frameExpect(d, sb, d.shots[shot.id], true)
    expect(on).toContain('Staging: The quay is busy with fishermen.')
    expect(on).toMatch(/unnamed background person/)
    const off = frameExpect(d, sb, d.shots[shot.id])
    expect(off).not.toContain('Staging')
    expect(off).toBe(frameExpect(s.doc.get(), sb, shotsOf(s.doc.get(), sb)[1]))
  })
})

describe('Make it for me with the storyboard following on', () => {
  it('makes the views as before plus the ones the plan names, draws a continuing shot after its shot, checks each frame against its staging and the frame before, then the storyboard', async () => {
    const s = await setup({ continuity: true, shotList: staged })
    await s.go()
    await s.settle()
    expect(s.run()!.stage).toBe('done')
    const d = s.doc.get()
    // Only Maeve's back view: no three-quarter or side made up front.
    expect(refs(s)).toEqual(['harbour_wide', 'maeve_back', 'maeve_front', 'maeve_side', 'maeve_three-quarter', 'tom_back', 'tom_front'])
    const sb = s.run()!.storyboardId!
    const shots = shotsOf(d, sb)
    expect(shots[2].continues_from).toBe(shots[1].id)
    const frames = s.run()!.items.filter((i) => i.kind === 'frame')
    const req = (i: number) => sent(s, frames.find((f) => f.shotId === shots[i].id)!.tries[0].job)!
    // Shot 3 waited for shot 2's frame: it went with it as the frame before, and was offered the frames before that.
    expect(req(2).input.previousFrame?.sha256).toBe(currentFrame(d, shots[1])!.asset)
    expect(req(2).input.shot?.staging).toBe('Shot 3: Maeve and Tom as the words say.')
    // The busy quay's fishermen may be there; Maeve once.
    expect(req(1).input.text).toMatch(/^Maeve is in the picture, each once/)
    // Each frame's check: its staging, and the frame it follows on from.
    const check = (i: number) => checkOfInput(sent(s, frames.find((f) => f.shotId === shots[i].id)!.tries[0].check!)!.input)!
    expect(check(0).before).toBeUndefined()
    expect(check(1)).toMatchObject({ staging: shots[1].staging, before: { sha256: currentFrame(d, shots[0])!.asset } })
    expect(check(2).before?.sha256).toBe(currentFrame(d, shots[1])!.asset)
    expect(check(1).expect).toContain(`Staging: ${shots[1].staging}`)
    // One storyboard check after the last frame: every frame in order, with what it should show and the script.
    const board = sent(s, s.run()!.boardCheck!.job)!
    expect(board.op).toBe('frame')
    const bc = storyboardCheckOfInput(board.input)!
    expect(bc.frames.map((f) => [f.n, f.picture.sha256])).toEqual(shots.filter((x) => x.kind !== 'end_card').map((x, i) => [i + 1, currentFrame(d, x)!.asset]))
    expect(bc.frames[1].expect).toContain('Staging: Maeve at the window')
    expect(s.run()!.boardCheck).toMatchObject({ verdict: 'pass', applied: true })
    for (const f of frames) expect(itemState(d, f)).toBe('passed')
  })

  it('redraws each frame the storyboard check names once with its words; still wrong after, it is flagged', async () => {
    const s = await setup({
      continuity: true, shotList: staged,
      storyboardCheck: () => ({ verdict: 'fix', problems: [{ n: 2, problem: 'A different room from frame 1.', fixWords: 'The same harbour window as frame 1.' }, { n: 3, problem: 'Tom is behind the bar.', fixWords: 'Tom stays on his boat.' }], by: 'claude' }),
      // The redrawn frame 3 is still wrong; frame 2 passes.
      check: (c) => (c.kind === 'frame' && c.previous?.problems[0] === 'Tom is behind the bar.' ? { verdict: 'fix', problems: ['Tom is still behind the bar.'], fixWords: 'Tom on his boat.', by: 'claude' } : undefined),
    })
    await s.go()
    await s.settle()
    expect(s.run()!.stage).toBe('done')
    const d = s.doc.get()
    const shots = shotsOf(d, s.run()!.storyboardId!)
    const item = (i: number) => s.run()!.items.find((f) => f.kind === 'frame' && f.shotId === shots[i].id)!
    // Frame 1 was not named: one try. Frames 2 and 3: made again once, for the storyboard check, with its words.
    expect(item(0).tries).toHaveLength(1)
    for (const i of [1, 2]) {
      expect(item(i).tries).toHaveLength(2)
      expect(item(i).tries[1].storyboard).toBe(true)
    }
    expect(sent(s, item(1).tries[1].job)!.input.text).toMatch(/keep it exactly as it is except: The same harbour window as frame 1\.$/)
    expect(itemState(d, item(1))).toBe('passed')
    // Still wrong after the one round: flagged for the person, never a third try.
    expect(itemState(d, item(2))).toBe('flagged')
    expect(producerView(d, s.run()!).flagged.map((i) => i.shotId)).toEqual([shots[2].id])
    // One storyboard check only.
    expect(jobsList(d).filter((j) => storyboardCheckOfInput(sent(s, j.id)?.input))).toHaveLength(1)
  })

  it('flag off: the same plan makes the views as before, no storyboard check, and the frames are told as before', async () => {
    const s = await setup({ shotList: staged })
    await s.go()
    await s.settle()
    expect(refs(s)).toEqual(['harbour_wide', 'maeve_back', 'maeve_front', 'maeve_side', 'maeve_three-quarter', 'tom_front'])
    expect(s.run()!.boardCheck).toBeUndefined()
    expect(jobsList(s.doc.get()).some((j) => storyboardCheckOfInput(sent(s, j.id)?.input))).toBe(false)
    const frames = s.run()!.items.filter((i) => i.kind === 'frame')
    for (const f of frames) {
      const input = sent(s, f.tries[0].job)!.input
      expect(input.shot?.staging).toBeUndefined()
      expect(input.text).not.toMatch(/each once/)
      const c = checkOfInput(sent(s, f.tries[0].check!)!.input)!
      expect([c.before, c.staging]).toEqual([undefined, undefined])
      expect(c.expect).not.toContain('Staging')
    }
  })
})

describe('the views the plan names (flags.storyboardContinuity)', () => {
  it('reads key_view names: a view of a front the run makes, or of a character there is; never one there is or one listed', async () => {
    const s = await setup()
    const sha = await putBlob(new Blob(['tom'], { type: 'image/png' }))
    const d = structuredClone(s.doc.get())
    addKey(d, 'tom')
    addRef(d, 'tom', 'front', sha)
    addRef(d, 'tom', 'side', sha)
    const run = { items: [{ id: 'ref:maeve:front', kind: 'reference', key: 'maeve', variant: 'front', role: 'character', of: 'Maeve', expect: '', tries: [] }, { id: 'ref:maeve:side', kind: 'reference', key: 'maeve', variant: 'side', view: 'side', role: 'character', expect: '', tries: [] }] } as Pick<ProducerRun, 'items'>
    const out = viewsNamed(d, run, ['maeve_back', 'maeve_side', 'tom_back', 'tom_side', 'nobody_back', 'maeve_front', 'maeve_back'])
    expect(out.map((i) => [i.id, i.of])).toEqual([['ref:maeve:back', 'Maeve'], ['ref:tom:back', 'tom']])
    expect(out[0]).toMatchObject({ kind: 'reference', key: 'maeve', variant: 'back', view: 'back', role: 'character', tries: [] })
  })

  it('before Go, a step counts the views as before, with the flag too (owner 2026-12-16: make the views anyways)', async () => {
    const s = await setup()
    const sb = mainStoryboard(s.doc.get())!.id
    await planOrJoin(s.deps, { storyboardId: sb })
    for (let i = 0; i < 3 && !shotsOf(s.doc.get(), sb).length; i++) await s.land()
    expect(shotsOf(s.doc.get(), sb).length).toBeGreaterThan(0)
    const run = openStep(s.deps, 'storyboard', sb)
    // Maeve is in two shots: her three views are counted.
    expect(stepCounts(s.doc.get(), run).views).toBe(3)
  })
})
