// @vitest-environment happy-dom
// The Research node (features/pt-upstream-node-open.clan; Shrey 2026-12-11, Option A, mock pt-research-node-v2 approved): a research
// parent is a Research node in the Research Tool's look, never a brief; its copy is the report's words (rejected findings counted,
// never copied); it never displaces the node's brief; a job on what it feeds reads its headline and kept findings as a background
// document; Check for a newer version reads it by its library path. Content invented for the test.

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import { ServicesContext, type Services } from '../app/context'
import type { BriefNode, Link, ProductionDocument } from '../contracts/types'
import { systemUpdate } from '../doc/store'
import { TEXT_MAX, withContext } from '../jobs/context'
import { loadJson, makeAjv, SCHEMA } from '../test/schemas'
import { MAYA, modelStore } from '../test/model'
import { BriefBooth } from './BriefBooth'
import { BriefCard } from './BriefCard'
import { briefOf, briefsList, newBrief } from './model'
import { osBriefSource, type BriefSource, type OsBriefRead } from './os'
import { isResearch, researchCopy, RESEARCH_APP_ID } from './research'
import { carriedBrief } from './start'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const SHA = (c: string) => `sha256:${c.repeat(64)}`
const REJECTED = 'A spring launch would be second in after Brookside Zero.'
/** A Research Tool document, as GET /data gives it (shapes from app/templates/campaign-research/schema.json; invented words). */
const DATA = {
  campaign: {
    name: { value: 'Fernway Oat launch', origin: 'stated' },
    client_org: { value: { name: 'Harrow Foods', ref: 'org/harrow' }, origin: 'proposed' },
    brand: { value: { name: 'Fernway', ref: 'brand/fernway' }, origin: 'confirmed' },
    markets: { value: ['IE', 'GB'], origin: 'extracted' },
    in_market: { value: { from: '2027-03-01', to: '2027-06-30' }, origin: 'proposed' },
    objective: { value: 'Fernway Oat to be the oat drink people ask for by name.', origin: 'extracted' },
    problem: { value: 'People like the taste but buy the cheaper carton.', origin: 'extracted' },
  },
  report: {
    headline: { text: 'Fernway wins on taste in Ireland and is unknown in GB.', cites: ['fi_a', 'f_1', 'f_2'] },
    summary: [{ text: 'Oat drinks grow faster in Ireland than in GB.', cites: ['fi_b', 'f_1'] }],
    sections: [
      { id: 's_market', lens: 'market_structure', title: 'The market', blocks: [{ kind: 'claim', text: 'Three brands hold most oat volume.', cites: ['f_3'] }, { kind: 'finding', finding_id: 'fi_b' }] },
      { id: 's_eff', lens: 'effectiveness_evidence', market: 'IE', title: 'Effectiveness', blocks: [{ kind: 'gap', gap_id: 'g_cases' }] },
    ],
    not_researched: [{ lens: 'effectiveness_evidence', market: 'GB', reason: 'The ask was for Ireland only.' }],
  },
  selection: { gaps: [{ id: 'g_cases', searched: 'Published oat drink launch cases in Ireland', note: 'None found.' }] },
  projection: {
    pins: { f_1: {}, f_2: {}, f_3: {} },
    findings: {
      fi_a: { statement: 'Irish buyers choose Fernway on taste.', status: 'verified', confidence: 'medium' },
      fi_b: { statement: 'Oat value grows twice as fast in Ireland.', status: 'proposed', confidence: 'high' },
      fi_c: { statement: REJECTED, status: 'rejected', confidence: 'low' },
    },
  },
}
const read = (data: unknown = DATA, sha = SHA('b'), version = 1, documentId = 'doc-ie-napkin-campaign-research-1'): OsBriefRead =>
  ({ documentId, title: 'Fernway Oat launch · Research', appId: RESEARCH_APP_ID, dataSha256: sha, version, data })

