// The document's nodes on the canvas (features/canvas-nodes.clan; overhaul plan
// 2.2, 2.3, 2.5; ui-behaviour 3.3, 3.4). Engine-neutral: everything goes through
// CanvasAdapter v2, so the own engine runs it and nothing here imports an engine.
//
// - seedNodes: a canvas with no node yet gets the project's Script, Storyboard and
//   Film nodes, where production-ui's overlay drew them (mock Main, boards/layout.ts), and a link
//   element for each of the document's links between them.
// - linkNodes: a person's link from one node to another, checked against the link
//   rules (core/links.ts), written to the scene and to the document's links.
// - reconcileLinks: a link element a person deleted takes its document entry
//   with it; one brought back by undo puts it back.
// - A picture that is one of a key's two or more views is the whole key as a link end
//   (owner 2026-10-15: one character, auto-grouped): a link from it, or from its group,
//   is one link from the key. `single` (⌥ while linking) links only that view.

import { defaultWindow } from '../../jobs/mediaSend'
import { currentRender, keyNamed, mainScript, mainStoryboard, mainVideo, refsList, scenesOf, shotsOf, storyboardOfScript, storyboardOfVideo } from '../../model/selectors'
import type { Link, LinkEndpoint, LinkRole, ProductionDocument, Radio, RefRole, Script, Sha256, Storyboard, Video } from '../../contracts/types'
import { newId } from '../../lib/ulid'
import { systemUpdate, updateDoc } from '../../doc/store'
import type { DocumentStore } from '../../doc/types'
import type { CanvasAdapter, CanvasElement, Pt } from '../core/canvasAdapter'
import { canLink, checkLink, endName, type LinkEnd as CoreEnd, type LinkGraph, type LinkKind, type LinkRole as CoreRole } from '../core/links'
import type { CardKind, FilmCardKind } from './cardChrome'
import { adLayout, CARD_SIZE } from '../boards/layout'
import { boardAt, clearOffset, fitInto, tellFull, withFields } from '../boards/fitting'
import { isKeyGroup, keyViews, putNamedRef, suggestName, type PictureName } from '../../lib/names'
import { keyGroupId } from './keyGroups'
import { newCardHeight } from './shown'

export const CARD_KINDS: readonly CardKind[] = ['script', 'storyboard', 'video', 'radio']

const tag = (e: Pick<CanvasElement, 'customData'> | undefined): { kind?: string; id?: string } => {
  const c = e?.customData as { kind?: unknown; id?: unknown } | undefined
  return { kind: typeof c?.kind === 'string' ? c.kind : undefined, id: typeof c?.id === 'string' ? c.id : undefined }
}

const entityIn = (doc: ProductionDocument, c: { kind: CardKind; id: string }) =>
  !!(c.kind === 'script' ? doc.scripts : c.kind === 'storyboard' ? doc.storyboards : c.kind === 'radio' ? doc.radios : doc.videos)?.[c.id]

/** The card a node element shows, if it is one of the document's nodes. */
export function cardOf(e: CanvasElement): { kind: CardKind; id: string } | null {
  const t = tag(e)
  return t.kind && (CARD_KINDS as readonly string[]).includes(t.kind) && t.id && !e.isDeleted ? { kind: t.kind as CardKind, id: t.id } : null
}

/** A link element's document link id. */
export function linkIdOf(e: CanvasElement): string | null {
  const t = tag(e)
  return t.kind === 'link' && t.id ? t.id : null
}

/**
 * The elements to add so the canvas shows the document's nodes and their links; [] when it already
 * does. The nodes go where production-ui's overlay drew them (mock Main; boards/layout.ts): left of
 * the named pictures, the Storyboard below, the Film beside it.
 */
export function seedNodes(canvas: CanvasAdapter, doc: ProductionDocument): CanvasElement[] {
  const els = canvas.elements()
  if (els.some((e) => cardOf(e))) return []
  const boxes = adLayout(els, doc).nodes
  // A video's own shot list has no node (decided 2026-10-15).
  const sb = mainStoryboard(doc)
  const entities: [FilmCardKind, { id: string } | undefined][] = [['script', mainScript(doc)], ['storyboard', sb?.implicit ? undefined : sb], ['video', mainVideo(doc)]]
  const made = new Map<string, CanvasElement>()
  const out: CanvasElement[] = []
  for (const [kind, ent] of entities) {
    if (!ent) continue
    const b = boxes[kind]
    const el = canvas.node({ x: b.x, y: b.y, width: b.w, height: b.h, customData: { kind, id: ent.id } })
    made.set(ent.id, el)
    out.push(el)
  }
  let all = [...out]
  for (const l of Object.values(doc.links ?? {})) {
    const from = made.get(l.from.id)
    const to = made.get(l.to.id)
    if (!from || !to) continue
    const link = canvas.link({ fromElId: from.id, toElId: to.id, role: l.role, linkId: l.id })
    all = canvas.bindArrow([...all, link], link)
  }
  return all
}

