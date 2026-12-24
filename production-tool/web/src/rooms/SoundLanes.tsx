// The Sound tab's lanes (features/audio-studio.clan; mock Sound): the shots, their own sound, the voice, the effects and
// the music on one time scale. A bar is dragged to move it and by its edges to trim it; the arrow keys do the same. Each
// drag, and each press of a key held down, is one undo step.

import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { cueName, KIND_WORD, MIN_CUE_S } from '../audio/cues'
import type { DuckPoint } from '../audio/rules'
import type { SoloBus } from '../audio/player'
import type { AudioCue, Id, MixBusName, VideoMix } from '../contracts/types'
import { tc } from './media'
import { rowsOf } from './soundRows'
import { LevelSlider } from './TrackParts'
import { secWords } from './tracks'

export interface Bar {
  cue: AudioCue
  startS: number
  lengthS: number
  /** What it still needs, short ("Words changed"). */
  todo?: string
  warn?: boolean
  state: 'made' | 'empty' | 'working' | 'failed'
}
export interface ShotBar { id: string; n: number; startS: number; lengthS: number; sound?: string }
export interface TrackLane { id: string; name: string; startS: number; lengthS: number }

const ROW = 38
const LANES: { bus: MixBusName; name: string; empty: string }[] = [
  { bus: 'native', name: 'Shot sound', empty: 'The shots make no sound of their own.' },
  { bus: 'voice', name: 'Voice', empty: 'No lines yet.' },
  { bus: 'effects', name: 'Effects', empty: 'No effects yet.' },
  { bus: 'music', name: 'Music', empty: 'No music yet.' },
]

