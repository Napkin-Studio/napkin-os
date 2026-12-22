// The Producer's box (Pro mode, "Make it for me"; features/pt-producer.clan, mock producer-v1): docked bottom right in the
// update box's shell, with the Director agent. Pressed: the steps it will take, no counts and no prices, Cancel and Go.
// Making: the steps, done, now and waiting, with counts as the run learns them, and Stop. Stopped: Close or Carry on.
// Done: the report (what it made, what of yours it used, what Claude checked), a card for each flagged picture with
// Show me, and Continue to clips. Minimised to a pill. The run itself: jobs/producer.ts.

import { useContext, useEffect, useState } from 'react'
import { boxColumn } from '../canvas/chrome/boxColumn'
import { useConfig, useDoc, useJobsTick, useServices, useUi } from '../app/context'
import { canvasActions } from '../canvas/chrome/actions'
import type { ProducerItem } from '../doc/ui'
import {
  capFirst, carryOn, filmedWords, checkedWords, clipsBlocked, closeProducer, continueToClips, filmInputs, goProducer, itemWords, madeWords, PRODUCER_STEPS, producerDoing,
  producerView, producerWaiting, shortName, standing, stagesOf, stepTitle, stopProducer, usedWords, usedYours, type ProducerRow,
} from '../jobs/producer'
import { AskCard } from './AskCard'
import { waitingAsk } from './asks'
import { StepReview, StopLine } from './StepReview'
import { producerCanvas } from '../jobs/producerCanvas'
import { currentFrame, shotNumber, storyboardOfVideo } from '../model/selectors'
import type { ProductionDocument } from '../contracts/types'
import { AgentFigure } from './agents/AgentFigure'
import { CardChromeContext } from '../canvas/nodes/cardChrome'
import { mainVideo } from '../model/selectors'
import { useProjectName } from './useDownload'
import { useBlobUrl } from './hooks'

/** The box, while a run is open (from Make it for me until Close, Done or Continue to clips). */
export function ProducerBox() {
  useJobsTick()
  const ui = useUi()
  const doc = useDoc()
  const [min, setMin] = useState(false)
  const run = ui.producer
  // A storyboard step on a storyboard with no Film is shown while its storyboard is there (features/pt-step-controls.clan).
  const there = !!run && (run.step === 'storyboard' ? !!run.storyboardId && !!doc.storyboards[run.storyboardId] : !!doc.videos[run.videoId])
  // The clips stage hands over to Update what follows: while its box is up (a clip waiting for the person, live check
  // 2026-12-12: the two boxes sat on each other and Make it could not be pressed), this one steps aside; its Stop is the
  // update box's, and the Film card says how far the run is (features/pt-step-controls.clan).
  const yielding = !!run && run.stage === 'clips' && !!ui.following && ui.following.id === run.followId && (!!ui.following.steer || !!ui.following.reviewing)
  const shown = there && !min && !yielding
  // Open, the box keeps its column clear of the work (fit and reveal; canvas v2). Minimised, the pill takes none.
  useEffect(() => {
    boxColumn.set('producer', shown)
    return () => boxColumn.set('producer', false)
  }, [shown])
  if (!run || !there || yielding) return null
  const v = producerView(doc, run)
  const status = run.reviewing ? 'waiting for you' : run.stopped ? 'stopped'
    : run.stage === 'done' ? `done${v.flagged.length ? ` · ${v.flagged.length} to check` : ''}`
      : producerWaiting(doc, run) ? producerDoing(doc, run) : `${producerDoing(doc, run)} · making`
  if (min) {
    return (
      <button type="button" className={`updatebox-pill producer-pill ${run.reviewing || run.stage === 'done' ? 'waiting' : ''}`} onClick={() => setMin(false)}
        aria-label={`Open ${stepTitle(run)}`} title={`Open ${stepTitle(run)}`}>
        <AgentFigure agent="dex" state={run.reviewing || run.stopped || run.stage === 'done' ? 'idle' : 'working'} size={22} decorative />
        <b>{stepTitle(run)}</b>
        <span className="faint">{status}</span>
      </button>
    )
  }
  return <Box onMinimise={() => setMin(true)} />
}

