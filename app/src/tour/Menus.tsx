// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The tour's cards and menus, copied from the owner's mock: the Help pill and its menu, the welcome card,
// a tool's intro, the end card, the chapter picker, the toast. Presentation only, so they render without a DOM.

import { useEffect, useRef, type KeyboardEvent } from 'react'
import type { Tour } from './types'
import { W, chapterDesc, endPro, endTitle, introBody, introTitle, menuProDesc, menuProTitle, menuQuickDesc, menuQuickTitle, pickerTitle } from './words'

export function HelpPill({ onClick, expanded, popup }: { onClick: () => void; expanded: boolean; popup: 'menu' | 'dialog' }) {
  return (
    <button type="button" className="tour-help" data-testid="tour-help" onClick={onClick}
      aria-label={W.helpLabel} title={W.helpTitle} aria-haspopup={popup} aria-expanded={expanded}>
      <span className="tour-help-q" aria-hidden>?</span>{W.help}
    </button>
  )
}

const ProTag = () => <span className="tour-protag">{W.proTag}</span>

/** Arrow keys move between the rows; the first row has focus when it opens. */
export function HelpMenu({ tour, onQuick, onPro }: { tour: Tour; onQuick: () => void; onPro: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => { ref.current?.querySelector<HTMLElement>('[role=menuitem]')?.focus() }, [])
  const move = (e: KeyboardEvent) => {
    const rows = Array.from(ref.current?.querySelectorAll<HTMLElement>('[role=menuitem]') ?? [])
    const at = rows.indexOf(document.activeElement as HTMLElement)
    if (e.key === 'ArrowDown') rows[(at + 1) % rows.length]?.focus()
    else if (e.key === 'ArrowUp') rows[(at - 1 + rows.length) % rows.length]?.focus()
    else if (e.key === 'Home') rows[0]?.focus()
    else if (e.key === 'End') rows[rows.length - 1]?.focus()
    else return
    e.preventDefault()
  }
  return (
    <div ref={ref} role="menu" aria-label={W.help} className="tour-menu" data-testid="tour-menu" onKeyDown={move}>
      <button type="button" role="menuitem" className="tour-mi" data-testid="tour-menu-quick" onClick={onQuick}>
        <b>{menuQuickTitle}</b><span>{menuQuickDesc(tour)}</span>
      </button>
      {tour.pro.length > 0 && (
        <button type="button" role="menuitem" className="tour-mi" data-testid="tour-menu-pro" onClick={onPro}>
          <b>{menuProTitle(tour)} <ProTag /></b><span>{menuProDesc(tour)}</span>
        </button>
      )}
    </div>
  )
}

/** The welcome card (a step with `card`). */
export function WelcomeCard({ label, title, text, onNext, onSkip, nextRef }: {
  label: string; title: string; text: string; onNext: () => void; onSkip: () => void; nextRef?: React.Ref<HTMLButtonElement>
}) {
  return (
    <div className="tour-veil" data-testid="tour-intro">
      <div role="dialog" aria-modal="true" aria-labelledby="tour-card-h" aria-describedby="tour-card-p" className="tour-card" data-testid="tour-card">
        <div className="tour-label">{label}</div>
        <h2 id="tour-card-h" className="tour-h1">{title}</h2>
        <p id="tour-card-p" className="tour-lead">{text}</p>
        <div className="tour-row">
          <button type="button" ref={nextRef} className="tour-btn tour-btn-big" data-tour-focus onClick={onNext}>{W.welcomeShow}</button>
          <button type="button" className="tour-link tour-link-big" onClick={onSkip}>{W.welcomeSkip}</button>
        </div>
        <p className="tour-foot">{W.welcomeFoot}<b>? {W.help}</b>, bottom right.</p>
      </div>
    </div>
  )
}

