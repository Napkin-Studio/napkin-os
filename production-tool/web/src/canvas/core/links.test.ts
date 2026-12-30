// The linking rules of ui-behaviour.md 3.4 (features/canvas-core.clan): every
// row with an allowed and a refused case, the spec's refusal words, and the
// limits checkLink applies on a graph.

import { describe, expect, it } from 'vitest'
import { canLink, checkLink, LINK_TABLE, LOOP, RADIO_TAKES, REFUSALS, type LinkEnd, type LinkGraph, type LinkKind, type LinkRole } from './links'
import { GENERATING_KINDS } from './nodes'
import linksJson from '../../../../contracts/examples/links.json'

const { cases } = linksJson as { cases: { from: string; to: string; role: string; ok: boolean; board_purpose?: string; media_kind?: string }[] }

type Case = [string, LinkKind | LinkEnd, LinkKind | LinkEnd, LinkRole[] | string, { system?: boolean }?]

const brand: LinkEnd = { kind: 'board', purpose: 'brand' }
const product: LinkEnd = { kind: 'picture', role: 'product' }
const keyVisual: LinkEnd = { kind: 'picture', role: 'key_visual' }

// [row, from, to, roles or the refusal's words]
const CASES: Case[] = [
  ['Script → Storyboard', 'script', 'storyboard', ['drives']],
  ['Script → Storyboard (refused)', 'script', 'shot', 'Not a target for a script'],
  // Owner ruling 2026-10-13: a script may drive a video straight.
  ['Script → Video', 'script', 'video', ['drives']],
  ['Script → Video (refused)', 'script', 'format_set', 'Not a target for a script'],
  ['Storyboard → Video', 'storyboard', 'video', ['renders']],
  ['Storyboard → Video (refused)', 'storyboard', 'script', 'Not a target for a storyboard'],
  ['Reference → generating node', 'picture', 'script', ['reference']],
  ['Reference → Shot', 'picture', 'shot', ['reference', 'frame', 'layout']],
  ['Reference → not generating (refused)', 'picture', 'note', 'Not a target for a reference'],
  ['Board → generating node', { kind: 'board', purpose: 'location' }, 'sketch', ['input']],
  ['Group → generating node', 'group', 'storyboard', ['input']],
  ['Board → Shot (refused)', 'board', 'shot', 'Not a target for a board'],
  ['Note → generating node', 'note', 'video', ['note']],
  ['Ink group → generating node', 'ink_group', 'script', ['note']],
  ['Document → generating node', 'document', 'format_set', ['context']],
  // features/pt-link-anything.clan: a note, a text or a document feeds one shot.
  ['Note → Shot', 'note', 'shot', ['note']],
  ['Document → Shot', 'document', 'shot', ['context']],
  ['Brand board → generating node', brand, 'script', ['brand']],
  ['Brand board → Shot (refused)', brand, 'shot', 'Not a target for a brand board'],
  ['Frame → Format set (system)', 'generated', 'format_set', ['master'], { system: true }],
  // A key visual is a reference too, and a format set is a generating node.
  ['Key visual → Format set (system)', keyVisual, 'format_set', ['reference', 'master'], { system: true }],
  ['Video → Format set (system)', 'video', 'format_set', ['master'], { system: true }],
  ['Frame → Format set, dragged (refused)', 'generated', 'format_set', 'Made only by Art Director.'],
  ['Any other picture → Format set: a reference, not a master', product, 'format_set', ['reference'], { system: true }],
  ['Image → Shot', 'drawing', 'shot', ['frame', 'layout']],
  ['Frame → Shot', 'generated', 'shot', ['frame', 'layout']],
  ['Drawing → Video (refused)', 'drawing', 'video', 'Not a target for a drawing'],
  ['Sketch area → Frame (system)', 'sketch', 'generated', ['made_from'], { system: true }],
  ['Sketch area → Frame, dragged (refused)', 'sketch', 'generated', 'Made only when a sketch area makes a frame.'],
  ['Ink group → Shot', 'ink_group', 'shot', ['note_on_shot']],
  ['Ink group → Frame (refused)', 'ink_group', 'generated', 'Not a target for an ink group'],
  ['Anything → Reference (refused)', 'script', 'picture', 'A script cannot feed a reference'],
  ['Anything → Product (refused)', 'script', product, 'A script cannot feed a product'],
  ['Anything → Document (refused)', 'note', 'document', 'A note cannot feed a document'],
  ['Anything → Brand board (refused)', 'picture', brand, 'A reference cannot feed a brand board'],
  // features/pt-link-anything.clan: a Film feeds the next thing made as an input (its frames, offered to Claude).
  ['Film → Script', 'video', 'script', ['input']],
  ['Film → Storyboard', 'video', 'storyboard', ['input']],
  ['Film → Film', 'video', 'video', ['input']],
  ['Film → Sketch area', 'video', 'sketch', ['input']],
  ['Film → Shot (refused)', 'video', 'shot', 'A film cannot feed a shot'],
  ['Film → Note (refused)', 'video', 'note', 'A film cannot feed a note'],
  ['Film → Frame (refused)', 'video', 'generated', 'A film cannot feed a frame'],
  // features/brief-node.clan: brief → script/storyboard/video/format_set; a sketch area since features/pt-link-anything.clan.
  ['Brief → Script', 'brief', 'script', ['brief']],
  ['Brief → Storyboard', 'brief', 'storyboard', ['brief']],
  ['Brief → Video', 'brief', 'video', ['brief']],
  ['Brief → Format set', 'brief', 'format_set', ['brief']],
  ['Brief → Sketch area', 'brief', 'sketch', ['brief']],
  ['Brief → Shot (refused)', 'brief', 'shot', 'Not a target for a brief'],
  ['Brief → Frame (refused)', 'brief', 'generated', 'Not a target for a brief'],
  ['Brief → Brief (refused)', 'brief', 'brief', 'A brief cannot feed a brief'],
  ['Anything → Brief (refused)', 'script', 'brief', 'A script cannot feed a brief'],
  // A Brand Clan feeds every generating node, including sketch, and can feed a note's downstream jobs.
  ['Brand Clan → Script', 'brand_clan', 'script', ['brand']],
  ['Brand Clan → Storyboard', 'brand_clan', 'storyboard', ['brand']],
  ['Brand Clan → Video', 'brand_clan', 'video', ['brand']],
  ['Brand Clan → Sketch area', 'brand_clan', 'sketch', ['brand']],
  ['Brand Clan → Format set', 'brand_clan', 'format_set', ['brand']],
  ['Brand Clan → Note', 'brand_clan', 'note', ['brand']],
  ['Anything → Brand Clan (refused)', 'script', 'brand_clan', 'A script cannot feed a brand clan'],
  // features/audio-studio.clan: a radio ad is sound only, and nothing is made from it yet.
  ['Script → Radio ad', 'script', 'radio', ['drives']],
  ['Brief → Radio ad', 'brief', 'radio', ['brief']],
  ['Brand Clan → Radio ad', 'brand_clan', 'radio', ['brand']],
  ['Film → Radio ad', 'video', 'radio', ['input']],
  ['Audio file → Radio ad', { kind: 'media', mediaKind: 'audio' }, 'radio', ['track', 'input', 'like']],
  ['Video file → Radio ad (refused)', { kind: 'media', mediaKind: 'video' }, 'radio', `A video file cannot feed a radio ad. ${RADIO_TAKES}`],
  ['Storyboard → Radio ad (refused)', 'storyboard', 'radio', `A storyboard cannot feed a radio ad. ${RADIO_TAKES}`],
  ['Reference → Radio ad (refused)', 'picture', 'radio', `A reference cannot feed a radio ad. ${RADIO_TAKES}`],
  ['Note → Radio ad (refused)', 'note', 'radio', `A note cannot feed a radio ad. ${RADIO_TAKES}`],
  ['Board → Radio ad (refused)', brand, 'radio', `A brand board cannot feed a radio ad. ${RADIO_TAKES}`],
  ['Radio ad → Film (refused)', 'radio', 'video', 'Nothing is made from a radio ad yet.'],
  ['Radio ad → Reference (refused)', 'radio', 'picture', 'A radio ad cannot feed a reference'],
]

