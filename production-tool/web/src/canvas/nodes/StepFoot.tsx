// The step's foot on the Storyboard and Film cards (features/pt-step-controls.clan, flags.stepControls; mock
// pt-step-controls-v1 card-on, card-off, sb-go, sb-running, sb-done, film-on, film-off, make-go): the step's one switch,
// "Claude decides", kept on the node, and the step's button. On, the button opens the step's run (jobs/producer.ts
// openStep: the box counts what it will make, nothing until Go); off, it is today's direct press. While a run works on
// the node the switch is held and the foot says what it is doing.

import { useState, type ReactNode } from 'react'
import { useConfig, useDoc, useJobsTick, useServices, useUi } from '../../app/context'
import { updateDoc } from '../../doc/store'
import { decidesOn, setDecides } from '../../jobs/decides'
import { startFollow } from '../../jobs/follow'
import { countBlocked, planOrJoin } from '../../jobs/plan'
import { carryOn, openStep, producerBusy, producerDoing, producerProgress, producerView, stepBlocked } from '../../jobs/producer'
import { producerCanvas } from '../../jobs/producerCanvas'
import { countFits } from '../../lib/shots'
import { currentFrame, scriptOfStoryboard, scriptText, shotsOf, storyboardOfVideo, takesOf } from '../../model/selectors'
import { ShotsPicker } from '../../stages/ShotsPicker'
import { setShotCount, setTarget } from '../../stages/storyboardEdits'
import { needsFrame } from '../../jobs/frames'
import { AtWork } from './cards'
import { FilmPro } from './FilmPro'

const stop = (e: React.PointerEvent) => e.stopPropagation()
/** The room the run's box takes at the right of the screen (as FilmPro). */
const BOX_PX = 410

/** The switch on a card (the node-sized .pt-switch) with its words. */
function CardSwitch({ on, held, words, onChange }: { on: boolean; held?: string; words: string; onChange: (on: boolean) => void }) {
  return (
    <span className="step-row">
      <button type="button" role="switch" className="pt-switch" aria-checked={on} aria-label="Producer decides" disabled={!!held}
        title={held ?? (on ? 'Turn off: the button makes only what you ask for' : 'Turn on: the Producer decides what the step needs')}
        onPointerDown={stop} onClick={() => onChange(!on)} />
      <span className="step-words"><b>Producer decides</b><small>{held ?? words}</small></span>
    </span>
  )
}

function useAct() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const act = (fn: () => unknown) => async () => {
    setBusy(true)
    setError(null)
    try { await fn() } catch (e) { setError(e instanceof Error ? e.message : 'That did not start.') } finally { setBusy(false) }
  }
  return { busy, error, act }
}

/** A run's state on its card: waiting at Go, making (with the bar), stopped (Carry on), or done (the step's result). */
function RunLine({ waiting, doing, share, words, stopped, done }: { waiting?: string; doing?: string; share?: number; words?: string; stopped?: ReactNode; done?: ReactNode }) {
  if (waiting) return <AtWork agent="dex" line={waiting} />
  if (stopped) return <>{stopped}</>
  if (done) return <>{done}</>
  return (
    <span className="step-making">
      <AtWork agent="dex" line={doing ?? 'Making'} />
      <span className="film-pro-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((share ?? 0) * 100)}><b style={{ width: `${Math.round((share ?? 0) * 100)}%` }} /></span>
      {words && <span className="film-pro-why">{words}</span>}
    </span>
  )
}