export function SoundLanes({ lengthS, t, shots, bars, tracks, mix, solo, duck, sel, busWhy, onSeek, onPick, onMove, onTrim, onDelete, onMute, onBus, onSolo }: {
  lengthS: number
  t: number
  shots: ShotBar[]
  bars: Bar[]
  /** The audio files linked into the film: set in the Edit room, heard with the music. */
  tracks: TrackLane[]
  mix: VideoMix | undefined
  solo: SoloBus
  duck: readonly DuckPoint[]
  sel: Id | null
  /** Why the levels cannot be set yet: a film with no sound of its own renders as it always did. */
  busWhy?: string
  onSeek: (s: number) => void
  onPick: (id: Id) => void
  onMove: (id: Id, atS: number) => void
  onTrim: (id: Id, p: { atS?: number; lengthS?: number }) => void
  onDelete: (id: Id) => void
  onMute: (id: Id, on: boolean) => void
  onBus: (bus: MixBusName, p: { gainDb?: number; muted?: boolean }) => void
  onSolo: (bus: SoloBus) => void
}) {
  const area = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(800)
  useLayoutEffect(() => {
    const el = area.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => setWidth(el.clientWidth))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const span = Math.max(lengthS, ...bars.map((b) => b.startS + b.lengthS), 5)
  const pps = Math.max(14, (width - 12) / span)
  const x = (s: number) => s * pps
  const seekAt = (e: React.PointerEvent) => onSeek(Math.min(lengthS, Math.max(0, (e.clientX - e.currentTarget.getBoundingClientRect().left) / pps)))
  const every = [1, 2, 5, 10, 20, 30, 60].find((s) => s * pps >= 56) ?? 60
  const byBus = useMemo(() => {
    const of = (bus: MixBusName) => bars.filter((b) => (b.cue.kind === 'line' ? 'voice' : b.cue.kind === 'music' ? 'music' : 'effects') === bus).sort((a, b) => a.startS - b.startS)
    return { native: [] as Bar[], voice: of('voice'), effects: of('effects'), music: of('music') }
  }, [bars])

  return (
    <div className="sd-lanes" role="group" aria-label="Sound on the timeline">
      <p id="sd-keys" className="sd-sr">Arrow keys move a sound, with Shift by a second. The bracket keys make it shorter or longer. M mutes it. Delete takes it out.</p>
      <div className="sd-heads">
        <div className="sd-head sd-ruler" />
        <div className="sd-head sd-pic"><b>Picture</b></div>
        {LANES.map(({ bus, name }) => {
          const b = mix?.buses?.[bus]
          const rows = Math.max(1, ...rowsOf(byBus[bus], 24 / pps).map((r) => r + 1), bus === 'music' ? rowCount(byBus.music, pps) + tracks.length : 1)
          return (
            <div key={bus} className={`sd-head ${b?.muted ? 'off' : ''}`} style={{ height: laneHeight(rows) }}>
              <div className="rm-row"><b>{name}</b><span className="pt-grow" />
                <button type="button" className={`sd-ms ${b?.muted ? 'on' : ''}`} aria-pressed={!!b?.muted} aria-label={`Mute ${name}`} title={busWhy ?? `Mute ${name.toLowerCase()}`} disabled={!!busWhy} onClick={() => onBus(bus, { muted: !b?.muted })}>M</button>
                <button type="button" className={`sd-ms ${solo === bus ? 'on' : ''}`} aria-pressed={solo === bus} aria-label={`Hear only ${name}`} title={busWhy ?? 'Hear only this here. The film keeps them all.'} disabled={!!busWhy} onClick={() => onSolo(solo === bus ? null : bus)}>S</button>
              </div>
              <div className="sd-level"><LevelSlider value={b?.gain_db ?? 0} label={`Level of ${name}`} disabledWhy={busWhy} onSet={(v) => onBus(bus, { gainDb: v })} /></div>
            </div>
          )
        })}
      </div>
      <div className="sd-scroll" ref={area}>
        <div className="sd-area" style={{ width: x(span) + 8 }}>
          <div className="sd-lane sd-ruler" onPointerDown={seekAt}>
            {Array.from({ length: Math.floor(span / every) + 1 }, (_, i) => <span key={i} className="sd-tick pt-mono" style={{ left: x(i * every) }}>{tc(i * every).replace(/\.0$/, '')}</span>)}
          </div>
          <div className="sd-lane sd-pic" onPointerDown={seekAt}>
            {shots.map((s) => <span key={s.id} className="sd-shot" style={{ left: x(s.startS), width: Math.max(2, x(s.lengthS) - 2) }} title={`Shot ${s.n}, ${secWords(s.lengthS)}`}>Shot {s.n}</span>)}
          </div>
          {LANES.map(({ bus, empty }) => {
            const list = byBus[bus]
            const rows = rowsOf(list, 24 / pps)
            const under = bus === 'music' ? rowCount(list, pps) : 0
            const count = Math.max(1, ...rows.map((r) => r + 1), under + (bus === 'music' ? tracks.length : 0))
            const own = bus === 'native' ? shots.filter((s) => s.sound) : []
            return (
              <div key={bus} className={`sd-lane ${mix?.buses?.[bus]?.muted || (solo && solo !== bus) ? 'off' : ''}`} style={{ height: laneHeight(count) }} onPointerDown={(e) => { if (e.target === e.currentTarget) seekAt(e) }}>
                {own.map((s) => <span key={s.id} className="sd-own" style={{ left: x(s.startS), width: Math.max(4, x(s.lengthS) - 2) }} title={`Shot ${s.n}: ${s.sound}`}>{s.sound}</span>)}
                {bus === 'music' && duck.length > 0 && list.length + tracks.length > 0 && <DuckLine points={duck} x={x} width={x(span)} height={laneHeight(count)} />}
                {list.map((b, i) => <CueBar key={b.cue.id} b={b} row={rows[i]} x={x} pps={pps} sel={sel === b.cue.id} onPick={onPick} onMove={onMove} onTrim={onTrim} onDelete={onDelete} onMute={onMute} />)}
                {bus === 'music' && tracks.map((tr, i) => <span key={tr.id} className="sd-own" style={{ left: x(tr.startS), width: Math.max(4, x(tr.lengthS)), top: 6 + (under + i) * ROW }} title={`${tr.name}: set in the Edit room`}>{tr.name} · set in Edit</span>)}
                {!list.length && !own.length && !(bus === 'music' && tracks.length) && <span className="sd-empty">{empty}</span>}
              </div>
            )
          })}
          <div className="sd-head-line" aria-hidden="true" style={{ left: x(t) }} />
        </div>
      </div>
    </div>
  )
}

const rowCount = (list: readonly Bar[], pps: number) => Math.max(0, ...rowsOf(list, 24 / pps).map((r) => r + 1))
const laneHeight = (rows: number) => Math.max(58, 20 + rows * ROW)

/** Where the music goes down under a voice. */
function DuckLine({ points, x, width, height }: { points: readonly DuckPoint[]; x: (s: number) => number; width: number; height: number }) {
  const deep = Math.min(-1, ...points.map((p) => p.db))
  // Along the lane's foot, clear of the bars and their words.
  const y = (db: number) => height - 17 + (db / deep) * 12
  const line = [`0,${y(points[0].db)}`, ...points.map((p) => `${x(p.atS).toFixed(1)},${y(p.db).toFixed(1)}`), `${width},${y(points.at(-1)!.db)}`].join(' ')
  return <svg className="sd-duck" width={width} height={height} role="img" aria-label="The music goes down where a voice speaks"><polyline points={line} /></svg>
}

const spanWords = (b: Bar, atS = b.startS, lengthS = b.lengthS) => `from ${secWords(atS)} to ${secWords(atS + lengthS)}`

function CueBar({ b, row, x, pps, sel, onPick, onMove, onTrim, onDelete, onMute }: {
  b: Bar; row: number; x: (s: number) => number; pps: number; sel: boolean
  onPick: (id: Id) => void; onMove: (id: Id, atS: number) => void; onTrim: (id: Id, p: { atS?: number; lengthS?: number }) => void
  onDelete: (id: Id) => void; onMute: (id: Id, on: boolean) => void
}) {
  const { cue } = b
  const [ghost, setGhost] = useState<{ atS: number; lengthS: number } | null>(null)
  const ghostRef = useRef<{ atS: number; lengthS: number; edge: 'move' | 'head' | 'tail' } | null>(null)
  const locked = !!cue.locked
  // A line plays its whole take: it has no edges to pull.
  const trims = cue.kind !== 'line' && !locked
  const put = (edge: 'move' | 'head' | 'tail', ds: number, from = { atS: b.startS, lengthS: b.lengthS }) => {
    const r = (s: number) => Math.round(s * 10) / 10
    const end = from.atS + from.lengthS
    const next = edge === 'move' ? { atS: Math.max(0, r(from.atS + ds)), lengthS: from.lengthS }
      : edge === 'tail' ? { atS: from.atS, lengthS: Math.max(MIN_CUE_S, r(from.lengthS + ds)) }
        : (() => { const atS = Math.min(end - MIN_CUE_S, Math.max(0, r(from.atS + ds))); return { atS, lengthS: Math.max(MIN_CUE_S, end - atS) } })()
    ghostRef.current = { ...next, edge }
    setGhost(next)
  }
  const drop = () => {
    const g = ghostRef.current
    ghostRef.current = null
    setGhost(null)
    if (!g) return
    if (g.edge === 'move') { if (Math.abs(g.atS - b.startS) > 0.01) onMove(cue.id, g.atS) }
    else if (g.edge === 'tail') { if (Math.abs(g.lengthS - b.lengthS) > 0.01) onTrim(cue.id, { lengthS: g.lengthS }) }
    else if (Math.abs(g.atS - b.startS) > 0.01) onTrim(cue.id, { atS: g.atS, lengthS: g.lengthS })
  }
  const drag = (e: React.PointerEvent, edge: 'move' | 'head' | 'tail') => {
    if (e.button !== 0) return
    e.stopPropagation()
    onPick(cue.id)
    if (locked) return
    const x0 = e.clientX
    let moved = false
    const move = (ev: PointerEvent) => {
      if (!moved && Math.abs(ev.clientX - x0) < 4) return
      moved = true
      put(edge, (ev.clientX - x0) / pps)
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      drop()
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
  }
  const key = (e: React.KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return
    const now = ghostRef.current ?? { atS: b.startS, lengthS: b.lengthS }
    const step = e.shiftKey ? 1 : 0.1
    const did = (fn: () => void) => { e.preventDefault(); e.stopPropagation(); fn() }
    if (e.key === 'Enter') did(() => onPick(cue.id))
    else if (locked) return
    else if (e.key === 'ArrowLeft') did(() => put('move', -step, now))
    else if (e.key === 'ArrowRight') did(() => put('move', step, now))
    else if (trims && (e.key === '[' || e.key === '{')) did(() => put('tail', -step, now))
    else if (trims && (e.key === ']' || e.key === '}')) did(() => put('tail', step, now))
    else if (e.key === 'm' || e.key === 'M') did(() => onMute(cue.id, !cue.muted))
    else if (e.key === 'Delete' || e.key === 'Backspace') did(() => onDelete(cue.id))
  }
  const at = ghost?.atS ?? b.startS
  const long = ghost?.lengthS ?? b.lengthS
  const words = cue.text.trim() || KIND_WORD[cue.kind]
  const states = [b.state === 'working' ? 'being made' : b.state === 'failed' ? 'could not be made' : undefined, b.state === 'made' || b.state === 'empty' ? b.todo?.toLowerCase() : undefined, cue.muted && 'muted', locked && 'locked'].filter(Boolean)
  return (
    <div className={`sd-cue ${cue.kind} ${b.state} ${b.warn ? 'warn' : ''} ${sel ? 'sel' : ''} ${cue.muted ? 'muted' : ''}`} style={{ left: x(at), width: Math.max(24, x(long)), top: 6 + row * ROW }}
      role="button" tabIndex={0} aria-pressed={sel} aria-describedby="sd-keys" aria-busy={b.state === 'working' || undefined}
      aria-label={[`${KIND_WORD[cue.kind]} ${cue.text.trim() ? cueName(cue) : ''}`.trim(), spanWords(b, at, long), ...states].join(', ')}
      title={`${words} · ${spanWords(b, at, long)}${b.todo ? ` · ${b.todo}` : ''}`}
      onPointerDown={(e) => drag(e, 'move')} onKeyDown={key} onKeyUp={drop} onBlur={drop}>
      {b.state === 'working' ? <span className="rm-spin sm" aria-hidden="true" /> : (b.warn || b.state === 'failed') && <span className="sd-mark" aria-hidden="true">!</span>}
      <span className="sd-words">{ghost ? spanWords(b, at, long) : b.state === 'failed' ? `Not made · ${words}` : b.todo ? `${b.todo} · ${words}` : words}</span>
      {trims && <><i className="sd-edge head" onPointerDown={(e) => drag(e, 'head')} /><i className="sd-edge tail" onPointerDown={(e) => drag(e, 'tail')} /></>}
    </div>
  )
}
