// What a job is sent (features/pt-claude-picks.clan, owner 2026-12-11): the one place that decides which pictures a job
// was asked to send (required) and which it offers Claude (offered, each with where it came from). Every job that sends
// pictures reads it (a frame, a clip, a take, a Generate, a plan, an edit); the readers only format. Claude reads each
// offered picture's card in the Director agent's own call and adds the ones the shot needs (relay picks.py, director.v21);
// History shows what it added and how many it left out.
//
// Required: what the words name (a key_variant; a bare @key is its front alone), what is linked straight into the shot
// or the node, and what Claude added to the take being made again ("kept from last time"). At most 14.
// Offered: a named key's other views, the pictures on a board or upstream of the node, a linked Film's chosen frames.
// At most OFFER_MAX. With the step's Claude decides off (mayOffer; features/pt-step-controls.clan), only the existing views
// of a key the words name (Claude still picks the matching one, owner 2026-12-11); never what the person unticked.

import type { Id, JobInputRef, JobOfferRef, LinkRole, NamedRef, ProductionDocument, RefRole, Sha256, Shot } from '../contracts/types'
import type { UiState } from '../doc/ui'
import { updateDoc } from '../doc/store'
import type { DocumentStore } from '../doc/types'
import { MENTION, NoFrontError, keyViews, needsFront } from '../lib/names'
import { newId } from '../lib/ulid'
import { scopeOf, type ScopeItem } from '../model/scope'
import { beatsOf, currentFrame, refName, refNamed, refsList, shotName, shotsOf, shotSubjects } from '../model/selectors'
import type { Relay } from '../relay'
import { assetRef } from './assets'
import { OP_READS } from '../contracts/load'
import { frameLabel, offeredFrames } from './select'
import { shotMedia } from './mediaSend'
import { frameStale, shotChange } from './stale'
import { nodeDecides, decidesOn, shotStep } from './decides'
import { storyRole } from '../set/pictureRole'
import { viewAbout } from '../set/views/about'

/** The pictures one request carries at most (relay-api JobInput.refs maxItems). */
export const REQUIRED_MAX = 14
/** The most candidates one job of `op` offers Claude: its `offers` in the shared per-op table (common.schema.json opReads,
 *  which the relay's picks.py reads too); an op without it offers none. */
export const offerLimit = (op: string): number => OP_READS[op as keyof typeof OP_READS]?.offers ?? 0
/** The most any op offers (relay-api JobInput.offered maxItems; a relay test keeps them equal). */
export const OFFER_MAX = Math.max(0, ...Object.values(OP_READS).map((r) => r?.offers ?? 0))

/** What the unticked candidates are read from. */
export type CandidateUi = Pick<UiState, 'declinedAdds'>

/**
 * Whether a job may offer Claude the whole pool (pictures nobody asked for): the step's "Claude decides", kept on the node
 * (features/pt-step-controls.clan; jobs/decides.ts). A frame or a plan reads its storyboard's, a clip its Film's, a
 * Generate the node it is made from (a sketch area's own). Off, a job is still offered a named key's own views.
 */
export function mayOffer(doc: ProductionDocument, target: CandidateTarget, op: string): boolean {
  if (target.kind === 'shot') {
    const s = shotStep(doc, target.shot.storyboard_id, op)
    return decidesOn(doc, s.kind, s.id)
  }
  if (target.kind === 'node') return nodeDecides(doc, target.id)
  return true
}

/** What a job is about. */
export type CandidateTarget =
  /** A frame or a clip of a shot (and each shot of a take). */
  | { kind: 'shot'; shot: Shot }
  /** A Generate, a plan from a line, or a sketch area: the node's own links and what reaches it. */
  | { kind: 'node'; id: Id }
  /** A fill or a change in the Image editor: the words, then the product and logo linked to the edited nodes, offered. */
  | { kind: 'edit'; nodes: readonly Id[] }
  /** The shot list: every named picture the plan may name, the fronts first. */
  | { kind: 'plan'; keep?: (r: NamedRef) => boolean }

/** One picture a job may send. */
export interface Candidate {
  /** The ref id for a named picture, else the frame's or the scope item's id. */
  id: Id
  asset: Sha256
  role: RefRole
  /** key_variant for a named picture. */
  name?: string
  label?: string
  /** Where it came from, in words: "from its words", "linked to the shot", "kept from last time", "view of @maeve",
   *  "on the linked Locations board", "Film · Kilbeg Tea · shot 2". */
  from: string
  /** A required one kept from the take being made again (untickable). */
  kept?: true
}

