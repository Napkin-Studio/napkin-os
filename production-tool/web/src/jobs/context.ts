// JobInput.context (features/pt-dex-context.clan; relay-api input.context): what the project holds for Dex besides
// pictures and the person's words. Before this nothing filled it, so the Brand board's rules never reached Dex
// (namedInput sends a palette, typography or rule ref as a picture only, its swatches, font and rule dropped).
//
// - The project's brand: every named ref with a brand role, as brandKit (campaign/layout.ts) reads it for the
//   sizes, so Dex and the layout read one brand: a palette's swatches, a typography ref's font and use, a brand
//   rule's do, don't or tone.
// - The documents linked into the node (and, for a shot, into its storyboard and the videos it renders), by their
//   whole excerpt (up to 2,000 characters, relay docread EXCERPT_MAX): background only. A linked Research node goes the
//   same way: its headline and kept findings (brief/research.ts), within the same limits.
// - The notes (texts) linked into the node, a shot's own for its frame (linkedText.ts linkedTexts), as `note` items titled
//   "Linked note": direction Dex follows and never copies (features/pt-context-budgets.clan, owner 2026-12-11). They no
//   longer join input.text, which holds the person's own words (and a canvas selection's selected notes, the instruction).
// The brief is input.brief (brief/model.ts), so it never comes here. The size planner's logo is described as a brand rule
// (features/art-director.clan, decision B). The relay cuts this to each op's kinds and budget, from the same table
// (common opReads, read here as CONTEXT_BUDGET), before Dex reads it, and takes on-screen copy out of what an image or a
// video job reads; this side only keeps the request within the contract.

import type { Id, JobContext, JobInput, JobInputRow, LinkEndpoint, NamedRef, Op, ProductionDocument } from '../contracts/types'
import { scopeOf } from '../model/scope'
import { refName, refsList } from '../model/selectors'
import { linkedTexts, readers, READS_WORDS } from './linkedText'
import { OP_READS } from '../contracts/load'
import { cutTurns, firstTurns, shapeOnly } from '../doc/heard'
import { brandClanForJob, brandClanScope, brandClanWords } from '../brandClan/model'
import { researchBackground } from '../brief/research'

type Doc = ProductionDocument

/** The ops whose director reads input.context: every op of common opReads (the relay cuts it for exactly these:
 *  relay/job_context.py). A view (the same character turned) reads none. edit_plan is not an op. */
export const CONTEXT_OPS: readonly Op[] = (Object.keys(OP_READS) as (Op | 'edit_plan')[]).filter((k): k is Op => k !== 'edit_plan')

/** Per op: the characters of context its director reads in all, and the kinds it keeps, in order (common opReads; the relay
 *  cuts by the same table). Picture ops read the brand's imagery and palette before its tone, then the linked notes and the
 *  documents; writing ops keep the notes and the tone first (features/claude-layer.clan, features/pt-context-budgets.clan).
 *  edit_plan is not an op: the edit planner (a region_edit with input.editPlan) reads it. */
export const CONTEXT_BUDGET: Record<string, readonly [number, readonly JobContext['kind'][]]> = Object.fromEntries(Object.entries(OP_READS).map(([op, r]) => [op, [r!.context.chars, r!.context.kinds]]))

/** The ops a note linked into the node goes with (as a `note` item): those that read the node's words (linkedText.ts
 *  READS_WORDS: make, plan, write) and the size planner. */
const LINKED_NOTE_OPS: readonly Op[] = [...READS_WORDS, 'resize']
/** The title a linked note goes with: the relay reads it as direction, never the person's own words (relay/job_context.py). */
export const LINKED_NOTE = 'Linked note'

/** resize reads context only on the size planner's step (features/art-director.clan, slice C): a size made reads none.
 *  A cutdown likewise only on its plan step (features/claude-layer.clan). */
