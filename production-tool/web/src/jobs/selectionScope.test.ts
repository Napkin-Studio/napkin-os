// Canvas Generate reads the scope of the selection (features/claude-layer.clan item 1), and picture ops read the brand's
// imagery and palette before its tone (item 2). A canvas Generate's job runs on a node nothing links into
// ({kind:'group', id: jobId}), so before this its linked notes, brief, Brand Clan and documents never reached Dex.

import { describe, expect, it } from 'vitest'
import type { BrandClanNode, Link, LinkEndpoint, ProductionDocument } from '../contracts/types'
import { loadJson } from '../test/schemas'
import { newBrandClan } from '../brandClan/model'
import { withBrief } from '../brief/model'
import { briefTrayRow } from '../stages/trayScope'
import { brandRows, withContext } from './context'

const ad = loadJson<ProductionDocument>('examples/document.ad.json')
const briefs = loadJson<ProductionDocument>('examples/document.briefs.json')
const JOB: LinkEndpoint = { kind: 'group', id: 'job_01K7A00000000000000000JOB1' }
const PIC: LinkEndpoint = { kind: 'frame', id: 'node_pic1' }
const PIC2: LinkEndpoint = { kind: 'frame', id: 'node_pic2' }
const B1 = 'brief_01K7A0000000000000000000B1'
const B2 = 'brief_01K7A0000000000000000000B2'
const ROUTE = 'brief_01K7A0000000000000000000B3'

let n = 0
const link = (from: Link['from'], to: Link['to'], role: Link['role']): Link => ({ id: `link_sel${String(n++).padStart(22, '0')}`, v: 1, field_v: {}, from, to, role })
const withLinks = (d: ProductionDocument, ...links: Link[]) => {
  const x = structuredClone(d)
  for (const l of links) x.links[l.id] = l
  return x
}
const clan = (name: string, id: string): BrandClanNode => ({
  ...newBrandClan({
    documentId: `doc-${name}`, path: `doc-${name}`, name, version: 1, client: { id: 'cli_x', name: 'X' },
    data: { name, voice: { tone: 'Warm, plain and a little dry; never jokey, never loud, always kind to the reader and their time.'.repeat(3) }, imagery: { style: 'Soft daylight.', bans: ['no cars'] }, visual: { colours: [{ id: 'c', name: 'Coral', hex: '#FF6F59', role: 'accent' }] } },
  }, 'pick'),
  id,
})
const withClans = (d: ProductionDocument, nodes: BrandClanNode[], ...links: Link[]) => {
  const x = withLinks(d, ...links)
  x.brand_clans = { ...(x.brand_clans ?? {}), ...Object.fromEntries(nodes.map((c) => [c.id, c])) }
  return x
}

