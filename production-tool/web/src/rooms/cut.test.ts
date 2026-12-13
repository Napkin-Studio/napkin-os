// The Edit room's cut arithmetic (features/make-and-edit.clan): trims, split, ripple delete, fades, joins, and the
// swap rule (Use this take keeps the slot; a shorter take holds its last frame up to 0.5 s, else asks).
import { describe, expect, it } from 'vitest'
import {
  applySwap, clipEnd, clipLen, cutLength, fitToTarget, fitWords, newTextTimes, handleShort, mapWindow, moveV1, pack, planSwap, removeClip, setFades, setTransition, split, trimHead, trimTail,
  type Cut, type CutClip,
} from './cut'

const clip = (id: string, startS: number, inS: number, outS: number, extra: Partial<CutClip> = {}): CutClip =>
  ({ id, genId: `g_${id}`, inS, outS, startS, speed: 1, holdS: 0, fadeInS: 0, fadeOutS: 0, ...extra })
/** Three clips end to end: 0-2, 2-3.5, 3.5-5. */
const three = (): Cut => ({ v1: [clip('a', 0, 0, 2), clip('b', 2, 0, 1.5), clip('c', 3.5, 1.5, 3)], v2: [], text: [] })
const starts = (c: Cut) => c.v1.map((x) => [x.id, x.startS, clipLen(x)])

describe('the cut', () => {
  it('a clip lasts its window at its speed plus its held frame; the film ends at the last end plus the card', () => {
    expect(clipLen(clip('x', 0, 1, 3, { speed: 1.25, holdS: 0.4 }))).toBe(2)
    expect(cutLength({ ...three(), endCard: { headline: 'H', line: 'L', bg: '#000000', durS: 1.5 } })).toBe(6.5)
    expect(pack([clip('a', 4, 0, 1), clip('b', 9, 0, 2)]).map((x) => x.startS)).toEqual([0, 1])
  })

  it('trims the head with ripple: the clip keeps its start and what follows moves', () => {
    const { cut } = trimHead(three(), 'b', 0.2, true)
    expect(starts(cut)).toEqual([['a', 0, 2], ['b', 2, 1.3], ['c', 3.3, 1.5]])
  })

  it('trims without ripple: a gap opens, and a clip never runs into its neighbour', () => {
    const { cut } = trimHead(three(), 'b', 0.2, false)
    expect(starts(cut)).toEqual([['a', 0, 2], ['b', 2.2, 1.3], ['c', 3.5, 1.5]])
    const back = trimHead(cut, 'b', 0, false).cut
    expect(starts(back)[1]).toEqual(['b', 2, 1.5])
    // Pulled further than the gap: it stops at the clip before.
    const c2 = trimHead({ ...three(), v1: [clip('a', 0, 0, 2), clip('b', 2, 1, 2)] }, 'b', 0, false).cut
    expect(c2.v1[1].startS).toBeGreaterThanOrEqual(clipEnd(c2.v1[0]) - 1e-9)
    const tail = trimTail(three(), 'a', 3, 5, false).cut
    expect(clipEnd(tail.v1[0])).toBeLessThanOrEqual(tail.v1[1].startS + 1e-9)
  })

  it('says when a tail is dragged past the footage (Make more?)', () => {
    expect(trimTail(three(), 'a', 6, 4, true)).toMatchObject({ short: true })
    expect(trimTail(three(), 'a', 6, 4, true).cut.v1[0].outS).toBe(4)
  })

  it('splits at the playhead: two clips of the same take, fades kept on the outer ends', () => {
    const c = setFades(three(), 'a', { inS: 0.3, outS: 0.4 })
    const s = split(c, 'a', 1.2, 'a2')
    expect(s.v1.map((x) => [x.id, x.startS, x.inS, x.outS, x.fadeInS, x.fadeOutS])).toEqual([
      ['a', 0, 0, 1.2, 0.3, 0], ['a2', 1.2, 1.2, 2, 0, 0.4], ['b', 2, 0, 1.5, 0, 0], ['c', 3.5, 1.5, 3, 0, 0],
    ])
  })

  it('Delete closes the gap; Shift+Delete leaves it', () => {
    expect(starts(removeClip(three(), 'b', true))).toEqual([['a', 0, 2], ['c', 2, 1.5]])
    expect(starts(removeClip(three(), 'b', false))).toEqual([['a', 0, 2], ['c', 3.5, 1.5]])
  })

  it('moves a clip and V1 closes up behind it', () => {
    expect(starts(moveV1(three(), 'c', 0))).toEqual([['c', 0, 1.5], ['a', 1.5, 2], ['b', 3.5, 1.5]])
  })

  it('a dissolve or dip keeps every clip in its place; its overlap comes from the clip before\'s footage after its cut', () => {
    const c = setTransition(three(), 'b', { kind: 'dissolve', s: 0.5 })
    expect(starts(c)).toEqual(starts(three()))
    expect(c.v1[1].transition).toEqual({ kind: 'dissolve', s: 0.5 })
    // Clip a ends at 2 s of a 2 s take: no footage after it, so its last frame holds for the whole overlap.
    expect(handleShort(c, 'b', () => 2)).toBe(0.5)
    expect(handleShort(c, 'b', () => 4)).toBe(0)
    expect(setTransition(three(), 'a', { kind: 'dip_black', s: 0.5 }).v1[0].transition).toBeUndefined() // nothing before the first
    expect(setTransition(c, 'b', undefined).v1[1].transition).toBeUndefined()
  })

  it('fades are kept inside the clip', () => {
    const c = setFades(three(), 'b', { inS: 9, outS: 9 })
    expect([c.v1[1].fadeInS, c.v1[1].fadeOutS]).toEqual([1.5, 0])
  })

  it('the fit badge says it plainly', () => {
    expect(fitWords(10, 10)).toEqual({ words: 'Fits 10 s', ok: true })
    expect(fitWords(10.4, 10)).toEqual({ words: 'Over by 0.4 s', ok: false })
    expect(fitWords(8, 10)).toEqual({ words: '8 s · 2 s short', ok: false })
  })
})