describe('a research parent becomes a Research node, never a brief', () => {
  it('copies the report as the Research Tool says it: headline, summary, the ask, kept findings, sections; never a rejected finding', () => {
    expect(isResearch(DATA)).toBe(true)
    const c = researchCopy(DATA)
    expect(c.client).toBe('Harrow Foods')
    expect(c.headline).toBe('Fernway wins on taste in Ireland and is unknown in GB.')
    expect(c.headline_tag).toBe('F1 · 2 pins')
    expect(c.summary).toEqual([{ text: 'Oat drinks grow faster in Ireland than in GB.', tag: 'F2 · 1 pin' }])
    expect(c.ask).toEqual(expect.arrayContaining([
      { label: 'Client', value: 'Harrow Foods', said: 'We inferred' },
      { label: 'Brand', value: 'Fernway', said: 'Confirmed' },
      { label: 'Markets', value: 'Ireland and Great Britain', said: 'You said' },
      { label: 'In market', value: 'Mar 2027 – Jun 2027', said: 'We inferred' },
      { label: 'The problem', value: 'People like the taste but buy the cheaper carton.', said: 'You said', wide: true },
    ]))
    expect(c.findings).toEqual([
      { n: 1, statement: 'Irish buyers choose Fernway on taste.', status: 'verified', confidence: 'medium' },
      { n: 2, statement: 'Oat value grows twice as fast in Ireland.', status: 'proposed', confidence: 'high' },
    ])
    expect(c.rejected).toBe(1)
    expect(c.sections?.[0]).toEqual({ eyebrow: '01 — Market structure · IE · GB', title: 'The market', claims: [{ text: 'Three brands hold most oat volume.', tag: '1 pin' }] })
    expect(c.sections?.[1]).toEqual({ eyebrow: '02 — Effectiveness evidence · IE', title: 'Effectiveness', gaps: [{ text: 'Published oat drink launch cases in Ireland', note: 'None found.' }] })
    expect(c.not_researched).toEqual(['Effectiveness evidence · Great Britain: The ask was for Ireland only.'])
    expect(c.pins).toBe(3)
    expect(JSON.stringify(c)).not.toContain(REJECTED)
  })

  it('the node: the Research app, its own title, an empty spine, and the copy; carried in a spin-off the same way', () => {
    const n = newBrief(read(), 'spinoff')
    expect(n.source.app_id).toBe(RESEARCH_APP_ID)
    expect(n.title).toBe('Fernway Oat launch')
    expect(n.spine).toEqual({})
    expect(n.research?.headline).toContain('Fernway wins on taste')
    const from = { document_id: 'r-uuid', data_sha256: SHA('b'), title: 'Fernway Oat launch · Production', version: 1 }
    const carried = carriedBrief(from, { 'r-uuid': DATA })!
    expect(carried.appId).toBe(RESEARCH_APP_ID)
    expect(newBrief(carried, 'spinoff').research).toBeTruthy()
  })

  it('a spin-off carries the findings and facts as members, beside the data: the node reads them from there', () => {
    // data.upstream holds no projection: the findings come in SpunOffFrom (clan-store spunOffFrom, shared/findings.yaml).
    const { projection, ...carriedData } = DATA
    const findings = Object.entries(projection.findings).map(([id, f]) => ({ id, ...f }))
    const from = { document_id: 'r-uuid', data_sha256: SHA('b'), title: 'Fernway Oat launch · Production', version: 1, findings, facts: 3 }
    const n = newBrief(carriedBrief(from, { 'r-uuid': carriedData })!, 'spinoff')
    expect(n.research?.findings?.map((f) => f.n)).toEqual([1, 2])
    expect(n.research?.rejected).toBe(1)
    expect(n.research?.headline_tag).toBe('F1 · 2 pins')
    expect(n.research?.pins).toBe(3)
    expect(JSON.stringify(n)).not.toContain(REJECTED)
  })

  it('validates against the document contract', () => {
    const doc = loadJson<ProductionDocument>('examples/document.briefs.json')
    const n = newBrief(read(), 'spinoff')
    const v = makeAjv().getSchema(SCHEMA('document'))!
    const ok = v({ ...doc, briefs: { ...doc.briefs, [n.id]: n } })
    expect(v.errors ?? []).toEqual([])
    expect(ok).toBe(true)
  })

  it('Napkin reads a research for Check for a newer version', async () => {
    const fetcher = async (url: string) => new Response(JSON.stringify(url.endsWith('/api/session') ? { tenant: 't' }
      : { path: 'doc-r', title: 'Fernway Oat launch', app_id: RESEARCH_APP_ID, data_sha256: SHA('d'), version: 2, data: DATA }), { status: 200 })
    const got = await osBriefSource('', fetcher).read('doc-r')
    expect(got).toMatchObject({ documentId: 'doc-r', appId: RESEARCH_APP_ID, version: 2 })
  })
})

