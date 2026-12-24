// The Producer's help with an ad's sound, as a person sees it (features/audio-studio.clan): Plan the sound, Try other
// readings, Review the sound. A plan is a list to accept from; a reading is made only when it is picked; a review points at
// sounds and changes nothing. The Film's Sound tab and a radio ad use the same three.

import { useId, useState } from 'react'
import { useDoc, useServices, useUi } from '../app/context'
import type { AudioOwner, Id, SoundBrief } from '../contracts/types'
import { cueName, KIND_WORD, setPerformed, takesOfCue } from './cues'
import { JobLine } from './CueInspector'
import { acceptPlan, planFound, planJobId, readingsFound, readingsJobId, reviewFound, reviewJobId, sendPlan, sendReadings, sendReview, takeReading, type PlanItem } from './help'
import type { MixFound } from './lastMix'
import { cueJobId } from './send'
import { useJobNow, useRun, useSoundDeps } from './useSound'
import './audio.css'

function usePutAway() {
  const { ui } = useServices()
  return (jobId: string) => ui.update((u) => { if (u.jobs[jobId]) u.jobs[jobId].putAway = true }, 'put the answer away')
}

/** Plan the sound: `brief` gives the ad as it is now. `onAdded`: the new sounds, first one first. */
export function SoundPlanner({ owner, brief, disabledWhy, onAdded }: { owner: AudioOwner; brief: (note?: string) => SoundBrief; disabledWhy?: string; onAdded?: (ids: Id[]) => void }) {
  const { doc: store } = useServices()
  const doc = useDoc()
  const ui = useUi()
  const deps = useSoundDeps()
  const putAway = usePutAway()
  const { run, busy, error } = useRun()
  const [note, setNote] = useState('')
  const noteId = useId()
  const now = useJobNow((d, u) => planJobId(d, u, owner))
  const going = now.state === 'queued' || now.state === 'working'
  const found = planFound(doc, ui, owner)
  // What the person unticked, for this plan: everything that can be added starts ticked.
  const [off, setOff] = useState<{ jobId: string; ids: string[] }>({ jobId: '', ids: [] })
  const skipped = off.jobId === found?.jobId ? off.ids : []
  const can = (x: PlanItem) => !x.added && !!(x.add || x.direct)
  const picked = found?.items.filter((x) => can(x) && !skipped.includes(x.id)) ?? []
  const left = found?.items.some(can)
  const plan = () => run(() => sendPlan(deps, ui, owner, brief(note)))
  const flip = (id: string) => found && setOff({ jobId: found.jobId, ids: skipped.includes(id) ? skipped.filter((x) => x !== id) : [...skipped, id] })
  return (
    <section className="au-help" aria-label="Plan the sound">
      <header className="au-head"><b>Plan the sound</b>{found && !going && <button type="button" className="btn xs ghost" onClick={() => putAway(found.jobId)}>Put away</button>}</header>
      {!found && !going && <p className="rm-note">Get suggested voices, sounds, silences and music for this ad. You choose what goes in.</p>}
      {!going && (
        <div className="au-ask">
          <label htmlFor={noteId} className="rm-fieldlabel">What you want, if you know</label>
          <input id={noteId} className="rm-input" value={note} maxLength={1000} disabled={!!disabledWhy} placeholder="Quiet, almost no music" onChange={(e) => setNote(e.target.value)} />
          <button type="button" className="btn sm" disabled={!!disabledWhy || busy} title={disabledWhy} onClick={plan}>{found ? 'Plan it again' : 'Plan the sound'}</button>
        </div>
      )}
      <JobLine now={now} making="Planning the sound…" onAgain={plan} />
      {found && !going && <>
        {!found.current && <p className="au-todo warn" role="status">The lines changed since this plan.</p>}
        {(['Voices', 'Sounds', 'Silences', 'Music'] as const).map((g) => {
          const items = found.items.filter((x) => x.group === g)
          return items.length > 0 && (
            <fieldset key={g} className="au-plan"><legend className="rm-kicker pt-mono">{g}</legend>
              {items.map((x) => <Item key={x.id} x={x} on={can(x) && !skipped.includes(x.id)} can={can(x)} disabled={!!disabledWhy || busy} onFlip={() => flip(x.id)} />)}
            </fieldset>
          )
        })}
        {left ? <>
          <button type="button" className="btn sm primary" disabled={!!disabledWhy || busy || !picked.length} onClick={() => run(async () => { const ids = await acceptPlan(store, ui, owner, found.jobId, new Set(picked.map((x) => x.id))); onAdded?.(ids) })}>Add {picked.length} to the ad</button>
          <p className="rm-note">Adding makes nothing yet. You make each sound after.</p>
        </> : <p className="rm-note" role="status">All of it is in the ad.</p>}
      </>}
      {error && <div role="alert" className="rm-error">{error}</div>}
    </section>
  )
}

function Item({ x, on, can, disabled, onFlip }: { x: PlanItem; on: boolean; can: boolean; disabled: boolean; onFlip: () => void }) {
  const words = <span><b>{x.title}</b>{x.where && <small>{x.where}</small>}{x.why && <small>{x.why}</small>}</span>
  if (!can) return <div className="au-item">{x.added ? <span className="rm-pill ok">Added</span> : <span className="au-tip" aria-hidden="true">·</span>}{words}</div>
  return <label className="au-item"><input type="checkbox" checked={on} disabled={disabled} onChange={onFlip} />{words}</label>
}