const readsContext = (op: Op, input: Pick<JobInput, 'resize' | 'cutdown'>) =>
  CONTEXT_OPS.includes(op) && (op !== 'resize' || input.resize?.step === 'plan') && (op !== 'cutdown' || input.cutdown?.step === 'plan')

/** At most this many items (the contract allows 16), each text at most TEXT_MAX, all of them at most TOTAL_MAX. */
export const ITEMS_MAX = 16
export const TEXT_MAX = 2000
export const TOTAL_MAX = 8000
/** A listening sheet's own most (relay-api JobInput.context text). */
const HEARD_MAX = 4000

interface Item { ctx: JobContext; row: JobInputRow }

const cut = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1).replace(/\s+\S*$/, '')}…`)
const hex = (x: string) => (x.startsWith('#') ? x : `#${x}`).toUpperCase()
const RULE_WORD = { do: 'Do', dont: "Don't", tone: 'Tone' } as const

/** A brand ref's words: "Navy #0A1F44, Sand #E8DCC4"; "Inter Bold (headlines)"; "Don't: …". Undefined: it holds none. */
export function brandWords(r: NamedRef): { kind: JobContext['kind']; text: string } | undefined {
  if (r.role === 'palette' && r.swatches?.length) {
    return { kind: 'palette', text: r.swatches.map((s) => (s.name?.trim() ? `${s.name.trim()} ${hex(s.hex)}` : hex(s.hex))).join(', ') }
  }
  if (r.role === 'typography' && r.font?.family?.trim()) {
    return { kind: 'typography', text: `${r.font.family.trim()}${r.font.use?.trim() ? ` (${r.font.use.trim()})` : ''}` }
  }
  if (r.role === 'brand_rule' && r.rule?.text?.trim()) return { kind: 'brand_rule', text: `${RULE_WORD[r.rule.kind] ?? 'Rule'}: ${r.rule.text.trim()}` }
  return undefined
}

const USED_AS: Record<JobContext['kind'], string> = { brand_rule: 'brand rule', imagery: 'brand imagery', palette: 'brand palette', typography: 'brand typography', document: 'background document', note: 'note', media: 'media file, as words', heard: 'recording, written down' }

// ── Which brand a job reads (UAT round 3 R3-2: every brand ref went on every op, and "use only these colours" turned
// a midday photo into a navy night with a flat coral sun) ──────────────────────────────────────────────────────────
//
// - A brand rule (do, don't, tone) goes with every op that reads the look: it is the client's rule wherever it is.
// - The palette and the type go only with brand work: a Brand board linked into the node (or into a note it reads), a
//   brief in its scope, a product, logo or brand picture in the job, or the person's words naming brand work (an ad, a
//   poster, a product, a logo). The palette goes as accents unless the person says strict.
// - An edit of a picture (a Fill, a Change this frame) reads no brand unless it is brand work.
// The Generate tray lists each item with its tick (BrandChoice), so a person can leave one out or put one in.

/** The person's call on the brand for one job (the Generate tray's ticks). */
export interface BrandChoice {
  /** Brand refs the person left out of this job. */
  leave?: readonly Id[]
  /** Brand refs the person put in although the op would leave them out. */
  add?: readonly Id[]
  /** The palette is the only colours ("Strict:"), not accents. */
  strict?: boolean
  /** The job is brand work for a reason the document alone cannot see (a selected note a Brand board links into). */
  work?: boolean
}

/** The ops that are edits of a picture: no brand unless the job is brand work. */
const EDIT_OPS: readonly Op[] = ['region_edit', 'frame_edit']
/** Words that make a job brand work. */
const BRAND_WORDS = /\b(brand(?:ed|ing)?|logos?|products?|pack(?:shot|aging|age)?s?|adverts?|advertising|ads?|posters?|billboards?|banners?|campaign|key ?visual|labels?|flyers?|hoardings?|mock-?ups?|social posts?)\b/i
const BRAND_REF_ROLES: readonly string[] = ['product', 'logo', 'palette', 'typography', 'brand_rule']

