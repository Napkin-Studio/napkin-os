// The pictures linked into a set on the canvas (ui-spec §3.3): refs by their role, and a Brand Clan.

import type { ProductionDocument, RefRole } from '../contracts/types'
import { REF_ROLES } from '../contracts/types'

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

/** The most pictures one set_plan call carries (relay-api setPlan.refs maxItems; relay setplan.PICTURES_MAX). */
export const SET_REFS_MAX = 4
/** A ref's name as the relay reads it (relay-api setPlan.refs name maxLength). */
const NAME_MAX = 80

export interface SetRefToSend {
  /** The ref's id, or the Brand Clan's for its logo. */
  id: string
  sha: string
  role: RefRole
  /** What the Producer calls it in its words: the ref's label or name, then its ref id (an art slot's image names it). */
  name: string
}

/** The linked pictures the Producer is sent, in the order it reads them: a site map first (the ground to lay out on), then
 *  the other pictures in the order they were linked (textures, colours, styles, artwork), then the Brand Clan's logo; only
 *  those with a picture, at most SET_REFS_MAX. `total` counts every linked picture there is, for "4 of 6". */
export function refsToSend(doc: ProductionDocument, setId: string): { send: SetRefToSend[]; total: number } {
  const rank = (role: string) => (role === 'site_map' ? 0 : role === 'brand' ? 2 : 1)
  const all = linkedRefs(doc, setId).filter((r): r is typeof r & { asset: string } => !!r.asset)
    .map((r, i) => ({ r, i })).sort((a, b) => rank(a.r.role) - rank(b.r.role) || a.i - b.i).map(({ r }) => r)
  const send = all.slice(0, SET_REFS_MAX).map((r): SetRefToSend => {
    if (r.role === 'brand') return { id: r.id, sha: r.asset, role: 'logo', name: cut(`${r.name} logo (Brand Clan)`, NAME_MAX) }
    const shown = r.label ?? r.name
    const tail = ` (${r.id})`
    const role = (REF_ROLES as readonly string[]).includes(r.role) ? r.role as RefRole : 'other'
    return { id: r.id, sha: r.asset, role, name: `${cut(shown, NAME_MAX - tail.length)}${tail}` }
  })
  return { send, total: all.length }
}

const cut = (s: string, n: number) => {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length <= n ? t : `${t.slice(0, n - 1).trimEnd()}…`
}
