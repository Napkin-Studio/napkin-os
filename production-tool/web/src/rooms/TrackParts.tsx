// The Edit room's tracks (features/pt-media-inputs.clan part 3; mock 08, 08b and 10 "Track level"): a lane per audio
// file linked into the Film as a track, its bar placed at its start with its waveform and a level pill (the 72 px lane
// heads cannot hold a slider), and the Booth on a picked track: play it alone, its start, its one level, its words,
// Play from here and Take it out of the film. While a render is mixing, the level waits ("Rendering: wait for it").

import { useState } from 'react'
import { useDoc, useServices, useUi } from '../app/context'
import { PlayButton, Wave } from '../canvas/nodes/mediaCards'
import { usePlayer } from '../canvas/nodes/usePlayer'
import { useAssetUrl } from './media'
import { dbWords, laneWords, LEVEL_MAX, LEVEL_MIN, removeTrack, secWords, setTrackLevel, setTrackStart, START_STEP, trackRender, type FilmTrack } from './tracks'
import type { PlanTrack } from './timelineModel'

/** Why the level cannot be changed now, or undefined. */
export const RENDERING_WHY = 'Rendering: wait for it'

/** A level slider that writes once, when let go (one undo step), showing its value as it moves. */
export function LevelSlider({ value, onSet, label, disabledWhy, className = '', max = LEVEL_MAX }: {
  max?: number; value: number; onSet: (db: number) => void; label: string; disabledWhy?: string; className?: string
}) {
  const [moving, setMoving] = useState<number | null>(null)
  const shown = moving ?? value
  const commit = () => {
    if (moving !== null && Math.round(moving) !== Math.round(value)) onSet(moving)
    setMoving(null)
  }
  return (
    <>
      <input type="range" className={className} min={LEVEL_MIN} max={max} step={1} value={shown} aria-label={label} aria-valuetext={dbWords(shown)}
        disabled={!!disabledWhy} title={disabledWhy}
        onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}
        onChange={(e) => setMoving(Number(e.target.value))} onPointerUp={commit} onKeyUp={commit} onBlur={commit} />
      <b className="rm-trkdb pt-mono">{dbWords(shown)}</b>
    </>
  )
}

/** One track's bar on its lane: at its start, as long as it plays, with its name, waveform and level pill. */
export function TrackBar({ t, plan, x, picked, onPick, onLevel, onStart, pps, disabledWhy }: {
  t: FilmTrack; plan?: PlanTrack; x: (s: number) => number; picked: boolean; onPick: () => void
  onLevel: (db: number) => void; onStart: (s: number) => void; pps: number; disabledWhy?: string
}) {
  const [ghost, setGhost] = useState<number | null>(null)
  if (!plan) {
    return <span className="rm-rowhint">{t.fileName} starts after the film ends · <button type="button" className="btn link" onClick={onPick}>Move it</button></span>
  }
  const plays = plan.outS - plan.inS
  // Dragging the bar moves where it starts (whole tenths); a click picks it.
  const drag = (e: React.PointerEvent) => {
    if (e.button !== 0) return
    onPick()
    const x0 = e.clientX
    let moved = false
    const move = (ev: PointerEvent) => {
      if (!moved && Math.abs(ev.clientX - x0) < 6) return
      moved = true
      setGhost(Math.max(0, Math.round((t.startS + (ev.clientX - x0) / pps) * 10) / 10))
    }
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      setGhost(null)
      if (moved) onStart(Math.max(0, Math.round((t.startS + (ev.clientX - x0) / pps) * 10) / 10))
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }
  const at = ghost ?? t.startS
  return (
    <div className={`rm-trk ${picked ? 'sel' : ''} ${x(plays) >= 190 ? 'has-lvl' : ''}`} style={{ left: x(at), width: Math.max(24, x(plays)) }}
      role="button" tabIndex={0} aria-pressed={picked} aria-label={`Track ${t.n}, ${t.fileName}, from ${secWords(t.startS)} at ${dbWords(t.gainDb)}`}
      title={`${t.fileName} · from ${secWords(at)} · drag to move`}
      onPointerDown={drag} onKeyDown={(e) => { if (e.key === 'Enter') onPick() }}>
      <span className="rm-trknm">{ghost !== null ? `${t.fileName} · from ${secWords(ghost)}` : laneWords(t, plays)}</span>
      <Wave levels={t.levels} bars={Math.max(12, Math.min(150, Math.round(x(plays) / 5)))} played={0} className="rm-trkwave" />
      {x(plays) >= 190 && (
        <span className="rm-lvl" onPointerDown={(e) => e.stopPropagation()}>
          <span>Level</span>
          <LevelSlider value={t.gainDb} onSet={onLevel} label={`Level of ${t.fileName}`} disabledWhy={disabledWhy} />
        </span>
      )}
    </div>
  )
}

