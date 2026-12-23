// The continuity sheet (features/claude-layer.clan item 12): the shot list's same call returns one entry per person and
// place; it lands on the storyboard with the plan (one undo step), and frames and clips read it as Look and Light lines,
// ahead of the looks read from the script. Clip "change feel" sends the shot too (item 6).

import { describe, expect, it, vi } from 'vitest'
import type { Continuity, Job, ProductionDocument } from '../contracts/types'
import { loadJson } from '../test/schemas'
import { snapshotDoc } from '../test/jobFixtures'
import { updateDoc } from '../doc/store'
import { mainStoryboard } from '../model/selectors'
import { changeFeel, makeClip, makeTake } from './clips'
import { lookLines, lookShot } from './looks'
import { applyShotList, landShotList } from './plan'
import { jobShot } from './select'
import { lookSendRow } from '../ui/sendRows'

vi.mock('./assets', () => ({ assetRef: async (_relay: unknown, sha: string) => ({ sha256: sha, url: `https://cdn.test/${sha}`, mime: 'image/png' }) }))

const ex = loadJson<ProductionDocument>('examples/document.ad.json')
const SHOT = 'shot_01K7A000000000000000000015'
const SHOT2 = 'shot_01K7A000000000000000000016'
const TAKE = 'gen_01K7A000000000000000000024'
const SHEET: Continuity = {
  people: [{ name: 'Leo', look: 'a man in his forties with a short grey beard', wardrobe: 'a red knitted beanie', props: 'a bike lock' }, { name: 'Ana', look: 'a woman in her twenties' }],
  places: [{ name: 'Harbour', look: 'grey stone quay', light: 'cold dawn light from the left' }],
}

function doc(sheet: Continuity | null = SHEET): ProductionDocument {
  const d = structuredClone(ex)
  d.frames = {}
  d.refs = {}
  d.links = {}
  const sb = d.shots[SHOT].storyboard_id
  if (sheet) d.storyboards[sb] = { ...d.storyboards[sb], continuity: sheet }
  d.shots[SHOT] = { ...d.shots[SHOT], action: 'Leo, a much younger man, unlocks his bike on the harbour.', direction: undefined, refs: [] }
  return d
}

function deps(d: ProductionDocument) {
  const submit = vi.fn(async () => 'job_1')
  return { submit, deps: { relay: {} as never, doc: { get: () => d } as never, ui: { get: () => ({ jobs: {} }) } as never, runner: { submit } as never } }
}

