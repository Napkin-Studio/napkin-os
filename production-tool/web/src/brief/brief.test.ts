// The Brief node (features/brief-node.clan): the spine projection, canLink, scope (its own link, the
// Script's brief carried upstream, an explicit link overriding it), what a job carries, the update
// notice and its decisions, removal with its card, Start from a brief, and that the spine stays in the
// project (export) but out of Napkin's own record.

import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { BriefNode, JobInput, Link, ProductionDocument } from '../contracts/types'
import { loadJson } from '../test/schemas'
import { MAYA, modelStore } from '../test/model'
import { canLink } from '../canvas/core/links'
import { scopeOf, inputChips } from '../model/scope'
import { removeBrief } from '../doc/remove'
import { BRIEF_SPINE, cutAtWord, isDont, projectSpine, spineLines, spineSummary, withoutInternal } from './spine'
import {
  BRIEF_OPS, briefFeeds, briefFlagsOn, briefForJob, briefNotice, briefOf, briefSendRow, freshness, ignoreBriefFlag, keepVersion, newBrief,
  ctaOf, endLineOf, legalOf, recordBriefFlags, sizesBrief, sizesBriefOf, takeNewer, withBrief, wholeMandatories,
} from './model'
import { osBriefSource, type OsBriefRead } from './os'
import { newId } from '../lib/ulid'
import { briefChoices, carriedBrief, offersStartFromBrief } from './start'

const ex = loadJson<ProductionDocument>('examples/document.ad.json')
const SB = 'storyboard_01K7A000000000000000000012'
const SCRIPT = 'script_01K7A00000000000000000000Z'
const VIDEO = 'video_01K7A000000000000000000027'
const S15 = 'shot_01K7A000000000000000000015'
const SHA = (c: string) => `sha256:${c.repeat(64)}`

/** A Brief Maker brief's data, as GET /data gives it. */
const BRIEF_DATA = {
  project_name: 'First Light',
  insight: 'People choose their drink at home, early in the day.',
  single_minded_proposition: 'Lumen is what the day starts with.',
  audience: 'Adults 25 to 40 who start the day at home.',
  tone_and_world: ['Quiet, warm, unhurried', 'Morning light'],
  desired_response: { think: 'Lumen is for mornings', feel: 'Calm and ready', do: 'Reach for Lumen first' },
  mandatories: ['Lumen name first', 'Morning moment', 'Don’t show a gym', 'Never use a sports-drink cliché'],
  media_roles: ['Film: 30 s hero, 6 s cut-downs'],
  budget_and_scope: '£200k',
  confidential_fields: ['audience'],
}
const read = (data: unknown = BRIEF_DATA, sha = SHA('b'), title = 'First Light brief', version = 1): OsBriefRead => ({ documentId: 'doc-first-light', title, appId: 'ie.napkin.brief-maker', dataSha256: sha, version, data })

const withBrief_ = (d: ProductionDocument, b: BriefNode, ...links: Link[]) => {
  const x = structuredClone(d)
  x.briefs = { ...(x.briefs ?? {}), [b.id]: b }
  for (const l of links) x.links[l.id] = l
  return x
}
let n = 0
const link = (briefId: string, to: Link['to']): Link => ({ id: `link_b${n++}`, v: 1, field_v: {}, from: { kind: 'brief', id: briefId }, to, role: 'brief' })

