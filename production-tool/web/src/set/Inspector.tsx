// The Inspector slot at the top of the Booth (ui-spec §4): with nothing selected, the Set (name, site, counts,
// people); with items selected, their fields, generated from the kind table (fields.ts) and grouped Place · Size ·
// Its own · People · Look · Advanced. Every change is one undo step; a placement or size field pins its part (O7).

import { useRef, useState, type ReactNode } from 'react'
import { Float } from '../ui/Float'
import { GROUPS, type Built, type BuiltItem, type SetIssue } from './engine'
import { FIELD_GROUPS, inspectorRows, readNumber, searchRows, type Field, type FieldGroup, type FieldRow } from './fields'
import { DENSITY_MARKS, PIN_CONTROL, SAFETY_WORDS, fmt, itemName, pinOf, pinParts, siteWords, type SetEntity, type SetItem } from './model'

/** Which groups are open, per kind, while the page is open (ui-spec §4.1: "remembered per kind"). */
const openGroups = new Map<string, Set<FieldGroup>>()
const groupsOpen = (kind: string) => openGroups.get(kind) ?? new Set(FIELD_GROUPS.filter((g) => g.open).map((g) => g.group))

export interface InspectorActions {
  /** Write fields on the selection (one step). */
  setFields(fields: Record<string, unknown>): void
  setPinned(pinned: boolean | ('at' | 'yaw' | 'size')[]): void
  rename(label: string): void
  setName(name: string): void
  setSite(site: Partial<SetEntity['site']>): void
  showIssue(issue: SetIssue): void
  /** Clear the selection (the crumb's Set). */
  deselect(): void
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const MIXED = Symbol('mixed')

/** The value of a field over the selection: one value, or Mixed. */
function valueOf(items: readonly SetItem[], name: string): unknown {
  const first = items[0]?.[name]
  return items.every((it) => same(it[name], first)) ? first : MIXED
}

function NumberInput({ value, field, unit, label, onCommit, invalid, describedBy }: {
  value: unknown; field: Field; unit?: string; label: string; onCommit(v: number | undefined): void; invalid?: boolean; describedBy?: string
}) {
  const shown = value === MIXED ? '' : typeof value === 'number' ? String(Math.round(value * 100) / 100) : ''
  // While typing, the draft; otherwise what the plan says.
  const [draft, setDraft] = useState<string | null>(null)
  const text = draft ?? shown
  const step = field.t === 'num' && (field.int || field.count) ? 1 : field.t === 'num' && field.unit === 'degrees' ? 15 : 0.5
  const commit = (t: string) => {
    if (t.trim() === '') { if (shown !== '') onCommit(undefined); return }
    const v = readNumber(t, field)
    if (v === null) return
    if (typeof value !== 'number' || Math.abs(v - value) > 1e-9) onCommit(v)
  }
  const placeholder = value === MIXED ? 'Mixed' : field.t === 'num' && field.count && field.lo === 0 ? 'none' : field.t === 'num' && field.lo !== undefined && field.lo > -1e6 ? String(field.lo) : ''
  return (
    <label className={`si-num ${invalid ? 'invalid' : ''}`}>
      <span className="sr-only">{label}</span>
      <input type="text" inputMode="decimal" value={text} placeholder={placeholder} aria-invalid={invalid || undefined} aria-describedby={describedBy}
        onFocus={() => setDraft(shown)}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={(e) => { setDraft(null); commit(e.target.value) }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { (e.target as HTMLInputElement).blur() }
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault()
            const cur = typeof value === 'number' ? value : 0
            const d = (e.key === 'ArrowUp' ? 1 : -1) * step * (e.shiftKey ? 10 : 1)
            const v = readNumber(String(cur + d), field)
            if (v !== null) { onCommit(v); setDraft(String(Math.round(v * 100) / 100)) }
          }
        }} />
      {unit && <i className="si-unit">{unit}</i>}
    </label>
  )
}

const unitOf = (f: Field) => (f.t === 'num' ? (f.unit === 'degrees' ? '°' : f.unit === 'm²' ? 'm²' : f.unit) : undefined)

