// The drawing under the plan, in the room's Refs tab (features/set-underlay.clan): what it is, its scale (two clicks
// on a known length, or its whole width typed), where its middle is and how it is turned, how strongly it shows,
// Show, Lock and Remove. Every control here works from the keyboard; every change is one undo step (underlay.ts).

import { useState } from 'react'
import type { Field } from './fields'
import { NumberInput } from './Inspector'
import { fmt } from './model'
import { isCalibrated, underlaySize, underlayWords, withWidth, type SetUnderlay } from './underlay'
import { useBlobUrl } from '../ui/hooks'

export interface UnderlayActions {
  /** Write the drawing as changed: one step, named for Undo. */
  change(next: SetUnderlay, words: string): void
  remove(): void
  /** Start (or stop) setting the scale by two clicks on the plan. */
  scale(on: boolean): void
  /** Show an opacity while the slider moves, before it is written (null: as saved). */
  previewOpacity(v: number | null): void
}

const WIDTH: Field = { t: 'num', size: true, lo: 0.01, hi: 100000, unit: 'm' }
const COORD: Field = { t: 'num', lo: -100000, hi: 100000, unit: 'm', coord: true }
const ANGLE: Field = { t: 'num', lo: -1e9, hi: 1e9, unit: 'degrees' }

export function UnderlayPanel({ under, scaling, plan, actions }: {
  under: { u: SetUnderlay; asset: string; name: string }
  /** The scale is being set by clicks now. */
  scaling: boolean
  /** The Plan view is showing (the drawing is drawn only there). */
  plan: boolean
  actions: UnderlayActions
}) {
  const { u, name } = under
  const url = useBlobUrl(under.asset)
  const [draft, setDraft] = useState<number | null>(null)
  const shown = !u.hidden, locked = !!u.locked
  const opacity = Math.round((draft ?? u.opacity ?? 1) * 100)
  const commitOpacity = () => {
    if (draft === null) return
    const v = draft
    setDraft(null)
    actions.previewOpacity(null)
    if (Math.abs(v - (u.opacity ?? 1)) > 0.001) actions.change({ ...u, opacity: v }, 'change how strongly the drawing shows')
  }
  return (
    <section className="su" aria-label="Drawing under the plan" data-set-underlay-panel="">
      <div className="sl-ghead static"><span>Drawing under the plan</span></div>
      <div className="su-head">
        <span className="su-pic">{url ? <img src={url} alt="" draggable={false} /> : null}</span>
        <span className="su-what"><b>{name}</b><span className="pt-mono faint" data-set-underlay-size="">{underlayWords(u)}</span></span>
      </div>
      <p className={`su-note ${isCalibrated(u) ? '' : 'todo'}`} data-set-underlay-scale="">
        {isCalibrated(u) ? `To scale: set from a length of ${fmt(u.cal!.m)} m.` : 'Not to scale yet. Set the scale, so what you trace is the real size.'}
      </p>
      {!plan && <p className="su-note">The drawing shows in Plan view only. It is never in Orbit, a shot or anything you send.</p>}
      {scaling
        ? <button type="button" className="btn sm" onClick={() => actions.scale(false)}>Stop setting the scale</button>
        : <button type="button" className={`btn sm ${isCalibrated(u) ? '' : 'primary'}`} title="Click the two ends of a length you know on the drawing, then type how long it is"
          onClick={() => actions.scale(true)}>{isCalibrated(u) ? 'Set the scale again' : 'Set the scale'}</button>}
      <div className="si-row"><span className="si-label" title="How wide the whole drawing is on the ground">Width</span>
        <div className="si-ctl"><NumberInput value={underlaySize(u)[0]} field={WIDTH} unit="m" label="Width of the drawing on the ground"
          onCommit={(v) => { const next = v ? withWidth(u, v) : null; if (next) actions.change(next, 'set the width of the drawing') }} /></div>
      </div>
      <div className="si-row"><span className="si-label" title="Where the middle of the drawing is on the site, in metres (X east, Z south)">Middle</span>
        <div className="si-ctl si-pair">
          <span className="si-pairpart"><i className="si-axis">X</i><NumberInput value={u.at[0]} field={COORD} label="Drawing middle X, in metres"
            onCommit={(v) => v !== undefined && actions.change({ ...u, at: [v, u.at[1]] }, 'move the drawing')} /></span>
          <span className="si-pairpart"><i className="si-axis">Z</i><NumberInput value={u.at[1]} field={COORD} label="Drawing middle Z, in metres"
            onCommit={(v) => v !== undefined && actions.change({ ...u, at: [u.at[0], v] }, 'move the drawing')} /></span>
        </div>
      </div>
      <div className="si-row"><span className="si-label" title="Degrees, anticlockwise on the plan, as an item turns">Turn</span>
        <div className="si-ctl"><NumberInput value={u.yaw ?? 0} field={ANGLE} unit="°" label="Turn the drawing"
          onCommit={(v) => actions.change({ ...u, yaw: v ?? 0 }, 'turn the drawing')} /></div>
      </div>
      <div className="si-row"><span className="si-label">Opacity</span>
        <div className="si-ctl">
          <input className="su-range" type="range" min={10} max={100} step={5} value={opacity} aria-label="Opacity of the drawing" aria-valuetext={`${opacity}%`}
            onChange={(e) => { const v = Number(e.target.value) / 100; setDraft(v); actions.previewOpacity(v) }}
            onPointerUp={commitOpacity} onKeyUp={commitOpacity} onBlur={commitOpacity} />
          <span className="pt-mono faint su-pct">{opacity}%</span>
        </div>
      </div>
      <label className="su-switch">
        <button type="button" role="switch" aria-checked={shown} className={`si-switch ${shown ? 'on' : ''}`} aria-label="Show the drawing"
          onClick={() => actions.change({ ...u, hidden: shown }, shown ? 'hide the drawing' : 'show the drawing')}><i /></button>
        <span>Show the drawing</span>
      </label>
      <label className="su-switch">
        <button type="button" role="switch" aria-checked={locked} className={`si-switch ${locked ? 'on' : ''}`} aria-label="Lock the drawing in place"
          onClick={() => actions.change({ ...u, locked: !locked }, locked ? 'unlock the drawing' : 'lock the drawing')}><i /></button>
        <span>{locked ? 'Locked in place' : 'Lock in place, so a drag can’t move it'}</span>
      </label>
      {!locked && shown && <p className="su-note">Drag the drawing on the plan to move it. Lock it when it sits right.</p>}
      <button type="button" className="btn sm ghost su-remove" onClick={() => actions.remove()}>Remove the drawing</button>
    </section>
  )
}

