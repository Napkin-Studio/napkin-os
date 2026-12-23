// What a job is sent (features/pt-claude-picks.clan, owner 2026-12-11): jobCandidates is the one rule. A bare @key asks
// for its front alone and offers its other views; what the words name by key_variant and what is linked straight into
// the shot is asked for; a board or a Film linked into the storyboard is offered, each with where it came from; past 14,
// up to OFFER_MAX; nothing offered with the switch off or once unticked; a remake keeps what Claude added last time.
// Built on our own invented material (Kilbeg Tea: Maeve, her dog Biscuit, Tom).

import { describe, expect, it, vi } from 'vitest'
import type { Job, Link, ProductionDocument } from '../contracts/types'
import { SnapshotDocumentStore } from '../doc/store'
import { loadJson } from '../test/schemas'
import { MAYA } from '../test/jobFixtures'
import { alwaysSend, candidateInputs, jobCandidates, keptForRemake, keptPicks, mayOffer, OFFER_MAX, REQUIRED_MAX, type Candidate } from './candidates'

vi.mock('./assets', () => ({ assetRef: async (_relay: unknown, sha: string) => ({ sha256: sha, url: `https://cdn.test/${sha}`, mime: 'image/png' }) }))

const ex = loadJson<ProductionDocument>('examples/document.ad.json')
const SB = 'storyboard_01K7A000000000000000000012'
const SHOT = 'shot_01K7A000000000000000000015'
const SHOT2 = 'shot_01K7A000000000000000000016'
const sha = (n: number) => `sha256:${n.toString(16).padStart(64, 'e')}`

/** Maeve's four views and Biscuit, Tom on a Cast board, a pier on a Locations board, both linked into the storyboard. */
function kilbeg(action = '@maeve walks down the pier.'): ProductionDocument {
  const d = structuredClone(ex)
  d.links = {}
  d.refs = {}
  d.keys = {}
  let n = 1
  const ref = (key: string, variant: string, role: 'character' | 'location' = 'character') => {
    const id = `ref_01K7A00000000000000000${String(n).padStart(4, '0')}`
    d.refs[id] = { id, v: 1, field_v: {}, key, variant, role, asset: sha(n++) }
    return id
  }
  for (const k of ['maeve', 'biscuit', 'tom']) d.keys[`key_${k}`] = { id: `key_${k}`, v: 1, field_v: {}, key: k, role: 'character' }
  for (const v of ['front', 'three-quarter', 'side', 'back']) ref('maeve', v)
  ref('biscuit', 'front')
  ref('tom', 'front')
  ref('tom', 'back')
  ref('pier', 'wide', 'location')
  d.boards = { board_cast: { id: 'board_cast', v: 1, field_v: {}, title: 'Cast', purpose: 'character', rank: 'a' }, board_places: { id: 'board_places', v: 1, field_v: {}, title: 'Locations', purpose: 'location', rank: 'b' } } as ProductionDocument['boards']
  link(d, { kind: 'board', id: 'board_cast' }, { kind: 'storyboard', id: SB }, 'input')
  link(d, { kind: 'board', id: 'board_places' }, { kind: 'storyboard', id: SB }, 'input')
  d.shots[SHOT] = { ...d.shots[SHOT], action, refs: [] }
  d.shots[SHOT2] = { ...d.shots[SHOT2], action: 'Close-up: @biscuit sits at Maeve\'s feet, tail thumping.', refs: [] }
  return d
}

function link(d: ProductionDocument, from: Link['from'], to: Link['to'], role: string) {
  const id = `link_01K7A0000000000000000${String(Object.keys(d.links).length).padStart(5, '0')}`
  d.links[id] = { id, v: 1, field_v: {}, from, to, role } as Link
}

const names = (cs: Candidate[]) => cs.map((c) => c.name ?? c.label)
const shotOf = (d: ProductionDocument, id = SHOT) => ({ kind: 'shot' as const, shot: d.shots[id] })