describe('the swap rule (Use this take)', () => {
  // Shot 2 sat at 2-3.5 s of the old take (a box made together); its clip plays 2.2-3.5 of it.
  const old = { inS: 2, outS: 3.5 }

  it('maps the window through the shot\'s place in the new take: the same offset, the same length where it fits', () => {
    expect(mapWindow({ inS: 2.2, outS: 3.5 }, old, { inS: 2.1, outS: 3.8 })).toEqual({ inS: 2.3, outS: 3.6, shortBy: 0 })
    expect(mapWindow({ inS: 2.2, outS: 3.5 }, old, { inS: 2.1, outS: 3.2 })).toEqual({ inS: 2.3, outS: 3.2, shortBy: 0.4 })
  })

  it('keeps the start, fades and join; a shorter take holds its last frame up to 0.5 s without asking', () => {
    const cut: Cut = { v1: [clip('a', 0, 0, 2), clip('s2', 2, 2.2, 3.5, { fadeOutS: 0.3, transition: { kind: 'dissolve', s: 0.5 } }), clip('c', 3.3, 0, 1)], v2: [], text: [] }
    const plan = planSwap([{ clip: cut.v1[1], oldSeg: old, newSeg: { inS: 2.1, outS: 3.2 } }])
    expect(plan).toMatchObject({ shortBy: 0.4, ask: false })
    const after = applySwap(cut, 'g_new', plan)
    const s2 = after.v1[1]
    expect(s2).toMatchObject({ genId: 'g_new', startS: 2, inS: 2.3, outS: 3.2, holdS: 0.4, fadeOutS: 0.3, transition: { kind: 'dissolve', s: 0.5 } })
    expect(clipLen(s2)).toBe(clipLen(cut.v1[1]))
    expect(after.v1[2].startS).toBe(3.3) // nothing moved
  })

  it('asks when the new take is more than 0.5 s shorter, and never ripples unless Shorten the slot is chosen', () => {
    const cut: Cut = { v1: [clip('s2', 0, 0, 3), clip('c', 3, 0, 1)], v2: [], text: [] }
    const plan = planSwap([{ clip: cut.v1[0], oldSeg: { inS: 0, outS: 3 }, newSeg: { inS: 0, outS: 2.4 } }])
    expect(plan).toMatchObject({ shortBy: 0.6, ask: true, fitSpeed: 0.8 })
    expect(applySwap(cut, 'n', plan, 'hold').v1[1].startS).toBe(3)
    const fit = applySwap(cut, 'n', plan, 'fit')
    expect([fit.v1[0].speed, clipLen(fit.v1[0]), fit.v1[1].startS]).toEqual([0.8, 3, 3])
    const short = applySwap(cut, 'n', plan, 'shorten')
    expect([clipLen(short.v1[0]), short.v1[1].startS]).toEqual([2.4, 2.4])
  })

  it('a longer new take keeps the old length: nothing in the cut moves', () => {
    const cut: Cut = { v1: [clip('s', 0, 0, 1.5)], v2: [], text: [] }
    const after = applySwap(cut, 'n', planSwap([{ clip: cut.v1[0], oldSeg: { inS: 0, outS: 1.5 }, newSeg: { inS: 0, outS: 4 } }]))
    expect(after.v1[0]).toMatchObject({ inS: 0, outS: 1.5, holdS: 0, startS: 0 })
  })
})

describe('captions from the spoken lines (UAT 2026-11-21, F9)', () => {
  it('stay inside their clip and never sit over a text already on the cut', async () => {
    const { captionTimes } = await import('./cut')
    // "Good boy." said 1 s into shot 3 (ad 5.4 s to 7.6 s); the super "1:04 a.m." sits 6.0 s to 9.0 s.
    const line = { words: 'Good boy.', startS: 6.4, clipStartS: 5.4, clipEndS: 7.6 }
    expect(captionTimes([line], [{ words: '1:04 a.m.', startS: 6.9, durS: 3 }])).toEqual([{ words: 'Good boy.', startS: 6.4, durS: 0.5 }])
    expect(captionTimes([line], [])).toEqual([{ words: 'Good boy.', startS: 6.4, durS: 1.2 }])
    // Over the whole of it: left out. Twice: once.
    expect(captionTimes([line], [{ words: 'x', startS: 5, durS: 4 }])).toEqual([])
    expect(captionTimes([line], [{ words: 'Good boy.', startS: 6.4, durS: 1.2 }])).toEqual([])
  })
})

