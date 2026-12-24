// What was heard in a recording (features/audio-inputs.clan): cut to a room at whole turns and stripped of its words by the
// relay's own rules (the shared cases), and a person's correction made in the words and in the sheet at once.

import { describe, expect, it } from 'vitest'
import cases from '../../../contracts/examples/heard-cut.json'
import type { MediaHeard } from '../contracts/types'
import { snapshotDoc } from '../test/jobFixtures'
import { checkName, correctTurn, cutTurns, firstTurns, namesOf, shapeOnly, turnsLeftOut, turnsOf } from './heard'

const HEARD: MediaHeard = {
  text: "Speaker 1: Hi, it's Dana from Larkmore.\nSpeaker 2: The Larkmore kettle, or Larkmores?\nSpeaker 1: The kettle.",
  sheet: "Length: 9.0 s. Speakers: 2.\n0.4-2.1 Speaker 1: \"Hi, it's Dana from Larkmore.\" (2.9 words a second)\n3.0-4.0 a sound, UNSURE: maybe \"laughs\"\n4.2-6.0 Speaker 2: \"The Larkmore kettle, or Larkmores?\" (3.0 words a second)\n7.0-8.0 Speaker 1: \"The kettle.\" (2.0 words a second)\nUnsure of the words: Larkmore., quiet. Not heard: what any music is like.",
  speakers: 2, check: ['Dana', 'Larkmore'],
}

describe('a sheet cut to a room', () => {
  it.each(cases.cuts)('at $limit characters keeps $keeps turns, says how many are left out, and never cuts one', ({ limit, keeps }) => {
    const out = cutTurns(cases.sheet, limit)
    const turns = cases.sheet.split('\n').slice(1, -1)
    expect(out.length).toBeLessThanOrEqual(limit)
    expect(turns.filter((t) => out.split('\n').includes(t))).toHaveLength(keeps)
    if (keeps && keeps < turns.length) expect(out).toContain(`(${turns.length - keeps} more turns were left out.)`)
  })

  it('counts what was already left out', () => {
    const once = cutTurns(cases.sheet, 330)
    expect(cutTurns(once, 230)).toBe(cutTurns(cases.sheet, 230))
  })

  it('the words alone are cut the same way', () => {
    expect(firstTurns(HEARD.text, 90).split('\n')).toEqual(["Speaker 1: Hi, it's Dana from Larkmore.", '(2 more turns were left out.)'])
    expect(turnsLeftOut({ text: 'Speaker 1: Hi.\n(12 more turns were left out.)' })).toBe(12)
  })

  it('to make it like, every spoken word is out and its shape stays', () => {
    expect(shapeOnly(cases.sheet)).toBe(cases.like)
    const out = shapeOnly(HEARD.sheet)
    for (const w of ['Dana', 'Larkmore', 'kettle', 'quiet']) expect(out).not.toContain(w)
    expect(out).toContain('Speaker 2 speaks: 5 words, a question (3.0 words a second)')
  })
})

describe('putting it right', () => {
  it("a turn's words change in the words and in the sheet, and cannot leave their quote", () => {
    const h = correctTurn(HEARD, 1, 'The "Larkmoor"\nkettle.')!
    expect(turnsOf(h)[1]).toEqual({ who: 'Speaker 2', said: "The 'Larkmoor' kettle." })
    expect(h.sheet).toContain("4.2-6.0 Speaker 2: \"The 'Larkmoor' kettle.\" (3.0 words a second)")
    expect(h.sheet.split('\n')).toHaveLength(HEARD.sheet.split('\n').length)
    expect(h.corrected).toBe(true)
    expect(correctTurn(HEARD, 1, '  ')).toBeNull()
    expect(correctTurn(HEARD, 2, 'The kettle.')).toBeNull()
    expect(correctTurn(HEARD, 9, 'x')).toBeNull()
  })

  it('a name put right changes everywhere as a whole word, and the doubt about it goes', () => {
    const h = checkName(HEARD, 'Larkmore', 'Larkmoor')!
    expect(h.text.match(/Larkmoor/g)).toHaveLength(2)
    expect(h.text).toContain('Larkmores')
    expect(h.sheet).toContain('Unsure of the words: quiet. Not heard:')
    expect(h).toMatchObject({ check: ['Dana'], corrected: true })
  })

  it('a name that was right is only no longer asked about', () => {
    const h = checkName({ ...HEARD, check: ['Dana'] }, 'Dana', 'Dana')!
    expect(h.text).toBe(HEARD.text)
    expect(h.check).toBeUndefined()
    expect(h.corrected).toBeUndefined()
  })
})

it("the project's names go with a recording: brands, people, products and who speaks, each once and short enough", () => {
  const d = snapshotDoc().get()
  const e = (id: string, x: object) => ({ id, v: 1, field_v: {}, ...x })
  d.brand_clans = { b: e('b', { title: 'Harbour Tea', client: { id: 'c', name: 'Harbour Tea' } }) as never }
  Object.assign(d, { beats: { x: e('x', { speaker: 'MAYA' }), y: e('y', { speaker: 'one two three four five six' }), z: e('z', { speaker: 'Maya' }) } })
  expect(namesOf(d)).toEqual(['Harbour Tea', 'MAYA'])
})