/** Is a Brand board linked into the node (or what it reads: its storyboard and films for a shot, a note it reads)?
 *  `from`: the selection a canvas Generate is made from (features/claude-layer.clan item 1). */
export function brandLinked(d: Doc, node: LinkEndpoint, from: readonly LinkEndpoint[] = []): boolean {
  const links = Object.values(d.links ?? {})
  const nodes = new Set(readers(d, node, from))
  // The texts these nodes read: a brand board linked into one of them means "use this brand" too.
  for (const l of links) if (nodes.has(l.to.id) && (['text', 'note', 'ink'] as string[]).includes(l.from.kind)) nodes.add(l.from.id)
  return links.some((l) => l.role === 'brand' && nodes.has(l.to.id))
}

/**
 * Is this job brand work, so the palette and the type go with it? A brief is another client's work unless a Brand board
 * is linked to it (UAT round 4 S2-6: the Quietboil brief took the Harbour palette and type, the project's only brand):
 * with a brief and no linked Brand board, nothing of the project's brand goes unless the person ticks it.
 */
export function brandWork(d: Doc, node: LinkEndpoint, input: Pick<JobInput, 'text' | 'brief' | 'refs'>, from: readonly LinkEndpoint[] = []): boolean {
  if (input.brief) return brandLinked(d, node, from)
  if (input.text && BRAND_WORDS.test(input.text)) return true
  if ((input.refs ?? []).some((r) => BRAND_REF_ROLES.includes(r.role))) return true
  return brandLinked(d, node, from)
}

export interface BrandRow {
  /** The brand ref's id, or for a Brand Clan node its id (bclan_…); `key` then names the item. */
  ref: Id
  /** A Brand Clan node's item ("tone", "rule:mint-accent", "palette", "type"); absent for a project brand ref. */
  key?: string
  /** The Brand Clan it comes from ("Zero v2"), for the tray. */
  from?: string
  kind: 'brand_rule' | 'imagery' | 'palette' | 'typography'
  /** "@harbour_palette", or the ref's own label. */
  label: string
  /** "Navy #0A1F44, Sand #E8DCC4". */
  text: string
  /** Whether it goes with this job, after the person's ticks. */
  on: boolean
  /** Whether it would go without a tick. */
  byDefault: boolean
}

/** The kinds of brand row in the order `op` reads them (CONTEXT_BUDGET; features/claude-layer.clan item 2): a picture op reads
 *  the imagery and palette before the tone, a writing op the tone first. A kind the op does not read goes last. */
function kindOrder(op: Op): BrandRow['kind'][] {
  const read = (CONTEXT_BUDGET[op]?.[1] ?? []).filter((k): k is BrandRow['kind'] => k === 'brand_rule' || k === 'imagery' || k === 'palette' || k === 'typography')
  return [...read, ...(['brand_rule', 'imagery', 'palette', 'typography'] as const).filter((k) => !read.includes(k))]
}

/** The project's brand refs as one job reads them, in the order `op` reads them, each with whether it goes (the tray's
 *  rows). `from`: the selection a canvas Generate is made from (features/claude-layer.clan item 1). */
