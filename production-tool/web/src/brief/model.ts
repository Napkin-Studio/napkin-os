// The Brief node's model (features/brief-node.clan, owner 2026-11-17). Engine-free and UI-free: the
// card, the Booth, Assets › From Napkin and the brief a page arrives with call these.
//
// - A Brief node is made only from a Brief Maker brief, by linking one or spinning one off; never typed
//   here. It is a frozen copy: the brief's spine at the version taken (source.data_sha256, taken).
// - "Brief changed: update?" is the person's decision: takeNewer writes the newer spine (one decision,
//   update_from_brief) and only then marks what the brief feeds out of date; keepVersion says no to
//   that version (one decision) and the notice stays away until the brief changes again.
// - Its scope (model/scope.ts): linked into a Script, Storyboard, Video or Format set; a Script's brief
//   carries on to what it drives unless that has its own. Every job from such a node carries the spine
//   (withBrief, called by the job runner on the director-backed ops).

import type {
  BriefNode, BriefSpine, BriefSpinePart, Check, Id, Job, JobBrief, JobInput, JobInputRow, Link, LinkEndpoint, Op, PersonRef, ProductionDocument, StaleMark, TargetKind,
} from '../contracts/types'
import { BRIEF_SPINE_PARTS } from '../contracts/types'
import { newId } from '../lib/ulid'
import { quoted } from '../lib/quotes'
import { landUpdate, systemUpdate, updateDoc, type DocumentStore } from '../doc/store'
import { scopeOf, type ScopeItem } from '../model/scope'
import { storyboardOfVideo } from '../model/selectors'
import { projectSpine, spineSummary, BRIEF_APP_ID } from './spine'
import { picturesOfBrief, wholeOf, wholeSummary } from './whole'
import { isResearch, isResearchNode, newResearchNode, RESEARCH_APP_ID } from './research'
import type { OsBriefRead } from './os'
import { jobRoute } from './routes'
import { OP_READS } from '../contracts/load'

type Doc = ProductionDocument

/** The ops whose director reads the brief: draft, plan, Generate, frame, change a frame, edit a picture, take, change a
 *  clip, cut-down, sizes: every op of common opReads (features/pt-context-budgets.clan), which the relay cuts by too
 *  (relay/brief.py): a Generate reads its don'ts, mandatories, tone and feeling, an edit inside a picture its don'ts only,
 *  and a view (the same character turned) none. edit_plan is not an op: the edit planner reads it. */
export const BRIEF_OPS: readonly Op[] = (Object.keys(OP_READS) as (Op | 'edit_plan')[]).filter((k): k is Op => k !== 'edit_plan')

/** The spine parts each op's director reads, in the relay's priority order (common opReads: its whole parts, then the ones
 *  that share what is left): what "What the X agent will send" lists (UAT 2026-11-21: Draw frame listed every part, and a
 *  frame reads only the don'ts, tone, feel, audience and mandatories). One table with the relay, never typed again. */
const BRIEF_PARTS: Record<string, readonly BriefSpinePart[]> = Object.fromEntries(Object.entries(OP_READS).map(([op, r]) => [op, [...r!.brief.whole, ...r!.brief.share]]))

/** The spine parts that leave the browser only on an op that reads them (UAT 2026-12-21 R13, R15): the brief's budget and
 *  scope, its open questions and its named pictures go to the set planner alone (common opReads), never with any other job. */
const NARROW_PARTS: readonly BriefSpinePart[] = ['scope', 'open_questions', 'pictures']

/** The part of a spine an op's director reads (its parts only; the relay cuts them to its budget). */
function spineForOp(spine: BriefSpine, op: Op | undefined): BriefSpine {
  const parts = op ? BRIEF_PARTS[op] : undefined
  if (!parts) return withoutNarrow(spine, [])
  return Object.fromEntries(Object.entries(spine).filter(([k]) => (parts as readonly string[]).includes(k))) as BriefSpine
}

/** A spine without the narrow parts `reads` does not list. */
function withoutNarrow(spine: BriefSpine, reads: readonly BriefSpinePart[]): BriefSpine {
  return Object.fromEntries(Object.entries(spine).filter(([k]) => !NARROW_PARTS.includes(k as BriefSpinePart) || reads.includes(k as BriefSpinePart))) as BriefSpine
}

/** The words a decision uses for a brief: “First Light brief” v2. */
const named = (title: string, taken: number) => `“${title}” v${taken}`

