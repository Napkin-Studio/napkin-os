// The media linked into one shot, in the Shot Booth (features/pt-media-inputs.clan, part 2; mock pt-media-inputs-v1 06, 09b,
// 09d): each Video file linked as motion and Audio file linked as a voice with a trimmer: its window's handles (and the
// window itself) drag; In and Out; how long the window is against what the model that takes it allows, or against the
// shot for a voice; × unlinks. Play the window plays the motion and the voice from their windows together. The relay
// cuts each window once before a job and sends it as itself where the model takes it.

import { useRef, useState, type PointerEvent as RPointerEvent } from 'react'
import { useConfig, useDoc, useServices } from '../app/context'
import type { Id, MediaFile } from '../contracts/types'
import { updateDoc } from '../doc/store'
import { mediaTaker, secs, shotMedia, takes, type ShotMedia } from '../jobs/mediaSend'
import { useAssetUrl } from '../rooms/media'
import { MediaIcon, Wave } from '../canvas/nodes/mediaCards'
import { selectedFrame } from '../jobs/frames'
import './shotMedia.css'

const r1 = (n: number) => Math.round(n * 10) / 10
const MIN_WINDOW = 0.5

/** The media inputs of `shotId` that are linked into the shot itself (links into its storyboard or film are the node's). */
export function ShotMediaInputs({ shotId }: { shotId: Id }) {
  const doc = useDoc()
  const { config } = useConfig()
  const own = shotMedia(doc, shotId).filter((x) => x.via === 'shot')
  if (!own.length) return null
  const shot = doc.shots[shotId]
  const hasFrame = !!selectedFrame(doc, shotId)
  const kinds = [...new Set(own.map((x) => x.media.kind))]
  // The model a frame's clip goes to as itself (clips are made from frames); from words alone, the first that takes it then.
  const taker = mediaTaker(config, kinds, true) ?? mediaTaker(config, kinds, false)
  return (
    <div className="smi" aria-label="Media linked into this shot">
      <div className="smi-kicker">Inputs<span className="r">linked into this shot</span></div>
      {own.map((x) => <Trim key={x.link.id} x={x} shotS={shot?.duration_s} takerLabel={taker?.label} limitS={taker ? takes(taker, x.media.kind, hasFrame)?.totalS ?? takes(taker, x.media.kind, !hasFrame)?.totalS : undefined} />)}
      <PlayWindows items={own} />
    </div>
  )
}

function problemOf(x: ShotMedia, w: { inS: number; outS: number }, shotS: number | undefined, limitS: number | undefined, label: string | undefined): string | undefined {
  const len = r1(w.outS - w.inS)
  if (x.use === 'voice' && shotS && len > shotS + 0.05) return `The voice is ${secs(len)}; the shot is ${r1(shotS)} s. Trim the voice or make the shot longer.`
  if (limitS && len > limitS + 1e-6) return `${secs(len)} of ${x.use}: ${label} takes up to ${limitS} s. Drag a handle to ${limitS} s or less.`
  return undefined
}

