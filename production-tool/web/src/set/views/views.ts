// A set's views in the document (features/set-views.clan; integration-plan §8 row 7; ui-spec §8.4): a still from a
// saved camera is a picture (asset, origin drawn, rights own) named as a ref with role `layout` and the name
// set_<camera>, recorded in sets[id].views[camera] = {ref, at}, and the set is linked into the storyboard (made_for) or
// the shot (made_for, and the still into the shot as its layout) it was made for. Sending again replaces the picture of
// the same ref, so the name and the links stay. All of one send is ONE write (one undo step). Pure but for the write.

import type { DocAsset, Id, Link, Mime, NamedRef, ProductionDocument, Sha256 } from '../../contracts/types'
import { linkInputCheck, withWindow } from '../../canvas/nodes/nodes'
import { updateDoc } from '../../doc/store'
import type { DocumentStore } from '../../doc/types'
import { putNamedRef } from '../../lib/names'
import { newId } from '../../lib/ulid'
import { shotNumber } from '../../model/selectors'
import { setOf, setsOf, type SetEntity } from '../model'
import { shotsOf } from './shots'

type Doc = ProductionDocument

export interface SendTarget { kind: 'storyboard' | 'shot'; id: Id }

/** One still, uploaded: its camera, the picture's hash and size. */
export interface Still { camId: string; sha: Sha256; bytes: number; w: number; h: number }

/** The ref key every set's view is named under: set_<camera> (ui-spec §8.4). */
export const VIEW_KEY = 'set'

/** A camera id as a name's variant: lower case, `_` as `-`, at most 32 (common.schema `variant`). */
export function viewVariant(camId: string): string {
  const v = camId.toLowerCase().replace(/_/g, '-').replace(/[^a-z0-9-]/g, '').replace(/^-+/, '').slice(0, 32)
  return v || 'view'
}

/** The name a camera's view takes: set_<camera>, numbered when another picture already has it ("set_gate2"). The view
 *  this camera made before keeps its own name. */
export function viewName(d: Doc, set: Pick<SetEntity, 'views'>, camId: string): { key: string; variant: string } {
  const own = set.views?.[camId]?.ref
  const taken = new Set(Object.values(d.refs ?? {}).filter((r) => r.id !== own).map((r) => `${r.key}_${r.variant}`))
  const stem = viewVariant(camId)
  let variant = stem
  for (let n = 2; taken.has(`${VIEW_KEY}_${variant}`); n++) variant = `${stem.slice(0, 32 - String(n).length)}${n}`
  return { key: VIEW_KEY, variant }
}

const linksOf = (d: Doc): Link[] => Object.values(d.links ?? {})
const linked = (d: Doc, setId: Id, to: SendTarget) => linksOf(d).some((l) => l.from.kind === 'set' && l.from.id === setId && l.to.kind === to.kind && l.to.id === to.id)

/** The storyboards a set's views can go to: those it is linked to first, then the others, in the document's order. */
export function storyboardTargets(d: Doc, setId: Id): { id: Id; title: string; linked: boolean }[] {
  const all = Object.values(d.storyboards ?? {}).map((s, i) => ({ id: s.id, title: s.title?.trim() || `Storyboard ${i + 1}`, linked: linked(d, setId, { kind: 'storyboard', id: s.id }) }))
  return [...all.filter((x) => x.linked), ...all.filter((x) => !x.linked)]
}

/** The shots one view can go to: the shots of every storyboard, "Shot 3 · First Light", those this set feeds first. */
export function shotTargets(d: Doc, setId: Id): { id: Id; label: string; linked: boolean }[] {
  const sbTitle = (id: Id) => d.storyboards?.[id]?.title?.trim() || 'Storyboard'
  const all = Object.values(d.shots ?? {})
    .map((s) => ({ id: s.id, label: `Shot ${shotNumber(d, s.id) || '?'} · ${sbTitle(s.storyboard_id)}`, linked: linked(d, setId, { kind: 'shot', id: s.id }), sb: s.storyboard_id, n: shotNumber(d, s.id) }))
    .sort((a, b) => (a.sb < b.sb ? -1 : a.sb > b.sb ? 1 : a.n - b.n))
  return [...all.filter((x) => x.linked), ...all.filter((x) => !x.linked)].map(({ id, label, linked: l }) => ({ id, label, linked: l }))
}

/** Where a send would go now, or why it can't: the storyboard or shot exists, and the links it needs are allowed. */
export function sendProblem(d: Doc, setId: Id, target: SendTarget): string | null {
  if (!setOf(d, setId)) return 'That set is gone.'
  if (target.kind === 'storyboard' ? !d.storyboards?.[target.id] : !d.shots?.[target.id]) return `That ${target.kind} is gone.`
  if (linked(d, setId, target)) return null
  const ok = linkInputCheck(d, { kind: 'set', id: setId }, target, 'made_for')
  return ok.ok ? null : ok.reason
}

