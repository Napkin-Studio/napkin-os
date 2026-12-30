// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The one OS bar, as the approved mock draws it (design/new-ui
// napkin-app-v1.html, phases 26 to 36; gaps.md §3 and §13.1, §13.4). Left,
// who and where: the medallion (the way home, and the one mark that changes
// when the document you are IN needs you), the agency's pill (back to the
// desk, as the medallion), and the client chip (back to the client, or on the
// client page a switcher). Then the document, left-aligned (phase 36): its
// tool's icon and its name in serif with "saved · valid ✓" under it and the
// document menu on it, Portals (what it was made from, what was made from it,
// what it can become: features/os-bar-portals.clan) and Share. Right:
// the app's own chips and buttons, Client review, the beta badge, the theme,
// the crew in the document, your avatar (its menu: who you are, Offline
// copies, Sign out; owner, 2026-11-11), and Decisions, the bar's one needs-your-call
// signal (amber with the count). No state pill (phase 26: state lives in the
// app's own side tab).
//
// Pure: everything it shows comes in as props, so a test can draw every state
// with no host.

import { Fragment, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode, type Ref } from 'react'
import { LogoSpinner } from '../brand/LogoSpinner'
import { TrashConfirm } from '../shell/nui/TrashConfirm'
import { accountItems, docMenuItems, linkList, plural, portalsInput, pressPortals, shareItems, type Account, type BarPlace, type ClientChip, type Crew, type DocBar, type LinkRow, type MenuItem } from './barMenus'
import { PortalsPanel } from '../frame/Portals'
import { BottomLine, DecisionsTab, Plate, type LineItem } from '../frame/BottomLine'
import { asToolKey } from '../frame/tools'
import { HowItWorksPanel, ToolCardPanel } from '../frame/ToolCard'
import { plateDot, toolCardOf } from '../frame/toolCardModel'
import { portalsOf } from '../frame/portalsModel'
import { staticMarkSvg } from '../brand/deepOSvg'
import { DeepOMark } from '../brand/DeepOMark'
import type { MarkTarget } from './medallionMotion'
import { modeOf } from '../shell/appBar'

/** The tightest the document bar goes (the levels are listed where `fit` is kept). */
const FIT_MAX = 7
/** The room the document's name keeps before the bar gives anything else up (owner, 2026-11-23; tests/topbarFit.test.ts). */
const TITLE_MIN = 150
import { useEngaged } from './markStore'
import { markOf, type AgencyLogo } from '../shell/agency/palette'
import ThemeToggle from './ThemeToggle'
import { setThemeChoice, useThemeChoice, type ThemeChoice } from '../theme'
import { roles } from '../shell/agents/engine'
import { DogfoodBadge } from '../dogfood/Dogfood'
import { dogfoodState, subscribe as subscribeDogfood } from '../dogfood/recorder'
import { betaNoticeOpener } from '../dogfood/notice'
import { feedbackOpener } from '../dogfood/pointer'
import { Pop } from '../shell/nui/Pop'
import CreditsButton from './CreditsButton'
import { usePop } from '../shell/nui/popKit'
import { ToolIcon } from '../shell/nui/icons'
import './chrome.css'

export type { Account, ClientChip, Crew, DocBar, DocState, MenuItem, ToolBrand } from './barMenus'

interface Props {
  /** The signed-in agency's name, on the pill. */
  agency: string
  /** The agency's marks for the pill (palette.ts pillLogoOf): its wordmark instead of the name, its icon on a narrow bar. */
  agencyLogo?: AgencyLogo
  /** The agency pill: back to the desk (owner, 2026-11-11); else the medallion's way home. */
  onAgency?: () => void
  /** The medallion: back to the studio. */
  onHome: () => void
  /** The medallion's colours: the agency's base and accent (shell/agency/palette.ts), else Napkin's. */
  mark?: { base: string; accent: string }
  /**
   * The medallion's state: the app the person is IN needs them (the open
   * document has something blocking its lock). Never shown on the desk, and
   * never from another client's work: that is the Decisions count's job.
   */
  attention?: boolean
  /** What the medallion is told (the host owns its state); else asleep until the person engages, then awake. */
  markTarget?: MarkTarget
  /** The client chip after the pill: in a document, back to its client; on the client page, the switcher. */
  client?: ClientChip | null
  /** The needs-your-call count beside Decisions. Desk: across all clients; document: needsOf(view) less what was set aside. */
  needs: number
  /** Decisions: the drawer in a document; on the desk, the calls across clients. */
  onDecisions?: () => void
  decisionsOpen?: boolean
  /** Extra tools at the end of the bar (the desk's, when a caller has any). */
  tools?: ReactNode
  /** Who is signed in, and the way out; absent where there are no accounts. */
  user?: string | null
  onSignOut?: () => void
  /** Who is signed in: the avatar at the right, and its menu. */
  account?: Account
  /** The open document; absent on the desk. */
  doc?: DocBar
  /** A tool's home for the client (no document): named in the app slot, as the mock's "Briefs". */
  place?: BarPlace | null
}

