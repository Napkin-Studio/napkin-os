// A Set's views on the storyboard (UAT 2026-12-21). The live run: a Set's six views went to the Storyboard as layout
// pictures set_shot-1..6, with five pictures linked into the Set (textures, the arrival, a demo zone).
//   R50  each view goes with its shot's name, note and the set items in frame, so the Director pairs views by content;
//   R26b a set's pictures linked with the default role went as characters: they go as `style`;
//   R57  frame 4, laid out as @set_shot-6, took frame 1 (the arrival arch) as @anchor and @previous and drew the arch;
//   R56  the CMO's reference picture was asked for from a bare title, "A character reference picture of CMO.";
//   R49  "45-second walkthrough" was not read as the film's length;
//   R53  the run's report said "Nothing linked besides the film";
//   R54  the Camera agent's question waited, unseen, inside the frame's tile.
// And the live cause of "No people or animals in the picture" on every frame: inShot read @set_shot-2 as the shot's cast.
import { describe, expect, it } from 'vitest'
import type { ProductionDocument, Shot } from '../contracts/types'
import { updateDoc } from '../doc/store'
import type { ProducerRun } from '../doc/ui'
import { putBlob } from '../lib/blobs'
import { mainStoryboard, shotsOf } from '../model/selectors'
import { MockRelay } from '../relay/mock'
import { statedSeconds } from '../script/length'
import { setPictureRole, storyRole } from '../set/pictureRole'
import { itemsInFrame, viewAbout } from '../set/views/about'
import { newSet, type SetEntity } from '../set/model'
import { addRef, addShots, planned, snapshotDoc } from '../test/jobFixtures'
import { candidateInputs, jobCandidates } from './candidates'
import { frameInput, sameLayout, shotLayouts } from './frames'
import { inShot } from './looks'
import { filmInputs, personContext, personWords, producerDoing, producerProgress, producerWaiting, REAL_PERSON, usedYours } from './producer'

type Doc = ProductionDocument

const SHOTS = [
  'The CMO walks in under the banner arch, laid out as @set_shot-1.',
  'The CMO crosses the demo zone past the screens, laid out as @set_shot-2.',
  'The CMO books a table with a colleague at the hall exit, laid out as @set_shot-3.',
]

/** The live shape, small: a Set with three cameras and their views on the main storyboard, a texture linked into the Set
 *  with the default role, the CMO's front picture, and three shots each laid out from its own view. */
async function festival() {
  const doc = snapshotDoc()
  const shas = await Promise.all(['view 1', 'view 2', 'view 3', 'texture', 'cmo', 'frame 1', 'frame 2'].map((w) => putBlob(new Blob([w], { type: 'image/png' }))))
  const set: SetEntity = {
    ...newSet('Summer Lawn'),
    items: {
      arch: { rank: 'a0', kind: 'arch', label: 'Banner arch', at: [0, 40], h: 8 },
      screens: { rank: 'a1', kind: 'screen_wall', label: 'Demo screens', at: [30, 0], h: 4 },
      desk: { rank: 'a2', kind: 'desk', label: 'Booking desk', at: [-30, -40], h: 1.2 },
      exit: { rank: 'a3', kind: 'door', label: 'Hall exit', at: [-36, -46], h: 3 },
    },
    cameras: {
      'shot-1': { rank: 'a0', name: 'Arrival', pos: [0, 1.7, 70], look: [0, 4, 40], fov: 48, note: 'the guest walks in under the arch' },
      'shot-2': { rank: 'a1', name: 'Demo zone', pos: [10, 1.7, 0], look: [30, 2, 0], fov: 50 },
      'shot-3': { rank: 'a2', name: 'Hall exit', pos: [-20, 1.7, -20], look: [-30, 1.5, -40], fov: 50, note: 'booking by the door' },
      plan: { rank: 'a3', name: 'Plan', plan: true },
    },
  } as unknown as SetEntity
  await updateDoc(doc, (d) => {
    for (const sha of shas) d.assets[sha] = { sha256: sha, kind: 'image', mime: 'image/png', bytes: 6, origin: 'drawn' } as never
    const views = ['shot-1', 'shot-2', 'shot-3'].map((cam, i) => {
      const r = addRef(d, 'set', cam, shas[i], 'layout')
      r.label = `Summer Lawn · ${set.cameras![cam]!.name}`
      return [cam, { ref: r.id, at: '2026-12-21T10:00:00.000Z' }] as const
    })
    d.sets = { ...(d.sets ?? {}), [set.id]: { ...set, views: Object.fromEntries(views) } } as never
    const sb = mainStoryboard(d)!
    const link = 'link_01MAD0000000000000000SET1'
    d.links[link] = { id: link, v: 1, field_v: {}, from: { kind: 'set', id: set.id }, to: { kind: 'storyboard', id: sb.id }, role: 'made_for' } as never
    const texture = addRef(d, 'texture', 'grass', shas[3], 'character')
    const tl = 'link_01MAD0000000000000000SET2'
    d.links[tl] = { id: tl, v: 1, field_v: {}, from: { kind: 'ref', id: texture.id }, to: { kind: 'set', id: set.id }, role: 'input' } as never
    addRef(d, 'cmo', 'front', shas[4], 'character')
    d.storyboards[sb.id].continuity = { people: [{ name: 'CMO' }, { name: 'colleague' }] } as never
    addShots(d, SHOTS.map((a) => planned(a, 5)))
  })
  const relay = new MockRelay({ renderer: { async render() { return [] } }, persistKey: null })
  return { doc, relay, set, shas }
}

