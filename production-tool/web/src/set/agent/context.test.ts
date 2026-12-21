// What the Producer is sent for a set (UAT 2026-12-21): the pictures linked into the set (its Refs tab, and its Brand Clan's
// logo) with their names, on each step's first round; the brief's proposition and insight; the Brand Clan's palette; a
// linked Research or Ideation node; and the send rows that say so.

import { describe, expect, it, vi } from 'vitest'
import type { AssetRef, BriefNode, Link, ProductionDocument, SetPlanInput, SetPlanResult } from '../../contracts/types'
import { loadJson, makeAjv, SCHEMA } from '../../test/schemas'
import { withBrief } from '../../brief/model'
import { newBrandClan } from '../../brandClan/model'
import type { OsBrandClanRead } from '../../brandClan/os'
import { withContext } from '../../jobs/context'
import { brandClanSendRow, setPlanRows } from '../../ui/sendRows'
import { newSet } from '../model'
import { refsToSend, SET_REFS_MAX } from '../refs'
import type { DocPlan } from './diff'
import { setPlanRefs } from './jobs'
import { runRounds, type LoopDeps } from './loop'

const ex = loadJson<ProductionDocument>('examples/document.ad.json')
const SET = 'set_01K7A0000000000000000000ST'
const sha = (c: string) => `sha256:${c.repeat(64)}` as const
let n = 0
const link = (from: Link['from'], role: string): Link => ({ id: `link_${String(n++).padStart(26, '0')}`, v: 1, field_v: {}, from, to: { kind: 'set', id: SET }, role } as Link)

const ZERO = {
  name: 'Zero', kit: { version: 2 },
  visual: {
    colours: [{ id: 'oak', name: 'Oak', hex: '#8B5A2B', role: 'other' }, { id: 'moss', name: 'Moss', hex: '#4A6B3A', role: 'accent' }],
    typography: [{ id: 'serif', family: 'Tidewell Serif', role: 'head', use: 'headlines' }],
  },
  voice: { tone: 'Warm and unhurried.', rules: [] },
}
const clanRead: OsBrandClanRead = { documentId: 'doc-zero', path: 'doc-zero', name: 'Zero', version: 2, client: { id: 'cli_z', name: 'Zero' }, data: ZERO }

/** The example document with a set, three linked pictures (a texture, a colour, a site map: one with a label), a palette
 *  ref with no picture, and a Brand Clan with a logo, all linked into the set. */
function docWithSet(extraRefs = 0): ProductionDocument {
  const d = structuredClone(ex)
  d.sets = { [SET]: { ...newSet('Oak Fest'), id: SET } }
  const ref = (id: string, key: string, role: string, asset?: string, label?: string) => {
    d.refs[id] = { id, v: 1, field_v: {}, key, variant: 'front', role, ...(asset ? { asset } : {}), ...(label ? { label } : {}) } as never
    const l = link({ kind: 'ref', id }, role)
    d.links[l.id] = l
  }
  ref('ref_01K7A0000000000000000000T1', 'oak', 'texture', sha('a'), 'Oak boards')
  ref('ref_01K7A0000000000000000000T2', 'moss', 'colour', sha('b'))
  ref('ref_01K7A0000000000000000000T3', 'field', 'site_map', sha('c'))
  ref('ref_01K7A0000000000000000000T4', 'nopic', 'palette')
  for (let i = 0; i < extraRefs; i++) ref(`ref_01K7A0000000000000000000X${i}`, `extra${i}`, 'style', sha(String(i)))
  const clan = { ...newBrandClan(clanRead, 'pick'), id: 'bclan_01K7A0000000000000000000ZE', logo: { sha256: sha('f'), w: 10, h: 10 } }
  d.brand_clans = { [clan.id]: clan as never }
  const bl = link({ kind: 'brand_clan', id: clan.id }, 'brand')
  d.links[bl.id] = bl
  return d
}

