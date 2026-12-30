// The Film's Sound tab (features/audio-studio.clan, behind flags.sound; mock Sound): the picture, the film's sound on
// lanes under it, and one panel for the sound that is picked. Voices, effects and music are made here; levels, places and
// takes are changed for nothing. What plays here is the balance the render mixes: music and effects go down by themselves
// where a voice on the Voice lane speaks.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useDoc, useJobsTick, useServices, useUi } from '../app/context'
import { addCue, addCues, moveCue, setBus, setMuted, setTarget, setUnder, TARGET_WORD, trimCue, voicesList, type NewCue } from '../audio/cues'
import { CueInspector } from '../audio/CueInspector'
import { heardLines, linesToAdd } from '../audio/filmSound'
import { cuesOf, outstanding, soundOf, spokenSeconds } from '../audio/kit'
import { MixCheck } from '../audio/MixCheck'
import { soundBrief } from '../audio/help'
import { SoundPlanner, SoundReview } from '../audio/SoundHelp'
import type { SoloBus } from '../audio/player'
import { cueJobId, sendCue } from '../audio/send'
import { useFilmSound } from '../audio/useFilmSound'
import { jobNow, useRun, useSoundDeps } from '../audio/useSound'
import { TODO } from '../audio/words'
import { RULES } from '../audio/rules'
import type { AudioCue, AudioCueKind, AudioOwner, Id, MixTarget, Shot } from '../contracts/types'
import { deleteFrom, removeCue } from '../doc/remove'
import { isMoving } from '../jobs/select'
import { shotSounds } from '../stages/soundFacts'
import { clipLen } from './cut'
import { compileWithEndLine } from './endLine'
import { loadPreviewMuted, savePreviewMuted, tc } from './media'
import type { RoomData } from './Rooms'
import { SoundLanes, type Bar, type ShotBar } from './SoundLanes'
import { OwnSounds } from '../audio/OwnSounds'
import { LevelSlider } from './TrackParts'
import { filmTracks } from './tracks'
import { readCut } from './timelineModel'
import { Viewer } from './Viewer'
import './sound-room.css'

/** How long a sound with nothing made yet is drawn, in seconds. */
const GUESS_S: Record<Exclude<AudioCueKind, 'line'>, number> = { sfx: 2, ambience: 10, music: 10, pause: 1 }
const ADDS: { kind: AudioCueKind; label: string }[] = [{ kind: 'line', label: '+ Line' }, { kind: 'sfx', label: '+ Effect' }, { kind: 'ambience', label: '+ Background' }, { kind: 'music', label: '+ Music' }]

