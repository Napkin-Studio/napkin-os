// Video and audio sent as themselves (features/pt-media-inputs.clan, part 2): which models take which kind beside a frame,
// the limits said before Make (WAN 3 15 s, a voice longer than the shot), the model that takes them all ("Use WAN 3"),
// a new link's window, the request's media with their windows, the Make tray's rows and note, and History's "Sent as itself".

import { describe, expect, it, vi } from 'vitest'
import type { Config, Link, ProductionDocument } from '../contracts/types'
import { snapshotDoc } from '../test/jobFixtures'
import { mainStoryboard, shotsOf } from '../model/selectors'
import { clipJobMedia, defaultWindow, mediaTaker, offersMotionStills, sendPlan, shotMedia, takes } from './mediaSend'
import { jobCandidates } from './candidates'
import { autoSend, boxMedia, mediaNote, mediaTrayRows } from '../rooms/boxMedia'
import { pickedFor, withoutPick, withPick } from '../rooms/joinCut'
import { withWindow } from '../canvas/nodes/nodes'
import { sentMedia } from '../ui/historyItems'
import { CONFIGS } from '../contracts/load'

const SHA = (c: string) => `sha256:${c.repeat(64)}` as never
const V = 'media_01K7A0000000000000000000MV'
const A = 'media_01K7A0000000000000000000MA'
const WAN = { provider: 'runway', model: 'wan3' } as const
const VEO = { provider: 'runway', model: 'veo3.1' } as const

function withShot(): { d: ProductionDocument; shotId: string } {
  const d = snapshotDoc().get()
  const sb = mainStoryboard(d)!
  const shotId = 'shot_01K7A00000000000000000SH01'
  d.shots[shotId] = { id: shotId, v: 1, field_v: {}, storyboard_id: sb.id, rank: 'a0', kind: 'shot', duration_s: 6, action: 'Feet on the wet road.', camera: { size: 'medium', angle: 'eye_level', movement: 'tracking' } } as never
  d.assets[SHA('e')] = { sha256: SHA('e'), kind: 'video', mime: 'video/mp4', duration_s: 24, origin: 'uploaded', rights: 'unknown' }
  d.assets[SHA('d')] = { sha256: SHA('d'), kind: 'audio', mime: 'audio/mpeg', duration_s: 20.3, origin: 'uploaded', rights: 'unknown' }
  d.media = {
    [V]: { id: V, v: 1, field_v: {}, kind: 'video', title: 'run-long', file_name: 'run-long.mp4', asset: SHA('e'), duration_s: 24, read: { state: 'read' } },
    [A]: { id: A, v: 1, field_v: {}, kind: 'audio', title: 'vo-take', file_name: 'vo-take.mp3', asset: SHA('d'), duration_s: 20.3, words: { text: 'Every morning, the same hill.' }, has_speech: true, read: { state: 'read' } },
  }
  return { d, shotId }
}
const link = (id: string, from: string, to: Link['to'], role: Link['role'], window?: Link['window']): Link => ({ id, v: 1, field_v: {}, from: { kind: 'media', id: from }, to, role, ...(window ? { window } : {}) })
const config = (): Config => structuredClone(CONFIGS.live) as unknown as Config

describe('which models take which kind', () => {
  it('WAN 3 takes video and audio beside a frame; Seedance and Hailuo take audio there and video only from words; Veo none', () => {
    expect([!!takes(WAN, 'video', true), !!takes(WAN, 'audio', true)]).toEqual([true, true])
    expect([!!takes({ provider: 'runway', model: 'seedance2_5' }, 'video', true), !!takes({ provider: 'runway', model: 'seedance2_5' }, 'video', false), !!takes({ provider: 'runway', model: 'seedance2_5' }, 'audio', true)]).toEqual([false, true, true])
    expect(takes({ provider: 'runway', model: 'hailuo3' }, 'audio', true)?.needsWords).toBe(true)
    expect([!!takes(VEO, 'video', true), !!takes(VEO, 'audio', false)]).toEqual([false, false])
  })
})