/** The scale being set, over the view: what to click next, then the length to type. */
export function ScaleSteps({ points, onSet, onCancel }: { points: number; onSet(metres: number): boolean; onCancel(): void }) {
  const [text, setText] = useState('')
  const [bad, setBad] = useState(false)
  const submit = () => {
    const m = Number(text.replace(',', '.').replace(/[^0-9.]/g, ''))
    if (!(Number.isFinite(m) && m > 0) || !onSet(m)) setBad(true)
  }
  return (
    <div className="sv-cal pt-panel" role="group" aria-label="Set the scale of the drawing" data-set-scale="">
      {points < 2
        ? <span role="status">{points === 0 ? 'Click one end of a length you know on the drawing.' : 'Now click the other end.'}</span>
        : (
          <form onSubmit={(e) => { e.preventDefault(); submit() }}>
            <label htmlFor="sv-cal-m">How long is that in real life?</label>
            <span className={`si-num ${bad ? 'invalid' : ''}`}>
              <input id="sv-cal-m" type="text" inputMode="decimal" autoFocus value={text} aria-invalid={bad || undefined} aria-describedby={bad ? 'sv-cal-err' : undefined}
                onChange={(e) => { setText(e.target.value); setBad(false) }} />
              <i className="si-unit">m</i>
            </span>
            <button type="submit" className="btn sm primary">Set the scale</button>
            {bad && <span id="sv-cal-err" className="si-err" role="alert">Type a length in metres, above 0. If the two points are the same spot, click them again.</span>}
          </form>
        )}
      <button type="button" className="btn sm ghost" onClick={onCancel}>Cancel</button>
    </div>
  )
}