/** The Booth on a picked track (mock 08): play it alone, where it starts, its level, its words, and the two actions. */
export function TrackBooth({ t, plan, videoId, onPlayFrom, onRetry, onGone }: {
  t: FilmTrack; plan?: PlanTrack; videoId: string; onPlayFrom: (s: number) => void; onRetry: () => void; onGone: () => void
}) {
  const { doc: docStore } = useServices()
  const doc = useDoc()
  const ui = useUi()
  const url = useAssetUrl(t.sha)
  const player = usePlayer(url)
  const [error, setError] = useState<string | null>(null)
  const [removing, setRemoving] = useState(false)
  const r = trackRender(doc, ui, videoId, { sha256: t.sha, startS: plan?.startS ?? t.startS, gainDb: t.gainDb })
  const busy = r.state === 'busy'
  const why = busy ? RENDERING_WHY : undefined
  const run = (p: Promise<unknown>) => void p.catch((e) => setError(e instanceof Error ? e.message : 'That did not work.'))
  const played = t.durationS > 0 ? Math.min(1, player.at / t.durationS) : 0
  const [startText, setStartText] = useState<string | null>(null)
  const commitStart = (v: number) => { setStartText(null); if (Number.isFinite(v) && Math.abs(v - t.startS) > 0.01) run(setTrackStart(docStore, t.linkId, v)) }
  return (
    <div className="rm-tab rm-trkbooth">
      <div className="rm-trkwavebox">
        <div className="aud">
          <PlayButton player={player} className="rp" label={t.fileName} />
          <Wave levels={t.levels} bars={70} played={played} />
        </div>
        <audio {...player.bind} hidden />
      </div>
      <div className="rm-num rm-trkstart">
        <span className="rm-rowname">Starts at</span>
        <button type="button" className="rm-iconbtn" aria-label="Starts at: earlier" disabled={t.startS <= 0} title={t.startS <= 0 ? 'It starts with the film' : undefined}
          onClick={() => commitStart(Math.max(0, t.startS - START_STEP))}>−</button>
        <input className="pt-mono" inputMode="decimal" aria-label="Starts at" value={startText ?? secWords(t.startS)}
          onChange={(e) => setStartText(e.target.value)}
          onBlur={() => { if (startText !== null) commitStart(Number(startText.replace(/\s*s$/i, ''))) }}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />
        <button type="button" className="rm-iconbtn" aria-label="Starts at: later" onClick={() => commitStart(t.startS + START_STEP)}>+</button>
      </div>
      <div className="rm-kicker pt-mono">Level</div>
      <div className="rm-trkrange">
        <LevelSlider value={t.gainDb} onSet={(db) => run(setTrackLevel(docStore, t.linkId, db))} label={`Level of ${t.fileName}`} disabledWhy={why} />
      </div>
      {why && <p className="rm-trkwhy" role="status">{why}</p>}
      <p className="rm-trknote">One level for the whole track. The rendered ad mixes it with the clips&rsquo; own sound at this level. Ducking under dialogue comes with the Sound mix.</p>
      {!plan && <p className="rm-trknote warn" role="status">It starts after the film ends, so nothing of it plays. Start it earlier.</p>}
      {plan && plan.outS < t.durationS - 0.05 && <p className="rm-trknote">The film plays its first {Math.round(plan.outS * 10) / 10} s of {Math.round(t.durationS * 10) / 10}.</p>}
      {t.words && <div className="rm-trkwords">&ldquo;{t.words}&rdquo;</div>}
      <div className="rm-trkstate" role="status" aria-live="polite">
        {r.state === 'busy' && <span className="btn sm rm-trkbusy" aria-busy="true"><span className="rm-spin sm" aria-hidden="true" />Mixing&hellip;</span>}
        {r.state === 'done' && <span className="rm-pill ok">In render v{r.version}</span>}
        {r.state === 'failed' && <button type="button" className="btn sm rm-trkfailed" onClick={onRetry} title="The last render did not work: render again">Mix failed &middot; Retry</button>}
        {r.state === 'none' && <span className="rm-faint">Not in a render yet: Render ad mixes it in.</span>}
      </div>
      <div className="rm-row wrap rm-trkact">
        <button type="button" className="btn sm" disabled={!plan} title={!plan ? 'It plays nothing inside the film' : 'Play the film from where this track starts'}
          onClick={() => plan && onPlayFrom(plan.startS)}>Play from here</button>
        <button type="button" className="btn sm ghost rm-trkout" disabled={removing || busy} title={busy ? RENDERING_WHY : 'Unlink it from the film: it stops playing under it (Undo brings it back)'}
          aria-busy={removing} onClick={() => { setRemoving(true); run(removeTrack(docStore, t.linkId).then(onGone).finally(() => setRemoving(false))) }}>
          {removing ? 'Taking it out…' : 'Take it out of the film'}
        </button>
      </div>
      {error && <div role="alert" className="rm-error">{error} <button type="button" className="btn link" onClick={() => setError(null)}>OK</button></div>}
    </div>
  )
}