type PopKey = 'account' | 'client' | 'doc' | 'portals' | 'share' | 'link'

/** A popover's rows: a button per item, with its hint; a rule above `apart`; disabled ones say why. */
function Rows({ items, close }: { items: MenuItem[]; close: (refocus: boolean) => void }) {
  return <>{items.map(item => (
    <Fragment key={item.label}>
      {item.apart && <hr />}
      {item.head && <div className="pp-h">{item.head}</div>}
      <button
        type="button"
        role="menuitem"
        aria-disabled={item.disabled || undefined}
        data-dogfood={`menu: ${item.label}`}
        onClick={() => { if (item.disabled) return; if (!item.stays) close(true); item.run() }}
      >
        {item.label}{item.key && <kbd className="mi-key">{item.key}</kbd>}
        {item.hint && <small>{item.hint}</small>}
      </button>
    </Fragment>
  ))}</>
}

const THEMES: { id: ThemeChoice; label: string }[] = [{ id: 'light', label: 'Light' }, { id: 'dark', label: 'Dark' }, { id: 'system', label: 'System' }]

/** Theme: Light · Dark · System, as the Production Tool's account menu has it; applies at once, the menu stays open. */
function ThemeChoices() {
  const choice = useThemeChoice()
  return (
    <div className="pp-theme" data-testid="theme-choices">
      <span id="pp-theme-label">Theme</span>
      <span className="pp-seg" role="radiogroup" aria-labelledby="pp-theme-label">
        {THEMES.map(t => (
          <button key={t.id} type="button" role="radio" aria-checked={choice === t.id} onClick={() => setThemeChoice(t.id)}>{t.label}</button>
        ))}
      </span>
    </div>
  )
}

/** "dev@napkin" as "@dev · napkin", the way the Production Tool names who you are. */
function handleLine(user: string): string {
  const at = user.indexOf('@')
  return at > 0 ? `@${user.slice(0, at)} · ${user.slice(at + 1)}` : `@${user}`
}

/** The medallion: the mock's satin mark in a raised circle; it warms and rings when the app you are in needs you. */
function Medallion({ onHome, attention, mark, target }: { onHome: () => void; attention?: boolean; mark: { base: string; accent: string }; target?: MarkTarget }) {
  const engaged = useEngaged()
  const told: MarkTarget = target ?? (attention ? { state: 'needs', progress: 0.85 } : { state: engaged ? 'awake' : 'sleep', progress: 0 })
  return (
    <button
      type="button"
      className="m1-medallion"
      id="header-medallion"
      data-attention={attention || undefined}
      data-testid="medallion"
      onClick={onHome}
      title={attention ? 'Back to the studio. This document needs you.' : 'Back to the studio'}
      aria-label={attention ? 'Back to the studio (this document needs you)' : 'Back to the studio'}
    >
      <DeepOMark size={54} palette={mark} shared state={told.state} progress={told.progress} kind={told.kind} stage={told.stage} testId="medallion-mark" />
    </button>
  )
}

/**
 * The Link list (Portals › Link …): this client's documents, newest first, a
 * search that finds any client's, and all clients grouped by client, this
 * client first.
 */
