// The role a set's picture goes with on a storyboard job (UAT 2026-12-21 R26b): the texture, arrival and demo-zone
// pictures linked into a Set were named with the default role, `character`, and every shot list and frame sent them as
// characters. The Set path maps a role that means nothing on a set to `style` (set/refs.ts setRole, PR #509: the same
// list); a storyboard job does the same for a picture linked into a set, so it goes as a look reference and is never
// taken for a person.

import type { Id, ProductionDocument, RefRole } from '../contracts/types'

/** The roles a picture means something by on a set (relay setplan.PICTURE_USE; set/refs.ts SET_ROLES). */
export const SET_PICTURE_ROLES: ReadonlySet<string> = new Set(['site_map', 'layout', 'location', 'style', 'texture', 'colour', 'palette', 'artwork', 'logo', 'prop', 'product'])

/** A set picture's role as it goes: its own when it means something on a set, else `style`. */
export const setPictureRole = (role: string): RefRole => (SET_PICTURE_ROLES.has(role) ? role as RefRole : 'style')

/** Whether a reference is linked into a set (one of the set's pictures, the Refs tab), by itself or with its whole name. */
export function linkedIntoSet(d: ProductionDocument, refId: Id): boolean {
  const key = d.refs?.[refId]?.key
  const from = new Set([refId, ...Object.values(d.keys ?? {}).filter((k) => k.key === key).map((k) => k.id)])
  return Object.values(d.links ?? {}).some((l) => (l.from.kind === 'ref' || l.from.kind === 'key') && from.has(l.from.id) && (l.to.kind as string) === 'set' && !!d.sets?.[l.to.id])
}

/** The role a reference goes with on a storyboard's job: a set picture's role read as the Set path reads it; any other
 *  reference's own role. */
export function storyRole(d: ProductionDocument, refId: Id, role: RefRole): RefRole {
  return linkedIntoSet(d, refId) ? setPictureRole(role) : role
}
