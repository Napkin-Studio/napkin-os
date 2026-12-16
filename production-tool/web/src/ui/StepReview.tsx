// Before Go, in the Producer's box, for a step run (Make the storyboard, Make the clips) and Make it for me with the step
// controls (features/pt-step-controls.clan; mock pt-step-controls-v1 sb-go, film-on, make-go): the step's Claude decides,
// what it will make counted where it is known (no prices), the steps or each clip, and for Make it for me where it stops
// (Make the film too, ticked; Stop at the frames, the opt-out). The run itself: jobs/producer.ts.

import type { ReactNode } from 'react'
import { useDoc, useServices } from '../app/context'
import type { ProductionDocument } from '../contracts/types'
import type { ProducerRun } from '../doc/ui'
import { updateDoc } from '../doc/store'
import { setDecides } from '../jobs/decides'
import { continuityOn } from '../jobs/frames'
import { filmInputs, goProducer, plainWords, runSeconds, setStopAt, stagesOf, stepCounts, stopProducer, usedWords, type ProducerRow, type StepCounts } from '../jobs/producer'
import { currentFrame, scriptOfStoryboard, scriptText, shotsOf, storyboardOfVideo, takesOf } from '../model/selectors'
import { useBlobUrl } from './hooks'

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** Where a running step stops, in the box's last line (mock sb-running, film-on). */
export function StopLine({ run }: { run: ProducerRun }) {
  if (run.step === 'storyboard') return <><b>Stops after the frames.</b> What is made lands left of this box.</>
  if (stagesOf(run).includes('clips')) return <><b>Stops after the film.</b> Stop works at any point; what is made stays.</>
  return 'Stops before clips.'
}

export function StepRow({ r }: { r: ProducerRow }) {
  return (
    <li className={`pb-step ${r.state}`}>
      <span className="pb-st" aria-hidden="true">{r.state === 'done' ? '✓' : r.state === 'flag' ? '!' : r.state === 'now' ? <span className="pb-spin" /> : ''}</span>
      <b>{r.title}</b>
      {r.sub && <span className="pb-sub">{r.sub}</span>}
    </li>
  )
}

/** One count before Go: the number, or the word for when it is known. */
function Tile({ n, word, label, later = false }: { n?: number; word?: string; label: string; later?: boolean }) {
  return (
    <div className={`pb-tile${later ? ' later' : ''}${n === 0 ? ' zero' : ''}`}>
      <b>{n ?? word}</b>
      <span>{label}</span>
    </div>
  )
}

/** The step's Claude decides inside its box: turned off here, the box closes and the node's switch is off, so its button
 *  is today's direct press again. */
function BoxSwitch({ run, busy }: { run: ProducerRun; busy: boolean }) {
  const services = useServices()
  const kind = run.step === 'video' ? 'video' : 'storyboard'
  const id = run.step === 'video' ? run.videoId : run.storyboardId
  const words = run.step === 'video'
    ? 'Makes what each clip needs and picks each clip\'s model. A model you picked is kept.'
    : 'How many shots, and any references they need. Turn off to set the number and use only what is linked.'
  const off = async () => {
    await stopProducer(services)
    if (id) await updateDoc(services.doc, (d) => setDecides(d, kind, id, false), 'turn Claude decides off')
  }
  return (
    <div className="pb-switch">
      <button type="button" role="switch" className="pt-switch" aria-checked="true" aria-labelledby="pb-switch-label" disabled={busy}
        title="Turn off: the box closes, and the button makes only what you ask for" onClick={() => void off()} />
      <span><b id="pb-switch-label">Claude decides</b><small>{words}</small></span>
    </div>
  )
}

/** A shot's clip before Go (mock film-on): its frame, its camera and length, its words, and whose model it is made on. */
function ClipRow({ doc, shotId, n, ask }: { doc: ProductionDocument; shotId: string; n: number; ask: boolean }) {
  const shot = doc.shots[shotId]
  const url = useBlobUrl(currentFrame(doc, shot)?.asset)
  const filmed = takesOf(doc, shotId).length > 0
  return (
    <li className="pb-clip">
      {url ? <img src={url} alt="" /> : <span className="pb-noframe">no frame</span>}
      <span>
        <b>Clip {n}</b> <span className="pt-mono">{shot.camera?.size?.replace(/_/g, ' ')} · {shot.duration_s} s</span>
        <span className="pb-clipw">{plainWords(doc, shot.action ?? '')}</span>
        <span className="pb-clipm">{filmed ? 'Filmed: kept' : ask ? 'You pick the model at this clip' : <><b>Claude picks</b> the model</>}{!url && !filmed ? ' · its frame is drawn first' : ''}</span>
      </span>
    </li>
  )
}