export function brandRows(d: Doc, op: Op, node: LinkEndpoint, input: Pick<JobInput, 'text' | 'brief' | 'refs' | 'resize'>, choice: BrandChoice = {}, from: readonly LinkEndpoint[] = []): BrandRow[] {
  if (!readsContext(op, input)) return []
  const order = kindOrder(op)
  const work = !!choice.work || brandWork(d, node, input, from)
  // A brief with no Brand board linked: none of the project's brand by default, not even its rules (they are another
  // client's); the tray's ticks still put one in (S2-6).
  const foreign = !!input.brief && !work
  const rows: BrandRow[] = []
  // The Brand Clan linked into the node, or the nearest up the canvas (Brand Clan phase 2, DESIGN 4a): a link is the person's
  // "use this brand", so its words and look go with every job that reads the look; a tray tick can still leave one out.
  const bc = brandClanForJob(d, node, from)
  if (bc) {
    for (const w of brandClanWords(bc.node)) {
      const tick = `${bc.node.id}#${w.key}`
      // An edit keeps today's default (the rules, or everything for brand work) unless the Brand Clan is linked to this very
      // node: a direct link is the person's "make this image on brand", so its full look and words go with the edit too.
      // One inherited from further up the canvas doesn't push its palette into every frame edit.
      // An imagery item is the brand's picture rule (its bans and style), so an edit keeps it as it keeps the rules.
      const byDefault = EDIT_OPS.includes(op) ? work || w.kind === 'brand_rule' || w.kind === 'imagery' || bc.via === 'link' : true
      const on = choice.add?.includes(tick) ? true : choice.leave?.includes(tick) ? false : byDefault
      rows.push({ ref: bc.node.id, key: w.key, from: `${bc.node.title} v${bc.node.source.version}`, kind: w.kind, label: `${bc.node.title} · ${w.kind === 'palette' ? 'colours' : w.kind === 'typography' ? 'type' : w.kind === 'imagery' ? 'imagery' : 'rule'}`, text: w.text, on, byDefault })
    }
  }
  for (const r of refsList(d)) {
    const w = brandWords(r)
    if (!w || w.kind === 'note' || w.kind === 'document') continue
    const kind = w.kind as BrandRow['kind']
    const byDefault = foreign ? false : EDIT_OPS.includes(op) ? work : kind === 'brand_rule' || work
    const on = choice.add?.includes(r.id) ? true : choice.leave?.includes(r.id) ? false : byDefault
    rows.push({ ref: r.id, kind, label: r.label?.trim() || `@${refName(r)}`, text: w.text, on, byDefault })
  }
  // A stable sort: within a kind, the Brand Clan's items keep their order, then the project's refs.
  return rows.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))
}

/** The brand items a job sends, in the order the op reads them; a palette says whether it is accents or strict. */
function brandItems(d: Doc, op: Op, node: LinkEndpoint, input: JobInput, choice: BrandChoice = {}, from: readonly LinkEndpoint[] = []): Item[] {
  return brandRows(d, op, node, input, choice, from).filter((b) => b.on).map((b) => {
    const title = cut(b.label, 200)
    const text = cut(b.kind === 'palette' ? `${choice.strict ? 'Strict' : 'Accents'}: ${b.text}` : b.text, TEXT_MAX)
    return { ctx: { kind: b.kind, title, text }, row: { kind: 'brand', ref: b.ref, used_as: b.key ? `Brand Clan ${USED_AS[b.kind]}` : USED_AS[b.kind], included: true, text: cut(text, 200) } }
  })
}

/** The documents linked into the node (and up a shot's chain, or into the selection), once each, that have an excerpt to read. */
function documentItems(d: Doc, node: LinkEndpoint, from: readonly LinkEndpoint[] = []): Item[] {
  const seen = new Set<Id>()
  const out: Item[] = []
  for (const n of readers(d, node, from)) {
    for (const it of scopeOf(d, n)) {
      // A linked Research node (features/pt-upstream-node-open.clan; owner 2026-12-11): its headline and kept findings, verified and
      // proposed (never rejected), as a background document, the way a linked PDF goes.
      if (it.kind === 'brief' && it.research && it.via !== 'mention' && !seen.has(it.id)) {
        seen.add(it.id)
        const b = d.briefs?.[it.id]
        const bg = b ? researchBackground(b) : undefined
        if (b && bg) out.push({
          ctx: { kind: 'document', title: cut(bg.title, 200), text: cut(bg.text, TEXT_MAX) },
          row: { kind: 'document', ref: b.id, ...(it.linkId ? { link_id: it.linkId } : {}), used_as: 'background research', included: true, text: cut(bg.title, 200) },
        })
        continue
      }
      if (it.kind !== 'document' || it.via === 'mention' || seen.has(it.id)) continue
      seen.add(it.id)
      const doc = d.documents?.[it.id]
      const excerpt = doc?.excerpt?.trim()
      if (!doc || !excerpt) continue
      out.push({
        ctx: { kind: 'document', title: cut(doc.title, 200), text: cut(excerpt, TEXT_MAX) },
        row: { kind: 'document', ref: doc.id, ...(it.linkId ? { link_id: it.linkId } : {}), used_as: USED_AS.document, included: true, text: cut(doc.title, 200) },
      })
    }
  }
  return out
}

