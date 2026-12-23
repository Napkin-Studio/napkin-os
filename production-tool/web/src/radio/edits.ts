// What a person changes in a radio ad (features/audio-studio.clan): each is one decision and one undo step.

import type { Patch } from '../../../clan-store/src'
import type { Id, ProductionDocument } from '../contracts/types'
import { updateDoc } from '../doc/store'
import type { DocumentStore } from '../doc/types'

/** clan-store's sound patches written on a draft (radioFromScript): whole entities, and single fields of one. */
export function putPatches(d: ProductionDocument, patches: readonly Patch[]) {
  const doc = d as unknown as Record<string, Record<Id, Record<string, unknown>> | undefined>
  for (const p of patches) {
    const map = (doc[p.entity] ??= {})
    if (p.op === 'delete') delete map[p.id]
    else if (p.op === 'create') map[p.id] = { ...(p.value as object), id: p.id, v: 1, field_v: {} }
    else if (map[p.id] && p.path) {
      if (p.value === null) delete map[p.id][p.path]
      else map[p.id][p.path] = p.value
    }
  }
}

export const renameRadio = (store: DocumentStore, id: Id, title: string) =>
  updateDoc(store, (d) => { if (d.radios?.[id] && title.trim()) d.radios[id].title = title.trim().slice(0, 200) }, `rename radios[${id}]`)
