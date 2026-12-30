// The room's left panel (ui-spec §3): Items (the outliner), Kit (the asset browser) and Refs (the pictures linked to
// this set on the canvas). Rows are 32 px on a fine pointer and 44 px on a coarse one (owner O8).

import { KIT_TYPE, kitDrag } from './kitDrag'
import { useMemo, useState } from 'react'
import type { ProductionDocument } from '../contracts/types'
import { useBlobUrl } from '../ui/hooks'
import { GROUPS, type Built, type ItemGroup, type SetEngine } from './engine'
import { PinGlyph } from './Inspector'
import { unitWords } from './planView'
import { briefPictures, linkedRefs, type BriefPictureRef } from './refs'
import { notSentWhy } from './briefPictures'
import { itemName, itemsInOrder, isPinned, siteWords, type SetEntity } from './model'
import { phaseColour, phasesOf, spanOf, spanWords } from './phases'

export type LeftTab = 'items' | 'kit' | 'refs' | 'quantities' | 'needs'
type Filter = 'all' | 'structures' | 'people' | 'pinned' | 'checks'
const FILTERS: readonly { id: Filter; label: string }[] = [
  { id: 'all', label: 'All' }, { id: 'structures', label: 'Structures' }, { id: 'people', label: 'People' }, { id: 'pinned', label: 'Pinned' }, { id: 'checks', label: 'With checks' },
]

const SWATCH: Record<ItemGroup, string> = { structures: 'var(--set-structures)', rows: 'var(--set-rows)', paths: 'var(--set-paths)', people: 'var(--set-people)', dressing: 'var(--set-dressing)' }

const EyeGlyph = ({ off }: { off: boolean }) => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
    <path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z" /><circle cx="8" cy="8" r="2" />{off && <path d="M2 14 14 2" />}
  </svg>
)

export interface OutlinerActions {
  select(ids: string[], how: 'only' | 'toggle' | 'range'): void
  frame(ids: string[]): void
  togglePin(id: string): void
  toggleHide(id: string): void
  rename(id: string, label: string): void
}