export function LinkPicker({ doc, close, startQuery = '', startAll = false }: {
  doc: DocBar; close: (refocus: boolean) => void; startQuery?: string; startAll?: boolean
}) {
  const [query, setQuery] = useState(startQuery)
  const [all, setAll] = useState(startAll)
  const list = linkList(doc, query)
  const many = plural(list.noun)
  const row = (r: LinkRow) => (
    <div key={r.target.document_id} className="pp-link" data-testid="link-row" data-state={r.state}>
      <span className="pp-link-t"><b>{r.target.title}</b><small>{r.sub}</small></span>
      {r.state === 'linked'
        ? <span className="pp-linked">Linked</span>
        : <button type="button" role="menuitem" className="pp-act" aria-label={`Link ${r.target.title}`}
            aria-disabled={r.state === 'locked' || undefined} title={r.state === 'locked' ? list.locked ?? undefined : `Link ${r.target.title} into this one`}
            data-dogfood="menu: link research"
            onClick={() => { if (r.state === 'locked') return; close(true); r.run() }}>Link</button>}
    </div>
  )
  const search = (placeholder: string) => (
    <label className="pp-search">
      <span aria-hidden>⌕</span>
      <input type="search" value={query} placeholder={placeholder} aria-label={placeholder} data-testid="link-search"
        onChange={e => setQuery(e.target.value)}
        onKeyDown={e => { if (e.key !== 'Escape' && e.key !== 'ArrowDown' && e.key !== 'ArrowUp') e.stopPropagation() }} />
    </label>
  )
  const empty = (said: string) => <p className="tba-empty">{said}</p>
  return <>
    {list.locked && <p className="tba-gate" data-testid="link-locked">{list.locked}</p>}
    {all ? <>
      <div className="pp-h">Link {list.noun} · all clients</div>
      {search('Search by name or client')}
      {list.groups.length ? list.groups.map(g => (
        <div key={g.name} role="group" aria-label={g.name} data-testid="link-group">
          <div className="pp-h">{g.name}{g.here && ' · this client'}</div>
          {g.rows.map(row)}
        </div>
      )) : empty(`No ${many} match “${query.trim()}”.`)}
      <button type="button" role="menuitem" className="pp-more" data-testid="link-only-here" onClick={() => setAll(false)}>Only this client</button>
    </> : <>
      <div className="pp-h">Link {list.noun} · {list.here}</div>
      {list.mine.length ? list.mine.map(row) : empty(`No ${many} for ${list.here} yet.`)}
      {search(`Search ${many} for other clients`)}
      <button type="button" role="menuitem" className="pp-more" data-testid="link-all" onClick={() => setAll(true)}>Show {many} for all clients</button>
      {query.trim() && <>
        <div className="pp-h">Other clients</div>
        {list.others.length ? list.others.map(row) : empty(`No other client’s ${list.noun} matches “${query.trim()}”.`)}
      </>}
    </>}
  </>
}

