// The mix check (features/audio-studio.clan): an ad's sound mixed and measured, said in plain words. A film's comes back
// with its render, measured on the finished film; Check the sound measures the sound alone, before one. Both say when the
// sound has changed since.

import { useDoc, useUi } from '../app/context'
import type { AudioOwner, MixTarget } from '../contracts/types'
import { JobLine } from './CueInspector'
import type { SoundMix } from './kit'
import { lastMix, type MixFound } from './lastMix'
import { mixJobId, sendMix } from './send'
import { useJobNow, useRun, useSoundDeps } from './useSound'
import { reportRows } from './words'
import './audio.css'

/** `mix`: the ad's sound now (null or empty: nothing to check). `lengthS`: how long it must be. */
export function MixCheck({ owner, mix, lengthS, target, disabledWhy, children }: {
  owner: AudioOwner; mix: SoundMix | null; lengthS?: number; target: MixTarget; disabledWhy?: string; children?: (found: MixFound | undefined) => React.ReactNode
}) {
  const doc = useDoc()
  const ui = useUi()
  const deps = useSoundDeps()
  const { run, busy, error } = useRun()
  const now = useJobNow((d, u) => mixJobId(d, u, owner))
  const going = now.state === 'queued' || now.state === 'working'
  const found = lastMix(doc, ui, owner, mix, lengthS)
  const none = !mix?.layers.length
  const check = () => run(() => sendMix(deps, ui, owner, mix!, { lengthS }))
  const why = disabledWhy ?? (none ? 'Make a sound first' : undefined)
  return (
    <section className="au-mixcheck" aria-label="Checks">
      <header className="au-head"><b>Checks</b>
        <button type="button" className="btn sm" disabled={!!why || busy || going} title={why} onClick={check}>{going ? 'Checking…' : found ? 'Check again' : 'Check the sound'}</button>
      </header>
      {found && (
        <ul className={`au-rows ${found.current ? '' : 'old'}`}>
          {reportRows(found.mix.report, target, lengthS).map((r) => (
            <li key={r.name} className={r.ok ? 'ok' : 'warn'}><span>{r.name}</span><span><b className="au-verdict">{r.ok ? 'Good' : 'Look at this'}</b> {r.line}</span></li>
          ))}
        </ul>
      )}
      {found && !found.current && <p className="rm-note" role="status">The sound changed since this check.</p>}
      {!found && !going && <p className="rm-note">{none ? 'Checks show here once there is a sound.' : 'See if it is the right length and loudness, and if the voice is clear.'}</p>}
      <JobLine now={now} making="Mixing and measuring…" onAgain={none ? undefined : check} />
      {error && <div role="alert" className="rm-error">{error}</div>}
      {children?.(found)}
    </section>
  )
}