// ── Link ends: nodes, named pictures and sketch areas (ui-behaviour 3.4) ──

/** One end of a link on the canvas: its element, its document endpoint and the rules' view of it. */
export interface LinkEndOnCanvas {
  el: CanvasElement
  doc: LinkEndpoint
  core: CoreEnd
  /** A reference's own role (character, lighting…): the link's role into a generating node. */
  refRole?: RefRole
  /** An unnamed picture (an upload, a made frame, a drawing): named as it is linked, in the same step
   *  (features/pt-link-anything.clan). Until then its `doc` id is the element's, never written. */
  name?: { asset: Sha256; nodeId: string } & PictureName
}

/** How a link end is read: `single` takes a key's view as itself, not as its whole key. */
export interface EndOptions {
  single?: boolean
}

/** A text's texts[id] row (features/canvas-text.clan): the document's side of a text on the canvas. */
export const textRowOf = (doc: ProductionDocument, elId: string) => Object.values(doc.texts ?? {}).find((t) => t.node === elId)

/**
 * What a canvas element is as a link end: a Script, Storyboard or Film node, a named picture (its
 * reference, or its whole key when the key has two or more views), a sketch area, or a text (its
 * texts[id] row; to the rules, a note: owner 2026-10-16, "text should link to nodes too"). An unnamed
 * picture is not one yet, nor a text whose row is still being written: `refuse` says so. Null: not an end.
 */
export function endOf(e: CanvasElement | undefined, doc: ProductionDocument, opts: EndOptions = {}): LinkEndOnCanvas | { refuse: string } | null {
  if (!e || e.isDeleted) return null
  const card = cardOf(e)
  if (card) return { el: e, doc: { kind: card.kind, id: card.id }, core: { kind: card.kind as LinkKind } }
  const t = tag(e)
  if (t.kind === 'sketch' && t.id) return { el: e, doc: { kind: 'sketch', id: t.id }, core: { kind: 'sketch' } }
  // A Brief node (features/brief-node.clan): its card carries {kind: 'brief', id}; an input only.
  // A Research node takes its own slot on a target, beside a brief (features/pt-from-napkin-any.clan; canvas/core/links.ts).
  if (t.kind === 'brief' && t.id) return doc.briefs?.[t.id] ? { el: e, doc: { kind: 'brief', id: t.id }, core: { kind: 'brief', ...(doc.briefs[t.id].research ? { purpose: 'research' } : {}) } } : null
  // A Document node (features/claude-layer.clan item 5): its card carries {kind: 'document', id}; an input only (context).
  if (t.kind === 'document' && t.id) return doc.documents?.[t.id] ? { el: e, doc: { kind: 'document', id: t.id }, core: { kind: 'document' } } : null
  // A Video file or Audio file node (features/pt-media-inputs.clan): its card carries {kind: 'media', id}; an input only.
  if (t.kind === 'media' && t.id) {
    const m = doc.media?.[t.id]
    return m ? { el: e, doc: { kind: 'media', id: t.id }, core: { kind: 'media', mediaKind: m.kind } } : null
  }
  // A Brand Clan node (Brand Clan phase 2): its card carries {kind: 'brand_clan', id}; an input only.
  if (t.kind === 'brand_clan' && t.id) return doc.brand_clans?.[t.id] ? { el: e, doc: { kind: 'brand_clan', id: t.id }, core: { kind: 'brand_clan' } } : null
  // A Format set (the Sizes board's node): a target only, for a brief or a master (live test 2026-11-18: a
  // brief could not be linked to it, so the board never offered itself).
  if (t.kind === 'format_set' && t.id) return doc.format_sets?.[t.id] ? { el: e, doc: { kind: 'format_set', id: t.id }, core: { kind: 'format_set' } } : null
  // A Brand board (UAT round 2 R2-5): a source into a generating node (core/links.ts, role brand); its brand refs feed the
  // job (model/scope.ts). Other boards are not link ends (yet).
  if (t.kind === 'board' && t.id) {
    const b = doc.boards?.[t.id]
    const purpose = (e as CanvasElement & { purpose?: string }).purpose ?? b?.purpose
    return b && purpose === 'brand' ? { el: e, doc: { kind: 'board', id: b.id }, core: { kind: 'board', purpose: 'brand' } } : null
  }
  if (e.type === 'text' && !(e as CanvasElement & { containerId?: string | null }).containerId) {
    const row = textRowOf(doc, e.id)
    return row ? { el: e, doc: { kind: 'text', id: row.id }, core: { kind: 'note' } } : { refuse: 'Type something in this text first, then link it.' }
  }
  if (e.type === 'image') {
    const ref = refsList(doc).find((r) => r.node && (r.node === e.id || r.node === t.id))
    if (!ref) return unnamedEnd(e, doc, t)
    const key = keyNamed(doc, ref.key)
    const role = (key?.role ?? ref.role) as RefRole
    if (key && !opts.single && isKeyGroup(doc, ref.key)) return { el: e, doc: { kind: 'key', id: key.id }, core: { kind: 'picture', role }, refRole: role }
    return { el: e, doc: { kind: 'ref', id: ref.id }, core: { kind: 'picture', role }, refRole: role }
  }
  return null
}