describe('canLink: every row of 3.4', () => {
  it.each(CASES)('%s', (_row, from, to, want, opts) => {
    const got = canLink(from, to, opts)
    if (typeof want === 'string') expect(got).toEqual({ ok: false, reason: want })
    else expect(got).toEqual({ ok: true, roles: want })
  })

  it('the table is 3.4 as written, plus the owner’s Script → Video, Brief, Brand Clan, Brand board → Note, Brief → Sketch, Note → Shot, Film, media file, Radio ad and Set rows: thirty-three rows, four refusals', () => {
    expect(LINK_TABLE.map((r) => r.fromTo)).toEqual([
      'Script → Storyboard', 'Storyboard → Video', 'Script → Video', 'Reference → any generating node, or a Shot', 'Board or group → any generating node',
      'Note, ink group or Document → any generating node', 'Brand board → any generating node', 'Brand board → Note', 'Frame, key visual or Video → Format set',
      'Image, frame or generated picture → Shot', 'Sketch area → Frame', 'Ink group → Shot', 'Brief → Script, Storyboard, Video or Format set',
      'Brief → Sketch area', 'Note or Document → Shot', 'Film → Script, Storyboard, Film or Sketch area', 'Brand Clan → any generating node or Note',
      'Video file → Script, Storyboard, Film, Sketch area or Shot', 'Video file → Storyboard, Film or Shot', 'Audio file → Script or Storyboard', 'Audio file → Film', 'Audio file → Film or Shot',
      'Audio file → Radio ad', 'Audio file → Script, Storyboard, Film, Shot or Radio ad', 'Audio file → Script, Storyboard, Film or Radio ad',
      'Script → Radio ad', 'Brief → Radio ad', 'Brand Clan → Radio ad', 'Film → Radio ad',
      'Reference → Set', 'Brand Clan → Set', 'Set → Storyboard', 'Set → Shot',
    ])
    expect(REFUSALS.map((r) => r.fromTo)).toEqual([
      'Anything → Reference, Product, Document, Media file, Brief, Brand Clan or Brand board', 'Film → anything but a Script, Storyboard, Film, Sketch area, Format set or Radio ad', 'Radio ad → anything', 'A link that would form a loop',
    ])
    expect(LINK_TABLE.find((r) => r.fromTo === 'Sketch area → Frame')!.allowed).toBe('Created by the system only')
  })

  it('a Brand board links into a note as its brand, and nothing else does (UAT round 3 R2-5)', () => {
    expect(canLink({ kind: 'board', purpose: 'brand' }, 'note')).toEqual({ ok: true, roles: ['brand'] })
    expect(canLink('board', 'note').ok).toBe(false)
    expect(canLink('picture', 'note').ok).toBe(false)
  })

  // features/pt-media-inputs.clan: each kind of media file has its own uses; nothing links into one.
  it('a video file feeds as an input or motion, an audio file as a track or a voice, or to be read or copied', () => {
    const video = { kind: 'media', mediaKind: 'video' } as const
    const audio = { kind: 'media', mediaKind: 'audio' } as const
    expect(canLink(video, 'shot')).toEqual({ ok: true, roles: ['input', 'motion'] })
    expect(canLink(video, 'script')).toEqual({ ok: true, roles: ['input'] })
    expect(canLink(video, 'sketch')).toEqual({ ok: true, roles: ['input'] })
    expect(canLink(audio, 'video')).toEqual({ ok: true, roles: ['track', 'voice', 'input', 'like'] })
    expect(canLink(audio, 'shot')).toEqual({ ok: true, roles: ['voice', 'input'] })
    expect(canLink(audio, 'sketch')).toEqual({ ok: false, reason: 'Not a target for an audio file' })
    expect(canLink('script', video)).toEqual({ ok: false, reason: 'A script cannot feed a video file' })
    const g = { nodes: [{ id: 'a', ...audio }, { id: 'b', ...audio }, { id: 'f', kind: 'video' as const }], links: [{ from: 'a', to: 'f', role: 'voice' as const }] }
    expect(checkLink(g, 'b', 'f', 'voice')).toEqual({ ok: false, reason: 'This already has a voice.' })
    expect(checkLink(g, 'a', 'f', 'track')).toEqual({ ok: true })
  })

  // Part 3 (mock 08): a Film takes a track per file, a lane each; a script or storyboard is timed to one.
  it('a Film takes several tracks, one per file; a script takes one', () => {
    const audio = { kind: 'media', mediaKind: 'audio' } as const
    const g = {
      nodes: [{ id: 'a', ...audio }, { id: 'b', ...audio }, { id: 'f', kind: 'video' as const }, { id: 's', kind: 'script' as const }],
      links: [{ from: 'a', to: 'f', role: 'track' as const }, { from: 'a', to: 's', role: 'track' as const }],
    }
    expect(checkLink(g, 'b', 'f', 'track')).toEqual({ ok: true })
    expect(checkLink(g, 'a', 'f', 'track')).toEqual({ ok: false, reason: 'These are already linked.' })
    expect(checkLink(g, 'b', 's', 'track')).toEqual({ ok: false, reason: 'This already has a track.' })
  })

  it('a reference feeds every generating node but a radio ad', () => {
    for (const k of GENERATING_KINDS.filter((x) => x !== 'radio')) expect(canLink('picture', k)).toEqual({ ok: true, roles: ['reference'] })
  })

  it('a film feeds a script, a storyboard, a film or a sketch area, and a format set only as its master', () => {
    const out = (['script', 'storyboard', 'video', 'board', 'sketch', 'picture', 'drawing', 'generated', 'note', 'ink_group', 'group', 'document', 'format_set', 'shot'] as LinkKind[])
      .filter((k) => canLink('video', k, { system: true }).ok)
    expect(out).toEqual(['script', 'storyboard', 'video', 'sketch', 'format_set'])
    expect(canLink('video', 'format_set')).toEqual({ ok: false, reason: 'Made only by Art Director.' })
  })
})