export function StepReview({ run, busy, act, err, title }: { run: ProducerRun; busy: boolean; act: (fn: () => unknown) => () => Promise<void>; err: ReactNode; title: string }) {
  const services = useServices()
  const doc = useDoc()
  const c: StepCounts = stepCounts(doc, run, continuityOn(services))
  const sbId = run.storyboardId ?? storyboardOfVideo(doc, run.videoId)?.id
  const sb = sbId ? doc.storyboards[sbId] : undefined
  // The length the linked line or brief states, when the person set none (final click-through 2026-12-12), else the chain's.
  const targetS = runSeconds(doc, run)
  const f = filmInputs(doc, run.videoId)
  const yours = f.pictures.slice(0, 2).join(', ')
  const script = sbId ? scriptOfStoryboard(doc, sbId) : undefined
  const lines = script ? scriptText(doc, script.id).split('\n').filter((l) => l.trim()).length : 0
  const go = <button type="button" className="btn sm primary" disabled={busy} onClick={act(() => goProducer(services))}>Go</button>
  const cancel = <button type="button" className="btn sm ghost" disabled={busy} onClick={act(() => stopProducer(services))} title="Make nothing">Cancel</button>
  const ask = (on: boolean) => setStopAt(services, 'film', on)
  if (run.step === 'video') {
    const shots = sbId ? shotsOf(doc, sbId).filter((s) => s.kind !== 'end_card') : []
    return (
      <>
        <BoxSwitch run={run} busy={busy} />
        <div className="pb-tiles">
          <Tile n={c.clips} label={c.clips === 1 ? 'clip' : 'clips'} />
          <Tile n={c.references} label={c.references === 1 ? 'picture to make' : 'pictures to make'} later={!!c.references} />
          <Tile n={c.frames} label="frames to draw" />
          <Tile n={c.checks} label={c.checks === 1 ? 'check, free' : 'checks, free'} />
        </div>
        <ol className="pb-clips">{shots.map((s, i) => <ClipRow key={s.id} doc={doc} shotId={s.id} n={i + 1} ask={!!run.askEachClip} />)}</ol>
        <label className="pb-ask"><input type="checkbox" checked={!!run.askEachClip} disabled={busy} onChange={(e) => ask(e.target.checked)} /> Ask me at each clip</label>
        <div className="pb-stopline"><b>Then the ad is cut from the clips.</b> Stops after the film.</div>
        {err}
        <div className="row wrap pb-acts">{cancel}{go}</div>
      </>
    )
  }
  if (run.step === 'storyboard') {
    const has = sb ? shotsOf(doc, sb.id).length : 0
    return (
      <>
        <BoxSwitch run={run} busy={busy} />
        <div className="pb-tiles">
          <Tile n={has ? c.shots : undefined} word="Claude" label={has ? 'shots' : `shots, for ${targetS} s`} />
          <Tile n={c.references} word="After the plan" label="references to make" later />
          <Tile n={has ? c.frames : undefined} word="1 a shot" label="frames" />
          <Tile n={c.checks} word="1 a picture" label="checks, free" />
        </div>
        <ol className="pb-plan">
          <StepRow r={{ key: 'plan', state: 'wait', title: 'Plan the shots', sub: has ? 'The shots there are used as they are.' : `From the script's ${plural(lines, 'line')}. Claude decides how many.` }} />
          <StepRow r={{ key: 'cast', state: 'wait', title: 'Make the references it needs', sub: `For each person and place no linked picture covers.${yours ? ` Uses yours: ${yours}.` : ''}` }} />
          <StepRow r={{ key: 'frames', state: 'wait', title: 'Draw every frame', sub: 'Each checked by Claude; one redo, then flagged for you.' }} />
        </ol>
        <div className="pb-stopline"><b>Stops after the frames.</b> Counts fill in as soon as the shots are planned. Clips are the Film&rsquo;s step.</div>
        {err}
        <div className="row wrap pb-acts">{cancel}{go}</div>
      </>
    )
  }
  // Make it for me, the steps chained (mock make-go): where it stops is chosen here, the film by default.
  const toFilm = run.stopAt !== 'frames'
  return (
    <>
      <div className="pb-tiles">
        <Tile word="Claude" label={`shots, for ${targetS} s`} />
        <Tile word="After the plan" label="references" later />
        <Tile word="1 a shot" label="frames" />
        {toFilm && <Tile word="1 a shot" label="clips" later />}
      </div>
      <ol className="pb-plan">
        <StepRow r={{ key: 'sb', state: 'wait', title: 'The storyboard', sub: `${f.scriptId ? 'Plan the shots' : 'Write the script, plan the shots'}, make the references, draw and check every frame. Claude decides.` }} />
        {toFilm && <StepRow r={{ key: 'film', state: 'wait', title: 'The clips and the film', sub: 'Make what each clip needs, film every shot on the model Claude picks, then cut the ad.' }} />}
      </ol>
      <div className="pb-where" role="group" aria-label="Where it stops">
        <div className="lbl">Where it stops</div>
        <label className={`pb-choice${toFilm ? ' on' : ''}`}>
          <input type="checkbox" checked={toFilm} disabled={busy} onChange={() => setStopAt(services, toFilm ? 'frames' : 'film')} />
          <span><b>Make the film too</b><small>Clips and the ad, right after the frames.</small></span>
        </label>
        {toFilm && <label className="pb-ask"><input type="checkbox" checked={!!run.askEachClip} disabled={busy} onChange={(e) => ask(e.target.checked)} /> Ask me at each clip</label>}
        <label className={`pb-choice${toFilm ? '' : ' on'}`}>
          <input type="checkbox" checked={!toFilm} disabled={busy} onChange={() => setStopAt(services, toFilm ? 'frames' : 'film')} />
          <span><b>Stop at the frames</b><small>See the frames first; make the clips later.</small></span>
        </label>
      </div>
      <div className="pb-stopline">{usedWords(f) || `For ${title}.`} Counts fill in once the shots are planned. Stop works at any point; what is made stays.</div>
      {err}
      <div className="row wrap pb-acts">{cancel}{go}</div>
    </>
  )
}