export function Outliner({ set, built, selected, hidden, away, groups, actions }: {
  set: SetEntity; built: Built | null; selected: readonly string[]; hidden: ReadonlySet<string>; actions: OutlinerActions
  /** The items that do not stand in the phase shown: listed, dimmed (features/set-phases.clan). */
  away?: ReadonlySet<string>
  /** The set as built whole, for the group of an item the phase shown leaves out. */
  groups?: Built | null
}) {
  const phases = useMemo(() => phasesOf(set), [set])
  const groupOf = (id: string): ItemGroup => built?.items.get(id)?.group ?? groups?.items.get(id)?.group ?? 'structures'
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [closed, setClosed] = useState<Set<ItemGroup>>(new Set())
  const [renaming, setRenaming] = useState<string | null>(null)
  const items = useMemo(() => itemsInOrder(set), [set])
  const checksOf = useMemo(() => {
    const m = new Map<string, { n: number; level: 'error' | 'warn' }>()
    for (const i of built?.issues ?? []) {
      if (i.level === 'info') continue
      for (const id of new Set([i.id, ...(i.ids ?? [])])) {
        const was = m.get(id)
        m.set(id, { n: (was?.n ?? 0) + 1, level: was?.level === 'error' || i.level === 'error' ? 'error' : 'warn' })
      }
    }
    return m
  }, [built])
  const s = q.trim().toLowerCase()
  const shown = items.filter((it) => {
    if (s && ![it.id, it.kind, it.label ?? '', it.name ?? '', JSON.stringify((it as { sign?: unknown }).sign ?? '')].some((x) => x.toLowerCase().includes(s))) return false
    if (filter === 'structures') return groupOf(it.id) === 'structures'
    if (filter === 'people') return groupOf(it.id) === 'people'
    if (filter === 'pinned') return isPinned(it)
    if (filter === 'checks') return checksOf.has(it.id)
    return true
  })
  const people = built?.people ?? 0
  return (
    <div className="sl-items">
      {/* Find and one Show menu (one button, many options; the owner's cleaner room, 2026-12-20). */}
      <div className="sl-findrow">
        <input className="sl-search" type="search" placeholder="Find in the set" aria-label="Find in the set" value={q} onChange={(e) => setQ(e.target.value)} data-set-find="" />
        <label className={`sl-filter ${filter !== 'all' ? 'on' : ''}`}><span className="sr-only">Show</span>
          <select value={filter} onChange={(e) => setFilter(e.target.value as Filter)}>
            {FILTERS.map((f) => <option key={f.id} value={f.id}>{f.id === 'all' ? 'Filter' : f.label}</option>)}
          </select>
        </label>
      </div>
      <div className="sl-tree" role="tree" aria-label="Items" aria-multiselectable="true">
        <div className="sl-ghead static"><span>Site</span><span className="pt-mono">{siteWords(set.site)}</span></div>
        <div className="sl-row site" role="treeitem" aria-selected={false}>
          <i className="sl-sw" style={{ background: 'var(--set-ground)' }} />
          <span className="sl-name">Ground · {set.site.use ?? 'outdoor'}</span>
          <span className="sl-facts pt-mono">lanes {set.site.use === 'stand' ? '1.2' : '4'} m</span>
        </div>
        {GROUPS.map((g) => {
          const these = shown.filter((it) => groupOf(it.id) === g.group)
          if (!these.length) return null
          const open = !closed.has(g.group)
          return (
            <div key={g.group} role="group" aria-label={g.label}>
              <button type="button" className="sl-ghead" aria-expanded={open} onClick={() => setClosed((c) => { const n = new Set(c); if (open) n.add(g.group); else n.delete(g.group); return n })}>
                <span>{g.label}</span><span className="pt-mono">{g.group === 'people' ? people.toLocaleString('en') : these.length}</span>
              </button>
              {open && these.map((it) => {
                const on = selected.includes(it.id)
                const ck = checksOf.get(it.id)
                const pinned = isPinned(it)
                const off = hidden.has(it.id)
                const gone = !!away?.has(it.id)
                const when = spanWords(it, phases)
                return (
                  <div key={it.id} className={`sl-row ${on ? 'on' : ''} ${off ? 'off' : ''} ${gone ? 'away' : ''}`} data-away={gone ? '' : undefined} role="treeitem" aria-selected={on} tabIndex={on ? 0 : -1} data-item={it.id}
                    onClick={(e) => actions.select([it.id], e.shiftKey ? 'range' : e.metaKey || e.ctrlKey ? 'toggle' : 'only')}
                    onDoubleClick={() => actions.frame([it.id])}
                    onKeyDown={(e) => { if (e.key === 'F2') { e.preventDefault(); setRenaming(it.id) } }}>
                    <i className="sl-sw" style={{ background: SWATCH[g.group] }} />
                    {renaming === it.id ? (
                      <input className="sl-rename" aria-label="Name" defaultValue={itemName(it.id, it)} autoFocus onClick={(e) => e.stopPropagation()}
                        onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setRenaming(null) }}
                        onBlur={(e) => { setRenaming(null); actions.rename(it.id, e.target.value) }} />
                    ) : <span className="sl-name" title={gone ? `Not standing in the phase shown${when ? ` (${when})` : ''}` : undefined}>{itemName(it.id, it)}{it.owner === 'claude' && <span className="si-cbadge" title="Made by the Producer">P</span>}
                      {when && <i className="sl-phase" style={{ background: phaseColour(spanOf(it, phases)[0]) }} title={when} aria-label={when} />}</span>}
                    <span className="sl-facts pt-mono">{built?.items.get(it.id)?.facts}</span>
                    {ck ? <span className={`sl-dot ${ck.level}`} title={`${ck.n} ${ck.n === 1 ? 'check' : 'checks'}`} aria-label={`${ck.n} ${ck.n === 1 ? 'check' : 'checks'}`} /> : <span className="sl-dot none" />}
                    <button type="button" className={`sl-col ${pinned ? 'set' : ''}`} aria-pressed={pinned} aria-label={pinned ? `Unpin ${itemName(it.id, it)}` : `Pin ${itemName(it.id, it)}`} title={pinned ? 'Pinned: The Producer won’t move it' : 'Pin'}
                      onClick={(e) => { e.stopPropagation(); actions.togglePin(it.id) }}><PinGlyph /></button>
                    <button type="button" className={`sl-col ${off ? 'set' : ''}`} aria-pressed={off} aria-label={off ? `Show ${itemName(it.id, it)}` : `Hide ${itemName(it.id, it)} in the view`} title="Hide in the view (only for you)"
                      onClick={(e) => { e.stopPropagation(); actions.toggleHide(it.id) }}><EyeGlyph off={off} /></button>
                  </div>
                )
              })}
            </div>
          )
        })}
        {!items.length && <p className="sl-empty faint">Nothing here yet. Place pieces from the Kit, or ask the Producer in the Booth (/).</p>}
      </div>
    </div>
  )
}

