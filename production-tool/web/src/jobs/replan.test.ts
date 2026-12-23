// Re-planning is a merge keyed by shot id (features/contract-v3.clan): on the real .clan engine, a re-plan
// with new words keeps the shots whose words are still there (ids, frames, picks, status), adds the new
// ones after, marks a changed shot's frame 'Script changed', asks before removing a left-out shot that
// has frames, and is one undo step.

import { describe, expect, it } from 'vitest'
import type { Job, ProductionDocument } from '../contracts/types'
import { deleteFrom, removeShot } from '../doc/remove'
import { systemUpdate, updateDoc } from '../doc/store'
import { currentFrame, framesOf, openAsks, scriptText, shotsOf, staleList } from '../model/selectors'
import type { ModelStore } from '../model/store'
import { mockShotList } from '../relay/mock'
import { answerShotAsk } from '../stages/storyboardEdits'
import { addFrame, job, MAYA, modelStore, scriptWords, SHA } from '../test/model'
import { applyShotList, askedShot, followOn, landShotList, SCRIPT_CHANGED, SHOT_STAGING_MAX } from './plan'
import { addScene, snapshotDoc } from '../test/jobFixtures'
import { loadJson } from '../test/schemas'
import { jobShot } from './select'

const me = `human:${MAYA.id}`

/** Dex plans (or re-plans) the main storyboard from the words there now, as the mock relay would. */
async function plan(s: ModelStore, edit?: (shots: ReturnType<typeof mockShotList>) => ReturnType<typeof mockShotList>) {
  const d = s.get()
  const sent = shotsOf(d).map((x) => jobShot(d, x, false))
  let shots = mockShotList(scriptText(d), 15, [], sent)
  if (edit) shots = edit(shots)
  const j = job(d, 'shot_list', [], null, { crew: 'dex' })
  await systemUpdate(s, (x) => { x.jobs[j.id] = j }, 'sync')
  await landShotList(s, { jobId: j.id, shots } as unknown as Job)
  await s.flush()
  return s.get()
}

async function planned(): Promise<{ s: ModelStore; d: ProductionDocument }> {
  const s = modelStore()
  await s.create(MAYA, 'Soup')
  await updateDoc(s, (d) => scriptWords(d, 'Maya walks into a sunny kitchen and smiles. She tastes the soup and nods.'), 'edit')
  await plan(s)
  // Frames for every shot, picked; the storyboard locked.
  await systemUpdate(s, (d) => {
    shotsOf(d).forEach((shot, i) => addFrame(d, d.shots[shot.id], SHA(String(i + 1)), { pick: true }))
    for (const shot of shotsOf(d)) d.shots[shot.id].status = 'locked'
  }, 'sync')
  await s.flush()
  return { s, d: s.get() }
}

describe('a re-plan', () => {
  it('keeps a surviving shot\'s id, frames, pick and status, and adds the new words after, as one undo step', async () => {
    const { s, d: before } = await planned()
    const was = shotsOf(before)
    expect(was.map((x) => x.action)).toEqual(['Maya walks into a sunny kitchen and smiles.', 'She tastes the soup and nods.'])
    await updateDoc(s, (d) => scriptWords(d, 'She waves goodbye at the door.'), 'edit')
    const d = await plan(s)
    const now = shotsOf(d)
    expect(now.slice(0, 2).map((x) => x.id)).toEqual(was.map((x) => x.id))
    expect(now[2].action).toBe('She waves goodbye at the door.')
    for (const x of was) {
      expect(framesOf(d, x.id)).toHaveLength(1)
      expect(currentFrame(d, x.id)?.id).toBe(x.pick!.current)
      expect(d.shots[x.id].status).toBe('locked')
    }
    expect(openAsks(d)).toEqual([])
    // Words and framing unchanged: no frame is out of date (only the clips, which there are none of yet).
    expect(staleList(d).filter((m) => m.target.kind === 'frame')).toEqual([])
    // One undo takes the whole re-plan back: the new shot goes, the words return to the script.
    expect(s.undoLabels().undo).toMatch(/^plan /)
    await s.undo()
    await s.flush()
    const back = s.get()
    expect(shotsOf(back).map((x) => x.id)).toEqual(was.map((x) => x.id))
    expect(scriptText(back)).toContain('She waves goodbye at the door.')
    for (const x of was) expect(currentFrame(back, x.id)?.id).toBe(x.pick!.current)
  })

  it('marks a changed shot\'s frame "Script changed"', async () => {
    const { s, d: before } = await planned()
    const [first] = shotsOf(before)
    const d = await plan(s, (shots) => shots.map((x) => (x.id === first.id ? { ...x, camera: { ...x.camera, size: 'close' } } : x)))
    const marks = staleList(d).filter((m) => m.target.kind === 'frame')
    expect(marks).toHaveLength(1)
    expect(marks[0]).toMatchObject({ target: { kind: 'frame', id: first.pick!.current }, caused_by: { kind: 'shot', id: first.id }, reason: SCRIPT_CHANGED })
  })

  it('asks before removing a left-out shot that has frames; Remove takes it out, Keep leaves it', async () => {
    const { s, d: before } = await planned()
    const [first, second] = shotsOf(before)
    const d = await plan(s, (shots) => shots.filter((x) => x.id !== second.id))
    expect(d.shots[second.id]).toBeDefined() // not deleted silently
    expect(framesOf(d, second.id)).toHaveLength(1)
    const [ask] = openAsks(d)
    expect(ask).toMatchObject({ crew: 'dex', node: { kind: 'storyboard' }, question: { kind: 'block', text: 'Shot 2 no longer has a scene. Keep it or remove it?' } })
    expect(ask.job_id).toBeUndefined()
    expect(ask.question.options.map((o) => o.label)).toEqual(['Keep', 'Remove'])
    expect(askedShot(ask)).toBe(second.id)
    // A second re-plan does not ask again.
    expect(openAsks(await plan(s, (shots) => shots.filter((x) => x.id !== second.id)))).toHaveLength(1)
    await deleteFrom(s, (x) => { answerShotAsk(x, ask.id, 'remove', me); return removeShot(x, second.id) })
    await s.flush()
    const after = s.get()
    expect(after.shots[second.id]).toBeUndefined()
    expect(after.asks[ask.id]).toMatchObject({ state: 'answered', answers: [{ option_id: 'remove', by: me }] })
    expect(after.shots[first.id]).toBeDefined()
  })

  it('a left-out shot with nothing made from it may go', async () => {
    const s = modelStore()
    await s.create(MAYA, 'Soup')
    await updateDoc(s, (d) => scriptWords(d, 'One thing. Another thing.'), 'edit')
    const first = shotsOf(await plan(s))
    const d = await plan(s, (shots) => shots.filter((x) => x.id !== first[1].id))
    expect(d.shots[first[1].id]).toBeUndefined()
    expect(openAsks(d)).toEqual([])
  })
})

