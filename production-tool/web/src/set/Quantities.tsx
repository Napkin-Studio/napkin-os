// The Quantities panel (features/set-production-kit.clan, issue #553): what the plan needs hired or built, counted
// from the plan itself by the engine (set-engine plan/quantities.ts): areas in m², runs in metres, units by their
// real size. Measured lines come first, by the item's own Group; what rests on an assumption (a unit count, a width
// the plan left to its default) is its own list and says what it assumes. The CSV is the same lines, for a pricing
// sheet. Nothing here is typed in: change the plan, or an item's "Made of" or "Group" in the Inspector, and it follows.

import type { QuantityLine } from '../../../set-engine/src/plan/quantities'
import { byGroup, quantitiesFile, quantityWords } from './quantityWords'

function save(lines: readonly QuantityLine[], setName: string) {
  const f = quantitiesFile(lines, setName)
  const url = URL.createObjectURL(new Blob([f.text], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = f.name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 5000)
}

function Lines({ title, hint, lines, selected, onSelect, how }: {
  title: string; hint: string; lines: readonly QuantityLine[]; selected: readonly string[]; onSelect(ids: string[]): void; how: boolean
}) {
  if (!lines.length) return null
  const groups = byGroup(lines)
  const named = groups.some((g) => g.group)
  return (
    <section className="sq-part" aria-label={title}>
      <div className="sl-ghead static"><span>{title}</span><span className="pt-mono">{lines.length}</span></div>
      <p className="sq-hint faint">{hint}</p>
      {groups.map((g) => (
        <div key={g.group || '-'} className="sq-group" role="group" aria-label={g.group || 'No group'}>
          {named && <div className="sq-gname">{g.group || 'No group'}</div>}
          {g.lines.map((l, k) => {
            const on = l.ids.length > 0 && l.ids.every((id) => selected.includes(id))
            return (
              <button key={`${l.kind}:${l.item}:${l.unit}:${k}`} type="button" className={`sq-line ${on ? 'on' : ''}`} data-quantity={l.item} data-basis={l.basis}
                title={`${l.how}. Click to select ${l.ids.length === 1 ? 'the item' : `the ${l.ids.length} items`} it counts.`} onClick={() => onSelect(l.ids)}>
                <span className="sq-item">{l.item}</span>
                <span className="sq-qty pt-mono">{quantityWords(l)}</span>
                {how && <span className="sq-how faint">{l.how}</span>}
              </button>
            )
          })}
        </div>
      ))}
    </section>
  )
}

export function Quantities({ lines, setName, selected, onSelect }: {
  /** The newest build's lines; null while the first build runs. */
  lines: readonly QuantityLine[] | null
  setName: string
  selected: readonly string[]
  onSelect(ids: string[]): void
}) {
  if (!lines) return <p className="sl-empty faint">Counting…</p>
  if (!lines.length) return <p className="sl-empty faint">Nothing to count yet. Place pieces from the Kit, and Quantities counts them from the plan: areas in m², runs in metres, and panels by their real size.</p>
  const measured = lines.filter((l) => l.basis === 'measured'), assumed = lines.filter((l) => l.basis === 'assumed')
  return (
    <div className="sq">
      <div className="sq-head">
        <span className="faint">Counted from the plan</span>
        <button type="button" className="btn sm" onClick={() => save(lines, setName)} title="Every line, measured and assumed, as a spreadsheet file">Download CSV</button>
      </div>
      <Lines title="Measured" hint="Read off the plan as drawn." lines={measured} selected={selected} onSelect={onSelect} how={false} />
      <Lines title="Assumptions" hint="Worked out from a unit size or a default. Check each before you price it." lines={assumed} selected={selected} onSelect={onSelect} how />
      <p className="sq-hint faint">To count a path, a fence or an area in panels, set its “Made of” in the Inspector. Give items a “Group” to total them by part of the site.</p>
    </div>
  )
}
