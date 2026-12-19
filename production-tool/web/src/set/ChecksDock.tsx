// The bottom dock (ui-spec §10): the newest build's checks, grouped, each with Show (select, frame and draw it on the
// set) and, when the engine has a fix patch (owner O6), Fix (applied through the same pin-checked path a proposal
// takes, one undo step), and Ask Claude, which sends the check as the scope of a new round (features/set-agent.clan). Cameras list the set's cameras (their views are set-views').

import { useState } from 'react'
import type { SetIssue } from './engine'
import { groupOfCheck } from './checks'
import { fmt } from './model'

const ICON = { error: '✕', warn: '▲', info: '●' } as const

type Filter = 'all' | 'errors' | 'safety' | 'selection'

export function ChecksDock({ open, tab, issues, selected, cameras, onTab, onToggle, onShow, onFix, onAsk, shown }: {
  open: boolean
  tab: 'checks' | 'cameras'
  issues: readonly SetIssue[]
  selected: readonly string[]
  cameras: readonly { id: string; name: string }[]
  onTab(t: 'checks' | 'cameras'): void
  onToggle(): void
  onShow(i: SetIssue): void
  onFix(i: SetIssue): void
  /** Ask Claude to fix this check (set-agent): absent, no button. */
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
  return (
    <section className={`sd ${open ? 'open' : ''}`} aria-label="Checks and cameras">
      <div className="sd-head">
        <div className="sd-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={open && tab === 'checks'} className={open && tab === 'checks' ? 'on' : ''} onClick={() => (open && tab === 'checks' ? onToggle() : onTab('checks'))}>
            Checks <span className="pt-mono faint">{issues.filter((i) => i.level !== 'info').length}</span>
          </button>
          <button type="button" role="tab" aria-selected={open && tab === 'cameras'} className={open && tab === 'cameras' ? 'on' : ''} onClick={() => (open && tab === 'cameras' ? onToggle() : onTab('cameras'))}>
            Cameras <span className="pt-mono faint">{cameras.length}</span>
          </button>
        </div>
        <span className="pt-grow" />
        {open && tab === 'checks' && (
          <div className="sd-filters" role="group" aria-label="Show">
            {([['all', 'All'], ['errors', 'Errors'], ['safety', 'Safety'], ['selection', 'On the selection']] as const).map(([id, label]) => (
              <button key={id} type="button" className={`sl-chip ${filter === id ? 'on' : ''}`} aria-pressed={filter === id} onClick={() => setFilter(id)}>{label}</button>
            ))}
          </div>
        )}
        <button type="button" className="sd-toggle" aria-expanded={open} aria-label={open ? 'Close the dock' : 'Open the dock'} onClick={onToggle}>{open ? '▾' : '▴'}</button>
      </div>
      {open && tab === 'checks' && (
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
                {onAsk && i.level !== 'info' && <button type="button" className="btn sm" onClick={() => onAsk(i)}>Ask Claude</button>}
              </span>
            </div>
          ))}
        </div>
      )}
      {open && tab === 'cameras' && (
        <div className="sd-body">
          {cameras.length ? cameras.map((c) => <div key={c.id} className="sd-row cam"><span className="sd-item">{c.name}</span></div>)
            : <p className="sd-empty faint">No cameras yet. Cameras and shots come with the Shots workspace.</p>}
        </div>
      )}
    </section>
  )
}