export interface JobCandidates { required: Candidate[]; offered: Candidate[] }

export interface CandidateOpts {
  ui?: CandidateUi
  /** The step's switch as the caller already knows it (absent: read from the node, mayOffer). */
  offer?: boolean
  /** The pictures (by sha256) Claude added to the take being made again: they go as required (jobs/candidates keptPicks). */
  kept?: readonly Sha256[]
  /** A clip whose model cannot take a motion video as itself (features/pt-media-inputs.clan, mock 07b): up to 3 of each
   *  motion's stills from its window are offered, so it goes as words and 3 stills. Absent or false: none. */
  motionStills?: boolean
  /** A frame (flags.storyboardContinuity; features/pt-storyboard-continuity.clan): the current frame of every earlier shot
   *  of the same storyboard is offered, in shot order, "this storyboard, shot 2's frame". Never the shot's own. */
  earlierFrames?: boolean
}

const KEPT = 'kept from last time'

class Pool {
  readonly required: Candidate[] = []
  readonly offered: Candidate[] = []
  private readonly seen = new Set<string>()
  private readonly declined: ReadonlySet<string>
  private readonly limit: number
  constructor(declined: ReadonlySet<string>, limit = OFFER_MAX) { this.declined = declined; this.limit = limit }
  isDeclined(id: string) { return this.declined.has(id) }
  has(c: Pick<Candidate, 'id' | 'asset'>) { return this.seen.has(c.asset) || this.seen.has(c.id) }
  need(c: Candidate) {
    if (this.has(c) || this.required.length >= REQUIRED_MAX) return
    this.seen.add(c.asset).add(c.id)
    this.required.push(c)
  }
  offer(c: Candidate) {
    if (this.has(c) || this.declined.has(c.id) || this.offered.length >= this.limit) return
    this.seen.add(c.asset).add(c.id)
    this.offered.push(c)
  }
}

const named = (r: NamedRef, from: string): Candidate | undefined =>
  r.asset ? { id: r.id, asset: r.asset, role: r.role, name: refName(r), ...(r.label ? { label: r.label.slice(0, 60) } : {}), from } : undefined

/** A key's front (or its first picture, for a key that needs none: a logo), and its other pictures with one. Throws
 *  NoFrontError for a key that needs a front and has none. */
function keyParts(doc: ProductionDocument, key: string): { front: NamedRef; views: NamedRef[] } {
  const { views } = keyViews(doc, key)
  const live = views.filter((r) => r.asset)
  const front = live.find((r) => r.variant === 'front') ?? (needsFront(doc, key) ? undefined : live[0])
  if (!front) throw new NoFrontError(key)
  return { front, views: live.filter((r) => r !== front) }
}

/** The pictures a name asks for: a key_variant's own, or a bare key's front, with the key's other views to offer. */
function asked(doc: ProductionDocument, name: string): { asked: NamedRef[]; views: NamedRef[] } {
  if (!name.includes('_')) {
    if (!refsList(doc).some((r) => r.key === name && r.asset)) return { asked: [], views: [] }
    const { front, views } = keyParts(doc, name)
    return { asked: [front], views }
  }
  const r = refNamed(doc, name)
  return r?.asset ? { asked: [r], views: [] } : { asked: [], views: [] }
}

/** The names someone's words mention, the longest known name for "@maya_front-on". */
function mentionedNames(doc: ProductionDocument, text: string): string[] {
  const out: string[] = []
  for (const m of text.matchAll(MENTION)) {
    let name = m[1]
    while (name.includes('_') && !refNamed(doc, name) && name.includes('-')) name = name.slice(0, name.lastIndexOf('-'))
    if (!out.includes(name)) out.push(name)
  }
  return out
}

/** Whether a name is a picture's (a key_variant) or a key with a picture (a bare key). */
function known(doc: ProductionDocument, name: string): boolean {
  return name.includes('_') ? !!refNamed(doc, name)?.asset : refsList(doc).some((r) => r.key === name && r.asset)
}