describe('a canvas Generate reads what is linked into the selection (item 1)', () => {
  it('a Brand Clan linked to a selected generated picture reaches the job; without the selection it does not', () => {
    const zero = clan('Zero', 'bclan_01K7A0000000000000000000Z1')
    const d = withClans(ad, [zero], link({ kind: 'brand_clan', id: zero.id }, PIC, 'brand'))
    expect(withContext(d, 'generate', JOB, { text: 'a cottage' }).input.context?.some((c) => c.title?.startsWith('Zero'))).toBeFalsy()
    const out = withContext(d, 'generate', JOB, { text: 'a cottage' }, {}, [], [PIC])
    expect(out.input.context!.filter((c) => c.title?.startsWith('Zero')).map((c) => c.kind)).toEqual(['imagery', 'imagery', 'palette', 'brand_rule'])
    expect(out.rows.some((r) => r.ref === zero.id && r.used_as === 'Brand Clan brand imagery')).toBe(true)
  })

  it('two different Brand Clans linked straight to the selection: neither goes, and a row says so', () => {
    const a = clan('Zero', 'bclan_01K7A0000000000000000000Z1')
    const b = clan('Summer', 'bclan_01K7A0000000000000000000S1')
    const d = withClans(ad, [a, b], link({ kind: 'brand_clan', id: a.id }, PIC, 'brand'), link({ kind: 'brand_clan', id: b.id }, PIC2, 'brand'))
    const out = withContext(d, 'generate', JOB, { text: 'a cottage' }, {}, [], [PIC, PIC2])
    expect(out.input.context?.some((c) => c.title?.startsWith('Zero') || c.title?.startsWith('Summer'))).toBeFalsy()
    expect(out.rows).toContainEqual({ kind: 'brand', used_as: 'no Brand Clan: the selection links 2 Brand Clans', included: false })
    expect(brandRows(d, 'generate', JOB, { text: 'x' }, {}, [PIC, PIC2]).some((r) => r.key)).toBe(false)
  })

  it('a note linked to a selected picture reaches the context as a linked note, with its row', () => {
    const d = structuredClone(ad)
    d.texts = { text_01K7A0000000000000000000N1: { id: 'text_01K7A0000000000000000000N1', v: 1, field_v: {}, node: 'el_n', words: 'Keep the bench in shot.' } } as never
    const d2 = withLinks(d, link({ kind: 'text', id: 'text_01K7A0000000000000000000N1' }, PIC, 'note'))
    const notes = (r: ReturnType<typeof withContext>) => (r.input.context ?? []).filter((c) => c.kind === 'note')
    expect(notes(withContext(d2, 'generate', JOB, { text: 'a park' }))).toEqual([])
    const out = withContext(d2, 'generate', JOB, { text: 'a park' }, {}, [], [PIC])
    expect(out.input.text).toBe('a park') // the person's own words only (features/pt-context-budgets.clan)
    expect(notes(out)).toEqual([{ kind: 'note', title: 'Linked note', text: 'Keep the bench in shot.' }])
    expect(out.rows).toContainEqual(expect.objectContaining({ kind: 'text', ref: 'text_01K7A0000000000000000000N1', used_as: 'note' }))
  })

  it('a document with an excerpt linked to the selection reaches the context as background', () => {
    const d = withLinks(ad, link({ kind: 'document', id: 'doc_01K7A000000000000000000008' }, PIC, 'context'))
    const out = withContext(d, 'generate', JOB, { text: 'x' }, {}, [], [PIC])
    expect(out.input.context).toContainEqual({ kind: 'document', title: 'Lumen brand book', text: 'Logo clear space: one cap height on every side.' })
  })

  it('one brief in the selection goes; two give none and a row; none falls back to the project rule', () => {
    const one = withLinks(briefs, link({ kind: 'brief', id: B1 }, PIC, 'brief'))
    const got = withBrief(one, 'generate', JOB, {}, [PIC])
    expect(got.input.brief?.title).toBe('First Light brief')
    expect(got.rows).toEqual([expect.objectContaining({ kind: 'brief', ref: B1, used_as: 'brief (linked to the selection)', included: true })])

    const two = withLinks(briefs, link({ kind: 'brief', id: B1 }, PIC, 'brief'), link({ kind: 'brief', id: B2 }, PIC2, 'brief'))
    const none = withBrief(two, 'generate', JOB, {}, [PIC, PIC2])
    expect(none.input.brief).toBeUndefined()
    expect(none.rows).toEqual([{ kind: 'brief', used_as: 'no brief: the selection links 2 briefs', included: false }])

    // Nothing in the selection's scope: the project has three briefs, so none is guessed (the old rule).
    expect(withBrief(briefs, 'generate', JOB, {}, [PIC]).input.brief).toBeUndefined()
  })

  it('a Territories route linked to the selection is that brief, route and all', () => {
    const d = withLinks(briefs, link({ kind: 'brief', id: ROUTE }, PIC, 'brief'))
    const got = withBrief(d, 'generate', JOB, {}, [PIC])
    expect(got.input.brief?.title).toBe('Linea territories')
    expect(got.input.brief?.route).toBeDefined()
  })

  it('the tray says what the job reads: the brief, or why none goes', () => {
    const one = withLinks(briefs, link({ kind: 'brief', id: B1 }, PIC, 'brief'))
    expect(briefTrayRow(one, undefined, [PIC])).toMatchObject({ label: 'Brief', on: true, detail: expect.stringContaining('linked to the selection') })
    const two = withLinks(briefs, link({ kind: 'brief', id: B1 }, PIC, 'brief'), link({ kind: 'brief', id: B2 }, PIC2, 'brief'))
    expect(briefTrayRow(two, undefined, [PIC, PIC2])).toEqual({ key: 'brief:none', label: 'No brief', detail: 'the selection links 2 briefs', on: false })
    expect(briefTrayRow(briefs, undefined, [])).toBeUndefined()
  })
})

describe('picture ops read the imagery and the palette before the tone (item 2)', () => {
  it('a long tone no longer crowds the bans, imagery and palette out of a Fill: they come first, and an edit keeps the imagery', () => {
    const zero = clan('Zero', 'bclan_01K7A0000000000000000000Z1')
    // Linked up the canvas (not to the edited node): the edit keeps the rules and now the imagery, not the palette.
    const noBoard = structuredClone(ad)
    noBoard.links = Object.fromEntries(Object.entries(noBoard.links).filter(([, l]) => l.role !== 'brand'))
    const d = withClans(noBoard, [zero], link({ kind: 'brand_clan', id: zero.id }, { kind: 'script', id: 'script_01K7A00000000000000000000Z' }, 'brand'))
    const rows = brandRows(d, 'region_edit', { kind: 'shot', id: 'shot_01K7A000000000000000000015' }, { text: 'more sky' }).filter((r) => r.ref === zero.id)
    expect(rows.map((r) => [r.kind, r.on])).toEqual([['imagery', true], ['imagery', true], ['palette', false], ['brand_rule', true]])
    // A writing op keeps the tone first.
    const w = brandRows(d, 'shot_list', { kind: 'script', id: 'script_01K7A00000000000000000000Z' }, {}).filter((r) => r.ref === zero.id)
    expect(w[0].kind).toBe('brand_rule')
  })

  it("the caller's own items (an edit's review flag) go first", () => {
    const out = withContext(ad, 'region_edit', { kind: 'group', id: 'g' }, { text: 'more sky' }, {}, [{ kind: 'note', title: 'Review flag', text: 'The bottle label is cut off.' }])
    expect(out.input.context![0]).toEqual({ kind: 'note', title: 'Review flag', text: 'The bottle label is cut off.' })
    expect(out.rows[0]).toMatchObject({ kind: 'note', used_as: 'review flag (note)', included: true })
  })
})