const refId = (d: Doc, variant: string) => Object.values(d.refs).find((r) => r.key === 'set' && r.variant === variant)!.id

describe('a Set view says what it shows (R50)', () => {
  it('its shot, height, note and the items in frame, nearest first; never the render', async () => {
    const { doc } = await festival()
    const d = doc.get()
    const exit = viewAbout(d, refId(d, 'shot-3'))!
    expect(exit).toMatch(/^Shot "Hall exit", eye level[^:]*: booking by the door\. In frame, nearest first: Booking desk, Hall exit\.$/)
    expect(exit).not.toMatch(/low-poly|render|grey/i)
    // Nearest first: the arch the guest walks under before the screens and the desk far behind it.
    expect(viewAbout(d, refId(d, 'shot-1'))).toContain('In frame, nearest first: Banner arch, Demo screens')
    // The demo zone's camera looks away from the arch.
    expect(viewAbout(d, refId(d, 'shot-2'))).toMatch(/In frame, nearest first: Demo screens\.$/)
    // Not a view: nothing.
    const cmo = Object.values(d.refs).find((r) => r.key === 'cmo')!
    expect(viewAbout(d, cmo.id)).toBeUndefined()
  })

  it('a top view names no items', async () => {
    const { set } = await festival()
    expect(itemsInFrame(set, 'plan')).toEqual([])
  })

  it('the plan job sends each view with its words, and the texture linked into the Set as style (R26b)', async () => {
    const { doc, relay } = await festival()
    const d = doc.get()
    const got = await candidateInputs(relay, d, jobCandidates(d, { kind: 'plan', keep: () => true }, 'shot_list'))
    const all = [...got.refs, ...got.offered]
    const view = all.find((r) => r.name === 'set_shot-3')!
    expect(view.role).toBe('layout')
    expect(view.about).toContain('Booking desk')
    const texture = all.find((r) => r.name === 'texture_grass')
    expect(texture?.role).toBe('style')
    expect(all.find((r) => r.name === 'cmo_front')?.role).toBe('character')
  })

  it('a set picture\'s role: its own when it means something on a set, else style', async () => {
    expect(setPictureRole('texture')).toBe('texture')
    expect(setPictureRole('character')).toBe('style')
    const { doc } = await festival()
    const d = doc.get()
    const cmo = Object.values(d.refs).find((r) => r.key === 'cmo')!
    expect(storyRole(d, cmo.id, 'character')).toBe('character')
  })
})

describe('a shot laid out as a Set view still shows its people (the live "No people" frames)', () => {
  it('@set_shot-1 is not the shot\'s cast: the CMO named in the words is in it', async () => {
    const { doc } = await festival()
    const d = doc.get()
    const [s1, , s3] = shotsOf(d)
    expect(inShot(d, s1, 'CMO')).toBe(true)
    expect(inShot(d, s3, 'colleague')).toBe(true)
    // A shot that @-names a person still decides by the @names.
    const named = { ...s1, action: '@cmo_front walks in, laid out as @set_shot-1.' } as Shot
    expect(inShot(d, named, 'CMO')).toBe(true)
    expect(inShot(d, { ...named, action: 'An empty lawn with @cmo_front far off.' } as Shot, 'colleague')).toBe(false)
  })
})

