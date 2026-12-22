// The Research node (features/pt-upstream-node-open.clan; Shrey 2026-12-11, Option A, mock v2 approved): a Research Tool document on
// the canvas, frozen at the version taken, as the Research Tool's own report says it. Before this a research parent became a
// Brief node (an empty spine, "Open in Brief Maker"). It reuses the Brief node entity (briefs[id], source.app_id
// ie.napkin.campaign-research, a `research` copy, an empty spine), so linking, removal, Unlink and Check for a newer version are
// the Brief node's own; scope keeps it apart from the brief (model/scope.ts), so a linked research never displaces it.
//
// The copy is words only, read the way the Research Tool reads its own document (app/templates/campaign-research/index.html:
// askText, ORIGIN_WORD, rpHead, rpSection, fno): never the facts, their sources or pins. Findings that travel are verified and
// proposed; a rejected one is counted and never copied (owner 2026-12-11), so it can never reach a job.

import type { BriefNode, ResearchCopy, ResearchLine } from '../contracts/types'
import { newId } from '../lib/ulid'
import type { OsBriefRead } from './os'
import { parentTitle } from './parentTitle'

export const RESEARCH_APP_ID = 'ie.napkin.campaign-research' as const

type Rec = Record<string, unknown>
const isRec = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v)
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const str = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '')
const cutTo = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s)

/** Is this a Research Tool document, by its shape (its schema's members): a campaign, and its research or report. */
export const isResearch = (v: unknown): v is Rec => isRec(v) && isRec(v.campaign) && (isRec(v.report) || isRec(v.selection) || isRec(v.intake))

/** Is this node a Research node? */
export const isResearchNode = (b: Pick<BriefNode, 'research'> | undefined): boolean => !!b?.research

