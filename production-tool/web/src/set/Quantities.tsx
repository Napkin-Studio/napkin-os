// The Quantities panel (features/set-production-kit.clan, issue #553): what the plan needs hired or built, counted
// from the plan itself by the engine (set-engine plan/quantities.ts): areas in m², runs in metres, units by their
// real size. Measured rows come first, what is hired or built before the ground as it is, by the item's own Group; what rests on an assumption (a unit count, a width
// the plan left to its default) is its own list and says what it assumes. The CSV is the same lines, for a pricing
// sheet. Nothing here is typed in: change the plan, or an item's "Made of" or "Group" in the Inspector, and it follows.

import type { ReactNode } from 'react'
import type { QuantityLine } from '../../../set-engine/src/plan/quantities'
import { isGround, quantitiesFile, quantityRows, type QuantityRow } from './quantityWords'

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

/** How a row was counted, without the note that says only that it was. */
const notes = (r: QuantityRow) => r.how.filter((h) => !h.startsWith('Counted from the plan'))

function Rows({ rows, selected, onSelect, how }: { rows: readonly QuantityRow[]; selected: readonly string[]; onSelect(ids: string[]): void; how: boolean }) {
  const groups = [...new Set(rows.map((r) => r.group))]
  const named = groups.some(Boolean)
  return groups.map((g) => (
    <div key={g || '-'} className="sq-group" role="group" aria-label={g || 'No group'}>
      {named && <div className="sq-gname">{g || 'No group'}</div>}
      {rows.filter((r) => r.group === g).map((r) => (
        <button key={`${r.kind}:${r.item}`} type="button" className={`sq-line ${r.ids.length > 0 && r.ids.every((id) => selected.includes(id)) ? 'on' : ''}`} data-quantity={r.item} data-basis={r.basis}
          title={`${r.how.join('. ')}. Click to select ${r.ids.length === 1 ? 'the item' : `the ${r.ids.length} items`} it counts.`} onClick={() => onSelect(r.ids)}>
          <span className="sq-item">{r.item}</span>
          <span className="sq-qty pt-mono">{r.amounts.join(' · ')}</span>
          {how && notes(r).length > 0 && <span className="sq-how faint">{notes(r).join('. ')}</span>}
        </button>
      ))}
    </div>
  ))
}

function Part({ title, hint, count, children }: { title: string; hint: string; count: number; children: ReactNode }) {
  return (
    <section className="sq-part" aria-label={title}>
      <div className="sl-ghead static"><span>{title}</span><span className="pt-mono">{count}</span></div>
      <p className="sq-hint faint">{hint}</p>
      {children}
    </section>
  )
}

export function Quantities({ lines, setName, selected, onSelect, wide = false, onWide }: {
  /** The newest build's lines; null while the first build runs. */
  lines: readonly QuantityLine[] | null
  setName: string
  selected: readonly string[]
  onSelect(ids: string[]): void
  /** The panel at its wider size, where every row says how it was counted. */
  wide?: boolean
  onWide?(wide: boolean): void
}) {
  if (!lines) return <p className="sl-empty faint">Counting…</p>
  if (!lines.length) return <p className="sl-empty faint">Nothing to count yet. Place pieces from the Kit, and Quantities counts them from the plan: areas in m², runs in metres, and panels by their real size.</p>
  const rows = quantityRows(lines)
  const measured = rows.filter((r) => r.basis === 'measured'), assumed = rows.filter((r) => r.basis === 'assumed')
  const build = measured.filter((r) => !isGround(r)), ground = measured.filter(isGround)
  const pass = { selected, onSelect }
  return (
    <div className="sq">
      <div className="sq-head">
        <span className="faint">Counted from the plan</span>
        <span className="pt-grow" />
        {onWide && <button type="button" className="btn sm" aria-pressed={wide} onClick={() => onWide(!wide)} title="A wider panel, with how each row was counted">{wide ? 'Narrower' : 'Wider'}</button>}
        <button type="button" className="btn sm" onClick={() => save(lines, setName)} title="Every line, measured and assumed, as a spreadsheet file">Download CSV</button>
      </div>
      {measured.length > 0 && (
        <Part title="Measured" hint="Read off the plan as drawn." count={measured.length}>
          {build.length > 0 && <div role="group" aria-label="To hire or build"><div className="sq-sub">To hire or build</div><Rows rows={build} how={wide} {...pass} /></div>}
          {ground.length > 0 && <div role="group" aria-label="The ground as it is"><div className="sq-sub">The ground as it is</div><Rows rows={ground} how={wide} {...pass} /></div>}
        </Part>
      )}
      {assumed.length > 0 && <Part title="Assumptions" hint="Worked out from a unit size or a default. Check each before you price it." count={assumed.length}><Rows rows={assumed} how {...pass} /></Part>}
      <p className="sq-hint faint">To count a path, a fence or an area in panels, set its “Made of” in the Inspector. Give items a “Group” to total them by part of the site.</p>
    </div>
  )
}
