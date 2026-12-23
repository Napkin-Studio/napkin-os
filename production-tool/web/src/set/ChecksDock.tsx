// The checks line under the view (ui-spec §10; the owner's cleaner room, 2026-12-20): one line that says what needs a
// look and opens into the newest build's checks, each with Show (select, frame and draw it on the set), Fix when the
// engine has a fix patch (owner O6; the same pin-checked path a proposal takes, one undo step), and Ask the Producer,
// which sends the check as the scope of a new round (features/set-agent.clan). Cameras live in the Shots workspace.

import { useState } from 'react'
import type { SetIssue } from './engine'
import { checksLine, groupOfCheck } from './checks'
import { fmt } from './model'

const ICON = { error: '✕', warn: '▲', info: '●' } as const

type Filter = 'all' | 'errors' | 'safety' | 'selection'

export function ChecksDock({ open, issues, selected, onToggle, onShow, onFix, onAsk, shown }: {
  open: boolean
  issues: readonly SetIssue[]
  selected: readonly string[]
  onToggle(): void
  onShow(i: SetIssue): void
  onFix(i: SetIssue): void
  /** Ask the Producer to fix this check (set-agent): absent, no button. */
  onAsk?(i: SetIssue): void
  shown: SetIssue | null
}) {
  const [filter, setFilter] = useState<Filter>('all')
  const [cursor, setCursor] = useState(0)
  const list = issues.filter((i) => {
    if (filter === 'errors') return i.level === 'error'
    if (filter === 'safety') return groupOfCheck(i.check).id === 'safety'
    if (filter === 'selection') return selected.includes(i.id) || !!i.ids?.some((x) => selected.includes(x))
    return i.level !== 'info'
  })
  const said = checksLine(issues)
  return (
    <section className={`sd ${open ? 'open' : ''}`} aria-label="Checks">
      <div className="sd-head">
        <button type="button" className="sd-line" aria-expanded={open} aria-label={`Checks: ${said.words}. ${open ? 'Close' : 'Open'} the list`} onClick={onToggle}>
          <b>Checks</b><span className={`sd-said ${said.level}`}>{said.words}</span>
        </button>
        <span className="pt-grow" />
        {open && issues.length > 0 && (
          <label className="sd-filter"><span className="sr-only">Show</span>
            <select value={filter} onChange={(e) => setFilter(e.target.value as Filter)}>
              <option value="all">All</option><option value="errors">Errors</option><option value="safety">Safety</option><option value="selection">On the selection</option>
            </select>
          </label>
        )}
        <button type="button" className="sd-toggle" aria-hidden="true" tabIndex={-1} onClick={onToggle}>{open ? '▾' : '▴'}</button>
      </div>
      {open && (
        <div className="sd-body" role="listbox" aria-label="Checks" tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setCursor((c) => Math.min(list.length - 1, c + 1)) }
            if (e.key === 'ArrowUp') { e.preventDefault(); setCursor((c) => Math.max(0, c - 1)) }
            if (e.key === 'Enter' && list[cursor]) { e.preventDefault(); onShow(list[cursor]!) }
          }}>
          {!list.length && <p className="sd-empty faint">{issues.length ? 'Nothing here with this filter.' : 'No checks: nothing on this set needs a look.'}</p>}
          {list.map((i, k) => (
            <div key={`${i.check}:${i.id}:${k}`} className={`sd-row ${i.level} ${shown === i ? 'shown' : ''} ${k === cursor ? 'cursor' : ''}`} role="option" aria-selected={k === cursor} data-check={i.check}>
              <span className={`sd-icon ${i.level}`} aria-label={i.level === 'error' ? 'Error' : i.level === 'warn' ? 'Warning' : 'Note'}>{ICON[i.level]}</span>
              <span className="sd-group pt-label">{groupOfCheck(i.check).label}</span>
              <span className="sd-item pt-mono">"{i.id}"</span>
              <span className="sd-msg">{i.msg}{i.count ? <b className="pt-mono"> × {fmt(i.count, 0)}</b> : null}
                {i.fix && <span className="sd-fix faint">{i.fix}</span>}
              </span>
              <span className="sd-acts">
                <button type="button" className="btn sm" onClick={() => { setCursor(k); onShow(i) }}>Show</button>
                {i.fix_patch && <button type="button" className="btn sm primary" onClick={() => onFix(i)}>{i.fix_words ? `Fix: ${i.fix_words}` : 'Fix'}</button>}
                {onAsk && i.level !== 'info' && <button type="button" className="btn sm" onClick={() => onAsk(i)}>Ask the Producer</button>}
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}