/** The Storyboard card's foot: the storyboard step. */
export function StoryboardFoot({ sbId }: { sbId: string }) {
  useJobsTick()
  const doc = useDoc()
  const ui = useUi()
  const services = useServices()
  const { busy, error, act } = useAct()
  const sb = doc.storyboards[sbId]
  if (!sb) return null
  const on = decidesOn(doc, 'storyboard', sbId)
  const shots = shotsOf(doc, sbId)
  const drawn = shots.filter((s) => s.kind !== 'end_card')
  const framed = drawn.filter((s) => !needsFrame(s) || !!currentFrame(doc, s)).length
  const run = ui.producer
  const here = run && (run.storyboardId === sbId || (!run.storyboardId && !!run.videoId && storyboardOfVideo(doc, run.videoId)?.id === sbId)) ? run : undefined
  const mine = here?.step === 'storyboard' ? here : undefined
  // Make it for me holds the storyboard while it runs (mock make-go: "On for the whole run").
  const whole = here && here.step !== 'storyboard' && (producerBusy(here) || here.reviewing) ? here : undefined
  const held = whole ? 'On for the whole run' : mine && (mine.reviewing || producerBusy(mine)) ? 'Held while the step runs' : undefined
  const flip = (next: boolean) => void updateDoc(services.doc, (d) => setDecides(d, 'storyboard', sbId, next), next ? 'turn Producer decides on' : 'turn Producer decides off')
  const picker = (
    <ShotsPicker count={sb.shot_count} targetS={sb.target_s ?? 15} clip={{}} decides={on} busy={!!held}
      onPick={(n) => void updateDoc(services.doc, (d) => setShotCount(d, sbId, n), n === null ? 'set the shots to Auto' : `set the shots to ${n}`)}
      onLength={(s) => void updateDoc(services.doc, (d) => setTarget(d, s), `set the storyboard length to ${s} s`)} />
  )
  const err = error && <span className="film-pro-why" role="alert">{error}</span>
  let action: ReactNode
  if (whole) {
    action = <><button type="button" className="btn sm primary" disabled>Make the storyboard</button><span className="film-pro-why">Make it for me is making this film.</span></>
  } else if (mine) {
    const v = producerView(doc, mine)
    const p = producerProgress(doc, mine)
    action = <RunLine
      waiting={mine.reviewing ? 'Waiting for you: check what it will make, then Go' : undefined}
      doing={mine.cancel ? 'Stopping after the picture being made now' : `The Producer is ${producerDoing(doc, mine)}`} share={p.share} words={p.words}
      stopped={mine.stopped ? <><button type="button" className="btn sm" disabled={busy} onPointerDown={stop} onClick={act(() => carryOn(services))}>Carry on</button>
        <span className="film-pro-why">{mine.stopped.reason ? `Stopped: ${mine.stopped.reason}` : `Stopped. ${v.drawn} of ${v.frames.length} frames made; they stay.`}</span></> : undefined}
      done={mine.stage === 'done' ? <><span className="step-done">✓ {v.drawn || framed} {(v.drawn || framed) === 1 ? 'frame' : 'frames'} drawn</span><span className="film-pro-why">Stopped after the frames. Clips are the Film&rsquo;s step.</span></> : undefined} />
  } else if (on) {
    const why = stepBlocked(doc, ui, 'storyboard', sbId)
    action = (
      <span className="step-act">
        <button type="button" className="btn sm primary" disabled={!!why || busy} title={why ?? 'The Producer decides how many shots, makes the references they need, draws and checks every frame, then stops'}
          onPointerDown={stop} onClick={act(() => {
            openStep(services, 'storyboard', sbId)
            producerCanvas.get()?.revealClear({ kind: 'storyboard', id: sbId }, BOX_PX)
          })}>Make the storyboard</button>
        <span className="film-pro-why">{why ?? (framed && framed === drawn.length ? 'Every frame is drawn.' : 'Draws every frame, then stops. Nothing is made until Go.')}</span>
      </span>
    )
  } else if (!shots.length) {
    const script = scriptOfStoryboard(doc, sbId)
    const why = !script || !scriptText(doc, script.id).trim() ? 'Write the script first.' : countBlocked(doc, sbId) ?? null
    const fit = sb.shot_count ? countFits(sb.shot_count, sb.target_s ?? 15) : undefined
    action = (
      <span className="step-act">
        <button type="button" className="btn sm primary" disabled={!!why || busy} title={why ?? undefined} onPointerDown={stop}
          onClick={act(() => planOrJoin(services, { storyboardId: sbId }))}>{busy ? 'Planning…' : 'Plan shots'}</button>
        <span className="film-pro-why">{why && fit && !fit.ok ? fit.head : `${sb.shot_count ? `${sb.shot_count} shots` : 'Shots as the script has them'} in ${sb.target_s ?? 15} s · no new references`}</span>
      </span>
    )
  } else {
    action = <><span className="step-done">✓ {framed} of {drawn.length} frames drawn</span><span className="film-pro-why">{framed < drawn.length ? 'Open the storyboard to draw the rest.' : 'Clips are the Film’s step.'}</span></>
  }
  return (
    <div className="step-foot" onPointerDown={stop}>
      <span className="step-top">
        <CardSwitch on={on} held={held} words={on ? 'How many shots, and the references it needs' : 'Off: only what you set and link'} onChange={flip} />
        {picker}
      </span>
      <span className="step-act-row">{action}</span>
      {err}
    </div>
  )
}

