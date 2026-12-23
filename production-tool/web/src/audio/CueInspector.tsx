// One sound of a film or a radio ad (features/audio-studio.clan), in the panel beside its timeline: its words, how a line
// is said and by whom, its takes to play and pick, Make and Make again, its level, fades and mute. Every control writes one
// undo step when it is let go; only Make, Make again and Check the words send anything.

import { useId, useRef, useState } from 'react'
import { useDoc, useServices, useUi } from '../app/context'
import { PlayButton } from '../canvas/nodes/mediaCards'
import { usePlayer } from '../canvas/nodes/usePlayer'
import type { AudioCue, AudioTake, Id } from '../contracts/types'
import { deleteFrom, removeCue } from '../doc/remove'
import { useAssetUrl } from '../rooms/media'
import { LevelSlider } from '../rooms/TrackParts'
import { secWords } from '../rooms/tracks'
import { cueName, KIND_WORD, moveCue, pickTake, setFades, setLevel, setLocked, setMuted, setNote, setVoice, setWords, takesOfCue, trimCue, uploadTake } from './cues'
import { outstanding } from './kit'
import { cueJobId, listenJobId, sendCue, sendListen } from './send'
import { useJobNow, useRun, useSoundDeps, type JobNow } from './useSound'
import { Readings } from './SoundHelp'
import { VoicePicker } from './VoicePicker'
import { checkWords, LONG_NOTE, longNote, READ_OUT, readDirection, TODO } from './words'
import '../rooms/rooms.css'
import './audio.css'

export const AUDIO_FILES = '.mp3,.wav,.m4a,audio/mpeg,audio/wav,audio/mp4'

/** Text that writes when it is left (Enter in one line, Ctrl+Enter in a box, Escape puts it back). */
function Words({ value, onSet, label, rows, max, placeholder, disabled, hint }: { hint?: (now: string) => string | undefined; value: string; onSet: (v: string) => void; label: string; rows?: number; max: number; placeholder?: string; disabled?: boolean }) {
  const [text, setText] = useState<string | null>(null)
  const id = useId()
  const commit = () => { if (text !== null && text.trim() !== value.trim()) onSet(text); setText(null) }
  const tip = hint?.(text ?? value)
  const props = {
    id, 'aria-describedby': tip ? `${id}-tip` : undefined, value: text ?? value, placeholder, disabled, maxLength: max,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setText(e.target.value),
    onBlur: commit,
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === 'Escape' && text !== null) { e.stopPropagation(); setText(null) }
      if (e.key === 'Enter' && (!rows || e.metaKey || e.ctrlKey)) { e.preventDefault(); commit() }
    },
  }
  return <div className="rm-fieldlabel"><label htmlFor={id}>{label}</label>{rows ? <textarea {...props} className="rm-textarea" rows={rows} /> : <input {...props} className="rm-input" />}{tip && <p id={`${id}-tip`} className="rm-note" role="status">{tip}</p>}</div>
}

/** Seconds, a tenth at a time, typed or stepped. */
export function Seconds({ label, value, onSet, step = 0.1, min = 0, disabled, empty }: { label: string; value: number | undefined; onSet: (s: number) => void; step?: number; min?: number; disabled?: boolean; empty?: string }) {
  const [text, setText] = useState<string | null>(null)
  const set = (v: number) => { setText(null); if (Number.isFinite(v) && Math.abs(v - (value ?? -1)) > 0.01) onSet(Math.max(min, v)) }
  return (
    <div className="rm-num">
      <span className="rm-rowname">{label}</span>
      <button type="button" className="rm-iconbtn" aria-label={`${label}: less`} disabled={disabled || (value ?? 0) <= min} onClick={() => set((value ?? 0) - step)}>−</button>
      <input className="pt-mono" inputMode="decimal" aria-label={`${label}, in seconds`} disabled={disabled} value={text ?? (value === undefined ? empty ?? '' : secWords(value))}
        onChange={(e) => setText(e.target.value)} onBlur={() => { if (text !== null) set(Number(text.replace(/\s*s$/i, '').replace(',', '.'))) }}
        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />
      <button type="button" className="rm-iconbtn" aria-label={`${label}: more`} disabled={disabled} onClick={() => set((value ?? 0) + step)}>+</button>
    </div>
  )
}

/** A job's state in one row: waiting, being made, or what went wrong. */
export function JobLine({ now, making = 'Making it…', onAgain }: { now: JobNow; making?: string; onAgain?: () => void }) {
  if (now.state === 'queued' || now.state === 'working') return <p className="rm-note au-busy" role="status" aria-live="polite"><span className="rm-spin sm" aria-hidden="true" /> {now.state === 'queued' ? 'Waiting its turn…' : making}</p>
  if (now.state === 'failed') return <div className="rm-error" role="alert">{now.why} {now.again && onAgain && <button type="button" className="btn link" onClick={onAgain}>Try again</button>}</div>
  return null
}