/** Try other readings, in a line's panel: up to three directions. A read is made only of the one picked. */
export function Readings({ cueId, lengthS, disabled, scene }: { cueId: Id; lengthS?: number; disabled?: boolean; scene?: string }) {
  const { doc: store } = useServices()
  const doc = useDoc()
  const ui = useUi()
  const deps = useSoundDeps()
  const { run, busy, error } = useRun()
  const now = useJobNow((d, u) => readingsJobId(d, u, cueId))
  const making = useJobNow((d, u) => cueJobId(d, u, cueId))
  const cue = doc.audio_cues?.[cueId]
  if (!cue || cue.kind !== 'line') return null
  const going = now.state === 'queued' || now.state === 'working'
  const found = readingsFound(doc, ui, cueId)
  const send = () => run(() => sendReadings(deps, ui, cueId, scene))
  const takes = takesOfCue(doc, cueId)
  const wait = disabled || busy || making.state === 'queued' || making.state === 'working'
  return (
    <div className="au-readings">
      {cue.performed && <p className="rm-note">Said as: {cue.performed} <button type="button" className="btn link" disabled={disabled} onClick={() => run(() => setPerformed(store, cueId, ''))}>Clear</button></p>}
      {!going && <button type="button" className="btn sm" disabled={disabled || busy || !cue.text.trim()} title={cue.text.trim() ? 'Up to three other ways to say it' : 'Write the line first'} onClick={send}>{found ? 'Try others' : 'Try other readings'}</button>}
      <JobLine now={now} making="Finding other ways to say it…" onAgain={send} />
      {found && !going && (
        <ul className="au-options" aria-label="Other readings">
          {found.readings.map((r) => {
            const used = takes.some((t) => t.id === cue.pick && t.performed === r.performed)
            const have = takes.some((t) => t.performed === r.performed)
            return (
              <li key={r.performed} className={used ? 'on' : ''}>
                <span><b>{r.label}</b><q>{r.performed}</q>{r.why && <small>{r.why}</small>}</span>
                {used ? <span className="rm-pill ok">Picked</span>
                  : <button type="button" className="btn xs" disabled={wait || !cue.voice_id} title={cue.voice_id ? undefined : 'Pick a voice first'} aria-label={`${have ? 'Use' : 'Make'} the reading ${r.label}`} onClick={() => run(() => takeReading(deps, ui, cueId, r.performed, lengthS))}>{have ? 'Use it' : 'Make this one'}</button>}
              </li>
            )
          })}
        </ul>
      )}
      {error && <div role="alert" className="rm-error">{error}</div>}
    </div>
  )
}

/** Review the sound: up to five things to change, each a way to its sound. It changes nothing by itself. */
export function SoundReview({ owner, brief, found: checked, disabledWhy, onPick }: { owner: AudioOwner; brief: () => SoundBrief; found: MixFound | undefined; disabledWhy?: string; onPick: (cueId: Id) => void }) {
  const doc = useDoc()
  const ui = useUi()
  const deps = useSoundDeps()
  const putAway = usePutAway()
  const { run, busy, error } = useRun()
  const now = useJobNow((d, u) => reviewJobId(d, u, owner))
  const going = now.state === 'queued' || now.state === 'working'
  const found = reviewFound(doc, ui, owner)
  const why = disabledWhy ?? (checked?.current ? undefined : 'Check the sound first')
  const send = () => run(() => sendReview(deps, ui, owner, brief(), checked))
  return (
    <section className="au-help" aria-label="Review the sound">
      <header className="au-head"><b>Review</b>
        <button type="button" className="btn sm" disabled={!!why || busy || going} title={why} onClick={send}>{going ? 'Reviewing…' : found ? 'Review again' : 'Review the sound'}</button>
      </header>
      {!found && !going && <p className="rm-note">{why ? `${why}. The review reads what the check measured.` : 'Up to five things to change, from the words and the check. It does not listen, and it changes nothing.'}</p>}
      <JobLine now={now} making="Reading the words and the check…" onAgain={why ? undefined : send} />
      {found && !going && <>
        {!found.current && <p className="rm-note" role="status">The sound changed since this review.</p>}
        {found.verdict && <p className="au-verdictline">{found.verdict}</p>}
        {found.fixes.length > 0 ? (
          <ol className="au-options">
            {found.fixes.map((f, i) => {
              const cue = doc.audio_cues![f.cueId]
              return <li key={i}><span><small>{KIND_WORD[cue.kind]} {cueName(cue)}</small><b>{f.fix}</b>{f.why && <small>{f.why}</small>}</span><button type="button" className="btn xs" aria-label={`Show ${KIND_WORD[cue.kind].toLowerCase()} ${cueName(cue)}`} onClick={() => onPick(f.cueId)}>Show</button></li>
            })}
          </ol>
        ) : <p className="rm-note">Nothing to change.</p>}
        <button type="button" className="btn xs ghost au-away" onClick={() => putAway(found.jobId)}>Put away</button>
      </>}
      {error && <div role="alert" className="rm-error">{error}</div>}
    </section>
  )
}
