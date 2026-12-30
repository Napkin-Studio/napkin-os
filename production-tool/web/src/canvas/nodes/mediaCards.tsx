// The Video file and Audio file cards on the canvas (features/pt-media-inputs.clan part 1; mock pt-media-inputs-v1 02-05).
// A video: its poster with play, its length, size and file size, how its read stands, its 6 stills and the start of its
// card. An audio file: play, its waveform and time, whether it has words (Claude can't hear it; ElevenLabs can write
// them down), the words typed or how they start. Both end
// with what linking does. Play works on the card itself; everything else is the Booth's (MediaBooth).

import type { ReactNode } from 'react'
import { usePlayer, type Player } from './usePlayer'
import { useConfig, useDoc, useJobsTick } from '../../app/context'
import { turnsOf } from '../../doc/heard'
import { useAssetUrl } from '../../rooms/media'
import { useBlobUrl } from '../../ui/hooks'
import { clock, mediaHint, mediaLine } from '../../doc/media'
import type { MediaFile } from '../../contracts/types'

const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).replace(/\s+\S*$/, '')}…` : s)

export function MediaIcon({ kind, size = 14 }: { kind: 'video' | 'audio'; size?: number }) {
  return (
    <svg className="mf-icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {kind === 'video'
        ? <><rect x="3" y="6" width="13" height="12" rx="2" /><path d="M16 10.5l5-3v9l-5-3z" /></>
        : <path d="M3 12h1M6 9v6M9 6v12M12 9v6M15 4v16M18 8v8M21 11v2" />}
    </svg>
  )
}

export const PlayIcon = () => <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M3 1.8v8.4L10 6z" fill="currentColor" /></svg>
export const PauseIcon = () => <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M3 2h2v8H3zM7 2h2v8H7z" fill="currentColor" /></svg>

/** The play button's states (mock 10, "Play"). */
export function PlayButton({ player, className, label }: { player: Player; className: string; label: string }) {
  if (player.state === 'failed') return <span className="mf-cantplay" role="status">Can't play here</span>
  const off = !player.ready
  return (
    <button type="button" className={`${className} ${player.state}`} disabled={off} title={off ? 'Still uploading' : undefined}
      aria-label={player.state === 'playing' ? `Pause ${label}` : `Play ${label}`} aria-busy={player.state === 'loading'}
      onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); player.toggle() }}>
      {player.state === 'loading' ? <span className="mf-spin" aria-hidden="true" /> : player.state === 'playing' ? <PauseIcon /> : <PlayIcon />}
    </button>
  )
}

/** A waveform of `bars` bars from the file's levels; the played part in the agent's colour, with the playhead. */
export function Wave({ levels, bars, played, className = '' }: { levels: readonly number[] | undefined; bars: number; played: number; className?: string }) {
  const src = levels?.length ? levels : Array.from({ length: bars }, () => 30)
  const out: number[] = []
  for (let i = 0; i < bars; i++) {
    const a = Math.floor((i / bars) * src.length)
    const b = Math.max(a + 1, Math.floor(((i + 1) / bars) * src.length))
    out.push(Math.max(...src.slice(a, b)))
  }
  return (
    <span className={`wave ${className}`} aria-hidden="true">
      {out.map((v, i) => <i key={i} className={i / bars < played ? 'p' : undefined} style={{ height: `${Math.max(6, v)}%` }} />)}
      {played > 0 && <span className="ph" style={{ left: `${played * 100}%` }} />}
    </span>
  )
}

const MB = (bytes: number | undefined) => (bytes ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : '')

function Head({ m }: { m: MediaFile }) {
  return (
    <div className="bl-cardhead">
      <MediaIcon kind={m.kind} />
      <b title={`${m.kind === 'video' ? 'Video file' : 'Audio file'} · ${m.file_name}`}>{m.kind === 'video' ? 'Video file' : 'Audio file'}</b>
      <span className="bl-kind">· {m.file_name}</span>
      <span className="pt-grow" />
      <span className="bl-r">{(Math.round(m.duration_s * 10) / 10).toFixed(1)} s</span>
    </div>
  )
}

function Line({ m }: { m: MediaFile }) {
  const doc = useDoc()
  const line = mediaLine(doc, m.id)
  return <span className={`read-line ${line.tone}`} role="status">{line.text}</span>
}

/** A Video file's card. */
export function VideoFileCard({ id }: { id: string }) {
  useJobsTick()
  const doc = useDoc()
  const m = doc.media?.[id]
  const a = m ? doc.assets[m.asset] : undefined
  const poster = useBlobUrl(a?.poster)
  const url = useAssetUrl(m?.asset)
  const player = usePlayer(url)
  if (!m) return null
  const stills = m.stills ?? []
  const reading = m.read.state === 'reading' || m.read.state === 'unread'
  return (
    <article className="bl-card mf-card mf-video" data-media={id}>
      <Head m={m} />
      <div className="bl-nb">
        <div className="bl-videorow">
          <span className="bl-poster">
            {url ? <video {...player.bind} poster={poster} playsInline /> : poster ? <img src={poster} alt="" /> : null}
            <PlayButton player={player} className="playbtn" label={m.file_name} />
            <span className="bl-len">{clock(m.duration_s)}</span>
          </span>
          <span className="bl-facts">
            <span>{(Math.round(m.duration_s * 10) / 10).toFixed(1)} s{a?.w && a?.h ? ` · ${a.w}×${a.h}` : ''}</span>
            <span>{[MB(a?.bytes), 'MP4'].filter(Boolean).join(' · ')}</span>
            <Line m={m} />
          </span>
        </div>
        {(stills.length > 0 || reading) && (
          <div className="bl-strip mf-stills" aria-label={reading ? 'Stills coming' : `${stills.length} stills`}>
            {(stills.length ? stills : Array.from({ length: 6 }, () => null)).map((s, i) => s ? <Still key={i} sha={s.asset} /> : <span key={i} className="bl-noframe run" />)}
          </div>
        )}
        {m.card?.text && <p className="bl-excerpt mf-cardtext">{short(m.card.text, 140)}</p>}
        <span className="doc-hint">{mediaHint(m)}</span>
      </div>
    </article>
  )
}

function Still({ sha }: { sha: string }) {
  const url = useAssetUrl(sha)
  return url ? <img className="mf-still" src={url} alt="" /> : <span className="bl-noframe" />
}

/** An Audio file's card. */
export function AudioFileCard({ id }: { id: string }) {
  useJobsTick()
  const { config } = useConfig()
  const doc = useDoc()
  const m = doc.media?.[id]
  const url = useAssetUrl(m?.asset)
  const player = usePlayer(url)
  if (!m) return null
  const words = m.words?.text?.trim()
  const said = m.heard ? turnsOf(m.heard)[0]?.said : undefined
  return (
    <article className="bl-card mf-card mf-audio" data-media={id}>
      <Head m={m} />
      <div className="bl-nb">
        <div className="aud">
          <PlayButton player={player} className="rp" label={m.file_name} />
          <audio {...player.bind} />
          <Wave levels={m.levels} bars={56} played={m.duration_s ? player.at / m.duration_s : 0} />
          <span className="t">{clock(player.at)} / {clock(m.duration_s)}</span>
        </div>
        <Line m={m} />
        {(words || said) && <p className="bl-excerpt mf-words">“{short(words || said!, 120)}”</p>}
        <span className="doc-hint">{mediaHint(m, config.flags.sound === true)}</span>
      </div>
    </article>
  )
}

/** The card for a media node, by its kind. */
export function MediaCard({ id }: { id: string }): ReactNode {
  const doc = useDoc()
  const m = doc.media?.[id]
  if (!m) return null
  return m.kind === 'video' ? <VideoFileCard id={id} /> : <AudioFileCard id={id} />
}