/**
 * `at`: where it plays in the ad, in words, for a sound with no start of its own (a radio ad's). `lengthS`: the ad's length,
 * for music made to fit it. `disabledWhy`: why nothing can be changed now. `onGone`: it was deleted. `children`: the
 * screen's own rows.
 */
export function CueInspector({ cueId, lengthS, at, disabledWhy, onGone, children }: {
  cueId: Id; lengthS?: number; at?: string; disabledWhy?: string; onGone?: () => void; children?: React.ReactNode
}) {
  const doc = useDoc()
  const cue = doc.audio_cues?.[cueId]
  return cue ? <Panel key={cueId} cue={cue} lengthS={lengthS} at={at} disabledWhy={disabledWhy} onGone={onGone}>{children}</Panel> : null
}

function Panel({ cue, lengthS, at, disabledWhy, onGone, children }: { cue: AudioCue; lengthS?: number; at?: string; disabledWhy?: string; onGone?: () => void; children?: React.ReactNode }) {
  const { doc: store } = useServices()
  const doc = useDoc()
  const ui = useUi()
  const deps = useSoundDeps()
  const { run, busy, error, clear } = useRun()
  const file = useRef<HTMLInputElement>(null)
  const id = cue.id
  const line = cue.kind === 'line'
  const pause = cue.kind === 'pause'
  const takes = takesOfCue(doc, id)
  const now = useJobNow((d, u) => cueJobId(d, u, id))
  const making = now.state === 'queued' || now.state === 'working'
  const todo = outstanding(doc, cue.owner).find((o) => o.cue_id === id)?.why
  const inUse = takes.find((t) => t.id === cue.pick)
  const readOut = !!inUse?.check && readDirection(inUse.check, inUse.performed)
  const off = !!disabledWhy || !!cue.locked
  const own = cue.media_id ? doc.media?.[cue.media_id] : undefined
  const made = takes.some((t) => t.how === 'made')
  const make = () => run(() => sendCue(deps, ui, id, lengthS))
  const ready = !!cue.text.trim() && (!line || !!cue.voice_id)
  const voice = cue.voice_id ? doc.voices?.[cue.voice_id]?.name : undefined
  return (
    <section className="au-cue" aria-label={`${KIND_WORD[cue.kind]} ${cueName(cue)}`}>
      <header className="au-head">
        <span className="rm-kicker pt-mono">{[KIND_WORD[cue.kind], cue.at_s !== undefined ? secWords(cue.at_s) : at, cue.who ?? voice].filter(Boolean).join(' · ')}</span>
        <button type="button" className={`btn xs ${cue.locked ? 'on' : ''}`} aria-pressed={!!cue.locked} disabled={!!disabledWhy} title={cue.locked ? 'Let it be changed' : 'Keep it as it is'} onClick={() => run(() => setLocked(store, id, !cue.locked))}>{cue.locked ? 'Locked' : 'Lock'}</button>
      </header>
      {disabledWhy && <p className="rm-note" role="status">{disabledWhy}</p>}
      {todo && !making && <p className={`au-todo ${todo === 'stale' || todo === 'check' ? 'warn' : ''}`} role="status">{todo === 'check' && readOut ? READ_OUT : TODO[todo].line}</p>}
      {!pause && <Words value={cue.text} label={line ? 'Words' : 'What it is'} rows={line ? 3 : 2} max={2000} disabled={off}
        placeholder={line ? 'What is said, word for word' : cue.kind === 'music' ? 'Slow piano, one hand' : 'A kettle clicks off'} onSet={(v) => run(() => setWords(store, id, v))} />}
      {line && <Words value={cue.note ?? ''} label="How to say it" max={120} disabled={off} placeholder="Slower, amused" hint={(v) => (longNote(v) ? LONG_NOTE : undefined)} onSet={(v) => run(() => setNote(store, id, v))} />}
      {line && <Readings cueId={id} lengthS={lengthS} disabled={off} />}
      {children}
      {line && <VoicePicker value={cue.voice_id} disabled={off} onPick={(v) => run(() => setVoice(store, id, v))} />}

      {!pause && (
        <div className="au-takes">
          <div className="rm-kicker pt-mono">Takes</div>
          {own && <p className="rm-note">It plays your file {own.file_name} as it is.{takes.length > 0 && ' Pick a take to play that instead.'}</p>}
          {!takes.length && !making && !own && <p className="rm-note">None yet.</p>}
          {takes.map((t, i) => <TakeRow key={t.id} take={t} n={i + 1} cue={cue} off={off} used={!own && cue.pick === t.id} onUse={() => run(() => pickTake(store, t.id))} />)}
          <JobLine now={now} onAgain={make} />
          <div className="rm-row wrap">
            {!own && <button type="button" className="btn sm primary" disabled={off || busy || making || !ready} title={ready ? undefined : line && cue.text.trim() ? 'Pick a voice first' : 'Write what it is first'} onClick={make}>
              {making ? 'Making…' : made ? 'Make again' : 'Make it'}
            </button>}
            <button type="button" className="btn sm" disabled={off || busy} onClick={() => file.current?.click()}>{own ? 'Use another file' : 'Use my own file'}</button>
            <input ref={file} type="file" accept={AUDIO_FILES} hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) run(() => uploadTake(store, id, f)) }} />
          </div>
        </div>
      )}

      <div className="au-mix">
        <div className="rm-kicker pt-mono">{pause ? 'Length' : 'Place and level'}</div>
        {cue.at_s !== undefined && <Seconds label="Starts at" value={cue.at_s} disabled={off} onSet={(s) => run(() => moveCue(store, id, s))} />}
        {!line && <Seconds label="Plays for" value={cue.length_s} empty="All of it" min={0.2} disabled={off} onSet={(s) => run(() => trimCue(store, id, { lengthS: s }))} />}
        {!pause && <>
          <div className="au-level"><span className="rm-rowname">Level</span><div className="rm-trkrange"><LevelSlider value={cue.gain_db ?? 0} label="Level" disabledWhy={off ? disabledWhy ?? 'It is locked' : undefined} onSet={(v) => run(() => setLevel(store, id, v))} /></div></div>
          <Seconds label="Fade in" value={cue.fade_in_s ?? 0} disabled={off} onSet={(s) => run(() => setFades(store, id, { inS: s }))} />
          <Seconds label="Fade out" value={cue.fade_out_s ?? 0} disabled={off} onSet={(s) => run(() => setFades(store, id, { outS: s }))} />
        </>}
        <div className="rm-row wrap">
          {!pause && <button type="button" className={`btn sm ${cue.muted ? 'on' : ''}`} aria-pressed={!!cue.muted} disabled={off} onClick={() => run(() => setMuted(store, id, !cue.muted))}>{cue.muted ? 'Muted' : 'Mute'}</button>}
          <button type="button" className="btn sm ghost" disabled={off || busy} title="Undo brings it back" onClick={() => run(() => deleteFrom(store, (d) => removeCue(d, id)).then(onGone))}>Delete</button>
        </div>
      </div>
      {error && <div role="alert" className="rm-error">{error} <button type="button" className="btn link" onClick={clear}>OK</button></div>}
    </section>
  )
}

