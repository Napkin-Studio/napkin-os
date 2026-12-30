// The bar on every Production screen, in the OS frame (features/os-bar-portals.clan; docs/os-frame/BUILD-PLAN.md
// §2.6), as the shell draws it for every other tool:
//   (O)[Napkin Studio] | (CH) Client        <Film name> › Canvas › Script        Portals  Share ▾  ⋯  (SH)
// Left: the Deep O medallion and the agency pill (the way home) and the film's client. Centre: the film's name and the
// crumb of where you are (the steps before the current one are links). Right: Portals (Continue in's rows), Share ▾
// (the film's files and its link), ⋯ (the film's own actions) and you. The save state, the agents' status dot and
// Decisions are the bottom line's (ui/shell/FrameLine). Every page's own actions sit in its band (Band) under the bar.

import { TOOL_OPTIONS_SLOT } from './toolSlot'
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { useShell } from '../../app/context'
import { Float } from '../Float'
import { Account } from '../chrome/Bar'
import { DeepO } from './look'
import { pillMark } from './agency'
import { useLook, useTheme } from './lookContext'
import { setThemeChoice } from '../../theme'
import { ICON, studioHref } from './bar'
import { FramePortals } from './FramePortals'
import { setOwnDecisions, useFrameLibrary } from './frameData'
import { DocMenu } from '../chrome/DocMenu'
import './frameLine.css'
import { usePanels } from '../chrome/panels'
import './shell.css'
import { useProjectName } from '../useDownload'
import { filmTabTitle, nameParts } from './nameParts'
import { clientLook, initialsOf } from '@napkin/app/shell/agency/clients'

export interface Crumb { label: string; onClick?: () => void }

const Ic = ({ d, cls }: { d: string; cls?: string }) => (
  <svg className={cls} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" dangerouslySetInnerHTML={{ __html: d }} />
)

/** The brand: the Deep O medallion and the agency pill, as Brief Maker and the OS shell wear them (app/src/components/
 *  Toolbar.tsx; the mark is the shared app/src/brand/deepOSvg, ./look DeepO, in the agency's colours). The medallion
 *  is the way back to the studio (on its own, in standalone dev, it goes nowhere). It is the brand, held still: the
 *  agents' activity is the status dot. */
function Medallion() {
  const href = studioHref()
  return (
    <button type="button" className="m1-medallion" onClick={() => { if (href) location.assign(href) }} title={href ? 'Back to the studio' : 'Napkin Studio'} aria-label={href ? 'Back to the studio' : 'Napkin Studio'}>
      <DeepO size={54} state="awake" />
    </button>
  )
}

export function AgencyPill() {
  const look = useLook()
  const mark = pillMark(look)
  if (look.solo) return <span className="ag-pill solo"><b>Napkin Studio</b></span>
  return (
    <span className="ag-pill">
      {mark ? <img src={mark} alt={look.name} className="ag-mark" /> : <b>{look.name}</b>}
      <small>Napkin Studio</small>
    </span>
  )
}

/** The bar's lead: the medallion over the agency pill. */
export function BrandLead() {
  return <span className="tb-lead"><Medallion /><AgencyPill /></span>
}

/** The film's name, centred: the name alone (its save state is the bottom line's, its menus are ⋯ and Share ▾). */
function DocName() {
  const name = useProjectName() ?? 'Untitled film'
  // The browser tab names the film, as the OS names each document ("Production · <name>"); it said "Napkin Studio Production" for every
  // film (features/campaign-name-exports.clan). The page's own title comes back when no film is open.
  useEffect(() => {
    const was = document.title
    document.title = filmTabTitle(name)
    return () => { document.title = was }
  }, [name])
  return (
    <span className="tba-name tba-static" title={name} data-testid="doc-name">
      <Ic d={ICON.film} cls="ticon" />
      <span className="tba-n2"><NameText name={name} /></span>
    </span>
  )
}