/**
 * An unnamed picture as a link end (features/pt-link-anything.clan, owner 2026-12-11: "name it automatically"): a reference
 * of role `other` to the rules, named as the link is made, from what made it: the job's words for a made frame, "picture"
 * for an upload, "drawing" for a drawing (lib/names suggestName, a key of its own). Name… renames it later. A picture still
 * being made, or one with no picture, says what to do (UAT round 1 IMG-18: before, a result offered a new Script).
 */
function unnamedEnd(e: CanvasElement, doc: ProductionDocument, t: { kind?: string; id?: string }): LinkEndOnCanvas | { refuse: string } | null {
  if (t.kind !== 'pic' && t.kind !== 'gen' && t.kind !== 'drawn' && t.kind) return null
  const asset = (e.customData as { asset?: unknown } | undefined)?.asset
  if (typeof asset !== 'string' || !t.id) {
    return { refuse: t.kind === 'gen' ? 'Wait for this picture to finish, then link it.' : 'Name this picture first (Name… on its bar), then link it.' }
  }
  const words = t.kind === 'gen' ? doc.jobs?.[t.id]?.text?.trim() || 'frame' : t.kind === 'drawn' ? 'drawing' : 'picture'
  const name = suggestName(doc, words, 'other', { freshKey: true })
  return { el: e, doc: { kind: 'ref', id: e.id }, core: { kind: 'picture', role: 'other' }, refRole: 'other', name: { asset, nodeId: t.id, ...name, role: 'other' } }
}

const isEnd = (x: ReturnType<typeof endOf>): x is LinkEndOnCanvas => !!x && !('refuse' in x)
const endInDoc = (doc: ProductionDocument, x: LinkEndOnCanvas) =>
  x.doc.kind === 'script' || x.doc.kind === 'storyboard' || x.doc.kind === 'video' || x.doc.kind === 'radio' ? entityIn(doc, { kind: x.doc.kind, id: x.doc.id }) : true

/** The element on the canvas that stands for a document endpoint, if it is there. */
export function elementOfEnd(els: readonly CanvasElement[], doc: ProductionDocument, end: LinkEndpoint): CanvasElement | undefined {
  const live = els.filter((e) => !e.isDeleted)
  const onCanvas = (node: string | undefined) => (node ? live.find((e) => e.id === node || tag(e).id === node) : undefined)
  if (end.kind === 'ref') return onCanvas(doc.refs?.[end.id]?.node)
  if (end.kind === 'text') return onCanvas(doc.texts?.[end.id]?.node)
  // A key: its lead view on the canvas (the front, which tops its stack), else the next.
  if (end.kind === 'key') {
    const k = doc.keys?.[end.id]
    return k ? keyViews(doc, k.key).views.map((r) => onCanvas(r.node)).find(Boolean) : undefined
  }
  return live.find((e) => {
    const t = tag(e)
    return t.id === end.id && (t.kind === end.kind || (end.kind === 'sketch' && t.kind === 'sketch'))
  })
}

/** The rules' role of a document link: a reference's (or a key's) own role is `reference` to them. */
const coreRole = (l: Pick<Link, 'from' | 'role'>): CoreRole => (l.from.kind === 'ref' || l.from.kind === 'key' ? 'reference' : (l.role as unknown as CoreRole))

/** The link rules' view of what is on the canvas: its link ends and the document's links between them. */
function linkGraph(els: readonly CanvasElement[], doc: ProductionDocument): LinkGraph {
  // A key's view is an end both as its key and as itself.
  const ends = els.flatMap((e) => [endOf(e, doc), endOf(e, doc, { single: true })]).filter(isEnd)
  const nodes = [...new Map(ends.map((x) => [x.doc.id, { id: x.doc.id, kind: x.core.kind, ...(x.core.role ? { role: x.core.role } : {}), ...(x.core.purpose ? { purpose: x.core.purpose } : {}), ...(x.core.mediaKind ? { mediaKind: x.core.mediaKind } : {}) }])).values()]
  return { nodes, links: [...Object.values(doc.links ?? {}).map((l) => ({ from: l.from.id, to: l.to.id, role: coreRole(l) })), ...implicitRenders(doc)] }
}

/**
 * The renders no link records: a film made from the project's storyboard, or from its own shot list, renders it all the
 * same (model/selectors storyboardOfVideo). The loop rule reads them, so a Film is refused into the storyboard it is made
 * from, or the script that drives that storyboard, link or not (features/pt-link-anything.clan: "That would make a loop.").
 */