describe('the spine', () => {
  it('is projected from the brief by one declaration: proposition, audience, tone, feel, mandatories, don’ts, format', () => {
    const { spine, confidential } = projectSpine(BRIEF_DATA)
    expect(spine).toEqual({
      insight: 'People choose their drink at home, early in the day.',
      proposition: 'Lumen is what the day starts with.',
      audience: 'Adults 25 to 40 who start the day at home.',
      tone: 'Quiet, warm, unhurried; Morning light',
      feel: 'Calm and ready',
      mandatories: ['Lumen name first', 'Morning moment'],
      donts: ['Don’t show a gym', 'Never use a sports-drink cliché'],
      format: 'Film: 30 s hero, 6 s cut-downs',
      scope: '£200k',
    })
    // Budget & scope is a spine part since UAT 2026-12-21 (R13), read by the set planner only (opReads); the audience
    // was marked Confidential in Brief Maker.
    expect(withBrief(withBrief_(ex, newBrief(read(), 'link'), link('x', { kind: 'script', id: SCRIPT })), 'write', { kind: 'script', id: SCRIPT }, {}).input.brief?.spine.scope).toBeUndefined()
    expect(confidential).toEqual(['audience'])
  })

  it('keeps every mandatory and don’t whole (UAT 2026-12-21 R25: 6 of 16 kept, each cut at 120 characters)', () => {
    const lines = Array.from({ length: 16 }, (_, i) => `Line ${i}: the structure is designed, built and dismantled by the agency, certified for heat and to French public-venue rules, not a brand space with a meeting room bolted on; C-level guests met at the door.`)
    const { spine } = projectSpine({ mandatories: [...lines, 'Don’t use neon anywhere on the build, inside or out, and never a light box.'] })
    expect(lines[0]!.length).toBeGreaterThan(120)
    expect(spine.mandatories).toEqual(lines)
    expect(spine.donts).toEqual(['Don’t use neon anywhere on the build, inside or out, and never a light box.'])
    expect(spine.mandatories!.some((l) => l.endsWith('…'))).toBe(false)
  })

  it('reads the open questions, the scope and the pictures a person named or gave a role (R13, R15)', () => {
    const { spine } = projectSpine({
      budget_and_scope: 'Design, build and dismantle one cooled structure on the beach.',
      open_questions: ['Footprint of the plot: ask the client.', 'AC power on site?'],
      reference_assets: [
        { type: 'image', name: 'a1.png', label: 'cat-004.png', caption: 'Bamboo slat wall', role: 'texture' },
        { type: 'image', name: 'a2.png', label: 'cat-005.png', role: 'arrival' },
        { type: 'image', name: 'a3.png', label: 'cat-006.png', caption: 'The room at dusk' },
        { type: 'image', name: 'a4.png', label: 'cat-007.png' },
        { type: 'document', name: 'rfp.pdf', label: 'rfp.pdf', caption: 'The RFP' },
      ],
    })
    expect(spine.scope).toBe('Design, build and dismantle one cooled structure on the beach.')
    expect(spine.open_questions).toEqual(['Footprint of the plot: ask the client.', 'AC power on site?'])
    expect(spine.pictures).toEqual(['texture: Bamboo slat wall', 'arrival: cat-005.png', 'The room at dusk'])
    expect(spineSummary(spine)).toBe('scope, 2 open questions, 3 named pictures')
  })

  it('leaves out what the brief does not have, skips unknown fields, reads filled-in fields ({value}) and cuts at a word', () => {
    const { spine } = projectSpine({ single_minded_proposition: { value: 'One line' }, audience: '', surprise: 'x', insight: 'word '.repeat(200) })
    expect(spine.proposition).toBe('One line')
    expect(spine.audience).toBeUndefined()
    expect(spine.insight!.length).toBeLessThanOrEqual(BRIEF_SPINE.insight.max)
    expect(spine.insight!.endsWith('…')).toBe(true)
    expect(projectSpine(null).spine).toEqual({})
    expect(cutAtWord('a b c d e f', 5)).toBe('a b…')
  })

  it('a don’t is a mandatory worded as a prohibition', () => {
    for (const l of ['Don’t show a gym', "don't", 'Do not swear', 'Never shout', 'Avoid blue', 'No children']) expect(isDont(l)).toBe(true)
    for (const l of ['Lumen name first', 'Nobody waits', 'Nevertheless calm']) expect(isDont(l)).toBe(false)
  })

  it('reads as the Booth’s lines and the card’s few words', () => {
    const { spine, confidential } = projectSpine(BRIEF_DATA)
    const lines = spineLines(spine, confidential)
    expect(lines.map((l) => l.label)).toEqual(['Insight', 'Proposition', 'Audience', 'Tone', 'What they should feel', 'Mandatories', 'Don’ts', 'Format', 'Budget & scope'])
    expect(lines.find((l) => l.part === 'audience')!.confidential).toBe(true)
    expect(spineSummary(spine)).toBe('insight, proposition, audience, tone, feel, 2 mandatories, 2 don’ts, format, scope')
  })
})

describe('canLink: brief → script, storyboard, video, format set or sketch area only', () => {
  // A sketch area since features/pt-link-anything.clan (owner 2026-12-11).
  it.each(['script', 'storyboard', 'video', 'format_set', 'sketch'] as const)('brief → %s', (to) => {
    expect(canLink('brief', to)).toEqual({ ok: true, roles: ['brief'] })
  })
  it.each(['shot', 'generated', 'picture', 'note', 'document', 'brief'] as const)('brief → %s is refused', (to) => {
    expect(canLink('brief', to).ok).toBe(false)
  })
})

