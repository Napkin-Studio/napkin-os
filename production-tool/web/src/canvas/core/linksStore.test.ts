// The canvas's link rules (core/links.ts canLink) and the store's (clan-store integrity.ts linkRuleFor, reading
// contracts/common.schema.json linkRule) must agree: UAT round 2 R2-5, round 3 and round 4 S2-2 (a third time), the
// canvas let a Brand board link into a note and the store refused it ("A board cannot feed a text") and undid the
// change. This runs every link a person can draw on the canvas through the store's check, so they never disagree.

import { describe, expect, it } from 'vitest'
import { linkRuleFor } from '../../../../clan-store/src'
import { canLink, type LinkEnd, type LinkKind } from './links'

/** Each canvas end as the document writes it (canvas/nodes/nodes.ts endOf): its endpoint kinds there. */
const ENDS: { end: LinkEnd; doc: string[]; purpose?: string; media?: string }[] = [
  { end: { kind: 'script' }, doc: ['script'] },
  { end: { kind: 'storyboard' }, doc: ['storyboard'] },
  { end: { kind: 'video' }, doc: ['video'] },
  { end: { kind: 'sketch' }, doc: ['sketch'] },
  { end: { kind: 'format_set' }, doc: ['format_set'] },
  { end: { kind: 'radio' }, doc: ['radio'] },
  { end: { kind: 'media', mediaKind: 'audio' }, doc: ['media'], media: 'audio' },
  { end: { kind: 'media', mediaKind: 'video' }, doc: ['media'], media: 'video' },
  { end: { kind: 'shot' }, doc: ['shot'] },
  { end: { kind: 'brief' }, doc: ['brief'] },
  { end: { kind: 'brand_clan' }, doc: ['brand_clan'] },
  { end: { kind: 'document' }, doc: ['document'] },
  { end: { kind: 'note' }, doc: ['text'] },
  { end: { kind: 'ink_group' }, doc: ['ink'] },
  { end: { kind: 'group' }, doc: ['group'] },
  { end: { kind: 'board', purpose: 'brand' }, doc: ['board'], purpose: 'brand' },
  { end: { kind: 'board', purpose: 'location' }, doc: ['board'], purpose: 'location' },
  { end: { kind: 'picture', role: 'character' }, doc: ['ref', 'key'] },
  { end: { kind: 'picture', role: 'product' }, doc: ['ref', 'key'] },
  { end: { kind: 'drawing' }, doc: ['ref'] },
  { end: { kind: 'generated' }, doc: ['frame'] },
  { end: { kind: 'set' }, doc: ['set'] },
]

/** A link's role as the document writes it: a reference's own role for the rules' `reference`. */
const docRole = (role: string, from: LinkEnd) => (role === 'reference' ? from.role ?? 'other' : role)

describe('every link the canvas allows, the store accepts', () => {
  const pairs: string[] = []
  for (const a of ENDS) for (const b of ENDS) {
    const can = canLink(a.end as LinkEnd & { kind: LinkKind }, b.end as LinkEnd & { kind: LinkKind })
    if (!can.ok) continue
    for (const role of can.roles) for (const from of a.doc) for (const to of b.doc) {
      // A reference's link into a shot as frame/layout comes from a ref or a frame; a key is a whole character.
      if (from === 'key' && (role === 'frame' || role === 'layout')) continue
      if (a.end.kind === 'drawing' && role === 'reference') continue // a drawing is named before it is a reference
      pairs.push(`${from}${a.purpose ?? a.media ? `(${a.purpose ?? a.media})` : ''} -> ${to} as ${docRole(role, a.end)}`)
      it(`${from}${a.purpose ?? a.media ? `(${a.purpose ?? a.media})` : ''} -> ${to} as ${docRole(role, a.end)}`, () => {
        expect(linkRuleFor(from, to, docRole(role, a.end), a.purpose, a.media)).toHaveProperty('rule')
      })
    }
  }
  // The other way round for a radio ad (features/audio-studio.clan): what the store takes into one, the canvas offers.
  it('a radio ad takes the same links on both sides, and none leaves it', () => {
    for (const a of ENDS) for (const from of a.doc) {
      const store = ['drives', 'renders', 'track', 'input', 'like', 'note', 'context', 'brand', 'brief', 'voice', 'motion', 'character'].filter((r) => 'rule' in linkRuleFor(from, 'radio', r, a.purpose, a.media))
      const can = canLink(a.end, 'radio')
      expect([from, can.ok ? can.roles : []]).toEqual([from, store])
      expect(canLink('radio', a.end).ok).toBe(false)
      expect(linkRuleFor('radio', from, 'input')).toHaveProperty('refused')
    }
  })
  it('covers the live repro: a Brand board into a note', () => {
    expect(pairs).toContain('board(brand) -> text as brand')
    expect(linkRuleFor('board', 'text', 'brand', 'brand')).toHaveProperty('rule')
    // Only a brand board: a location board into a note stays refused, on both sides.
    expect(canLink({ kind: 'board', purpose: 'location' }, 'note').ok).toBe(false)
    expect(linkRuleFor('board', 'text', 'brand', 'location')).toHaveProperty('refused')
  })
  it('a Brand Clan feeds every generating kind and a note, and nothing feeds a Brand Clan', () => {
    for (const to of ['script', 'storyboard', 'video', 'sketch', 'format_set', 'generated', 'note'] as const) {
      const docTo = to === 'note' ? 'text' : to === 'generated' ? 'frame' : to
      expect(canLink('brand_clan', to)).toEqual({ ok: true, roles: ['brand'] })
      expect(linkRuleFor('brand_clan', docTo, 'brand')).toHaveProperty('rule')
    }
    expect(canLink('script', 'brand_clan').ok).toBe(false)
    expect(canLink('brand_clan', 'picture').ok).toBe(false)
    expect(canLink('brand_clan', 'drawing').ok).toBe(false)
    expect(linkRuleFor('brand_clan', 'ref', 'brand')).toHaveProperty('refused')
    expect(linkRuleFor('brand_clan', 'frame', 'brand')).toHaveProperty('rule')
    expect(linkRuleFor('script', 'brand_clan', 'drives')).toHaveProperty('refused')
  })
})
