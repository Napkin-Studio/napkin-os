// The end card in the December UAT runs (2026-12-11/12, triage #18 and #95): the colour word before "end card" in the
// shot's words ("Warm-white end card", "Navy end card: ...") became the headline, and the storyboard's cell previewed the
// default dark colour while the linked Brand Clan had one.
import { describe, expect, it } from 'vitest'
import type { ProductionDocument } from '../contracts/types'
import { DEFAULT_CARD_BG, endCardFrom, storyboardCardBg } from './timelineModel'

const SB = 'sb_1'
const VID = 'vid_1'

function doc(action: string, opts: { title?: string; said?: string; clan?: { name: string; colours: { hex: string; role?: string }[] } } = {}): ProductionDocument {
  const shot = (id: string, rank: string, extra: Record<string, unknown> = {}) => ({ id, v: 1, field_v: {}, storyboard_id: SB, rank, kind: 'shot', duration_s: 3, camera: {}, status: 'planned', ...extra })
  const d = {
    project: { id: 'p', title: opts.title ?? 'Untitled project' },
    shots: { sh_1: shot('sh_1', 'a'), sh_2: shot('sh_2', 'b', { kind: 'end_card', action, duration_s: 2 }) },
    beats: opts.said ? { bt_1: { id: 'bt_1', v: 1, field_v: {}, shot_id: 'sh_1', rank: 'a', at_s: 0, kind: 'vo', text: opts.said } } : {},
    storyboards: { [SB]: { id: SB } }, videos: { [VID]: { id: VID } }, scripts: {}, briefs: {}, scenes: {}, refs: {}, keys: {}, jobs: {}, generations: {}, assets: {},
    links: { renders: { id: 'renders', from: { kind: 'storyboard', id: SB }, to: { kind: 'video', id: VID }, role: 'renders' } } as Record<string, unknown>,
  } as Record<string, unknown>
  if (opts.clan) {
    d.brand_clans = { bc_1: { id: 'bc_1', title: opts.clan.name, source: { version: 1 }, bible: { visual: { colours: opts.clan.colours } } } }
    ;(d.links as Record<string, unknown>).brand = { id: 'brand', from: { kind: 'brand_clan', id: 'bc_1' }, to: { kind: 'storyboard', id: SB }, role: 'brand' }
  }
  return d as unknown as ProductionDocument
}

describe('the words before "end card" are the headline only when they name the brand (#18, #95)', () => {
  it('"Navy end card: \\"...\\"": the quoted line is the headline, the brand under it, never "Navy"', () => {
    const card = endCardFrom(doc('Navy end card: "Stay one step ahead."', { title: 'BreachDeputy' }), VID)!
    expect(card.headline).toBe('Stay one step ahead.')
    expect(card.line).toBe('BreachDeputy')
  })
  it('"Warm-white end card.": the film\'s closing line heads the card, never "Warm-white"', () => {
    const card = endCardFrom(doc('Warm-white end card.', { title: 'LEGRANT', said: 'Light, made simple.' }), VID)!
    expect(card.headline).not.toMatch(/warm|white/i)
    expect(card.headline).toBe('Light, made simple')
    // With no closing line either, the brand's name: still never the colour.
    expect(endCardFrom(doc('Warm-white end card.', { title: 'LEGRANT' }), VID)!.headline).toBe('LEGRANT')
  })
  it('a label that is the brand (or a brand the project does not name yet) still heads the card', () => {
    expect(endCardFrom(doc('LEGRANT end card: "Light, made simple."', { title: 'LEGRANT' }), VID)).toMatchObject({ headline: 'LEGRANT', line: 'Light, made simple.' })
    expect(endCardFrom(doc('Quietboil end card: "Let them sleep."'), VID)).toMatchObject({ headline: 'Quietboil', line: 'Let them sleep.' })
  })
})

describe('the storyboard\'s end card cell shows the colour the film renders (#18)', () => {
  it('the linked Brand Clan\'s dark colour, while the card keeps the default; a picked colour stays', () => {
    const d = doc('End card.', { clan: { name: 'LEGRANT', colours: [{ hex: '#1B2A4A', role: 'ink' }, { hex: '#F4EEE2', role: 'paper' }] } })
    expect(storyboardCardBg(d, SB, DEFAULT_CARD_BG)).toBe('#1B2A4A')
    expect(storyboardCardBg(d, SB, '#FF4F2E')).toBe('#FF4F2E')
    expect(storyboardCardBg(doc('End card.'), SB, DEFAULT_CARD_BG)).toBe(DEFAULT_CARD_BG)
  })
})