describe('scope', () => {
  const b1 = { ...newBrief(read(), 'link'), id: 'brief_01K7A0000000000000000000B1' }
  // What a job on a film op carries: the spine without the set planner's own parts (its budget and scope).
  const { scope: _scope, ...jobSpine } = b1.spine
  const b2 = { ...newBrief(read(BRIEF_DATA, SHA('c'), 'First Light DE'), 'link'), id: 'brief_01K7A0000000000000000000B2' }

  it('the chip says the brief\'s own version, as the Brief node does, not Production\'s copy counter (UAT round 4)', () => {
    const v2 = { ...b1, source: { ...b1.source, taken: 1, version: 2 } }
    const d = withBrief_(ex, v2, link(v2.id, { kind: 'script', id: SCRIPT }))
    expect(inputChips(scopeOf(d, SCRIPT))[0].label).toBe('Brief · First Light brief · v2')
  })

  it('a brief linked into the Script is in its scope, and carries on to the Storyboard and Video it drives', () => {
    const d = withBrief_(ex, b1, link(b1.id, { kind: 'script', id: SCRIPT }))
    expect(briefOf(d, SCRIPT)).toMatchObject({ via: 'link', brief: { id: b1.id } })
    expect(inputChips(scopeOf(d, SCRIPT))[0].label).toBe('Brief · First Light brief · v1')
    expect(briefOf(d, SB)).toMatchObject({ via: 'upstream', through: SCRIPT, brief: { id: b1.id } })
    expect(briefOf(d, VIDEO)).toMatchObject({ via: 'upstream', brief: { id: b1.id } })
    // A frame or clip on a shot reads its storyboard's brief.
    expect(briefForJob(d, { kind: 'shot', id: S15 })?.brief.id).toBe(b1.id)
  })

  it('an explicit link downstream overrides the Script’s: one brief per node, the nearest', () => {
    const d = withBrief_(withBrief_(ex, b1, link(b1.id, { kind: 'script', id: SCRIPT })), b2, link(b2.id, { kind: 'video', id: VIDEO }))
    expect(briefOf(d, VIDEO)).toMatchObject({ via: 'link', brief: { id: b2.id } })
    expect(scopeOf(d, VIDEO).filter((i) => i.kind === 'brief').map((i) => i.id)).toEqual([b2.id])
    expect(briefOf(d, SB)?.brief.id).toBe(b1.id)
    expect(briefOf(d, SCRIPT)?.brief.id).toBe(b1.id)
  })

  it('a Format set made from a video reads that video\u2019s brief (also through an ad render); its own link overrides it', () => {
    const fs = (master: { kind: 'video' | 'render' | 'frame'; id: string }, id = 'fset_01K7A0000000000000000000F1') => ({
      id, v: 1, field_v: {}, master, pack: { pack_id: 'p', pack_version: '1' },
    }) as unknown as ProductionDocument['format_sets'][string]
    const d = withBrief_(ex, b1, link(b1.id, { kind: 'script', id: SCRIPT }))
    d.format_sets = { fset_01K7A0000000000000000000F1: fs({ kind: 'video', id: VIDEO }) }
    expect(briefOf(d, 'fset_01K7A0000000000000000000F1')).toMatchObject({ via: 'upstream', through: VIDEO, brief: { id: b1.id } })
    expect(briefSendRow(d, 'fset_01K7A0000000000000000000F1')!.detail).toMatch(/from Film/)
    expect(withBrief(d, 'resize', { kind: 'format_set', id: 'fset_01K7A0000000000000000000F1' }, {}).input.brief?.title).toBe('First Light brief')
    // Through an ad render of the video.
    d.renders = { ...d.renders, render_x: { id: 'render_x', v: 1, field_v: {}, video_id: VIDEO, version: 1, asset: SHA('a'), job_id: 'job_x' } as never }
    d.format_sets = { fset_01K7A0000000000000000000F1: fs({ kind: 'render', id: 'render_x' }) }
    expect(briefOf(d, 'fset_01K7A0000000000000000000F1')?.brief.id).toBe(b1.id)
    // A still's set (a frame master) carries none; an explicit link overrides the video's.
    d.format_sets = { fset_01K7A0000000000000000000F1: fs({ kind: 'frame', id: 'frame_x' }) }
    expect(briefOf(d, 'fset_01K7A0000000000000000000F1')).toBeUndefined()
    d.format_sets = { fset_01K7A0000000000000000000F1: fs({ kind: 'video', id: VIDEO }) }
    const own = withBrief_(d, b2, link(b2.id, { kind: 'format_set', id: 'fset_01K7A0000000000000000000F1' }))
    expect(briefOf(own, 'fset_01K7A0000000000000000000F1')).toMatchObject({ via: 'link', brief: { id: b2.id } })
    expect(scopeOf(own, 'fset_01K7A0000000000000000000F1').filter((i) => i.kind === 'brief')).toHaveLength(1)
  })

  it('Make all sizes reads a brief linked straight to the film\u2019s newest Format set, not the film\u2019s (re-test N2)', () => {
    const fs = (id: string, master: { kind: 'video' | 'render'; id: string }) => ({
      id, v: 1, field_v: {}, master, pack: { pack_id: 'film', pack_version: '1' },
    }) as unknown as ProductionDocument['format_sets'][string]
    const OLD = 'fset_01K7A0000000000000000000F1'
    const NEW = 'fset_01K7A0000000000000000000F2'
    const d = withBrief_(ex, b1, link(b1.id, { kind: 'script', id: SCRIPT }))
    d.format_sets = { [OLD]: fs(OLD, { kind: 'video', id: VIDEO }) }
    // Only the film's own brief: no override, the plan reads the film.
    expect(sizesBriefOf(d, VIDEO)).toBeUndefined()
    const own = withBrief_(d, b2, link(b2.id, { kind: 'format_set', id: OLD }))
    expect(sizesBriefOf(own, VIDEO)).toEqual({ setId: OLD, briefId: b2.id })
    // The plan, on the Film node, reads it from the set (runner extras.briefFrom).
    expect(withBrief(own, 'cutdown', { kind: 'format_set', id: OLD }, {}).input.brief?.title).toBe('First Light DE')
    expect(withBrief(own, 'cutdown', { kind: 'video', id: VIDEO }, {}).input.brief?.title).toBe('First Light brief')
    // Only the newest set decides (owner 2026-11-18): a newer set with no link hands it back to the film's own
    // brief, whatever the older set is linked to; its own link decides; a set of another film never does.
    own.format_sets[NEW] = fs(NEW, { kind: 'video', id: VIDEO })
    expect(sizesBriefOf(own, VIDEO)).toBeUndefined()
    const newer = withBrief_(own, b1, link(b1.id, { kind: 'format_set', id: NEW }))
    expect(sizesBriefOf(newer, VIDEO)).toEqual({ setId: NEW, briefId: b1.id })
    expect(sizesBriefOf(newer, 'video_other')).toBeUndefined()
  })

  it('the sizes\u2019 line is the end line of the brief that drives them (re-test N2)', () => {
    expect(endLineOf({ mandatories: ['Show the lamp in a small bedroom', 'Do not show alcohol', 'End on the line: Lumo. Dein Licht.'] })).toBe('Lumo. Dein Licht.')
    expect(endLineOf({ mandatories: ['End line \u2013 \u201cLumo. Calm, on.\u201d'] })).toBe('Lumo. Calm, on.')
    expect(endLineOf({ mandatories: ["Sign-off: 'Hearth. Every morning.'"] })).toBe('Hearth. Every morning.')
    expect(endLineOf({ mandatories: ['Never show a phone screen'] })).toBeUndefined()
  })

  it('takes a line the brief keeps word for word without labelling it, never the legal line (acceptance run A8)', () => {
    // the model's own wording in the round-4 Copperell brief, and the other forms a brief writes
    expect(endLineOf({ mandatories: ['Bottle is the hero, logo top right', "'Refill. Not landfill.' used word for word"] })).toBe('Refill. Not landfill.')
    expect(endLineOf({ mandatories: ["Use 'Refill. Not landfill.' word for word everywhere"] })).toBe('Refill. Not landfill.')
    // the second acceptance brief's wording
    expect(endLineOf({ mandatories: ['"Refill. Not landfill." word for word, everywhere'] })).toBe('Refill. Not landfill.')
    expect(endLineOf({ mandatories: ['Run \u201cRefill. Not landfill.\u201d verbatim on every piece'] })).toBe('Refill. Not landfill.')
    // the labelled end line still wins, wherever it sits
    expect(endLineOf({ mandatories: ["'Clean, without the plastic.' used word for word", "End line: 'Refill. Not landfill.' (word for word)"] })).toBe('Refill. Not landfill.')
    // the legal or warning line is never the end line, however it is worded
    expect(endLineOf({ mandatories: ["Include 'Keep out of reach of children. Read the label before use.' word for word"] })).toBeUndefined()
    expect(endLineOf({ mandatories: ["Legal: 'Please drink responsibly' word for word"] })).toBeUndefined()
    expect(endLineOf({ mandatories: ["Carry 'Contains caffeine.' verbatim"] })).toBeUndefined()
    expect(endLineOf({ mandatories: ['Keep the logo word for word as supplied'] })).toBeUndefined()
    // UAT 2026-11-18, U6: it pre-filled 'must be "Quietboil. Let them sleep.'.
    expect(endLineOf({ mandatories: ['End line must be "Quietboil. Let them sleep."'] })).toBe('Quietboil. Let them sleep.')
    expect(endLineOf({ mandatories: ['The end line should read: Quietboil. Let them sleep.'] })).toBe('Quietboil. Let them sleep.')
    expect(endLineOf({ mandatories: ["Tagline is 'Hearth's best. Every morning.' in white"] })).toBe("Hearth's best. Every morning.")
    expect(endLineOf(undefined)).toBeUndefined()
    const fs = (id: string) => ({ id, v: 1, field_v: {}, master: { kind: 'video', id: VIDEO }, pack: { pack_id: 'film', pack_version: '1' } }) as unknown as ProductionDocument['format_sets'][string]
    const NEW = 'fset_01K7A0000000000000000000F2'
    const d = withBrief_(ex, b1, link(b1.id, { kind: 'script', id: SCRIPT }))
    // No set yet: the film's own brief.
    expect(sizesBrief(d, VIDEO)?.id).toBe(b1.id)
    d.format_sets = { [NEW]: fs(NEW) }
    const linked = withBrief_(d, b2, link(b2.id, { kind: 'format_set', id: NEW }))
    expect(sizesBrief(linked, VIDEO)?.id).toBe(b2.id)
  })

  it('no brief: nothing in scope, and a job is sent exactly as before', () => {
    const input: JobInput = { script: 'A runner at dawn.', targetS: 15 }
    const out = withBrief(ex, 'shot_list', { kind: 'storyboard', id: SB }, input)
    expect(out.input).toBe(input)
    expect(out.rows).toEqual([])
    expect(briefOf(ex, SB)).toBeUndefined()
  })

  it('a job on a director-backed op carries the spine (title and spine only) and an inputs row; other ops do not', () => {
    const d = withBrief_(ex, b1, link(b1.id, { kind: 'script', id: SCRIPT }))
    const out = withBrief(d, 'frame', { kind: 'shot', id: S15 }, { text: 'wide' })
    expect(out.input.brief).toEqual({ title: 'First Light brief', spine: jobSpine })
    expect(Object.keys(out.input.brief!)).toEqual(['title', 'spine'])
    expect(out.rows).toEqual([{ kind: 'brief', ref: b1.id, link_id: expect.any(String), used_as: 'brief (from its script)', included: true, text: 'First Light brief v1' }])
    for (const op of BRIEF_OPS) expect(withBrief(d, op, { kind: 'shot', id: S15 }, {}).input.brief).toBeTruthy()
    for (const op of ['view', 'stitch', 'upscale', 'cutout'] as const) expect(withBrief(d, op, { kind: 'shot', id: S15 }, {}).input.brief).toBeUndefined()
  })

  it('a canvas Generate reads the project\'s only brief; with two it reads none; a frame edit inside a picture reads its shot\'s (pt-dex-context)', () => {
    const GROUP = { kind: 'group', id: 'node_01K7A0000000000000000000G1' } as const
    const one = withBrief_(ex, b1)
    const out = withBrief(one, 'generate', GROUP, { text: 'a lamp' })
    expect(out.input.brief).toEqual({ title: 'First Light brief', spine: jobSpine })
    expect(out.rows).toEqual([{ kind: 'brief', ref: b1.id, used_as: "brief (the project's)", included: true, text: 'First Light brief v1' }])
    // Only Generate falls back to it: a view on the same canvas reads none.
    expect(withBrief(one, 'view', GROUP, {}).input.brief).toBeUndefined()
    expect(withBrief(withBrief_(one, b2), 'generate', GROUP, {}).input.brief).toBeUndefined()
    expect(withBrief(ex, 'generate', GROUP, {}).input.brief).toBeUndefined()
    // A region_edit on a storyboard frame reads the brief its shot reads (the relay keeps its don'ts only).
    const linked = withBrief_(ex, b1, link(b1.id, { kind: 'script', id: SCRIPT }))
    expect(withBrief(linked, 'region_edit', { kind: 'shot', id: S15 }, {}).input.brief?.title).toBe('First Light brief')
  })

  // features/pt-link-anything.clan: a Brief linked into a sketch area goes with that area's Generate, as a Script's jobs
  // carry theirs, even with a second brief in the project (no "project's only brief" guess).
  it('a sketch area\'s Generate carries the brief linked into it', () => {
    const SKETCH = 'sketch_01K7A000000000000000000021'
    const d = withBrief_(withBrief_(ex, b2), b1, link(b1.id, { kind: 'sketch', id: SKETCH }))
    const out = withBrief(d, 'generate', { kind: 'sketch', id: SKETCH }, { text: 'a lamp' }, [{ kind: 'sketch', id: SKETCH }])
    expect(out.input.brief).toEqual({ title: 'First Light brief', spine: jobSpine })
    expect(out.rows[0]).toMatchObject({ kind: 'brief', ref: b1.id, included: true })
    expect(withBrief(d, 'generate', { kind: 'sketch', id: SKETCH }, {}).input.brief?.title).toBe('First Light brief')
  })

  it('"What Dex will send" lists it, with where it comes from', () => {
    const d = withBrief_(ex, b1, link(b1.id, { kind: 'script', id: SCRIPT }))
    expect(briefSendRow(d, SB)).toEqual({
      key: `brief:${b1.id}`, briefId: b1.id, label: 'Brief · First Light brief · v1', via: 'upstream',
      detail: 'insight, proposition, audience, tone, feel, 2 mandatories, 2 don’ts, format · from Script · First Light',
    })
    expect(briefSendRow(d, SCRIPT)!.detail.endsWith('· linked')).toBe(true)
    expect(briefFeeds(d, b1.id)).toEqual([{ kind: 'script', id: SCRIPT }])
  })

  it('a card’s delete takes the copy out with its links and the marks it caused; the brief in Brief Maker is untouched', () => {
    const d = withBrief_(ex, b1, link(b1.id, { kind: 'script', id: SCRIPT }))
    d.stale.stale_x = { id: 'stale_x', v: 1, field_v: {}, target: { kind: 'script', id: SCRIPT }, caused_by: { kind: 'brief', id: b1.id }, reason: 'The brief changed' }
    const r = removeBrief(d, b1.id)
    expect(d.briefs?.[b1.id]).toBeUndefined()
    expect(Object.values(d.links).some((l) => l.from.kind === 'brief')).toBe(false)
    expect(d.stale.stale_x).toBeUndefined()
    expect(r.ids).toEqual([b1.id])
  })
})