describe('a linked Research node is background, never the brief', () => {
  const SCRIPT = 'script_01K7A000000000000000000002'
  function project() {
    const doc = loadJson<ProductionDocument>('examples/document.briefs.json')
    const n = newBrief(read(), 'link')
    // Linked first (the lowest link id), so it would win if it were a brief.
    const link: Link = { id: 'link_01K7A00000000000000000000A', v: 1, field_v: {}, from: { kind: 'brief', id: n.id }, to: { kind: 'script', id: SCRIPT }, role: 'brief' }
    return { d: { ...doc, briefs: { ...doc.briefs, [n.id]: n }, links: { ...doc.links, [link.id]: link } } as ProductionDocument, n }
  }

  it('never displaces the node’s brief, nor counts as the project’s brief', () => {
    const { d, n } = project()
    expect(briefOf(d, SCRIPT)?.brief.id).toBe('brief_01K7A0000000000000000000B1')
    expect(briefsList(d).map((b) => b.id)).not.toContain(n.id)
  })

  it('a job on what it feeds reads its headline and kept findings as a background document, never a rejected finding', () => {
    const { d, n } = project()
    const { input, rows } = withContext(d, 'write', { kind: 'script', id: SCRIPT }, {})
    const item = input.context?.find((c) => c.title === 'Research · Fernway Oat launch')
    expect(item?.kind).toBe('document')
    expect(item?.text).toContain('Headline: Fernway wins on taste in Ireland and is unknown in GB.')
    expect(item?.text).toContain('Finding 1 (verified): Irish buyers choose Fernway on taste.')
    expect(item?.text).toContain('Finding 2 (proposed): Oat value grows twice as fast in Ireland.')
    expect(JSON.stringify(input)).not.toContain(REJECTED)
    expect(rows).toContainEqual(expect.objectContaining({ kind: 'document', ref: n.id, used_as: 'background research', included: true }))
    // the brief is still input.brief's, not context (brief/model.ts withBrief): nothing of the brief here
    expect(input.context?.some((c) => c.title?.startsWith('Brief'))).toBe(false)
  })

  it('falls under the document limits of features/pt-context-budgets.clan: whole up to 2,000 characters, cut past them', () => {
    const { d, n } = project()
    const findings = (k: number) => Array.from({ length: k }, (_, i) => ({ n: i + 1, statement: `Finding ${i + 1}: walkers in Kerry choose oat milk for the taste, most mornings, at home.`, status: 'verified' as const }))
    const withFindings = (k: number) => ({ ...d, briefs: { ...d.briefs, [n.id]: { ...n, research: { ...n.research!, findings: findings(k) } } } }) as ProductionDocument
    const item = (doc: ProductionDocument, op: 'write' | 'clip' = 'write') => withContext(doc, op, { kind: 'script', id: SCRIPT }, {}).input.context?.find((c) => c.title === 'Research · Fernway Oat launch')
    const some = item(withFindings(15))!
    expect(some.text.length).toBeGreaterThan(600) // the old 600-character cut would have dropped most of it
    expect(some.text.length).toBeLessThanOrEqual(TEXT_MAX)
    expect(some.text).toContain('Finding 15 (verified)')
    const many = item(withFindings(40))!
    expect(many.text.length).toBeLessThanOrEqual(TEXT_MAX)
    expect(many.text.endsWith('…')).toBe(true)
  })

  it('a storyboard the script drives reads it too (carried on, as the Booth says)', () => {
    const { d } = project()
    const { input } = withContext(d, 'shot_list', { kind: 'storyboard', id: 'storyboard_01K7A000000000000000000003' }, {})
    expect(input.context?.some((c) => c.title === 'Research · Fernway Oat launch')).toBe(true)
  })
})