describe('a shot laid out from its own view takes no frame drawn from another (R57)', () => {
  it('its layouts, and whether two shots share one', async () => {
    const { doc } = await festival()
    const d = doc.get()
    const [s1, s2, s3] = shotsOf(d)
    expect([...shotLayouts(d, s3)]).toEqual([refId(d, 'shot-3')])
    expect(sameLayout(d, s3, s2)).toBe(false)
    expect(sameLayout(d, s1, s1)).toBe(true)
    // A shot with no layout of its own takes the continuity frames as before.
    expect(sameLayout(d, { ...s3, action: 'At the hall exit.', refs: [] } as Shot, s1)).toBe(true)
    // The view named in the shot's refs counts as one in its words.
    expect([...shotLayouts(d, { ...s3, action: 'At the hall exit.' } as Shot)]).toEqual(s3.refs?.includes(refId(d, 'shot-3')) ? [refId(d, 'shot-3')] : [])
  })

  it('frame 3 at the hall exit goes without frame 1 (@anchor) and frame 2 (@previous), and without shot 1\'s beat', async () => {
    const { doc, relay, shas } = await festival()
    await updateDoc(doc, (d) => {
      shotsOf(d).slice(0, 2).forEach((s, i) => {
        const id = `frame_01MAD00000000000000000FR${i}`
        d.frames[id] = { id, v: 1, field_v: {}, shot_id: s.id, asset: shas[5 + i], version: 1, crew: 'wren', kind: 'mock' } as never
        s.pick = { current: id }
      })
    })
    const f3 = await frameInput(relay, doc.get(), 2, undefined, true)
    expect(f3.anchorFrame).toBeUndefined()
    expect(f3.previousFrame).toBeUndefined()
    expect(f3.script ?? '').not.toContain('@anchor')
    expect(f3.refs?.some((r) => r.name === 'set_shot-3' && r.role === 'layout')).toBe(true)
    // Laid out from the same view, the frame before goes as before.
    await updateDoc(doc, (d) => { const s = shotsOf(d)[2]; s.action = 'The CMO lingers by the screens, laid out as @set_shot-2.' })
    const again = await frameInput(relay, doc.get(), 2, undefined, true)
    expect(again.previousFrame?.sha256).toBe(shas[6])
    expect(again.anchorFrame).toBeUndefined()
  })
})

describe('a person with no look is asked for as a real person in the film (R56)', () => {
  it('the shots, the brief\'s audience and tone, and never a toy', () => {
    const ctx = { shots: ['The CMO walks in under the banner arch, laid out as @set_shot-1.'], audience: 'Senior marketing leaders at an international festival of creativity. They have seen it all.', tone: 'Calm, assured, premium.' }
    const w = personWords({ name: 'CMO' }, 'cmo', ctx)
    expect(w.words).toContain('As the film shows them: The CMO walks in under the banner arch.')
    expect(w.words).not.toContain('set_shot')
    expect(w.words).toContain('The film is for: Senior marketing leaders at an international festival of creativity.')
    expect(w.words).toContain('Its tone: Calm, assured, premium.')
    expect(w.words).toContain(REAL_PERSON)
    expect(w.expect).toContain(REAL_PERSON)
    // A person with a look of their own is asked for as before.
    expect(personWords({ name: 'Tom', look: 'an old fisherman' }, 'tom', ctx).words).not.toContain(REAL_PERSON)
    expect(personContext({})).toBe(REAL_PERSON)
  })
})

describe('the length the words state (R49)', () => {
  it('a walkthrough, a fly-through or a reel is the film', () => {
    expect(statedSeconds('45-second walkthrough of one CMO at the festival')).toBe(45)
    expect(statedSeconds('a 30 second fly-through of the site')).toBe(30)
    expect(statedSeconds('a 20s sizzle reel')).toBe(20)
    expect(statedSeconds('She pauses 3 seconds at the arch.')).toBeNull()
  })
})

describe('the run says what of yours it used and when it waits on you (R53, R54)', () => {
  const run = (d: Doc, extra: Partial<ProducerRun> = {}) => ({
    id: 'r', videoId: '', step: 'storyboard', storyboardId: mainStoryboard(d)!.id, startedAt: '', stage: 'frames', made: { boards: {} }, reused: [], items: [], ...extra,
  }) as unknown as ProducerRun

  it('a storyboard step with no Film counts the storyboard\'s pictures and the Set\'s views', async () => {
    const { doc } = await festival()
    const d = doc.get()
    const f = filmInputs(d, '', mainStoryboard(d)!.id)
    expect(f.pictures).toContain('the Summer Lawn Set\'s 3 views')
    expect(f.pictures).toContain('@texture_grass')
    expect(usedYours(d, run(d))).not.toBe('Nothing linked besides the film')
    expect(usedYours(d, run(d))).toContain('the Summer Lawn Set\'s 3 views')
  })

  it('a frame whose job asks the person says so, in the box\'s words and on the card', async () => {
    const { doc } = await festival()
    const jobId = 'job_01MAD1TZD19F0V646RKK7QSPV0'
    await updateDoc(doc, (d) => {
      d.jobs[jobId] = { id: jobId, v: 1, field_v: {}, op: 'frame', state: 'needs_input', created_at: '2026-12-21T10:00:00.000Z' } as never
    })
    const d = doc.get()
    const [s1, s2] = shotsOf(d)
    const r = run(d, {
      items: [
        { id: 'frame:1', kind: 'frame', shotId: s1.id, tries: [] },
        { id: 'frame:2', kind: 'frame', shotId: s2.id, tries: [{ job: jobId }] },
      ],
    } as never)
    expect(producerWaiting(d, r)).toEqual({ jobId, about: 'frame 2', agent: 'Camera' })
    expect(producerDoing(d, r)).toBe('waiting for you: the Camera agent asks about frame 2')
    expect(producerProgress(d, r).words).toBe('Waiting for you: the Camera agent asks about frame 2. Answer in the Producer\'s box.')
  })
})
