// What a person changes in a radio ad (features/audio-studio.clan): each is one decision and one undo step.

import { newUlidId, radioFromScript, rankBetween, type Patch } from '../../../clan-store/src'
import { cueName, MIN_CUE_S } from '../audio/cues'
import type { Id, ProductionDocument } from '../contracts/types'
import { updateDoc } from '../doc/store'
import type { DocumentStore } from '../doc/types'
import { scriptOfRadio } from '../model/selectors'
import { radioCues, speakers } from './radio'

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

/** Its booked length: 10 to 120 seconds. */
export const setRadioLength = (store: DocumentStore, id: Id, s: number) =>
  updateDoc(store, (d) => { const r = d.radios?.[id]; if (r) r.length_s = Math.min(120, Math.max(10, Math.round(s))) }, `set radios[${id}] to ${Math.round(s)} seconds`)

/** Move a sound one place earlier or later in the ad. */
export function moveInOrder(store: DocumentStore, radioId: Id, cueId: Id, by: -1 | 1): Promise<unknown> {
  const cues = radioCues(store.get(), radioId)
  const i = cues.findIndex((c) => c.id === cueId)
  const j = i + by
  if (i < 0 || j < 0 || j >= cues.length) return Promise.resolve()
  const order = by < 0 ? rankBetween(cues[j - 1]?.order_key ?? null, cues[j].order_key) : rankBetween(cues[j].order_key, cues[j + 1]?.order_key ?? null)
  return updateDoc(store, (d) => { const c = d.audio_cues?.[cueId]; if (c) c.order_key = order }, `move ${cueName(cues[i])} ${by < 0 ? 'earlier' : 'later'}`)
}

/** Whether what follows plays over it, or waits for it. */
export function setUnder(store: DocumentStore, cueId: Id, on: boolean): Promise<unknown> {
  const cue = store.get().audio_cues?.[cueId]
  if (!cue) return Promise.resolve()
  return updateDoc(store, (d) => {
    const c = d.audio_cues?.[cueId]
    if (!c) return
    if (on) c.under = true
    else delete c.under
  }, `play ${cueName(cue)} ${on ? 'under' : 'before'} the next sound`)
}

/** How long a pause waits, or a sound plays. Undefined: as long as it is. */
export function setSeconds(store: DocumentStore, cueId: Id, s: number | undefined): Promise<unknown> {
  const cue = store.get().audio_cues?.[cueId]
  if (!cue || cue.kind === 'line') return Promise.resolve()
  return updateDoc(store, (d) => {
    const c = d.audio_cues?.[cueId]
    if (!c) return
    if (s === undefined || !Number.isFinite(s)) delete c.length_s
    else c.length_s = Math.min(120, Math.max(MIN_CUE_S, Math.round(s * 10) / 10))
  }, `set how long ${cueName(cue)} is`)
}

/** Give everyone's lines in one ad said by `who` the same voice: one step. */
export function castVoice(store: DocumentStore, radioId: Id, who: string, voiceId: Id): Promise<unknown> {
  const mine = speakers(store.get(), radioId).find((s) => s.who === who)
  const voice = store.get().voices?.[voiceId]
  if (!mine || !voice) return Promise.resolve()
  const ids = new Set(mine.cues.filter((c) => !c.locked).map((c) => c.id))
  return updateDoc(store, (d) => { for (const id of ids) { const c = d.audio_cues?.[id]; if (c) c.voice_id = voiceId } }, `${who || 'the voice-over'} is read by ${voice.name}`)
}

/** What the script would change in the ad now: [] when they say the same. */
export function scriptChanges(d: ProductionDocument, radioId: Id): Patch[] {
  const script = scriptOfRadio(d, radioId)
  return script ? radioFromScript(d, script.id, radioId, { newId: newUlidId }) : []
}

/** Bring the script's words into the ad: one step. What did not change keeps its takes. */
export function readScript(store: DocumentStore, radioId: Id): Promise<unknown> {
  const patches = scriptChanges(store.get(), radioId)
  return patches.length ? updateDoc(store, (d) => putPatches(d, patches), `bring the script into radios[${radioId}]`) : Promise.resolve()
}
