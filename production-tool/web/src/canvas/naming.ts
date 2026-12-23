// What a picture's name and kind (its key's role) take with them in the document (UAT 2026-12-21, #552 and #526): the links
// it feeds things by follow a rename and a change of kind, and a picture linked into a set is offered the kinds a set reads.
// Pure, on a draft document.

import { REF_ROLES, type Id, type Key, type Link, type LinkEndpoint, type LinkRole, type ProductionDocument, type RefRole } from '../contracts/types'
import { REF_ROLE_TABLE } from '../contracts/load'
import { linkRuleFor } from '../../../clan-store/src/integrity'
import { linkedIntoSet, SET_PICTURE_ROLES } from '../set/pictureRole'
import { keyNamed } from '../model/selectors'

const same = (a: LinkEndpoint, b: LinkEndpoint) => a.kind === b.kind && a.id === b.id

/** Re-point a link (its source, its role): gone when that link is there already, as two of one role on one port do not save. */
export function moveLink(d: ProductionDocument, l: Link, from: LinkEndpoint, role: LinkRole): void {
  if (Object.values(d.links).some((x) => x.id !== l.id && same(x.from, from) && same(x.to, l.to) && x.role === role)) delete d.links[l.id]
  else Object.assign(l, { from, role })
}

/** The links from a picture (or its whole key) that carried its old kind carry the new one, where such a link may (a
 *  whole name into a set takes no site plan). A shot's layout link is the shot's own (one a shot: a set's view into it),
 *  never a picture's kind. */
export function rekindLinks(d: ProductionDocument, from: LinkEndpoint, was: RefRole, role: RefRole): void {
  if (was === role) return
  for (const l of Object.values(d.links ?? {})) {
    if (!same(l.from, from) || l.role !== was || (l.to.kind === 'shot' && (was === 'layout' || role === 'layout'))) continue
    if ('refused' in linkRuleFor(from.kind, l.to.kind, role)) continue
    moveLink(d, l, l.from, role)
  }
}

/** A key's kind, with all its pictures' and their links'. */
export function setKeyRole(d: ProductionDocument, key: Key, role: RefRole): void {
  const k = keyNamed(d, key)
  if (k) {
    rekindLinks(d, { kind: 'key', id: k.id }, k.role, role)
    k.role = role
  }
  for (const r of Object.values(d.refs)) {
    if (r.key !== key) continue
    rekindLinks(d, { kind: 'ref', id: r.id }, r.role, role)
    r.role = role
  }
}

/** Whether the picture on this node is linked into a set, by itself or with its whole name. */
export function nodeInSet(d: ProductionDocument, nodeId: Id): boolean {
  const r = Object.values(d.refs ?? {}).find((x) => x.node === nodeId)
  return !!r && linkedIntoSet(d, r.id)
}

/** The kinds a picture can have: never `document`, which holds a file that was read, not a picture. */
export const PICTURE_ROLES: readonly RefRole[] = REF_ROLES.filter((r) => REF_ROLE_TABLE[r].payload !== 'document')
/** The kinds that need nothing but the picture itself (a palette needs its colours, a font its name, a rule its words). */
export const PLAIN_ROLES: readonly RefRole[] = PICTURE_ROLES.filter((r) => REF_ROLE_TABLE[r].payload === 'image')
/** The kinds offered first: a set's own for a picture linked into one (set/pictureRole.ts), else the ten main ones. */
export const firstRoles = (inSet: boolean): readonly RefRole[] =>
  PICTURE_ROLES.filter((r) => (inSet ? SET_PICTURE_ROLES.has(r) && REF_ROLE_TABLE[r].payload === 'image' : REF_ROLE_TABLE[r].picker === 'main'))

/** A kind in the person's words. */
export const roleWord = (r: RefRole): string => (r === 'brand_rule' ? 'brand rule' : r === 'site_map' ? 'site plan' : r === 'layout' ? 'plan or drawing' : r)