/** Does `op` read media files (features/pt-media-inputs.clan)? Their kind is in its opReads row (CONTEXT_BUDGET). */
export const readsMedia = (op: Op) => !!CONTEXT_BUDGET[op]?.[1].includes('media')

/** What each use of a media file asks of the job, in Claude's words (features/pt-media-inputs.clan). */
const MEDIA_USE: Record<string, string> = {
  input: 'Background: let it inform what is written, planned or drawn.',
  motion: 'Move like this: copy its camera and pace.',
  track: 'The film is timed to it: plan to its length; its words are the words heard.',
  like: 'Make it like this: copy its structure, pace and feel, never its words, names or claims.',
  voice: 'Speak in this voice: the line is spoken by this voice.',
}

/** A person's own sound to put in the ad (features/audio-inputs.clan). */
const OWN_SOUND = 'A finished sound that plays in the ad as it is: plan the moment it needs, never describe it as made or changed.'
/** What an op with no room for recordings reads of one that was written down: its first turns. */
const SHORT_HEARD = 400

/** A media file as words for Claude, who cannot hear or watch it: its use, length, card (a video's) and the person's words,
 *  else the start of what was written down (or that none were typed, or that it has none). `about`: what the person said
 *  of a sound to put in the ad. `whole`: its listening sheet goes beside it, so nothing of it is said here. A file to make
 *  it like gives no words at all: there is nothing in it to copy. */
export function mediaWords(d: Doc, mediaId: Id, use: string, o: { about?: string; whole?: boolean } = {}): string {
  const m = d.media?.[mediaId]
  if (!m) return ''
  const len = `${(Math.round(m.duration_s * 10) / 10).toFixed(1)} s.`
  const card = m.card?.text?.trim() ? ` What it shows: ${m.card.text.trim()}` : ''
  if (use === 'like') return `${len} ${MEDIA_USE.like}${!o.whole && m.heard ? ` ${m.heard.speakers} ${m.heard.speakers === 1 ? 'person speaks' : 'people speak'} in it.` : ''}`
  if (use === 'track' && o.about) return `${len} ${OWN_SOUND} The person says of it: "${o.about}"`
  const words = m.words?.text?.trim() ? ` Its words, typed by the person${m.heard ? ' (they win over what was written down)' : ''}: "${m.words.text.trim()}"`
    : m.has_speech === false ? ' No words in it: music or sound.'
      : m.heard ? (o.whole || !m.heard.speakers ? '' : ` The start of what is said in it, written down and maybe misheard: "${(firstTurns(m.heard.text, SHORT_HEARD) || cut(m.heard.text.split('\n')[0], SHORT_HEARD)).replace(/\n/g, ' ')}"`)
      : m.kind === 'audio' ? ' No words typed: nothing is known of what it says; never invent it.' : ''
  return `${len} ${MEDIA_USE[use] ?? MEDIA_USE.input}${card}${words}`
}