describe('Brief changed: update?', () => {
  const newer = { ...BRIEF_DATA, single_minded_proposition: 'Lumen is the first thing you reach for.', tone_and_world: ['Bright, brisk'] }

  it('is offered only when the brief’s data changed, and not again for a version kept', () => {
    const b = newBrief(read(), 'link')
    expect(freshness(b, read())).toBe('same')
    expect(briefNotice(b, read())).toBeNull()
    const notice = briefNotice(b, read(newer, SHA('e'), 'First Light brief', 2))!
    expect(notice).toMatchObject({ text: 'Brief changed: update?', changes: ['proposition', 'tone'], detail: 'Proposition and tone changed in Brief Maker (now v2).' })
    expect(freshness({ ...b, source: { ...b.source, kept: SHA('e') as never } }, read(newer, SHA('e')))).toBe('kept')
  })

  it('a copy frozen when the spine was cut is offered the same brief read more fully, until the person keeps it (R25)', () => {
    const data = { ...BRIEF_DATA, mandatories: [...BRIEF_DATA.mandatories, ...Array.from({ length: 8 }, (_, i) => `Build rule ${i}`)] }
    const b = newBrief(read(data), 'link')
    const cut = { ...b, spine: { ...b.spine, mandatories: b.spine.mandatories!.slice(0, 6) } }
    expect(freshness(b, read(data))).toBe('same')
    expect(freshness(cut, { dataSha256: SHA('b') })).toBe('same') // without the brief's words, nothing to compare
    expect(freshness(cut, read(data))).toBe('changed')
    expect(briefNotice(cut, read(data))).toMatchObject({ text: 'More of this brief can be read: update?', changes: ['mandatories'] })
    expect(freshness({ ...cut, source: { ...cut.source, kept: SHA('b') as never } }, read(data))).toBe('same')
  })

  it('updating is the person’s decision: one update_from_brief decision, then what it feeds is marked out of date; keeping is one decision too', async () => {
    const s = modelStore()
    await s.create(MAYA, 'Brief project')
    const d0 = s.get() as unknown as ProductionDocument
    const script = Object.keys(d0.scripts)[0]
    const b = newBrief(read(), 'link')
    await s.change((d) => {
      d.briefs ??= {}
      d.briefs[b.id] = b
      const l = { ...link(b.id, { kind: 'script', id: script }), id: newId('link') }
      d.links[l.id] = l
    }, { action: 'seed', quiet: true })
    // Keep this version: the notice goes, one decision.
    await keepVersion(s, b.id, read(newer, SHA('e')))
    expect((s.get() as unknown as ProductionDocument).briefs![b.id].source.kept).toBe(SHA('e'))
    expect(briefNotice((s.get() as unknown as ProductionDocument).briefs![b.id], read(newer, SHA('e')))).toBeNull()
    // It changes again: offered again; take it.
    const again = read(newer, SHA('f'), 'First Light brief (2)', 3)
    expect(briefNotice((s.get() as unknown as ProductionDocument).briefs![b.id], again)).not.toBeNull()
    await takeNewer(s, b.id, again)
    const d = s.get() as unknown as ProductionDocument
    expect(d.briefs![b.id]).toMatchObject({ title: 'First Light brief (2)', source: { taken: 2, version: 3, data_sha256: SHA('f') }, spine: { proposition: 'Lumen is the first thing you reach for.', tone: 'Bright, brisk' } })
    expect(d.briefs![b.id].source.kept).toBeUndefined()
    const marks = Object.values(d.stale).filter((m) => m.caused_by.kind === 'brief')
    expect(marks.map((m) => m.target.id).sort()).toEqual([script, ...Object.keys(d.storyboards), ...Object.keys(d.videos)].sort())
    expect(marks[0].reason).toBe('The brief changed (v1 → v3): proposition, tone.')
    const chain = (await s.chain()).map((e) => e.action)
    expect(chain).toContain('keep the brief “First Light brief” v1')
    expect(chain).toContain('update_from_brief “First Light brief (2)” v3')
    // Nothing was made again by itself.
    expect(Object.keys(d.jobs)).toHaveLength(0)
  })
})