// features/pt-storyboard-continuity.clan: a plan made with flags.storyboardContinuity says each shot's staging and which
// earlier shot it continues from (a number in the plan); the shots keep both, continues_from as that shot's id.
const staged = (shots: ReturnType<typeof mockShotList>) => shots.map((p, i) => ({ ...p, staging: `Staging ${i + 1}: Maya by the stove.`, ...(i ? { continues_from: i } : {}), needs_views: [] }))

describe('a plan with staging (flags.storyboardContinuity), as a draft', () => {
  const draft = () => {
    const d = snapshotDoc().get()
    addScene(d, 'Maya walks into a sunny kitchen and smiles. She tastes the soup and nods.')
    return d
  }
  const planOf = (d: ProductionDocument, edit?: (shots: ReturnType<typeof mockShotList>) => ReturnType<typeof mockShotList>) => {
    const sent = shotsOf(d).map((x) => jobShot(d, x, false))
    const shots = mockShotList(scriptText(d), 15, [], sent)
    applyShotList(d, { shots: edit ? edit(shots) : shots })
    return d
  }

  it('writes staging and continues_from (the earlier shot\'s id) on new shots; a re-plan updates or clears them', () => {
    const d = planOf(draft(), staged)
    const [a, b] = shotsOf(d)
    expect([a.staging, a.continues_from]).toEqual(['Staging 1: Maya by the stove.', undefined])
    expect([b.staging, b.continues_from]).toEqual(['Staging 2: Maya by the stove.', a.id])
    planOf(d, (shots) => shots.map((p, i) => ({ ...p, staging: i ? 'Close on the soup pot.' : 'Staging 1: Maya by the stove.' })))
    expect([d.shots[b.id].staging, d.shots[b.id].continues_from]).toEqual(['Close on the soup pot.', undefined])
  })

  it('a number that is not of an earlier shot is left out', () => {
    expect(followOn({ staging: ' x ', continues_from: 2 }, 1, ['shot_a', 'shot_b'])).toEqual({ staging: 'x' })
    expect(followOn({ staging: 'x', continues_from: 0 }, 1, ['shot_a', 'shot_b'])).toEqual({ staging: 'x' })
    expect(followOn({ staging: 'x', continues_from: 1 }, 1, ['shot_a', 'shot_b'])).toEqual({ staging: 'x', continues_from: 'shot_a' })
    expect(followOn({ staging: 'x'.repeat(700) }, 0, [])?.staging).toHaveLength(SHOT_STAGING_MAX)
  })

  it('flag off: a plan without staging writes neither, and leaves what a shot has as it is', () => {
    const d = planOf(draft())
    expect(shotsOf(d).some((x) => 'staging' in x || 'continues_from' in x)).toBe(false)
    const was = planOf(draft(), staged)
    const b = shotsOf(was)[1]
    planOf(was)
    expect([was.shots[b.id].staging, was.shots[b.id].continues_from]).toEqual([b.staging, b.continues_from])
  })
})

// On the real .clan engine: runs once the document schema has shot.staging (the contracts half of the feature).
const STAGING_IN_SCHEMA = !!(loadJson<{ $defs: { shot: { properties: Record<string, unknown> } } }>('document.schema.json').$defs.shot.properties.staging)

describe.runIf(STAGING_IN_SCHEMA)('a plan with staging (flags.storyboardContinuity), on the .clan engine', () => {
  it('writes staging and continues_from on new shots, and a re-plan updates or clears them, in the plan\'s undo step', async () => {
    const s = modelStore()
    await s.create(MAYA, 'Soup')
    await updateDoc(s, (d) => scriptWords(d, 'Maya walks into a sunny kitchen and smiles. She tastes the soup and nods.'), 'edit')
    const d = await plan(s, staged)
    const [a, b] = shotsOf(d)
    expect([b.staging, b.continues_from]).toEqual(['Staging 2: Maya by the stove.', a.id])
    const again = await plan(s, (shots) => shots.map((p, i) => ({ ...p, staging: i ? 'Close on the soup pot.' : 'Staging 1: Maya by the stove.' })))
    expect([again.shots[b.id].staging, again.shots[b.id].continues_from]).toEqual(['Close on the soup pot.', undefined])
    const off = await plan(s)
    expect([off.shots[b.id].staging, off.shots[b.id].continues_from]).toEqual(['Close on the soup pot.', undefined])
  })
})