const graph = (nodes: [string, LinkKind, string?][], links: [string, string, LinkRole][] = []): LinkGraph => ({
  nodes: nodes.map(([id, kind, purpose]) => ({ id, kind, ...(purpose ? { purpose } : {}) })),
  links: links.map(([from, to, role]) => ({ from, to, role })),
})

describe('checkLink: the limits', () => {
  it('one script per storyboard', () => {
    const g = graph([['s1', 'script'], ['s2', 'script'], ['sb', 'storyboard']], [['s1', 'sb', 'drives']])
    expect(checkLink(g, 's2', 'sb', 'drives')).toEqual({ ok: false, reason: 'This storyboard already has a script.' })
  })

  it('one script per video, and a script may drive a storyboard and a video at once', () => {
    const g = graph([['s1', 'script'], ['s2', 'script'], ['sb', 'storyboard'], ['v', 'video']], [['s1', 'v', 'drives']])
    expect(checkLink(g, 's2', 'v', 'drives')).toEqual({ ok: false, reason: 'This film already has a script.' })
    expect(checkLink(g, 's1', 'sb', 'drives')).toEqual({ ok: true })
    // The recommended path still works beside it: the storyboard renders the same video.
    const both: LinkGraph = { ...g, links: [...g.links, { from: 's1', to: 'sb', role: 'drives' }] }
    expect(checkLink(both, 'sb', 'v', 'renders')).toEqual({ ok: true })
  })

  it('one storyboard per video, while a storyboard renders many videos', () => {
    const g = graph([['a', 'storyboard'], ['b', 'storyboard'], ['v1', 'video'], ['v2', 'video']], [['a', 'v1', 'renders']])
    expect(checkLink(g, 'b', 'v1', 'renders')).toEqual({ ok: false, reason: 'This film already has a storyboard.' })
    expect(checkLink(g, 'a', 'v2', 'renders')).toEqual({ ok: true })
  })

  it('one master per set', () => {
    const g = graph([['f1', 'generated'], ['v', 'video'], ['set', 'format_set']], [['f1', 'set', 'master']])
    expect(checkLink(g, 'v', 'set', 'master', { system: true })).toEqual({ ok: false, reason: 'This set already has a master.' })
  })

  it('one frame and one layout per shot', () => {
    const g = graph([['a', 'generated'], ['b', 'picture'], ['shot', 'shot']], [['a', 'shot', 'frame']])
    expect(checkLink(g, 'b', 'shot', 'frame')).toEqual({ ok: false, reason: 'This shot already has a frame.' })
    expect(checkLink(g, 'b', 'shot', 'layout')).toEqual({ ok: true })
    const g2 = graph([['a', 'generated'], ['b', 'picture'], ['shot', 'shot']], [['a', 'shot', 'layout']])
    expect(checkLink(g2, 'b', 'shot', 'layout')).toEqual({ ok: false, reason: 'This shot already has a layout.' })
  })

  it('one brand link', () => {
    const g = graph([['b1', 'board', 'brand'], ['b2', 'board', 'brand'], ['s', 'script']], [['b1', 's', 'brand']])
    expect(checkLink(g, 'b2', 's', 'brand')).toEqual({ ok: false, reason: 'This already has a brand board.' })
  })

  it('a radio ad takes one script, one brief and one Brand Clan, and any number of films and audio files', () => {
    const audio = { kind: 'media', mediaKind: 'audio' } as const
    const g: LinkGraph = {
      nodes: [{ id: 's1', kind: 'script' }, { id: 's2', kind: 'script' }, { id: 'v1', kind: 'video' }, { id: 'v2', kind: 'video' }, { id: 'a', ...audio }, { id: 'b', ...audio }, { id: 'r', kind: 'radio' }],
      links: [{ from: 's1', to: 'r', role: 'drives' }, { from: 'v1', to: 'r', role: 'input' }, { from: 'a', to: 'r', role: 'track' }],
    }
    expect(checkLink(g, 's2', 'r', 'drives')).toEqual({ ok: false, reason: 'This radio ad already has a script.' })
    expect(checkLink(g, 'v2', 'r', 'input')).toEqual({ ok: true })
    expect(checkLink(g, 'b', 'r', 'track')).toEqual({ ok: true })
    expect(checkLink(g, 'a', 'r', 'track')).toEqual({ ok: false, reason: 'These are already linked.' })
  })

  it('one brief per node; one brief feeds many nodes (a main film and its cut-down each take their own)', () => {
    const g = graph([['br1', 'brief'], ['br2', 'brief'], ['s', 'script'], ['v', 'video'], ['fs', 'format_set']], [['br1', 's', 'brief']])
    expect(checkLink(g, 'br2', 's', 'brief')).toEqual({ ok: false, reason: 'This already has a brief.' })
    expect(checkLink(g, 'br1', 'v', 'brief')).toEqual({ ok: true })
    expect(checkLink(g, 'br2', 'fs', 'brief')).toEqual({ ok: true })
    expect(checkLink(g, 'br1', 's', 'context')).toEqual({ ok: false, reason: 'A brief feeds a script as brief.' })
  })

  it('a research takes its own slot beside the brief: one of each per node (features/pt-from-napkin-any.clan)', () => {
    const g = graph([['br1', 'brief'], ['rs1', 'brief', 'research'], ['rs2', 'brief', 'research'], ['s', 'script']], [['br1', 's', 'brief']])
    expect(checkLink(g, 'rs1', 's', 'brief')).toEqual({ ok: true })
    const both = graph([['br1', 'brief'], ['br2', 'brief'], ['rs1', 'brief', 'research'], ['rs2', 'brief', 'research'], ['s', 'script']], [['br1', 's', 'brief'], ['rs1', 's', 'brief']])
    expect(checkLink(both, 'rs2', 's', 'brief')).toEqual({ ok: false, reason: 'This already has a research.' })
    expect(checkLink(both, 'br2', 's', 'brief')).toEqual({ ok: false, reason: 'This already has a brief.' })
  })

  it('one input link per board or group, while a node takes many boards', () => {
    const g = graph([['b1', 'board', 'location'], ['b2', 'board', 'character'], ['grp', 'group'], ['s', 'script']], [['b1', 's', 'input'], ['grp', 's', 'input']])
    expect(checkLink(g, 'b1', 's', 'input')).toEqual({ ok: false, reason: 'These are already linked.' })
    expect(checkLink(g, 'b2', 's', 'input')).toEqual({ ok: true })
  })

  it('one link per role on an input port unless the table says Many', () => {
    const g = graph([['sk1', 'sketch'], ['sk2', 'sketch'], ['f', 'generated']], [['sk1', 'f', 'made_from']])
    expect(checkLink(g, 'sk2', 'f', 'made_from', { system: true })).toEqual({ ok: false, reason: 'This already has a made from link.' })
    // Many: references, notes and documents.
    const many = graph([['p1', 'picture'], ['p2', 'picture'], ['n1', 'note'], ['n2', 'note'], ['s', 'script']], [['p1', 's', 'reference'], ['n1', 's', 'note']])
    expect(checkLink(many, 'p2', 's', 'reference')).toEqual({ ok: true })
    expect(checkLink(many, 'n2', 's', 'note')).toEqual({ ok: true })
  })

  it('a three-node loop is refused', () => {
    // A storyboard feeding (by its group) the script that drives it: script → storyboard → … → script.
    const g = graph([['sc', 'script'], ['sb', 'storyboard'], ['grp', 'group'], ['v', 'video']], [['sc', 'sb', 'drives'], ['sb', 'v', 'renders']])
    const loop: LinkGraph = { ...g, links: [...g.links, { from: 'v', to: 'grp', role: 'input' }] }
    // grp → sc would close sc → sb → v → grp → sc.
    expect(checkLink(loop, 'grp', 'sc', 'input')).toEqual({ ok: false, reason: LOOP })
    expect(LOOP).toBe('That would make a loop.')
  })

  it('made_from is refused unless the system makes it', () => {
    const g = graph([['sk', 'sketch'], ['f', 'generated']])
    expect(checkLink(g, 'sk', 'f', 'made_from')).toEqual({ ok: false, reason: 'Made only when a sketch area makes a frame.' })
    expect(checkLink(g, 'sk', 'f', 'made_from', { system: true })).toEqual({ ok: true })
  })

  it('a target with a running job refuses with the job’s line', () => {
    const g = graph([['p', 'picture'], ['v', 'video']])
    const busy = (id: string) => (id === 'v' ? 'The Camera agent is still making clip 4.' : undefined)
    expect(checkLink(g, 'p', 'v', 'reference', { busy })).toEqual({ ok: false, reason: 'The Camera agent is still making clip 4. Link it when that\'s done.' })
    expect(checkLink(g, 'p', 'v', 'reference')).toEqual({ ok: true })
  })

  it('a film feeds a script as an input, once per film, and a set as its master', () => {
    const g = graph([['v', 'video'], ['set', 'format_set'], ['s', 'script'], ['v2', 'video']])
    expect(checkLink(g, 'v', 'set', 'master', { system: true })).toEqual({ ok: true })
    expect(checkLink(g, 'v', 's', 'input')).toEqual({ ok: true })
    expect(checkLink(g, 'v', 's', 'reference')).toEqual({ ok: false, reason: 'A film feeds a script as input.' })
    const linked: LinkGraph = { ...g, links: [{ from: 'v', to: 's', role: 'input' }] }
    expect(checkLink(linked, 'v', 's', 'input')).toEqual({ ok: false, reason: 'These are already linked.' })
    // Many films may feed one script.
    expect(checkLink(linked, 'v2', 's', 'input')).toEqual({ ok: true })
  })

  it('a film into the storyboard that renders it, or the script that drives that storyboard, is a loop', () => {
    const g = graph([['sc', 'script'], ['sb', 'storyboard'], ['v', 'video'], ['other', 'storyboard']], [['sc', 'sb', 'drives'], ['sb', 'v', 'renders']])
    expect(checkLink(g, 'v', 'sb', 'input')).toEqual({ ok: false, reason: LOOP })
    expect(checkLink(g, 'v', 'sc', 'input')).toEqual({ ok: false, reason: LOOP })
    expect(checkLink(g, 'v', 'v', 'input')).toEqual({ ok: false, reason: LOOP })
    expect(checkLink(g, 'v', 'other', 'input')).toEqual({ ok: true })
  })

  it('notes and documents into one shot: many, one per source', () => {
    const g = graph([['n1', 'note'], ['n2', 'note'], ['d', 'document'], ['sh', 'shot']], [['n1', 'sh', 'note']])
    expect(checkLink(g, 'n2', 'sh', 'note')).toEqual({ ok: true })
    expect(checkLink(g, 'd', 'sh', 'context')).toEqual({ ok: true })
    expect(checkLink(g, 'n1', 'sh', 'note')).toEqual({ ok: false, reason: 'These are already linked.' })
  })

  it('a role the pair does not take is refused', () => {
    const g = graph([['sc', 'script'], ['sb', 'storyboard']])
    expect(checkLink(g, 'sc', 'sb', 'renders')).toEqual({ ok: false, reason: 'A script feeds a storyboard as drives.' })
  })
})