function implicitRenders(doc: ProductionDocument): { from: string; to: string; role: CoreRole }[] {
  const out: { from: string; to: string; role: CoreRole }[] = []
  for (const v of Object.values(doc.videos ?? {})) {
    const sb = storyboardOfVideo(doc, v.id)
    if (sb && !Object.values(doc.links ?? {}).some((l) => l.role === 'renders' && l.from.id === sb.id && l.to.id === v.id)) out.push({ from: sb.id, to: v.id, role: 'renders' })
  }
  return out
}

export type LinkOutcome = { ok: true; link: Link; element: CanvasElement } | { ok: false; reason: string }

/** Can `from` feed `to`, and with which role (the rules' first, or `opts.role` when the person chose one of the roles it
 *  may take: a media file's use; a reference's own role in the document)? `roles`: every role it may take here. */
export function linkCheck(els: readonly CanvasElement[], doc: ProductionDocument, from: CanvasElement, to: CanvasElement, opts: EndOptions & { role?: CoreRole } = {}): { ok: true; role: CoreRole; docRole: LinkRole; roles: CoreRole[] } | { ok: false; reason: string } {
  const a = endOf(from, doc, opts)
  const b = endOf(to, doc)
  if (a && 'refuse' in a) return { ok: false, reason: a.refuse }
  if (!a || !b) return { ok: false, reason: 'Link a script, a storyboard, a video, a brief, a named picture, a sketch area or a text.' }
  if ('refuse' in b) return { ok: false, reason: to.type === 'text' ? b.refuse : `Nothing links into ${endName({ kind: 'picture' })}: it is an input only.` }
  if (a.doc.id === b.doc.id) return { ok: false, reason: 'That would make a loop.' }
  const can = canLink(a.core, b.core)
  if (!can.ok) return can
  const role = opts.role && can.roles.includes(opts.role) ? opts.role : can.roles[0]
  const checked = checkLink(linkGraph(els, doc), a.doc.id, b.doc.id, role)
  if (!checked.ok) return checked
  return { ok: true, role, docRole: (role === 'reference' && a.refRole ? a.refRole : role) as LinkRole, roles: can.roles }
}

/**
 * Link two ends: the document's links entry (written first by `write`, updateDoc with a 'link'
 * action), then the link element as one undoable step. Returns what was made, or why not.
 * An unnamed picture is named in the same write (`before`: its key and reference), so the name and the
 * link are one step of the person's, and one undo takes both back (features/pt-link-anything.clan).
 */
export async function linkNodes(canvas: CanvasAdapter, doc: ProductionDocument, from: CanvasElement, to: CanvasElement, write: (link: Link, before?: (d: ProductionDocument) => void) => Promise<void>, opts: EndOptions & { role?: CoreRole } = {}): Promise<LinkOutcome> {
  const check = linkCheck(canvas.elements(), doc, from, to, opts)
  if (!check.ok) return check
  const a = endOf(from, doc, opts) as LinkEndOnCanvas
  const b = endOf(to, doc) as LinkEndOnCanvas
  const named = a.name
  const refId = named ? newId('ref') : undefined
  const link: Link = withWindow(doc, { id: newId('link'), v: 1, field_v: {}, from: refId ? { kind: 'ref', id: refId } : a.doc, to: b.doc, role: check.docRole })
  // A voice link says the file has words that matter (features/pt-media-inputs.clan), in the same step as the link.
  const voice = link.role === 'voice' && link.from.kind === 'media' ? link.from.id : null
  const before = named && refId ? (d: ProductionDocument) => putNamedRef(d, refId, named.asset, named, named.nodeId)
    : voice ? (d: ProductionDocument) => { impliedSpeech(d, voice) } : undefined
  await write(link, before)
  const element = canvas.link({ fromElId: from.id, toElId: to.id, role: check.docRole, linkId: link.id, ...groupOf(doc, link.from) })
  canvas.transact((els) => canvas.bindArrow([...els, element], element), { undoable: true })
  return { ok: true, link, element }
}

/** A media file's motion or voice link starts with a window (features/pt-media-inputs.clan, part 2): from the start, as long
 *  as a model takes (a voice into a shot: the shot's length), never past the file. Set in the Shot Booth's trimmer. */
export function withWindow(doc: ProductionDocument, link: Link): Link {
  if (link.from.kind !== 'media' || (link.role !== 'motion' && link.role !== 'voice')) return link
  const m = doc.media?.[link.from.id]
  const w = m ? defaultWindow(m, link.role, link.to.kind === 'shot' ? doc.shots[link.to.id]?.duration_s : undefined) : undefined
  return w && m && w.out_s < m.duration_s - 0.05 ? { ...link, window: w } : link
}

/** A media file linked as a voice has words that matter: has_speech true unless the person said otherwise. */
export function impliedSpeech(d: ProductionDocument, mediaId: string): void {
  const m = d.media?.[mediaId]
  if (m && m.has_speech === undefined) m.has_speech = true
}