/** A new Brief node from a brief as read from the OS (not yet in the document). */
export function newBrief(read: OsBriefRead, how: 'link' | 'spinoff', now = new Date()): BriefNode {
  // A research is a Research node, never a brief (features/pt-upstream-node-open.clan).
  if (read.appId === RESEARCH_APP_ID || isResearch(read.data)) return newResearchNode(read, how, now)
  const { spine, confidential } = projectSpine(read.data)
  // The whole brief and its pictures, frozen with the spine (features/producer-whole-brief.clan): read by the Set's Producer.
  const whole = wholeOf(read.data), pictures = picturesOfBrief(read.data)
  return {
    id: newId('brief'), v: 1, field_v: {},
    title: read.title.slice(0, 200) || 'Brief',
    source: { document_id: read.documentId, app_id: BRIEF_APP_ID, data_sha256: read.dataSha256 as BriefNode['source']['data_sha256'], taken: 1, version: read.version, at: now.toISOString(), how },
    spine,
    ...(whole ? { whole } : {}),
    ...(pictures.length ? { pictures } : {}),
    ...(confidential.length ? { confidential } : {}),
  }
}

/** Every node from another tool (Brief, Territories, Ideation and Research nodes: the briefs map), oldest first. */
export const upstreamNodes = (d: Doc): BriefNode[] => Object.values(d.briefs ?? {}).sort((a, b) => (a.id < b.id ? -1 : 1))

/** The Brief nodes, oldest first: a Research node is not a brief (it has no spine, and never stands in for one). */
export const briefsList = (d: Doc): BriefNode[] => upstreamNodes(d).filter((b) => !isResearchNode(b))

/** The node already made from this document, if one is (linking the same brief twice gives the same node). */
export const briefFromDocument = (d: Doc, documentId: string): BriefNode | undefined => upstreamNodes(d).find((b) => b.source.document_id === documentId)

/** Put a Brief node in the document (a system write: the person's undo step is its card on the canvas). One decision. */
export async function addBrief(store: DocumentStore, brief: BriefNode): Promise<BriefNode> {
  await systemUpdate(store, (d) => {
    d.briefs ??= {}
    d.briefs[brief.id] = brief
  }, `${brief.source.how === 'spinoff' ? 'spin off' : 'link'} the ${brief.research ? 'research' : 'brief'} ${named(brief.title, brief.source.version)}`,
  brief.research
    ? `from the Research Tool (${brief.source.document_id}): ${brief.research.findings?.length ?? 0} findings kept, ${brief.research.rejected ?? 0} rejected and not copied`
    : `from Brief Maker (${brief.source.document_id}): ${spineSummary(brief.spine) || 'no spine parts filled in'}`)
  return brief
}

/** The link from a Brief node into a node (not yet in the document). */
export const briefLink = (briefId: Id, to: LinkEndpoint): Link => ({ id: newId('link'), v: 1, field_v: {}, from: { kind: 'brief', id: briefId }, to, role: 'brief' })

// ── Scope: which brief a node (and a job on it) reads ─────────────────────────────────────────────

/** A node's brief, from its scope: its own link, else the nearest upstream. */
export interface BriefInScope {
  brief: BriefNode
  /** 'link': linked into this node; 'upstream': carried from the Script (or Storyboard) that drives it. */
  via: 'link' | 'upstream'
  linkId?: Id
  /** The upstream node it came through. */
  through?: Id
  item: ScopeItem
}

/** The brief in a node's scope, or undefined. */
export function briefOf(d: Doc, nodeId: Id): BriefInScope | undefined {
  const it = scopeOf(d, nodeId).find((x) => x.kind === 'brief' && !x.research)
  const brief = it ? d.briefs?.[it.id] : undefined
  if (!it || !brief) return undefined
  return { brief, via: it.via === 'link' ? 'link' : 'upstream', ...(it.linkId ? { linkId: it.linkId } : {}), ...(it.through ? { through: it.through } : {}), item: it }
}

/** The nodes whose scope a job on `node` reads for its brief, nearest first: a shot reads its storyboard, then
 *  the videos that storyboard renders (a frame, a clip, a frame change); a film reads itself, then the storyboard it
 *  plays even with no link drawn between them (the main film and the main storyboard; #548); any other node reads itself. */
function readers(d: Doc, node: LinkEndpoint): Id[] {
  if (node.kind === 'video') {
    const sb = storyboardOfVideo(d, node.id)?.id
    return sb ? [node.id, sb] : [node.id]
  }
  if (node.kind !== 'shot') return [node.id]
  const sb = d.shots[node.id]?.storyboard_id
  if (!sb) return []
  const videos = Object.values(d.links ?? {}).filter((l) => l.role === 'renders' && l.from.id === sb).map((l) => l.to.id)
  const own = d.storyboards[sb]?.video_id
  return [sb, ...(own ? [own] : []), ...videos]
}