/**
 * Put uploaded stills into a draft document: each as a picture and a `layout` ref named set_<camera> (the camera's ref
 * from before when it has one: the picture changes, the name and links stay), `views[camera]`, and the set's link to the
 * target (and, for a shot, the still's own link into it as its layout, when the shot has no other). Returns what it
 * could not link, in words, or null.
 */
export function applyViews(d: Doc, setId: Id, stills: readonly Still[], target: SendTarget | null, now: string): string | null {
  const set = setsOf(d)[setId]
  if (!set) return 'That set is gone.'
  const setName = set.name?.trim() || 'Set'
  let said: string | null = null
  for (const s of stills) {
    if (!set.cameras?.[s.camId]) continue
    if (!d.assets[s.sha]) d.assets[s.sha] = { sha256: s.sha, kind: 'image', mime: 'image/png' as Mime, bytes: s.bytes, w: s.w, h: s.h, origin: 'drawn', rights: 'own' } as DocAsset
    const was = set.views?.[s.camId]?.ref
    const ref: NamedRef | undefined = was ? d.refs?.[was] : undefined
    let refId: Id
    if (ref) {
      ref.asset = s.sha
      ref.named_at = now
      refId = ref.id
    } else {
      refId = newId('ref')
      const camName = (set.cameras[s.camId]!.name as string | undefined)?.trim() || s.camId
      putNamedRef(d, refId, s.sha, { ...viewName(d, set, s.camId), role: 'layout', label: `${setName} · ${camName}` }, undefined, now)
    }
    set.views ??= {}
    set.views[s.camId] = { ref: refId, at: now }
    if (target?.kind === 'shot') said = linkStill(d, refId, target.id) ?? said
  }
  if (target && !linked(d, setId, target)) {
    const ok = linkInputCheck(d, { kind: 'set', id: setId }, target, 'made_for')
    if (ok.ok) addLink(d, { kind: 'set', id: setId }, target, 'made_for')
    else said = ok.reason
  }
  return said
}

function addLink(d: Doc, from: Link['from'], to: Link['to'], role: Link['role']) {
  const link = withWindow(d, { id: newId('link'), v: 1, field_v: {}, from, to, role })
  d.links[link.id] = link
}

/** The still into the shot as its layout (one layout per shot): already there, made, or why not. */
function linkStill(d: Doc, refId: Id, shotId: Id): string | null {
  if (linksOf(d).some((l) => l.from.kind === 'ref' && l.from.id === refId && l.to.kind === 'shot' && l.to.id === shotId)) return null
  const ok = linkInputCheck(d, { kind: 'ref', id: refId }, { kind: 'shot', id: shotId }, 'layout')
  if (!ok.ok || ok.role !== 'layout') return ok.ok ? 'This shot takes the view only as a layout.' : ok.reason
  addLink(d, { kind: 'ref', id: refId }, { kind: 'shot', id: shotId }, 'layout')
  return null
}

/** Write a send as the person's one step ("send 3 views to the storyboard"). Resolves what it could not link, or null. */
export async function writeViews(store: DocumentStore, setId: Id, stills: readonly Still[], target: SendTarget | null, now = new Date().toISOString()): Promise<string | null> {
  if (!stills.length) return 'There is no view to send.'
  let said: string | null = null
  const n = stills.length
  const where = target?.kind === 'shot' ? 'to a shot' : target ? 'to the storyboard' : 'to the set'
  await updateDoc(store, (d) => { said = applyViews(d, setId, stills, target, now) }, `send ${n === 1 ? 'a view' : `${n} views`} of the set ${where}`)
  return said
}

/** The view the card shows (ui-spec §1.1): the active shot's last view, else the newest view of any shot. */
export function activeView(d: Doc, set: Pick<SetEntity, 'cameras' | 'views'>, active: string | null): { asset: Sha256; camId: string; name: string } | null {
  const shots = shotsOf(set)
  const pick = (camId: string) => {
    const v = set.views?.[camId]
    const asset = v ? d.refs?.[v.ref]?.asset : undefined
    const shot = shots.find((s) => s.id === camId)
    return asset && shot ? { asset, camId, name: shot.name } : null
  }
  if (active) {
    const a = pick(active)
    if (a) return a
  }
  const newest = Object.entries(set.views ?? {}).filter(([c]) => set.cameras?.[c]).sort((a, b) => (a[1].at < b[1].at ? 1 : a[1].at > b[1].at ? -1 : 0))
  for (const [camId] of newest) {
    const v = pick(camId)
    if (v) return v
  }
  return null
}