/** The group a link leaves from on the canvas: a key's views (`key:<key>`), so it attaches at their bounds. */
export function groupOf(doc: ProductionDocument, from: LinkEndpoint): { fromGroup?: string } {
  if (from.kind !== 'key') return {}
  const k = doc.keys?.[from.id]
  return k ? { fromGroup: keyGroupId(k.key) } : {}
}

/** What reconcileLinks remembers across calls in one session. */
export interface LinkMemory {
  /** Link ids that have had an element on this canvas. */
  seen: Set<string>
  /** Link ids that have been in the document. */
  inDoc: Set<string>
  /** Link ids this canvas took out of the document because their element was deleted (undo may bring them back). */
  unlinked: Set<string>
  /** Each link as the document last had it, so undo brings back the same ends (a key, or one view of it). */
  known: Map<string, Link>
}

export const linkMemory = (): LinkMemory => ({ seen: new Set(), inDoc: new Set(), unlinked: new Set(), known: new Map() })

/**
 * Keep the document's links and the link elements in step, whoever wrote either (ui-behaviour 3.4):
 * - unlink: a link element the person deleted takes its document entry with it;
 * - relink: an element brought back by undo puts its entry back;
 * - draw: a document link with no element yet (written by an ask, a job, another person, or an
 *   older canvas), with both ends on the canvas, gets its arrow;
 * - erase: an element whose document entry someone else removed (an inputs chip's ×) goes too.
 * Draw and erase are system writes, never the person's step.
 */
export function reconcileLinks(els: readonly CanvasElement[], doc: ProductionDocument, mem: LinkMemory): { unlink: string[]; relink: Link[]; draw: { link: Link; from: CanvasElement; to: CanvasElement }[]; erase: string[]; regroup: { elId: string; group: string | null }[] } {
  const live = new Map<string, CanvasElement>()
  // Two arrows for one link (the document's entry drawn by a reconcile while the person's own link
  // was still being written): the later goes, so deleting the one on screen unlinks.
  const twins: string[] = []
  for (const e of els) {
    const id = linkIdOf(e)
    if (!id || e.isDeleted) continue
    if (live.has(id)) twins.push(e.id)
    else live.set(id, e)
  }
  for (const [id, l] of Object.entries(doc.links ?? {})) {
    mem.inDoc.add(id)
    mem.known.set(id, l)
  }
  const byEl = new Map(els.filter((e) => !e.isDeleted).map((e) => [e.id, e]))
  const unlink = [...mem.seen].filter((id) => !live.has(id) && doc.links?.[id])
  for (const id of unlink) mem.unlinked.add(id)
  const relink: Link[] = []
  const erase: string[] = [...twins]
  for (const [id, e] of live) {
    mem.seen.add(id)
    if (doc.links?.[id]) continue
    // In the document before and not taken out by this canvas: someone removed it, so the arrow goes.
    if (mem.inDoc.has(id) && !mem.unlinked.has(id)) {
      erase.push(e.id)
      // Not this canvas's to keep: an undo that puts the entry back draws a new arrow for it, and is
      // never read as the person deleting the arrow (which unlinked it again, 2026-10-21).
      mem.seen.delete(id)
      continue
    }
    mem.unlinked.delete(id)
    const ends = e as CanvasElement & { startBinding?: { elementId?: string } | null; endBinding?: { elementId?: string } | null; role?: string }
    const a = endOf(byEl.get(ends.startBinding?.elementId ?? ''), doc)
    const b = endOf(byEl.get(ends.endBinding?.elementId ?? ''), doc)
    // A node's end must be in the document: a node coming back with the canvas's undo is put back
    // there first (CanvasDocSync.nodes), and the link waits for it.
    // A picture's link comes back as it was: from its whole key, or from that one view.
    const was = mem.known.get(id)?.from
    const pic = (k: string) => k === 'key' || k === 'ref'
    const from = isEnd(a) && was && pic(was.kind) && pic(a.doc.kind) ? was : isEnd(a) ? a.doc : null
    if (from && isEnd(b) && ends.role && endInDoc(doc, a as LinkEndOnCanvas) && endInDoc(doc, b)) relink.push({ id, v: 1, field_v: {}, from, to: b.doc, role: ends.role as LinkRole })
  }
  const draw: { link: Link; from: CanvasElement; to: CanvasElement }[] = []
  const regroup: { elId: string; group: string | null }[] = []
  for (const l of Object.values(doc.links ?? {})) {
    const there = live.get(l.id)
    if (there) {
      // A key link leaves from its group (it attaches at the views' bounds); one drawn before that knew it learns it.
      const want = groupOf(doc, l.from).fromGroup ?? null
      const has = (there as CanvasElement & { startBinding?: { group?: string } | null }).startBinding?.group ?? null
      if (want !== has) regroup.push({ elId: there.id, group: want })
      continue
    }
    if (mem.seen.has(l.id)) continue
    const from = elementOfEnd(els, doc, l.from)
    const to = elementOfEnd(els, doc, l.to)
    if (from && to) draw.push({ link: l, from, to })
  }
  return { unlink, relink, draw, erase, regroup }
}

