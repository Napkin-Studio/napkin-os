// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// One client's page, as the approved mock draws it (renderClientPage, phase
// 33; gaps.md §2): the client's disc, "CLIENT · SINCE MAR 2025", the name and
// a line naming the work, the ⋯ menu (Rename, Archive); then Needs you, the
// work by tool (Briefs, Research, Ideation, Territories, Production, Decks, each with its +), the
// Brand Clan card and the decisions on record. No tool wheel: 1 to 6 open a
// tool's own page, as the wheel's number keys did.

import { readableInk } from '../agency/palette'
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent as ReactKey } from 'react'
import type { ClientRecord, LibraryItem } from '../../host'
import { activityOfItem, needsYou, strongest } from '../landing/model'
import { isRetired, startsFromBrief, toolById, toolOfApp, type Tool } from '../landing/tools'
import { isTyping } from '../landing/keys'
import { BRAND_APP } from '../landing/brandApp'
import type { BrandApi } from '../../host/brandClans'
import { BrandClans, UpdateChip } from './brandClans/BrandClans'
import { useBrandClans, useBrandState } from './brandClans/hooks'
import { researchFound, type ResearchFound } from './brandClans/model'
import { clientLine, clientLook, clientName, monogramOf, stateWords, callsIn, type Facts } from './deskData'
import { ToolIcon } from './icons'
import { Pop } from './Pop'
import { usePop } from './popKit'
import { TrashConfirm } from './TrashConfirm'
import { TrashToastView } from './TrashToast'
import type { TrashDesk, TrashState } from './trashDesk'
import './trash.css'

/** Where the shell gives no Brand Clan operations (a test, a host without them): an empty list, and every write refused in words. */
const NO_BRAND: BrandApi = (() => {
  const no = () => Promise.reject(new Error('Brand Clans are not available here.'))
  return {
    list: async () => ({ default: null, items: [], behind: [] }),
    create: no, get: no, history: no, saveDraft: no, startDraft: no, discardDraft: no, publish: no, accept: no, keep: no,
    setDefault: no, updateWork: no, putAsset: no, assetUrl: no,
  }
})()

const GROUPS = [
  { tool: 'brief', label: 'Briefs', kind: 'Brief', icon: 'brief' },
  { tool: 'research', label: 'Research', kind: 'Research', icon: 'research' },
  { tool: 'ideation', label: 'Ideation', kind: 'Ideation', icon: 'ideation' },
  { tool: 'territories', label: 'Territories', kind: 'Territories', icon: 'territories' },
  { tool: 'prod', label: 'Production', kind: 'Production', icon: 'production' },
  { tool: 'deck', label: 'Decks', kind: 'Deck', icon: 'deck' },
] as const

