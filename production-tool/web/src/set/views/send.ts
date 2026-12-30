// Send views to Storyboard (features/set-views.clan; ui-spec §8.4): each shot's still at its aspect, made in the
// studio (views/studio.ts, loaded by dynamic import), uploaded with relay.upload (hashed in the browser, ≤ 32 MiB) and
// kept in this browser's blob store, then written as one step (views/views.ts writeViews). The room's band ⋯, a shot's
// row and the node's selection bar all send through here. A small store says how far a send has got, for the room and
// the card.

import type { Relay } from '../../relay/types'
import type { DocumentStore } from '../../doc/types'
import { putBlobAs } from '../../lib/blobs'
import { setOf } from '../model'
import { phasesOf } from '../phases'
import { artImages, planKey, shotPhase, studioPlan } from './plan'
import { shotsOf } from './shots'
import { sendProblem, storyboardTargets, writeViews, type SendTarget, type Still } from './views'

export interface SendDeps { doc: DocumentStore; relay: Pick<Relay, 'upload'> }

/** How far a set's send has got ("Shooting Gate… 2 of 8"), or, for a few seconds after, how it ended. */
export interface Progress { words: string; done?: number; of?: number; ended?: boolean }
/** Progress in words: "Shooting Gate… 2 of 8". */
export const progressWords = (p: Progress): string => (p.of !== undefined ? `${p.words} ${p.done ?? 0} of ${p.of}` : p.words)
const progress = new Map<string, Progress>()
const subs = new Set<() => void>()
const emit = () => { for (const f of subs) f() }
export const sending = {
  subscribe(fn: () => void) { subs.add(fn); return () => { subs.delete(fn) } },
  of: (setId: string): Progress | null => progress.get(setId) ?? null,
}
const say = (setId: string, p: Progress | null) => { if (p) progress.set(setId, p); else progress.delete(setId); emit() }

/** The studio module, loaded once by dynamic import (three stays out of the main bundle). */
export const loadStudio = () => import('./studio')

export type SendResult = { ok: true; sent: number; note?: string } | { ok: false; why: string }

/**
 * Make, upload and write the views of a set's shots (all of them in shot order, or `camIds`), for `target` (a storyboard
 * or a shot; null records the views on the set alone). One undo step for the whole send.
 */
export async function sendViews(deps: SendDeps, setId: string, target: SendTarget | null, camIds?: readonly string[]): Promise<SendResult> {
  const d = deps.doc.get()
  const set = setOf(d, setId)
  if (!set) return { ok: false, why: 'That set is gone.' }
  if (target) {
    const why = sendProblem(d, setId, target)
    if (why) return { ok: false, why }
  }
  const shots = shotsOf(set).filter((s) => !camIds || camIds.includes(s.id))
  if (!shots.length) return { ok: false, why: 'Save a shot first: + Shot from this view (C).' }
  if (progress.has(setId) && !progress.get(setId)!.ended) return { ok: false, why: 'Its views are being sent.' }
  const of = shots.length
  say(setId, { done: 0, of, words: 'Building the set…' })
  const { holdStudio, releaseStudio } = await loadStudio()
  const studio = holdStudio()
  try {
    // one build for each phase the shots show (features/set-phases-more.clan), in the order they first come; the views
    // are written in shot order
    const groups = new Map<string | null, typeof shots>()
    for (const s of shots) { const k = shotPhase(set, s.cam); groups.set(k, [...(groups.get(k) ?? []), s]) }
    const made = new Map<string, Still>()
    const missed: string[] = []
    let done = 0
    for (const [phase, group] of groups) {
      const plan = studioPlan(set, phase)
      const { images, shas } = await artImages(d, plan)
      if (groups.size > 1) say(setId, { done, of, words: `Building the set${phase ? ` in ${phasesOf(set).find((p) => p.id === phase)?.name ?? phase}` : ''}…` })
      const built = await studio.prepare(plan, images, planKey(plan, shas))
      if (!built.ok) return { ok: false, why: built.why ?? 'The set could not be built.' }
      for (const s of group) {
        say(setId, { done, of, words: `Shooting ${s.name}…` })
        // roofs are on in a sent view unless the person turned them off for this shot (its camera's roof_off)
        const png = await studio.png(s.id, s.aspect, s.cam.roof_off === true)
        if (!png) { missed.push(s.name); continue }
        say(setId, { done, of, words: `Sending ${s.name}…` })
        const up = await deps.relay.upload(png.blob, 'image/png')
        await putBlobAs(up.sha256, png.blob)
        made.set(s.id, { camId: s.id, sha: up.sha256, bytes: png.blob.size, w: png.w, h: png.h })
        done++
      }
    }
    const stills = shots.map((s) => made.get(s.id)).filter((x): x is Still => !!x)
    if (!stills.length) return { ok: false, why: `No view could be made (${missed.join(', ')}): check those cameras.` }
    const note = await writeViews(deps.doc, setId, stills, target)
    const skipped = missed.length ? `Not made: ${missed.join(', ')} (check those cameras).` : ''
    return { ok: true, sent: stills.length, ...(note || skipped ? { note: [note, skipped].filter(Boolean).join(' ') } : {}) }
  } catch (e) {
    return { ok: false, why: e instanceof Error ? e.message : 'The views could not be sent.' }
  } finally {
    releaseStudio()
    say(setId, null)
  }
}

/** Send views to Storyboard from the node's selection bar: to the storyboard it goes to without asking; with none or
 *  several to pick from, the room opens on Shots, where the band's ⋯ lists them. How it ended shows on the card. */
export async function sendFromNode(deps: SendDeps, setId: string, openShots: () => void): Promise<void> {
  const d = deps.doc.get()
  const sb = defaultStoryboard(d, setId)
  if (!sb) { openShots(); return }
  const title = storyboardTargets(d, setId).find((s) => s.id === sb)?.title ?? 'the storyboard'
  const r = await sendViews(deps, setId, { kind: 'storyboard', id: sb })
  say(setId, { words: sentWords(r, `to “${title}”`), ended: true })
  setTimeout(() => { if (progress.get(setId)?.ended) say(setId, null) }, 6000)
}

/** Where Send views to Storyboard goes without asking: the one storyboard the set is linked to, else the project's only
 *  storyboard. Null: the person picks. */
export function defaultStoryboard(d: Parameters<typeof storyboardTargets>[0], setId: string): string | null {
  const all = storyboardTargets(d, setId)
  const linked = all.filter((s) => s.linked)
  if (linked.length === 1) return linked[0]!.id
  if (!linked.length && all.length === 1) return all[0]!.id
  return null
}

/** The words for a finished send. */
export function sentWords(r: SendResult, where: string): string {
  if (!r.ok) return r.why
  return `${r.sent === 1 ? 'A view' : `${r.sent} views`} sent ${where}.${r.note ? ` ${r.note}` : ''}`
}