// ── New nodes (+ Node; ui-behaviour 3.3 Creating nodes) ─────────────────────

const WORD: Record<CardKind, string> = { script: 'Script', storyboard: 'Storyboard', video: 'Film', radio: 'Radio' }
/** A new radio ad's booked length: the usual spot. */
const RADIO_LENGTH_S = 30

/** A new, empty document entity for a node of this kind: "Script 2", at the project's ratio and length. */
export function newEntity(doc: ProductionDocument, kind: CardKind): { kind: CardKind; entity: Script | Storyboard | Video | Radio } {
  // A video's own shot list has no node and no name on the canvas: it is not counted.
  const n = (kind === 'script' ? Object.values(doc.scripts ?? {}) : kind === 'storyboard' ? Object.values(doc.storyboards ?? {}).filter((x) => !x.implicit) : kind === 'radio' ? Object.values(doc.radios ?? {}) : Object.values(doc.videos ?? {})).length
  const title = n ? `${WORD[kind]} ${n + 1}` : WORD[kind]
  if (kind === 'radio') return { kind, entity: { id: newId('rad'), v: 1, field_v: {}, title, length_s: RADIO_LENGTH_S, target: 'radio' } }
  const sb = mainStoryboard(doc)
  const target_s = sb?.target_s ?? mainScript(doc)?.target_s ?? 15
  const ratio = sb?.ratio ?? '16:9'
  const base = { id: newId(kind), v: 1, field_v: {}, title }
  if (kind === 'script') return { kind, entity: { ...base, target_s } }
  if (kind === 'storyboard') return { kind, entity: { ...base, ratio, target_s } }
  return { kind, entity: { ...base, ratio, target_s, timeline: {} } }
}

type Box = { x: number; y: number; w: number; h: number }

/**
 * Where a new node of this kind goes (ui-behaviour 3.3): centred on `at`, else on the middle of the
 * view, nudged clear of the nodes already there; and the board it joins, when that spot is on a board
 * whose purpose fits the kind (the board in view, the one the rail jumped to). On a board, createNode
 * puts it in the board's next free slot instead (boards/fitting). Pure.
 */
export function placeNode(canvas: CanvasAdapter, doc: ProductionDocument, kind: CardKind, at?: Pt): { box: Box; board: CanvasElement | null } {
  const els = canvas.elements()
  const size = CARD_SIZE[kind]
  const v = canvas.visibleBounds()
  const c = at ?? { x: (v.minX + v.maxX) / 2, y: (v.minY + v.maxY) / 2 }
  const purposeOf = (e: CanvasElement) => {
    const id = (e.customData as { id?: string } | undefined)?.id
    return (id && doc.boards?.[id]?.purpose) || (e as CanvasElement & { purpose?: string }).purpose
  }
  const board = boardAt(els, c, (b) => purposeOf(b) === kind) ?? null
  let box: Box = { x: Math.round(c.x - size.w / 2), y: Math.round(c.y - size.h / 2), ...size }
  // Off a board: the nearest spot clear of everything there (nodes, pictures, boards), never over a board's edge; clear
  // as the card will draw, with its step foot (final live test 2026-12-12: a new Storyboard's foot lay on the old one).
  if (!board) {
    const { dx, dy } = clearOffset(els, [{ ...box, h: newCardHeight(kind, box.h) }])
    box = { ...box, x: Math.round(box.x + dx), y: Math.round(box.y + dy) }
  }
  return { box, board }
}

/** What createNode needs: the canvas and the document. */
export interface NodeEnv {
  canvas: CanvasAdapter
  doc: DocumentStore
}

/**
 * Make a new, empty node of this kind (+ Node; ui-behaviour 3.3): its document entity (a system
 * write, so the person's one undo step is the node on the canvas), then the node, on the board in view
 * when its purpose fits, else in the middle of the view (or centred on `at`), selected. Undo takes the
 * node away; the empty entity stays unlinked until it is used again or collected.
 */
