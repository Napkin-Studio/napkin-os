// The Ask box at the foot of the room's Booth (ui-spec §6.1; the Booth's box pattern): "Tell Claude what to change…",
// the selection as chips (the focus, not a limit), what the Set agent will send, and Ask (Enter). `/` focuses it from anywhere in the room.
// A new ask while a proposal waits asks first: "Replace the waiting proposal?".

import { useEffect, useMemo, useRef, useState } from 'react'
import { useDoc } from '../../app/context'
import { BoothBox, ScopeChip } from '../../ui/booth/BoothParts'
import { SendDisclosure } from '../../ui/SendDisclosure'
import { setPlanRows } from '../../ui/sendRows'
import type { SetIssue } from '../engine'
import { itemName, type SetEntity } from '../model'
import { ASK_FILL_EVENT, ASK_FOCUS_EVENT } from './store'
import { pickRef, useRefPicks } from '../refPicks'
import type { SetAgent } from './useSetAgent'


export function AskBox({ agent, set, selected, issues, onDeselect, phase }: {
  agent: SetAgent
  set: SetEntity
  selected: readonly string[]
  issues: readonly SetIssue[]
  onDeselect(id: string): void
  /** The phase shown, by name (features/set-phases-more.clan): the rounds check only it. */
  phase?: string
}) {
  const doc = useDoc()
  const root = useRef<HTMLDivElement>(null)
  const [waiting, setWaiting] = useState<string | null>(null)
  const [fill, setFill] = useState<{ text: string; n: number } | undefined>(undefined)
  const scope = selected.filter((id) => set.items[id])
  const running = agent.run?.phase === 'running'
  const reviewing = agent.run?.phase === 'review'
  const picks = useRefPicks(set.id)
  const rows = useMemo(() => setPlanRows(doc, set.id, {
    items: Object.keys(set.items).length, checks: issues.filter((i) => i.level !== 'info').length, scope: scope.map((id) => itemName(id, set.items[id])), layout: !Object.keys(set.items).length, picks, ...(phase ? { phase } : {}),
  }), [doc, set.id, set.items, issues, scope, picks, phase])
  // A tick in the pictures row chooses which linked pictures go (UAT 2026-12-21 R27)
  const choose = (row: string, id: string, on: boolean) => {
    const choices = rows.find((r) => r.key === row)?.choices
    if (row === 'refs' && choices) pickRef(set.id, choices.map((c) => ({ id: c.id, name: c.label, on: c.on })), id, on)
  }

  useEffect(() => {
    const focus = () => root.current?.querySelector('textarea')?.focus()
    const key = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return
      const t = e.target as HTMLElement | null
      if (t?.closest?.('input, textarea, select, [contenteditable="true"]')) return
      e.preventDefault()
      focus()
    }
    // a shot's Ask for a move fills the box and puts the cursor at its end (features/set-phases-more.clan)
    const filled = (e: Event) => { const text = (e as CustomEvent<string>).detail; if (typeof text === 'string') setFill((f) => ({ text, n: (f?.n ?? 0) + 1 })) }
    window.addEventListener(ASK_FOCUS_EVENT, focus)
    window.addEventListener(ASK_FILL_EVENT, filled)
    window.addEventListener('keydown', key)
    return () => { window.removeEventListener(ASK_FOCUS_EVENT, focus); window.removeEventListener(ASK_FILL_EVENT, filled); window.removeEventListener('keydown', key) }
  }, [])

  const send = (words: string) => agent.ask({ words, scope })
  return (
    <div ref={root} className="sa-ask" data-set-ask="">
      {waiting !== null && (
        <div className="sa-replace" role="alertdialog" aria-label="Replace the waiting proposal?">
          <span>Replace the waiting proposal?</span>
          <button type="button" className="btn sm dark" onClick={() => { send(waiting); setWaiting(null) }}>Replace</button>
          <button type="button" className="btn sm" onClick={() => setWaiting(null)}>Keep it</button>
        </div>
      )}
      <BoothBox placeholder="Tell the Producer what to change…" button="Ask" busy={running} fill={fill}
        scope={scope.length ? (
          <span className="sa-scopes">
            <span className="faint" title="The Producer starts from what is selected. It may change other items when the ask needs it; the proposal says how many.">Focus, not a limit:</span>
            {scope.slice(0, 3).map((id) => <ScopeChip key={id} label={itemName(id, set.items[id])} on onClear={() => onDeselect(id)} clearLabel={`Leave out “${itemName(id, set.items[id])}”`} />)}
            {scope.length > 3 && <span className="faint">+{scope.length - 3}</span>}
          </span>
        ) : <ScopeChip label="The whole set" />}
        hint={<SendDisclosure primary={<span className="faint sa-sends">What the Set agent will send</span>} who="the Set agent" rows={rows} onChoose={choose} />}
        onSend={(words) => {
          if (reviewing) { setWaiting(words); return true }
          send(words)
          return true
        }} />
    </div>
  )
}
