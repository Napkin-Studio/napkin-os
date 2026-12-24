// The other views of a key, made from its front (the canvas's Make the other views; features/pt-producer.clan): what
// each view job sends, from the document alone, so the canvas and the Producer's run build it the same way and the run
// needs no canvas to say what it makes.

import type { Aspect, JobInput, JobInputRef, Key, ProductionDocument, View } from '../contracts/types'
import { refByName } from '../lib/names'
import { keyNamed, refsList } from '../model/selectors'
import type { Relay } from '../relay'
import { assetRef } from './assets'
import { namedInput } from './select'

/** What every view of a key is made from: its front's picture and shape, and the key's other named pictures (up to 3,
 *  KEY_EXTRAS). `fallback`: the front's shape when the document has no size for its picture (the canvas measures it). */
export async function viewInputs(relay: Relay, doc: ProductionDocument, key: Key, fallback: Aspect = { w: 4, h: 5 }) {
  const front = refByName(doc, `${key}_front`)
  if (!front) throw new Error(`Set an image as ${key}'s front first.`)
  if (!front.asset) throw new Error(`${key}'s front has no picture.`)
  const image = await assetRef(relay, front.asset)
  // Other variants of the key keep the identity (up to 3, KEY_EXTRAS in lib/names.ts).
  const refs: JobInputRef[] = []
  for (const r of refsList(doc).filter((x) => x.key === key && x.id !== front.id && x.asset).slice(0, 3)) refs.push(await namedInput(relay, doc, r))
  // The views keep the front's exact shape, so they line up with it (frame-aspect).
  const known = doc.assets[front.asset]
  const aspect: Aspect = known?.w && known?.h ? { w: known.w, h: known.h } : fallback
  // Who or what the views are of (UAT round 1 IMG-11): a character's front goes as a person, and the words say who.
  const subject: JobInput['subject'] = { role: keyNamed(doc, key)?.role ?? front.role, name: key, ...(front.label?.trim() ? { label: front.label.trim().slice(0, 120) } : {}) }
  return { front, image, refs, aspect, subject, parents: front.node ? [front.node] : [] }
}

/** One view job's input. `text`: words for this view only (a picture made again with the check's words). */
export function viewInput(v: Awaited<ReturnType<typeof viewInputs>>, view: View, text?: string): JobInput {
  return { view, image: v.image, subject: v.subject, ...(v.refs.length ? { refs: v.refs } : {}), aspect: v.aspect, ...(text?.trim() ? { text: text.trim().slice(0, 1000) } : {}) }
}
