// The Radio room (features/audio-studio.clan; mock Radio): the script is the edit. The ad is a list of lines, sounds, music
// and pauses in the order they are heard; clan-store's arrangeRadio lays them in time under the list. Making a sound, its
// takes, the player and the mix are the shared sound code (audio/), the same as the Film's Sound tab.

import { useCallback, useEffect, useRef, useState } from 'react'
import { useConfig, useDoc, useJobsTick, useServices, useUi } from '../app/context'
import { addCue, cueName, KIND_WORD, pickTake, setVoice, setWho, setWords, takesOfCue, voicesList } from '../audio/cues'
import { arrangeRadio, outstanding, radioLayers, soundOf, type RadioArrangement } from '../audio/kit'
import { cueJobId, mixJobId, sendCue, sendMix, type SoundDeps } from '../audio/send'
import { useMixPlayer } from '../audio/useMixPlayer'
import { reportRows, TODO } from '../audio/words'
import type { AudioCue, AudioCueKind, Id, Radio } from '../contracts/types'
import { deleteFrom, removeCue } from '../doc/remove'
import { isMoving } from '../jobs/select'
import { tc } from '../rooms/media'
import { InputsStrip } from '../stages/InputsStrip'
import { EditorBar } from '../ui/chrome/TopBars'
import { DownloadButton } from '../ui/Download'
import { JobSlot } from '../ui/JobSlot'
import { PaidButton } from '../ui/PaidButton'
import { castVoice, moveInOrder, readScript, renameRadio, scriptChanges, setRadioLength, setSeconds, setUnder } from './edits'
import { BOOKED, fitWords, mixKey, mixOf, openRadio, radioCues, speakers } from './radio'
import '../rooms/rooms.css'
import './radio.css'

/** The one way a write or a send is run here: what goes wrong is said in the room. */
type Run = (work: () => Promise<unknown>) => void

export function RadioRoom() {
  const { ui: uiStore } = useServices()
  const doc = useDoc()
  const ui = useUi()
  const { config } = useConfig()
  const back = useCallback(() => uiStore.update((u) => { u.stage = 'character' }, 'stage'), [uiStore])
  const radio = openRadio(doc, ui.openNode)
  const off = config.flags.sound !== true
  if (off || !radio) return (
    <div className="panel"><div className="empty-state">
      <b>{off ? 'Radio is off right now.' : 'No radio ad here.'}</b>
      <p>{off ? 'What is already in this project is kept.' : 'Add one on the canvas, or choose Make radio ad on a script.'}</p>
      <button type="button" className="btn" onClick={back}>‹ Back to the canvas</button>
    </div></div>
  )
  return <Room key={radio.id} radio={radio} onBack={back} />
}