/** A bar button that opens a menu under it: Share ▾ and ⋯. */
function MenuButton({ label, testid, tour, className, title, children }: { label: ReactNode; testid: string; /** The guided tour's hook (data-tour). */ tour?: string; className: string; title: string; children: (close: () => void) => ReactNode }) {
  const ref = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  return (
    <>
      <button ref={ref} type="button" className={`tb-btn ${className}`} data-testid={testid} data-tour={tour} aria-haspopup="menu" aria-expanded={open} title={title} onClick={() => setOpen(!open)}>{label}</button>
      <Float anchor={ref} open={open} onClose={() => setOpen(false)} align="end" role="menu" label={title} className="pt-menu nui-pop">
        {children(() => setOpen(false))}
      </Float>
    </>
  )
}

/** The film's client, after the pill: back to the client's Productions in the studio. Absent while unknown. */
function ClientChip({ client }: { client: { id: string; name: string } | null }) {
  if (!client) return null
  // The studio's own monogram and colour (agency/clients.ts), so the chip is the one the desk shows (UAT, 2026-12-04: "1" on black for "1W" on maroon).
  const mono = initialsOf(client.name)
  const look = clientLook(client.id, client.name)
  const href = studioHref() ? `/#client-${client.id}` : null
  return (
    <button type="button" className="tb-client" data-testid="client-chip" title={href ? `Back to ${client.name}` : client.name}
      onClick={() => { if (href) location.assign(href) }}>
      <span className="tb-cdot" aria-hidden="true" style={{ background: look.cl, color: look.ink }}>{mono}</span><span className="tb-cname">{client.name}</span>
    </button>
  )
}

function NameText({ name }: { name: string }) {
  const [head, tail] = nameParts(name)
  return <b className="tba-title"><span className="tba-head">{head}</span>{tail && <span className="tba-tail">{tail}</span>}</b>
}

function Crumbs({ crumb }: { crumb: Crumb[] }) {
  return (
    <nav className="tba-crumb" aria-label="Where you are">
      {crumb.map((c, i) => (
        <span key={i} className="tba-cstep">
          <span aria-hidden="true" className="tba-csep">›</span>
          {i === crumb.length - 1 || !c.onClick ? <span className="here" aria-current={i === crumb.length - 1 ? 'page' : undefined}>{c.label}</span>
            : <button type="button" className="tba-clink" onClick={c.onClick} title={`Back to ${c.label} (Esc)`}>{c.label}</button>}
        </span>
      ))}
    </nav>
  )
}

/** Decisions: the project's decision tree and its costs, with how many things need you. */
export function DecisionsButton({ needs, own }: { needs: number; own?: { on: boolean; toggle: () => void } }) {
  const panels = usePanels()
  const on = own ? own.on : panels.history
  const toggle = own ? own.toggle : () => panels.toggle('history')
  return (
    <button type="button" className={`tb-decisions-btn ${needs ? 'has-needs' : ''}`} aria-pressed={on} aria-label={`Decisions${needs ? `, ${needs} need you` : ''}`}
      title="Decisions: every decision, who made it and why" onClick={toggle}>
      {/* The count is what needs you, shown only when something does (UAT 2026-11-21: "0" read as "no decisions"
          beside a drawer of 91). */}
      <span className="lbl-t">Decisions</span>{needs > 0 && <span className="cnt" title={`${needs} need${needs === 1 ? 's' : ''} you`}>{needs}</span>}
    </button>
  )
}

/** The bar. `crumb` names where you are past the film (Canvas › Storyboard); `menu` fills ⋯ (`card`: the plate's
 *  card holds New and All projects); `history` is an editor's own Decisions, which the bottom line opens while it is
 *  on screen. */