describe('the cut fits its target, the end card included (UAT round 4 F22: a 15 s film rendered 16.5 s)', () => {
  const card = { headline: 'Copperell', line: 'Refill. Not landfill.', bg: '#14161B', durS: 1.5 }
  it('one joined take filling 15 s with a 1.5 s card after it comes back to 15 s, the card kept whole', () => {
    const cut: Cut = { v1: [clip('a', 0, 0, 3), clip('b', 3, 3, 8), clip('c', 8, 8, 15)], v2: [], text: [], endCard: card }
    expect(cutLength(cut)).toBe(16.5)
    const fit = fitToTarget(cut, 15)
    expect(cutLength(fit)).toBe(15)
    expect(fit.endCard).toEqual(card)
    // Spread over the clips by length (UAT 2026-12-12, #95: all of it off the tail left the last shot about 1 s).
    expect(starts(fit)).toEqual([['a', 0, 2.7], ['b', 2.7, 4.5], ['c', 7.2, 6.3]])
    expect(fit.v1[2].outS).toBe(14.3)
  })
  it('a clip at its minimum (1.5 s) gives nothing and the others share it; later clips move up', () => {
    const cut: Cut = { v1: [clip('a', 0, 0, 10), clip('b', 10, 0, 1.5), clip('c', 11.5, 0, 2)], v2: [], text: [], endCard: { ...card, durS: 3 } }
    const fit = fitToTarget(cut, 15)
    expect(cutLength(fit)).toBe(15)
    expect(starts(fit)).toEqual([['a', 0, 8.75], ['b', 8.75, 1.5], ['c', 10.25, 1.75]]) // b gives nothing, c stops at 1.5 s
  })
  it('a 52 s cut to 45 s: every shot gives a share, none is cut to about a second (UAT 2026-12-12, #95)', () => {
    const lens = [6, 7, 8, 6, 7, 8, 6, 2.5]
    let at = 0
    const v1 = lens.map((l, i) => { const c = clip(`s${i}`, at, 0, l); at += l; return c })
    const fit = fitToTarget({ v1, v2: [], text: [], endCard: { ...card, durS: 1.5 } }, 45)
    expect(cutLength(fit)).toBe(45)
    const after = fit.v1.map((c) => clipLen(c))
    expect(Math.min(...after)).toBeGreaterThanOrEqual(1.5)
    after.forEach((l, i) => expect(l).toBeLessThan(lens[i])) // each one gave some
    expect(after.at(-1)).toBeGreaterThan(2) // the last, short shot gives only its share
  })
  it('a hold goes before footage', () => {
    const cut: Cut = { v1: [clip('a', 0, 0, 14, { holdS: 1 })], v2: [], text: [], endCard: card }
    const fit = fitToTarget(cut, 15)
    expect([fit.v1[0].holdS, fit.v1[0].outS]).toEqual([0, 13.5])
  })
  it('a cut that fits, or has no target, is left as it is', () => {
    const cut: Cut = { v1: [clip('a', 0, 0, 13.5)], v2: [], text: [], endCard: card }
    expect(fitToTarget(cut, 15)).toBe(cut)
    expect(fitToTarget({ ...cut, endCard: { ...card, durS: 3 } }, undefined).v1[0].outS).toBe(13.5)
  })
})

describe('a new text super stays inside the film (UAT 2026-12-11, #22: a 15 s ad became 20 s)', () => {
  const card = { headline: 'LEGRANT', line: 'Light, made simple.', bg: '#14161B', durS: 1.5 }
  const cut: Cut = { v1: [clip('a', 0, 0, 6), clip('b', 6, 0, 7.5)], v2: [], text: [], endCard: card }
  it('at the playhead, moved back to end where the shots end, so the ad keeps its length', () => {
    expect(newTextTimes(cut, 2)).toEqual({ startS: 2, durS: 3 })
    expect(newTextTimes(cut, 12.9)).toEqual({ startS: 10.5, durS: 3 })
    expect(newTextTimes(cut, 15)).toEqual({ startS: 10.5, durS: 3 }) // the playhead over the end card
    const placed = newTextTimes(cut, 20)
    expect(cutLength({ ...cut, text: [{ id: 't', words: 'New text', style: 'super', ...placed, fadeInS: 0.2, fadeOutS: 0.2 }] })).toBe(cutLength(cut))
  })
  it('shorter than 3 s in a film that is; as asked in an empty cut', () => {
    expect(newTextTimes({ ...cut, v1: [clip('a', 0, 0, 2)] }, 1)).toEqual({ startS: 0, durS: 2 })
    expect(newTextTimes({ v1: [], v2: [], text: [] }, 4)).toEqual({ startS: 4, durS: 3 })
  })
})