describe('the pictures linked into a set', () => {
  it('go site map first, then in link order, then the Brand Clan logo; named, with the ref id an art slot can take', () => {
    const { send, total } = refsToSend(docWithSet(), SET)
    expect(total).toBe(4) // the palette ref has no picture
    expect(send.map((r) => [r.role, r.name])).toEqual([
      ['site_map', 'field_front (ref_01K7A0000000000000000000T3)'],
      ['texture', 'Oak boards (ref_01K7A0000000000000000000T1)'],
      ['colour', 'moss_front (ref_01K7A0000000000000000000T2)'],
      ['logo', 'Zero logo (Brand Clan)'],
    ])
    expect(send.every((r) => r.name.length <= 80)).toBe(true)
  })
  it('at most four go, and the logo is the first left out', () => {
    const { send, total } = refsToSend(docWithSet(2), SET)
    expect(send).toHaveLength(SET_REFS_MAX)
    expect(total).toBe(6)
    expect(send.some((r) => r.role === 'logo')).toBe(false)
  })
  it('are uploaded once each; one this browser cannot upload is left out', async () => {
    const upload = vi.fn(async (s: string): Promise<AssetRef> => {
      if (s === sha('b')) throw new Error('A picture is missing from this browser.')
      return { sha256: s as AssetRef['sha256'], url: `https://cdn.example/${s.slice(7, 12)}.png`, mime: 'image/png' }
    })
    const refs = await setPlanRefs(docWithSet(), SET, upload)
    expect(upload).toHaveBeenCalledTimes(4)
    expect(refs.map((r) => r.role)).toEqual(['site_map', 'texture', 'logo'])
    expect(refs[1]).toEqual({ role: 'texture', name: 'Oak boards (ref_01K7A0000000000000000000T1)', asset: { sha256: sha('a'), url: 'https://cdn.example/aaaaa.png', mime: 'image/png' } })
    // The contract's setPlan.refs takes them as they are (role, name ≤ 80, asset).
    const ajv = makeAjv()
    const input = { setPlan: { step: 'site', base_version: 0, plan: { site: { w: 120, d: 80 }, items: {} }, refs } }
    expect(ajv.validate(`${SCHEMA('relay-api')}#/$defs/JobInput`, input) || ajv.errors).toBe(true)
  })
  it('go with each step\'s first round, never with a fix round', async () => {
    const sent: SetPlanInput[] = []
    let compiles = 0
    const errorOnce = [[{ check: 'overlap', id: 'a', level: 'error' as const, msg: 'x' }], []]
    const answer = (i: SetPlanInput): SetPlanResult => ({ proposal: { base_version: i.base_version, add: [{ id: `x${sent.length}`, kind: 'stage', at: [0, 0] }] }, words: 'ok', by: 'rules' })
    const deps: LoopDeps = {
      send: async (i) => { sent.push(structuredClone(i)); return answer(i) },
      accept: async (_p, patch) => ({ accepted: patch, refused: [] }),
      compile: async () => errorOnce[compiles++] ?? [],
    }
    const refs = [{ role: 'texture' as const, name: 'Oak boards', asset: { sha256: sha('a'), url: 'https://cdn.example/a.png', mime: 'image/png' as const } }]
    const plan: DocPlan = { name: 'Fest', version: 1, site: { w: 100, d: 80 }, items: {} }
    await runRounds({ plan, words: 'A slow festival', refs, checks: [], steps: ['site', 'units'] }, deps)
    // site round 1 (refs), its fix round 2 (none), units round 1 (refs)
    expect(sent.map((s) => [s.step, !!s.refs])).toEqual([['site', true], ['change', false], ['units', true]])
    expect(sent[0]!.refs).toEqual(refs)
  })
})

