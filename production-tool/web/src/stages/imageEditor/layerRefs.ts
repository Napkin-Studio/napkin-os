// A layer's pixels as a project reference (features/delayering.clan, phase 2e): Use as logo makes the project's Brand
// board logo (the ref with role logo that campaign/layout.ts brandKit reads for every size), and Save as reference names
// the layer like a picture named on the canvas. Each is one undo step. A Brand Clan is never written: it stays pick-only.

import { newId } from '../../lib/ulid'
import { markStale } from '../../doc/remove'
import { updateDoc } from '../../doc/store'
import type { DocumentStore } from '../../doc/types'
import { KEY_RE, type NamedRef, type ProductionDocument, type RefRole } from '../../contracts/types'
import { keyNamed, refsList } from '../../model/selectors'
import { nameOf } from '../../lib/names'

/** Name a layer's pixels key_variant with a role (a new key gets the role; a name another picture had moves here). */
export function addRefIn(d: ProductionDocument, ref: { key: string; variant: string; role: RefRole; asset: string }, now = new Date().toISOString()): NamedRef {
  if (!KEY_RE.test(ref.key)) throw new Error('A name is 2 to 24 letters or digits, starting with a letter.')
  let k = keyNamed(d, ref.key)
  if (!k) {
    const id = newId('key')
    k = d.keys[id] = { id, v: 1, field_v: {}, key: ref.key, role: ref.role }
  }
  const name = `${ref.key}_${ref.variant}`
  const had = refsList(d).find((r) => nameOf(r) === name)
  if (had) {
    if (had.asset && had.asset !== ref.asset) markStale(d, had.asset, { kind: 'ref', id: had.id }, `@${name} now shows another picture.`, now)
    Object.assign(had, { asset: ref.asset, named_at: now })
    delete had.node
    return had
  }
  const id = newId('ref')
  const made: NamedRef = { id, v: 1, field_v: {}, key: ref.key, variant: ref.variant, role: k.role, asset: ref.asset, named_at: now }
  d.refs[id] = made
  return made
}

export function addRef(store: DocumentStore, ref: { key: string; variant: string; role: RefRole; asset: string }): Promise<unknown> {
  return updateDoc(store, (d) => { addRefIn(d, ref) }, `name a layer @${ref.key}_${ref.variant}`)
}

/** The project's logo from a layer: the logo ref takes its pixels (what was made with the old logo is marked to check),
 *  or a new one, @logo_main. */
export function logoFromLayerIn(d: ProductionDocument, asset: string, now = new Date().toISOString()): NamedRef {
  const logo = refsList(d).find((r) => r.role === 'logo')
  if (logo) {
    if (logo.asset && logo.asset !== asset) markStale(d, logo.asset, { kind: 'ref', id: logo.id }, `@${nameOf(logo)} is now a layer of a picture.`, now)
    Object.assign(logo, { asset, named_at: now })
    delete logo.node
    return logo
  }
  const key = keyNamed(d, 'logo') && keyNamed(d, 'logo')!.role !== 'logo' ? 'brandlogo' : 'logo'
  return addRefIn(d, { key, variant: 'main', role: 'logo', asset }, now)
}

export function logoFromLayer(store: DocumentStore, asset: string, name: string): Promise<unknown> {
  return updateDoc(store, (d) => { logoFromLayerIn(d, asset) }, `use ${name.slice(0, 60)} as the logo`)
}
