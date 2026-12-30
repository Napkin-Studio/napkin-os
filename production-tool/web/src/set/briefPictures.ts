// The linked brief's own pictures as real pictures for the Set's Producer (features/producer-whole-brief.clan, owner
// 2026-12-30). The Brief node keeps them as links by hash (BriefNode.pictures), never bytes. When one is to go and its
// bytes are not in this browser, they are read from Napkin with the person's own session: the brief's attached files
// (GET /materials) are listed, the one with that sha256 is fetched, its bytes are hashed and checked, and kept here
// (putBlobAs), so it goes up like any ref (jobs/assets.ts assetRef). Only for the brief linked to this set; Napkin's
// host already leaves out what a person marked Internal only, and opens the brief in the person's own workspace.

import type { BriefNode, BriefPicture, Link, ProductionDocument, RefRole } from '../contracts/types'
import { updateDoc } from '../doc/store'
import type { DocumentStore } from '../doc/types'
import { newId } from '../lib/ulid'
import { keyNamed } from '../model/selectors'
import { addRefIn } from '../stages/imageEditor/layerRefs'
import type { BriefSource, OsMaterials } from '../brief/os'
import { documentPath, type UpstreamPaths } from '../brief/openPath'
import { getBlob, putBlobAs } from '../lib/blobs'
import { sha256Of } from '../lib/hash'
import { briefPictureId, briefPictureRole } from './refs'

/** Why a brief picture did not go on the last ask, by its send-list id: the send list says so, and the rest went. */
const trouble = new Map<string, string>()
export const notSentWhy = (id: string): string | undefined => trouble.get(id)

export class BriefPictureError extends Error {}

export interface BriefPictureDeps {
  os?: BriefSource
  paths?: UpstreamPaths | null
  /** The bytes in this browser (lib/blobs getBlob); a test gives its own. */
  blob?(sha: string): Promise<Blob | undefined>
  keep?(sha: string, blob: Blob): Promise<void>
}

/** One ask's reads of the brief's file lists: each brief's list is read once, however many of its pictures go. */
export type MaterialsMemo = Map<string, Promise<OsMaterials>>

/** Make sure this brief picture's bytes are in this browser, checked against its hash. Throws a BriefPictureError that
 *  says why in a person's words when they cannot be had. */
export async function ensureBriefPicture(node: BriefNode, pic: BriefPicture, deps: BriefPictureDeps, memo: MaterialsMemo = new Map()): Promise<void> {
  const id = briefPictureId(node.id, pic.sha256)
  try {
    if (await (deps.blob ?? getBlob)(pic.sha256)) { trouble.delete(id); return }
    const os = deps.os
    const where = documentPath(node, deps.paths)
    if (!os?.materials || !os.materialFile || !where) throw new BriefPictureError('Napkin could not be reached, so the picture could not be read from the brief.')
    let list = memo.get(where)
    if (!list) { list = os.materials(where); memo.set(where, list) }
    const m = (await list).materials.find((x) => x.sha256 === pic.sha256)
    if (!m) throw new BriefPictureError('It is no longer in the brief: the brief has changed since it was linked. Take the newer brief.')
    const blob = await os.materialFile(where, m.id)
    if ((await sha256Of(blob)) !== pic.sha256) throw new BriefPictureError('The picture in Napkin is not the one the brief named: the brief has changed since it was linked. Take the newer brief.')
    await (deps.keep ?? putBlobAs)(pic.sha256, blob.type ? blob : new Blob([blob], { type: pic.media_type }))
    trouble.delete(id)
  } catch (e) {
    const why = e instanceof BriefPictureError ? e.message : 'It could not be read from Napkin. Try again.'
    trouble.set(id, why)
    throw e instanceof BriefPictureError ? e : new BriefPictureError(why)
  }
}

/** A name for the kept picture: its caption's (or label's) first words as a key (2 to 24 lower-case letters or digits),
 *  one not taken; else "briefpic". */
export function keepKey(d: ProductionDocument, pic: BriefPicture): string {
  const words = (pic.caption ?? pic.label.replace(/\.[a-z0-9]+$/i, '')).toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean)
  let base = words.join('').replace(/^[0-9]+/, '').slice(0, 20)
  if (base.length < 2) base = 'briefpic'
  for (let n = 1; n < 100; n++) {
    const key = n === 1 ? base : `${base}${n}`
    if (!keyNamed(d, key)) return key
  }
  return `briefpic${Date.now() % 10000}`
}

/** Keep a brief picture as a project reference, linked to this set under its role (the design: "a person can keep one
 *  as a project reference to put it under the plan or give it another role"). Its bytes are read and checked first;
 *  then the reference and its link are one undo step, the person's. From then on it goes as the set's own picture, once. */
export async function keepBriefPicture(store: DocumentStore, setId: string, node: BriefNode, pic: BriefPicture, deps: BriefPictureDeps): Promise<string> {
  await ensureBriefPicture(node, pic, deps)
  const role: RefRole = briefPictureRole(pic.role)
  let refId = ''
  const name = (pic.caption ?? pic.label).slice(0, 60)
  await updateDoc(store, (d) => {
    if (!d.sets?.[setId]) throw new Error('This set is gone.')
    const r = addRefIn(d, { key: keepKey(d, pic), variant: 'brief', role, asset: pic.sha256 })
    refId = r.id
    const id = newId('link')
    d.links[id] = { id, v: 1, field_v: {}, from: { kind: 'ref', id: r.id }, to: { kind: 'set', id: setId }, role } as Link
  }, `keep the brief's picture ${name} as a reference`)
  return refId
}

/** Forget every reason (tests). */
export const clearBriefPictureTrouble = () => trouble.clear()
