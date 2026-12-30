// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The bottom line of a document (features/os-bar-portals.clan; done_when): the
// plate at its left names the tool, in the tool's own look; then the
// document's state, the tool's counts, when it was saved and the agents at
// work; powered by CLAN, and Decisions last. The shell and the Production
// Tool both draw it; each passes its own words and handlers.

import type { ReactNode, Ref } from 'react'
import { TOOL_NAME, type ToolKey } from './tools'
import './frame.css'

const UP = (
  <svg width="9" height="9" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M2 6.5l3-3 3 3" />
  </svg>
)

/**
 * The plate: the tool's name in its own lettering, on its own ground (the five looks, light and dark,
 * frame.css), "Smaller tab": 34px, standing 6px above the line, as wide as its word. Brief's name carries its
 * terracotta full stop. `dot`: another document of this tool, for this client, needs the person or failed.
 */
export function Plate({ tool, onOpen, open, dot, title }: { tool: ToolKey; onOpen?: (el: HTMLElement) => void; open?: boolean; dot?: string | null; title?: string }) {
  const name = TOOL_NAME[tool]
  return (
    <button type="button" className={`fr-plate fr-t-${tool}`} data-testid="plate" data-tool={tool}
      aria-haspopup={onOpen ? 'dialog' : undefined} aria-expanded={onOpen ? !!open : undefined} disabled={!onOpen}
      title={dot ? `${dot}. ${title ?? name}` : title ?? name} aria-label={dot ? `${name}: ${dot}` : name}
      onClick={e => onOpen?.(e.currentTarget)}>
      <span className="fr-plate-n">{name}{tool === 'brief' && <i className="fr-fs" aria-hidden>.</i>}</span>
      {onOpen && UP}
      {dot && <i className="fr-plate-dot" aria-hidden />}
    </button>
  )
}

/** One item of the line: words, a tone (a dot before them), a title for more. */
export interface LineItem {
  key: string
  node: ReactNode
  tone?: 'ok' | 'warn' | 'bad' | 'run' | 'quiet' | null
  title?: string
  testid?: string
}

export function BottomLine({ plate, items, end, lineRef }: { plate: ReactNode; items: LineItem[]; end?: ReactNode; lineRef?: Ref<HTMLElement> }) {
  return (
    <footer className="ch-footer fr-line" ref={lineRef} data-testid="bottom-line">
      <div className="fr-line-in">
        {plate}
        <span className="fr-line-items">
          {items.map(i => (
            <span key={i.key} className={i.tone ? `fr-li fr-li-${i.tone}` : 'fr-li'} title={i.title} data-testid={i.testid}>
              {i.tone && i.tone !== 'quiet' && <i className="fr-li-dot" aria-hidden />}{i.node}
            </span>
          ))}
        </span>
        <span className="fr-line-end">{end}</span>
      </div>
    </footer>
  )
}

/** Decisions, the line's last item: the count shows when something needs the person. */
export function DecisionsTab({ count, said, open, onOpen }: { count: number; said: string; open?: boolean; onOpen?: () => void }) {
  return (
    <button type="button" id="tb-decisions-btn" className={count ? 'fr-dec has-needs' : 'fr-dec'} data-testid="decisions"
      onClick={onOpen} disabled={!onOpen} aria-expanded={open} aria-label={`Decisions: ${said}`} title={said}>
      <span>Decisions</span>
      {count > 0 && <span className="fr-dec-n" id="tb-decisions-cnt" data-testid="needs-count">{count}</span>}
    </button>
  )
}