/** The brief a job on `node` reads, and its node: undefined when there is none. */
export function briefForJob(d: Doc, node: LinkEndpoint): BriefInScope | undefined {
  for (const id of readers(d, node)) {
    const b = briefOf(d, id)
    if (b) return b
  }
  return undefined
}

/**
 * The brief linked straight to the NEWEST Format set made from this film (its master the film, or an ad
 * render of it): what Make all sizes reads (re-test N2; owner 2026-11-18). The sizes are planned on the Film
 * node and land in a new set, so neither read the set the person linked, while its Booth said "the sizes read
 * this brief". The explicit link overrides the film's own brief, as on any node. Only the newest set decides:
 * when it has no brief link the film's own brief does, whatever an older set is linked to. Undefined: the
 * newest set has none (or the film has no set).
 */
export function sizesBriefOf(d: Doc, videoId: Id): { setId: Id; briefId: Id } | undefined {
  const newest = Object.values(d.format_sets ?? {}).filter((s) => {
    const m = s.master
    return (m.kind === 'video' && m.id === videoId) || (m.kind === 'render' && d.renders?.[m.id]?.video_id === videoId)
  }).sort((a, b) => (a.id < b.id ? 1 : -1))[0]
  if (!newest) return undefined
  const l = Object.values(d.links ?? {}).find((x) => x.role === 'brief' && x.from.kind === 'brief' && x.to.kind === 'format_set' && x.to.id === newest.id && d.briefs?.[x.from.id] && !isResearchNode(d.briefs[x.from.id]))
  return l ? { setId: newest.id, briefId: l.from.id } : undefined
}

/** The brief Make all sizes reads: the one linked to the film's newest Format set, else the film's own. */
export function sizesBrief(d: Doc, videoId: Id): BriefNode | undefined {
  const linked = sizesBriefOf(d, videoId)
  return linked ? d.briefs?.[linked.briefId] : briefForJob(d, { kind: 'video', id: videoId })?.brief
}

/** "must be", "should read", "is": the words between a mandatory's label and its line. */
const LINE_VERB = /^(?:(?:must|should|will|shall)\s+(?:be|read|say)|reads?|says?|is|to\s+be|as|of)\b\s*[:\-\u2013\u2014]?\s*/i

/** The line a brief says the film ends on, from its mandatories ("End on the line: Lumo. Dein Licht.",
 *  "End line – …", "End line must be "…"", "Sign-off: …", "Tagline: …"): the quoted words when it quotes them
 *  (lib/quotes.ts), else what follows the label and its verb. Undefined: it names none. */