describe('jobCandidates: required and offered', () => {
  it('a bare @maeve asks for her front only; her views are offered as hers, the boards\' pictures as theirs', () => {
    const d = kilbeg()
    const c = jobCandidates(d, shotOf(d), 'frame')
    expect(c.required.map((x) => [x.name, x.from])).toEqual([['maeve_front', 'from its words']])
    expect(c.offered.filter((x) => x.from === 'view of @maeve').map((x) => x.name)).toEqual(['maeve_three-quarter', 'maeve_side', 'maeve_back'])
    expect(c.offered.find((x) => x.name === 'biscuit_front')?.from).toBe('on the linked Cast board')
    expect(c.offered.find((x) => x.name === 'pier_wide')?.from).toBe('on the linked Locations board')
    expect(names(c.offered)).not.toContain('maeve_front')
  })

  it('a key_variant the words name is asked for, and so is a picture linked straight into the shot', () => {
    const d = kilbeg('From behind, @maeve_back walks down the pier.')
    const pier = Object.values(d.refs).find((r) => r.key === 'pier')!
    link(d, { kind: 'ref', id: pier.id }, { kind: 'shot', id: SHOT }, 'location')
    const c = jobCandidates(d, shotOf(d), 'frame')
    expect(c.required.map((x) => [x.name, x.from])).toEqual([['maeve_back', 'from its words'], ['pier_wide', 'linked to the shot']])
    expect(names(c.offered)).not.toContain('pier_wide')
  })

  it('the person\'s words for this send are read the same way', () => {
    const d = kilbeg('The pier at dawn.')
    expect(names(jobCandidates(d, shotOf(d), 'frame', 'with @tom').required)).toEqual(['tom_front'])
  })

  it('a linked Film\'s chosen frames are offered past 14, up to OFFER_MAX, and the required stay at most 14', () => {
    const d = kilbeg()
    const film = 'video_01K7A0000000000000000000H1'
    const fsb = 'storyboard_01K7A0000000000000000000H2'
    d.videos[film] = { ...structuredClone(Object.values(d.videos)[0]), id: film, title: 'Harbour' }
    d.storyboards[fsb] = { id: fsb, v: 1, field_v: {}, title: 'Harbour', ratio: '16:9', target_s: 15, implicit: true, video_id: film }
    for (let i = 0; i < 45; i++) {
      const s = `shot_01K7A0000000000000000H${String(i).padStart(3, '0')}`
      const f = `frame_01K7A000000000000000H${String(i).padStart(3, '0')}`
      d.frames[f] = { id: f, v: 1, field_v: {}, shot_id: s, version: 1, kind: 'mock', asset: sha(500 + i), crew: 'wren' } as ProductionDocument['frames'][string]
      d.assets[sha(500 + i)] = { sha256: sha(500 + i), kind: 'image', mime: 'image/png', origin: 'generated', locations: [] } as unknown as ProductionDocument['assets'][string]
      d.shots[s] = { id: s, v: 1, field_v: {}, storyboard_id: fsb, rank: `a${String(i).padStart(3, '0')}`, kind: 'shot', duration_s: 3, camera: { size: 'wide' }, status: 'locked', pick: { current: f, alternates: [] } } as ProductionDocument['shots'][string]
    }
    link(d, { kind: 'video', id: film }, { kind: 'storyboard', id: SB }, 'input')
    const c = jobCandidates(d, shotOf(d), 'frame')
    expect(c.offered.length).toBe(OFFER_MAX)
    expect(c.offered.filter((x) => x.from.startsWith('Film · Harbour')).length).toBeGreaterThan(14)
    expect(c.required.length).toBeLessThanOrEqual(REQUIRED_MAX)
  })

  it('the storyboard\'s Producer decides off offers only a named key\'s own views; an unticked candidate is not offered', () => {
    const d = kilbeg()
    const on = jobCandidates(d, shotOf(d), 'frame').offered
    d.storyboards[shotOf(d).shot.storyboard_id].claude_decides = false
    expect(mayOffer(d, shotOf(d), 'frame')).toBe(false)
    const off = jobCandidates(d, shotOf(d), 'frame').offered
    expect(off.length).toBeGreaterThan(0)
    expect(off.every((x) => x.from.startsWith('view of @'))).toBe(true)
    expect(off.length).toBeLessThan(on.length)
    delete d.storyboards[shotOf(d).shot.storyboard_id].claude_decides
    const back = Object.values(d.refs).find((r) => r.key === 'maeve' && r.variant === 'back')!
    expect(names(jobCandidates(d, shotOf(d), 'frame', '', { ui: { declinedAdds: { [SHOT]: [back.id] } } }).offered)).not.toContain('maeve_back')
  })

  it('a close-up of the dog asks for Biscuit only: none of Maeve\'s pictures are asked for (the live Producer test, 2026-12-11)', () => {
    const d = kilbeg()
    const c = jobCandidates(d, shotOf(d, SHOT2), 'frame')
    expect(names(c.required)).toEqual(['biscuit_front'])
    expect(c.required.some((x) => x.name?.startsWith('maeve'))).toBe(false)
  })

  it('the job input: refs hold the required, offered each candidate with where it came from', async () => {
    const d = kilbeg()
    const got = await candidateInputs({} as never, d, jobCandidates(d, shotOf(d), 'frame'))
    expect(got.refs.map((r) => r.name)).toEqual(['maeve_front'])
    expect(got.offered[0]).toMatchObject({ name: 'maeve_three-quarter', role: 'character', from: 'view of @maeve' })
    expect(got.offered.every((r) => r.from.length > 0 && !('optional' in r))).toBe(true)
  })
})

