// An exact number of shots (features/pt-step-controls.clan, phase 1), on the real CLAN store and the mock relay: the
// count fits by the contracts' rule (examples/shot-fit.json, which the relay tests too); the plan sends shotCount and
// addShots only while the storyboard's Claude decides is off; a count that cannot fit, or that the person's own shots
// already pass, is refused before anything is sent; the plan lands exactly that many shots; a re-plan to fewer asks
// before a shot with frames goes.

import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { ClanDocumentStore, rankBetween } from '../../../clan-store/src'
import fitCases from '../../../contracts/examples/shot-fit.json'
import { SnapshotStore, systemUpdate, updateDoc } from '../doc/store'
import { initialUi, type UiState } from '../doc/ui'
import { newId } from '../lib/ulid'
import { countFits, countRefusal } from '../lib/shots'
import { mainStoryboard, openAsks, scriptOfStoryboard, shotsOf } from '../model/selectors'
import { ModelStore } from '../model/store'
import { MockRelay, mockShotList, type MockRenderer } from '../relay/mock'
import { RelayError } from '../relay/types'
import { claudeDecides, setClaudeDecides, setShotCount } from '../stages/storyboardEdits'
import { MAYA } from '../test/jobFixtures'
import { addFrame, SHA } from '../test/model'
import type { FrameDeps } from './frames'
import { planInput, planOrJoin } from './plan'
import { JobRunner } from './runner'
import { wireJobs } from './wire'

const here = dirname(fileURLToPath(import.meta.url))
const wasmPath = join(here, '..', '..', '..', 'clan-store', 'src', 'wasm', 'napkin_wasm_bg.wasm')
if (!existsSync(wasmPath)) throw new Error(`no ${wasmPath}: run \`npm run clan-store\` first`)
const wasm = new Uint8Array(readFileSync(wasmPath))

const flush = async () => { for (let i = 0; i < 30; i++) await new Promise<void>((r) => setImmediate(r)) }
const SCRIPT = 'Soft gold light spills over a calm sea and a white lighthouse.\nAn old kettle hums on the stove. Maeve pours two mugs of tea.\nBiscuit the dog trots to the window, tail going.\nMaeve settles into her chair with her mug and smiles.'

async function setup(targetS = 30) {
  let t = 1_000_000
  const renderer: MockRenderer = { async render() { return [{ blob: new Blob(['x'], { type: 'image/png' }), mime: 'image/png', w: 9, h: 16 }] } }
  const relay = new MockRelay({ renderer, now: () => t, delayMs: 2000, persistKey: null })
  const store = new ModelStore(new ClanDocumentStore({ wasm, persistence: null, person: MAYA }), { debounceMs: 5 })
  await store.create(MAYA, 'Kilbeg')
  const ui = new SnapshotStore<UiState>(initialUi())
  const runner = new JobRunner(relay, store, ui)
  const deps: FrameDeps = { relay, doc: store, ui, runner }
  wireJobs(deps)
  const sb = mainStoryboard(store.get())!
  await updateDoc(store, (d) => {
    const script = scriptOfStoryboard(d, sb.id)!
    script.target_s = targetS
    d.storyboards[sb.id].target_s = targetS
    const id = newId('scene')
    d.scenes[id] = { id, v: 1, field_v: {}, script_id: script.id, rank: rankBetween(null, null), heading: 'INT. COTTAGE - DAWN', text: SCRIPT }
  }, 'set')
  await store.flush()
  const land = async () => {
    t += 5000
    await runner.pollNow()
    await relay.settled()
    await runner.pollNow()
    await flush()
    await store.flush()
  }
  return { store, relay, deps, land, sb }
}