describe('what a shot sends and what stops it', () => {
  it('a motion of 18 s on WAN 3 is refused in words; on Veo it goes as words and never stops the clip', () => {
    const { d, shotId } = withShot()
    d.links.link_01K7A00000000000000000MV01 = link('link_01K7A00000000000000000MV01', V, { kind: 'shot', id: shotId }, 'motion', { in_s: 3, out_s: 21 })
    const wan = sendPlan(d, shotId, WAN, true)
    expect(wan.lines.map((x) => x.itself)).toEqual([true])
    expect(wan.problems).toEqual(['18.0 s of motion: WAN 3 takes up to 15 s. Drag a handle to 15 s or less.'])
    expect(sendPlan(d, shotId, VEO, true).problems).toEqual([])
  })

  it('a voice longer than the shot is refused whatever the model; a shot link wins over the storyboard\'s', () => {
    const { d, shotId } = withShot()
    const sb = d.shots[shotId].storyboard_id!
    d.links.link_01K7A00000000000000000MA01 = link('link_01K7A00000000000000000MA01', A, { kind: 'storyboard', id: sb }, 'voice')
    d.links.link_01K7A00000000000000000MA02 = link('link_01K7A00000000000000000MA02', A, { kind: 'shot', id: shotId }, 'voice', { in_s: 3.1, out_s: 10.3 })
    const plan = sendPlan(d, shotId, VEO, true)
    expect(shotMedia(d, shotId).map((x) => [x.via, x.seconds])).toEqual([['shot', 7.2]])
    expect(plan.problems).toEqual(['The voice is 7.2 s; the shot is 6 s. Trim the voice or make the shot longer.'])
  })

  it('names the model that takes them all when the one shown does not', () => {
    const { d, shotId } = withShot()
    d.links.link_01K7A00000000000000000MV01 = link('link_01K7A00000000000000000MV01', V, { kind: 'shot', id: shotId }, 'motion', { in_s: 2, out_s: 7 })
    const c = config()
    expect(mediaTaker(c, ['video'], true)?.model).toBe('wan3')
    expect(mediaTaker(c, ['video'], false)?.model).toBe('hailuo3') // from words alone: the first on the menu that takes video
    expect(sendPlan(d, shotId, VEO, true, { config: c }).taker).toMatchObject({ model: 'wan3', label: 'WAN 3' })
  })
})

describe('a new link and the request', () => {
  it('a motion link starts at 15 s at most, a voice into a shot at the shot\'s length; a short file takes none', () => {
    const { d, shotId } = withShot()
    expect(defaultWindow(d.media![V], 'motion')).toEqual({ in_s: 0, out_s: 15 })
    expect(withWindow(d, link('link_01K7A00000000000000000MA03', A, { kind: 'shot', id: shotId }, 'voice')).window).toEqual({ in_s: 0, out_s: 6 })
    d.media![A].duration_s = 4
    expect(withWindow(d, link('link_01K7A00000000000000000MA03', A, { kind: 'shot', id: shotId }, 'voice')).window).toBeUndefined()
  })

  it('the clip request carries each motion and voice with its window, uploaded as it is', async () => {
    const { d, shotId } = withShot()
    d.links.link_01K7A00000000000000000MV01 = link('link_01K7A00000000000000000MV01', V, { kind: 'shot', id: shotId }, 'motion', { in_s: 2, out_s: 7 })
    d.links.link_01K7A00000000000000000MA01 = link('link_01K7A00000000000000000MA01', A, { kind: 'shot', id: shotId }, 'voice')
    const { putBlobAs } = await import('../lib/blobs')
    await putBlobAs(SHA('e'), new Blob(['v'], { type: 'video/mp4' }))
    await putBlobAs(SHA('d'), new Blob(['a'], { type: 'audio/mpeg' }))
    const upload = vi.fn(async (b: Blob, mime: string) => ({ sha256: `sha256:${'b'.repeat(64)}`, url: 'https://cdn.test/b', mime, exists: false, bytes: b.size }))
    const media = await clipJobMedia({ upload } as never, d, shotId)
    expect(media.map((m) => [m.kind, m.use, m.window])).toEqual([['audio', 'voice', undefined], ['video', 'motion', { inS: 2, outS: 7 }]])
    expect(upload.mock.calls.map((c) => c[1])).toEqual(expect.arrayContaining(['video/mp4', 'audio/mpeg']))
  })
})