describe('the Review flags', () => {
  it('a job that breaks a line becomes Jude\u2019s check on its node, one decision, never a block; once per job; Ignore takes the mark away', async () => {
    const s = modelStore()
    await s.create(MAYA, 'Flags')
    const d0 = s.get() as unknown as ProductionDocument
    const video = Object.keys(d0.videos)[0]
    const b = newBrief(read(), 'link')
    const jobId = newId('job')
    await s.change((d) => {
      d.briefs ??= {}
      d.briefs[b.id] = b
      d.jobs[jobId] = {
        id: jobId, v: 1, field_v: {}, op: 'cutdown', state: 'completed', node: { kind: 'video', id: video }, started_by: `human:${MAYA.id}`,
        tenant_id: MAYA.tenant_id, nonce: 'n_brief0001', crew: 'dex', parent_ids: [], input_hashes: [], created_at: '2026-11-17T10:00:00Z',
        inputs: [{ kind: 'brief', ref: b.id, used_as: 'brief', included: true }],
      }
    }, { action: 'seed', quiet: true })
    const job = { jobId, director: { model: 'm', promptVersion: 'cutter.v2', rationale: 'r', output: { briefFlags: [{ kind: 'mandatory', line: 'Lumen name first', note: 'The 6 s cut has no shot with the Lumen name.' }] } } }
    const made = await recordBriefFlags(s, job as never)
    expect(made).toHaveLength(1)
    let d = s.get() as unknown as ProductionDocument
    expect(d.checks[made[0].id]).toMatchObject({ crew: 'jude', result: 'flag', reason_code: 'brief_mandatory', brief_id: b.id, target: { kind: 'video', id: video }, job_id: jobId })
    expect(briefFlagsOn(d, video)).toHaveLength(1)
    expect(await recordBriefFlags(s, job as never)).toEqual([]) // once per job
    const jude = (await s.chain()).filter((e) => e.agent === 'jude')
    expect(jude.map((e) => e.action)).toEqual(['flag a line of the brief \u201cFirst Light brief\u201d v1'])
    await ignoreBriefFlag(s, made[0].id, `human:${MAYA.id}`)
    d = s.get() as unknown as ProductionDocument
    expect(briefFlagsOn(d, video)).toEqual([])
    expect(d.checks[made[0].id].ignored?.by).toBe(`human:${MAYA.id}`)
  })
})