/** Colours for a person's avatar, from their name: the mock's crew reds and greens. */
const CREW_COLOURS = ['#C9462A', '#2F6B3A', '#1E3A8A', '#7A1E1E', '#5B2A86']
const crewColour = (name: string) => CREW_COLOURS[[...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % CREW_COLOURS.length]

/** Who is in the document: the people only. An agent shows in one place, on
 * the run stage or in the document's side panel, never here (owner, 2026-11-09);
 * that one works is the bar's working chip ({@link JobChip}). */
function CrewHere({ crew, mine }: { crew: Crew; mine?: boolean }) {
  // Your own circle is the avatar beside it (its menu is yours); the crew here is everyone else.
  const shown = mine ? crew.people.filter(p => !p.you) : crew.people
  if (mine && !shown.length) return null
  const names = crew.people.map(p => (p.you ? `${p.name} (you)` : p.name))
  const who = crew.agent ? roles.the(crew.agent) : 'an agent'
  const said = `In this document: ${names.join(', ') || 'nobody yet'}${crew.working ? `; ${who} is ${crew.working}` : ''}`
  return (
    <span className="tb-crew" id="tb-crew" role="group" aria-label={said} title={said} data-testid="crew">
      {shown.map(p => <i key={p.name} className="cw" style={{ ['--c' as string]: p.you ? '#C9462A' : crewColour(p.name) }} aria-hidden>{p.initials}</i>)}
    </span>
  )
}

/** The agency's pill: back to the desk, no menu (owner, 2026-11-11). */
export function AgencyPill({ agency, logo, onDesk }: { agency: string; logo?: AgencyLogo; onDesk: () => void }) {
  // Napkin's own people see "Napkin Studio" once, not "Napkin" over "Napkin Studio" (owner, 2026-11-11).
  const own = /^napkin(\s+studio)?$/i.test(agency.trim())
  return (
    <button
      type="button"
      className="name-pill pill-accent"
      id="header-name-pill"
      title={`${agency}: back to the desk`}
      aria-label="Back to the desk"
      data-testid="agency-pill"
      onClick={onDesk}
    >
      <span className="stacked-lockup" id="header-lockup">
        {own
          ? <span className="sl-big">Napkin Studio</span>
          : logo?.wordmark
          ? <span className={`sl-big sl-logo${logo.icon ? ' has-icon' : ''}`} data-testid="agency-wordmark"><img className="sl-wordmark" src={logo.wordmark} alt={agency} />{logo.icon && <img className="sl-icon" src={logo.icon} alt="" aria-hidden />}</span>
          : <span className="sl-big">{agency}</span>}
        {!own && <span className="sl-mono"><i className="ag-dot" aria-hidden />Napkin Studio</span>}
      </span>
    </button>
  )
}

/** You, at the bar's right: your initials; the menu has who you are, Offline copies and Sign out. */
function AccountButton({ account, open, onMenu }: { account: Account; open: boolean; onMenu: (el: HTMLElement) => void }) {
  return (
    <button
      type="button"
      className="tb-me"
      id="tb-me"
      aria-haspopup="menu"
      aria-expanded={open}
      aria-label={`${account.name}: your account`}
      title={`${account.name} · ${account.line}`}
      data-testid="account-button"
      onClick={e => onMenu(e.currentTarget)}
      onKeyDown={e => { if (e.key === 'ArrowDown') { e.preventDefault(); onMenu(e.currentTarget) } }}
    >
      <i className="cw" aria-hidden>{account.initials}</i>
    </button>
  )
}

/** Decisions, with the needs-your-call count. */
function DecisionsButton({ needs, onDecisions, open, waiting }: { needs: number; onDecisions?: () => void; open?: boolean; waiting?: boolean }) {
  // A question the crew stopped on is answered in the document; it counts as one call here (gaps.md X8).
  const count = needs + (waiting ? 1 : 0)
  const asked = waiting ? 'the crew is waiting on your answer in the document' : ''
  const said = needs ? `${needs} need${needs === 1 ? 's' : ''} your call${asked ? `, and ${asked}` : ''}` : asked || 'nothing needs your call'
  return (
    <button
      type="button"
      id="tb-decisions-btn"
      className={count ? 'tb-decisions-btn has-needs' : 'tb-decisions-btn'}
      onClick={onDecisions}
      disabled={!onDecisions}
      aria-expanded={open}
      aria-label={`Decisions: ${said}`}
      title={said}
      data-testid="decisions"
    >
      <span>Decisions</span>
      <span className="cnt" id="tb-decisions-cnt" data-testid="needs-count">{count}</span>
    </button>
  )
}

/** The doc's name, centred: its tool's icon and the name in serif; double-click (or Enter) renames. The document's menu
 *  is ⋯ now and its saved line is the bottom line's (features/os-bar-portals.clan), so the name is the name alone. */
function DocName({ doc, renaming, setRenaming }: { doc: DocBar; renaming: boolean; setRenaming: (on: boolean) => void }) {
  const input = useRef<HTMLInputElement>(null)
  const title = doc.loading ? null : (doc.title ?? 'No file open')
  const finish = (ok: boolean) => {
    const v = input.current?.value.trim() ?? ''
    setRenaming(false)
    if (ok && v && v !== title) doc.onRename?.(v)
  }
  const can = !!doc.onRename && !renaming
  return (
    <span
      className={`tba-name tba-${doc.toolKey ?? 'brief'}`}
      tabIndex={can ? 0 : undefined}
      title={can ? `${title ?? ''} · double-click to rename` : undefined}
      aria-label={can ? `${title ?? 'This document'}: press Enter to rename` : undefined}
      data-testid="doc-name"
      onKeyDown={e => { if (can && e.key === 'Enter') { e.preventDefault(); setRenaming(true) } }}
      onDoubleClick={() => { if (doc.onRename) setRenaming(true) }}
    >
      <ToolIcon tool={doc.toolKey} />
      <span className="tba-n2">
        {renaming ? (
          <input
            ref={input}
            className="tba-rename"
            defaultValue={title ?? ''}
            aria-label="New name"
            autoFocus
            onClick={e => e.stopPropagation()}
            onKeyDown={e => { e.stopPropagation(); if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false) }}
            onBlur={() => finish(true)}
          />
        ) : <b title={title ?? undefined}>{title ?? <LogoSpinner size="xs" label="Loading…" />}</b>}
      </span>
    </span>
  )
}

