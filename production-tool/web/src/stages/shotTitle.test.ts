import { describe, expect, it } from 'vitest'
import { titleAmong, titleOf, withoutAsides } from './shotTitle'
import { shotTitle } from '../rooms/model'

const shot = (action: string) => ({ action, camera: { size: 'wide' as const } })

describe('a storyboard card title', () => {
  it('skips the description in brackets after a name (live test: "(30s")', () => {
    expect(titleOf(shot('@mira (30s, short silver hair, bright red raincoat) steps off a green tram into the rain.'))).toBe('Mira steps off a green…')
    expect(titleOf(shot('@mira (30s, short silver hair'))).toBe('Mira')
  })
  it('still takes the first words, and the size with none', () => {
    expect(titleOf(shot('@mira opens a small yellow umbrella and smiles'))).toBe('Mira opens a small…')
    expect(titleOf(shot('Rain, then sun'))).toBe('Rain')
    expect(titleOf(shot(''))).toBe('Wide')
  })
})

describe("a shot's name in the Make and Edit rooms", () => {
  it('keeps the @name and leaves its description in brackets out', () => {
    expect(shotTitle({ action: '@mira (30s, short silver hair, bright red raincoat) steps off a green tram into the rain.' }, 1))
      .toBe('@mira steps off a green tram into the rain.')
    expect(shotTitle({ action: '@mira (30s, short silver hair' }, 2)).toBe('@mira')
    expect(shotTitle({ action: '(wide) ', direction: 'Slow push in (handheld)' }, 3)).toBe('Slow push in')
    expect(shotTitle({ action: '' }, 4)).toBe('Shot 4')
    expect(shotTitle(undefined, 5)).toBe('Shot 5')
  })
  it('withoutAsides tidies the gap a removed aside leaves', () => {
    expect(withoutAsides('She waves (smiling) , then goes.')).toBe('She waves, then goes.')
  })
})

describe("a shot's short title (UAT 2026-11-21)", () => {
  it('never cuts inside a time, a number or a hyphenated word', () => {
    expect(titleOf({ action: 'At 1:04, she tiptoes into the dark kitchen.', camera: { size: 'wide' } })).toBe('At 1:04')
    expect(titleOf({ action: 'A close-up of the kettle. It glows.', camera: { size: 'close' } })).toBe('A close-up of the kettle')
    expect(titleOf({ action: 'She waits — then pours.', camera: { size: 'medium' } })).toBe('She waits')
  })
})

describe('a title that starts with a name\u2019s possessive (UAT 2026-11-21, S3)', () => {
  it('keeps the name', () => {
    expect(titleOf({ action: "@maya's trembling finger presses the kettle's switch.", camera: { size: 'insert' } } as never)).toBe("Maya's trembling finger…")
    expect(titleOf({ action: '@maya_front\u2019s hand. Then more.', camera: { size: 'insert' } } as never)).toBe('Maya\u2019s hand')
  })
})

describe('a title with an abbreviation (UAT round 3)', () => {
  it('keeps the dots of "a.m." and cuts at the next stop', () => {
    expect(titleOf({ action: '1 a.m. A dark kitchen, lit only by the open fridge.', camera: { size: 'wide' } })).toBe('1 a.m. A dark kitchen')
    expect(titleOf({ action: 'At 6 p.m. she leaves.', camera: { size: 'wide' } })).toBe('At 6 p.m. she leaves')
    expect(titleOf({ action: 'Dr. Okafor waits. Then goes.', camera: { size: 'wide' } })).toBe('Dr. Okafor waits')
    expect(titleOf({ action: 'Plan B. Then more.', camera: { size: 'wide' } })).toBe('Plan B')
  })
})

describe('a title keeps the @names it mentions (UAT round 4 F20)', () => {
  it('reads each name as its plain name, without its view', () => {
    expect(titleOf(shot('Hands hold @bottle under a running tap. Tap water fills it.'))).toBe('Hands hold bottle under…')
    expect(titleOf(shot('@bottle_front on the worktop.'))).toBe('Bottle on the worktop')
    expect(titleOf(shot('The tablet fizzes in @bottle'))).toBe('The tablet fizzes in…')
  })
})

describe('titles on one storyboard tell its shots apart (#542)', () => {
  const board = (...actions: string[]) => actions.map((action, i) => ({ id: `s${i}`, action, camera: { size: 'wide' as const } }))
  const titles = (...actions: string[]) => { const b = board(...actions); return b.map((s) => titleAmong(s, b)) }
  it('a style line every shot opens with is no title', () => {
    const style = 'Photograph of the real build, not a 3D render'
    expect(titles(`${style}: she walks in under the arch.`, `${style}. The guest crosses the lawn.`, `${style}. @mia_front books a table.`))
      .toEqual(['She walks in under the…', 'The guest crosses the lawn', 'Mia books a table'])
  })
  it('a clause only one shot opens with stays, and so does one that only starts the same', () => {
    expect(titles('Rain, then sun', 'Rainbows, over the bay')).toEqual(['Rain', 'Rainbows'])
    expect(titles('At night, she waits.', 'She pours.')).toEqual(['At night', 'She pours'])
  })
  it('shots that say the same thing, or nothing, still have a title', () => {
    expect(titles('She waits.', 'She waits.', '')).toEqual(['She waits', 'She waits', 'Wide'])
    expect(titles('Night. She waits.', 'Night. She waits.')).toEqual(['She waits', 'She waits'])
  })
})
