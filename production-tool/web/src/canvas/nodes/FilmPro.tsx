// "Make it for me" on the Film card (Pro mode; features/pt-producer.clan, mock producer-v1): the button with its Pro tag,
// off with the reason when nothing is linked, busy while the box shows the steps; while the Producer works, one line
// saying what it is doing; stopped, Carry on; done, Continue to clips. The run is jobs/producer.ts; its box ui/ProducerBox.

import { useState } from 'react'
import { useConfig, useDoc, useJobsTick, useServices, useUi } from '../../app/context'
import { carryOn, clipsBlocked, continueToClips, openProducer, producerBlocked, producerDoing, producerOn, producerProgress, producerView, reopenLast, stagesOf } from '../../jobs/producer'
import { AtWork } from './cards'
import { producerCanvas } from '../../jobs/producerCanvas'

const stop = (e: React.PointerEvent) => e.stopPropagation()
/** The room the Producer's box takes at the right of the screen (.updatebox: 360 px wide, 20 px from the edge, a gap). */
const BOX_PX = 410

/** The foot of the Film card, when the flag is on. */
/** `steps`: the step controls are on (features/pt-step-controls.clan): Make it for me is the steps chained, to the film by
 *  default, and a step run (Make the storyboard, Make clips) is not this button's. */
export function FilmPro({ videoId, steps = false }: { videoId: string; steps?: boolean }) {
  useJobsTick()
  const { config } = useConfig()
  const doc = useDoc()
  const ui = useUi()
  const services = useServices()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (!producerOn(config)) return null
  const run = ui.producer?.videoId === videoId && (ui.producer.step ?? 'film') === 'film' ? ui.producer : undefined
  const act = (fn: () => unknown) => async () => {
    setBusy(true)
    setError(null)
    try { await fn() } catch (e) { setError(e instanceof Error ? e.message : 'That did not start.') } finally { setBusy(false) }
  }
  const pro = <span className="pro-tag">Pro</span>
  const err = error && <span className="film-pro-why" role="alert">{error}</span>
  if (!run) {
    // The Update box waits on the person (canvas v2): say where, not that an update runs.
    const waiting = ui.following?.reviewing && !ui.following.cancel
    const why = waiting
      ? 'Waiting for you in the box.'
      : producerBlocked(doc, ui, videoId)
    // The last run's report stays until a new run starts (live test 2026-12-11: Continue to clips lost it).
    const last = ui.producerLast?.videoId === videoId && !ui.producer
    return (
      <div className="film-pro">
        <span className="film-pro-row">
        <button type="button" className="btn sm primary" disabled={!!why || busy} title={why ?? 'The Producer writes, plans, makes the cast and sets and draws every frame, then stops before clips'}
          onPointerDown={stop} onClick={act(() => {
            openProducer(services, videoId, { steps })
            // The box docks bottom right: the Film moves clear of it (the box's width and its margin).
            producerCanvas.get()?.revealClear({ kind: 'video', id: videoId }, BOX_PX)
          })}>Make it for me {pro}</button>
        {last && <button type="button" className="btn link xs" onPointerDown={stop} onClick={() => reopenLast(services, videoId)}>See the last run</button>}
        </span>
        {why && <span className="film-pro-why">{why}</span>}
        {err}
      </div>
    )
  }
  if (run.reviewing) {
    return (
      <div className="film-pro">
        <button type="button" className="btn sm primary busy" disabled aria-busy="true">Make it for me {pro}</button>
        <span className="film-pro-why">Waiting for you: check what it will do, then Go.</span>
      </div>
    )
  }
  const v = producerView(doc, run)
  if (run.stopped) {
    const at = v.frames.length ? `Stopped after frame ${v.drawn} of ${v.frames.length}.` : 'Stopped.'
    return (
      <div className="film-pro">
        <button type="button" className="btn sm" disabled={busy} onPointerDown={stop} onClick={act(() => carryOn(services))}>Carry on making it</button>
        <span className="film-pro-why">{run.stopped.reason ? `Stopped: ${run.stopped.reason}` : at}</span>
        {err}
      </div>
    )
  }
  if (run.stage === 'done' && stagesOf(run).includes('clips')) {
    // Make it for me to the film (features/pt-step-controls.clan): the clips were its own stage, so no Continue to clips;
    // Make clips beside it films any left.
    return (
      <div className="film-pro">
        <span className="step-done">✓ {v.filmed} of {v.clips} {v.clips === 1 ? 'clip' : 'clips'} filmed</span>
        <span className="film-pro-why">{v.filmed >= v.clips ? 'The film is made.' : 'Make clips films the rest.'}</span>
      </div>
    )
  }
  if (run.stage === 'done') {
    const why = clipsBlocked(doc, run)
    const n = v.flagged.length
    return (
      <div className="film-pro">
        <button type="button" className="btn sm primary" disabled={busy || !!why} title={why ?? undefined} onPointerDown={stop} onClick={act(() => continueToClips(services, config))}>Continue to clips</button>
        {/* Never "checked" for a picture no check ran on (live round 5: four frames unchecked on a usage limit). */}
        <span className="film-pro-why">{why ?? ([n ? `${n} ${n === 1 ? 'picture' : 'pictures'} flagged for you to check.` : '', v.unchecked ? `${v.unchecked} not checked.` : ''].filter(Boolean).join(' ') || 'Every picture is made and checked.')}</span>
        {err}
      </div>
    )
  }
  // A clear making state (canvas v2): what it does now, how far it is, and what comes next.
  const p = producerProgress(doc, run)
  return (
    <div className="film-pro making">
      <AtWork agent="dex" line={run.cancel ? 'The Producer stops after the job running now' : `The Producer is ${producerDoing(doc, run)}`} />
      <span className="film-pro-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(p.share * 100)}><b style={{ width: `${Math.round(p.share * 100)}%` }} /></span>
      {p.words && <span className="film-pro-why">{p.words}</span>}
    </div>
  )
}
