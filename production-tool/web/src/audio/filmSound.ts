// A film's own sound beside its picture (features/audio-studio.clan): what it plays now, what the render is sent, and the
// lines of its script no clip says. Pure; useFilmSound.ts plays it.

import type { Id, ProductionDocument, Shot } from '../contracts/types'
import { beatsOf } from '../model/selectors'
import { readCut, type Plan } from '../rooms/timelineModel'
import { lineFacts, type LineFact } from '../stages/soundFacts'
import type { NewCue } from './cues'
import { cuesOf, filmLayers, outstanding, sameWords, soundOf, spokenSeconds, type OutstandingWhy, type SoundMix } from './kit'

/** The film's sound as it is mixed, or null when nothing of its own plays: then the preview and the render are what they
 *  were before Sound. */
export function filmMix(d: ProductionDocument, videoId: Id): SoundMix | null {
  const mix = filmLayers(d, videoId)
  return mix.layers.length ? mix : null
}

/** The plan without the tracks a sound of the film already plays: the same file is never heard twice. */
export function withoutMixedTracks<P extends Plan>(plan: P, mix: SoundMix | null): P {
  const files = new Set(mix?.layers.map((l) => l.asset))
  if (!plan.tracks?.some((t) => files.has(t.sha256))) return plan
  const out = { ...plan, tracks: plan.tracks.filter((t) => !files.has(t.sha256)) }
  if (!out.tracks.length) delete (out as Plan).tracks
  return out
}

/** The words of the film's lines that are heard: made, and not muted. */
export function heardLines(d: ProductionDocument, videoId: Id): string[] {
  if (d.videos[videoId]?.mix?.buses?.voice?.muted) return []
  return cuesOf(d, { kind: 'video', id: videoId }).filter((c) => c.kind === 'line' && !c.muted && soundOf(d, c)).map((c) => c.text)
}

/** The script's lines no clip says and no sound of the film has yet, each where its shot says it, one after the other. */
export function linesToAdd(d: ProductionDocument, videoId: Id, shots: readonly Shot[]): NewCue[] {
  const have = cuesOf(d, { kind: 'video', id: videoId }).filter((c) => c.kind === 'line').map((c) => c.text)
  const cut = readCut(d, videoId)
  const startOf = new Map<Id, number>()
  let at = 0
  for (const s of shots) {
    startOf.set(s.id, cut.v1.find((c) => c.follows?.shotId === s.id)?.startS ?? at)
    at = startOf.get(s.id)! + s.duration_s
  }
  let free = 0
  return lineFacts(d, videoId, shots.map((s) => s.id)).filter((l) => !l.voiced && !have.some((t) => sameWords(l.text, t))).map((l: LineFact) => {
    const beat = beatsOf(d, l.shotId).find((b) => b.text?.trim() === l.text)
    const atS = Math.max(free, (startOf.get(l.shotId) ?? 0) + (beat?.at_s ?? 0))
    free = atS + spokenSeconds(l.text) + 0.2
    return { kind: 'line', text: l.text, atS, ...(l.who ? { who: l.who } : {}) }
  })
}

/** What the Review agent says of a film's sound before a render: what is mixed in, and what is not ready. */
export function soundChecks(d: ProductionDocument, videoId: Id, mix: SoundMix): { text: string; ok: boolean }[] {
  const n = mix.layers.length
  const left = outstanding(d, { kind: 'video', id: videoId })
  const count = (why: OutstandingWhy[]) => left.filter((o) => why.includes(o.why)).length
  const of = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`
  const out = [{ text: `${of(n, 'sound is', 'sounds are')} mixed into the film`, ok: true }]
  const stale = count(['stale'])
  const none = count(['words', 'voice', 'take', 'pick'])
  const missed = count(['check'])
  if (stale) out.push({ text: `${of(stale, 'sound was', 'sounds were')} made before the words changed`, ok: false })
  if (none) out.push({ text: `${of(none, 'sound is', 'sounds are')} not made yet and ${none === 1 ? 'is' : 'are'} left out`, ok: false })
  if (missed) out.push({ text: `${of(missed, 'line does', 'lines do')} not say every word`, ok: false })
  return out
}