export function Kit({ engine, onPlace }: { engine: SetEngine; onPlace(kind: string): void }) {
  const kinds = engine.kinds()
  const catalogs = [...new Set(kinds.map((k) => k.catalog))]
  return (
    <div className="sl-kit">
      {catalogs.map((c) => (
        <section key={c} className="sl-cat">
          <div className="sl-ghead static"><span>{c}</span></div>
          <div className="sl-tiles">
            {kinds.filter((k) => k.catalog === c).map((k) => {
              const d = engine.defaults(k.key, [0, 0])
              const dims = unitWords(d) ? unitWords(d) : typeof d.w === 'number' && typeof d.d === 'number' ? `${d.w}×${d.d}${typeof d.h === 'number' ? `×${d.h}` : ''} m` : typeof d.r === 'number' ? `r ${d.r} m` : typeof d.span === 'number' ? `span ${d.span} m` : ''
              return (
                <button key={k.key} type="button" className="sl-tile" onClick={() => onPlace(k.key)} title={`${k.label}: click to place it in the middle of the view, or drag it where it goes`}
                  draggable data-kit={k.key}
                  onDragStart={(e) => { kitDrag.kind = k.key; e.dataTransfer.setData(KIT_TYPE, k.key); e.dataTransfer.effectAllowed = 'copy' }}
                  onDragEnd={() => { kitDrag.kind = null }}>
                  <b>{k.label}</b><span className="pt-mono faint">{dims}</span>
                </button>
              )
            })}
          </div>
        </section>
      ))}
    </div>
  )
}

/** What the Refs tab offers for the drawing under the plan (features/set-underlay.clan). */
export interface RefUnder {
  /** The reference under the plan now, if any. */
  ref: string | null
  /** Put this linked picture under the plan. */
  put(ref: { id: string; asset: string; name: string }): void
}

function RefTile({ r, under }: { r: { id: string; role: string; asset?: string; name: string; label?: string }; under?: RefUnder }) {
  const url = useBlobUrl(r.asset)
  const name = r.label ?? r.name
  // A Brand Clan's logo is not a drawing of the site: only a linked picture can go under the plan.
  const can = !!under && !!r.asset && r.role !== 'brand'
  return (
    <div className="sl-ref" data-ref={r.id}>
      <span className="sl-refpic">{url ? <img src={url} alt="" draggable={false} /> : null}</span>
      <span className="sl-refname">{r.name}</span>
      {can && (under!.ref === r.id
        ? <span className="sl-refunder on">Under the plan</span>
        : <button type="button" className="sl-refunder" aria-label={`Put ${name} under the plan`} title="Lay this picture under the plan, to trace it at its real scale"
          onClick={() => under!.put({ id: r.id, asset: r.asset!, name })}>Put under the plan</button>)}
    </div>
  )
}

export function Refs({ doc, setId, under, keep }: { doc: ProductionDocument; setId: string; under?: RefUnder; keep?: (p: BriefPictureRef) => void }) {
  const refs = linkedRefs(doc, setId)
  const roles = [...new Set(refs.map((r) => r.role))]
  // The linked brief's own pictures (features/producer-whole-brief.clan): they go to the Producer like the set's own.
  const fromBrief = briefPictures(doc, setId)
  if (!refs.length && !fromBrief.length) return <p className="sl-empty faint">No pictures linked yet. On the canvas, link a site map, artwork, a logo or a texture into this set.</p>
  return (
    <div className="sl-refs">
      {roles.map((role) => (
        <section key={role}>
          <div className="sl-ghead static"><span>{role.replace(/_/g, ' ')}</span><span className="pt-mono">{refs.filter((r) => r.role === role).length}</span></div>
          <div className="sl-refgrid">{refs.filter((r) => r.role === role).map((r) => <RefTile key={r.id} r={r} under={under} />)}</div>
        </section>
      ))}
      {fromBrief.length > 0 && (
        <section data-group="brief">
          <div className="sl-ghead static" title={`The pictures in ${fromBrief[0].brief.title}: they go to the Producer for the look, never as artwork or a logo`}><span>From the brief</span><span className="pt-mono">{fromBrief.length}</span></div>
          <div className="sl-refgrid">{fromBrief.map((p) => <BriefTile key={p.id} p={p} keep={keep} />)}</div>
        </section>
      )}
    </div>
  )
}

function BriefTile({ p, keep }: { p: BriefPictureRef; keep?: (p: BriefPictureRef) => void }) {
  const url = useBlobUrl(p.asset)
  const why = notSentWhy(p.id)
  return (
    <div className="sl-ref" data-ref={p.id} title={why ? `Not sent last time: ${why}` : p.picture.caption ? `${p.picture.caption} (${p.picture.label})` : p.picture.label}>
      <span className="sl-refpic">{url ? <img src={url} alt="" draggable={false} /> : null}</span>
      <span className="sl-refname">{p.name}</span>
      <span className="sl-refunder">{why ? 'Not sent' : `${p.role.replace(/_/g, ' ')}${p.picture.role && p.picture.role.toLowerCase() !== p.role.replace(/_/g, ' ') ? ` · ${p.picture.role}` : ''}`}</span>
      {keep && <button type="button" className="sl-refunder" aria-label={`Keep ${p.name} as a reference`} title="Keep this picture as one of the set's own references, to give it another role or put it under the plan"
        onClick={() => keep(p)}>Keep as a reference</button>}
    </div>
  )
}
