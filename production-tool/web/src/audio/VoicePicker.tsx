// Who says a line (features/audio-studio.clan): the project's voices, and Find a voice for more. A voice picked from the
// list joins the project under its name, so every film and radio ad in it can use it. Listing voices makes nothing.

import { useEffect, useId, useRef, useState } from 'react'
import { useDoc, useServices, useUi } from '../app/context'
import type { Id, VoiceOption, VoicesQuery } from '../contracts/types'
import { addVoice, voicesList } from './cues'
import { addFromLibrary, listHere, sendVoices } from './send'
import { useJobNow, useRun, useSoundDeps } from './useSound'
import '../rooms/rooms.css'
import './audio.css'

const words = (v: Pick<VoiceOption, 'about' | 'gender' | 'age' | 'accent'>) =>
  v.about ?? [v.gender, v.age, v.accent && `${v.accent} accent`].filter(Boolean).join(', ')

/** `value`: the voice in use. `onPick` gets the id of a voice in the project (added first when it was not there). */
export function VoicePicker({ value, onPick, disabled = false, label = 'Voice' }: { value: Id | undefined; onPick: (voiceId: Id) => void; disabled?: boolean; label?: string }) {
  const doc = useDoc()
  const mine = voicesList(doc)
  const [open, setOpen] = useState(false)
  const group = useId()
  const finding = open || !mine.length
  return (
    <fieldset className="au-voices" disabled={disabled}>
      <legend className="rm-kicker pt-mono">{label}</legend>
      {mine.map((v) => (
        <label key={v.id} className={`au-voice ${v.id === value ? 'on' : ''}`}>
          <input type="radio" name={group} checked={v.id === value} onChange={() => onPick(v.id)} />
          <span><b>{v.name}</b>{v.about && <small>{v.about}</small>}</span>
        </label>
      ))}
      {mine.length > 0 && <button type="button" className="btn sm" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Close the list' : '+ Find a voice'}</button>}
      {finding && !disabled && <VoiceFinder onAdded={(id) => { setOpen(false); onPick(id) }} />}
    </fieldset>
  )
}

const FROM: { id: 'own' | 'library'; label: string }[] = [{ id: 'own', label: 'Ready to use' }, { id: 'library', label: 'More voices' }]

/** The list to pick a new voice from. It asks once when it opens, and again on Search. */
export function VoiceFinder({ onAdded }: { onAdded: (voiceId: Id) => void }) {
  const services = useServices()
  const deps = useSoundDeps()
  const ui = useUi()
  const { run, busy, error } = useRun()
  const [from, setFrom] = useState<'own' | 'library'>('own')
  const [search, setSearch] = useState('')
  const [jobId, setJobId] = useState<string | null>(() => listHere(services.ui.get().jobs))
  const [adding, setAdding] = useState<string | null>(null)
  const now = useJobNow(() => jobId ?? undefined)
  const list = jobId ? ui.jobs[jobId]?.voices : undefined

  const ask = (f: 'own' | 'library', text: string, page?: number) => run(async () => {
    const q: VoicesQuery = { from: f, ...(text.trim() ? { search: text.trim() } : {}), ...(page ? { page } : {}) }
    setJobId(await sendVoices(deps, q))
  })
  // The list this browser already has is shown again; else it is asked for once.
  const asked = useRef(false)
  useEffect(() => {
    if (asked.current) return
    asked.current = true
    if (!jobId) ask('own', '')
  })

  const use = (v: VoiceOption) => run(async () => {
    setAdding(v.name)
    try {
      // A library voice joins the agency's own first, and is used under the id it is given there.
      const got = v.kind === 'library' ? await addFromLibrary(services, v) : v
      onAdded(await addVoice(services.doc, { name: v.name, about: words(v) || undefined, providerVoice: got.id }))
    } finally {
      setAdding(null)
    }
  })

  const waiting = now.state === 'queued' || now.state === 'working'
  return (
    <div className="au-finder">
      <div className="rm-seg sm" role="group" aria-label="Which voices">
        {FROM.map((f) => <button key={f.id} type="button" className={from === f.id ? 'on' : ''} aria-pressed={from === f.id} onClick={() => { setFrom(f.id); ask(f.id, search) }}>{f.label}</button>)}
      </div>
      <form className="rm-row" onSubmit={(e) => { e.preventDefault(); ask(from, search) }}>
        <input className="rm-input" type="search" aria-label="Search voices" placeholder="Warm, Irish, older…" value={search} onChange={(e) => setSearch(e.target.value)} />
        <button type="submit" className="btn sm" disabled={busy || waiting}>Search</button>
      </form>
      {(error || now.state === 'failed') && <div role="alert" className="rm-error">{error ?? (now.state === 'failed' ? now.why : '')} {now.state === 'failed' && now.again && <button type="button" className="btn link" onClick={() => ask(from, search)}>Try again</button>}</div>}
      {(waiting || adding) && <p className="rm-note" role="status"><span className="rm-spin sm" aria-hidden="true" /> {adding ? `Adding ${adding}…` : 'Finding voices…'}</p>}
      {!waiting && list && !list.items.length && <p className="rm-note">No voices like that. Try other words.</p>}
      <ul className="au-found">
        {!adding && list?.items.map((v) => (
          <li key={v.id}>
            <span><b>{v.name}</b><small>{words(v)}</small></span>
            {v.previewUrl && <audio controls preload="none" src={v.previewUrl} aria-label={`Hear ${v.name}`} />}
            <button type="button" className="btn sm" disabled={busy} aria-label={`Use ${v.name}`} onClick={() => use(v)}>Use</button>
          </li>
        ))}
      </ul>
      {!adding && !waiting && list?.more && <button type="button" className="btn sm" onClick={() => ask(from, search, (ui.jobs[jobId!]?.request?.input.voices?.page ?? 1) + 1)}>Next voices</button>}
    </div>
  )
}