describe('the OS source', () => {
  it('lists the agency’s briefs and reads one with its hash; off the OS it is not available', async () => {
    const calls: string[] = []
    const fake = async (url: string) => {
      calls.push(url)
      const body = url.endsWith('/api/session') ? { tenant: 't1' }
        : url.includes('/library?') ? { items: [{ path: 'doc-a', app_id: 'ie.napkin.brief-maker', title: 'A', updated_at: '2026-11-17T10:00:00Z', client: { name: 'Lumen' } }, { path: 'doc-b', app_id: 'ie.napkin.deck-maker', title: 'B', updated_at: 'x', client: null }] }
          : { path: 'doc-a', title: 'A', app_id: 'ie.napkin.brief-maker', data_sha256: SHA('a'), version: 2, data: BRIEF_DATA }
      return new Response(JSON.stringify(body), { status: 200 })
    }
    const src = osBriefSource('', fake)
    expect(await src.available()).toBe(true)
    expect(await src.list()).toEqual([{ documentId: 'doc-a', title: 'A', updatedAt: '2026-11-17T10:00:00Z', client: { name: 'Lumen' } }])
    expect(await src.read('doc-a')).toMatchObject({ documentId: 'doc-a', dataSha256: SHA('a'), version: 2 })
    expect(calls).toContain('/api/t/t1/library?app=ie.napkin.brief-maker')
    expect(calls).toContain('/api/t/t1/d/doc-a/data')
    expect(src.openUrl('doc-a')).toBe('/?open=doc-a')
    const off = osBriefSource('', async () => new Response('', { status: 404 }))
    expect(await off.available()).toBe(false)
    await expect(off.list()).rejects.toThrow('not signed in')
  })
})