function Row({ r }: { r: ProducerRow }) {
  return (
    <li className={`pb-step ${r.state}`}>
      <span className="pb-st" aria-hidden="true">{r.state === 'done' ? '✓' : r.state === 'flag' ? '!' : r.state === 'now' ? <span className="pb-spin" /> : ''}</span>
      <b>{r.title}</b>
      {r.sub && <span className="pb-sub">{r.sub}</span>}
    </li>
  )
}

function Box({ onMinimise }: { onMinimise: () => void }) {
  const services = useServices()
  const { config } = useConfig()
  const doc = useDoc()
  const ui = useUi()
  const run = ui.producer!
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const act = (fn: () => unknown) => async () => {
    setBusy(true)
    setError(null)
    try { await fn() } catch (e) { setError(e instanceof Error ? e.message : 'That did not work.') } finally { setBusy(false) }
  }
  const chrome = useContext(CardChromeContext)
  const project = useProjectName()
  const sb0 = run.storyboardId ? doc.storyboards[run.storyboardId] : storyboardOfVideo(doc, run.videoId)
  // The storyboard and the Film by the names their cards show (cards.tsx VideoCard): their own, else the ad's.
  const sbName = sb0 && !sb0.implicit ? chrome.title(sb0.title, 'Storyboard', project) : undefined
  const v = producerView(doc, run)
  const film = doc.videos[run.videoId]
  // The film's short name first, before Go too (live test 2026-12-11: the box said the whole project title).
  const title = shortName(doc, run) ?? (sbName && sbName !== 'Storyboard' && run.videoId === mainVideo(doc)?.id ? sbName : chrome.title(film?.title, 'Film', project))
  const making = !run.reviewing && !run.stopped && run.stage !== 'done'
  // A question one of the run's jobs asks is answered here, whole (UAT 2026-12-21 R54: the Camera agent's question sat in
  // the frame's tile, its answers cut off, and the run waited unseen).
  const waiting = producerWaiting(doc, run)
  const ask = waiting ? waitingAsk(doc, waiting.jobId) : undefined
  const stepRun = run.step === 'storyboard' || run.step === 'video'
  const targetS = sb0?.target_s ?? film?.target_s
  // Before Go a step names what it works on (mock sb-go "Stay a while · 15 s", film-on "4 shots · 15 s").
  const reviewSub = run.step === 'video' ? `${v.clips} ${v.clips === 1 ? 'shot' : 'shots'}${targetS ? ` · ${targetS} s` : ''}`
    : run.step === 'storyboard' ? `${sbName && sbName !== 'Storyboard' ? sbName : title}${targetS ? ` · ${targetS} s` : ''}` : title
  const sub = run.reviewing ? reviewSub : run.stopped ? 'stopped' : run.stage === 'done' ? (stepRun ? 'stopped after the step' : 'done')
    : waiting ? producerDoing(doc, run) : v.frameNow ? `frame ${v.frameNow} of ${v.frames.length}` : producerDoing(doc, run)
  const head = (
    <div className="row">
      <AgentFigure agent="dex" state={making ? 'working' : 'idle'} size={30} decorative />
      <b>{stepTitle(run)}</b>
      <span className="faint">{sub}</span>
      <span className="spacer" />
      <button type="button" className="btn xs icon ghost" onClick={onMinimise} aria-label="Minimise"
        title={run.reviewing ? 'Minimise: nothing is made until Go' : 'Minimise: the Producer goes on'}>–</button>
    </div>
  )
  const err = error && <div role="alert" className="pb-error">{error}</div>
  let body: React.ReactNode
  if (run.reviewing && run.step) {
    body = <StepReview run={run} busy={busy} act={act} err={err} title={title} />
  } else if (run.reviewing) {
    const f = filmInputs(doc, run.videoId)
    const hasBoard = !!storyboardOfVideo(doc, run.videoId) && !storyboardOfVideo(doc, run.videoId)?.implicit
    const steps = PRODUCER_STEPS.map((s, i) => ({
      key: String(i), state: 'wait' as const, title: s.title,
      sub: i === 0 && f.scriptId ? 'Your script is used as it is.' : i === 0 && f.line ? 'The Script agent drafts one from your line and keeps it.'
        : i === 1 && hasBoard ? 'On the Film\'s storyboard.'
          : i === 2 && f.pictures.length ? `${s.sub} Your ${f.pictures.slice(0, 2).join(' and ')}${f.pictures.length > 2 ? ' and the rest' : ''} ${f.pictures.length === 1 ? 'is' : 'are'} used as ${f.pictures.length === 1 ? 'it is' : 'they are'}.` : s.sub,
    }))
    const used = usedWords(f)
    body = (
      <>
        {used && <span className="faint pb-from">{used}</span>}
        <ol className="pb-plan">{steps.map((r) => <Row key={r.key} r={r} />)}</ol>
        <div className="pb-stopline">Stops before clips. How many characters, places and frames shows here once the shots are planned.</div>
        {err}
        <div className="row wrap pb-acts">
          <button type="button" className="btn sm ghost" disabled={busy} onClick={act(() => stopProducer(services))} title="Make nothing">Cancel</button>
          <button type="button" className="btn sm primary" disabled={busy} onClick={act(() => goProducer(services))}>Go</button>
        </div>
      </>
    )
  } else if (run.stage === 'done' && (stepRun || stagesOf(run).includes('clips'))) {
    const toFilm = stagesOf(run).includes('clips')
    const showFrames = () => {
      if (!run.storyboardId) return
      const c = producerCanvas.get()
      if (c) c.focus({ kind: 'storyboard', id: run.storyboardId })
      else canvasActions.fitTo({ kind: 'storyboard', id: run.storyboardId })
    }
    body = (
      <>
        <dl className="pb-report">
          <dt>Made</dt><dd>{madeWords(doc, run)}</dd>
          <dt>Used yours</dt><dd>{usedYours(doc, run)}</dd>
          <dt>Checked</dt><dd>{checkedWords(doc, run)}</dd>
        </dl>
        {v.flagged.map((it) => <FlagCard key={it.id} doc={doc} it={it} storyboardId={run.storyboardId} />)}
        <div className="pb-stopline">{toFilm
          ? <><b>{v.clips && v.filmed >= v.clips ? 'The film is made.' : `${v.filmed} of ${v.clips} clips filmed.`}</b> {v.clips && v.filmed >= v.clips ? 'The ad is cut from the clips: open the Film to watch it.' : 'Make clips on the Film films the rest.'}</>
          : <><b>Nothing is filmed.</b> When you&rsquo;re happy with the frames, Make clips on the Film is the next step, with its own Producer decides.</>}</div>
        {err}
        <div className="row wrap pb-acts">
          <button type="button" className="btn sm ghost" disabled={busy} onClick={() => closeProducer(services)}>Done</button>
          {!toFilm && run.storyboardId && <button type="button" className="btn sm" disabled={busy} onClick={showFrames}>Show the frames</button>}
        </div>
      </>
    )
  } else if (run.stage === 'done') {
    const why = clipsBlocked(doc, run)
    body = (
      <>
        <dl className="pb-report">
          <dt>Made</dt><dd>{madeWords(doc, run)}</dd>
          <dt>Used yours</dt><dd>{usedYours(doc, run)}</dd>
          <dt>Checked</dt><dd>{checkedWords(doc, run)}</dd>
        </dl>
        {v.flagged.map((it) => <FlagCard key={it.id} doc={doc} it={it} storyboardId={run.storyboardId} />)}
        <div className="pb-stopline">{filmedWords(doc, v.shots)}</div>
        {err}
        <div className="row wrap pb-acts">
          <button type="button" className="btn sm ghost" disabled={busy} onClick={() => closeProducer(services)}>Done</button>
          <button type="button" className="btn sm primary" disabled={busy || !!why} title={why ?? undefined} onClick={act(() => continueToClips(services, config))}>Continue to clips</button>
        </div>
      </>
    )
  } else if (run.stopped) {
    body = (
      <>
        <ol className="pb-plan">{v.rows.map((r) => <Row key={r.key} r={r} />)}</ol>
        {run.stopped.reason && <div className="pb-reason" role="status">Stopped: {run.stopped.reason}</div>}
        <div className="pb-stopline">Everything made so far stays on the canvas. You can rename, move or redo any of it.</div>
        {err}
        <div className="row wrap pb-acts">
          <button type="button" className="btn sm ghost" disabled={busy} onClick={() => closeProducer(services)}>Close</button>
          <button type="button" className="btn sm primary" disabled={busy} onClick={act(() => carryOn(services))}>Carry on</button>
        </div>
      </>
    )
  } else {
    body = (
      <>
        <ol className="pb-plan">{v.rows.map((r) => <Row key={r.key} r={r} />)}</ol>
        {ask && <div className="pb-ask" role="group" aria-label={`The ${waiting!.agent} agent asks about ${waiting!.about}`}><AskCard key={ask.id} ask={ask} docked /></div>}
        <div className="pb-stopline">{run.cancel ? 'Stopping after the job running now.' : <StopLine run={run} />}</div>
        {err}
        <div className="row wrap pb-acts">
          <button type="button" className="btn sm" disabled={busy || !!run.cancel} onClick={act(() => stopProducer(services))}
            title={v.frameNow ? 'Stops after the frame being drawn now' : 'Stops after the job running now'}>Stop</button>
        </div>
      </>
    )
  }
  return (
    <aside className="updatebox producerbox" role="dialog" aria-label={stepTitle(run)} onClick={(e) => e.stopPropagation()}>
      {head}
      {body}
    </aside>
  )
}