export async function createNode(env: NodeEnv, kind: CardKind, at?: Pt): Promise<CanvasElement> {
  const { canvas } = env
  const made = newEntity(env.doc.get(), kind)
  await systemUpdate(env.doc, (d) => {
    if (made.kind === 'script') d.scripts[made.entity.id] = made.entity as Script
    else if (made.kind === 'storyboard') d.storyboards[made.entity.id] = made.entity as Storyboard
    else if (made.kind === 'radio') (d.radios ??= {})[made.entity.id] = made.entity as Radio
    else d.videos[made.entity.id] = made.entity as Video
  }, `add a ${kind}`)
  const { box, board } = placeNode(canvas, env.doc.get(), kind, at)
  const el = canvas.node({ x: box.x, y: box.y, width: box.w, height: box.h, customData: { kind, id: made.entity.id } })
  // On a board: its next free slot, the board growing toward free canvas, never over its neighbours
  // (owner decision 2026-10-15); when it cannot grow, just outside it, and the board says so.
  let fit: ReturnType<typeof fitInto> | null = null
  canvas.transact((all) => {
    const next = [...all, el]
    if (!board) return next
    fit = fitInto(next, board.id, [[el.id]])
    return withFields(canvas, next, fit.fields)
  }, { undoable: true })
  if (board && fit) tellFull(board.id, fit)
  const placed = canvas.elements().find((e) => e.id === el.id) ?? el
  canvas.select([placed.id])
  return placed
}

/**
 * Is this node still empty, so its card offers a start (ui-behaviour 3.3 Empty; the chrome's PromptStart
 * slot): a script with no words and no shots, a storyboard with no shots, a video with no shots to cut
 * and no render, a radio ad with nothing in it.
 */
export function isEmptyNode(doc: ProductionDocument, kind: CardKind, id: string): boolean {
  if (kind === 'script') {
    const words = scenesOf(doc, id).map((s) => s.text ?? '').join('').trim()
    const sb = storyboardOfScript(doc, id)
    return !words && !(sb && shotsOf(doc, sb.id).length)
  }
  if (kind === 'storyboard') return shotsOf(doc, id).length === 0
  if (kind === 'radio') return !Object.values(doc.audio_cues ?? {}).some((c) => c.owner.kind === 'radio' && c.owner.id === id)
  const sb = storyboardOfVideo(doc, id)
  return !(sb && shotsOf(doc, sb.id).length) && !currentRender(doc, id)
}

/**
 * An inputs chip's × (ui-behaviour 3.3, 3.16): the link out of the document, as the person's step. The
 * canvas's arrow follows on its next reconcile (reconcileLinks erase), so chip and arrow go together.
 */
export function unlinkInput(store: DocumentStore, linkId: string): Promise<unknown> {
  const l = store.get().links?.[linkId]
  if (!l) return Promise.resolve()
  return updateDoc(store, (d) => { delete d.links[linkId] }, `unlink ${l.from.kind} from ${l.to.kind}`)
}

// ── Linking from the inputs strip (ui-behaviour 3.16 "+ Link input"), by the rules of 3.4 ──────────

/** A document endpoint as the link rules see it, with no canvas: a reference or a key is a picture of its role. */
function docEnd(doc: ProductionDocument, e: LinkEndpoint): { core: CoreEnd; refRole?: RefRole } | null {
  switch (e.kind) {
    case 'ref': {
      const r = doc.refs?.[e.id]
      if (!r) return null
      const role = (keyNamed(doc, r.key)?.role ?? r.role) as RefRole
      return { core: { kind: 'picture', role }, refRole: role }
    }
    case 'key': {
      const k = doc.keys?.[e.id]
      return k ? { core: { kind: 'picture', role: k.role }, refRole: k.role as RefRole } : null
    }
    case 'board': {
      const b = doc.boards?.[e.id]
      return b ? { core: { kind: 'board', purpose: b.purpose } } : null
    }
    case 'group': return { core: { kind: 'group' } }
    case 'text': return doc.texts?.[e.id] ? { core: { kind: 'note' } } : null
    case 'document': return doc.documents?.[e.id] ? { core: { kind: 'document' } } : null
    case 'media': {
      const m = doc.media?.[e.id]
      return m ? { core: { kind: 'media', mediaKind: m.kind } } : null
    }
    case 'script': return doc.scripts?.[e.id] ? { core: { kind: 'script' } } : null
    case 'storyboard': return doc.storyboards?.[e.id] ? { core: { kind: 'storyboard' } } : null
    case 'video': return doc.videos?.[e.id] ? { core: { kind: 'video' } } : null
    case 'radio': return doc.radios?.[e.id] ? { core: { kind: 'radio' } } : null
    case 'sketch': return doc.sketches?.[e.id] ? { core: { kind: 'sketch' } } : null
    case 'shot': return doc.shots?.[e.id] ? { core: { kind: 'shot' } } : null
    case 'format_set': return doc.format_sets?.[e.id] ? { core: { kind: 'format_set' } } : null
    case 'brief': return doc.briefs?.[e.id] ? { core: { kind: 'brief', ...(doc.briefs[e.id].research ? { purpose: 'research' } : {}) } } : null
    case 'brand_clan': return doc.brand_clans?.[e.id] ? { core: { kind: 'brand_clan' } } : null
    default: return null
  }
}

