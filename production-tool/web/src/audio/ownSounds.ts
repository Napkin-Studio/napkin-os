// The audio files a film or a radio ad was given (features/audio-inputs.clan): a sound to put in it, a recording to read, one
// to make it like. A person's own sound plays as it is and is never made again: Claude places it in the sound plan by what
// the person said of it, or the person puts it in here.

import type { AudioCue, AudioOwner, Id, ProductionDocument, SoundBriefFile } from '../contracts/types'
import { cutTurns, shapeOnly } from '../doc/heard'
import { scriptOfRadio, scriptOfStoryboard, storyboardOfVideo } from '../model/selectors'
import type { NewCue } from './cues'
import { cuesOf } from './kit'

/** The most a sound plan takes, and what it reads of each (relay-api SoundBrief.files). */
const FILES_MAX = 8
const HEARD_MAX = 4000
/** A person's sound this long or longer is a bed (music); shorter, one sound. */
const BED_S = 8

/** The files linked into an ad and what it is made from, each once: its own links first. */
export function filesOf(d: ProductionDocument, owner: AudioOwner): SoundBriefFile[] {
  const sb = owner.kind === 'video' ? storyboardOfVideo(d, owner.id) : undefined
  const script = owner.kind === 'video' ? (sb ? scriptOfStoryboard(d, sb.id) : undefined) : scriptOfRadio(d, owner.id)
  const out = new Map<Id, SoundBriefFile>()
  for (const at of [owner.id, sb?.id, script?.id]) {
    if (!at) continue
    for (const l of Object.values(d.links ?? {}).filter((x) => x.to.id === at && x.from.kind === 'media').sort((a, b) => (a.id < b.id ? -1 : 1))) {
      const m = d.media?.[l.from.id]
      const use = l.role === 'track' || l.role === 'input' || l.role === 'like' ? l.role : undefined
      // A track with nothing said of it already plays under the ad.
      if (!m || m.kind !== 'audio' || !use || out.has(m.id) || (use === 'track' && !l.about)) continue
      const about = use === 'track' ? l.about : use === 'input' ? m.words?.text?.trim() : undefined
      const heard = m.heard && use !== 'track' ? cutTurns(use === 'like' ? shapeOnly(m.heard.sheet) : m.heard.sheet, HEARD_MAX) : ''
      out.set(m.id, { id: m.id, use, name: m.file_name, lengthS: m.duration_s, ...(about ? { about } : {}), ...(heard ? { heard } : {}) })
    }
  }
  return [...out.values()].sort((a, b) => Number(b.use === 'track') - Number(a.use === 'track')).slice(0, FILES_MAX)
}

/** The person's own sounds for an ad, and whether each is in it. */
export const ownSounds = (d: ProductionDocument, owner: AudioOwner): (SoundBriefFile & { placed: boolean })[] => {
  const used = new Set(cuesOf(d as { audio_cues?: Record<string, AudioCue> }, owner).map((c) => c.media_id))
  return filesOf(d, owner).filter((f) => f.use === 'track').map((f) => ({ ...f, placed: used.has(f.id) }))
}

/** A person's own sound as a sound of the ad: the file as it is. */
export const cueOfFile = (f: Pick<SoundBriefFile, 'id' | 'name' | 'lengthS' | 'about'>): NewCue => ({ kind: f.lengthS >= BED_S ? 'music' : 'sfx', text: f.about ?? f.name, mediaId: f.id })
