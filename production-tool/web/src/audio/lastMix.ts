// The last measured mix of an ad, and whether its sound is still what was measured (features/audio-studio.clan).

import type { AudioOwner, JobMix, MixInput, ProductionDocument } from '../contracts/types'
import type { UiState } from '../doc/ui'
import type { SoundMix } from './kit'

const shaOf = (a: MixInput['layers'][number]['asset'] | string) => (typeof a === 'string' ? a : a.sha256)
/** A mix without where its files are kept, to tell whether the sound is still what was measured. */
const print = (m: SoundMix | MixInput, lengthS: number | undefined) =>
  JSON.stringify([m.target, m.musicUnderDb, m.effectsUnderDb, m.buses ?? {}, m.layers.map((l) => [l.id, l.bus, shaOf(l.asset), l.atS, l.inS, l.outS, l.gainDb, l.fadeInS, l.fadeOutS, l.loopToS, l.speed]), lengthS === undefined ? null : Math.round(lengthS * 10)])

export interface MixFound { mix: JobMix; current: boolean; film: boolean }

/** The newest measured mix of an ad this browser has (a film's render counts), and whether the sound is still that. */
export function lastMix(d: ProductionDocument, ui: Pick<UiState, 'jobs'>, owner: AudioOwner, now: SoundMix | null, lengthS?: number): MixFound | undefined {
  const jobs = Object.values(d.jobs).filter((j) => (j.op === 'audio_mix' || j.op === 'stitch') && j.node.id === owner.id && ui.jobs[j.id]?.mix)
  const last = jobs.sort((a, b) => (a.created_at < b.created_at ? 1 : -1))[0]
  if (!last) return undefined
  const kept = ui.jobs[last.id]
  const film = last.op === 'stitch'
  const input = kept.request?.input
  // A render's length is its timeline's; the sound alone was asked for at one.
  const at = film ? undefined : input?.lengthS
  return { mix: kept.mix!, film, current: !!now && !!input?.mix && print(input.mix, at) === print(now, film ? undefined : lengthS) }
}