describe('confidentiality', () => {
  it('the spine stays in the project (the agency and the client see it) and leaves the browser only as JobInput.brief', () => {
    const b = newBrief(read(), 'link')
    const d = withBrief_(ex, b, link(b.id, { kind: 'script', id: SCRIPT }))
    // In the document the export packs: all of it, Confidential parts too.
    expect(JSON.stringify(d.briefs)).toContain('Adults 25 to 40')
    expect(d.briefs![b.id].confidential).toEqual(['audience'])
    // A job carries the spine, never the brief's other parts (budget) or its confidential list.
    const job = withBrief(d, 'write', { kind: 'script', id: SCRIPT }, {}).input
    expect(JSON.stringify(job)).not.toContain('200k')
    expect(JSON.stringify(job)).not.toContain('confidential')
  })
})

describe('Start from a brief: the data path', () => {
  const src = (ok: boolean, items: { documentId: string; title: string; updatedAt: string }[] = []) => ({
    available: async () => ok, list: async () => items, read: async () => read(), openUrl: (id: string) => `/?open=${id}`,
  })
  it('is offered only where Napkin\u2019s briefs are readable (no flag since features/config-defaults.clan)', async () => {
    expect(await offersStartFromBrief(src(true))).toBe(true)
    expect(await offersStartFromBrief(src(false))).toBe(false)
  })
  it('lists the briefs newest first, and says what to do when there are none', async () => {
    const got = await briefChoices(src(true, [{ documentId: 'doc-a', title: 'A', updatedAt: '2026-11-01' }, { documentId: 'doc-b', title: 'B', updatedAt: '2026-11-17' }]))
    expect(got.items.map((i) => i.documentId)).toEqual(['doc-b', 'doc-a'])
    expect((await briefChoices(src(true))).empty).toMatch(/Brief Maker/)
  })
  it('a project spun off from Brief Maker makes its Brief node from the brief it carries, not from the OS', () => {
    const from = { document_id: 'doc-first-light', data_sha256: SHA('b'), title: ' First Light ', version: 2 }
    expect(carriedBrief(from, { 'doc-first-light': BRIEF_DATA })).toEqual({
      documentId: 'doc-first-light', title: 'First Light', appId: 'ie.napkin.brief-maker', dataSha256: SHA('b'), version: 2, data: BRIEF_DATA,
    })
    // nothing carried under the parent's id: nothing to bring (the hoisted research of the brief is not the brief)
    expect(carriedBrief(from, { 'doc-research': BRIEF_DATA })).toBeNull()
    expect(carriedBrief(from, undefined)).toBeNull()
    expect(carriedBrief({ ...from, title: '' }, { 'doc-first-light': {} })?.title).toBe('Brief')
  })
  it('a spun-off Brief node is titled with the brief’s own name, not the Production project’s (features/pt-upstream-node-open.clan)', () => {
    // The OS names the project '<brief> · Production' (app/src/shell/docTitle.ts spinoffTitle).
    const from = { document_id: 'doc-first-light', data_sha256: SHA('b'), title: 'Dawn launch · Production', version: 1 }
    expect(carriedBrief(from, { 'doc-first-light': BRIEF_DATA })?.title).toBe('First Light')
    expect(carriedBrief(from, { 'doc-first-light': { ...BRIEF_DATA, project_name: { value: 'First Light, boxed' } } })?.title).toBe('First Light, boxed')
    // a brief with no name of its own: the project's title without the word the OS added
    expect(carriedBrief(from, { 'doc-first-light': { insight: 'x' } })?.title).toBe('Dawn launch')
  })
  it('the ?brief= arrival hop is gone', () => {
    const files = ['../main.tsx', './start.ts', '../stages/Character.tsx']
    for (const f of files) expect(readFileSync(new URL(f, import.meta.url), 'utf8'), f).not.toMatch(/briefSpinoffOf|holdBriefSpinoff|withoutBriefSpinoff|useBriefSpinoff|\?brief=/)
    expect(existsSync(new URL('./useBriefSpinoff.ts', import.meta.url))).toBe(false)
  })
})

describe('the legal line when a mandatory only mentions legal (UAT 2026-11-23: the Tidewell card read "Cornish")', () => {
  const LINE = 'Contains naturally occurring sea minerals. Enjoy as part of a balanced diet.'
  // As the run locked it (brief-final), and as the first draft put it, with the Cornish note ahead of the Include.
  const LOCKED = [
    'The can is the hero, with the logo bottom left.', 'No real, recognisable faces (lookalike issue last year).', 'Never show the product with alcohol in shot.',
    `Include: "${LINE}"`, "Use 'Cornish' only once legal has cleared it.", 'Health and environmental wording must meet the CAP Code, the GB register and substantiation rules.',
  ]
  const DRAFT = [
    'the can must be the hero, logo bottom left.', 'Never show it with alcohol in shot.', 'Minerals from the Cornish coast (legal is checking the word "Cornish")', `Include "${LINE}"`,
  ]
  it('takes the Include sentence, never the stray quoted word', () => {
    expect(legalOf({ mandatories: LOCKED })).toBe(LINE)
    expect(legalOf({ mandatories: DRAFT })).toBe(LINE)
    expect(legalOf({ mandatories: [...DRAFT].reverse() })).toBe(LINE)
  })
  it('a quoted word near "legal" alone is no legal line', () => {
    expect(legalOf({ mandatories: ['Minerals from the Cornish coast (legal is checking the word "Cornish")', "Use 'Cornish' only once legal has cleared it."] })).toBeUndefined()
  })
})

