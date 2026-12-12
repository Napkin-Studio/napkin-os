// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The tour's overlay: a dim layer, a spotlight cut-out, the bubble, and the picture shown when the real
// element is not on screen. It catches every pointer, so nothing under it (the page, the frame) is touched.

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { StepView } from './machine'
import { PAD, SHEET_BELOW, padded, place, placeOnStill, scaleRect, stillBox, type Placed, type Size } from './place'
import type { Rect, Still } from './types'
import { W } from './words'

/** What is known about where the step's element is: not asked yet, not on screen, or here. */
export type Live = 'pending' | null | Rect

export interface OverlayProps {
  view: StepView
  live: Live
  /** The picture for this step, when there is one in STILLS. */
  still?: Still
  /** The name of the screen, when STILLS has none. */
  stillKey?: string
  viewport: Size
  onNext: () => void
  onBack: () => void
  onSkip: () => void
}

const DEFAULT_BUBBLE: Size = { w: 340, h: 200 }

export function Spot({ rect, round, pro, onNext }: { rect: Rect; round?: boolean; pro: boolean; onNext: () => void }) {
  const p = padded(rect, PAD)
  return (
    <button type="button" className="tour-spot" data-testid="tour-spot" data-pro={pro || undefined} data-round={round || undefined}
      tabIndex={-1} aria-label={W.nextStep} onClick={onNext}
      style={{ left: p.x, top: p.y, width: p.w, height: p.h }} />
  )
}

/** The step's picture at its place on the view, with a plain panel naming the screen when there is none. */
export function Picture({ still, name, viewport, children }: { still?: Still; name: string; viewport: Size; children?: React.ReactNode }) {
  const [broken, setBroken] = useState(false)
  const box = stillBox(viewport)
  const alt = still?.alt ?? name
  return (
    <div className="tour-picture" data-testid="tour-picture" style={{ left: box.x, top: box.y, width: box.w, height: box.h }}>
      {still && !broken
        ? <img src={still.src} alt={alt} draggable={false} onError={() => setBroken(true)} />
        : <div className="tour-panel" role="img" aria-label={alt}><span>{alt}</span></div>}
      {children}
    </div>
  )
}

export function Overlay({ view, live, still, stillKey, viewport, onNext, onBack, onSkip }: OverlayProps) {
  const { step } = view
  const rootRef = useRef<HTMLDivElement>(null)
  const bubbleRef = useRef<HTMLDivElement>(null)
  const nextRef = useRef<HTMLButtonElement>(null)
  const [size, setSize] = useState<Size>(DEFAULT_BUBBLE)
  const shown = live === 'pending' ? 'pending' : live === null ? 'picture' : 'live'
  const hasPicture = shown === 'picture' && !!step.still
  // Where the highlight is, in view pixels.
  const rect: Rect | null = shown === 'live' ? (live as Rect)
    : hasPicture && step.r ? scaleRect(step.r, stillBox(viewport)) : null
  const sheet = viewport.w < SHEET_BELOW
  const bw = sheet ? viewport.w : step.bw ?? 340

  useLayoutEffect(() => {
    const el = bubbleRef.current
    if (!el) return
    const h = Math.round(el.getBoundingClientRect().height)
    setSize(s => (s.w === bw && s.h === h ? s : { w: bw, h }))
  }, [bw, step.id, step.text, viewport.w, viewport.h, shown])

  useEffect(() => { nextRef.current?.focus({ preventScroll: true }) }, [step.id, view.label])

  const bubble: Size = { w: bw, h: size.h }
  const at: Placed = hasPicture
    ? placeOnStill(step.r, step.b, bw, viewport, bubble)
    : place(shown === 'live' ? (live as Rect) : null, viewport, bubble)

  const spotOn = rect !== null
  return (
    <div ref={rootRef} className="tour-root" data-tour-root data-testid="tour-overlay">
      {hasPicture && <Picture still={still} name={stillKey ?? step.title} viewport={viewport} />}
      <div className="tour-dim" data-clear={spotOn || undefined} />
      {rect && <Spot rect={rect} round={step.round} pro={view.pro} onNext={onNext} />}
      <div ref={bubbleRef} role="dialog" aria-modal="true" aria-labelledby="tour-bubble-h" aria-describedby="tour-bubble-p"
        className="tour-bubble" data-testid="tour-bubble" data-live={shown === 'live'} data-pro={view.pro || undefined} data-sheet={at.sheet || undefined} data-side={at.side}
        style={at.sheet ? { left: 0, right: 0, [at.side === 'sheet-top' ? 'top' : 'bottom']: 0, width: 'auto' } : { left: at.x, top: at.y, width: bw }}>
        <div className="tour-label" data-pro={view.pro || undefined} data-testid="tour-label">{view.label}</div>
        <b id="tour-bubble-h" className="tour-bt">{step.title}</b>
        <p id="tour-bubble-p" className="tour-bp">{step.text}</p>
        <div className="tour-row">
          {view.hasBack && <button type="button" className="tour-btn-line" data-testid="tour-back" onClick={onBack}>{W.back}</button>}
          <button type="button" ref={nextRef} className="tour-btn" data-testid="tour-next" data-tour-focus onClick={onNext}>{view.nextLabel}</button>
          <span className="tour-fill" />
          <button type="button" className="tour-link" data-testid="tour-skip" onClick={onSkip}>{view.skipLabel}</button>
        </div>
      </div>
      <div className="tour-sr" role="status" aria-live="polite">{`${view.label}. ${step.title}`}</div>
    </div>
  )
}