export function IntroCard({ tour, onQuick, onPro, onSkip }: { tour: Tour; onQuick: () => void; onPro: () => void; onSkip: () => void }) {
  const pro = tour.pro.length > 0
  return (
    <div className="tour-veil" data-testid="tour-intro">
      <div role="dialog" aria-modal="true" aria-labelledby="tour-intro-h" aria-describedby="tour-intro-p" className="tour-card">
        <h2 id="tour-intro-h" className="tour-h2">{introTitle(tour)}</h2>
        <p id="tour-intro-p" className="tour-lead">{introBody(tour)}</p>
        <div className="tour-row">
          <button type="button" className="tour-btn tour-btn-big" data-tour-focus onClick={onQuick}>{W.introShow}</button>
          {pro && <button type="button" className="tour-btn-line tour-btn-big" onClick={onPro}>{W.introPro}</button>}
          <button type="button" className="tour-link tour-link-big" onClick={onSkip}>{W.introNot}</button>
        </div>
        <p className="tour-foot">
          <b>{W.introShow}</b>: the basics, {tour.quick.length} {tour.quick.length === 1 ? 'step' : 'steps'}.{pro && <> <b>{W.introPro}</b>: every feature, in short chapters.</>} Both are always in <b>? {W.help}</b>.
        </p>
      </div>
    </div>
  )
}

export function EndCard({ tour, onPro, onClose }: { tour: Tour; onPro: () => void; onClose: () => void }) {
  const pro = tour.pro.length > 0
  return (
    <div className="tour-veil" data-testid="tour-end">
      <div role="dialog" aria-modal="true" aria-labelledby="tour-end-h" aria-describedby="tour-end-p" className="tour-card">
        <div className="tour-label tour-ok">{W.endTag}</div>
        <h2 id="tour-end-h" className="tour-h3">{endTitle(tour)}</h2>
        <p id="tour-end-p" className="tour-body">{W.endBody}</p>
        <div className="tour-row">
          {pro && <button type="button" className="tour-btn tour-btn-big" data-tour-focus onClick={onPro}>{endPro(tour)}</button>}
          <button type="button" className="tour-link tour-link-big" data-tour-focus={pro ? undefined : true} onClick={onClose}>{W.endBack}</button>
        </div>
        <p className="tour-foot">It’s always in <b>? {W.help}</b>, bottom right.</p>
      </div>
    </div>
  )
}

/** `done`: ids of the chapters this person has finished. */
export function Picker({ tour, done, onPick, onClose }: { tour: Tour; done: readonly string[]; onPick: (n: number) => void; onClose: () => void }) {
  return (
    <div className="tour-veil" data-testid="tour-picker">
      <div role="dialog" aria-modal="true" aria-labelledby="tour-pick-h" aria-describedby="tour-pick-p" className="tour-card tour-card-wide">
        <div className="tour-label tour-pro">{W.pickerTag}</div>
        <h2 id="tour-pick-h" className="tour-h3">{pickerTitle(tour)}</h2>
        <p id="tour-pick-p" className="tour-body tour-soft">{W.pickerBody}</p>
        <div className="tour-grid">
          {tour.pro.map((c, n) => (
            <button key={c.id} type="button" className="tour-chap" data-testid="tour-chapter" data-chapter={c.id} data-tour-focus={n === 0 ? true : undefined} onClick={() => onPick(n)}>
              <span className="tour-num" aria-hidden>{n + 1}</span>
              <span className="tour-chap-t"><b>{c.title}</b><span>{chapterDesc(c.desc, c.steps.length)}</span></span>
              {done.includes(c.id) && <span className="tour-done">{W.done}</span>}
            </button>
          ))}
        </div>
        <div className="tour-right"><button type="button" className="tour-btn-line" onClick={onClose}>{W.pickerBack}</button></div>
      </div>
    </div>
  )
}

export function Toast({ text }: { text: string }) {
  return <div role="status" className="tour-toast" data-testid="tour-toast">{text}</div>
}