function Room({ radio, onBack }: { radio: Radio; onBack: () => void }) {
  const { doc: store, relay, runner, ui: uiStore } = useServices()
  const doc = useDoc()
  const ui = useUi()
  useJobsTick()
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [picked, setPicked] = useState<Id | null>(null)
  const [said, setSaid] = useState('')
  const list = useRef<HTMLOListElement>(null)
  const run: Run = (work) => {
    setError(null)
    setBusy(true)
    work().catch((e: unknown) => setError(e instanceof Error ? e.message : 'That did not work. Try again.')).finally(() => setBusy(false))
  }

  const cues = radioCues(doc, radio.id)
  const owner = { kind: 'radio' as const, id: radio.id }
  const plan = arrangeRadio(doc, radio.id)
  const left = outstanding(doc, owner)
  const why = new Map(left.map((o) => [o.cue_id, o.why]))
  const deps: SoundDeps = { doc: store, relay, runner }
  const making = (id: Id) => isMoving(doc, cueJobId(doc, ui, id))
  // What can be made with nothing more to decide: it has its words, and a line its voice.
  const ready = left.filter((o) => (o.why === 'take' || o.why === 'stale') && !making(o.cue_id))
    .filter((o) => { const c = doc.audio_cues![o.cue_id]; return !!c.text.trim() && (c.kind !== 'line' || !!c.voice_id) })
  const changes = scriptChanges(doc, radio.id).length
  const make = (id: Id) => run(() => sendCue(deps, uiStore.get(), id, radio.length_s))
  const makeAll = () => run(async () => { for (const o of ready) await sendCue(deps, uiStore.get(), o.cue_id, radio.length_s) })

  const add = (kind: AudioCueKind) => run(async () => {
    const after = picked && cues.some((c) => c.id === picked) ? picked : undefined
    const id = await addCue(store, owner, { kind, ...(after ? { after } : {}), ...(kind === 'pause' ? { lengthS: 0.6 } : {}), ...(kind === 'music' || kind === 'ambience' ? { under: true } : {}) })
    setPicked(id)
    setSaid(`${KIND_WORD[kind]} added`)
    focusRow(id)
  })
  /** Put the keyboard in a sound's words once it is drawn. */
  const focusRow = (id: Id) => requestAnimationFrame(() => {
    const row = list.current?.querySelector<HTMLElement>(`[data-cue="${id}"]`)
    ;(row?.querySelector<HTMLElement>('textarea, input[type="number"]') ?? row?.querySelector<HTMLElement>('button'))?.focus()
  })
  const move = (id: Id, by: -1 | 1) => run(async () => {
    const at = document.activeElement as HTMLElement | null
    await moveInOrder(store, radio.id, id, by)
    const now = radioCues(store.get(), radio.id).findIndex((c) => c.id === id) + 1
    setSaid(`Moved to ${now} of ${cues.length}`)
    // Its row moved in the page, which drops the keyboard's place.
    requestAnimationFrame(() => { if (at?.isConnected && document.activeElement !== at) at.focus() })
  })
  const remove = (c: AudioCue) => run(async () => {
    const i = cues.findIndex((x) => x.id === c.id)
    const job = cueJobId(doc, ui, c.id)
    if (job && isMoving(doc, job)) await runner.cancel(job)
    await deleteFrom(store, (d) => removeCue(d, c.id))
    setSaid(`${KIND_WORD[c.kind]} removed. Undo brings it back.`)
    const next = cues[i + 1] ?? cues[i - 1]
    setPicked(next?.id ?? null)
    if (next) focusRow(next.id)
  })

  return (
    <div className="editor rooms radio-room">
      <EditorBar back="Canvas" onBack={onBack} icon="radio" title="Radio" undo
        afterView={<span className="rm-meta pt-mono">{radio.length_s} s radio ad</span>}
        right={<span className={`rm-pill ${left.length ? 'warn' : cues.length ? 'ok' : ''}`} role="status">{!cues.length ? 'Nothing in it yet' : left.length ? `${left.length} left to do` : 'Every sound is ready'}</span>}
        primary={ready.length > 0
          ? <PaidButton className="btn primary rm-primary" label={ready.length === 1 ? 'Make 1 sound' : `Make ${ready.length} sounds`} busy={busy} yes="Make"
              what={ready.length === 1 ? `This makes ${cueName(doc.audio_cues![ready[0].cue_id])}, one take.` : `This makes ${ready.length} sounds, one take each.`} onYes={makeAll} />
          : undefined} />
      <div className="rr-body">
        <aside className="rr-side" aria-label="About this ad">
          <label className="rr-field"><span>Name</span>
            <Text className="rr-input" label="Radio ad name" value={radio.title} max={200} onSave={(t) => { if (t) run(() => renameRadio(store, radio.id, t)) }} /></label>
          <div className="rr-field" role="group" aria-labelledby="rr-booked"><span id="rr-booked">Booked length</span>
            <div className="rr-chips">
              {[...new Set([...BOOKED, radio.length_s])].sort((a, b) => a - b).map((s) => (
                <button key={s} type="button" className="rr-chip" aria-pressed={s === radio.length_s} aria-label={`${s} seconds`} onClick={() => { if (s !== radio.length_s) run(() => setRadioLength(store, radio.id, s)) }}>{s}</button>
              ))}
            </div>
          </div>
          <div className="rr-field"><span>Linked on the canvas</span><InputsStrip nodeId={radio.id} /></div>
          <Voices radio={radio} run={run} />
        </aside>

        <main className="rr-main">
          {error && <div className="rm-error" role="alert">{error}</div>}
          {changes > 0 && cues.length > 0 && (
            <div className="rm-banner info rr-script" role="status">
              <span>The script and this ad say different things.</span>
              <button type="button" className="btn" disabled={busy} onClick={() => run(() => readScript(store, radio.id))}>Use the script’s words</button>
            </div>
          )}
          <h2 className="rr-h">The script is the edit</h2>
          <p className="rm-note" id="rr-help">Change a line and only that line is made again. Alt and the up or down arrow moves a sound.</p>
          {!cues.length ? (
            <div className="empty-state rr-empty">
              <b>Nothing in this ad yet.</b>
              <p>{changes ? 'Its script is linked. Bring in its lines, or write your own.' : 'Link a script on the canvas, or add the first line here.'}</p>
              {changes > 0 && <button type="button" className="btn primary" disabled={busy} onClick={() => run(() => readScript(store, radio.id))}>Bring in the script</button>}
            </div>
          ) : (
            <ol className="rr-list" ref={list} aria-label="The ad, in the order it is heard" aria-describedby="rr-help">
              {cues.map((c, i) => (
                <Row key={c.id} cue={c} n={i + 1} of={cues.length} placed={plan.items.find((p) => p.cue_id === c.id)} todo={why.get(c.id)} on={picked === c.id} busy={busy} making={making(c.id)}
                  jobId={cueJobId(doc, ui, c.id)} run={run} onPick={() => setPicked(c.id)} onMove={(by) => move(c.id, by)} onRemove={() => remove(c)} onMake={() => make(c.id)} />
              ))}
            </ol>
          )}
          <div className="rr-add" role="group" aria-label="Add to the ad">
            {([['line', '+ Voice line'], ['sfx', '+ Sound'], ['ambience', '+ Background'], ['music', '+ Music'], ['pause', '+ Pause']] as const).map(([k, label]) => (
              <button key={k} type="button" className="btn" disabled={busy} onClick={() => add(k)}>{label}</button>
            ))}
          </div>
        </main>
        <Mix radio={radio} left={left.length} plan={plan} run={run} busy={busy} />
      </div>
      <Timeline radio={radio} plan={plan} picked={picked} onPick={(id) => { setPicked(id); focusRow(id) }} />
      <div className="sr-only" role="status" aria-live="polite">{said}</div>
    </div>
  )
}