/** The Film card's foot: the video step (Make clips), and Make it for me (the steps chained) when Pro mode is on. */
export function FilmFoot({ videoId, pro }: { videoId: string; pro: boolean }) {
  useJobsTick()
  const doc = useDoc()
  const ui = useUi()
  const services = useServices()
  const { config } = useConfig()
  const { busy, error, act } = useAct()
  if (!doc.videos[videoId]) return null
  const on = decidesOn(doc, 'video', videoId)
  const sb = storyboardOfVideo(doc, videoId)
  const shots = sb ? shotsOf(doc, sb.id).filter((s) => s.kind !== 'end_card') : []
  const filmed = shots.filter((s) => takesOf(doc, s.id).length > 0).length
  const run = ui.producer
  const here = run && run.videoId === videoId ? run : undefined
  const mine = here?.step === 'video' ? here : undefined
  const whole = here && (here.step ?? 'film') === 'film' && (producerBusy(here) || here.reviewing) ? here : undefined
  const stepHere = here?.step === 'storyboard' && (producerBusy(here) || here.reviewing) ? here : undefined
  const held = whole ? 'On for the whole run' : mine && (mine.reviewing || producerBusy(mine)) ? 'Held while the step runs' : undefined
  const flip = (next: boolean) => void updateDoc(services.doc, (d) => setDecides(d, 'video', videoId, next), next ? 'turn Producer decides on' : 'turn Producer decides off')
  const err = error && <span className="film-pro-why" role="alert">{error}</span>
  let line: ReactNode = null
  let clipsWhy: string | null = null
  if (mine) {
    const v = producerView(doc, mine)
    const p = producerProgress(doc, mine)
    line = <RunLine waiting={mine.reviewing ? 'Waiting for you: check the counts, then Go' : undefined}
      doing={mine.cancel ? 'Stopping after the clip being made now' : `The Producer is ${producerDoing(doc, mine)}`} share={p.share} words={p.words}
      stopped={mine.stopped ? <><button type="button" className="btn sm" disabled={busy} onPointerDown={stop} onClick={act(() => carryOn(services))}>Carry on</button>
        <span className="film-pro-why">{mine.stopped.reason ? `Stopped: ${mine.stopped.reason}` : `Stopped. ${v.filmed} of ${v.clips} clips made; they stay.`}</span></> : undefined}
      done={mine.stage === 'done' ? <span className="step-done">✓ {v.filmed} {v.filmed === 1 ? 'clip' : 'clips'} made{v.filmed >= v.clips ? ' · ad cut' : ''}</span> : undefined} />
    clipsWhy = 'The Producer is making the clips.'
  } else if (stepHere) {
    clipsWhy = 'Waits for the storyboard step’s frames.'
  } else if (whole) {
    clipsWhy = 'Make it for me is making this film.'
  } else if (!shots.length) {
    clipsWhy = 'No shots yet: make the storyboard first.'
  } else if (ui.following) {
    clipsWhy = ui.following.reviewing ? 'Waiting for you in the box.' : 'An update is running on this film.'
  } else if (on) {
    clipsWhy = stepBlocked(doc, ui, 'video', videoId)
  }
  const makeClips = async () => {
    if (on) {
      openStep(services, 'video', videoId)
      producerCanvas.get()?.revealClear({ kind: 'video', id: videoId }, BOX_PX)
      return
    }
    // Off: today's press, the update box with every clip not made yet, each from what is there and linked.
    await startFollow(services, config, { steer: true, scope: { kind: 'unmade', words: true } })
  }
  return (
    <div className="step-foot film" onPointerDown={stop}>
      <CardSwitch on={on} held={held} words={on ? 'Makes what each clip needs' : 'Off: only what is there and linked'} onChange={flip} />
      {!mine && (
        <span className="step-act-row">
          <button type="button" className={`btn sm ${whole ? '' : 'primary'}`} disabled={!!clipsWhy || busy} title={clipsWhy ?? (on ? 'The Producer makes what each clip needs, picks each clip’s model, then the clips and the ad' : 'The clips from what is there and linked')}
            onPointerDown={stop} onClick={act(makeClips)}>{shots.length && filmed >= shots.length ? 'Make clips again' : 'Make clips'}</button>
        </span>
      )}
      {line}
      {!mine && clipsWhy && (shots.length > 0 || !!stepHere) && <span className="film-pro-why">{clipsWhy}</span>}
      {err}
      {pro && !mine && <FilmPro videoId={videoId} steps />}
    </div>
  )
}