// The Research Tool's own words for its lenses, markets and where a field came from.
const LENS: Record<string, string> = {
  market_structure: 'Market structure', brands_positioning: 'Brands & positioning', consumer_culture: 'Consumer & culture', category_codes: 'Category codes',
  rhythm_moments: 'Rhythm & moments', media_spend: 'Media & spend', regulation_clearance: 'Regulation & clearance', effectiveness_evidence: 'Effectiveness evidence',
}
const MARKET: Record<string, string> = { IE: 'Ireland', GB: 'Great Britain', UK: 'the UK', US: 'the US', FR: 'France', DE: 'Germany', ES: 'Spain', IT: 'Italy', NL: 'the Netherlands' }
const ORIGIN_WORD: Record<string, string> = { extracted: 'You said', proposed: 'We inferred', confirmed: 'Confirmed', stated: 'Stated' }
const ASK_GRID: [string, string][] = [['client_org', 'Client'], ['brand', 'Brand'], ['markets', 'Markets'], ['audience_stated', 'Audience'], ['in_market', 'In market'], ['objective', 'Objective'], ['constraints', 'Constraints']]
const listJoin = (a: string[]) => (a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`)
const pad2 = (n: number) => (n < 10 ? `0${n}` : String(n))
function monthOf(s: unknown): string {
  const d = new Date(String(s))
  if (!s || Number.isNaN(d.getTime())) return str(s)
  return d.toLocaleDateString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' })
}

function askText(c: Rec, k: string): string {
  const e = c[k]
  if (!isRec(e)) return ''
  const v = e.value
  if (k === 'markets') return listJoin(arr(v).map((m) => MARKET[str(m)] ?? str(m)).filter(Boolean))
  if (k === 'in_market' && isRec(v)) return `${monthOf(v.from)} – ${monthOf(v.to)}`
  if (typeof v === 'string') return str(v)
  if (Array.isArray(v)) return v.map((x) => (typeof x === 'string' ? str(x) : isRec(x) ? str(x.name) || str(x.text) || str(x.ref) : '')).filter(Boolean).join('; ')
  if (isRec(v)) return str(v.name) || str(v.definition) || str(v.text)
  return ''
}

/** What a line rests on, as the report tags it: its findings by number, then its pins ("F3 · 2 pins"). */
function tagOf(cites: unknown, findingNo: Map<string, number>): string | undefined {
  const ids = arr(cites).map(str).filter(Boolean)
  const fs = ids.filter((i) => findingNo.has(i)).map((i) => `F${findingNo.get(i)}`)
  const pins = ids.filter((i) => !findingNo.has(i)).length
  const bits = [...fs, ...(pins ? [`${pins} pin${pins === 1 ? '' : 's'}`] : [])]
  return bits.length ? cutTo(bits.join(' · '), 60) : undefined
}

/** The Research node's copy of a Research Tool document, as its report says it. */
export function researchCopy(data: unknown, whole = false): ResearchCopy {
  // `whole`: every finding, section and claim, for the Set's Producer (features/producer-reads-all.clan); else the node's own copy.
  const most = (n: number) => (whole ? Infinity : n)
  const cut = (s: string, n: number) => cutTo(s, most(n))
  const line = (text: string, tag?: string): ResearchLine => ({ text: cut(text, 400), ...(tag ? { tag } : {}) })
  const d = isRec(data) ? data : {}
  const c = isRec(d.campaign) ? d.campaign : {}
  const r = isRec(d.report) ? d.report : {}
  const proj = isRec(d.projection) ? d.projection : {}
  const allFindings = isRec(proj.findings) ? proj.findings : {}
  // A finding's number is its place among all of them, as the report numbers it (fno), rejected ones included.
  const findingNo = new Map(Object.keys(allFindings).map((id, i) => [id, i + 1]))
  const findings: NonNullable<ResearchCopy['findings']> = []
  let rejected = 0
  for (const [id, f] of Object.entries(allFindings)) {
    if (!isRec(f)) continue
    const status = str(f.status)
    if (status === 'rejected') { rejected++; continue }
    if ((status !== 'verified' && status !== 'proposed') || !str(f.statement)) continue
    const conf = str(f.confidence)
    findings.push({ n: findingNo.get(id)!, statement: cut(str(f.statement), 500), status, ...(conf === 'high' || conf === 'medium' || conf === 'low' ? { confidence: conf } : {}) })
    if (findings.length >= most(12)) break
  }
  const markets = arr(isRec(c.markets) ? c.markets.value : undefined).map(str).filter(Boolean)
  const head = isRec(r.headline) ? r.headline : {}
  const ask = [...ASK_GRID, ['problem', 'The problem'] as [string, string]].flatMap(([k, label]) => {
    const value = askText(c, k)
    if (!value) return []
    const said = isRec(c[k]) ? ORIGIN_WORD[str((c[k] as Rec).origin)] : undefined
    return [{ label, value: cut(value, 400), ...(said ? { said } : {}), ...(k === 'objective' || k === 'problem' || k === 'constraints' ? { wide: true } : {}) }]
  })
  const gapsById = new Map(arr(isRec(d.selection) ? d.selection.gaps : undefined).filter(isRec).map((g) => [str(g.id), g]))
  const sections = arr(r.sections).filter(isRec).slice(0, most(12)).map((s, i) => {
    const eye = `${pad2(i + 1)} — ${s.lens ? LENS[str(s.lens)] ?? str(s.lens) : 'Section'} · ${str(s.market) || markets.join(' · ') || 'every market'}`
    const blocks = arr(s.blocks).filter(isRec)
    const claims = blocks.filter((b) => b.kind === 'claim' && str(b.text)).slice(0, most(8)).map((b) => line(str(b.text), tagOf(b.cites, findingNo)))
    const gaps = blocks.filter((b) => b.kind === 'gap').map((b) => gapsById.get(str(b.gap_id))).filter((g): g is Rec => !!g && !!(str(g.searched) || str(g.note)))
      .slice(0, most(4)).map((g) => ({ text: cut(str(g.searched) || str(g.note), 300), ...(str(g.searched) && str(g.note) ? { note: cut(str(g.note), 300) } : {}) }))
    return { eyebrow: cut(eye, 120), title: cut(str(s.title) || 'Section', 200), ...(claims.length ? { claims } : {}), ...(gaps.length ? { gaps } : {}) }
  })
  const notResearched = arr(r.not_researched).filter(isRec).slice(0, most(6))
    .map((x) => cut(`${LENS[str(x.lens)] ?? str(x.lens)}${str(x.market) ? ` · ${MARKET[str(x.market)] ?? str(x.market)}` : ''}: ${str(x.reason)}`, 300))
  const client = isRec(c.client_org) && isRec(c.client_org.value) ? str(c.client_org.value.name) : ''
  const pins = isRec(proj.pins) ? Object.keys(proj.pins).length : typeof proj.pins === 'number' ? proj.pins : 0
  const tag = tagOf(head.cites, findingNo)
  return {
    ...(client ? { client: cut(client, 120) } : {}),
    ...(str(head.text) ? { headline: cut(str(head.text), 400) } : {}),
    ...(str(head.text) && tag ? { headline_tag: tag } : {}),
    ...(arr(r.summary).length ? { summary: arr(r.summary).filter(isRec).filter((x) => str(x.text)).slice(0, most(8)).map((x) => line(str(x.text), tagOf(x.cites, findingNo))) } : {}),
    ...(ask.length ? { ask } : {}),
    ...(findings.length ? { findings } : {}),
    ...(rejected ? { rejected } : {}),
    ...(sections.length ? { sections } : {}),
    ...(notResearched.length ? { not_researched: notResearched } : {}),
    ...(pins ? { pins } : {}),
  }
}

/** A new Research node from a research as read (carried in the project, or from the OS): frozen, no spine. Not yet in the document. */
export function newResearchNode(read: OsBriefRead, how: 'link' | 'spinoff', now = new Date()): BriefNode {
  return {
    id: newId('brief'), v: 1, field_v: {},
    title: parentTitle(read.data, read.title, 'Research'),
    source: { document_id: read.documentId, app_id: RESEARCH_APP_ID, data_sha256: read.dataSha256 as BriefNode['source']['data_sha256'], taken: 1, version: read.version, at: now.toISOString(), how },
    spine: {},
    research: researchCopy(read.data),
  }
}

/** The kept findings in the words a job reads: verified and proposed, never rejected (the copy holds no rejected one). */
export const keptFindings = (c: ResearchCopy) => (c.findings ?? []).filter((f) => f.status === 'verified' || f.status === 'proposed')

/** What a job reads from a linked Research node (owner 2026-12-11): its headline and kept findings, as a background document
 *  (jobs/context.ts, kind document, within the relay's budgets). Empty: nothing to read. */
export function researchBackground(b: BriefNode): { title: string; text: string } | undefined {
  const c = b.research
  if (!c) return undefined
  const lines = [
    ...(c.headline ? [`Headline: ${c.headline}`] : []),
    ...keptFindings(c).map((f) => `Finding ${f.n} (${f.status}): ${f.statement}`),
  ]
  return lines.length ? { title: `Research · ${b.title}`, text: lines.join('\n') } : undefined
}

/** A research in full, for a reader that needs all of it (features/producer-reads-all.clan): what the client asked, the headline,
 *  the summary, every kept finding, every section, and what was not researched. */
export function researchWords(c: ResearchCopy): string {
  const out: string[] = []
  if (c.ask?.length) out.push('What the client asked for:', ...c.ask.map((a) => `${a.label}: ${a.value}`))
  if (c.headline) out.push('', `Headline: ${c.headline}`)
  for (const s of c.summary ?? []) out.push(s.text)
  if (keptFindings(c).length) out.push('', 'Findings:', ...keptFindings(c).map((f) => `Finding ${f.n} (${f.status}): ${f.statement}`))
  for (const s of c.sections ?? []) out.push('', s.title, ...(s.claims ?? []).map((x) => x.text), ...(s.gaps ?? []).map((g) => `Not found: ${g.text}`))
  if (c.not_researched?.length) out.push('', 'Not researched:', ...c.not_researched)
  return out.join('\n').trim()
}