/** The media files linked into the node (and up a shot's chain, or into the selection), once each, as words. */
function mediaItems(d: Doc, op: Op, node: LinkEndpoint, from: readonly LinkEndpoint[] = []): Item[] {
  if (!readsMedia(op)) return []
  const seen = new Set<Id>()
  const out: Item[] = []
  for (const n of readers(d, node, from)) {
    for (const it of scopeOf(d, n)) {
      if (it.kind !== 'media' || it.via === 'mention' || seen.has(it.id)) continue
      seen.add(it.id)
      const m = d.media?.[it.id]
      if (!m) continue
      const title = cut(`${m.kind === 'video' ? 'Video file' : 'Audio file'} · ${m.file_name} · ${it.role}`, 200)
      const about = it.linkId ? d.links[it.linkId]?.about : undefined
      const whole = !!heardRoom(op) && !!m.heard && (it.role === 'input' || it.role === 'like')
      const text = cut(mediaWords(d, m.id, it.role, { ...(about ? { about } : {}), whole }), 4000)
      out.push({
        ctx: { kind: 'media', title, text },
        row: { kind: 'media', ref: m.id, ...(it.linkId ? { link_id: it.linkId } : {}), used_as: `${it.role}, as words`, included: true, text: cut(m.file_name, 200) },
      })
    }
  }
  return out.slice(0, 6)
}

/** The characters of recordings' listening sheets an op reads, in a room of their own (features/audio-inputs.clan). */
const heardRoom = (op: Op): number => (OP_READS[op]?.context as { heard?: number } | undefined)?.heard ?? 0

/** The recordings linked into the node that were written down, each as its listening sheet: what is said and how, or, to
 *  make it like, its shape with every spoken word out. They have their own room, so they never push out a note. */
function heardItems(d: Doc, op: Op, node: LinkEndpoint, from: readonly LinkEndpoint[] = []): Item[] {
  if (!heardRoom(op)) return []
  return mediaItems(d, op, node, from).flatMap(({ row }) => {
    const m = d.media?.[row.ref!]
    const use = row.used_as.startsWith('like') ? 'like' as const : row.used_as.startsWith('input') ? 'input' as const : undefined
    if (!m?.heard || !use) return []
    const text = cutTurns(use === 'like' ? shapeOnly(m.heard.sheet) : m.heard.sheet, HEARD_MAX)
    if (!text) return []
    return [{
      ctx: { kind: 'heard' as const, title: cut(`Audio file · ${m.file_name} · ${use}`, 200), text, use },
      row: { ...row, used_as: use === 'like' ? 'its shape and pace, no words' : USED_AS.heard, text: cut(m.file_name, 200) },
    }]
  })
}

/** The notes (texts) linked into the node (a shot's own for its frame, the selection's for a canvas Generate), each once,
 *  as `note` items titled "Linked note" (features/pt-context-budgets.clan): direction, never joined onto input.text. Words
 *  the person's own already hold (a selected note is the instruction) are not said twice. */
function noteItems(d: Doc, op: Op, node: LinkEndpoint, input: JobInput, from: readonly LinkEndpoint[] = []): Item[] {
  if (!LINKED_NOTE_OPS.includes(op)) return []
  const have = input.text ?? ''
  return linkedTexts(d, node, op, from).filter((t) => t.words.trim() && !have.includes(t.words)).map((t) => ({
    ctx: { kind: 'note', title: LINKED_NOTE, text: cut(t.words.trim(), TEXT_MAX) },
    row: { kind: 'text', ref: t.id, ...(t.linkId ? { link_id: t.linkId } : {}), used_as: USED_AS.note, included: true, text: cut(t.words, 200) },
  }))
}

/** The logo, described for the size planner (it plans where the logo goes; our engine lays it): the linked Brand Clan's
 *  logos by variant and label, else the project's logo pictures by name. Undefined: no logo, so none is planned. */