const OPENS = /(?:^|[\s(])['"\u2018\u201c](?=[\p{L}\p{N}])/gu
const CLOSES = /(?<=[\p{L}\p{N}.!?,])['"\u2019\u201d](?=$|[\s.,;:!?)])/gu

/** A brief's mandatories with a quoted line that was cut into two items put back together ("'Keep out of reach of children."
 *  and "Read the label before use.'"): a carrier that split the brief at its full stops (UAT acceptance A54, a Territories
 *  route's brief), so neither the end line nor the legal line was found. An apostrophe ("children's") is not a quote. */
export function wholeMandatories(list: readonly string[] | undefined): string[] {
  const open = (t: string) => (t.match(OPENS)?.length ?? 0) > (t.match(CLOSES)?.length ?? 0)
  const out: string[] = []
  let held: string | null = null
  for (const m of list ?? []) {
    const t: string = held === null ? m : `${held} ${m.trim()}`
    if (open(t)) held = t
    else { out.push(t); held = null }
  }
  if (held !== null) out.push(held)
  return out
}

export function endLineOf(spine: BriefSpine | undefined): string | undefined {
  const mandatories = wholeMandatories(spine?.mandatories)
  for (const m of mandatories) {
    const hit = /\b(?:end(?:s|ing)?\s+(?:on|with)\s+(?:the\s+)?(?:line|words|super)|end[\s-]?line|sign[\s-]?off(?:\s+line)?|tag[\s-]?line|brand\s+line)\b\s*(?:[:\-\u2013\u2014]\s*)?(.+)$/i.exec(m.trim())
    if (!hit) continue
    const line = quoted(hit[1]) ?? hit[1].trim().replace(LINE_VERB, '').replace(/^["'\u201c\u2018]+|["'\u201d\u2019]+$/g, '').trim()
    if (line) return line.slice(0, 200)
  }
  // A safety net for a brief that states the line without labelling it ("'Refill. Not landfill.' used word for word",
  // "Use 'Refill. Not landfill.' word for word everywhere"): the quoted words of an item that says to keep them word
  // for word. Never the legal or warning line ("Include 'Keep out of reach of children.' word for word"). Acceptance
  // run, 2026-11-25 (A8): the end card got no line from such a mandatory.
  for (const m of mandatories) {
    if (!VERBATIM.test(m) || CARRY.test(m) || LEGAL_LABEL.test(m.trim()) || WARNING.test(m) || /\b(?:legal|disclaimer|small print|label)\b/i.test(m)) continue
    const line = quoted(m)
    if (line && /\S\s+\S|\S{3,}/.test(line)) return line.slice(0, 200)
  }
  return undefined
}

/** "word for word", "verbatim", "exactly as written": a mandatory that says to keep its quoted words unchanged. */
const VERBATIM = /\b(?:word\s+for\s+word|verbatim|exactly\s+as\s+written)\b/i

/** A warning a drink carries by law or custom (caffeine, alcohol, pregnancy, health): its own mandatory is the legal line. */
// A household product's warning is one too (UAT acceptance A54: "Keep out of reach of children. Read the label before use.").
const WARNING = /\b(?:caffeine|alcohol|health warning|not recommended for|pregnan\w*|contains (?:caffeine|alcohol|nuts|sulphites|allergens?)|keep out of (?:the )?reach of children|read the label(?: before use)?)\b/i
/** "Include '…'", "must carry '…'", "Carry: …": a mandatory that names the words to carry. */
const CARRY = /\b(?:must\s+(?:carry|include)|carr(?:y|ies)|include)\b/i
const LEGAL_LABEL = /^(?:legal(?:\s+line)?|disclaimer|small print)\s*[:\-\u2013\u2014]\s*/i
const WARNING_LABEL = /^(?:(?:show|add|carry|include)\s+)?(?:the\s+)?(?:(?:health|caffeine|alcohol)\s+)?warning\s*[:\-\u2013\u2014]\s*/i
const CARRY_LABEL = /^(?:the\s+(?:film|ad|card|end card)\s+)?(?:must\s+|should\s+)?(?:carr(?:y|ies)|include)\s*[:\-\u2013\u2014]?\s*/i

/** The call to action a brief states, by its label only ("Call to action: Book your table", "CTA: 'Find a shop'"): what an end
 *  card's own field takes (80 characters). Never guessed from another line. */
export function ctaOf(spine: BriefSpine | undefined): string | undefined {
  for (const m of wholeMandatories(spine?.mandatories)) {
    const hit = /^\s*(?:the\s+)?(?:call[\s-]to[\s-]action|cta)\b\s*(?:(?:must be|should be|is|reads?)\b\s*:?|[:\-\u2013\u2014])\s*(.+)$/i.exec(m)
    const line = hit && (quoted(hit[1]) ?? hit[1]).trim().replace(/^["'\u201c\u2018]+|["'\u201d\u2019]+$/g, '').trim()
    if (line && line.length <= 80 && !line.endsWith('…')) return line
  }
  return undefined
}

/** The legal line a brief carries among its mandatories ("Legal: Please drink responsibly", "Must carry 18+ only",
 *  "Terms apply"; and one that quotes the line to carry: "Include 'Contains caffeine. Not recommended for children or
 *  pregnant women.' To confirm: the wording against GB rules", "Carry: …"): the words to carry only, never the "To
 *  confirm: …" tail. Undefined: it names none. The film's end card carries it (UAT 2026-11-22: the end card had no
 *  legal line; 2026-11-24: a quoted caffeine warning was missed). */
export function legalOf(spine: BriefSpine | undefined): string | undefined {
  const mandatories = wholeMandatories(spine?.mandatories)
  // The "Include '…'" / "must carry …" / "Carry: …" forms win over any other mandatory that merely mentions legal.
  const forms = (m: string) => /\b(?:must\s+)?(?:carry|carries|include)\b\s*[:\-\u2013\u2014]?\s*['"\u2018\u201c]/i.test(m)
  for (const m of [...mandatories.filter(forms), ...mandatories.filter((x) => !forms(x))]) {
    const text = m.trim().replace(/\s*\bTo confirm\s*:[\s\S]*$/i, '').trim()
    const keyword = /\b(legal|disclaimer|small print|drink(?:\s+\w+)?\s+responsibl[ey]|responsibl[ey]|18\+|over[\s-]18|t&cs?|terms\s+(?:and|&)\s+conditions|terms apply|age[\s-]?(?:gate|verif)\w*)\b/i.test(text)
    const warned = WARNING.test(text) && (CARRY.test(text) || /\bwarning\b/i.test(text) || !!quoted(text))
    const carried = /\b(?:must\s+)?carry\b\s*[:\-\u2013\u2014'"\u2018\u201c]/i.test(text)
    if (!keyword && !warned && !carried && !(forms(m) && !/\b(?:end(?:s|ing)?\s+(?:on|with|line)|end[\s-]?line|sign[\s-]?off|tag[\s-]?line|brand\s+line)\b/i.test(m))) continue
    const q = quoted(text)
    // Only a quoted sentence-like line counts (words and a full stop, or a warning phrase): a stray quoted word
    // near "legal" ('Cornish') is never the legal line, and the mandatory is skipped, not read whole.
    if (q !== undefined && !(/\S\s+\S/.test(q) && (/[.!?]/.test(q) || WARNING.test(q)))) continue
    const line = (q ?? text.replace(LEGAL_LABEL, '').replace(WARNING_LABEL, '').replace(CARRY_LABEL, '').replace(LINE_VERB, '')).replace(/^["'\u201c\u2018]+|["'\u201d\u2019]+$/g, '').trim()
    if (line) return line.slice(0, 200)
  }
  return undefined
}

/** JobInput.brief: the title and the spine; and the whole brief only on an op whose opReads row has brief.entire (the
 *  Set's Producer: features/producer-whole-brief.clan). Every other op's brief is as it was, byte for byte. */
const jobBrief = (b: BriefNode, op: Op): JobBrief => ({
  title: b.title.slice(0, 200) || 'Brief', spine: withoutNarrow(b.spine, BRIEF_PARTS[op] ?? []),
  ...(OP_READS[op]?.brief.entire && b.whole?.parts.length ? { whole: b.whole } : {}),
  ...(b.route ? { route: jobRoute(b.route) } : {}),
})

/**
 * The job's input with the node's brief added (on the director-backed ops), and its inputs row. No brief, or
 * another op: the input as it was, byte for byte.
 */
export function withBrief(d: Doc, op: Op, node: LinkEndpoint, input: JobInput, from: readonly LinkEndpoint[] = []): { input: JobInput; rows: JobInputRow[] } {
  if (!BRIEF_OPS.includes(op) || input.brief) return { input, rows: [] }
  // A canvas Generate made from a selection (features/claude-layer.clan item 1) reads the briefs in the selection's scopes
  // (a brief or a Territories route linked to a selected node, or upstream of one): exactly one goes; two or more, none,
  // and a row says so. Nothing is guessed. With none, the rules below (the node's own, then the project's only brief).
  const picked = selectionBrief(d, from)
  if (picked?.clash) {
    return { input, rows: [{ kind: 'brief', used_as: `no brief: the selection links ${picked.clash} briefs`, included: false }] }
  }
  if (picked?.brief) {
    const p = picked.brief
    const row: JobInputRow = { kind: 'brief', ref: p.brief.id, ...(p.linkId ? { link_id: p.linkId } : {}), used_as: 'brief (linked to the selection)', included: true, text: `${p.brief.title} v${p.brief.source.version}`.slice(0, 200) }
    return { input: { ...input, brief: jobBrief(p.brief, op) }, rows: [row] }
  }
  const b = briefForJob(d, node)
  // A Generate on the canvas runs for a group or a sketch area, which no brief links into: it reads the project's
  // brief when the project has exactly one (features/pt-dex-context.clan). Two or more: none, rather than a guess.
  const only = !b && op === 'generate' ? onlyBrief(d) : undefined
  if (only) {
    const row: JobInputRow = { kind: 'brief', ref: only.id, used_as: "brief (the project's)", included: true, text: `${only.title} v${only.source.version}`.slice(0, 200) }
    return { input: { ...input, brief: jobBrief(only, op) }, rows: [row] }
  }
  if (!b) return { input, rows: [] }
  const row: JobInputRow = {
    kind: 'brief', ref: b.brief.id, ...(b.linkId ? { link_id: b.linkId } : {}), used_as: b.via === 'link' ? 'brief' : 'brief (from its script)', included: true,
    text: `${b.brief.title} v${b.brief.source.version}`.slice(0, 200),
  }
  return { input: { ...input, brief: jobBrief(b.brief, op) }, rows: [row] }
}

/** The brief the selection's scopes hold (features/claude-layer.clan item 1): one, or how many when two or more.
 *  Undefined: the selection holds none (or there is no selection). */
export function selectionBrief(d: Doc, from: readonly LinkEndpoint[]): { brief?: BriefInScope; clash?: number } | undefined {
  const found = new Map<Id, BriefInScope>()
  for (const e of from) {
    const b = briefOf(d, e.id)
    if (b && !found.has(b.brief.id)) found.set(b.brief.id, b)
  }
  if (found.size > 1) return { clash: found.size }
  return found.size ? { brief: [...found.values()][0] } : undefined
}

/** The project's Brief node when it has exactly one; undefined with none or several. */
function onlyBrief(d: Doc): BriefNode | undefined {
  const all = briefsList(d)
  return all.length === 1 ? all[0] : undefined
}

/** "What Dex will send" lists the brief: one row, its words and where it comes from. */
export interface BriefSendRow {
  key: string
  briefId: Id
  /** "Brief · First Light brief · v2". */
  label: string
  /** "proposition, audience, tone, feel, 2 mandatories · linked" or "… · from Script · First Light". */
  detail: string
  via: 'link' | 'upstream'
}

export function briefSendRow(d: Doc, nodeId: Id, op?: Op): BriefSendRow | undefined {
  const b = briefOf(d, nodeId)
  if (!b) return undefined
  const t = b.through
  // "from Script · First Light"; a node with only its default name is "from the Script" (UAT round 4, R4-F8: "from Script · Script").
  const named = (kind: string, title: string | undefined) => (title?.trim() && title.trim().toLowerCase() !== kind.toLowerCase() ? `${kind} · ${title.trim()}` : `the ${kind}`)
  const from = b.via === 'link' ? 'linked'
    : `from ${t && d.scripts?.[t] ? named('Script', d.scripts[t].title) : t && d.storyboards?.[t] ? named('Storyboard', d.storyboards[t].title) : t && d.videos?.[t] ? named('Film', d.videos[t].title) : 'upstream'}`
  // The Set's Producer reads the whole brief too (features/producer-whole-brief.clan): its size, and whether it was cut.
  const whole = op && OP_READS[op]?.brief.entire && b.brief.whole ? `the whole brief: ${wholeSummary(b.brief.whole)}` : ''
  return { key: `brief:${b.brief.id}`, briefId: b.brief.id, label: b.item.label, detail: [spineSummary(spineForOp(b.brief.spine, op)), whole, from].filter(Boolean).join(' · '), via: b.via }
}

/** The nodes a Brief node feeds, as its card says ("Feeds Script · Main, and what it drives"): its own links. */
export function briefFeeds(d: Doc, briefId: Id): LinkEndpoint[] {
  return Object.values(d.links ?? {}).filter((l) => l.from.kind === 'brief' && l.from.id === briefId).map((l) => l.to)
}

// ── Update: "Brief changed: update?" ───────────────────────────────────────────────────────────────

/** How a Brief node stands against the brief as it is now: the same, changed (offer the update), or changed
 *  to a version the person already chose not to take. */
export type BriefFreshness = 'same' | 'changed' | 'kept'

export function freshness(b: BriefNode, now: Pick<OsBriefRead, 'dataSha256'> & { data?: unknown }): BriefFreshness {
  if (now.dataSha256 === b.source.data_sha256) return reread(b, now) && b.source.kept !== now.dataSha256 ? 'changed' : 'same'
  if (now.dataSha256 === b.source.kept) return 'kept'
  return 'changed'
}

/** The same brief reads into a fuller spine now (UAT 2026-12-21 R25: a copy frozen when the spine kept 6 mandatories of
 *  120 characters, and no open questions): offered as an update like a changed brief, so a copy taken before is not stuck
 *  with what was cut. Only when the brief's words are at hand (Check for a newer version reads them). */
function reread(b: BriefNode, now: { data?: unknown }): boolean {
  if (b.research || b.route || now.data === undefined) return false
  return spineChanges(b.spine, projectSpine(now.data).spine).length > 0 || fullerParts(b, now.data).length > 0
}

/** What else of the brief would be read now (features/producer-whole-brief.clan): the whole brief and its pictures, for a
 *  copy taken before they were kept or that holds them differently. */
function fullerParts(b: BriefNode, data: unknown): string[] {
  const out: string[] = []
  if (JSON.stringify(b.whole ?? null) !== JSON.stringify(wholeOf(data) ?? null)) out.push('the whole brief')
  const pics = picturesOfBrief(data)
  if (JSON.stringify(b.pictures ?? []) !== JSON.stringify(pics)) out.push(pics.length || b.pictures?.length ? 'its pictures' : '')
  return out.filter(Boolean)
}

/** The spine parts that differ between two spines (what the notice and the decision name). */
function spineChanges(a: BriefSpine, b: BriefSpine): BriefSpinePart[] {
  return BRIEF_SPINE_PARTS.filter((p) => JSON.stringify(a[p] ?? null) !== JSON.stringify(b[p] ?? null))
}

/** The notice a Brief node shows when its brief has changed in Brief Maker, or null. */
export interface BriefNotice {
  briefId: Id
  /** "Brief changed: update?" */
  text: string
  /** "Proposition and tone changed in Brief Maker (now v3)." */
  detail: string
  changes: BriefSpinePart[]
  read: OsBriefRead
}

export function briefNotice(b: BriefNode, now: OsBriefRead): BriefNotice | null {
  if (freshness(b, now) !== 'changed') return null
  if (b.research) return { briefId: b.id, text: 'Research changed: update?', detail: `The research changed in the Research Tool${now.version === b.source.version ? '.' : ` (now v${now.version}).`}`, changes: [], read: now }
  const changes = spineChanges(b.spine, projectSpine(now.data).spine)
  const words = changes.map((p) => (p === 'donts' ? 'don’ts' : p === 'open_questions' ? 'open questions' : p))
  if (now.dataSha256 === b.source.data_sha256) {
    const all = [...words, ...fullerParts(b, now.data)]
    const list = all.length === 1 ? all[0] : `${all.slice(0, -1).join(', ')} and ${all.at(-1)}`
    return { briefId: b.id, text: 'More of this brief can be read: update?', detail: `The brief is the same in Brief Maker. Napkin now reads more of it (every mandatory whole, the scope, open questions and named pictures; for the Set's Producer the whole brief and its pictures): ${list} would change.`, changes, read: now }
  }
  const what = !words.length
    ? 'The brief changed in Brief Maker, but not its spine'
    : `${words.length === 1 ? words[0] : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`} changed in Brief Maker`
  return { briefId: b.id, text: 'Brief changed: update?', detail: `${what.charAt(0).toUpperCase()}${what.slice(1)}${now.version === b.source.version ? '.' : ` (now v${now.version}).`}`, changes, read: now }
}

/** The nodes taking a brief update makes out of date: what it feeds, and what those drive (scope's reach). */
function briefReach(d: Doc, briefId: Id): LinkEndpoint[] {
  const out = new Map<Id, LinkEndpoint>()
  const nodes: { kind: LinkEndpoint['kind']; id: Id }[] = [
    ...Object.values(d.scripts ?? {}).map((x) => ({ kind: 'script' as const, id: x.id })),
    ...Object.values(d.storyboards ?? {}).filter((x) => !x.implicit).map((x) => ({ kind: 'storyboard' as const, id: x.id })),
    ...Object.values(d.videos ?? {}).map((x) => ({ kind: 'video' as const, id: x.id })),
    ...Object.values(d.format_sets ?? {}).map((x) => ({ kind: 'format_set' as const, id: x.id })),
  ]
  for (const n of nodes) if (briefOf(d, n.id)?.brief.id === briefId) out.set(n.id, n)
  return [...out.values()]
}

/** Take the newer research (the person's decision): its copy, title and version change, one decision. A research is background
 *  for the jobs it feeds, so nothing is marked to update. */
async function takeNewerResearch(store: DocumentStore, before: BriefNode, now: OsBriefRead, at: Date): Promise<BriefNode | undefined> {
  const fresh = newResearchNode(now, before.source.how, at)
  await updateDoc(store, (d) => {
    const b = d.briefs?.[before.id]
    if (!b) return
    b.title = fresh.title
    b.research = fresh.research
    b.source = { ...b.source, data_sha256: fresh.source.data_sha256, taken: before.source.taken + 1, version: now.version, at: at.toISOString() }
    delete b.source.kept
  }, `update_from_research ${named(fresh.title, now.version)}`, 'took the newer research')
  return store.get().briefs?.[before.id]
}

/**
 * Take the newer version (the person's decision): the spine, title and version change, one decision
 * (update_from_brief), and what the brief feeds is marked out of date. Nothing is made again by itself.
 */
export async function takeNewer(store: DocumentStore, briefId: Id, now: OsBriefRead, at = new Date()): Promise<BriefNode | undefined> {
  const before = store.get().briefs?.[briefId]
  if (!before || freshness(before, now) === 'same') return before
  if (before.research) return takeNewerResearch(store, before, now, at)
  const { spine, confidential } = projectSpine(now.data)
  const whole = wholeOf(now.data), pictures = picturesOfBrief(now.data)
  const changes = spineChanges(before.spine, spine)
  const taken = before.source.taken + 1
  const version = now.version
  const title = now.title.slice(0, 200) || before.title
  await updateDoc(store, (d) => {
    const b = d.briefs?.[briefId]
    if (!b) return
    b.title = title
    b.spine = spine
    if (whole) b.whole = whole
    else delete b.whole
    if (pictures.length) b.pictures = pictures
    else delete b.pictures
    if (confidential.length) b.confidential = confidential
    else delete b.confidential
    b.source = { ...b.source, data_sha256: now.dataSha256 as BriefNode['source']['data_sha256'], taken, version, at: at.toISOString() }
    delete b.source.kept
    for (const target of briefReach(d, briefId)) {
      const id = newId('stale')
      d.stale[id] = {
        id, v: 1, field_v: {}, target: { kind: target.kind as StaleMark['target']['kind'], id: target.id }, caused_by: { kind: 'brief', id: briefId },
        reason: `${now.dataSha256 === before.source.data_sha256 ? 'The brief is read more fully now' : `The brief changed (v${before.source.version} → v${version})`}${changes.length ? `: ${changes.join(', ')}` : ''}.`.slice(0, 200), marked_at: at.toISOString(),
      }
    }
  }, `update_from_brief ${named(title, version)}`, changes.length ? `took the newer brief: ${changes.join(', ')} changed` : 'took the newer brief; its spine is the same')
  return store.get().briefs?.[briefId]
}

/** Keep this version (the person's decision): the newer one is not taken, and its notice goes until the brief changes again. */
export async function keepVersion(store: DocumentStore, briefId: Id, now: Pick<OsBriefRead, 'dataSha256'>): Promise<void> {
  const b = store.get().briefs?.[briefId]
  if (!b || freshness(b, now) !== 'changed') return
  await updateDoc(store, (d) => {
    const x = d.briefs?.[briefId]
    if (x) x.source = { ...x.source, kept: now.dataSha256 as BriefNode['source']['data_sha256'] }
  }, `keep the brief ${named(b.title, b.source.version)}`, 'Brief Maker has a newer version; it was not taken')
}

// ── The Review flags: a job that breaks a mandatory or a don't (never blocking) ────────────────────

/** One line the work breaks, as the relay keeps it (director.schema.json briefFlags). */
export interface BriefFlag { kind: 'mandatory' | 'dont'; line: string; note: string }

const FLAG_TARGETS: readonly TargetKind[] = ['script', 'storyboard', 'video', 'format_set', 'shot', 'size', 'render', 'frame', 'generation']

/** The flags a finished job's agent named (Dex's plan, frame or clip; the cutter's cut). */
export function flagsOf(job: Pick<Job, 'director'>): BriefFlag[] {
  const f = (job.director?.output as { briefFlags?: unknown } | undefined)?.briefFlags
  return Array.isArray(f) ? f.filter((x): x is BriefFlag => !!x && typeof x === 'object' && typeof (x as BriefFlag).line === 'string') : []
}

/**
 * Write a job's Review flags as Jude's checks on the job's node, with the brief they read: one decision by
 * Jude, never an ask and never a block. Once per job (a job whose checks are written is left alone).
 */
export async function recordBriefFlags(store: DocumentStore, job: Pick<Job, 'jobId' | 'director'>): Promise<Check[]> {
  const flags = flagsOf(job)
  const d = store.get()
  const entry = d.jobs[job.jobId]
  if (!flags.length || !entry) return []
  if (Object.values(d.checks).some((c) => c.job_id === job.jobId && c.brief_id)) return []
  const briefId = entry.inputs?.find((r) => r.kind === 'brief')?.ref
  const node = entry.node
  if (!briefId || !d.briefs?.[briefId] || !FLAG_TARGETS.includes(node.kind as TargetKind)) return []
  const made: Check[] = flags.map((f) => ({
    id: newId('check'), v: 1, field_v: {}, target: { kind: node.kind as TargetKind, id: node.id }, crew: 'jude', job_id: job.jobId,
    result: 'flag', reason_code: f.kind === 'dont' ? 'brief_dont' : 'brief_mandatory', brief_id: briefId, note: `${f.line}: ${f.note}`.slice(0, 300),
  }))
  const docId = store.documentId?.()
  await landUpdate(store, (x) => {
    for (const c of made) x.checks[c.id] = c
  }, {
    action: `flag ${made.length === 1 ? 'a line' : `${made.length} lines`} of the brief ${named(d.briefs[briefId].title, d.briefs[briefId].source.version)}`,
    rationale: flags.map((f) => `${f.kind === 'dont' ? 'don\u2019t' : 'mandatory'} \u201c${f.line}\u201d: ${f.note}`).join(' \u00b7 ').slice(0, 1000),
    agent: 'jude', ...(docId ? { cites: [`${docId}#jobs[${job.jobId}]`] } : {}),
  })
  return made
}

/** The Review flags on a node that nobody has ignored: what its amber mark counts. */
export function briefFlagsOn(d: Doc, nodeId: Id): Check[] {
  return Object.values(d.checks ?? {}).filter((c) => c.brief_id && c.result === 'flag' && !c.ignored && c.target.id === nodeId)
}

/** Ignore a Review flag (the person's decision): it stays in Decisions, its amber mark goes. */
export async function ignoreBriefFlag(store: DocumentStore, checkId: Id, by: PersonRef, at = new Date()): Promise<void> {
  const c = store.get().checks[checkId]
  if (!c || c.ignored) return
  await updateDoc(store, (d) => {
    const x = d.checks[checkId]
    if (x) x.ignored = { by, at: at.toISOString() }
  }, `ignore the brief flag \u201c${c.note.split(':')[0]}\u201d`)
}
