// The pictures linked into a set on the canvas (ui-spec §3.3): refs by their role, and a Brand Clan.

import type { ProductionDocument } from '../contracts/types'

type LinkLike = { from: { kind: string; id: string }; to: { kind: string; id: string }; role: string }

/** The pictures linked to this set on the canvas, by role (ui-spec §3.3). */
export function linkedRefs(doc: ProductionDocument, setId: string): { id: string; role: string; asset?: string; name: string }[] {
  const out: { id: string; role: string; asset?: string; name: string }[] = []
  for (const l of Object.values(doc.links ?? {}) as unknown as LinkLike[]) {
    if (l.to.kind !== 'set' || l.to.id !== setId) continue
    if (l.from.kind === 'ref') {
      const r = doc.refs?.[l.from.id]
      if (r) out.push({ id: r.id, role: r.role ?? l.role, asset: r.asset, name: `${r.key}_${r.variant}` })
    } else if (l.from.kind === 'brand_clan') {
      const b = doc.brand_clans?.[l.from.id]
      if (b) out.push({ id: b.id, role: 'brand', asset: b.logo?.sha256, name: b.title })
    }
  }
  return out
}