/** Words typed in place: kept on leaving the box or Enter, given back on Escape. One edit is one undo step. */
function Text({ value, label, className, max, area = false, readOnly = false, placeholder, onSave }: { value: string; label: string; className: string; max: number; area?: boolean; readOnly?: boolean; placeholder?: string; onSave: (t: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null)
  const drop = useRef(false)
  const props = {
    className, 'aria-label': label, maxLength: max, readOnly, placeholder, value: draft ?? value,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setDraft(e.target.value),
    onBlur: () => {
      const t = draft?.trim()
      if (!drop.current && t !== undefined && t !== value) onSave(t)
      drop.current = false
      setDraft(null)
    },
    onKeyDown: (e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); e.currentTarget.blur() }
      if (e.key === 'Escape') { e.preventDefault(); drop.current = true; e.currentTarget.blur() }
    },
  }
  return area ? <textarea rows={Math.min(5, 1 + Math.floor((draft ?? value).length / 62))} {...props} /> : <input type="text" {...props} />
}

const ASKS: Record<AudioCueKind, string> = { line: 'What is said, word for word', sfx: 'What we hear: a kettle clicks off', ambience: 'The place: a harbour before sunrise', music: 'The music: light piano, unhurried', pause: 'A beat (optional)' }

function Row({ cue, n, of, placed, todo, on, busy, making, jobId, run, onPick, onMove, onRemove, onMake }: {
  cue: AudioCue; n: number; of: number; placed?: RadioArrangement['items'][number]; todo?: keyof typeof TODO; on: boolean; busy: boolean; making: boolean; jobId?: string
  run: Run; onPick: () => void; onMove: (by: -1 | 1) => void; onRemove: () => void; onMake: () => void
}) {
  const { doc: store } = useServices()
  const doc = useDoc()
  const takes = takesOfCue(doc, cue.id)
  const voices = voicesList(doc)
  const name = `${KIND_WORD[cue.kind]} ${n}`
  const line = cue.kind === 'line'
  const locked = !!cue.locked
  const state = cue.muted ? 'Muted' : cue.kind === 'pause' ? 'A pause' : making ? 'Being made' : todo ? TODO[todo].line : cue.media_id ? 'Plays your audio file' : 'Ready'
  const can = !!cue.text.trim() && (!line || !!cue.voice_id)
  return (
    <li className={`rr-row k-${cue.kind} ${on ? 'on' : ''}`} data-cue={cue.id} aria-label={`${name} of ${of}: ${cueName(cue)}`} onFocus={onPick} onPointerDown={onPick}
      onKeyDown={(e) => {
        if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return
        e.preventDefault()
        if (!busy) onMove(e.key === 'ArrowUp' ? -1 : 1)
      }}>
      <span className="rr-kind">{KIND_WORD[cue.kind]}</span>
      <div className="rr-words">
        {line && <Text className="rr-who" label={`Who says ${name}`} placeholder="Voice-over" value={cue.who ?? ''} max={60} readOnly={locked} onSave={(t) => run(() => setWho(store, cue.id, t))} />}
        <Text area className="rr-text" label={`Words of ${name}`} placeholder={ASKS[cue.kind]} value={cue.text} max={2000} readOnly={locked} onSave={(t) => run(() => setWords(store, cue.id, t))} />
        <div className="rr-meta">
          <span className={`rr-state ${todo && !making ? 'warn' : ''}`}>{state}</span>
          {line && voices.length > 0 && (
            <select aria-label={`Voice of ${name}`} value={cue.voice_id ?? ''} disabled={locked} onChange={(e) => { const v = e.target.value; if (v) run(() => setVoice(store, cue.id, v)) }}>
              <option value="" disabled>Pick a voice</option>
              {voices.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
            </select>
          )}
          {takes.length > 0 && (
            <select aria-label={`Take of ${name}`} value={cue.media_id ? '' : cue.pick ?? ''} disabled={locked} onChange={(e) => { const t = e.target.value; if (t) run(() => pickTake(store, t)) }}>
              <option value="" disabled>{cue.media_id ? 'Your audio file' : 'Pick a take'}</option>
              {takes.map((t, i) => <option key={t.id} value={t.id}>{`Take ${i + 1} · ${t.duration_s.toFixed(1)} s`}</option>)}
            </select>
          )}
          {!line && cue.kind !== 'pause' && (
            <label className="rr-under"><input type="checkbox" checked={!!cue.under} disabled={locked} onChange={(e) => { const v = e.target.checked; run(() => setUnder(store, cue.id, v)) }} /> Plays under the next line</label>
          )}
        </div>
        {jobId && <JobSlot jobId={jobId} row />}
      </div>
      <div className="rr-secs">
        {line ? <span title={placed?.estimated ? 'A guess until it is made' : undefined}>{placed ? `${placed.estimated ? 'about ' : ''}${placed.length_s.toFixed(1)} s` : ''}</span>
          : <Seconds label={`Seconds of ${name}`} value={cue.length_s} shown={placed?.length_s} readOnly={locked} onSave={(s) => run(() => setSeconds(store, cue.id, s))} />}
      </div>
      <div className="rr-acts">
        {cue.kind !== 'pause' && <button type="button" className="btn" disabled={busy || making || !can} onClick={onMake} aria-label={`${takes.length ? 'Make again' : 'Make'}: ${name}`}>{takes.length ? 'Make again' : 'Make'}</button>}
        <button type="button" className="rm-iconbtn ghost" disabled={busy || n === 1} onClick={() => onMove(-1)} aria-label={`Move ${name} earlier`}>↑</button>
        <button type="button" className="rm-iconbtn ghost" disabled={busy || n === of} onClick={() => onMove(1)} aria-label={`Move ${name} later`}>↓</button>
        <button type="button" className="rm-iconbtn ghost" disabled={busy || locked} onClick={onRemove} aria-label={`Remove ${name}`}>×</button>
      </div>
    </li>
  )
}

/** A length in seconds; empty is as long as the sound is. */
function Seconds({ label, value, shown, readOnly, onSave }: { label: string; value?: number; shown?: number; readOnly?: boolean; onSave: (s: number | undefined) => void }) {
  const [draft, setDraft] = useState<string | null>(null)
  return (
    <label className="rr-num"><input type="number" min={0.2} max={120} step={0.1} aria-label={label} readOnly={readOnly} placeholder={shown?.toFixed(1)} value={draft ?? value ?? ''}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => { if (draft !== null && draft !== String(value ?? '')) onSave(draft === '' ? undefined : Number(draft)); setDraft(null) }}
      onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }} /> s</label>
  )
}