/** A picture the check found wrong twice: what it said, and Show me. */
function FlagCard({ doc, it, storyboardId }: { doc: ProductionDocument; it: ProducerItem; storyboardId?: string }) {
  // The picture it stands on: the last one made (a redo that failed leaves the first), and the last check's words.
  const shown = standing(doc, it)
  const checked = [...it.tries].reverse().find((t) => t.verdict)
  const redoFailed = !!it.tries.at(-1)?.failed || ['failed', 'cancelled'].includes(doc.jobs[it.tries.at(-1)?.job ?? '']?.state ?? '')
  const sha = it.kind === 'frame' ? (it.shotId ? currentFrame(doc, it.shotId)?.asset : undefined) : shown ? doc.jobs[shown.job]?.outputs?.[0] : undefined
  const url = useBlobUrl(sha)
  const what = it.kind === 'frame' ? `Frame ${shotNumber(doc, it.shotId)}` : capFirst(itemWords(doc, it))
  const problem = checked?.problems?.[0]
  const show = () => {
    // The frame is outlined with CHECK on its storyboard (cards.tsx FrameTile): the storyboard is selected and in view.
    if (it.kind === 'frame' && storyboardId) {
      const c = producerCanvas.get()
      if (c) c.focus({ kind: 'storyboard', id: storyboardId })
      else canvasActions.fitTo({ kind: 'storyboard', id: storyboardId })
    }
    else if (shown) producerCanvas.get()?.reveal([shown.job])
  }
  return (
    <div className="pb-flag">
      {url ? <img src={url} alt="" /> : <span className="pb-flagpic" />}
      <p>
        <b>{what} needs you.</b> {problem ? `"${problem}" ` : ''}{redoFailed ? 'Making it again with that note did not work, so the first one is kept.' : 'Made again once with that note and still wrong.'}{' '}
        <button type="button" className="btn link xs" onClick={show}>Show me</button>
      </p>
    </div>
  )
}