export function ShellBar({ crumb, menu, className = '', bar, history }: {
  crumb?: Crumb[]
  /** An editor's own Decisions (the Script editor's, narrowed for "Why?"); else the app's drawer. */
  history?: { on: boolean; toggle: () => void }
  menu?: (close: () => void, card: boolean) => ReactNode
  className?: string
  /** data-bar, for tests and styles: canvas, script, storyboard, video, frame, sound. */
  bar?: string
}) {
  const shell = useShell()
  const lib = useFrameLibrary()
  // The app store is read so the account's initials follow a sign-in.
  useSyncExternalStore(shell.deps.app.subscribe, shell.deps.app.get)
  // The bottom line opens this editor's own Decisions while the editor is on screen.
  useEffect(() => {
    if (!history) return
    setOwnDecisions(history)
    return () => setOwnDecisions(null)
  }, [history])
  const card = !!(lib.client && lib.rows)
  return (
    <div className={`topbar-outer slim ${className}`} data-float-avoid="" data-bar={bar}>
      <header className="tb tb-centred" aria-label="Napkin Studio Top Bar">
        <div className="tb-left">
          <BrandLead />
          <span className="tb-sep" aria-hidden="true" />
          <ClientChip client={lib.client} />
        </div>
        <div className="tb-app">
          <DocName />
          {crumb && crumb.length > 0 && <Crumbs crumb={crumb} />}
        </div>
        <span className="tb-right">
          {bar === 'canvas' && <span className="tb-tooloptions" id={TOOL_OPTIONS_SLOT} />}
          <FramePortals />
          <MenuButton label={<>Share <span aria-hidden="true">▾</span></>} testid="share" tour="prod.share" className="tb-share" title="Share">
            {(close) => <DocMenu part="share" close={close} />}
          </MenuButton>
          <MenuButton label="⋯" testid="doc-more" className="tb-more" title="This film: open a file, rename, duplicate, save, Trash">
            {(close) => menu?.(close, card) ?? <DocMenu close={close} card={card} />}
          </MenuButton>
          <span className="tb-me"><Account /></span>
        </span>
      </header>
    </div>
  )
}

/** The slim bar where no film is open (All projects, and the sign-in and access screens): the medallion and pill, the
 *  place's name, and you once signed in. Light or dark is in your account menu; signed out, a theme button stands
 *  in for it. A film's slots (its name and menu, the status dot, Decisions) are not here. */
export function PlaceBar({ place = 'Production', account }: {
  place?: string
  /** The account button and its menu; none when signed out. */
  account?: ReactNode
}) {
  return (
    <div className="topbar-outer slim" data-float-avoid="" data-bar="place">
      <header className="tb" aria-label="Napkin Studio Top Bar">
        <BrandLead />
        <span className="tb-sep" aria-hidden="true" />
        <div className="tb-app">
          <span className="tba-place"><Ic d={ICON.film} cls="ticon" /><b>{place}</b></span>
        </div>
        <span className="tb-spacer" />
        <span className="tb-right">{account ? <span className="tb-me">{account}</span> : <ThemeButton />}</span>
      </header>
    </div>
  )
}

function ThemeButton() {
  const theme = useTheme()
  return (
    <button type="button" className="tb-theme" title="Light or dark" aria-label={theme === 'dark' ? 'Switch to light' : 'Switch to dark'}
      onClick={() => setThemeChoice(theme === 'dark' ? 'light' : 'dark')}>
      <Ic d={ICON.moon} cls="i-moon" /><Ic d={ICON.sun} cls="i-sun" />
    </button>
  )
}

/** "← Canvas" at the left of an editor's band: the Booth crumb's look (mock production-new-ui-v2 .sp-crumb). */
export function BandBack({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" className="band-back" onClick={onClick} title={`Back to ${label} (Esc)`}>
      <span aria-hidden="true">←</span> {label}
    </button>
  )
}

/** The band row under an editor's bar: the editor's own controls (view switch, Format, length, Undo). */
export function Band({ children, className = '', label }: { children: ReactNode; className?: string; label?: string }) {
  return <div className={`band ${className}`} role="toolbar" aria-label={label ?? 'Editor controls'}>{children}</div>
}
