// The Edit room (board Edit room): cut like a normal editor. The Program viewer plays the compiled plan (Preview)
// or a render (Rendered); the Inspector edits what is picked; the timeline below holds V1, Text and the end card.
// Change this… opens the Change drawer over the room; a new take comes back as "New take ready" on its clips,
// and Use this take swaps it into the same slot. Edit never spends: Render ad is the only send, and it is free.
// Keys: space plays, J/K/L back/stop/play, I and O mark, S splits, T adds text, Delete removes (Shift keeps the
// gap), arrows step a frame.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { adTimeToSource } from '../../../clan-store/src'
import { useConfig, useDoc, useJobsTick, useServices, useUi } from '../app/context'
import { ownSounds } from '../audio/ownSounds'
import { filmMix, heardLines, soundChecks, withoutMixedTracks } from '../audio/filmSound'
import { cuesOf, sameWords } from '../audio/kit'
import { useFilmSound } from '../audio/useFilmSound'
import { isMoving, jobAt } from '../jobs/select'
import { spokenOf } from '../campaign/film'
import { currentRender, rendersOf, shotNumber, shotsOf, storyboardOfVideo } from '../model/selectors'
import { lineFacts } from '../stages/soundFacts'
import { Float } from '../ui/Float'
import { useSending } from '../ui/hooks'
import type { ChangeOpen } from './ChangeDrawer'
import { captionTimes, clipEnd, clipLen, fitWords, handleShort, MIN_CLIP_S, newTextTimes, type CutClip } from './cut'
import { appendTake, assembleFirstCut, assembleLoses, editCut } from './editOps'
import { createPortal } from 'react-dom'
import { Inspector } from './Inspector'
import { boxName, sharesBox, type Gen } from './model'
import { NewTakeSheet } from './NewTakeSheet'
import { tc } from './media'
import { isStill, loadPreviewMuted, savePreviewMuted, useAssetUrl } from './media'
import type { RoomData, Selection } from './Rooms'
import { Timeline, type Picked } from './Timeline'
import { dismissedTakes, newerTake, readCut, whereWords } from './timelineModel'
import { cardWordsChecks, compileWithEndLine, heardChecks } from './endLine'
import { Viewer } from './Viewer'
import { TrackBooth, RENDERING_WHY } from './TrackParts'
import { dbWords, filmTracks, removeTrack, setTrackLevel, setTrackStart, trackTarget, type FilmTrack } from './tracks'
import type { AudioCue, ProductionDocument, TimelinePlan } from '../contracts/types'
import type { UiState } from '../doc/ui'
import { sendRender } from './renderSend'
import { DownloadButton } from '../ui/Download'
import { mediaItem } from '../media/names'
import { useProjectName } from '../ui/useDownload'

const FRAME = 1 / 24