export function SoundRoom({ data, shots, register }: { data: RoomData; shots: Shot[]; register: (close: () => void) => () => void }) {
  const { doc: store } = useServices()
  const doc = useDoc()
  const ui = useUi()
  useJobsTick()
  const deps = useSoundDeps()
  const { run, busy, error, clear } = useRun()
  const videoId = data.videoId
  const owner = useMemo<AudioOwner>(() => ({ kind: 'video', id: videoId }), [videoId])
  const cues = useMemo(() => cuesOf(doc as { audio_cues?: Record<string, AudioCue> }, owner), [doc, owner])
  const full = useMemo(() => compileWithEndLine(doc, videoId, heardLines(doc, videoId)), [doc, videoId])
  const lengthS = full.lengthS || data.targetS
  const [t, setT] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [muted, setMute] = useState(() => loadPreviewMuted())
  const [solo, setSolo] = useState<SoloBus>(null)
  const [picked, setPicked] = useState<Id | null>(null)
  const sel = picked && doc.audio_cues?.[picked] ? picked : null
  const { mix, player, state, failed, gains, plan } = useFilmSound({ videoId, on: true, plan: full, t, playing, muted })
  useEffect(() => { player.solo(solo) }, [player, solo])
  // Escape lets go of the picked sound before it leaves the tab.
  useEffect(() => (sel ? register(() => setPicked(null)) : undefined), [sel, register])

  const seek = useCallback((s: number) => { setPlaying(false); setT(Math.min(Math.max(0, s), full.lengthS)) }, [full.lengthS])
  const video = doc.videos[videoId]
  const target: MixTarget = video?.mix?.target ?? 'online'

  // ── What the lanes show ──
  const cut = useMemo(() => readCut(doc, videoId), [doc, videoId])
  const shotBars = useMemo<ShotBar[]>(() => {
    const sounds = new Map(shotSounds(doc, videoId, shots.map((s) => s.id)).map((s) => [s.shotId, s]))
    const said = (id: string | undefined) => { const s = id ? sounds.get(id) : undefined; return s?.sound === 'made' ? 'Its own sound' : s?.sound === 'background' ? 'Background sound' : undefined }
    const nOf = new Map(shots.map((s, i) => [s.id, i + 1]))
    if (cut.v1.length) return cut.v1.map((c, i) => ({ id: c.id, n: nOf.get(c.follows?.shotId ?? '') ?? i + 1, startS: c.startS, lengthS: clipLen(c), sound: said(c.follows?.shotId) }))
    let at = 0
    return shots.map((s, i) => { const b = { id: s.id, n: i + 1, startS: at, lengthS: s.duration_s }; at += s.duration_s; return b })
  }, [doc, videoId, shots, cut])
  const todos = new Map(outstanding(doc, owner).map((o) => [o.cue_id, o.why]))
  const bars: Bar[] = cues.filter((c) => c.kind !== 'pause').map((cue) => {
    const jobId = cueJobId(doc, ui, cue.id)
    const now = jobNow(jobId ? doc.jobs[jobId] : undefined, isMoving(doc, jobId))
    const isBusy = now.state === 'queued' || now.state === 'working'
    const sound = soundOf(doc, cue)
    const why = todos.get(cue.id)
    const long = cue.kind === 'line' ? sound?.duration_s ?? Math.max(0.6, spokenSeconds(cue.text)) : cue.length_s ?? sound?.duration_s ?? GUESS_S[cue.kind as keyof typeof GUESS_S]
    return {
      cue, startS: cue.at_s ?? 0, lengthS: long, ...(isBusy ? { todo: now.state === 'queued' ? 'Waiting' : 'Being made' } : why ? { todo: TODO[why].short, warn: why === 'stale' || why === 'check' } : {}),
      state: isBusy ? 'working' : now.state === 'failed' ? 'failed' : sound ? 'made' : 'empty',
    }
  })
  const tracks = filmTracks(doc, videoId).flatMap((f) => {
    const p = full.tracks?.find((x) => x.link_id === f.linkId)
    return p ? [{ id: f.linkId, name: f.fileName, startS: p.startS, lengthS: p.outS - p.inS }] : []
  })

  // ── What can be done ──
  const fromScript = useMemo(() => linesToAdd(doc, videoId, shots), [doc, videoId, shots])
  const brief = (note?: string) => soundBrief(doc, owner, {
    lengthS, lines: fromScript, note,
    shots: shotBars.map((b) => { const s = shots[b.n - 1]; return { id: s?.id ?? b.id, atS: b.startS, durationS: b.lengthS, action: s?.action?.trim() || `Shot ${b.n}` } }),
  })
  const missing = bars.filter((b) => { const w = todos.get(b.cue.id); return (w === 'take' || w === 'stale') && b.state !== 'working' && !b.cue.locked }).map((b) => b.cue.id)
  const oneVoice = () => { const lines = cues.filter((c) => c.voice_id); return lines.at(-1)?.voice_id ?? voicesList(doc)[0]?.id }
  const add = (kind: AudioCueKind) => run(async () => {
    const v = kind === 'line' ? oneVoice() : undefined
    setPicked(await addCue(store, owner, { kind, atS: kind === 'music' && !cues.some((c) => c.kind === 'music') ? 0 : t, ...(v ? { voiceId: v } : {}) }))
  })
  const addScript = () => run(async () => {
    const voices = new Map(cues.filter((c) => c.voice_id).map((c) => [c.who ?? '', c.voice_id!]))
    const list: NewCue[] = fromScript.map((l) => { const v = voices.get(l.who ?? ''); return v ? { ...l, voiceId: v } : l })
    const ids = await addCues(store, owner, list, `add ${list.length} ${list.length === 1 ? 'line' : 'lines'} from the script to the sound`)
    setPicked(ids[0] ?? null)
  })
  const makeMissing = () => run(async () => { for (const id of missing) await sendCue(deps, ui, id, lengthS) })
  const play = () => { if (full.lengthS) setPlaying((p) => !p) }

  // Space plays; the arrows step the picture when no sound has the keys.
  const keyRef = useRef<(e: KeyboardEvent) => void>(() => {})
  useEffect(() => {
    keyRef.current = (e) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return
      if ((e.target as Element | null)?.closest?.('input, textarea, select, [contenteditable="true"], [role="dialog"], audio')) return
      if (e.key === ' ' && !(e.target as Element | null)?.closest?.('button')) { e.preventDefault(); play() }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); seek(t - (e.shiftKey ? 1 : 0.1)) }
      else if (e.key === 'ArrowRight') { e.preventDefault(); seek(t + (e.shiftKey ? 1 : 0.1)) }
    }
  })
  useEffect(() => {
    const on = (e: KeyboardEvent) => keyRef.current(e)
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [])

  const lost = failed.length
  const selCue = sel ? doc.audio_cues![sel] : undefined
  return (
    <div className="sd-room">
      <div className="sd-main">
        <section className="sd-program" aria-label="The film with its sound">
          <div className="rm-viewer">
            {full.clips.length || full.endCard
              ? <Viewer label="Preview" plan={plan} t={t} onTime={setT} ratio={data.ratio} playing={playing} onPlaying={setPlaying} muted={muted} gains={gains} />
              : <div className="sd-nofilm"><b>No clips in the film yet.</b><p>You can write and make sound now. It plays with the picture once the Edit room has clips.</p></div>}
          </div>
          <div className="rm-transport">
            <button type="button" className="rm-iconbtn dark" aria-label={playing ? 'Pause (space)' : 'Play (space)'} onClick={play} disabled={!full.lengthS}>
              {playing ? <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><rect x="3" y="2" width="3" height="10" fill="currentColor" /><rect x="8" y="2" width="3" height="10" fill="currentColor" /></svg>
                : <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M3.5 2 L12 7 L3.5 12 Z" fill="currentColor" /></svg>}
            </button>
            <span className="rm-tc pt-mono">{tc(t)} / {tc(lengthS)}</span>
            <button type="button" className={`btn sm ${muted ? 'on' : ''}`} aria-pressed={muted} onClick={() => setMute((m) => { savePreviewMuted(!m); return !m })}>{muted ? 'Unmute' : 'Mute'}</button>
            <button type="button" className={`btn sm ${solo === 'voice' ? 'on' : ''}`} aria-pressed={solo === 'voice'} disabled={!mix} title={mix ? undefined : 'Make a sound first'} onClick={() => setSolo(solo === 'voice' ? null : 'voice')}>Hear only the voice</button>
            {selCue && <button type="button" className="btn sm" disabled={!full.lengthS} onClick={() => { setPlaying(false); setT(Math.min(selCue.at_s ?? 0, full.lengthS)); setTimeout(() => setPlaying(true), 0) }}>Play from this sound</button>}
            <span className="pt-grow" />
            <span className="rm-faint" role="status">{state === 'loading' ? 'Getting the sound ready…' : lost ? `${lost} ${lost === 1 ? 'sound' : 'sounds'} could not be played here` : ''}</span>
          </div>
        </section>
        <div className="sd-tools" role="toolbar" aria-label="Add sound">
          {ADDS.map((a) => <button key={a.kind} type="button" className="btn sm" disabled={busy} onClick={() => add(a.kind)}>{a.label}</button>)}
          {fromScript.length > 0 && <button type="button" className="btn sm" disabled={busy} title="The lines no clip says yet, each where its shot is" onClick={addScript}>Add {fromScript.length} {fromScript.length === 1 ? 'line' : 'lines'} from the script</button>}
          <span className="pt-grow" />
          {missing.length > 0 && <button type="button" className="btn sm primary" disabled={busy} title="One take of each sound that is not made, or whose words changed" onClick={makeMissing}>{missing.length === 1 ? 'Make 1 sound' : `Make ${missing.length} sounds`}</button>}
        </div>
        {error && <div role="alert" className="rm-error">{error} <button type="button" className="btn link" onClick={clear}>OK</button></div>}
        <SoundLanes lengthS={lengthS} t={t} shots={shotBars} bars={bars} tracks={tracks} mix={video?.mix} solo={solo} duck={mix ? player.duck('music') : []} sel={sel}
          busWhy={mix ? undefined : 'Make a sound first. Until then the film keeps its sound as it is.'}
          onSeek={seek} onPick={setPicked}
          onMove={(id, s) => run(() => moveCue(store, id, s))} onTrim={(id, p) => run(() => trimCue(store, id, p))}
          onDelete={(id) => run(() => deleteFrom(store, (d) => removeCue(d, id)))} onMute={(id, on) => run(() => setMuted(store, id, on))}
          onBus={(bus, p) => run(() => setBus(store, videoId, bus, p))} onSolo={setSolo} />
        {!cues.length && <p className="rm-note sd-start">This film has no sound of its own yet, so it plays and renders as it is. Add a line, an effect or music to start.</p>}
      </div>
      <aside className="sd-side" aria-label="Sound settings">
        {sel ? <CueInspector cueId={sel} lengthS={lengthS} onGone={() => setPicked(null)} /> : cues.length > 0 && <p className="rm-note">Pick a sound to change its words, voice, takes or level.</p>}
        {!sel && <OwnSounds owner={owner} where={`At ${tc(t)}, where the playhead is`} busy={busy} onAdd={(c) => run(async () => setPicked(await addCue(store, owner, { ...c, atS: t })))} />}
        {!sel && <SoundPlanner owner={owner} brief={brief} onAdded={(ids) => { if (ids.length === 1) setPicked(ids[0]) }} />}
        <section className="sd-mix" aria-label="Mix">
          <b>Mix</b>
          <div className="rm-kicker pt-mono" id="sd-target">Where it plays</div>
          <div className="rm-seg sm" role="group" aria-labelledby="sd-target">
            {(Object.keys(TARGET_WORD) as MixTarget[]).map((k) => <button key={k} type="button" className={target === k ? 'on' : ''} aria-pressed={target === k} title={`${String(RULES.targets[k].i).replace('-', '−')} LUFS`} onClick={() => run(() => setTarget(store, videoId, k))}>{TARGET_WORD[k]}</button>)}
          </div>
          <Under label="Music under a voice" value={video?.mix?.music_under_db ?? RULES.defaults.musicUnderDb} onSet={(v) => run(() => setUnder(store, videoId, 'music', v))} />
          <Under label="Effects under a voice" value={video?.mix?.effects_under_db ?? RULES.defaults.effectsUnderDb} onSet={(v) => run(() => setUnder(store, videoId, 'effects', v))} />
          <p className="rm-note">They go down by themselves while a line on the Voice lane plays. Speech inside a shot does not lower them.</p>
        </section>
        <MixCheck owner={owner} mix={mix} lengthS={full.lengthS || undefined} target={target}>
          {(found) => <>
            {found?.film && <p className="rm-note">Measured on the last render.</p>}
            {cues.length > 0 && <SoundReview owner={owner} brief={brief} found={found} onPick={setPicked} />}
          </>}
        </MixCheck>
      </aside>
    </div>
  )
}

/** How far something goes down while a voice speaks, 0 to −30 dB. */
function Under({ label, value, onSet }: { label: string; value: number; onSet: (db: number) => void }) {
  return <div className="sd-under"><span>{label}</span><div className="rm-trkrange"><LevelSlider value={value} max={0} label={label} onSet={onSet} /></div></div>
}