describe('the Make tray and History', () => {
  it('on a picked Veo the rows say how each goes, and the note offers the taker; on Auto it says the switch', () => {
    const { d, shotId } = withShot()
    d.links.link_01K7A00000000000000000MV01 = link('link_01K7A00000000000000000MV01', V, { kind: 'shot', id: shotId }, 'motion', { in_s: 2, out_s: 7 })
    d.links.link_01K7A00000000000000000MA01 = link('link_01K7A00000000000000000MA01', A, { kind: 'shot', id: shotId }, 'voice', { in_s: 3.1, out_s: 7 })
    const c = config()
    // The shot has no frame yet: a clip from words alone, where Hailuo 3 takes video and voice (WAN 3 does beside a frame).
    const picked = boxMedia(d, { shotIds: [shotId], together: false }, VEO, VEO, c)!
    expect(mediaTrayRows(picked).map((r) => [r.label, r.tag])).toEqual([
      ['vo-take.mp3 · voice · 3.1–7.0 s', 'as your words'],
      ['run-long.mp4 · motion · 2.0–7.0 s', 'as words'],
    ])
    expect(mediaNote(picked)).toMatchObject({ kind: 'picked', head: "Veo 3.1 can't take the video itself:", text: ' it goes as words and 3 stills, and the voice as your typed line. Hailuo 3 takes both. You picked Veo 3.1, so it stays.' })
    const auto = boxMedia(d, { shotIds: [shotId], together: false }, VEO, undefined, c)!
    expect(auto.auto).toBe(true)
    expect(mediaNote(auto)).toEqual({ kind: 'auto', head: 'Auto: Hailuo 3, WAN 3, Seedance 2.5 or Seedance 2.0 Fast for this shot', text: ', not Veo 3.1: they take the motion and the voice themselves; Veo 3.1 would get only words and 3 stills. The Director agent picks one.' })
    // Beside a frame only WAN 3 takes the video: Auto names it alone.
    const framed = sendPlan(d, shotId, VEO, true, { config: c })
    expect(mediaNote({ ...framed, auto: true, label: 'Veo 3.1' })).toEqual({ kind: 'auto', head: 'Auto: WAN 3 for this shot', text: ', not Veo 3.1. WAN 3 takes the motion and the voice themselves; Veo 3.1 would get only words and 3 stills.' })
    expect(mediaTrayRows(auto).every((r) => r.tag === 'goes as itself')).toBe(true)
    // One file goes as itself, never "themselves" (final click-through 2026-12-12).
    delete d.links.link_01K7A00000000000000000MA01
    const motion = sendPlan(d, shotId, VEO, true, { config: c })
    expect(mediaNote({ ...motion, auto: true, label: 'Veo 3.1' })?.text).toBe(', not Veo 3.1. WAN 3 takes the motion itself; Veo 3.1 would get only words and 3 stills.')
  })

  // Final live test 2026-12-12: the tray said "Auto · WAN 3" while the Box tab had no Auto and Make sent the box's Veo 3.1.
  it('a box on Auto sends what the tray says: its one taker by name, or none (the relay picks) when several take it', () => {
    const { d, shotId } = withShot()
    d.links.link_01K7A00000000000000000MV01 = link('link_01K7A00000000000000000MV01', V, { kind: 'shot', id: shotId }, 'motion', { in_s: 2, out_s: 7 })
    const c = config()
    const framed = sendPlan(d, shotId, VEO, true, { config: c })
    expect(autoSend({ ...framed, auto: true, label: 'Veo 3.1' })).toEqual({ choice: WAN })
    // From words, several take it: none named, so the relay's Auto picks one of them.
    expect(autoSend(boxMedia(d, { shotIds: [shotId], together: false }, VEO, undefined, c))).toEqual({})
    // A picked model is never changed; no media, nothing to switch.
    expect(autoSend(boxMedia(d, { shotIds: [shotId], together: false }, VEO, VEO, c))).toBeUndefined()
    expect(autoSend(undefined)).toBeUndefined()
  })

  it("the Box tab's Auto takes the box's pick away; a model puts one back", () => {
    const box = { shotIds: ['s1', 's2'] }
    const picked = withPick({ other: VEO }, box, WAN)
    expect(pickedFor(picked, box)).toEqual(WAN)
    const auto = withoutPick(picked, box)
    expect(pickedFor(auto, box)).toBeUndefined()
    expect(auto).toEqual({ other: VEO })
  })

  it('History lists what went as itself, by file, use and window', () => {
    const { d } = withShot()
    const job = { director: { model: 'x', promptVersion: 'director.v20', rationale: '', output: { providerJob: { media: [{ id: V, kind: 'video', use: 'motion', sha256: SHA('e'), url: 'https://x', seconds: 5, window: { inS: 2, outS: 7 } }] } } } }
    expect(sentMedia(d, job as never)).toEqual(['run-long.mp4 · motion · 2.0–7.0 s'])
    expect(sentMedia(d, { director: { output: {} } } as never)).toEqual([])
    expect(shotsOf(d, mainStoryboard(d)!.id).length).toBeGreaterThan(0)
  })
})

