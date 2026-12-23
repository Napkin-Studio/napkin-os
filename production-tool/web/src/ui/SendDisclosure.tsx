// The bar's next step with its "What the X agent will send" disclosure (ui/sendRows.ts): the primary and a ▾ that
// opens the rows. Mock production-new-ui-v2: .split-act, sendplan, sendclips.

import { useRef, useState, type ReactNode } from 'react'
import { Float } from './Float'
import type { SendRow } from './sendRows'

export function SendDisclosure({ primary, who, rows, onChoose }: { primary: ReactNode; who: string; rows: SendRow[]; onChoose?: (row: string, id: string, on: boolean) => void }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLButtonElement>(null)
  const title = `What ${who} will send`
  return (
    <span className="split-act">
      {primary}
      <button ref={ref} type="button" className="disc" aria-label={title} title={title} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)}>▾</button>
      <Float anchor={ref} open={open} onClose={() => setOpen(false)} role="dialog" label={title} align="end" className="pt-menu send-disc">
        <div className="lbl">{title}</div>
        <ul>{rows.map((r) => <li key={r.key} className={r.key === 'promise' ? 'promise' : undefined}><b>{r.label}</b>{r.tag && <span className={`send-tag ${r.tag}`}>{r.tag === 'itself' ? 'goes as itself' : 'words'}</span>}{r.detail && <small>{r.detail}</small>}
          {r.choices && onChoose && (
            <span className="send-choices" role="group" aria-label={`${r.label}: which go`}>
              {r.choices.map((c) => (
                <label key={c.id} className={c.on ? 'on' : 'off'} title={c.title}>
                  <input type="checkbox" checked={c.on} disabled={c.disabled} onChange={(e) => onChoose(r.key, c.id, e.target.checked)} />
                  <span>{c.label}</span>{!c.on && <em className="faint"> left out</em>}
                </label>
              ))}
            </span>
          )}</li>)}</ul>
      </Float>
    </span>
  )
}