const hex6 = (v: unknown): string => {
  if (typeof v === 'number') return `#${(v >>> 0 & 0xffffff).toString(16).padStart(6, '0')}`
  if (typeof v === 'string' && /^#?[0-9a-f]{6}$/i.test(v.trim())) return `#${v.trim().replace('#', '').toLowerCase()}`
  return '#888888'
}

/** One field's control, by its type (fields.ts controlOf). */
function Control({ row, value, items, onSet, others, invalid, describedBy }: {
  row: FieldRow; value: unknown; items: readonly SetItem[]; onSet(v: unknown): void; others: readonly { id: string; name: string }[]; invalid?: boolean; describedBy?: string
}) {
  const f = row.field
  switch (row.control) {
    case 'length': case 'number': case 'angle': case 'count':
      return (
        <div className="si-ctl">
          {row.control === 'count' && <button type="button" className="si-step" aria-label={`${row.label}: one fewer`} onClick={() => { const v = readNumber(String((typeof value === 'number' ? value : 0) - 1), f); if (v !== null) onSet(v) }}>−</button>}
          <NumberInput value={value} field={f} unit={unitOf(f)} label={row.label} onCommit={onSet} invalid={invalid} describedBy={describedBy} />
          {row.control === 'count' && <button type="button" className="si-step" aria-label={`${row.label}: one more`} onClick={() => { const v = readNumber(String((typeof value === 'number' ? value : 0) + 1), f); if (v !== null) onSet(v) }}>+</button>}
        </div>
      )
    case 'xz': case 'tuple': {
      const ts = f.t === 'tuple' ? f.ts : []
      const arr = Array.isArray(value) ? value : []
      const names = row.control === 'xz' ? ['X', 'Z'] : ts.map((_, i) => (ts.length === 2 ? ['W', 'D'][i]! : String(i + 1)))
      return (
        <div className="si-ctl si-pair">
          {ts.map((t, i) => (
            <span key={i} className="si-pairpart"><i className="si-axis">{names[i]}</i>
              <NumberInput value={value === MIXED ? MIXED : arr[i]} field={t} unit={unitOf(t)} label={`${row.label} ${names[i]}`} invalid={invalid}
                onCommit={(v) => { if (v === undefined) return; const next = ts.map((_, j) => (j === i ? v : typeof arr[j] === 'number' ? arr[j] : 0)); onSet(next) }} />
            </span>
          ))}
        </div>
      )
    }
    case 'switch': {
      const on = value === true
      return <button type="button" role="switch" aria-checked={value === MIXED ? 'mixed' : on} aria-label={row.label} className={`si-switch ${on ? 'on' : ''}`} onClick={() => onSet(!on)}><i /></button>
    }
    case 'segmented': {
      const vals = f.t === 'enum' ? f.vals : []
      return (
        <div className="si-seg" role="radiogroup" aria-label={row.label}>
          {vals.map((v) => <button key={v} type="button" role="radio" aria-checked={value === v} className={value === v ? 'on' : ''} onClick={() => onSet(value === v ? undefined : v)}>{v}</button>)}
        </div>
      )
    }
    case 'select': {
      const vals = f.t === 'enum' ? f.vals : []
      return (
        <select className="si-select" aria-label={row.label} value={typeof value === 'string' ? value : ''} onChange={(e) => onSet(e.target.value || undefined)}>
          <option value="">{value === MIXED ? 'Mixed' : '—'}</option>
          {vals.map((v) => <option key={v} value={v}>{v}</option>)}
        </select>
      )
    }
    case 'item':
      return (
        <select className="si-select" aria-label={row.label} value={typeof value === 'string' ? value : ''} onChange={(e) => onSet(e.target.value || undefined)}>
          <option value="">{value === MIXED ? 'Mixed' : 'None'}</option>
          {others.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          {typeof value === 'string' && !others.some((o) => o.id === value) && <option value={value}>{value}</option>}
        </select>
      )
    case 'colour': {
      const h = hex6(value)
      const store = (hex: string) => (f.t === 'color' ? parseInt(hex.slice(1), 16) : hex)
      return (
        <div className="si-ctl si-colour">
          <input type="color" aria-label={row.label} value={h} onChange={(e) => onSet(store(e.target.value))} />
          <span className="pt-mono">{value === MIXED ? 'Mixed' : value === undefined ? '—' : h}</span>
        </div>
      )
    }
    case 'text': case 'textarea': {
      const s = value === MIXED ? '' : typeof value === 'string' ? value : ''
      return row.control === 'textarea'
        ? <textarea className="si-text" aria-label={row.label} defaultValue={s} key={s} placeholder={value === MIXED ? 'Mixed' : ''} onBlur={(e) => { if (e.target.value !== s) onSet(e.target.value || undefined) }} rows={3} />
        : <input className="si-text" type="text" aria-label={row.label} defaultValue={s} key={s} placeholder={value === MIXED ? 'Mixed' : ''}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
          onBlur={(e) => { if (e.target.value !== s) onSet(e.target.value || undefined) }} />
    }
    case 'chips': {
      const arr = Array.isArray(value) ? value : []
      return <span className="si-chips">{arr.length ? `${arr.length} ${arr.length === 1 ? 'entry' : 'entries'}` : 'none'}</span>
    }
    case 'rows': {
      const arr = Array.isArray(value) ? value : []
      return <span className="si-ro">{arr.length} {row.name === 'points' ? 'points' : arr.length === 1 ? 'entry' : 'entries'}{row.hint ? '' : ''}</span>
    }
    case 'mode': {
      // anyOf: the enum form as a choice; another form (an object) is shown as written.
      const en = f.t === 'any' ? f.alts.find((a) => a.t === 'enum') : undefined
      if (en?.t === 'enum' && (value === undefined || typeof value === 'string')) {
        return (
          <select className="si-select" aria-label={row.label} value={value ?? ''} onChange={(e) => onSet(e.target.value || undefined)}>
            <option value="">—</option>
            {en.vals.map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
        )
      }
      return <span className="si-ro pt-mono" title={f.t === 'any' ? f.what : undefined}>{value === MIXED ? 'Mixed' : JSON.stringify(value)}</span>
    }
    case 'surface':
      return <span className="si-ro">{value && typeof value === 'object' ? Object.keys(value as object).join(' · ') || 'empty' : 'none'}</span>
    case 'group': {
      const v = value !== MIXED && value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
      const shape = f.t === 'obj' ? f.shape : {}
      return (
        <div className="si-nested">
          {Object.entries(shape).slice(0, 8).map(([k, sub]) => {
            const r = { name: k, field: sub, control: inspectorRows('', { [k]: sub })[0]!.control, label: k, group: row.group }
            return (
              <div key={k} className="si-row">
                <span className="si-label">{k}</span>
                <Control row={r} value={v[k]} items={items} others={others} onSet={(x) => {
                  const next = { ...v }
                  if (x === undefined) delete next[k]
                  else next[k] = x
                  onSet(next)
                }} />
              </div>
            )
          })}
        </div>
      )
    }
    default:
      return <span className="si-ro pt-mono">{value === undefined ? '—' : JSON.stringify(value)}</span>
  }
}

/** The pin control in the inspector's head: Pinned · Place ▾ with the parts as checkboxes (ui-spec §5). */
function PinControl({ items, onPin }: { items: readonly SetItem[]; onPin(p: boolean | ('at' | 'yaw' | 'size')[]): void }) {
  const ref = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const parts = pinParts(items[0]?.pinned)
  const mixed = items.some((it) => !same(pinOf(pinParts(it.pinned)), pinOf(parts)))
  const on = parts.size > 0
  const words = mixed ? 'Mixed' : !on ? 'Pin' : parts.size === 3 ? 'Pinned' : `Pinned · ${PIN_CONTROL.filter((c) => parts.has(c.part)).map((c) => c.label).join(', ')}`
  return (
    <span className="si-pin">
      <button type="button" className={`btn xs ${on ? 'on pinned' : ''}`} aria-pressed={on} title="Pin (P): The Producer won't move it" onClick={() => onPin(on ? false : true)}>
        <PinGlyph /> {words}
      </button>
      <button ref={ref} type="button" className="btn xs si-pinmore" aria-label="Which parts are pinned" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)}>▾</button>
      <Float anchor={ref} open={open} onClose={() => setOpen(false)} role="dialog" label="Pinned parts" align="end" className="pt-menu si-pinparts">
        <p className="faint">A pin holds the place, not the look. The Producer may still change the look.</p>
        {PIN_CONTROL.map((c) => (
          <label key={c.part} className="si-check">
            <input type="checkbox" checked={parts.has(c.part)} onChange={(e) => {
              const next = new Set(parts)
              if (e.target.checked) next.add(c.part)
              else next.delete(c.part)
              const p = pinOf(next)
              onPin(p === true || p === false ? p : (p as ('at' | 'yaw' | 'size')[]))
            }} /> {c.label}
          </label>
        ))}
      </Float>
    </span>
  )
}

export const PinGlyph = () => (
  <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" className="pin-glyph"><path d="M4 1h4l-.6 3.4L9.5 6.5h-3V11L6 11.5 5.5 11V6.5h-3l2.1-2.1z" fill="currentColor" /></svg>
)

/** The density bar of a crowd zone, marked at the planning figures (owner O10), with its wording. */
function DensityBar({ b }: { b: BuiltItem }) {
  const d = b.density ?? 0
  const max = 5
  return (
    <div className="si-density">
      <div className="si-facts"><b>{(b.people ?? 0).toLocaleString('en')} people</b> · {fmt(b.area ?? 0, 0)} m² · <b>{d.toFixed(1)} /m²</b></div>
      <div className="si-bar" role="img" aria-label={`${d.toFixed(1)} people per square metre`}>
        <i className={`si-fill ${d > 4 ? 'over' : d > 2 ? 'high' : ''}`} style={{ width: `${Math.min(100, (d / max) * 100)}%` }} />
        {DENSITY_MARKS.map((m) => <span key={m.at} className="si-mark" style={{ left: `${(m.at / max) * 100}%` }} title={m.label}><em>{m.at}</em></span>)}
      </div>
      <p className="faint si-safety">{DENSITY_MARKS.map((m) => m.label).join(' · ')}. {SAFETY_WORDS}</p>
    </div>
  )
}

function Group({ kind, group, label, count, children }: { kind: string; group: FieldGroup; label: string; count?: string; children: ReactNode }) {
  const [open, setOpen] = useState(() => groupsOpen(kind).has(group))
  return (
    <section className="si-group">
      <button type="button" className="si-ghead" aria-expanded={open} onClick={() => {
        const s = new Set(groupsOpen(kind))
        if (open) s.delete(group)
        else s.add(group)
        openGroups.set(kind, s)
        setOpen(!open)
      }}><span aria-hidden="true">{open ? '▾' : '▸'}</span> {label}{count && <span className="pt-mono faint">{count}</span>}</button>
      {open && <div className="si-gbody">{children}</div>}
    </section>
  )
}

export function Inspector({ set, ids, built, schemaOf, actions }: {
  set: SetEntity
  ids: readonly string[]
  built: Built | null
  schemaOf(kind: string): Record<string, Field> | null
  actions: InspectorActions
}) {
  const [q, setQ] = useState('')
  const items = ids.map((id) => set.items[id]).filter((x): x is SetItem => !!x)
  if (!items.length) return <SetSummary set={set} built={built} actions={actions} />
  const kinds = [...new Set(items.map((it) => it.kind))]
  const kind = kinds.length === 1 ? kinds[0]! : ''
  // Fields common to every selected kind (ui-spec §4.1 multi-select).
  const schemas = kinds.map((k) => schemaOf(k) ?? {})
  const common = Object.fromEntries(Object.entries(schemas[0] ?? {}).filter(([k]) => schemas.every((s) => k in s)))
  const rows = searchRows(inspectorRows(kind, common), q)
  const one = items.length === 1 ? ids[0]! : null
  const b = one ? built?.items.get(one) : undefined
  const issues = (built?.issues ?? []).filter((i) => ids.includes(i.id) || i.ids?.some((x) => ids.includes(x)))
  const others = Object.keys(set.items).filter((id) => !ids.includes(id)).map((id) => ({ id, name: itemName(id, set.items[id]) }))
  const group = b ? GROUPS.find((g) => g.group === b.group)?.label : undefined
  const fieldIssue = (name: string) => issues.find((i) => i.field === name || i.field?.startsWith(`${name}.`) || i.field?.startsWith(`${name}[`))
  const claude = items.some((it) => it.owner === 'claude')
  const title = one ? itemName(one, items[0]) : `${items.length} items`
  return (
    <div className="si" aria-label="Properties">
      <div className="sp-crumb si-crumb">
        <button type="button" onClick={actions.deselect}>Set</button>
        {group && <><span>›</span><span>{group}</span></>}
        <span>›</span><b>{title}</b>
      </div>
      <div className="si-head">
        <div className="si-title">
          {one ? <RenameTitle key={one} name={title} onRename={actions.rename} /> : <b>{title}</b>}
          <span className="faint">{kind ? kind.replace(/_/g, ' ') : 'mixed kinds'}</span>
          {claude && <span className="si-cbadge" title="Made by the Producer, until a person edits it">P</span>}
        </div>
        <PinControl items={items} onPin={actions.setPinned} />
      </div>
      {b && (b.facts || b.placed !== undefined) && (
        <div className="si-facts pt-mono">{b.facts}{b.placed !== undefined && b.wanted !== undefined && b.placed < b.wanted ? ` · placed ${b.placed} of ${b.wanted}` : ''}{b.h ? ` · ${fmt(b.h)} m high` : ''}</div>
      )}
      <input className="si-search" type="search" placeholder="Search properties" aria-label="Search properties" value={q} onChange={(e) => setQ(e.target.value)} />
      {FIELD_GROUPS.map((g) => {
        const these = rows.filter((r) => r.group === g.group)
        const crowd = g.group === 'people' && b?.kind === 'crowd_zone'
        if (!these.length && !crowd) return null
        return (
          <Group key={`${kind}:${g.group}:${q ? 'q' : ''}`} kind={kind} group={g.group} label={g.label}>
            {g.group === 'look' && <p className="faint si-note">The Producer may change the look, even when pinned.</p>}
            {crowd && b && <DensityBar b={b} />}
            {these.map((r) => {
              const iss = fieldIssue(r.name)
              const hintId = `si-${r.name}-msg`
              return (
                <div key={r.name} className={`si-row ${r.control === 'group' ? 'wide' : ''}`}>
                  <span className="si-label" title={r.name}>{r.label}</span>
                  <Control row={r} value={valueOf(items, r.name)} items={items} others={others} invalid={!!iss} describedBy={iss ? hintId : undefined}
                    onSet={(v) => actions.setFields({ [r.name]: v })} />
                  {r.hint && !iss && <span className="si-hint faint">{r.hint}</span>}
                  {iss && <span id={hintId} className="si-err" role="note">{iss.msg}</span>}
                </div>
              )
            })}
          </Group>
        )
      })}
      {issues.length > 0 && (
        <section className="si-group">
          <div className="si-ghead static">Checks <span className="pt-mono faint">{issues.length}</span></div>
          <ul className="si-issues">
            {issues.slice(0, 6).map((i, k) => (
              <li key={k}><button type="button" className="linklike" onClick={() => actions.showIssue(i)}>{i.level === 'error' ? '✕' : i.level === 'warn' ? '▲' : '●'} {i.msg}</button></li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}

function RenameTitle({ name, onRename }: { name: string; onRename(s: string): void }) {
  const [edit, setEdit] = useState(false)
  if (!edit) return <button type="button" className="si-name" title="Rename (F2)" onClick={() => setEdit(true)}>{name}</button>
  return (
    <input className="si-text si-nameinput" aria-label="Name" defaultValue={name} autoFocus
      onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') { e.stopPropagation(); setEdit(false) } }}
      onBlur={(e) => { setEdit(false); if (e.target.value.trim() !== name) onRename(e.target.value) }} />
  )
}

/** Nothing selected: the Set itself (ui-spec §4.1). */
function SetSummary({ set, built, actions }: { set: SetEntity; built: Built | null; actions: InspectorActions }) {
  const counts = GROUPS.map((g) => ({ ...g, n: built ? [...built.items.values()].filter((b) => b.group === g.group).length : 0 }))
  const num: Field = { t: 'num', size: true, lo: 1, hi: 20000, unit: 'm' }
  return (
    <div className="si" aria-label="The set">
      <div className="sp-crumb si-crumb"><b>Set</b></div>
      <div className="si-head">
        <div className="si-title"><RenameTitle name={set.name} onRename={actions.setName} /><span className="faint">{siteWords(set.site)}</span></div>
      </div>
      <section className="si-group">
        <div className="si-ghead static">Site</div>
        <div className="si-gbody">
          <div className="si-row"><span className="si-label">Size</span>
            <div className="si-ctl si-pair">
              <span className="si-pairpart"><i className="si-axis">W</i><NumberInput value={set.site.w} field={num} unit="m" label="Site width" onCommit={(v) => v && actions.setSite({ w: v })} /></span>
              <span className="si-pairpart"><i className="si-axis">D</i><NumberInput value={set.site.d} field={num} unit="m" label="Site depth" onCommit={(v) => v && actions.setSite({ d: v })} /></span>
            </div>
          </div>
          <div className="si-row"><span className="si-label">Use</span>
            <div className="si-seg" role="radiogroup" aria-label="Use">
              {(['outdoor', 'stand'] as const).map((u) => <button key={u} type="button" role="radio" aria-checked={(set.site.use ?? 'outdoor') === u} className={(set.site.use ?? 'outdoor') === u ? 'on' : ''} onClick={() => actions.setSite({ use: u })}>{u}</button>)}
            </div>
          </div>
        </div>
      </section>
      <section className="si-group">
        <div className="si-ghead static">In the set</div>
        <table className="si-counts"><tbody>
          {/* People once: its row says the head count and how many crowds hold it (UAT 2026-12-20 listed it twice). */}
          {counts.map((c) => <tr key={c.group}><td>{c.label}</td><td className="pt-mono">{c.group === 'people'
            ? `${(built?.people ?? 0).toLocaleString('en')}${c.n ? ` in ${c.n} ${c.n === 1 ? 'crowd' : 'crowds'}` : ''}` : c.n}</td></tr>)}
        </tbody></table>
        <p className="faint si-safety">Crowd numbers and lanes are {SAFETY_WORDS.charAt(0).toLowerCase() + SAFETY_WORDS.slice(1)}</p>
      </section>
    </div>
  )
}
