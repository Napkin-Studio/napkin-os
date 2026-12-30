// The whole brief and its pictures for the Set's Producer (features/producer-whole-brief.clan, owner 2026-12-30): what the
// Brief node freezes, what each op is sent, and the fuller read offered to a node taken before. Made-up briefs only.

import { describe, expect, it } from 'vitest'
import type { BriefNode, Link, ProductionDocument } from '../contracts/types'
import { loadJson, makeAjv, SCHEMA } from '../test/schemas'
import { BRIEF_OPS, briefNotice, briefSendRow, freshness, newBrief, withBrief } from './model'
import type { OsBriefRead } from './os'
import { picturesOfBrief, WHOLE_CHARS, wholeOf, wholeParts, wholeText } from './whole'

const hex = (c: string) => c.repeat(64)
const DATA = {
  single_minded_proposition: 'Lumen is what the day starts with.',
  insight: 'People choose their drink at home, early in the day.',
  audience: { value: 'Adults 25 to 40 who start the day at home.' },
  objectives: { commercial: 'Lift trial by 8% in the launch quarter.', behavioural: 'Pick Lumen up on the morning shop.' },
  background: 'A new morning drink, launched in three cities this spring.',
  budget_and_scope: { value: 'Build budget EUR 120,000, all in. One pop-up kiosk of about 6 x 4 m in each city, a sampling team of four, two weekends each.' },
  mandatories: ['Lumen name first', 'Morning moment', "Don't show a gym or a sports drink clich\u00e9"],
  open_questions: ['Power on site in the second city', "The kiosk's final footprint"],
  measurement: 'Samples handed out a day; trial in the weeks after.',
  margin_notes: 'Our margin on this job is 30%.',
  brief_style: { font: 'x' }, layout: 'two-column', review: { state: 'approved' },
  confidential_fields: ['audience'],
  internal_fields: ['margin_notes'],
  reference_assets: [
    { type: 'image', name: 'kiosk-sketch.png', path: 'human/assets/kiosk-sketch.png', label: 'kiosk-sketch.png', sha256: hex('d'), media_type: 'image/png', caption: 'Kiosk front, timber and cream', role: 'material' },
    { type: 'image', name: 'morning-mood.jpg', path: 'human/assets/morning-mood.jpg', label: 'morning-mood.jpg', sha256: hex('e'), media_type: 'image/jpeg' },
    { type: 'file', name: 'rates.csv', path: 'human/assets/rates.csv', label: 'rates.csv', sha256: hex('f') },
    { type: 'image', name: 'no-hash.png', path: 'human/assets/no-hash.png', label: 'no-hash.png' },
  ],
}
const read = (data: unknown = DATA, dataSha256 = `sha256:${hex('b')}`, version = 1): OsBriefRead => ({ documentId: 'doc_brief_first_light', title: 'First Light brief', appId: 'ie.napkin.brief-maker', dataSha256, version, data })

describe('the whole brief', () => {
  it('holds every part but what is marked Internal only, labelled, in the brief\u2019s order, figures whole', () => {
    const w = wholeOf(DATA)!
    expect(w.parts.map((p) => p.path)).toEqual(['single_minded_proposition', 'insight', 'audience', 'objectives.commercial', 'objectives.behavioural', 'background', 'budget_and_scope', 'mandatories', 'open_questions', 'measurement'])
    expect(w.parts.find((p) => p.path === 'budget_and_scope')!.text).toContain('EUR 120,000')
    expect(w.parts.find((p) => p.path === 'objectives.commercial')!.label).toBe('Objectives: commercial')
    expect(JSON.stringify(w)).not.toContain('margin')
    expect(w.parts.filter((p) => p.confidential).map((p) => p.path)).toEqual(['audience'])
    expect(w.cut).toBeUndefined()
  })
  it('is the contract\u2019s example, and the example validates', () => {
    expect(wholeOf(DATA)).toEqual(loadJson('examples/brief-whole.json'))
    const ajv = makeAjv()
    expect(ajv.validate(`${SCHEMA('common')}#/$defs/briefWhole`, wholeOf(DATA)) || ajv.errors).toBe(true)
  })
  it('is cut only at its end, at 40,000 characters, and says so', () => {
    const long = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`part_${i}`, ('word '.repeat(1800)).trim()]))
    const w = wholeOf(long)!
    const chars = w.parts.reduce((n, p) => n + p.text.length, 0)
    expect(WHOLE_CHARS).toBe(40_000)
    expect(chars).toBeLessThanOrEqual(40_000)
    expect(w.cut).toBe(true)
    expect(w.parts.slice(0, 4).every((p) => !p.cut)).toBe(true)
    expect(w.parts.at(-1)!.cut).toBe(true)
    // Build from everything linked reads it all, uncut
    expect(wholeText(wholeParts(long)).length).toBeGreaterThan(50_000)
  })
})

