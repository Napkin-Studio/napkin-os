import { describe, expect, it } from 'vitest'
import { clip, firstParts, halve, MAX_WORDS, partName, partWords, pointsOf } from './note'

const FIVE = 'Notes from the walk-through:\n1. Add a consent point at the arrival.\n2. Move the booking desk by the door.\n3. Widen the terrace to 9 m.\n4. Shorten the queue.\n5. Warmer wood on the bar.'

describe('a note in points (UAT 2026-12-21 R33)', () => {
  it('reads marked lines, numbers in one line, a line each, or sentences', () => {
    expect(pointsOf(FIVE)).toMatchObject({ intro: 'Notes from the walk-through:', listed: true })
    expect(pointsOf(FIVE).points).toHaveLength(5)
    expect(pointsOf('- widen the aisle\n  by 2 m\n- move the bar').points).toEqual(['widen the aisle by 2 m', 'move the bar'])
    expect(pointsOf('Please: 1. widen the aisle to 4.5 m 2) move the bar')).toEqual({ intro: 'Please:', points: ['widen the aisle to 4.5 m', 'move the bar'], listed: true })
    expect(pointsOf('Widen the aisle\nMove the bar')).toEqual({ intro: '', points: ['Widen the aisle', 'Move the bar'], listed: true })
    expect(pointsOf('Widen the aisle. Move the bar 1.5 m east.')).toEqual({ intro: '', points: ['Widen the aisle.', 'Move the bar 1.5 m east.'], listed: false })
    expect(pointsOf('Put the bar by gate 2. It is the busiest.').listed).toBe(false)
  })
  it('a list of four or more starts in parts of two, at most four parts; a shorter one, or sentences, go whole', () => {
    expect(firstParts(pointsOf(FIVE), false).map((p) => p.points.length)).toEqual([2, 2, 1])
    const twenty = pointsOf(Array.from({ length: 20 }, (_, i) => `- point ${i}`).join('\n'))
    expect(firstParts(twenty, false).map((p) => p.points.length)).toEqual([5, 5, 5, 5])
    expect(firstParts(pointsOf('- a\n- b\n- c'), false)).toHaveLength(1)
    expect(firstParts(pointsOf('One. Two. Three. Four. Five.'), false)).toHaveLength(1)
    expect(firstParts(pointsOf('One. Two. Three.'), true)).toHaveLength(2)
  })
  it('halves a part, never a single point', () => {
    expect(halve({ points: ['a', 'b', 'c'] })).toEqual([{ points: ['a', 'b'] }, { points: ['c'] }])
    expect(halve({ points: ['a'] })).toEqual([])
  })
  it('a part says its own points, and the rest as context, inside the limit', () => {
    const n = pointsOf(FIVE), w = partWords(n, { points: n.points.slice(0, 2) })
    expect(w).toMatch(/^Notes from the walk-through:\n\nDo only this part of a longer note now:\n- Add a consent point at the arrival\.\n- Move the booking desk/)
    expect(w).toMatch(/for context only \(it is done separately, not now\):\n- Widen the terrace to 9 m\.\n- Shorten the queue\.\n- Warmer wood on the bar\.$/)
    expect(w).not.toMatch(/Round \d+:/)   // the relay reads that as a fix round (setplan.issues_are)
    const long = pointsOf(Array.from({ length: 30 }, (_, i) => `- ${i} ${'word '.repeat(60)}`).join('\n'))
    expect(partWords(long, { points: long.points.slice(0, 2) }).length).toBeLessThanOrEqual(MAX_WORDS)
    expect(partWords(long, { points: long.points }).length).toBeLessThanOrEqual(MAX_WORDS)
    expect(partName({ points: n.points.slice(0, 2) })).toBe('“Add a consent point at the arrival.” +1')
    expect(clip('one two three', 8)).toBe('one two…')
  })
})