describe('a motion with claude-picks', () => {
  function withStills() {
    const { d, shotId } = withShot()
    for (const i of [1, 2, 3, 4, 5, 6]) d.assets[SHA(String(i))] = { sha256: SHA(String(i)), kind: 'image', mime: 'image/png', origin: 'extracted' }
    d.media![V].stills = [1, 2, 3, 4, 5, 6].map((i) => ({ asset: SHA(String(i)), at_s: i * 2 }))
    d.links.link_01K7A00000000000000000MV01 = link('link_01K7A00000000000000000MV01', V, { kind: 'shot', id: shotId }, 'motion', { in_s: 2, out_s: 11 })
    return { d, shot: d.shots[shotId] }
  }
  const stillsOf = (c: ReturnType<typeof jobCandidates>) => c.offered.filter((x) => / · motion$/.test(x.from))

  it('on a model that takes video it goes as the file, and no still is offered', async () => {
    const { d, shot } = withStills()
    expect(offersMotionStills(WAN, true)).toBe(false)
    expect(stillsOf(jobCandidates(d, { kind: 'shot', shot }, 'clip', '', { motionStills: offersMotionStills(WAN, true) }))).toEqual([])
    const { putBlobAs } = await import('../lib/blobs')
    await putBlobAs(SHA('e'), new Blob(['v'], { type: 'video/mp4' }))
    const upload = vi.fn(async (b: Blob, mime: string) => ({ sha256: `sha256:${'b'.repeat(64)}`, url: 'https://cdn.test/b', mime, exists: false, bytes: b.size }))
    expect((await clipJobMedia({ upload } as never, d, shot.id)).map((m) => [m.use, m.window])).toEqual([['motion', { inS: 2, outS: 11 }]])
  })

  it('on Veo 3.1 it offers 3 stills from its window, each saying where it came from', () => {
    const { d, shot } = withStills()
    expect(offersMotionStills(VEO, true)).toBe(true)
    const stills = stillsOf(jobCandidates(d, { kind: 'shot', shot }, 'clip', '', { motionStills: offersMotionStills(VEO, true) }))
    expect(stills.map((x) => x.from)).toEqual(['run-long.mp4 · 2.0 s · motion', 'run-long.mp4 · 6.0 s · motion', 'run-long.mp4 · 10.0 s · motion'])
    expect(stills.every((x) => /^still_[0-9A-HJKMNP-TV-Z]{26}$/.test(x.id) && x.role === 'composition')).toBe(true)
  })

  it('with "Producer decides" off the stills are not offered', () => {
    const { d, shot } = withStills()
    const off = jobCandidates(d, { kind: 'shot', shot }, 'clip', '', { motionStills: true, offer: false })
    expect(stillsOf(off)).toEqual([])
  })
})