describe('the brief\u2019s own pictures', () => {
  it('are its images with a hash, as links by hash with their caption and role, never a file', () => {
    expect(picturesOfBrief(DATA)).toEqual([
      { sha256: `sha256:${hex('d')}`, label: 'kiosk-sketch.png', caption: 'Kiosk front, timber and cream', role: 'material', media_type: 'image/png' },
      { sha256: `sha256:${hex('e')}`, label: 'morning-mood.jpg', media_type: 'image/jpeg' },
    ])
  })
  it('leave out one marked Internal only', () => {
    expect(picturesOfBrief({ ...DATA, internal_fields: ['reference_assets[0]'] }).map((p) => p.label)).toEqual(['morning-mood.jpg'])
  })
})

describe('the Brief node', () => {
  it('freezes the whole brief and its pictures with the spine, and the document takes them', () => {
    const b = newBrief(read(), 'link')
    expect(b.whole).toEqual(wholeOf(DATA))
    expect(b.pictures).toHaveLength(2)
    const doc = loadJson<ProductionDocument>('examples/document.briefs.json')
    doc.briefs![b.id] = b
    const ajv = makeAjv()
    expect(ajv.validate(SCHEMA('document'), doc) || ajv.errors).toBe(true)
  })
  it('taken before, offers the fuller read as the person\u2019s decision', () => {
    const { whole: _w, pictures: _p, ...old } = newBrief(read(), 'link')
    const b = old as BriefNode
    expect(freshness(b, read())).toBe('changed')
    const n = briefNotice(b, read())!
    expect(n.text).toBe('More of this brief can be read: update?')
    expect(n.detail).toContain('the whole brief and its pictures would change')
    expect(freshness(newBrief(read(), 'link'), read())).toBe('same')
  })
})

describe('what each op is sent', () => {
  const SET = 'set_01K7A0000000000000000000ST'
  function doc(): { d: ProductionDocument; b: BriefNode } {
    const d = loadJson<ProductionDocument>('examples/document.ad.json')
    const b = { ...newBrief(read(), 'link'), id: 'brief_01K7A0000000000000000000W1' }
    d.briefs = { [b.id]: b }
    d.sets = { [SET]: { id: SET } as never }
    const node = Object.keys(d.scripts)[0]
    for (const [i, to] of [{ kind: 'set', id: SET }, { kind: 'script', id: node }].entries()) {
      const l = { id: `link_01K7A00000000000000000WL${i}`, v: 1, field_v: {}, from: { kind: 'brief', id: b.id }, to, role: 'brief' } as Link
      d.links[l.id] = l
    }
    return { d, b }
  }
  it('the Set\u2019s Producer gets the whole brief; every other op\u2019s brief is as it was, byte for byte', () => {
    const { d, b } = doc()
    const plan = withBrief(d, 'set_plan', { kind: 'set', id: SET }, {})
    expect(plan.input.brief!.whole).toEqual(b.whole)
    const { whole: _w, pictures: _p, ...bare } = b
    const before = structuredClone(d)
    before.briefs = { [b.id]: bare as BriefNode }
    const script = Object.keys(d.scripts)[0]
    for (const op of BRIEF_OPS) {
      if (op === 'set_plan') continue
      const now = withBrief(d, op, { kind: 'script', id: script }, {})
      const then = withBrief(before, op, { kind: 'script', id: script }, {})
      expect(JSON.stringify(now.input), op).toBe(JSON.stringify(then.input))
      expect(now.input.brief?.whole, op).toBeUndefined()
    }
  })
  it('the Booth says how much of the whole brief the Producer reads', () => {
    const { d } = doc()
    expect(briefSendRow(d, SET, 'set_plan')!.detail).toMatch(/the whole brief: 10 parts, [\d,]+ characters/)
    expect(briefSendRow(d, SET, 'write')!.detail).not.toContain('whole brief')
  })
})