/** Who speaks, and whose voice they have. */
function Voices({ radio, run }: { radio: Radio; run: Run }) {
  const { doc: store } = useServices()
  const doc = useDoc()
  const who = speakers(doc, radio.id)
  const voices = voicesList(doc)
  return (
    <div className="rr-field" role="group" aria-labelledby="rr-voices"><span id="rr-voices">Voices</span>
      {!who.length && <p className="rm-note">Voices show here once there is a line.</p>}
      {who.length > 0 && !voices.length && <p className="rm-note">This project has no voices yet.</p>}
      {voices.length > 0 && who.map((s) => (
        <label key={s.who} className="rr-voice"><b className="rm-clamp1">{s.who || 'Voice-over'}</b>
          <select value={s.voiceId ?? ''} onChange={(e) => { const v = e.target.value; if (v) run(() => castVoice(store, radio.id, s.who, v)) }}>
            <option value="" disabled>{s.cues.some((c) => c.voice_id) ? 'More than one' : 'Pick a voice'}</option>
            {voices.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
          </select>
        </label>
      ))}
    </div>
  )
}

/** The finished ad: mix it, what was measured on it, and its files. */
function Mix({ radio, left, plan, run, busy }: { radio: Radio; left: number; plan: RadioArrangement; run: Run; busy: boolean }) {
  const { doc: store, relay, runner, ui: uiStore } = useServices()
  const doc = useDoc()
  const ui = useUi()
  const owner = { kind: 'radio' as const, id: radio.id }
  const layers = radioLayers(doc, radio.id)
  const jobId = mixJobId(doc, ui, owner)
  const mix = mixOf(doc, radio.id)
  const local = mix ? ui.jobs[mix.jobId] : undefined
  const sent = local?.request?.input
  const old = !!sent?.mix && mixKey(sent.mix, sent.lengthS) !== mixKey(layers, radio.length_s)
  const mixing = isMoving(doc, jobId)
  const no = !layers.layers.length ? 'Make a sound first.' : left ? `${left} left to do in the list first.` : plan.over_s ? `It is ${plan.over_s.toFixed(1)} seconds too long. Cut some words first.` : null
  const file = (radio.title.trim() || 'radio ad').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').toLowerCase()
  const item = (sha: string, ext: 'wav' | 'mp3') => ({ kind: 'ad' as const, sha256: sha, mime: ext === 'wav' ? 'audio/wav' : 'audio/mpeg', name: `${file}.${ext}`, folder: 'ad' as const, which: sha })
  return (
    <aside className="rr-mix" aria-label="The finished ad">
      <h2 className="rr-h">The finished ad</h2>
      {jobId && <JobSlot jobId={jobId} row />}
      {mix && (
        <>
          {old && <p className="rr-state warn" role="status">The ad changed since this was mixed. Mix it again.</p>}
          {local?.mix ? (
            <ul className="rr-checks" aria-label="Mix check">
              {reportRows(local.mix.report, 'radio', radio.length_s).map((r) => <li key={r.name} className={r.ok ? 'ok' : 'warn'}><b>{r.name}</b><span>{r.line}</span></li>)}
            </ul>
          ) : <p className="rm-note">Its check is in the browser that mixed it.</p>}
          <div className="rr-files">
            <span><DownloadButton items={[item(mix.wav, 'wav')]} className="btn" title="Download the WAV" /> WAV</span>
            {mix.mp3 && <span><DownloadButton items={[item(mix.mp3, 'mp3')]} className="btn" title="Download the MP3" /> MP3</span>}
          </div>
        </>
      )}
      {!mix && !mixing && <p className="rm-note">Mixing sets every level, lowers the music under the voices, and makes a WAV and an MP3.</p>}
      <button type="button" className="btn primary" disabled={!!no || busy || mixing} aria-describedby={no ? 'rr-nomix' : undefined}
        onClick={() => run(() => sendMix({ doc: store, relay, runner }, uiStore.get(), owner, layers, { lengthS: radio.length_s }))}>{mixing ? 'Mixing…' : mix ? 'Mix again' : 'Mix the ad'}</button>
      {no && !mixing && <p className="rm-note" id="rr-nomix">{no}</p>}
    </aside>
  )
}

const LANES: { name: string; kinds: AudioCueKind[] }[] = [{ name: 'Voices', kinds: ['line'] }, { name: 'Sounds', kinds: ['sfx', 'ambience'] }, { name: 'Music', kinds: ['music'] }]

/** The ad in time, from its order: play it as it is now, and see what fits. */
function Timeline({ radio, plan, picked, onPick }: { radio: Radio; plan: RadioArrangement; picked: Id | null; onPick: (id: Id) => void }) {
  const doc = useDoc()
  const layers = radioLayers(doc, radio.id)
  const whole = Math.max(plan.length_s, plan.ends_s)
  const { player, state, failed } = useMixPlayer(layers.layers.length ? layers : null, whole)
  const [playing, setPlaying] = useState(false)
  const [at, setAt] = useState(0)
  useEffect(() => {
    if (!playing) return
    let frame = 0
    const tick = () => {
      const now = player.nowS()
      if (now >= whole) { player.stop(); setPlaying(false); setAt(0); return }
      setAt(now)
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [playing, player, whole])
  const toggle = () => {
    if (playing) { player.stop(); setPlaying(false); return }
    player.play(at)
    setPlaying(true)
  }
  const seek = (s: number) => { setAt(s); if (playing) player.play(s) }
  const fit = fitWords(plan)
  const pct = (s: number) => `${(100 * s) / whole}%`
  return (
    <section className="rr-time" aria-label="The ad in time">
      <div className="rr-play">
        <button type="button" className="rm-iconbtn dark" disabled={state !== 'ready'} onClick={toggle} aria-label={playing ? 'Pause the ad' : 'Play the ad'}>{playing ? '❚❚' : '▶'}</button>
        <span className="pt-mono">{tc(at)}</span>
        <span className={`rr-fit ${fit.over ? 'warn' : ''}`} role="status"><b>{fit.length}</b> · {fit.how}</span>
        {state === 'loading' && <span className="rm-note">Getting the sounds…</span>}
        {failed.length > 0 && <span className="rr-state warn">{failed.length === 1 ? '1 sound could not be played here' : `${failed.length} sounds could not be played here`}</span>}
      </div>
      <input className="rr-seek" type="range" min={0} max={whole} step={0.1} value={Math.min(at, whole)} aria-label="Place in the ad" aria-valuetext={`${at.toFixed(1)} of ${whole.toFixed(1)} seconds`} onChange={(e) => seek(Number(e.target.value))} />
      <div className="rr-lanes">
        {LANES.map((lane) => (
          <div key={lane.name} className="rr-lane" role="group" aria-label={lane.name}>
            <span className="rr-lanename">{lane.name}</span>
            <div className="rr-track">
              {plan.items.filter((p) => lane.kinds.includes(p.kind) && p.length_s > 0).map((p) => {
                const c = doc.audio_cues![p.cue_id]
                return (
                  <button key={p.cue_id} type="button" className={`rr-bar k-${p.kind} ${soundOf(doc, c) ? 'made' : ''} ${picked === p.cue_id ? 'on' : ''}`} style={{ left: pct(p.at_s), width: pct(p.length_s) }}
                    aria-label={`${KIND_WORD[p.kind]} ${cueName(c)}, at ${p.at_s.toFixed(1)} seconds, ${p.estimated ? 'about ' : ''}${p.length_s.toFixed(1)} long`} title={c.text} onClick={() => onPick(p.cue_id)}>{c.text}</button>
                )
              })}
              {plan.over_s > 0 && <i className="rr-over" style={{ left: pct(plan.length_s) }} />}
              <i className="rr-head" style={{ left: pct(Math.min(at, whole)) }} />
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}