describe('the brief and the brand a set_plan reads (opReads.set_plan)', () => {
  const brief = (over: Partial<BriefNode>): BriefNode => ({
    id: 'brief_01K7A0000000000000000000B1', v: 1, field_v: {}, title: 'Oak Fest',
    source: { document_id: 'doc-b', app_id: 'ie.napkin.brief-maker', data_sha256: sha('d'), taken: 1, version: 1, at: '2026-12-21T00:00:00Z', how: 'link' },
    spine: { proposition: 'The slowest festival in Ireland.', insight: 'People want to linger, not queue.', audience: 'Families', mandatories: ['The oak logo at every gate'], donts: ['No neon'], tone: 'Warm', feel: 'At ease', format: 'One weekend' },
    ...over,
  } as BriefNode)
  const withBriefs = (...bs: BriefNode[]) => {
    const d = docWithSet()
    d.briefs = Object.fromEntries(bs.map((b) => [b.id, b]))
    for (const b of bs) { const l = link({ kind: 'brief', id: b.id }, 'brief'); d.links[l.id] = l }
    return d
  }

  it('sends the proposition and the insight with the mandatories and don\'ts', () => {
    const d = withBriefs(brief({}))
    const spine = withBrief(d, 'set_plan', { kind: 'set', id: SET }, {}).input.brief!.spine
    expect(spine).toMatchObject({ proposition: 'The slowest festival in Ireland.', insight: 'People want to linger, not queue.', mandatories: ['The oak logo at every gate'], donts: ['No neon'] })
  })
  it('sends the Brand Clan\'s palette, and its send row says colours and no type', () => {
    const d = docWithSet()
    const ctx = withContext(d, 'set_plan', { kind: 'set', id: SET }, {}).input.context ?? []
    expect(ctx.find((c) => c.kind === 'palette')?.text).toBe('Accents: Oak #8B5A2B, Moss #4A6B3A')
    const row = brandClanSendRow(d, SET, 'set_plan')!
    expect(row.detail).toMatch(/colours/)
    expect(row.detail).not.toMatch(/type/)
    // a frame still reads the type
    expect(brandClanSendRow(d, SET, 'frame')!.detail).toMatch(/type/)
  })
  it('a linked Ideation route goes as the brief\'s route: the chosen concept reaches the Producer', () => {
    const route = brief({ id: 'brief_01K7A0000000000000000000R1', title: 'Slow Oak', route: { id: 'r1', name: 'Slow Oak', thought: 'A festival you walk through, not queue for.', palette: ['#8B5A2B'] } })
    const input = withBrief(withBriefs(route), 'set_plan', { kind: 'set', id: SET }, {}).input
    expect(input.brief?.route).toMatchObject({ name: 'Slow Oak', thought: 'A festival you walk through, not queue for.' })
  })
  it('a linked Research node goes as background research', () => {
    const research = brief({ id: 'brief_01K7A0000000000000000000RS', title: 'Cork families', spine: {}, research: { headline: 'Families stay longer where there is shade.', findings: [{ n: 1, status: 'verified', statement: 'Dwell time doubles under trees.' }] } as never })
    const ctx = withContext(withBriefs(brief({}), research), 'set_plan', { kind: 'set', id: SET }, {}).input.context ?? []
    expect(ctx.find((c) => c.kind === 'document')).toMatchObject({ title: 'Research · Cork families' })
    expect(ctx.find((c) => c.kind === 'document')?.text).toContain('Dwell time doubles under trees.')
  })
})

describe('what the Set agent will send', () => {
  it('lists the linked pictures by name, and how many are left out', () => {
    const rows = setPlanRows(docWithSet(2), SET, { items: 3, checks: 0, scope: [], layout: false })
    expect(rows.find((r) => r.key === 'set')?.detail).toMatch(/cameras/)
    const pics = rows.find((r) => r.key === 'refs')!
    expect(pics.label).toBe('4 linked pictures of 6')
    expect(pics.detail).toContain('field_front, Oak boards, moss_front, extra0_front')
    expect(pics.detail).toMatch(/2 more are left out/)
    expect(setPlanRows({ ...structuredClone(ex), sets: { [SET]: { ...newSet('x'), id: SET } } }, SET, { items: 0, checks: 0, scope: [], layout: true }).some((r) => r.key === 'refs')).toBe(false)
  })
})