describe('the Research node on the canvas and in its Booth', () => {
  let root: Root | null = null
  afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = '' })
  async function seeded(n: BriefNode) {
    const store = modelStore()
    await store.create(MAYA, 'Fernway Oat launch · Production')
    await systemUpdate(store, (d) => { d.briefs = { ...(d.briefs ?? {}), [n.id]: n } }, 'seed')
    return store
  }

  it('its card is the Research Tool’s report: Research’s plate, the band, the headline, its findings with their status', async () => {
    const n = newBrief(read(), 'spinoff')
    const doc = (await seeded(n)).get() as ProductionDocument
    const host = document.createElement('div')
    host.innerHTML = renderToStaticMarkup(createElement(BriefCard, { doc, id: n.id, openUrl: '/?open=doc-r' }))
    expect(host.querySelector('.rs-card .nd-plate .fr-plate.fr-t-research .fr-plate-n')?.textContent).toBe('Research')
    expect(host.querySelector('.rs-eyebrow')?.textContent).toBe('Research · Harrow Foods')
    expect(host.querySelector('.rs-q')?.textContent).toBe('Fernway Oat launch')
    expect(host.querySelector('.rs-headline')?.textContent).toContain('Fernway wins on taste')
    expect([...host.querySelectorAll('.rs-fp')].map((p) => p.className)).toEqual(['rs-fp s-verified', 'rs-fp s-proposed'])
    expect(host.querySelector('.rs-fp .tag')?.textContent).toBe('Finding 1 · verified')
    expect(host.querySelector('.rs-link')?.textContent).toContain('Open in Research')
    expect(host.textContent).not.toContain('Brief Maker')
  })

  it('its Booth shows the report and checks the research at its library path; a newer one updates the copy', async () => {
    const n = newBrief(read(), 'spinoff')
    const store = await seeded(n)
    const reads: string[] = []
    const newer = { ...DATA, report: { ...DATA.report, headline: { text: 'Fernway leads on taste in both markets.', cites: [] } } }
    const src: BriefSource = { available: async () => true, list: async () => [], read: async (id) => { reads.push(id); return read(newer, SHA('e'), 2, id) }, openUrl: (id) => `/?open=${id}` }
    const el = document.createElement('div')
    document.body.appendChild(el)
    await act(async () => {
      root = createRoot(el)
      root.render(createElement(ServicesContext.Provider, { value: { doc: store } as unknown as Services }, createElement(BriefBooth, { briefId: n.id, onClose: () => {}, src, paths: { [n.source.document_id]: 'doc-r' } })))
    })
    expect(el.querySelector('.sp-crumb')?.textContent).toContain('Research')
    expect(el.querySelector('.bb-src .nd-plate .fr-plate.fr-t-research')).toBeTruthy()
    expect(el.querySelector('.rs-sheet .rs-hl2')?.textContent).toContain('Fernway wins on taste')
    expect(el.textContent).toContain('Findings · 2 kept · 1 rejected, not carried')
    expect(el.textContent).not.toContain(REJECTED)
    expect(el.textContent).toContain('What a job reads from it')
    expect([...el.querySelectorAll('a')].find((a) => a.textContent?.startsWith('Open in'))?.getAttribute('href')).toBe('/?open=doc-r')
    const btn = (t: string) => [...el.querySelectorAll('button')].find((b) => b.textContent?.startsWith(t)) as HTMLButtonElement
    await act(async () => { btn('Check for a newer version').click(); await new Promise((r) => setTimeout(r, 10)) })
    expect(reads).toEqual(['doc-r'])
    expect(el.textContent).toContain('Research changed: update?')
    await act(async () => { btn('Update to v2').click(); await new Promise((r) => setTimeout(r, 20)) })
    const after = store.get().briefs![n.id]
    expect(after.research?.headline).toBe('Fernway leads on taste in both markets.')
    expect(after.source).toMatchObject({ version: 2, taken: 2, data_sha256: SHA('e') })
  })
})