describe('which counts fit a length (common shotFit, contracts/examples/shot-fit.json)', () => {
  it.each(fitCases.cases)('$count shots in $targetS s', (c) => {
    const clip = 'clip' in c && c.clip ? c.clip : {}
    const got = countFits(c.count, c.targetS, clip)
    expect(got.ok).toBe(c.fits)
    if (!got.ok) {
      expect(got.why).toBe(c.why)
      expect(got.fixes).toEqual('fixes' in c ? c.fixes : {})
    } else {
      expect(got.warn?.kind).toBe('warn' in c ? c.warn : undefined)
    }
  })

  it('says a misfit with both fixes, in the relay\'s own words, and a warning with the clip model\'s lengths', () => {
    const bad = countFits(8, 6)
    expect(bad.ok).toBe(false)
    if (!bad.ok) {
      expect(bad.words).toBe('8 shots in 6 s is under a second each. A shot runs 1 to 10 s.')
      expect(countRefusal(bad)).toBe('8 shots in 6 s is under a second each: make it 8 s, or 6 shots.')
      expect(bad.tag).toBe("Can't fit")
    }
    const warn = countFits(8, 15, { label: 'Veo 3.1', shortestS: 4, longestS: 8 })
    expect(warn.ok && warn.warn).toEqual({ kind: 'short', tag: 'Under 4 s a shot',
      words: '8 shots in 15 s is 1.9 s each. Veo 3.1 makes clips of 4 s at least, so each clip is made 4 s long and cut to fit.' })
    const long = countFits(2, 18, { label: 'Veo 3.1', shortestS: 4, longestS: 8 })
    expect(long.ok && long.warn?.words).toBe('2 shots in 18 s is 9 s each. Veo 3.1 makes clips of 8 s at most, so a shot over 8 s holds its last frame.')
    expect(countFits(6, 30).words).toBe('6 shots in 30 s, 5 s each.')
  })
})

describe('the storyboard keeps the step\'s choices', () => {
  it('Producer decides is on unless stored false; Auto is no field; each is one write', async () => {
    const { store, sb } = await setup()
    expect(claudeDecides(store.get(), sb.id)).toBe(true)
    await updateDoc(store, (d) => setClaudeDecides(d, sb.id, false), 'off')
    expect(store.get().storyboards[sb.id].claude_decides).toBe(false)
    await updateDoc(store, (d) => setShotCount(d, sb.id, 6), 'six')
    expect(store.get().storyboards[sb.id].shot_count).toBe(6)
    await updateDoc(store, (d) => { setShotCount(d, sb.id, null); setClaudeDecides(d, sb.id, true) }, 'auto, on')
    await store.flush()
    expect('shot_count' in store.get().storyboards[sb.id]).toBe(false)
    expect('claude_decides' in store.get().storyboards[sb.id]).toBe(false)
  })
})

describe('the plan request', () => {
  it('on (the default) sends neither: The Producer decides how many and may add coverage, as before', async () => {
    const { store, relay, sb } = await setup()
    await updateDoc(store, (d) => setShotCount(d, sb.id, 6), 'six, but the Producer decides')
    const input = await planInput(relay, store.get(), undefined, sb.id)
    expect(input.shotCount).toBeUndefined()
    expect(input.addShots).toBeUndefined()
  })

  it('off sends addShots false, and the count when one is set', async () => {
    const { store, relay, sb } = await setup()
    await updateDoc(store, (d) => setClaudeDecides(d, sb.id, false), 'off')
    expect(await planInput(relay, store.get(), undefined, sb.id)).toMatchObject({ addShots: false, targetS: 30 })
    expect((await planInput(relay, store.get(), undefined, sb.id)).shotCount).toBeUndefined()
    await updateDoc(store, (d) => setShotCount(d, sb.id, 6), 'six')
    expect(await planInput(relay, store.get(), undefined, sb.id)).toMatchObject({ addShots: false, shotCount: 6 })
  })

  it('refuses a count that cannot fit the length before anything is sent', async () => {
    const { store, deps, relay, sb } = await setup(6)
    await updateDoc(store, (d) => { setClaudeDecides(d, sb.id, false); setShotCount(d, sb.id, 8) }, 'eight in six')
    const submit = vi.spyOn(relay, 'createJob')
    await expect(planOrJoin(deps, { storyboardId: sb.id })).rejects.toThrow('8 shots in 6 s is under a second each: make it 8 s, or 6 shots.')
    expect(submit).not.toHaveBeenCalled()
  })

  it('refuses a count the person\'s own shots already pass (a plan never removes them)', async () => {
    const { store, relay, sb } = await setup()
    await systemUpdate(store, (d) => {
      const ranks = [rankBetween(null, null)]
      for (let i = 1; i < 4; i++) ranks.push(rankBetween(ranks[i - 1], null))
      ranks.forEach((rank, i) => {
        const id = newId('shot')
        d.shots[id] = { id, v: 1, field_v: {}, storyboard_id: sb.id, rank, kind: 'shot', duration_s: 5, camera: { size: 'medium' }, status: 'planned', action: `Written ${i}`, last_writer: `human:${MAYA.id}` } as never
      })
    }, 'four written shots')
    await updateDoc(store, (d) => { setClaudeDecides(d, sb.id, false); setShotCount(d, sb.id, 3) }, 'three')
    await expect(planInput(relay, store.get(), undefined, sb.id)).rejects.toThrow('4 shots were written by a person, and a plan keeps them: set Shots to 4 or more, or to Auto.')
  })
})