// The Producer's own filter (feat/pt-producer: jobs/producer.ts shotRefFilter) is replaced by this rule: a shot of Nora
// asks for Nora alone, whatever else the run made; the other people's pictures are only offered, for Claude to leave out.
describe('the Producer\'s frames (moved from producer.test.ts shotRefFilter)', () => {
  it('a shot that @-names one person asks for that person only; the others made by the run are offered, never asked for', () => {
    const d = kilbeg('@maeve lifts the kettle.')
    const c = jobCandidates(d, shotOf(d), 'frame')
    expect(names(c.required)).toEqual(['maeve_front'])
    expect(names(c.offered)).toEqual(expect.arrayContaining(['tom_front', 'tom_back', 'biscuit_front']))
    const two = kilbeg('@tom and @biscuit on the pier.')
    expect(names(jobCandidates(two, shotOf(two), 'frame').required)).toEqual(['tom_front', 'biscuit_front'])
  })
})

describe('a remake keeps what the Producer added last time', () => {
  const frameJob = (d: ProductionDocument, back: string) => {
    d.jobs.job_frame = {
      id: 'job_frame', v: 1, field_v: {}, op: 'frame', crew: 'wren', state: 'completed', node: { kind: 'shot', id: SHOT },
      created_at: '2026-12-11T02:11:35Z', updated_at: '2026-12-11T02:12:00Z', input_hashes: [], parent_ids: [], outputs: [],
      director: { model: 'm', promptVersion: 'director.v21', rationale: 'r', output: {
        providerJob: { refs: [{ name: 'maeve_front', sha256: sha(1), role: 'character' }, { name: 'maeve_back', sha256: back, role: 'character' }] },
        added: [{ name: 'maeve_back', why: 'the shot is from behind' }], left: { count: 9 } } },
    } as unknown as Job as never
  }

  it('the take\'s additions go as required, "kept from last time", and can be unticked', () => {
    const d = kilbeg()
    const back = Object.values(d.refs).find((r) => r.key === 'maeve' && r.variant === 'back')!
    frameJob(d, back.asset!)
    expect(keptPicks(d, 'job_frame')).toEqual([back.asset])
    const kept = keptForRemake(d, SHOT, 'job_frame')
    const c = jobCandidates(d, shotOf(d), 'frame', '', { kept })
    expect(c.required.find((x) => x.name === 'maeve_back')).toMatchObject({ from: 'kept from last time', kept: true })
    expect(names(c.offered)).not.toContain('maeve_back')
    const unticked = jobCandidates(d, shotOf(d), 'frame', '', { kept, ui: { declinedAdds: { [SHOT]: [back.id] } } })
    expect(names(unticked.required)).toEqual(['maeve_front'])
  })

  it('a changed shot picks afresh', () => {
    const d = kilbeg()
    const back = Object.values(d.refs).find((r) => r.key === 'maeve' && r.variant === 'back')!
    frameJob(d, back.asset!)
    const frame = Object.values(d.frames).find((f) => f.shot_id === SHOT)
    if (!frame) return
    d.shots[SHOT].pick = { current: frame.id, alternates: [] }
    d.stale = { s1: { id: 's1', target: { kind: 'frame', id: frame.id }, reason: 'Shot 1\'s words changed' } } as never
    expect(keptForRemake(d, SHOT, 'job_frame')).toEqual([])
  })
})