export default function Toolbar({
  agency, agencyLogo, onAgency, onHome, mark = markOf(null), attention, markTarget, client, needs, onDecisions, decisionsOpen, tools, user, onSignOut, account, doc, place,
}: Props) {
  const pop = usePop<PopKey>()
  const appRef = useRef<HTMLDivElement>(null)
  // Renaming the document in place: the name's double-click, or Rename in its menu.
  const [renaming, setRenaming] = useState(false)
  // A tight bar gives way in a fixed order, so the title (150px), Portals and ⋯ always stay (os-bar-portals):
  // 1 the Working chip shrinks to a dot and its step, 2 Share moves into ⋯ (its first row), 3 Portals tightens,
  // 4 the client chip keeps its monogram and the gaps close, 5 the agency pill drops its second line (CSS, on data-fit),
  // 6 Decisions keeps its count alone (its name stays on its label), 7 Portals keeps its word without its mark.
  const [fit, setFit] = useState(0)
  const [vw, setVw] = useState(() => (typeof window === 'undefined' ? 0 : window.innerWidth))
  useLayoutEffect(() => {
    const on = () => setVw(window.innerWidth)
    window.addEventListener('resize', on)
    return () => window.removeEventListener('resize', on)
  }, [])
  const fitSig = useRef('')
  // A button is keyed by its id, not its words: a button that arms ("Draft it again" → "Click again to redraft") must not
  // re-fit the bar and move itself into ⋯ under the second click (UAT round 4 F9). Chips and the rest keep their words.
  const barSig = (doc?.bar ?? []).map(i => `${i.kind}:${i.kind === 'button' || i.kind === 'action' || i.kind === 'export' ? `${i.id}${i.disabled ? '-' : ''}` : i.kind === 'portal' ? `${i.id}:${i.done}` : 'label' in i ? i.label : ''}`).join('|')
  const sig = [vw, doc?.title, doc?.saved, doc?.crew?.working, doc?.crew?.progress?.join('/'), barSig, !!doc?.loading].join('~')
  useLayoutEffect(() => {
    const el = appRef.current
    if (!el) return
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (fitSig.current !== sig) { fitSig.current = sig; if (fit !== 0) { setFit(0); return } }
    // Measuring the laid-out bar, then stepping one level: a layout effect's own job, settled before paint. A slot that
    // overflows steps, and so does a title cut below its 150px (the owner's floor, 2026-11-23): the name gives way by
    // truncating before the slot overflows, so overflow alone would leave it squeezed.
    const name = el.querySelector<HTMLElement>('.tba-name b')
    const squeezed = !!name && name.scrollWidth > name.clientWidth + 1 && name.clientWidth < TITLE_MIN
    if ((el.scrollWidth > el.clientWidth + 1 || squeezed) && fit < FIT_MAX) setFit(f => f + 1)
  }, [sig, fit])
  const [askTrash, setAskTrash] = useState(false)

  const dogfood = useSyncExternalStore(subscribeDogfood, dogfoodState, dogfoodState)
  const recording = dogfood.on
  const acct = accountItems(account, user, onSignOut, betaNoticeOpener(recording), feedbackOpener(dogfood.on && dogfood.consented))
  const me = account ? <AccountButton account={account} open={pop.open?.key === 'account'} onMenu={el => pop.toggle('account', el)} /> : null
  const lead = (
    <>
      <div className="dock-connected">
        <Medallion onHome={onHome} attention={!!doc && attention} mark={mark} target={doc ? markTarget : undefined} />
        <AgencyPill agency={agency} logo={agencyLogo} onDesk={onAgency ?? onHome} />
      </div>
      {/* Only between the pill and a client: with no client the document's own rule follows the
          pill, and two rules around an empty gap read as something missing (owner, 2026-11-12). */}
      {client && <span className="tb-vsep" aria-hidden />}
      <nav className="tb-trail" id="tb-trail" aria-label="Where you are">
        {client && (
          <button
            type="button"
            className="tb-client"
            id={client.switcher ? 'p33-cswitch' : undefined}
            title={client.switcher ? 'Switch client' : `Back to ${client.name}`}
            aria-label={client.switcher ? `Switch client: ${client.name}` : client.name}
            aria-current={client.current ? 'page' : undefined}
            aria-haspopup={client.switcher ? 'menu' : undefined}
            aria-expanded={client.switcher ? pop.open?.key === 'client' : undefined}
            data-testid="client-chip"
            onClick={e => { if (client.switcher) pop.toggle('client', e.currentTarget); else client.onOpen?.() }}
          >
            <span className="tb-cdot" style={{ background: client.look.cl, color: client.look.ink }}>{client.mono}</span>
            <span className="tb-cname">{client.name}</span>
            {client.switcher && <span style={{ color: 'var(--muted)', fontSize: 10, marginLeft: 2 }} aria-hidden>▾</span>}
          </button>
        )}
      </nav>
    </>
  )

  const popovers = (
    <>
      {pop.open?.key === 'account' && account && (
        <Pop anchor={pop.open.anchor} align="right" onClose={pop.close} label="Your account" testid="account-menu">
          {/* The Production Tool's account menu, for every tool (owner 2026-12-04: "I like how it looks for
              Production, keep it same for everyone"): who you are, then Theme as Light · Dark · System. */}
          <div className="pp-me" data-testid="account-me">
            <b>{account.name}</b>
            {user && <small className="pp-mono">{handleLine(user)}</small>}
            {account.line && <small className="pp-mono">{account.line}</small>}
          </div>
          <hr />
          <ThemeChoices />
          {acct.length > 0 && <hr />}
          <Rows items={acct} close={pop.close} />
        </Pop>
      )}
      {pop.open?.key === 'client' && client?.switcher && (
        <Pop anchor={pop.open.anchor} onClose={pop.close} label="Switch client" testid="client-switcher">
          <div className="pp-h">Switch client</div>
          {client.switcher.map(c => (
            <button key={c.id} type="button" role="menuitem" onClick={() => { pop.close(false); client.onSwitch?.(c.id) }}>
              {c.name}{c.sub && <small>{c.sub}</small>}
            </button>
          ))}
        </Pop>
      )}
    </>
  )

  // With no avatar (a host with no accounts) the theme keeps its round button, so it is never out of reach.
  const right = (
    <>
      {/* Your seat's Nap Credits, once it has a wallet (features/nap-credits.clan). */}
      {account && <CreditsButton user={user} />}
      <DogfoodBadge variant="nui" />
      {!account && <ThemeToggle variant="nui" />}
    </>
  )

  // ── the desk and the client page: no document ─────────────────────────────
  if (!doc) {
    return (
      <div className="nui ch-bar-os" data-testid="os-bar" data-where="desk">
        <div className="topbar-outer">
          <header className="tb-locked" aria-label="Napkin Studio Top Bar">
            {lead}
            <div className="tb-app" id="tb-app" aria-label="App">
              {place && (
                <span className={`tba-name tba-static tba-${place.tool}`} data-testid="bar-place">
                  <ToolIcon tool={place.tool} /><span className="tba-n2"><b>{place.label}</b></span>
                </span>
              )}
            </div>
            <span className="tb-spacer" />
            {tools}
            {right}
            {me}
            <DecisionsButton needs={needs} onDecisions={onDecisions} open={decisionsOpen} />
          </header>
        </div>
        {popovers}
      </div>
    )
  }

  // ── client review: the bar is the mode's ──────────────────────────────────
  if (doc.clientMode) {
    return (
      <div className="nui ch-bar-os ch-bar-mode" role="region" aria-label="Client review" data-testid="os-bar" data-where="client-review">
        <div className="topbar-outer">
          <header className="tb-locked" aria-label="Napkin Studio Top Bar">
            {lead}
            <div className="tb-app" id="tb-app" aria-label="App">
              <span className={`tba-name tba-static tba-${doc.toolKey ?? 'brief'}`}>
                <ToolIcon tool={doc.toolKey} />
                <span className="tba-n2"><b title={doc.title ?? undefined}>{doc.title ?? 'No file open'}</b></span>
              </span>
              <span className="ch-modetag"><span className="ch-modetag-dot" aria-hidden />Client review</span>
            </div>
            <span className="tb-spacer" />
            <button type="button" className="tba-btn tba-cont" onClick={doc.clientMode.onCancel} disabled={doc.clientMode.busy}
              title="Leave client review. Nothing you have not saved is kept.">
              Cancel
            </button>
            <ThemeToggle variant="nui" />
          </header>
        </div>
        {popovers}
      </div>
    )
  }

  // Portals › Link … opens the Link list where Portals was.
  const portalsAnchor = pop.open?.key === 'portals' ? pop.open.anchor : null
  const portals = portalsOf(portalsInput(doc, () => { if (portalsAnchor) pop.setOpen({ key: 'link', anchor: portalsAnchor }) }))
  const mode = modeOf(doc.bar ?? [])
  // Share goes into ⋯ (its first row) when the bar is short of room, and while the tool is in a mode (the prompt,
  // the crew at work), when the bar shows ⋯ alone, as develop's name menu stayed open then.
  const shareOut = fit >= 2 || !!mode
  const docMenu = docMenuItems({ ...doc, onTrash: doc.onTrash && (() => setAskTrash(true)) }, () => setRenaming(true))
  return (
    <div className="nui ch-bar-os" data-testid="os-bar" data-where="document">
      <div className="topbar-outer">
        <header className="tb-locked tb-centred" aria-label="Napkin Studio Top Bar" data-fit={fit}>
          <div className="tb-left">{lead}</div>
          <div className="tb-app" id="tb-app" aria-label="App" ref={appRef}>
            <DocName doc={doc} renaming={renaming} setRenaming={setRenaming} />
          </div>
          <div className="tb-right">
            <span className="tb-tools">
              {doc.onToggleEdit && doc.editMode && (
                <button type="button" className="tba-btn tba-cont tba-primary" onClick={doc.onToggleEdit} aria-pressed title="Stop editing">
                  Done editing
                </button>
              )}
            </span>
            {!mode && <>
              <button type="button" className={portals.tone === 'amber' ? 'fr-pv fr-pv-amber' : 'fr-pv'} data-testid="portals" aria-haspopup="menu"
                aria-expanded={pop.open?.key === 'portals'} title="Where it came from, what was made from it, and what it can become"
                onClick={e => { const el = e.currentTarget; pressPortals(doc, pop.open?.key === 'portals', () => pop.toggle('portals', el)) }}>
                <span aria-hidden dangerouslySetInnerHTML={{ __html: staticMarkSvg({ size: 14, palette: mark, uid: 'pv-mark' }) }} />{portals.label}
              </button>
              {!shareOut && <button type="button" className="tba-btn tba-share" data-testid="share" aria-haspopup="menu" aria-expanded={pop.open?.key === 'share'}
                onClick={e => pop.toggle('share', e.currentTarget)}>Share <span aria-hidden>▾</span></button>}
            </>}
            {/* ⋯ in every mode: before there is a brief, and while the crew works, it holds Rename, Open a file…,
                Trash and Share (develop's name menu opened then too; os-bar-portals) */}
            <button type="button" className="tba-btn tba-more" data-testid="doc-more" aria-label={`More for ${doc.title ?? 'this document'}`} title="This document: rename, file details, Trash and the tool's own actions"
              aria-haspopup="menu" aria-expanded={pop.open?.key === 'doc'} onClick={e => pop.toggle('doc', e.currentTarget)}>⋯</button>
            {right}
            {doc.crew && <CrewHere crew={doc.crew} mine={!!account} />}
            {me}
          </div>
        </header>
      </div>
      {popovers}
      {askTrash && doc.onTrash && <TrashConfirm title={doc.title ?? 'This document'} onCancel={() => setAskTrash(false)} onConfirm={() => { setAskTrash(false); doc.onTrash?.() }} />}
      {pop.open?.key === 'doc' && (() => {
        const anchor = pop.open.anchor
        return (
          <Pop anchor={anchor} align="right" onClose={pop.close} label="Document" testid="doc-menu">
            <div className="pp-h">{doc.title ?? 'This document'}</div>
            {shareOut && <><button type="button" role="menuitem" data-testid="doc-menu-share" onClick={() => pop.setOpen({ key: 'share', anchor })}>Share ›<small>Download, the client copy, a link</small></button><hr /></>}
            <Rows items={docMenu} close={pop.close} />
          </Pop>
        )
      })()}
      {pop.open?.key === 'portals' && (
        <Pop anchor={pop.open.anchor} align="right" onClose={pop.close} label="Portals" className="fr-pop" testid="portals-menu">
          <PortalsPanel portals={portals} close={pop.close} />
        </Pop>
      )}
      {pop.open?.key === 'link' && (
        <Pop anchor={pop.open.anchor} onClose={pop.close} label="Link" className="p33-pop pp-links" testid="link-menu">
          <LinkPicker doc={doc} close={pop.close} />
        </Pop>
      )}
      {pop.open?.key === 'share' && (
        <Pop anchor={pop.open.anchor} align="right" onClose={pop.close} label="Share" testid="share-menu">
          <div className="pp-h">Share</div>
          <Rows items={shareItems(doc)} close={pop.close} />
        </Pop>
      )}
    </div>
  )
}