export function EditRoom({ data, sel, onSel, onChange, onSound, register, ready: readyAsk, picked, onPicked: setPicked, booth, viewSlot, toolSlot }: {
  data: RoomData
  sel: Selection
  onSel: (s: Selection) => void
  onChange: (c: ChangeOpen) => void
  onSound: () => void
  register: (close: () => void) => () => void
  /** 'Use this take' from Edie's Booth: open the New take sheet on that clip and take. */
  ready?: { clipId: string; takeId: string; n: number } | null
  /** What is picked (Rooms keeps it: the Booth shows only while something is). */
  picked: Picked
  onPicked: (p: Picked) => void
  /** The Booth's slot for the Inspector (null while a change has the Booth). */
  booth?: HTMLElement | null
  /** The band's slots: Preview | Rendered, and the timeline's tools. */
  viewSlot?: HTMLElement | null
  toolSlot?: HTMLElement | null
}) {
  const { doc: docStore } = useServices()
  const doc = useDoc()
  const ui = useUi()
  useJobsTick()
  const cut = useMemo(() => readCut(doc, data.videoId), [doc, data.videoId])
  const { config } = useConfig()
  const soundOn = config.flags.sound === true
  const plan = useMemo(() => compileWithEndLine(doc, data.videoId, soundOn ? heardLines(doc, data.videoId) : undefined), [doc, data.videoId, soundOn])
  const [t, setT] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [marks, setMarks] = useState<{ in?: number; out?: number }>({})
  const [ripple, setRipple] = useState(true)
  const [snap, setSnap] = useState(true)
  const [sheet, setSheet] = useState<{ clip: CutClip; take: Gen } | null>(null)
  // 'Use this take' asked from the Booth: the same sheet as the clip's badge opens.
  const [readySeen, setReadySeen] = useState(readyAsk?.n)
  if (readyAsk && readySeen !== readyAsk.n) {
    setReadySeen(readyAsk.n)
    const clip = cut.v1.find((c) => c.id === readyAsk.clipId)
    const take = data.gens.find((g) => g.id === readyAsk.takeId)
    if (clip && take) setSheet({ clip, take })
  }
  const [error, setError] = useState<string | null>(null)
  const [view, setView] = useState<'preview' | 'rendered'>('preview')
  // The preview plays the clips' own sound (owner 2026-11-18); the band's toggle mutes it, per browser.
  const [muted, setMuted] = useState(() => loadPreviewMuted())
  const toggleMute = () => setMuted((m) => { savePreviewMuted(!m); return !m })
  // A film with sound of its own plays it here too, as the render mixes it (features/audio-studio.clan).
  const cueCount = soundOn ? cuesOf(doc as { audio_cues?: Record<string, AudioCue> }, { kind: 'video', id: data.videoId }).length : 0
  const own = useFilmSound({ videoId: data.videoId, on: soundOn, plan, t, playing: playing && view === 'preview', muted })
  const [, rerender] = useState(0)
  const v1 = cut.v1
  // What is picked: a clip (the selection carries across: Make's take or shot picks its clip here), a text, the card.
  useEffect(() => {
    if (picked) return
    const c = v1.find((x) => (sel.clipId && x.id === sel.clipId)) ?? v1.find((x) => sel.shotId && x.follows?.shotId === sel.shotId)
    if (c) setPicked({ kind: 'clip', id: c.id })
    // On entering the room only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const pickedClip = picked?.kind === 'clip' ? v1.find((c) => c.id === picked.id) : undefined
  // The tracks under the film (features/pt-media-inputs.clan part 3): a lane each; their level waits while a render mixes.
  const tracks = useMemo(() => filmTracks(doc, data.videoId), [doc, data.videoId])
  const pickedTrack = picked?.kind === 'track' ? tracks.find((x) => x.linkId === picked.id) : undefined
  const rendering = isMoving(doc, jobAt(doc, ui, (c) => c.for === 'stitch' && (c.videoId ?? data.videoId) === data.videoId))
  const [retry, setRetry] = useState(0)
  const pick = (p: Picked) => {
    setPicked(p)
    if (p?.kind === 'clip') {
      const c = v1.find((x) => x.id === p.id)
      const g = c ? data.gens.find((x) => x.id === c.genId) : undefined
      if (c) onSel({ ...sel, clipId: c.id, genId: c.genId, ...(g ? { boxKey: g.boxKey } : {}), ...(c.follows?.shotId ? { shotId: c.follows.shotId } : {}) })
      if (c) setT(c.startS + 0.001)
    }
  }
  useEffect(() => (sheet ? register(() => setSheet(null)) : undefined), [sheet, register])

  // A take being made for a clip's box (a remake of its take, or the box made again).
  const making = useMemo(() => {
    const out = new Set<string>()
    for (const c of v1) {
      const g = data.gens.find((x) => x.id === c.genId)
      const busy = jobAt(doc, ui, (x) => x.for === 'remake' && x.parentId === c.genId)
      if ((busy && isMoving(doc, busy)) || data.gens.some((x) => x.state === 'making' && g && sharesBox(g, x))) out.add(c.id)
    }
    return out
  }, [v1, data.gens, doc, ui])
  const ready = useMemo(() => {
    const out = new Map<string, Gen>()
    const gone = dismissedTakes()
    for (const c of v1) {
      const n = newerTake(c, data.gens)
      if (n && !gone.has(`${c.genId}>${n.id}`)) out.set(c.id, n)
    }
    return out
  }, [v1, data.gens])

  const nameOf = (genId: string) => {
    const g = data.gens.find((x) => x.id === genId)
    const b = g ? data.boxes.find((x) => x.key === g.boxKey) : undefined
    return b ? boxName(b) : 'A take'
  }
  const run = (p: Promise<unknown>) => void p.catch((e) => setError(e instanceof Error ? e.message : 'That did not work.'))
  const clipAtPlayhead = () => [...v1].reverse().find((c) => t >= c.startS && t < clipEnd(c))

  const changeFrom = (c: CutClip, verb?: ChangeOpen['verb'], mark?: ChangeOpen['mark']) => onChange({
    parentId: c.genId, ...(c.follows?.shotId ? { shotId: c.follows.shotId } : {}), ...(verb ? { verb } : {}), ...(mark ? { mark } : {}),
    clip: { startS: c.startS, inS: c.inS, speed: c.speed },
  })
  /** Change this part…: the I/O marks (or the playhead's second), mapped from ad time to the take's own time. */
  const changePart = (c?: CutClip) => {
    const lo = marks.in !== undefined && marks.out !== undefined ? Math.min(marks.in, marks.out) : t
    const hi = marks.in !== undefined && marks.out !== undefined ? Math.max(marks.in, marks.out) : t + 1
    const a = adTimeToSource(doc.videos[data.videoId]?.timeline ?? {}, lo)
    const b = adTimeToSource(doc.videos[data.videoId]?.timeline ?? {}, Math.max(lo, hi - 0.001))
    const clip = c ?? v1.find((x) => x.id === a?.item_id)
    if (!clip) { setError('Mark a stretch over a clip first (I and O).'); return }
    const inS = a?.item_id === clip.id ? a.source_s : clip.inS
    const outS = b?.item_id === clip.id ? b.source_s : clip.outS
    changeFrom(clip, 'moment', { inS, outS: Math.max(outS, inS + 0.1) })
  }

  // Inside the film, before the end card: never past its end, so a new super never makes the ad longer (#22).
  const addText = () => run(editCut.addText(docStore, data.videoId, { words: 'New text', style: 'super', ...newTextTimes(cut, t), fadeInS: 0.2, fadeOutS: 0.2 }).then((id) => setPicked({ kind: 'text', id })))
  const captions = () => {
    // The shots' spoken lines, each over its clip in the cut.
    const lines = v1.flatMap((c) => (c.follows?.shotId ? spokenOf(doc, c.follows.shotId).map((x) => ({ c, x })) : []))
    if (!lines.length) { setError('No spoken lines in these shots yet. Add lines in the Script editor, or press T to add text.'); return }
    // Each caption stays inside its shot's clip and off any text already on screen (UAT 2026-11-21, F9: "Good boy."
    // ran 3 s into the next shot and sat over the "1:04 a.m." super).
    const placed = captionTimes(lines.map(({ c, x }) => ({ words: x.text.slice(0, 300), startS: c.startS + x.atS, clipStartS: c.startS, clipEndS: clipEnd(c) })), cut.text)
    const left = lines.length - placed.length
    void (async () => {
      for (const p of placed) {
        await editCut.addText(docStore, data.videoId, { words: p.words, style: 'caption', startS: p.startS, durS: p.durS, fadeInS: 0.1, fadeOutS: 0.1 })
      }
      if (left) setError(`${left === 1 ? 'One line was' : `${left} lines were`} left out: text is already on screen there, or the caption is there already.`)
    })().catch((e) => setError(e instanceof Error ? e.message : 'That did not work.'))
  }
  const split = () => {
    const c = pickedClip && t > pickedClip.startS && t < clipEnd(pickedClip) ? pickedClip : clipAtPlayhead()
    // A split at a clip's edge cuts nothing (UAT 2026-11-21: S at 0 logged "split shot 1" and changed nothing).
    if (c && t - c.startS >= MIN_CLIP_S && clipEnd(c) - t >= MIN_CLIP_S) run(editCut.split(docStore, data.videoId, c, t))
  }

  // Keys (not while typing, and not while a menu or a drawer has them).
  const keyRef = useRef<(e: KeyboardEvent) => void>(() => {})
  const onKey = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return
    if ((e.target as Element | null)?.closest?.('input, textarea, select, [contenteditable="true"], [role="dialog"]')) return
    const k = e.key
    if (k === ' ' || k === 'k' || k === 'K') { e.preventDefault(); setPlaying(k === ' ' ? !playing : false) }
    else if (k === 'l' || k === 'L') setPlaying(true)
    else if (k === 'j' || k === 'J') { setPlaying(false); setT(Math.max(0, t - 1)) }
    else if (k === 'i' || k === 'I') setMarks({ ...marks, in: t })
    else if (k === 'o' || k === 'O') setMarks({ ...marks, out: t })
    else if (k === 's' || k === 'S') split()
    else if (k === 't' || k === 'T') addText()
    else if (k === 'ArrowRight') { e.preventDefault(); setT(Math.min(plan.lengthS, t + (e.shiftKey ? 1 : FRAME))) }
    else if (k === 'ArrowLeft') { e.preventDefault(); setT(Math.max(0, t - (e.shiftKey ? 1 : FRAME))) }
    else if ((k === 'Delete' || k === 'Backspace') && picked) {
      e.preventDefault()
      if (picked.kind === 'clip' && pickedClip) run(editCut.remove(docStore, data.videoId, pickedClip, ripple && !e.shiftKey))
      if (picked.kind === 'text') run(editCut.removeText(docStore, data.videoId, picked.id))
      if (picked.kind === 'track' && !rendering) run(removeTrack(docStore, picked.id))
      setPicked(null)
    }
  }
  useEffect(() => { keyRef.current = onKey })
  useEffect(() => {
    const on = (e: KeyboardEvent) => keyRef.current(e)
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [])

  const fit = fitWords(plan.lengthS, data.targetS)
  const render = currentRender(doc, data.videoId)
  const where = whereWords(plan, t, nameOf)
  const takeS = (genId: string) => data.gens.find((g) => g.id === genId)?.durationS ?? 0

  return (
    <>
      {viewSlot && createPortal(
        <span className="pt-seg rm-bandseg" role="group" aria-label="What plays">
          <button type="button" aria-pressed={view === 'preview'} onClick={() => setView('preview')}>Preview</button>
          <button type="button" aria-pressed={view === 'rendered'} disabled={!render} onClick={() => setView('rendered')}
            title={render ? undefined : 'Render ad to see the rendered film'}>{render ? `Rendered v${render.version}` : 'Rendered'}</button>
        </span>, viewSlot)}
      {viewSlot && view === 'preview' && createPortal(
        <button type="button" className={`sp-btn rm-mute ${muted ? 'pressed' : ''}`} aria-pressed={muted} onClick={toggleMute}
          aria-label={muted ? 'Unmute the preview' : 'Mute the preview'} title={muted ? 'The preview is muted' : 'The preview plays the clips\u2019 own sound, as the render does'}>
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M2 6v4h3l4 3V3L5 6H2z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
            {muted ? <path d="M11 6l4 4M15 6l-4 4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /> : <path d="M11.5 5.5a3.5 3.5 0 0 1 0 5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />}</svg>
          {/* "Sound" read as the Sound editor (UAT 2026-11-21, S3): the button says what it does. */}
          <span className="rm-muteword">{muted ? 'Unmute' : 'Mute'}</span>
        </button>, viewSlot)}
      <section className="rm-program" aria-label="Program">
        {view === 'rendered' && render ? (
          <RenderedPlayer sha={render.asset} onSound={onSound} tracks={renderTracksWords(doc, ui, render.job_id, tracks)} soundOn={soundOn} mixed={!!ui.jobs[render.job_id]?.request?.input.mix} />
        ) : (
          <div className="rm-viewer">
            <Viewer label="Preview" plan={own.plan} t={t} onTime={setT} ratio={data.ratio} playing={playing} onPlaying={setPlaying} muted={muted} gains={own.gains} />
          </div>
        )}
        {view === 'preview' && (
          <div className="rm-transport">
            <button type="button" className="rm-iconbtn" aria-label="Back one frame" onClick={() => setT(Math.max(0, t - FRAME))}>
              <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M3 2v10M11.5 2.5 5 7l6.5 4.5z" fill="currentColor" stroke="currentColor" strokeWidth="1.2" /></svg>
            </button>
            <button type="button" className="rm-iconbtn dark" aria-label={playing ? 'Pause (space)' : 'Play (space)'} onClick={() => setPlaying(!playing)} disabled={!plan.clips.length && !plan.endCard}>
              {playing ? <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><rect x="3" y="2" width="3" height="10" fill="currentColor" /><rect x="8" y="2" width="3" height="10" fill="currentColor" /></svg>
                : <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M3.5 2 L12 7 L3.5 12 Z" fill="currentColor" /></svg>}
            </button>
            <button type="button" className="rm-iconbtn" aria-label="Forward one frame" onClick={() => setT(Math.min(plan.lengthS, t + FRAME))}>
              <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M11 2v10M2.5 2.5 9 7l-6.5 4.5z" fill="currentColor" stroke="currentColor" strokeWidth="1.2" /></svg>
            </button>
            <span className="rm-tc pt-mono">ad {tc(t)} / {tc(plan.lengthS)}</span>
            {tracks.length > 0 && (
              <span className="rm-lenpill" title={(plan.tracks ?? []).map((x) => { const f = tracks.find((y) => y.linkId === x.link_id); return `${f?.fileName ?? 'A track'} at ${dbWords(x.gainDb)}` }).join(' · ') || undefined}>
                <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true"><path d="M2 6v4h3l4 3V3L5 6H2z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" /></svg>
                clips + {tracks.length} {tracks.length === 1 ? 'track' : 'tracks'}
              </span>
            )}
            {/* With tracks the pill takes this room (mock 08); the timeline still shows which clip is under the playhead. */}
            {where && !tracks.length && <span className="rm-faint pt-mono rm-clamp1 rm-where" title={where}>{where}</span>}
            <span className="pt-grow" />
            {(marks.in !== undefined || marks.out !== undefined) && <button type="button" className="btn ghost" onClick={() => setMarks({})}>Clear marks</button>}
            <button type="button" className="btn" disabled={!v1.length} onClick={() => changePart()} title="Change the marked stretch (I and O), or the second at the playhead">Change this part…</button>
          </div>
        )}
        {error && <div role="alert" className="rm-error">{error} <button type="button" className="btn link" onClick={() => setError(null)}>OK</button></div>}
      </section>
      {booth && pickedTrack && createPortal(
        <div className="rm-inspector" aria-label="Inspector">
          <TrackBooth key={pickedTrack.linkId} t={pickedTrack} plan={plan.tracks?.find((x) => x.link_id === pickedTrack.linkId)} videoId={data.videoId}
            onPlayFrom={(s) => { setT(s); setPlaying(true) }} onRetry={() => setRetry((n) => n + 1)} onGone={() => setPicked(null)} />
        </div>, booth)}
      {booth && picked && picked.kind !== 'track' && createPortal(
        <div className="rm-inspector" aria-label="Inspector">
          <Inspector data={data} cut={cut} picked={picked} onPick={setPicked}
            onChange={(c) => changeFrom(c)} onFeel={(c) => changeFrom(c, 'feel')}
            onSwap={(c, take) => setSheet({ clip: c, take })}
            handleShort={(c) => handleShort(cut, c.id, takeS)} />
        </div>, booth)}
      {/* Each track lane adds its height (mock 08), up to three; more scroll. */}
      <div className="rm-tlwrap" style={tracks.length ? { height: `calc(var(--tl-h) + ${Math.min(3, tracks.length) * 52}px)` } : undefined}>
        <Timeline data={data} cut={cut} t={t} marks={marks} picked={picked} ripple={ripple} onRipple={setRipple} snap={snap} onSnap={setSnap}
          making={making} ready={ready} tools={toolSlot} fit={plan.lengthS > 0 ? fit : undefined} loses={assembleLoses(cut, data.gens)}
          soundWords={cueCount ? `${cueCount} ${cueCount === 1 ? 'sound' : 'sounds'} in the Sound tab, heard in the preview once made` : undefined}
          tracks={tracks} planTracks={plan.tracks} trackWhy={rendering ? RENDERING_WHY : undefined}
          actions={{
            seek: (s) => { setPlaying(false); setT(Math.min(Math.max(0, s), Math.max(plan.lengthS, 0))) },
            pick,
            assemble: () => run(assembleFirstCut(docStore, data)),
            endCard: () => run(editCut.endCard(docStore, data.videoId, {}, data.targetS).then(() => setPicked({ kind: 'card' }))),
            trimHead: (c, inS) => run(editCut.trimHead(docStore, data.videoId, c, inS, ripple)),
            trimTail: (c, outS) => {
              if (outS > takeS(c.genId) + 1e-3) setError('Not enough footage after this clip. Making it longer comes soon; for now trim it shorter or use another take.')
              run(editCut.trimTail(docStore, data.videoId, c, outS, takeS(c.genId), ripple))
            },
            move: (c, to) => run(editCut.move(docStore, data.videoId, c, to)),
            fades: (c, f) => run(editCut.fades(docStore, data.videoId, c, f)),
            transition: (c, tr) => run(editCut.transition(docStore, data.videoId, c, tr)),
            split,
            addText,
            captions,
            text: (tx, p) => run(editCut.text(docStore, data.videoId, tx.id, p)),
            drop: (genId, atS) => {
              const g = data.gens.find((x) => x.id === genId)
              if (!g) return
              run(appendTake(docStore, doc, data, g).then(() => {
                // Dropped mid-film: the new clips move to where they were dropped.
                const after = readCut(docStore.get(), data.videoId).v1
                const fresh = after.filter((c) => c.genId === genId && !v1.some((o) => o.id === c.id))
                const to = after.filter((o) => !fresh.includes(o) && o.startS + clipLen(o) / 2 < atS).length
                return fresh.reduce((p, c, i) => p.then(() => editCut.move(docStore, data.videoId, c, to + i)), Promise.resolve() as Promise<unknown>)
              }))
            },
            menu: (c, verb) => {
              if (verb === 'change') changeFrom(c)
              else if (verb === 'feel') changeFrom(c, 'feel')
              else if (verb === 'part') { pick({ kind: 'clip', id: c.id }); changePart(c) }
              else if (verb === 'remove') run(editCut.remove(docStore, data.videoId, c, ripple))
              else if (verb === 'takes') onSel({ ...sel, genId: c.genId, clipId: c.id })
            },
            ready: (c, take) => { pick({ kind: 'clip', id: c.id }); setSheet({ clip: c, take }) },
            openSound: onSound,
            trackLevel: (linkId, db) => run(setTrackLevel(docStore, linkId, db)),
            trackStart: (linkId, st) => run(setTrackStart(docStore, linkId, st)),
          }} />
      </div>
      {retry > 0 && <RetryRender key={retry} data={data} />}
      {sheet && (
        <NewTakeSheet data={data} cut={cut} clip={sheet.clip} take={sheet.take} onClose={() => { setSheet(null); rerender((n) => n + 1) }} onError={setError} />
      )}
    </>
  )
}

function RenderedPlayer({ sha, onSound, tracks, soundOn, mixed }: { sha: string; onSound: () => void; tracks?: string; soundOn: boolean; mixed: boolean }) {
  const doc = useDoc()
  const url = useAssetUrl(sha)
  // The rendered file itself (UAT 2026-11-21, F19: only Download all media (zip) or the player's own menu had it).
  const project = useProjectName()
  const item = mediaItem(doc, project, sha, 'ad')
  return (
    <div className="rm-viewer">
      <div className="rm-viewbox"><div className="rm-canvaswrap rendered">
        {url && !isStill(doc, sha) ? <video src={url} controls playsInline className="rm-rendered" /> : url ? <img src={url} alt="The rendered ad" className="rm-rendered" /> : <div className="rm-stage-empty">The render is on its way</div>}
        <span className="rm-viewlabel rendered">Rendered</span>
      </div></div>
      <div className="rm-banner info rm-renderbar">
        <span>{soundOn ? <>{mixed ? 'This render has the film\u2019s sound mixed in.' : `This render keeps each clip\u2019s own sound${tracks ? `, with ${tracks} under it` : ''}.`} <button type="button" className="btn link" onClick={onSound}>Open Sound</button></> : <>{tracks ? `This render keeps each clip's own sound, with ${tracks} under it.` : 'This render keeps each clip\'s own sound.'} <button type="button" className="btn link" onClick={onSound}>Open Sound</button> {tracks ? 'for ducking and the mix, when it comes.' : 'for music and voice.'}</>}</span>
        {item && <DownloadButton items={[item]} className="btn sm primary" title={`Download the ad (${item.name})`} />}
      </div>
    </div>
  )
}

/** Render ad (the Edit room's main action): Jude checks the cut, then the compiled plan goes to stitch in timeline
 *  mode. Free; the render lands as the video's new render and in the Bin's Renders. */
export function RenderAd({ data }: { data: RoomData }) {
  const { relay, runner } = useServices()
  const doc = useDoc()
  const ui = useUi()
  useJobsTick()
  const ref = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  const [sending, send] = useSending()
  const [error, setError] = useState<string | null>(null)
  const { config } = useConfig()
  const soundOn = config.flags.sound === true
  const heard = useMemo(() => (soundOn ? heardLines(doc, data.videoId) : []), [doc, data.videoId, soundOn])
  const mix = useMemo(() => (soundOn ? filmMix(doc, data.videoId) : null), [doc, data.videoId, soundOn])
  const full = useMemo(() => compileWithEndLine(doc, data.videoId, heard), [doc, data.videoId, heard])
  const plan = useMemo(() => withoutMixedTracks(full, mix), [full, mix])
  const cut = useMemo(() => readCut(doc, data.videoId), [doc, data.videoId])
  const job = jobAt(doc, ui, (c) => c.for === 'stitch' && c.videoId === data.videoId)
  const rendering = isMoving(doc, job)
  const takeS = (genId: string) => doc.generations[genId]?.duration_s ?? 0
  const checks: { text: string; ok: boolean }[] = []
  if (plan.missing.length) checks.push({ text: `${plan.missing.length} ${plan.missing.length === 1 ? 'clip has' : 'clips have'} no footage yet and ${plan.missing.length === 1 ? 'is' : 'are'} left out`, ok: false })
  for (const c of cut.v1) {
    const short = handleShort(cut, c.id, takeS)
    const n = c.follows?.shotId ? shotNumber(doc, c.follows.shotId) : 0
    if (short > 0) checks.push({ text: `The ${c.transition?.kind === 'dissolve' ? 'dissolve' : 'dip'} into ${n ? `shot ${n}` : 'a clip'} holds a last frame for ${short.toFixed(1)} s`, ok: false })
    else if (c.transition) checks.push({ text: `The ${c.transition.kind === 'dissolve' ? 'dissolve' : 'dip'} into ${n ? `shot ${n}` : 'a clip'} has enough footage`, ok: true })
  }
  // No studio card is ever added to a client's film (owner 2026-11-23); UAT round 4 F23: these lines said there was one.
  if (!cut.endCard) checks.push({ text: 'No end card: the film ends on its last shot', ok: true })
  // The cut against the length it is for (live test 2026-11-18: a 9.8 s cut of a 15 s film went unmentioned).
  // A track times the film (features/pt-media-inputs.clan): its length is the target here as in the room's pill.
  const target = trackTarget(doc, { videoId: data.videoId }) ?? storyboardOfVideo(doc, data.videoId)?.target_s ?? doc.videos[data.videoId]?.target_s
  const off = target && plan.lengthS ? Math.round((plan.lengthS - target) * 10) / 10 : 0
  if (Math.abs(off) >= 0.5) checks.push({ text: `The cut is ${Math.round(plan.lengthS * 10) / 10} s: ${Math.abs(off)} s ${off < 0 ? 'short of' : 'over'} the ${target} s it is for`, ok: false })
  // The render keeps each clip's own sound (stitch/timeline.py, owner 2026-11-18), and lays each track under the film at
  // its one level (features/pt-media-inputs.clan part 3); ducking comes with Sound.
  const under = filmTracks(doc, data.videoId)
  for (const x of plan.tracks ?? []) {
    const f = under.find((y) => y.linkId === x.link_id)
    const cutShort = f && x.outS < f.durationS - 0.05 ? `, its first ${Math.round(x.outS * 10) / 10} s of ${Math.round(f.durationS * 10) / 10}` : ''
    checks.push({ text: `${f?.fileName ?? 'A track'} plays under the film from ${x.startS.toFixed(1)} s at ${dbWords(x.gainDb)}${cutShort}; ${mix ? 'it goes down under a voice' : 'no ducking yet'}`, ok: true })
  }
  for (const f of under) if (!full.tracks?.some((x) => x.link_id === f.linkId)) checks.push({ text: `${f.fileName} starts after the film ends: nothing of it plays`, ok: false })
  if (mix) checks.push(...soundChecks(doc, data.videoId, mix))
  else checks.push({ text: soundOn && !plan.tracks?.length ? 'The render keeps each clip\u2019s own sound' : plan.tracks?.length ? 'The clips keep their own sound under the tracks' : 'The render keeps each clip\u2019s own sound; music and voice come with Sound', ok: true })
  // A person's own sound that no one placed yet is not heard (features/audio-inputs.clan).
  if (soundOn) for (const f of ownSounds(doc, { kind: 'video', id: data.videoId })) if (!f.placed) checks.push({ text: `Your sound ${f.name} is not placed yet, so it will not be heard: place it in the Sound tab`, ok: false })
  // A line or voice-over no clip voices is said before the render, not found after it (UAT 2026-11-21, F8: the
  // NARRATOR's end-card voice-over was never voiced and nothing said so).
  const sb = storyboardOfVideo(doc, data.videoId)
  // The brief's end line no clip voices and nothing says: a super over the last shot, said here (R4-F6, UX 5).
  // UAT round 4 F34: the end line that is only an unvoiced voice-over is said plainly, with where the film shows it.
  checks.push(...cardWordsChecks(plan.endCard))
  checks.push(...heardChecks(plan.endLine, lineFacts(doc, data.videoId, sb ? shotsOf(doc, sb.id).map((s) => s.id) : []).filter((l) => !l.voiced && !heard.some((h) => sameWords(l.text, h)))))
  const go = () => send(async () => {
    setError(null)
    try {
      await sendRender(relay, runner, doc, data, full, soundOn)
      setOpen(false)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work.')
    }
  })
  const empty = !plan.clips.length
  return (
    <>
      <button ref={ref} type="button" className="btn primary rm-primary" data-tour="prod.render" aria-haspopup="dialog" aria-expanded={open} disabled={empty || rendering || sending}
        title={empty ? 'Assemble the cut first' : undefined} onClick={() => setOpen(!open)}>{rendering ? 'Rendering…' : sending ? 'Sending…' : 'Render ad'}</button>
      <Float anchor={ref} open={open} onClose={close} role="dialog" align="end" label="The Review agent checked the cut" className="rm-checks">
        <div className="rm-floathead">The Review agent checked the cut</div>
        <p className="rm-note">None of these stop the render. {rendersOf(doc, data.videoId).length ? `This makes render v${rendersOf(doc, data.videoId).length + 1}.` : ''}</p>
        <ul className="rm-checklist">
          {checks.map((c) => <li key={c.text} className={c.ok ? 'ok' : 'warn'}><span aria-hidden="true">{c.ok ? '✓' : '!'}</span><span className="rm-clamp2" title={c.text}>{c.text}</span></li>)}
        </ul>
        <p className="rm-faint">The film is {plan.lengthS.toFixed(1)} s{plan.endCard ? ', the end card included' : ''}.</p>
        {error && <div role="alert" className="rm-error">{error}</div>}
        <div className="rm-row end">
          <button type="button" className="btn" onClick={close}>Back to the cut</button>
          <button type="button" className="btn primary" disabled={sending} onClick={() => void go()}>{sending ? 'Sending…' : 'Render ad'}</button>
        </div>
      </Float>
    </>
  )
}

/** Retry from a track's Booth after a failed mix: the same render, sent again once. */
function RetryRender({ data }: { data: RoomData }) {
  const { relay, runner } = useServices()
  const { config } = useConfig()
  const doc = useDoc()
  const sentRef = useRef(false)
  useEffect(() => {
    if (sentRef.current) return
    sentRef.current = true
    const on = config.flags.sound === true
    void sendRender(relay, runner, doc, data, compileWithEndLine(doc, data.videoId, on ? heardLines(doc, data.videoId) : undefined), on).catch(() => {})
    // Once, on the Retry that made it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  return null
}

/** What a render carried under it, in words ("vo-take.mp3 at −6 dB"), from the request this browser sent; else from
 *  the tracks now linked whose files the render's inputs hold. Undefined: none. */
function renderTracksWords(doc: ProductionDocument, ui: UiState, jobId: string, now: readonly FilmTrack[]): string | undefined {
  const sent = (ui.jobs[jobId]?.request?.input as { timeline?: TimelinePlan } | undefined)?.timeline?.tracks
  const named = (sha: string) => now.find((x) => x.sha === sha)?.fileName ?? Object.values(doc.media ?? {}).find((m) => m.asset === sha)?.file_name ?? 'a track'
  const words = sent ? sent.map((x) => `${named(x.asset.sha256)} at ${dbWords(x.gainDb)}`)
    : now.filter((x) => doc.jobs[jobId]?.input_hashes?.includes(x.sha)).map((x) => x.fileName)
  return words.length ? words.join(' and ') : undefined
}