/** One take: play it alone, use it, and for a made line, have its words checked. */
function TakeRow({ take, n, cue, used, off, onUse }: { take: AudioTake; n: number; cue: AudioCue; used: boolean; off: boolean; onUse: () => void }) {
  const ui = useUi()
  const deps = useSoundDeps()
  const player = usePlayer(useAssetUrl(take.asset))
  const { run, error } = useRun()
  const now = useJobNow((d, u) => listenJobId(d, u, take.id))
  const checking = now.state === 'queued' || now.state === 'working'
  const line = cue.kind === 'line'
  const from = take.how === 'made' ? '' : take.how === 'recorded' ? ' · recorded' : ' · your file'
  return (
    <div className={`au-take ${used ? 'on' : ''}`}>
      <PlayButton player={player} className="au-play" label={`take v${n}`} />
      <audio {...player.bind} hidden />
      <span className="au-takename pt-mono">v{n} · {secWords(take.duration_s)}{from}</span>
      {used ? <span className="rm-pill ok">In use</span> : <button type="button" className="btn xs" disabled={off} aria-label={`Use take v${n}`} onClick={onUse}>Use</button>}
      {line && (take.check
        ? <p className={`au-check ${take.check.ok ? '' : 'warn'}`}>{checkWords(take.check, take.performed)}</p>
        : used && !checking && <button type="button" className="btn link au-check" title="Listens to this take and compares it with the line" onClick={() => run(() => sendListen(deps, ui, take.id))}>Check the words</button>)}
      <JobLine now={now} making="Listening…" onAgain={() => run(() => sendListen(deps, ui, take.id))} />
      {error && <div role="alert" className="rm-error">{error}</div>}
    </div>
  )
}