export function logoWords(d: Doc, node: LinkEndpoint): string | undefined {
  const bc = brandClanForJob(d, node)
  const logos = (bc?.node.bible.visual?.logos ?? []).filter((l) => l.asset || l.label || l.variant)
  if (logos.length) {
    const each = logos.slice(0, 4).map((l) => [l.label?.trim(), l.variant ? `${l.variant} version` : ''].filter(Boolean).join(', ')).filter(Boolean)
    return `Logo: ${bc!.node.title}'s logo${each.length ? ` (${each.join('; ')})` : ''}, laid by our engine on every size: plan room for it.`
  }
  const refs = refsList(d).filter((r) => r.role === 'logo' && r.asset)
  if (refs.length) return `Logo: ${refs.slice(0, 3).map((r) => r.label?.trim() || `@${refName(r)}`).join(', ')}, laid by our engine on every size: plan room for it.`
  return undefined
}

function logoItems(d: Doc, op: Op, node: LinkEndpoint): Item[] {
  if (op !== 'resize') return []
  const text = logoWords(d, node)
  if (!text) return []
  const ref = brandClanForJob(d, node)?.node.id ?? refsList(d).find((r) => r.role === 'logo' && r.asset)?.id
  return [{ ctx: { kind: 'brand_rule', title: 'Logo', text: cut(text, TEXT_MAX) }, row: { kind: 'brand', ...(ref ? { ref } : {}), used_as: 'logo described', included: true, text: cut(text, 200) } }]
}

/** The caller's own items (SubmitExtras.context: an edit's review flag and size plan words, features/claude-layer.clan
 *  item 6), as items with their rows. They go first. */
function extraItems(extra: readonly JobContext[]): Item[] {
  return extra.filter((c) => c.text.trim()).map((c) => {
    const ctx: JobContext = { kind: c.kind, ...(c.title ? { title: cut(c.title, 200) } : {}), text: cut(c.text.trim(), TEXT_MAX) }
    return { ctx, row: { kind: c.kind === 'document' ? 'document' : 'note', used_as: cut(c.title ? `${c.title.toLowerCase()} (${USED_AS[c.kind]})` : USED_AS[c.kind], 80), included: true, text: cut(ctx.text, 200) } }
  })
}

/** The input with the project's context added (on the director ops), and a row for each item. Nothing to add, or
 *  another op: the input as it was. The relay keeps the kinds each op reads (CONTEXT_BUDGET), in its order.
 *  `extra`: the caller's items, first. `from`: the selection a canvas Generate is made from (item 1). */
export function withContext(
  d: Doc, op: Op, node: LinkEndpoint, input: JobInput, choice?: BrandChoice, extra: readonly JobContext[] = [], from: readonly LinkEndpoint[] = [],
): { input: JobInput; rows: JobInputRow[] } {
  if (!readsContext(op, input) || input.context?.length) return { input, rows: [] }
  // Two Brand Clans linked straight to the selection: neither goes, and a row says so (never a guess).
  const clash = brandClanScope(d, node, from).clash
  const clashRow: JobInputRow[] = clash ? [{ kind: 'brand', used_as: `no Brand Clan: the selection links ${clash} Brand Clans`, included: false }] : []
  // The size planner's logo described (logoItems gives none on another op), then the linked notes, the media files (as
  // words; features/pt-media-inputs.clan) and the documents. The relay keeps them by its opReads row, in its order.
  const all = [...extraItems(extra), ...brandItems(d, op, node, input, choice, from), ...logoItems(d, op, node), ...noteItems(d, op, node, input, from), ...mediaItems(d, op, node, from), ...documentItems(d, node, from)]
  const kept: Item[] = []
  let total = 0
  for (const it of all) {
    const size = (it.ctx.title?.length ?? 0) + it.ctx.text.length
    if (kept.length >= ITEMS_MAX || total + size > TOTAL_MAX) continue
    kept.push(it)
    total += size
  }
  // Beside the rest, not among it: the relay cuts them to their own room, whole turns at a time.
  kept.push(...heardItems(d, op, node, from).slice(0, ITEMS_MAX - kept.length))
  if (!kept.length) return { input, rows: clashRow }
  return { input: { ...input, context: kept.map((k) => k.ctx) }, rows: [...kept.map((k) => k.row), ...clashRow] }
}