// examples/links.json (the contract's cases): the canvas says the same as check.py and clan-store for every pair it can
// draw. A document kind reads as the canvas end it is (a text is a note, a ref a picture, a frame a generated picture).
describe('canLink agrees with examples/links.json', () => {
  const CORE: Record<string, LinkEnd> = {
    ref: { kind: 'picture', role: 'other' }, key: { kind: 'picture', role: 'character' }, text: { kind: 'note' }, ink: { kind: 'ink_group' },
    frame: { kind: 'generated' },
  }
  const end = (kind: string, purpose?: string, mediaKind?: string): LinkEnd =>
    CORE[kind] ?? { kind: kind as LinkKind, ...(purpose ? { purpose } : {}), ...(mediaKind ? { mediaKind: mediaKind as 'video' | 'audio' } : {}) }
  const STRUCTURAL = ['drives', 'renders', 'input', 'note', 'context', 'brand', 'master', 'made_from', 'note_on_shot', 'brief', 'motion', 'voice', 'track', 'like']
  // A reference's own role (character, lighting, …) is `reference` to the rules; frame and layout into a shot are their own.
  const role = (r: string, from: string, to: string): LinkRole =>
    ((from === 'ref' || from === 'key') && !STRUCTURAL.includes(r) && !(to === 'shot' && (r === 'frame' || r === 'layout')) ? 'reference' : r) as LinkRole
  for (const c of cases) {
    it(`${c.from} → ${c.to} as ${c.role}: ${c.ok ? 'allowed' : 'refused'}`, () => {
      const got = canLink(end(c.from, c.board_purpose, c.media_kind), end(c.to), { system: true })
      expect(got.ok && got.roles.includes(role(c.role, c.from, c.to))).toBe(c.ok)
    })
  }
})
