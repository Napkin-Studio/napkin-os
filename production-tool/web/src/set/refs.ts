// The pictures linked into a set on the canvas (ui-spec §3.3): refs by their role, and a Brand Clan.

import type { BriefNode, BriefPicture, ProductionDocument, RefRole, SetSitePlan } from '../contracts/types'
import { briefOf } from '../brief/model'
import { sitePlanOf, underlayOf } from './underlay'

type LinkLike = { from: { kind: string; id: string }; to: { kind: string; id: string }; role: string }

/** The pictures linked to this set on the canvas, by role (ui-spec §3.3). */
export function linkedRefs(doc: ProductionDocument, setId: string): { id: string; role: string; asset?: string; name: string; label?: string }[] {
  const out: { id: string; role: string; asset?: string; name: string; label?: string }[] = []
  for (const l of Object.values(doc.links ?? {}) as unknown as LinkLike[]) {
    if (l.to.kind !== 'set' || l.to.id !== setId) continue
    if (l.from.kind === 'ref') {
      const r = doc.refs?.[l.from.id]
      if (r) out.push({ id: r.id, role: r.role ?? l.role, asset: r.asset, name: `${r.key}_${r.variant}`, ...(r.label?.trim() ? { label: r.label.trim() } : {}) })
    } else if (l.from.kind === 'brand_clan') {
      const b = doc.brand_clans?.[l.from.id]
      if (b) out.push({ id: b.id, role: 'brand', asset: b.logo?.sha256, name: b.title })
    }
  }
  return out
}

// ── the brief's own pictures (features/producer-whole-brief.clan, owner 2026-12-30) ─────────────────────────────────
/** A brief picture's id in the send list and its ticks: never a ref id, so a ref and a brief picture cannot clash. */
export const briefPictureId = (briefId: string, sha: string) => `brief:${briefId}:${sha}`

/** The Set role a brief picture goes as, from its Brief Maker role word: site to site_map, colour to colour, texture and
 *  material to texture, any other word (or none) to style. Never artwork, logo or product: a brief picture is put on a
 *  surface or used as the mark only when a person keeps it as a project reference and gives it that role. */
export function briefPictureRole(role: string | undefined): RefRole {
  const w = (role ?? '').trim().toLowerCase()
  if (w === 'site' || w === 'site plan' || w === 'site map') return 'site_map'
  if (w === 'colour' || w === 'color' || w === 'colours' || w === 'colors') return 'colour'
  if (w === 'texture' || w === 'material' || w === 'materials' || w === 'textures') return 'texture'
  return 'style'
}

/** A brief picture as the Set lists it: named ones (a caption or a role) first, then the rest under their file label. */
export interface BriefPictureRef { id: string; role: RefRole; asset: string; name: string; label: string; from: 'brief'; brief: BriefNode; picture: BriefPicture; named: boolean }

/** The pictures of the brief linked to this set (its Brief node's `pictures`), named ones first; one the person also
 *  linked to the set (or kept as a reference) is theirs, and is left out here. None: no brief, or one taken before its
 *  pictures were kept (it offers the fuller read). */
export function briefPictures(doc: ProductionDocument, setId: string): BriefPictureRef[] {
  const b = briefOf(doc, setId)?.brief
  if (!b?.pictures?.length || b.route || b.research) return []
  const have = new Set(linkedRefs(doc, setId).map((r) => r.asset))
  const all = b.pictures.filter((p) => !have.has(p.sha256)).map((p, i) => {
    const name = p.caption?.trim() || p.label
    return { r: { id: briefPictureId(b.id, p.sha256), role: briefPictureRole(p.role), asset: p.sha256, name, label: name, from: 'brief' as const, brief: b, picture: p, named: !!(p.caption?.trim() || p.role?.trim()) }, i }
  })
  return all.sort((a, b2) => Number(b2.r.named) - Number(a.r.named) || a.i - b2.i).map(({ r }) => r)
}

/** The most pictures one set_plan call carries (relay-api setPlan.refs maxItems; relay setplan.PICTURES_MAX): each is a
 *  picture the model reads (about 700 tokens at 768 px, 2,200 for a plan at 1,536) and the relay fetches inside its 6 s picture budget. */
export const SET_REFS_MAX = 8
/** A ref's name as the relay reads it (relay-api setPlan.refs name maxLength). */
const NAME_MAX = 80

/** The roles a picture means something by on a set (relay setplan.PICTURE_USE): any other role (character, pose,
 *  wardrobe, other…: a picture named with the default role) goes as `style`, a look reference for the part of the set
 *  its name says (UAT 2026-12-21 R26: five set references went as "character"). */
const SET_ROLES: ReadonlySet<string> = new Set(['site_map', 'layout', 'location', 'style', 'texture', 'colour', 'palette', 'artwork', 'logo', 'prop', 'product'])
export const setRole = (role: string): RefRole => (SET_ROLES.has(role) ? role as RefRole : 'style')

export interface SetRefToSend {
  /** The ref's id, or the Brand Clan's for its logo. */
  id: string
  sha: string
  role: RefRole
  /** What the Producer calls it in its words: the ref's label or name, whole; the ref id after it for an artwork (an
   *  art slot's image names it) and for a name another picture that goes shares. */
  name: string
  /** The drawing under the plan (features/set-underlay.clan): where this picture lies on the ground. It goes as the
   *  site map whatever role it was linked with. */
  sitePlan?: SetSitePlan
  /** A picture of the linked brief (features/producer-whole-brief.clan): its bytes come from Napkin when not in this
   *  browser (set/briefPictures.ts). */
  from?: 'brief'
  brief?: { node: BriefNode; picture: BriefPicture }
}