describe('the legal line a brief carries (UAT 2026-11-24: the Ferncliff caffeine line was missed)', () => {
  const CAFFEINE = 'Contains caffeine. Not recommended for children or pregnant women.'
  // The real Ferncliff mandatory, with its tail: the quoted words only go on the card.
  const FERNCLIFF = `Include '${CAFFEINE}' To confirm: the wording against GB rules, which exempt drinks with 'coffee' in the name from the high-caffeine label.`
  const spine = (...mandatories: string[]) => ({ mandatories })

  it('takes the quoted words of an "Include \'…\'" mandatory, never its "To confirm" tail', () => {
    expect(legalOf(spine('No real people\'s faces on posters', FERNCLIFF))).toBe(CAFFEINE)
    expect(legalOf(spine(`Include '${CAFFEINE}' To confirm: ...`))).toBe(CAFFEINE)
    expect(legalOf(spine(`Include '${CAFFEINE}'`))).toBe(CAFFEINE)
  })
  it('finds "must carry", "Carry:" and alcohol or health warnings', () => {
    expect(legalOf(spine('The film must carry "Please enjoy responsibly."'))).toBe('Please enjoy responsibly.')
    expect(legalOf(spine('Carry: Contains alcohol. 18+ only.'))).toBe('Contains alcohol. 18+ only.')
    expect(legalOf(spine('Show the health warning: Not recommended for people with a heart condition.'))).toBe('Not recommended for people with a heart condition.')
  })
  it('still reads the old phrasings, and an ordinary or end-line mandatory is not a legal line', () => {
    expect(legalOf(spine('Legal: Please drink responsibly. 18+ only.'))).toBe('Please drink responsibly. 18+ only.')
    expect(legalOf(spine('Terms apply. See hollowoak.example'))).toBe('Terms apply. See hollowoak.example')
    expect(legalOf(spine("Include 'Flat out good.' as the end line", 'Include the can on every poster', 'No caffeine hype in the tone'))).toBeUndefined()
    expect(legalOf(undefined)).toBeUndefined()
  })
})

describe('a route\'s brief whose quoted lines were cut at their full stops (UAT acceptance A54)', () => {
  // As the Territories route carried them: each quoted line split into two items.
  const route = ['The bottle is the hero', 'COPPERELL wordmark, always top right', "'Keep out of reach of children.", "Read the label before use.'", "'Refill.", "Not landfill.' used word for word"]
  it('puts each quoted line back together, and leaves the rest as it is', () => {
    expect(wholeMandatories(route)).toEqual(['The bottle is the hero', 'COPPERELL wordmark, always top right', "'Keep out of reach of children. Read the label before use.'", "'Refill. Not landfill.' used word for word"])
    expect(wholeMandatories(["Keep it out of children's reach", 'Show the can'])).toEqual(["Keep it out of children's reach", 'Show the can'])
    expect(wholeMandatories(undefined)).toEqual([])
  })
  it('so the end line and the legal line are found', () => {
    expect(endLineOf({ mandatories: route })).toBe('Refill. Not landfill.')
    expect(legalOf({ mandatories: route })).toBe('Keep out of reach of children. Read the label before use.')
  })
})

describe('a part marked Internal only', () => {
  const SECRET = 'ZZ-INTERNAL-PRICE-FLOOR'
  const data = { ...BRIEF_DATA, insight: SECRET, mandatories: ['Lumen name first', `${SECRET} m`], internal_fields: ['insight', 'mandatories[1]'] }

  it('never reaches the spine, and the rest of the brief still does', () => {
    const { spine, confidential } = projectSpine(data)
    expect(JSON.stringify(spine)).not.toContain(SECRET)
    expect(spine.insight).toBeUndefined()
    expect(spine.mandatories).toEqual(['Lumen name first'])
    expect(spine.audience).toBe(BRIEF_DATA.audience)
    expect(confidential).toEqual(['audience'])
    expect(data.insight).toBe(SECRET)
  })

  it('leaves a brief without internal_fields exactly as it was', () => {
    expect(withoutInternal(BRIEF_DATA)).toBe(BRIEF_DATA)
    expect(projectSpine(BRIEF_DATA).spine.insight).toBe(BRIEF_DATA.insight)
  })
})

describe('a brief\'s call to action (#548)', () => {
  it('is read by its label only', () => {
    expect(ctaOf({ mandatories: ['No apples', 'Call to action: Book your table'] })).toBe('Book your table')
    expect(ctaOf({ mandatories: ["CTA: 'Find a shop near you.'"] })).toBe('Find a shop near you.')
    expect(ctaOf({ mandatories: ['The call to action is "Come and see"'] })).toBe('Come and see')
    expect(ctaOf({ mandatories: ['End line: Refill.', 'Every piece carries a call to action', 'Legal: 18+ only.'] })).toBeUndefined()
    expect(ctaOf(undefined)).toBeUndefined()
  })
})