/** "2d", "1w", "4m", "3h": how long ago, the mock's short way. */
function short(iso: string, now = Date.now()): string {
  const s = Math.max(0, (now - new Date(iso).getTime()) / 1000)
  if (Number.isNaN(s)) return ''
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))}m`
  if (s < 86400) return `${Math.round(s / 3600)}h`
  if (s < 7 * 86400) return `${Math.round(s / 86400)}d`
  return `${Math.round(s / (7 * 86400))}w`
}

interface Props {
  client: ClientRecord
  /** This client's work, newest first. */
  items: LibraryItem[]
  facts: Facts
  live: ReadonlySet<string>
  onOpenItem: (path: string) => void
  /** Start a document of a live tool for this client. */
  onNew: (tool: Tool) => void
  /** A tool's own page for this client (the number keys). */
  onOpenTool: (tool: Tool) => void
  onSoon: (tool: Tool) => void
  /** The decisions on record: the Decisions drawer. */
  onDecisions?: () => void
  /** Rename and archive, when the host lets this screen look after the registry. */
  onRename?: (name: string) => Promise<string | null>
  onArchive?: () => Promise<string | null>
  /** The Brand Clan operations; the shell's host by default. */
  brand?: BrandApi
  /** This client's Trash: a ⋯ on every document, and the Trash link. Absent where the host has none. */
  trash?: { desk: TrashDesk; state: TrashState }
  onOpenTrash?: () => void
}

/** 'a' or 'an' before a word, by its first letter: "an exploration", "a deck" (acceptance A34). */
function an(word: string): string { return (/^[aeiou]/i.test(word) ? 'an ' : 'a ') + word }

export function ClientView({ client: c, items, facts, live, onOpenItem, onNew, onOpenTool, onSoon, onDecisions, onRename, onArchive, brand, trash, onOpenTrash }: Props) {
  const brands = useBrandClans(brand ?? NO_BRAND, c.id)
  const behind = new Map(useBrandState(brands).list?.behind.map(b => [b.path, b]) ?? [])
  const pop = usePop<'more' | 'deck' | 'row'>()
  const [rowFor, setRowFor] = useState<LibraryItem | null>(null)
  const [ask, setAsk] = useState<LibraryItem | null>(null)
  const [mode, setMode] = useState<'idle' | 'rename' | 'archive'>('idle')
  const look = clientLook(c.id, c.name)
  // The registry's display name where it shows; Rename still edits the stored name.
  const name = clientName(c)
  const work = items.filter(i => i.app_id !== BRAND_APP)
  const found = useResearchFound(brand ?? NO_BRAND, work, useBrandState(brands).list?.items ?? [])
  const needing = work.filter(needsYou)
  const calls = work.reduce((n, i) => n + callsIn(i), 0)
  const since = new Date(c.created_at)
  const sinceWords = Number.isNaN(since.getTime()) ? '' : ` · SINCE ${since.toLocaleDateString('en-GB', { month: 'short', year: 'numeric' }).toUpperCase()}`
  const lead = clientLine(work)
  const line = work.length === 0 ? 'No work yet'
    : calls ? `${lead.split(' · ')[0]} live · ${calls} call${calls === 1 ? '' : 's'} need${calls === 1 ? 's' : ''} you` : lead
  const decisions = work.reduce((n, i) => n + (facts[i.path]?.decisions ?? 0), 0)
  const read = work.filter(i => facts[i.path]).length

  // The number keys open a tool's own page, wherever the focus is on this page, except in a field.
  const pick = useRef<(i: number) => void>(() => {})
  useEffect(() => {
    pick.current = (i: number) => {
      const t = toolById(GROUPS[i].tool)
      if (!t) return
      if (live.has(t.id)) onOpenTool(t)
      else onSoon(t)
    }
  })
  useEffect(() => {
    const onNumber = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || isTyping(e.target)) return
      if (!/^[1-9]$/.test(e.key) || Number(e.key) > GROUPS.length) return
      e.preventDefault()
      pick.current(Number(e.key) - 1)
    }
    document.addEventListener('keydown', onNumber)
    return () => document.removeEventListener('keydown', onNumber)
  }, [])

  const row = (i: LibraryItem) => {
    const t = toolOfApp(i.app_id)
    const g = GROUPS.find(x => x.tool === t?.id)
    const st = stateWords(i)
    const open = (
      <button type="button" className="cp-row" data-testid="work-item" onClick={() => onOpenItem(i.path)}>
        <span className={`cp-ico k-${g?.icon ?? 'production'}`}><ToolIcon tool={g?.icon ?? 'production'} /></span>
        <span className="cp-t"><b>{i.title || 'Untitled'}</b><small>{g?.kind ?? 'Other'}{behind.has(i.path) && <UpdateChip controller={brands} behind={behind.get(i.path)!} />}</small></span>
        <span className={`cp-st ${st.needs ? 'needs' : st.working ? 'working' : ''}`}>{st.text}</span>
        <span className="cp-d">{short(i.updated_at)}</span>
      </button>
    )
    if (!trash) return <div key={i.path} className="cp-rw">{open}</div>
    return (
      <div key={i.path} className="cp-rw">
        {open}
        <button type="button" className="cp-dots" data-testid="row-more" aria-label={`Options for ${i.title || 'Untitled'}`} aria-haspopup="menu"
          aria-expanded={pop.open?.key === 'row' && rowFor?.path === i.path}
          onClick={e => { setRowFor(i); pop.toggle('row', e.currentTarget) }}>⋯</button>
      </div>
    )
  }

  const groups = GROUPS.map((g, n) => ({ ...g, n, docs: work.filter(i => toolOfApp(i.app_id)?.id === g.tool) }))
    // A new client lists Briefs and Research, and Ideation, Territories and Production when this person has them (Production's
    // blank films are not kept, so waiting for one would hide it); Decks once there is one (the mock's client page).
    .filter(g => g.docs.length > 0 || g.tool === 'brief' || g.tool === 'research' || ((g.tool === 'ideation' || g.tool === 'territories' || g.tool === 'prod') && live.has(g.tool) && !isRetired(g.tool, live)))
  // Each group's heading opens its tool's own page: one tab stop for them (roving), the arrows move it, as the tool wheel did.
  const [at, setAt] = useState(0)
  const heads = useRef<(HTMLButtonElement | null)[]>([])
  const onHeadKey = (e: ReactKey, i: number) => {
    const k = groups.length
    const to = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? (i + 1) % k : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? (i - 1 + k) % k
      : e.key === 'Home' ? 0 : e.key === 'End' ? k - 1 : -1
    if (to < 0) return
    e.preventDefault()
    setAt(to)
    heads.current[to]?.focus()
  }
  const toolSaid = (g: (typeof groups)[number]) => {
    const t = toolById(g.tool)!
    const on = live.has(t.id)
    const needs = g.docs.filter(needsYou).length
    const what = !on ? 'coming soon' : g.docs.length === 0 ? 'none open, start one' : `${g.docs.length} open${needs ? ', needs you' : ''}`
    return `${t.full} for ${name}, ${what} (${g.n + 1} of ${GROUPS.length})`
  }
  const other = work.filter(i => !toolOfApp(i.app_id) || !GROUPS.some(g => g.tool === toolOfApp(i.app_id)!.id))
  const sources = work.filter(i => ['brief', 'research'].includes(toolOfApp(i.app_id)?.id ?? ''))

  return (
    <div className="nui nui-page" data-testid="client-page" data-client={c.id}>
      <div className="studio-shell">
        <main id="view-client">
          <header className="cp-head">
            <span className="cl-disc cp-disc" style={{ ['--cl' as string]: look.cl, ['--cl-ink' as string]: readableInk(look.cl, look.ink) }}>
              {/* the mock's flat disc: the client's colour and monogram (the desk keeps its circles) */}
              <b>{monogramOf(c)}</b>
            </span>
            <div>
              <div className="eyebrow">CLIENT{sinceWords}</div>
              <h1 className="hero-title" tabIndex={-1}>{name}<span className="period-dot" aria-hidden /></h1>
              <p className="hero-sub" data-testid="client-line">{line}</p>
            </div>
            {(onRename || onArchive) && (
              <button type="button" className="p33-more cp-more-btn" id="p33-cp-more" title="Client options" aria-label={`Options for ${name}`}
                aria-haspopup="menu" aria-expanded={pop.open?.key === 'more'} data-testid="client-more"
                onClick={e => pop.toggle('more', e.currentTarget)}>⋯</button>
            )}
          </header>
          {mode === 'rename' && onRename && <RenameForm name={c.name} onRename={onRename} onClose={() => setMode('idle')} />}
          {mode === 'archive' && onArchive && <ArchiveConfirm name={c.name} onArchive={onArchive} onClose={() => setMode('idle')} />}

          {needing.length > 0 && (
            <section className="cp-sec" aria-label={`Needs you for ${name}`} data-testid="client-needs">
              <h2 className="cp-h">Needs you</h2>
              <div className="cp-box">{needing.map(row)}</div>
            </section>
          )}

          {work.length === 0 && <p className="cp-none" data-testid="no-work">No work yet. Start the first brief or research for {name} with its +.</p>}

          <div role="group" aria-label={`Tools for ${name}`} style={{ display: 'contents' }}>
          {groups.map((g, gi) => {
            const t = toolById(g.tool)!
            const on = live.has(t.id)
            return (
              <section key={g.tool} className={`cp-sec cp-group k-${g.icon}`} data-testid={`group-${g.tool}`} aria-label={`${g.label} for ${name}`}>
                <div className="cp-hrow">
                  <h2 className="cp-h">
                    <button type="button" className="cp-tool" data-testid={`tool-${g.tool}`} data-activity={strongest(g.docs.map(activityOfItem))} ref={el => { heads.current[gi] = el }}
                      tabIndex={gi === Math.min(at, groups.length - 1) ? 0 : -1} aria-keyshortcuts={String(g.n + 1)} aria-label={toolSaid(g)}
                      aria-disabled={on ? undefined : true} onFocus={() => setAt(gi)} onKeyDown={e => onHeadKey(e, gi)}
                      onClick={() => { if (on) onOpenTool(t); else onSoon(t) }}>
                      <span className={`cp-ico k-${g.icon}`}><ToolIcon tool={g.icon} /></span>{g.label}<small>{g.docs.length}</small>
                    </button>
                  </h2>
                  {/* A retired tool (Territories, once Ideation is live) starts nothing new: no "+". */}
                  {!isRetired(g.tool, live) && <span className="cp-new">
                    <button type="button" className="cp-plus" data-new={g.tool} data-testid={`new-${g.tool}`}
                      title={on ? (startsFromBrief(t) ? 'Start from a brief' : `New ${t.noun[0]}`) : `${t.full} is coming soon`} aria-label={on ? (startsFromBrief(t) ? `Start ${an(t.noun[0])} for ${name} from a brief` : `New ${t.noun[0]} for ${name}`) : `${t.full} is coming soon`}
                      aria-disabled={on ? undefined : true}
                      onClick={e => {
                        if (!on) { onSoon(t); return }
                        if (g.tool === 'deck' && sources.length) pop.toggle('deck', e.currentTarget)
                        else onNew(t)
                      }}>+</button>
                  </span>}
                </div>
                <div className="cp-box">{g.docs.length ? g.docs.map(row) : <p className="cp-empty">{startsFromBrief(t) ? 'Start from a brief.' : 'Nothing here yet.'}</p>}</div>
              </section>
            )
          })}
          </div>
          {other.length > 0 && (
            <section className="cp-sec cp-group" data-testid="group-other">
              <div className="cp-hrow"><h2 className="cp-h">Other<small>{other.length}</small></h2></div>
              <div className="cp-box">{other.map(row)}</div>
            </section>
          )}

          <BrandClans controller={brands} name={name} found={found} />

          {trash && onOpenTrash && trash.state.rows.length > 0 && (
            <p className="cp-record cp-trash"><button type="button" className="side-link" data-testid="trash-link" onClick={onOpenTrash}>Trash ({trash.state.rows.length})</button></p>
          )}
          {read > 0 && (
            <p className="cp-record">
              <button type="button" className="side-link" onClick={onDecisions} data-testid="client-record">
                {decisions} decision{decisions === 1 ? '' : 's'} on the record · {read} document{read === 1 ? '' : 's'}
              </button>
            </p>
          )}
        </main>
      </div>

      {pop.open?.key === 'more' && (
        <Pop anchor={pop.open.anchor} align="right" onClose={pop.close} label={`Options for ${name}`} testid="client-menu">
          {onRename && <button type="button" role="menuitem" onClick={() => { pop.close(false); setMode('rename') }}>Rename<small>How the client shows across the studio</small></button>}
          {onArchive && <button type="button" role="menuitem" onClick={() => { pop.close(false); setMode('archive') }}>Archive<small>Off the desk; restore it any time</small></button>}
        </Pop>
      )}
      {pop.open?.key === 'row' && rowFor && (
        <Pop anchor={pop.open.anchor} align="right" onClose={pop.close} label={`Options for ${rowFor.title || 'Untitled'}`} testid="row-menu">
          <button type="button" role="menuitem" onClick={() => { pop.close(false); setAsk(rowFor) }}>Move to Trash<small>Restorable for 30 days</small></button>
        </Pop>
      )}
      {ask && trash && <TrashConfirm title={ask.title || 'Untitled'} onCancel={() => setAsk(null)} onConfirm={() => { const p = ask.path; setAsk(null); void trash.desk.move(p) }} />}
      {trash && <TrashToastView state={trash.state} desk={trash.desk} />}
      {pop.open?.key === 'deck' && (
        <Pop anchor={pop.open.anchor} align="right" onClose={pop.close} label="Start a deck from" testid="deck-from">
          <div className="pp-h">Start a deck from</div>
          {sources.map(s => (
            <button key={s.path} type="button" role="menuitem" onClick={() => { pop.close(false); onOpenItem(s.path) }}>
              {s.title || 'Untitled'}<small>{toolOfApp(s.app_id)?.id === 'brief' ? 'Brief' : 'Research'} · opens it; Portals makes the deck</small>
            </button>
          ))}
          <button type="button" role="menuitem" onClick={() => { pop.close(false); onNew(toolById('deck')!) }}>A blank deck<small>Start from nothing</small></button>
        </Pop>
      )}
    </div>
  )
}

function RenameForm({ name, onRename, onClose }: { name: string; onRename: (name: string) => Promise<string | null>; onClose: () => void }) {
  const [value, setValue] = useState(name)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    const v = value.trim()
    if (!v || v === name) return
    setBusy(true); setError(null)
    const refused = await onRename(v)
    setBusy(false)
    if (refused) setError(refused)
    else onClose()
  }
  return (
    <form className="cl-add-form" aria-label={`Rename ${name}`} data-testid="rename-form" onSubmit={submit}
      onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); onClose() } }}>
      <label>New name<input autoFocus autoComplete="off" maxLength={60} value={value} onChange={e => setValue(e.target.value)} aria-invalid={error ? true : undefined} /></label>
      <button type="submit" className="btn-rect primary" disabled={busy || !value.trim() || value.trim() === name}>{busy ? 'Saving…' : 'Rename'}</button>
      <button type="button" className="btn-rect" onClick={onClose}>Cancel</button>
      <p className="cl-add-err" role={error ? 'alert' : undefined}>{error ?? 'Its work keeps its link: documents follow the client, not the name.'}</p>
    </form>
  )
}

function ArchiveConfirm({ name, onArchive, onClose }: { name: string; onArchive: () => Promise<string | null>; onClose: () => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  return (
    <div className="cl-add-form" role="group" aria-label={`Archive ${name}`} data-testid="archive-confirm"
      onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); onClose() } }}>
      <p className="cl-add-msg">Archive {name}? It leaves the desk. Its work is kept, and Archived on the desk brings it back.</p>
      <button type="button" className="btn-rect primary" autoFocus disabled={busy}
        onClick={async () => { setBusy(true); const r = await onArchive(); setBusy(false); if (r) setError(r) }}>{busy ? 'Archiving…' : `Archive ${name}`}</button>
      <button type="button" className="btn-rect" onClick={onClose}>Keep it</button>
      {error && <p className="cl-add-err" role="alert">{error}</p>}
    </div>
  )
}

/**
 * What this client's research found (Brand Clan phase 2): each Research document's proposed category players that the default
 * Brand Clan does not hold yet. Read through the host's document data; nothing is written here.
 */
function useResearchFound(api: BrandApi, work: LibraryItem[], clans: { path: string; default: boolean }[]): ResearchFound[] {
  const [found, setFound] = useState<ResearchFound[]>([])
  const research = work.filter(i => i.app_id === 'ie.napkin.campaign-research').map(i => `${i.path}|${i.title ?? ''}`).join(',')
  const target = (clans.find(c => c.default) ?? clans[0])?.path ?? ''
  useEffect(() => {
    let live = true
    const read = api.documentData
    if (!read || !research || !target) return
    void (async () => {
      const bible = await api.get(target).then(v => (v.draft ? v.draft.candidate : v.data), () => null)
      const out: ResearchFound[] = []
      for (const r of research.split(',')) {
        const [path, title] = r.split('|')
        const d = await read(path).catch(() => null)
        const f = d ? researchFound({ document_id: path, title: d.title || title || 'Research', data: d.data }, bible) : null
        if (f) out.push(f)
      }
      if (live) setFound(out)
    })()
    return () => { live = false }
  }, [api, research, target])
  return research && target ? found : []
}