/** The person's ticks and unticks in the send list (refPicks.ts keeps them per set). */
export interface RefPicks { on: readonly string[]; off: readonly string[] }

/** The ids that go, from every linked picture in reading order and the picks: ticked first, then the rest, never an
 *  unticked one, at most SET_REFS_MAX (returned in reading order). */
export function goingIds(all: readonly string[], picks: RefPicks | undefined, matter: readonly string[] = []): Set<string> {
  // (those that matter to the ask before the rest: set/needs/ask.ts)
  all = [...matter.filter((id) => all.includes(id)), ...all.filter((id) => !matter.includes(id))]
  if (!picks) return new Set(all.slice(0, SET_REFS_MAX))
  const ticked = all.filter((id) => picks.on.includes(id) && !picks.off.includes(id))
  const rest = all.filter((id) => !picks.on.includes(id) && !picks.off.includes(id))
  return new Set([...ticked, ...rest].slice(0, SET_REFS_MAX))
}

/** A linked picture as the send list shows it: whether it goes, and why not. */
export interface SetRefChoice {
  id: string
  /** Its name as the person knows it (the label, else key_variant; the Brand Clan's logo). */
  name: string
  on: boolean
  /** A picture of the linked brief: the send list shows it under "From the brief". */
  fromBrief?: boolean
}

type Candidate = { id: string; role: string; asset: string; name: string; label?: string; from?: 'brief'; brief?: BriefNode; picture?: BriefPicture }

/** The linked pictures in the order the Producer reads them: the drawing under the plan first, then a site map (the
 *  ground to lay out on), then the other pictures in the order they were linked, then the linked brief's own pictures
 *  (named ones first; features/producer-whole-brief.clan), then the Brand Clan's logo; only those with a picture. */
function linkedPictures(doc: ProductionDocument, setId: string, under?: string): Candidate[] {
  const own = linkedRefs(doc, setId).filter((r): r is typeof r & { asset: string } => !!r.asset)
  // (a brief picture the person also linked to the set goes once, as their ref: briefPictures leaves it out)
  const brief: Candidate[] = briefPictures(doc, setId)
  const rank = (r: Candidate) => (r.id === under ? -1 : r.from === 'brief' ? 1.5 : r.role === 'site_map' ? 0 : r.role === 'brand' ? 2 : 1)
  return [...own, ...brief].map((r, i) => ({ r, i })).sort((a, b) => rank(a.r) - rank(b.r) || a.i - b.i).map(({ r }) => r)
}

/** The linked pictures the Producer is sent, at most SET_REFS_MAX, and every linked picture with whether it goes.
 *  `picks` (the person's ticks in the send list, refPicks.ts): ticked first, never an unticked one; absent, the first
 *  SET_REFS_MAX go (UAT 2026-12-21 R27: the fifth was left out and could not be swapped in). `total` counts every
 *  linked picture there is, for "4 of 6". */
export function refsToSend(doc: ProductionDocument, setId: string, picks?: RefPicks, matter?: readonly string[]): { send: SetRefToSend[]; total: number; choices: SetRefChoice[] } {
  const set = doc.sets?.[setId]
  const under = set ? underlayOf(doc, set) : null
  const all = linkedPictures(doc, setId, under?.u.ref)
  const going = goingIds(all.map((r) => r.id), picks, matter?.length && under ? [...new Set([under.u.ref, ...matter])] : matter)
  const sent = all.filter((r) => going.has(r.id)).map((r) => {
    const role: RefRole = r.id === under?.u.ref ? 'site_map' : r.role === 'brand' ? 'logo' : r.from === 'brief' ? r.role as RefRole : setRole(r.role)
    return { r, role, shown: r.role === 'brand' ? `${r.name} logo (Brand Clan)` : r.label ?? r.name }
  })
  // Two pictures that go under one name (two refs labelled alike, two Brand Clans of one title) each take their id
  // after it, so the Producer's words can tell them apart.
  const seen = new Map<string, number>()
  for (const s of sent) seen.set(nameKey(s.shown), (seen.get(nameKey(s.shown)) ?? 0) + 1)
  const send = sent.map(({ r, role, shown }): SetRefToSend => {
    // an artwork always keeps its id (an art slot's image takes it); others go by their whole name, unless it is shared
    // (a brief picture then takes its place among the brief's: its id is long and never an art slot's)
    const shared = (seen.get(nameKey(shown)) ?? 0) > 1
    const tail = r.from === 'brief' ? (shared ? ` (brief picture ${briefPictures(doc, setId).findIndex((p) => p.id === r.id) + 1})` : '') : role === 'artwork' || shared ? ` (${r.id})` : ''
    return { id: r.id, sha: r.asset, role, name: `${cut(shown, NAME_MAX - tail.length)}${tail}`, ...(under && r.id === under.u.ref ? { sitePlan: sitePlanOf(under.u) } : {}),
      ...(r.from === 'brief' && r.brief && r.picture ? { from: 'brief' as const, brief: { node: r.brief, picture: r.picture } } : {}) }
  })
  const choices = all.map((r): SetRefChoice => ({ id: r.id, name: r.role === 'brand' ? `${r.name} logo` : r.label ?? r.name, on: going.has(r.id), ...(r.from === 'brief' ? { fromBrief: true } : {}) }))
  return { send, total: all.length, choices }
}
const nameKey = (s: string) => cut(s, NAME_MAX).toLowerCase()
const cut = (s: string, n: number) => {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length <= n ? t : `${t.slice(0, n - 1).trimEnd()}…`
}