/** The run on the open document in words: the app's own step while it works, else the host's job ("Reading · step 1/4"). */
function agentsAt(doc: DocBar): LineItem | null {
  const mode = modeOf(doc.bar ?? [])
  if (mode?.mode === 'working') return { key: 'agents', tone: 'run', node: mode.label || 'Working', title: `Agents: ${mode.label || 'Working'}`, testid: 'working-chip' }
  const crew = doc.crew
  if (!crew?.working) return null
  const word = crew.working.charAt(0).toUpperCase() + crew.working.slice(1)
  const label = crew.progress ? `${word} · step ${crew.progress[0]}/${crew.progress[1]}` : word
  const who = crew.agent ? roles.name(crew.agent) : 'An agent'
  return { key: 'agents', tone: 'run', node: label, title: `${who} is ${crew.working}: ${label}`, testid: 'agent-working' }
}

/**
 * A document's bottom line (features/os-bar-portals.clan): the plate naming the tool (it opens the tool's page for
 * this client until its card is built), then the state, the file's own word when it is a template, signed or
 * broken, the tool's counts (its chips), when it was saved and the agents at work; powered by CLAN, and Decisions
 * last. What the top bar showed of these (the saved line, the chips, the working chip, Decisions) is here now.
 */
export function DocLine({ doc, needs, onDecisions, decisionsOpen, powered, lineRef }: {
  doc: DocBar; needs: number; onDecisions?: () => void; decisionsOpen?: boolean; powered?: ReactNode; lineRef?: Ref<HTMLElement>
}) {
  const tool = asToolKey(doc.toolKey)
  const pre = !!modeOf(doc.bar ?? [])
  const invalid = !!doc.validation && doc.validation !== 'OK'
  const st = doc.state
  const items: LineItem[] = []
  if (st && !pre) items.push({ key: 'state', tone: st.locked || st.tone === 'ok' ? 'ok' : st.tone === 'warn' ? 'warn' : 'quiet', node: <b>{st.label}</b>, testid: 'line-state' })
  if (doc.isTemplate) items.push({ key: 'template', node: 'Template' })
  if (doc.trusted) items.push({ key: 'trusted', tone: 'ok', node: 'Signed by Napkin', title: 'Signed by Napkin — scoped host capabilities enabled' })
  if (invalid) items.push({ key: 'invalid', tone: 'bad', node: 'Something’s wrong with this file', title: doc.validation })
  for (const c of (doc.bar ?? []).filter(i => i.kind === 'chip')) {
    if (c.kind !== 'chip') continue
    items.push({ key: `chip:${c.label}`, tone: c.tone === 'warn' ? 'warn' : null, node: c.label, title: c.title || undefined })
  }
  if (doc.saved && !pre) items.push({ key: 'saved', node: doc.saved, testid: 'saved-line' })
  const agents = agentsAt(doc)
  if (agents) items.push(agents)
  // A question the crew stopped on is answered in the document; it counts as one call here (gaps.md X8).
  const waiting = !!doc.crew?.waiting
  const count = needs + (waiting ? 1 : 0)
  const asked = waiting ? 'the crew is waiting on your answer in the document' : ''
  const said = needs ? `${needs} need${needs === 1 ? 's' : ''} your call${asked ? `, and ${asked}` : ''}` : asked || 'nothing needs your call'
  // The plate opens its card (os-bar-portals); with no card to show (no client, no library) it opens the tool's page.
  const [cardAt, setCardAt] = useState<HTMLElement | null>(null)
  const [how, setHow] = useState(false)
  const card = tool && doc.card ? toolCardOf({ ...doc.card, tool, onHow: () => setHow(true) }) : null
  const onPlate = card ? (el: HTMLElement) => setCardAt(a => (a ? null : el)) : doc.onToolPage ? () => doc.onToolPage!.run() : undefined
  return (
    <>
      <BottomLine
        lineRef={lineRef}
        plate={tool ? <Plate tool={tool} onOpen={onPlate} open={!!cardAt} dot={doc.card ? plateDot({ tool, current: doc.card.current, docs: doc.card.docs }) : null} title={card ? `${card.name}: this client’s documents in it, a new one, and how it works` : doc.onToolPage?.label} /> : null}
        items={items}
        end={<>{powered}<DecisionsTab count={count} said={said} open={decisionsOpen} onOpen={onDecisions} /></>}
      />
      {card && tool && cardAt && (
        <Pop anchor={cardAt} onClose={() => setCardAt(null)} label={`${card.name}: the tool`} className="fr-pop fr-pop-card" testid="tool-card-menu"
          at={(r, _w, h) => ({ top: Math.max(8, r.top - h - 6), left: 0 })}>
          <ToolCardPanel tool={tool} card={card} close={() => setCardAt(null)} />
        </Pop>
      )}
      {how && tool && <HowItWorksPanel tool={tool} onClose={() => setHow(false)} />}
    </>
  )
}