describe('Always send', () => {
  it('links the picture into the shot under its own role: from then on it is asked for', async () => {
    const d = kilbeg()
    const store = new SnapshotDocumentStore(d, null, 0)
    void MAYA
    const back = Object.values(d.refs).find((r) => r.key === 'maeve' && r.variant === 'back')!
    await alwaysSend(store as never, SHOT, back.id)
    const now = store.get()
    expect(Object.values(now.links).some((l) => l.from.id === back.id && l.to.id === SHOT && l.role === 'character')).toBe(true)
    expect(jobCandidates(now, shotOf(now), 'frame').required.find((x) => x.name === 'maeve_back')?.from).toBe('linked to the shot')
  })
})

// features/pt-storyboard-continuity.clan (flags.storyboardContinuity, passed as earlierFrames): a frame is offered the
// storyboard's own earlier frames, in shot order, labelled, never its own.
describe('the storyboard\'s own frames', () => {
  const SHOT3 = 'shot_01K7A000000000000000000017'
  const frameOf = (d: ProductionDocument, id: string) => d.frames[d.shots[id].pick!.current]

  it('offers every earlier shot\'s current frame in shot order, labelled, never the shot\'s own', () => {
    const d = kilbeg()
    const c = jobCandidates(d, shotOf(d, SHOT3), 'frame', '', { earlierFrames: true })
    const frames = c.offered.filter((x) => x.role === 'composition')
    expect(frames.map((x) => [x.id, x.asset, x.from, x.label])).toEqual([
      [frameOf(d, SHOT).id, frameOf(d, SHOT).asset, 'this storyboard, shot 1\'s frame', 'this storyboard, shot 1\'s frame'],
      [frameOf(d, SHOT2).id, frameOf(d, SHOT2).asset, 'this storyboard, shot 2\'s frame', 'this storyboard, shot 2\'s frame'],
    ])
    // Shot 2 is offered shot 1's frame only: never its own, never a later one.
    const two = jobCandidates(d, shotOf(d, SHOT2), 'frame', '', { earlierFrames: true }).offered.filter((x) => x.role === 'composition')
    expect(two.map((x) => x.from)).toEqual(['this storyboard, shot 1\'s frame'])
    expect(two.some((x) => x.asset === frameOf(d, SHOT2).asset)).toBe(false)
    // Shot 1 has nothing before it.
    expect(jobCandidates(d, shotOf(d), 'frame', '', { earlierFrames: true }).offered.some((x) => x.from.startsWith('this storyboard'))).toBe(false)
  })

  it('they go as offered pictures, each with where it came from, within OFFER_MAX', async () => {
    const d = kilbeg()
    const c = jobCandidates(d, shotOf(d, SHOT3), 'frame', '', { earlierFrames: true })
    expect(c.offered.length).toBeLessThanOrEqual(OFFER_MAX)
    const wire = await candidateInputs({} as never, d, c)
    expect(wire.offered.filter((o) => o.role === 'composition').map((o) => [o.from, o.label])).toEqual([
      ['this storyboard, shot 1\'s frame', 'this storyboard, shot 1\'s frame'],
      ['this storyboard, shot 2\'s frame', 'this storyboard, shot 2\'s frame'],
    ])
    expect(wire.refs.some((r) => r.role === 'composition')).toBe(false)
  })

  it('with Claude decides off, none are offered (the frame before goes instead)', () => {
    const d = kilbeg()
    d.storyboards[SB].claude_decides = false
    expect(jobCandidates(d, shotOf(d, SHOT3), 'frame', '', { earlierFrames: true }).offered.some((x) => x.role === 'composition')).toBe(false)
  })

  it('flag off: what a frame is offered is as it was', () => {
    const d = kilbeg()
    const off = jobCandidates(d, shotOf(d, SHOT3), 'frame')
    expect(off.offered.some((x) => x.from.startsWith('this storyboard'))).toBe(false)
    expect(jobCandidates(d, shotOf(d, SHOT3), 'frame', '', { earlierFrames: false })).toEqual(off)
  })
})