/** Where a scope item came from, in words. */
function whereFrom(doc: ProductionDocument, it: ScopeItem, node: string): string {
  if (it.via === 'board' && it.through) {
    const title = doc.boards?.[it.through]?.title?.trim() || doc.keys?.[it.through]?.key
    return (title ? `on the linked ${title} board` : 'on a linked board').slice(0, 80)
  }
  if (it.via === 'upstream') return `linked upstream of the ${node}`
  return `linked into the ${node}`
}

/** The named pictures of a scope item: a reference's own, or every live picture of a linked key. */
function itemPictures(doc: ProductionDocument, it: ScopeItem): NamedRef[] {
  if (it.kind === 'ref' && doc.refs[it.id]?.asset) return [doc.refs[it.id]]
  if (it.kind === 'key' && it.name) return keyViews(doc, it.name).views.filter((r) => r.asset)
  return []
}

/** Offer a scope's pictures: its references (a linked key's views among them) and a linked Film's chosen frames. */
function offerScope(doc: ProductionDocument, pool: Pool, items: readonly ScopeItem[], node: string) {
  for (const it of items) {
    if (it.via === 'mention') continue
    for (const r of itemPictures(doc, it)) { const c = named(r, whereFrom(doc, it, node)); if (c) pool.offer(c) }
  }
  for (const o of offeredFrames(doc, items)) {
    pool.offer({ id: o.frame.id, asset: o.frame.asset, role: 'composition', label: frameLabel(doc, o), from: frameLabel(doc, o) })
  }
}

/** Require what the words ask for, and offer each bare key's other views. */
function wordsAsk(doc: ProductionDocument, pool: Pool, names: readonly string[], onMissing?: (name: string) => never): NamedRef[] {
  const views: NamedRef[] = []
  for (const n of names) {
    const got = asked(doc, n)
    if (!got.asked.length && onMissing) onMissing(n)
    for (const r of got.asked) { const c = named(r, 'from its words'); if (c) pool.need(c) }
    views.push(...got.views)
  }
  return views
}

function offerViews(pool: Pool, views: readonly NamedRef[]) {
  for (const r of views) { const c = named(r, `view of @${r.key}`); if (c) pool.offer(c) }
}