function Trim({ x, shotS, takerLabel, limitS }: { x: ShotMedia; shotS?: number; takerLabel?: string; limitS?: number }) {
  const { doc: store } = useServices()
  const m = x.media
  const dur = m.duration_s || 1
  const bar = useRef<HTMLDivElement>(null)
  const [drag, setDragState] = useState<{ inS: number; outS: number } | null>(null)
  const dragRef = useRef<{ inS: number; outS: number } | null>(null)
  const setDrag = (d: { inS: number; outS: number } | null) => { dragRef.current = d; setDragState(d) }
  const [saving, setSaving] = useState<'idle' | 'saving' | 'failed'>('idle')
  const w = drag ?? x.window
  const len = r1(w.outS - w.inS)
  const problem = problemOf(x, w, shotS, limitS, takerLabel)
  const at = (clientX: number) => {
    const b = bar.current!.getBoundingClientRect()
    return Math.max(0, Math.min(dur, ((clientX - b.left) / Math.max(1, b.width)) * dur))
  }
  const start = (part: 'in' | 'out' | 'move', e: RPointerEvent) => {
    e.preventDefault()
    e.stopPropagation()
    ;(e.target as Element).setPointerCapture?.(e.pointerId)
    const from = at(e.clientX)
    const base = { ...x.window }
    const move = (ev: PointerEvent) => {
      const t = at(ev.clientX)
      if (part === 'in') setDrag({ inS: r1(Math.min(t, base.outS - MIN_WINDOW)), outS: base.outS })
      else if (part === 'out') setDrag({ inS: base.inS, outS: r1(Math.max(t, base.inS + MIN_WINDOW)) })
      else {
        const span = base.outS - base.inS
        const inS = Math.max(0, Math.min(dur - span, base.inS + (t - from)))
        setDrag({ inS: r1(inS), outS: r1(inS + span) })
      }
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      if (dragRef.current) save(dragRef.current)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }
  const save = (d: { inS: number; outS: number }) => {
    setSaving('saving')
    void updateDoc(store, (doc) => {
      const l = doc.links[x.link.id]
      if (!l) return
      const whole = d.inS <= 0.001 && d.outS >= dur - 0.001
      if (whole) delete l.window
      else l.window = { in_s: r1(d.inS), out_s: r1(Math.min(dur, d.outS)) }
    }, `set the window of ${m.file_name} to ${secs(d.inS)}–${secs(d.outS)}`).then(() => { setSaving('idle'); setDrag(null) }, () => setSaving('failed'))
  }
  const nudge = (part: 'in' | 'out', by: number) => {
    const d = part === 'in' ? { inS: r1(Math.max(0, Math.min(w.inS + by, w.outS - MIN_WINDOW))), outS: w.outS } : { inS: w.inS, outS: r1(Math.min(dur, Math.max(w.outS + by, w.inS + MIN_WINDOW))) }
    save(d)
  }
  const unlink = () => void updateDoc(store, (doc) => { delete doc.links[x.link.id] }, `unlink ${m.file_name} from the shot`)
  const left = (w.inS / dur) * 100
  const width = ((w.outS - w.inS) / dur) * 100
  return (
    <div className={`smi-card ${problem ? 'bad' : ''}`} data-media-trim={m.id}>
      <div className="smi-hd">
        <MediaIcon kind={m.kind} />
        <b>{m.file_name}</b>
        <span className="smi-role">{x.use}</span>
        <span className="smi-sp" />
        <button type="button" className="x" onClick={unlink} title={`Unlink ${m.file_name} from this shot`} aria-label={`Unlink ${m.file_name} from this shot`}>×</button>
      </div>
      <div className="smi-bar" ref={bar}>
        {m.kind === 'video' ? <Strip m={m} /> : <Wave levels={m.levels} bars={64} played={0} />}
        <span className="smi-shade" style={{ left: 0, width: `${left}%` }} />
        <span className="smi-shade" style={{ left: `${left + width}%`, right: 0 }} />
        <span className="smi-win" style={{ left: `${left}%`, width: `${width}%` }} onPointerDown={(e) => start('move', e)} role="presentation">
          <span className="smi-h l" role="slider" tabIndex={0} aria-label={`${m.file_name}: in`} aria-valuemin={0} aria-valuemax={dur} aria-valuenow={w.inS}
            onPointerDown={(e) => start('in', e)} onKeyDown={(e) => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); nudge('in', e.key === 'ArrowLeft' ? -0.1 : 0.1) } }} />
          <span className="smi-h r" role="slider" tabIndex={0} aria-label={`${m.file_name}: out`} aria-valuemin={0} aria-valuemax={dur} aria-valuenow={w.outS}
            onPointerDown={(e) => start('out', e)} onKeyDown={(e) => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); nudge('out', e.key === 'ArrowLeft' ? -0.1 : 0.1) } }} />
        </span>
      </div>
      <div className="smi-io">
        <span>In <b>{secs(w.inS)}</b></span>
        <span className={problem ? 'over' : ''}>{x.use === 'voice' ? `${secs(len)} · shot is ${shotS ? r1(shotS) : '?'} s` : `${secs(len)} of ${secs(dur)}`}{saving === 'saving' ? ' · saving…' : saving === 'failed' ? ' · not saved' : ''}</span>
        <span>Out <b>{secs(w.outS)}</b></span>
      </div>
      {x.use === 'voice' && m.words?.text && <div className="smi-words">“{m.words.text}”</div>}
      {problem ? <p className="smi-why" role="alert">{problem}</p>
        : <p className="smi-note">{x.use === 'motion' ? `Moves like this window. Cut once, before the job.${takerLabel && limitS ? ` ${takerLabel} takes up to ${limitS} s.` : ''}` : 'Speaks in this voice. The words under it are yours, cut to the window.'}</p>}
    </div>
  )
}

function Strip({ m }: { m: MediaFile }) {
  const stills = (m.stills ?? []).map((s) => s.asset)
  const poster = useDoc().assets[m.asset]?.poster
  const list = stills.length ? stills : poster ? [poster] : []
  return <span className="smi-strip" aria-hidden="true">{Array.from({ length: 8 }, (_, i) => <Thumb key={i} sha={list.length ? list[Math.floor((i / 8) * list.length)] : undefined} />)}</span>
}

function Thumb({ sha }: { sha?: string }) {
  const url = useAssetUrl(sha)
  return url ? <img src={url} alt="" /> : <span className="smi-blank" />
}

/** Play the window (mock 06): the motion's window and the voice's, from their In, together, stopping at the first Out. */
function PlayWindows({ items }: { items: ShotMedia[] }) {
  const video = items.find((x) => x.use === 'motion')
  const voice = items.find((x) => x.use === 'voice')
  const vUrl = useAssetUrl(video?.media.asset)
  const aUrl = useAssetUrl(voice?.media.asset)
  const vRef = useRef<HTMLVideoElement>(null)
  const aRef = useRef<HTMLAudioElement>(null)
  const [state, setState] = useState<'idle' | 'playing' | 'failed'>('idle')
  const ready = (!video || !!vUrl) && (!voice || !!aUrl)
  const stopAt = Math.min(video ? video.window.outS - video.window.inS : Infinity, voice ? voice.window.outS - voice.window.inS : Infinity)
  const stop = () => { vRef.current?.pause(); aRef.current?.pause(); setState('idle') }
  const play = async () => {
    if (state === 'playing') return stop()
    try {
      if (vRef.current && video) { vRef.current.currentTime = video.window.inS; vRef.current.muted = !!voice }
      if (aRef.current && voice) aRef.current.currentTime = voice.window.inS
      setState('playing')
      await Promise.all([vRef.current?.play(), aRef.current?.play()])
      window.setTimeout(stop, Math.max(500, stopAt * 1000))
    } catch {
      setState('failed')
    }
  }
  return (
    <div className="smi-play">
      {vUrl && <video ref={vRef} src={vUrl} preload="auto" playsInline className={state === 'playing' ? 'on' : ''} />}
      {aUrl && <audio ref={aRef} src={aUrl} preload="auto" />}
      <button type="button" className="btn sm" disabled={!ready} title={ready ? undefined : 'Still uploading'} onClick={() => void play()}>
        {state === 'playing' ? 'Stop' : state === 'failed' ? "Can't play here" : 'Play the window'}
      </button>
    </div>
  )
}