/** The link rules' graph of the document alone: every end its links name, and the links. */
function docLinkGraph(doc: ProductionDocument, extra: readonly LinkEndpoint[] = []): LinkGraph {
  const ends = [...Object.values(doc.links ?? {}).flatMap((l) => [l.from, l.to]), ...extra]
  const nodes = new Map<string, { id: string; kind: LinkKind; purpose?: string; role?: string; mediaKind?: 'video' | 'audio' }>()
  for (const e of ends) {
    if (nodes.has(e.id)) continue
    const x = docEnd(doc, e)
    if (x) nodes.set(e.id, { id: e.id, kind: x.core.kind, ...(x.core.purpose ? { purpose: x.core.purpose } : {}), ...(x.core.role ? { role: x.core.role } : {}), ...(x.core.mediaKind ? { mediaKind: x.core.mediaKind } : {}) })
  }
  const links = [...Object.values(doc.links ?? {}).map((l) => ({ from: l.from.id, to: l.to.id, role: coreRole(l) })), ...implicitRenders(doc)]
  return { nodes: [...nodes.values()], links }
}

/** May `from` be linked into `to` now (3.4), and with which document role (`role`: the person's choice among those it may
 *  take, a media file's use)? */
export function linkInputCheck(doc: ProductionDocument, from: LinkEndpoint, to: LinkEndpoint, chosen?: LinkRole): { ok: true; role: LinkRole; roles: CoreRole[] } | { ok: false; reason: string } {
  const a = docEnd(doc, from)
  const b = docEnd(doc, to)
  if (!a || !b) return { ok: false, reason: 'That is gone.' }
  const can = canLink(a.core, b.core)
  if (!can.ok) return can
  const role = chosen && can.roles.includes(chosen as CoreRole) ? (chosen as CoreRole) : can.roles[0]
  const checked = checkLink(docLinkGraph(doc, [from, to]), from.id, to.id, role)
  if (!checked.ok) return checked
  return { ok: true, role: (role === 'reference' && a.refRole ? a.refRole : role) as LinkRole, roles: can.roles }
}

/** A link's History words: a track says what it does (features/pt-media-inputs.clan part 3), every other link its kinds. */
function linkWords(doc: ProductionDocument, link: Link): string {
  const m = link.from.kind === 'media' && link.role === 'track' ? doc.media?.[link.from.id] : undefined
  if (!m) return `link ${link.from.kind} to ${link.to.kind}`
  if (link.about) return `put \u201c${m.file_name}\u201d in the ad: ${link.about.slice(0, 120)}`
  const len = `${(Math.round(m.duration_s * 10) / 10).toFixed(1)} s`
  return link.to.kind === 'video'
    ? `put \u201c${m.file_name}\u201d under the film as a track: it plays from the start at 0 dB (its ${len}); its start and level are set in the Edit room`
    : `time the film to \u201c${m.file_name}\u201d: its ${len} and its words go to the script and the shot plan`
}

/** Change what a linked media file is for, or what is said of a sound (features/audio-inputs.clan): the link is made again
 *  with its new use, one undo step. */
export async function changeUse(store: DocumentStore, linkId: string, role: LinkRole, about?: string): Promise<{ ok: true; link: Link } | { ok: false; reason: string }> {
  const d = store.get()
  const was = d.links[linkId]
  if (!was) return { ok: false, reason: 'That link is gone.' }
  const { [linkId]: _was, ...links } = d.links
  const check = linkInputCheck({ ...d, links }, was.from, was.to, role)
  if (!check.ok) return check
  if (check.role !== role) return { ok: false, reason: 'It cannot be used that way here.' }
  const link: Link = withWindow(d, { id: newId('link'), v: 1, field_v: {}, from: was.from, to: was.to, role, ...(about && role === 'track' ? { about } : {}) })
  await updateDoc(store, (x) => {
    delete x.links[linkId]
    x.links[link.id] = link
    if (role === 'voice') impliedSpeech(x, link.from.id)
  }, linkWords(d, link))
  return { ok: true, link }
}

/**
 * "+ Link input" (3.16): link a board, group, key or single reference into a node, as the person's one
 * undo step. Only the document is written; the canvas draws its arrow on its next reconcile
 * (reconcileLinks draw), as for any link written off the canvas, and takes it away again on undo.
 */
export async function linkInput(store: DocumentStore, doc: ProductionDocument, from: LinkEndpoint, to: LinkEndpoint, role?: LinkRole, about?: string): Promise<{ ok: true; link: Link } | { ok: false; reason: string }> {
  const check = linkInputCheck(doc, from, to, role)
  if (!check.ok) return check
  const link: Link = withWindow(doc, { id: newId('link'), v: 1, field_v: {}, from: { kind: from.kind, id: from.id }, to: { kind: to.kind, id: to.id }, role: check.role, ...(about && check.role === 'track' ? { about } : {}) })
  await updateDoc(store, (d) => {
    d.links[link.id] = link
    if (link.role === 'voice' && link.from.kind === 'media') impliedSpeech(d, link.from.id)
  }, linkWords(doc, link))
  return { ok: true, link }
}