describe('Look and Light lines from the sheet', () => {
  it('the sheet beats the script: Leo gets the sheet\'s look, wardrobe and props, and the place its light', () => {
    const d = doc()
    const js = lookShot(d, d.shots[SHOT].storyboard_id, d.shots[SHOT], jobShot(d, d.shots[SHOT], false))
    // The age in years too (live round 4: a decade word alone came back twenty years younger).
    expect(js.direction).toContain('Look: Leo, a man in his forties with a short grey beard (40 to 49 years old); wears a red knitted beanie; carries a bike lock.')
    expect(js.direction).toContain('Light: cold dawn light from the left.')
    expect(js.direction).not.toContain('a much younger man')
    expect(js.direction).not.toContain('Ana')
  })

  it('the place\'s look goes too, and a role in the shot finds its sheet person (UAT 2026-12-12, #85)', () => {
    const d = doc({
      people: [{ name: 'Raj Patel', look: 'the shopkeeper, a man in his fifties with a neat grey beard', wardrobe: 'a navy cardigan' }, { name: 'Ana', look: 'a customer in her twenties' }],
      places: [{ name: 'Corner shop', look: 'a cramped corner shop, shelves to the ceiling, a worn wooden counter', light: 'warm tungsten light' }],
    })
    d.shots[SHOT] = { ...d.shots[SHOT], action: 'The shopkeeper counts the till before opening the shop.', scene_id: undefined }
    const lines = lookLines(d, d.shots[SHOT].storyboard_id, d.shots[SHOT])
    expect(lines).toContain('Look: Raj Patel, the shopkeeper, a man in his fifties with a neat grey beard (50 to 59 years old); wears a navy cardigan.')
    expect(lines).toContain('Place: Corner shop, a cramped corner shop, shelves to the ceiling, a worn wooden counter.')
    expect(lines).toContain('Light: warm tungsten light.')
    expect(lines.join(' ')).not.toContain('Ana')
    // What lookShot adds is what lookLines says (the storyboard's send list shows it).
    const js = lookShot(d, d.shots[SHOT].storyboard_id, d.shots[SHOT], jobShot(d, d.shots[SHOT], false))
    for (const l of lines) expect(js.direction).toContain(l)
    // The storyboard's "What the Camera agent will send" lists them.
    expect(lookSendRow(d, d.shots[SHOT].storyboard_id, d.shots[SHOT])).toMatchObject({ key: 'looks', detail: lines.join(' ') })
    expect(lookSendRow(d, d.shots[SHOT].storyboard_id, undefined)).toBeUndefined()
  })

  it('with no sheet, the script\'s look is the fallback', () => {
    const d = doc(null)
    const js = lookShot(d, d.shots[SHOT].storyboard_id, d.shots[SHOT], jobShot(d, d.shots[SHOT], false))
    expect(js.direction).toContain('Look: Leo, a much younger man.')
    expect(js.direction ?? '').not.toContain('Light:')
  })

  it('a clip carries the Look line, and so does each shot of a take', async () => {
    const d = doc()
    const { submit, deps: dd } = deps(d)
    await makeClip(dd, SHOT, { fromWords: true })
    const input = (submit.mock.calls[0] as unknown[])[1] as { shot: { direction?: string } }
    expect(input.shot.direction).toContain('Look: Leo, a man in his forties')

    const sb = d.shots[SHOT].storyboard_id
    d.shots[SHOT2] = { ...d.shots[SHOT2], storyboard_id: sb, action: 'Ana waves from the harbour.', refs: [] }
    const video = Object.keys(d.videos)[0]
    d.videos[video].runs = { run_1: { id: 'run_1', shot_ids: [SHOT, SHOT2], mode: 'take_refs', state: 'planned' } } as never
    submit.mockClear()
    // The run's state is written through the store afterwards, which this stub has not got: the request is what counts.
    await makeTake({ ...dd, ui: { get: () => ({ jobs: {}, declinedAdds: {} }) } as never }, video, 'run_1').catch(() => undefined)
    const take = (submit.mock.calls[0] as unknown[])[1] as { shots: { direction?: string }[] }
    expect(take.shots[0].direction).toContain('Look: Leo')
    expect(take.shots[1].direction).toContain('Look: Ana, a woman in her twenties (20 to 29 years old).')
  })

  it('Change the feel sends the shot, with its lines, so Dex keeps what it is for', async () => {
    const d = doc()
    const { submit, deps: dd } = deps(d)
    await changeFeel(dd, SHOT, d.generations[TAKE], 'make it dusk', {})
    const input = (submit.mock.calls[0] as unknown[])[1] as { shot?: { id: string; action?: string; direction?: string } }
    expect(input.shot?.id).toBe(SHOT)
    expect(input.shot?.direction).toContain('Look: Leo')
  })
})

describe('the sheet lands with the plan', () => {
  const job = (continuity?: Continuity) => ({
    jobId: 'job_01K7A0000000000000000000CS', op: 'shot_list', state: 'completed',
    shots: [{ kind: 'shot', duration_s: 4, camera: { size: 'wide', movement: 'static' }, action: 'Leo cycles to the harbour.', refs: [] }],
    ...(continuity ? { continuity } : {}),
  }) as unknown as Job

  it('on a draft: the storyboard keeps the sheet and the job it came from', () => {
    const d = snapshotDoc().get()
    applyShotList(d, job(SHEET), { jobId: 'job_01K7A0000000000000000000CS' })
    const sb = mainStoryboard(d)!
    expect(sb.continuity).toEqual(SHEET)
    expect(sb.continuity_job).toBe('job_01K7A0000000000000000000CS')
  })

  it('on the snapshot store, in the same step as the shots', async () => {
    const store = snapshotDoc()
    await updateDoc(store, () => {}, 'start')
    await landShotList(store, job(SHEET))
    const sb = mainStoryboard(store.get())!
    expect(sb.continuity).toEqual(SHEET)
    expect(Object.values(store.get().shots).length).toBe(1)
  })

  it('a plan with no sheet leaves the storyboard as it was', () => {
    const d = snapshotDoc().get()
    applyShotList(d, job(), { jobId: 'job_01K7A0000000000000000000CS' })
    expect(mainStoryboard(d)!.continuity).toBeUndefined()
  })
})