describe('the plan lands exactly the count', () => {
  it.each([3, 6, 8])('Shots %i at 30 s', async (n) => {
    const { store, deps, land, sb } = await setup()
    await updateDoc(store, (d) => { setClaudeDecides(d, sb.id, false); setShotCount(d, sb.id, n) }, 'count')
    await planOrJoin(deps, { storyboardId: sb.id })
    await land()
    await vi.waitFor(() => expect(shotsOf(store.get(), sb.id)).toHaveLength(n), { timeout: 4000, interval: 10 })
    expect(shotsOf(store.get(), sb.id).reduce((a, s) => a + s.duration_s, 0)).toBe(30)
  })

  it('a re-plan to fewer shots asks before a shot with frames goes (Keep / Remove)', async () => {
    const { store, deps, land, sb } = await setup()
    await updateDoc(store, (d) => { setClaudeDecides(d, sb.id, false); setShotCount(d, sb.id, 8) }, 'eight')
    await planOrJoin(deps, { storyboardId: sb.id })
    await land()
    await vi.waitFor(() => expect(shotsOf(store.get(), sb.id)).toHaveLength(8), { timeout: 4000, interval: 10 })
    await systemUpdate(store, (d) => { shotsOf(d, sb.id).forEach((s, i) => addFrame(d, d.shots[s.id], SHA(String(i + 1)), { pick: true })) }, 'frames')
    await updateDoc(store, (d) => setShotCount(d, sb.id, 4), 'four')
    await planOrJoin(deps, { storyboardId: sb.id })
    await land()
    await vi.waitFor(() => expect(openAsks(store.get()).length).toBe(4), { timeout: 4000, interval: 10 })
    expect(shotsOf(store.get(), sb.id)).toHaveLength(8)                  // nothing with frames goes unasked
  })
})

describe('the mock relay plans as the relay does', () => {
  it('to the count, and refuses one that cannot fit', async () => {
    expect(mockShotList(SCRIPT, 30, [], [], 6)).toHaveLength(6)
    expect(mockShotList(SCRIPT, 30, [], [], 2)).toHaveLength(2)
    const relay = new MockRelay({ renderer: { async render() { return [] } }, now: () => 1, persistKey: null })
    const req = { contractVersion: '3', jobId: newId('job'), op: 'shot_list', projectId: 'proj_x', nonce: 'n_x', purpose: 'shot list', parentIds: [], input: { script: SCRIPT, targetS: 6, shotCount: 8 } }
    await expect(relay.createJob(req as never)).rejects.toBeInstanceOf(RelayError)
  })
})
