// "Your sounds" (features/audio-inputs.clan): the files the person chose to put in this ad, what they said of each, and
// whether it is in yet. The sound plan places them; Add it here puts one in by hand.

import type { AudioOwner } from '../contracts/types'
import { useDoc } from '../app/context'
import type { NewCue } from './cues'
import { cueOfFile, ownSounds } from './ownSounds'

export function OwnSounds({ owner, where, busy, onAdd }: { owner: AudioOwner; /** Where Add puts it, for its title. */ where: string; busy: boolean; onAdd: (cue: NewCue) => void }) {
  const mine = ownSounds(useDoc(), owner)
  if (!mine.length) return null
  return (
    <section className="au-own" aria-label="Your sounds">
      <header className="au-head"><b>Your sounds</b></header>
      <p className="rm-note">They play as they are. Plan the sound to have them placed where you said, or add them here.</p>
      <ul className="au-options">
        {mine.map((f) => (
          <li key={f.id}>
            <span><b>{f.name}</b>{f.about && <small>{f.about}</small>}</span>
            {f.placed ? <span className="rm-pill ok">In the ad</span> : <button type="button" className="btn xs" disabled={busy} title={where} aria-label={`Add ${f.name} here`} onClick={() => onAdd(cueOfFile(f))}>Add it here</button>}
          </li>
        ))}
      </ul>
    </section>
  )
}