/** Require the pictures kept from the take being made again, wherever in reach they are. */
function keep(doc: ProductionDocument, pool: Pool, kept: readonly Sha256[] | undefined, reach: readonly Candidate[]) {
  for (const sha of kept ?? []) {
    const r = reach.find((c) => c.asset === sha) ?? (() => {
      const ref = refsList(doc).find((x) => x.asset === sha)
      return ref ? named(ref, KEPT) : undefined
    })()
    if (r && !pool.isDeclined(r.id)) pool.need({ ...r, from: KEPT, kept: true })
  }
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

function shotCandidates(doc: ProductionDocument, shot: Shot, words: string, opts: CandidateOpts, offer: boolean, declined: ReadonlySet<string>, limit = OFFER_MAX): JobCandidates {
  // What reaches the shot, for the kept picks to be found in: computed on a throwaway pool that declines nothing.
  const reach = opts.kept?.length ? shotCandidates(doc, shot, words, { ...opts, kept: [] }, true, new Set()).offered : []
  const pool = new Pool(declined, limit)
  keep(doc, pool, opts.kept, reach)
  const missing = (name: string): never => {
    throw new Error(`${capital(shotName(doc, shot.id))} uses @${name}, but no picture has that name. Name one on the canvas, or change the shot.`)
  }
  const views = wordsAsk(doc, pool, shotSubjects(doc, shot), missing)
  // The shot's own words (its action, direction and beats) name pictures too: the relay resolves every @name in them
  // against the refs alone (names.py), so each is asked for. A name no picture has is the relay's to refuse plainly.
  const said = [shot.action, shot.direction, ...beatsOf(doc, shot.id).map((b) => b.text)].filter(Boolean).join('\n')
  views.push(...wordsAsk(doc, pool, mentionedNames(doc, said).filter((n) => known(doc, n))))
  views.push(...wordsAsk(doc, pool, mentionedNames(doc, words)))
  // Linked straight into the shot (or on a board linked to it): asked for. A picture linked in as the shot's frame or
  // layout is its start, not a reference. A linked key is its front; its other views are offered.
  const linked = scopeOf(doc, shot.id).filter((it) => (it.via === 'link' || (it.via === 'board' && it.through)) && it.role !== 'frame' && it.role !== 'layout')
  for (const it of linked) {
    if (it.kind === 'ref' && !it.held && doc.refs[it.id]) { const c = named(doc.refs[it.id], 'linked to the shot'); if (c) pool.need(c) }
    else if (it.kind === 'key' && it.name) {
      try {
        const { front, views: more } = keyParts(doc, it.name)
        const c = named(front, 'linked to the shot')
        if (c) pool.need(c)
        views.push(...more)
      } catch { /* a key with no front sends none */ }
    }
  }
  // A named key's own views are offered either way (owner 2026-12-11): the person asked for that character, so Claude picks
  // the view the camera needs. Off, nothing else is.
  offerViews(pool, views)
  if (!offer) return { required: pool.required, offered: pool.offered }
  // The storyboard's own frames before this shot, for Claude to pick the ones the shot follows on from.
  if (opts.earlierFrames) for (const c of earlierFrameCandidates(doc, shot)) pool.offer(c)
  const sb = shot.storyboard_id && doc.storyboards[shot.storyboard_id] ? shot.storyboard_id : undefined
  if (sb) offerScope(doc, pool, scopeOf(doc, sb), 'storyboard')
  // A Film linked into the shot itself offers its frames too.
  offerScope(doc, pool, scopeOf(doc, shot.id).filter((it) => it.kind === 'video' || it.kind === 'render'), 'shot')
  // A motion the clip's model cannot take as itself: up to 3 of its stills from its window, each with where it came from.
  if (opts.motionStills) for (const c of motionStillCandidates(doc, shot.id)) pool.offer(c)
  return { required: pool.required, offered: pool.offered }
}

/** What an earlier frame of the storyboard is called, to Claude and in History: "this storyboard, shot 2's frame". */
export const earlierFrameFrom = (n: number) => `this storyboard, shot ${n}'s frame`

/** The current frame of each shot before `shot` on its storyboard, in shot order, as offered candidates (composition):
 *  never the shot's own frame, never a video (features/pt-storyboard-continuity.clan). */
export function earlierFrameCandidates(doc: ProductionDocument, shot: Shot): Candidate[] {
  const shots = shotsOf(doc, shot.storyboard_id)
  const at = shots.findIndex((s) => s.id === shot.id)
  const own = currentFrame(doc, shot.id)?.asset
  const out: Candidate[] = []
  for (const [i, s] of shots.slice(0, Math.max(0, at)).entries()) {
    const f = currentFrame(doc, s.id)
    if (!f?.asset || f.asset === own || (doc.assets?.[f.asset] && doc.assets[f.asset].kind !== 'image')) continue
    const from = earlierFrameFrom(i + 1)
    out.push({ id: f.id, asset: f.asset, role: 'composition', label: from, from })
  }
  return out
}

/** Up to 3 stills of each motion video reaching a shot, from its window, spread from first to last: offered candidates
 *  "run-ref.mp4 · 2.8 s · motion" (features/pt-media-inputs.clan; the mock's "words and 3 stills"). */
export function motionStillCandidates(doc: ProductionDocument, shotId: Id): Candidate[] {
  const out: Candidate[] = []
  for (const x of shotMedia(doc, shotId)) {
    if (x.use !== 'motion') continue
    const inWindow = (x.media.stills ?? []).filter((st) => st.at_s >= x.window.inS - 0.01 && st.at_s <= x.window.outS + 0.01)
    const three = inWindow.length <= 3 ? inWindow : [inWindow[0], inWindow[Math.floor((inWindow.length - 1) / 2)], inWindow[inWindow.length - 1]]
    const ulid = x.media.id.replace(/^media_/, '')
    three.forEach((st) => {
      const i = (x.media.stills ?? []).indexOf(st)
      const from = `${x.media.file_name} · ${st.at_s.toFixed(1)} s · motion`.slice(0, 60)
      out.push({ id: `still_${ulid.slice(0, 25)}${i}`, asset: st.asset as Sha256, role: 'composition', label: from, from })
    })
  }
  return out
}

function nodeCandidates(doc: ProductionDocument, id: Id, words: string, offer: boolean, declined: ReadonlySet<string>, limit = OFFER_MAX): JobCandidates {
  const pool = new Pool(declined, limit)
  const items = scopeOf(doc, id)
  const views: NamedRef[] = []
  // Linked straight into the node: asked for (a linked key is its front, its other views offered); a linked frame is a
  // composition picture a generation can build on (owner 2026-11-04).
  for (const it of items) {
    if (it.via !== 'link') continue
    if (it.kind === 'ref' && !it.held && doc.refs[it.id]) { const c = named(doc.refs[it.id], 'linked'); if (c) pool.need(c) }
    else if (it.kind === 'key' && it.name) {
      try {
        const { front, views: more } = keyParts(doc, it.name)
        const c = named(front, 'linked')
        if (c) pool.need(c)
        views.push(...more)
      } catch { /* a key with no front sends none */ }
    } else if (it.kind === 'frame' && it.asset && doc.assets?.[it.asset]?.kind !== 'video') {
      pool.need({ id: it.id, asset: it.asset, role: 'composition', ...(it.label ? { label: it.label.slice(0, 60) } : {}), from: 'linked' })
    }
  }
  views.push(...wordsAsk(doc, pool, mentionedNames(doc, words)))
  offerViews(pool, views)
  if (!offer) return { required: pool.required, offered: pool.offered }
  // What reaches the node through a board or from upstream, and a linked Film's frames: offered.
  offerScope(doc, pool, items.filter((it) => it.via !== 'link' || it.kind === 'video' || it.kind === 'render'), 'node')
  for (const it of items) {
    if (it.via !== 'link' && it.kind === 'frame' && it.asset && doc.assets?.[it.asset]?.kind !== 'video') {
      pool.offer({ id: it.id, asset: it.asset, role: 'composition', ...(it.label ? { label: it.label.slice(0, 60) } : {}), from: whereFrom(doc, it, 'node') })
    }
  }
  return { required: pool.required, offered: pool.offered }
}

function editCandidates(doc: ProductionDocument, nodes: readonly Id[], words: string, offer: boolean, declined: ReadonlySet<string>, limit = OFFER_MAX): JobCandidates {
  const pool = new Pool(declined, limit)
  const views = wordsAsk(doc, pool, mentionedNames(doc, words))
  offerViews(pool, views)
  if (!offer) return { required: pool.required, offered: pool.offered }
  // The product and logo pictures linked to the edited picture: Claude adds one only with a reason (claude-layer item 6).
  const into = new Set(nodes)
  for (const l of Object.values(doc.links ?? {})) {
    if (!into.has(l.to.id) || l.from.kind !== 'ref') continue
    const r = doc.refs?.[l.from.id]
    if (r && (r.role === 'product' || r.role === 'logo')) { const c = named(r, 'linked to the picture'); if (c) pool.offer(c) }
  }
  return { required: pool.required, offered: pool.offered }
}

function planCandidates(doc: ProductionDocument, keepRef: (r: NamedRef) => boolean = () => true): JobCandidates {
  // Fronts first: a bare @key in the plan needs its front among the 14 (the relay's director checks).
  const all = refsList(doc).filter((x) => x.asset && keepRef(x))
  const pool = new Pool(new Set())
  for (const r of [...all.filter((x) => x.variant === 'front'), ...all.filter((x) => x.variant !== 'front')]) { const c = named(r, 'named'); if (c) pool.need(c) }
  return { required: pool.required, offered: [] }
}

/**
 * What a job on `target` is sent: `required` (asked for; at most 14) and `offered` (Claude may add; at most OFFER_MAX,
 * none when the switch is off). `words`: the person's words for this send. A shot that names a picture nobody has throws,
 * as a bare @key with no front does (NoFrontError).
 */
export function jobCandidates(doc: ProductionDocument, target: CandidateTarget, op: string, words = '', opts: CandidateOpts = {}): JobCandidates {
  const limit = offerLimit(op)
  const offer = (opts.offer ?? mayOffer(doc, target, op)) && limit > 0
  if (target.kind === 'plan') return planCandidates(doc, target.keep)
  if (target.kind === 'shot') return shotCandidates(doc, target.shot, words, opts, offer, new Set(opts.ui?.declinedAdds?.[target.shot.id] ?? []), limit)
  if (target.kind === 'edit') return editCandidates(doc, target.nodes, words, offer, new Set(), limit)
  return nodeCandidates(doc, target.id, words, offer, new Set(opts.ui?.declinedAdds?.[target.id] ?? []), limit)
}

/** A picture's kind on the wire: the person's drawing, a generated picture, or a picture. */
function kindOf(doc: ProductionDocument, sha: Sha256): JobInputRef['kind'] {
  const origin = doc.assets?.[sha]?.origin
  return origin === 'drawn' ? 'drawing' : origin === 'generated' || origin === 'mock' ? 'generated' : 'picture'
}

/** One candidate as a job input (uploaded if it is not yet). A set's picture goes under the role the Set path reads it by
 *  (set/pictureRole.ts, UAT 2026-12-21 R26b: textures went as characters); a Set view goes with what it shows in words,
 *  its shot, note and the items in frame (set/views/about.ts, R50: the Director paired views with beats by number). */
export async function candidateRef(relay: Relay, doc: ProductionDocument, c: Candidate): Promise<JobInputRef> {
  const about = viewAbout(doc, c.id)
  return { id: c.id, ...(c.name ? { name: c.name } : {}), role: storyRole(doc, c.id, c.role), ...(c.label ? { label: c.label.slice(0, 60) } : {}), ...(about ? { about } : {}), kind: kindOf(doc, c.asset), asset: await assetRef(relay, c.asset, doc) }
}

/** The candidates as a request carries them: JobInput.refs (required) and JobInput.offered (each with where it came from). */
export async function candidateInputs(relay: Relay, doc: ProductionDocument, c: JobCandidates): Promise<{ refs: JobInputRef[]; offered: JobOfferRef[] }> {
  const refs = await Promise.all(c.required.map((x) => candidateRef(relay, doc, x)))
  const offered = await Promise.all(c.offered.map(async (x) => ({ ...await candidateRef(relay, doc, x), from: x.from.slice(0, 80) })))
  return { refs, offered }
}

/** The input fields for a request: refs and offered, each only when it has any. */
export function inputFields(x: { refs: JobInputRef[]; offered: JobOfferRef[] }): { refs?: JobInputRef[]; offered?: JobOfferRef[] } {
  return { ...(x.refs.length ? { refs: x.refs } : {}), ...(x.offered.length ? { offered: x.offered } : {}) }
}

/**
 * What Claude added to a finished job (director output `added`), by picture: the sha256 of each addition, from the
 * provider job's ref of that tag. A remake of the same frame or clip sends them as required (owner 2026-12-11).
 */
export function keptPicks(doc: ProductionDocument, jobId: Id | undefined): Sha256[] {
  const out = (jobId ? doc.jobs?.[jobId]?.director?.output : undefined) as { added?: { name?: string }[]; providerJob?: { refs?: { name: string; sha256: Sha256 }[] } } | undefined
  if (!out?.added?.length) return []
  return out.added.flatMap((a) => {
    const sha = out.providerJob?.refs?.find((r) => r.name === a.name)?.sha256
    return sha ? [sha] : []
  })
}

/** The picks a remake of `shotId` keeps: the take it remakes (its job), unless the shot's words or camera changed since
 *  (its frame is marked out of date by a shot edit), when it picks afresh. */
export function keptForRemake(doc: ProductionDocument, shotId: Id, jobId: Id | undefined): Sha256[] {
  const mark = frameStale(doc, shotId)
  if (mark && shotChange(mark)) return []
  return keptPicks(doc, jobId)
}

/** The link roles a reference may take into a shot (common.schema linkRule). */
const SHOT_ROLES: readonly string[] = ['character', 'location', 'lighting', 'composition', 'product', 'style', 'wardrobe', 'pose', 'prop', 'texture', 'colour', 'layout', 'logo', 'palette', 'typography', 'brand_rule', 'document', 'other']

/**
 * "Always send" on an offered picture: link the reference into the shot, under its own role, so every job of the shot
 * asks for it (required from then on). One undo step, the person's. A Film frame cannot be linked as a reference.
 */
export async function alwaysSend(store: DocumentStore, shotId: Id, refId: Id): Promise<void> {
  const d = store.get()
  const r = d.refs?.[refId]
  if (!r || !d.shots?.[shotId]) throw new Error('That picture or shot is gone.')
  if (Object.values(d.links ?? {}).some((l) => l.from.id === refId && l.to.id === shotId)) return
  const role = (SHOT_ROLES.includes(r.role) && r.role !== 'layout' ? r.role : 'other') as LinkRole
  const id = newId('link')
  await updateDoc(store, (x) => {
    x.links[id] = { id, v: 1, field_v: {}, from: { kind: 'ref', id: refId }, to: { kind: 'shot', id: shotId }, role }
  }, `always send @${refName(r)} with ${shotName(d, shotId)}`)
}
