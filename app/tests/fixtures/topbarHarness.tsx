// The document bar alone, in a browser, for tests/topbarFit.test.ts: the real Toolbar and the shell's real CSS.
import { createElement, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../../src/index.css'
import '../../src/shell/nui/tokens.css'
import '../../src/shell/nui/nui.css'
import '../../src/shell/nui/shell.css'
import Toolbar, { DocLine } from '../../src/components/Toolbar'
import { barFrom } from '../../src/shell/appBar'

const q = new URLSearchParams(location.search)
const chip = q.get('chip') === '1'
const noop = () => {}
// locked=1: a brief locked by approve, as Brief Maker sends it in the OS frame (features/os-bar-portals.clan): its ways to
// save are exports (Share ▾), Unlock an action (⋯), with the shell's own client review (Share › Record the client's answer).
const lockedAs = q.get('locked')
const locked = !!lockedAs
// locked=research: a locked research report, as Research sends it: its two exports and nothing else.
const armedLabel = 'Click again to redraft'
const SAVES = [
  { kind: 'export', id: 'html', label: 'Save · HTML' }, { kind: 'export', id: 'gridPdf', label: 'Grid PDF' }, { kind: 'export', id: 'gridHtml', label: 'Grid HTML' },
  { kind: 'export', id: 'plainPdf', label: 'Plain PDF' }, { kind: 'export', id: 'plainHtml', label: 'Plain HTML' },
]
// mode=ask|working: Brief Maker before there is a brief, and while its crew works (its bar sends a mode first).
const modeAs = q.get('mode')
const items = (armed: boolean) => modeAs ? [
  modeAs === 'working' ? { kind: 'mode', mode: 'working', label: 'Working · Step 2/4' } : { kind: 'mode', mode: 'ask' },
  { kind: 'status', label: 'Draft', tone: null, locked: false },
  { kind: 'run', working: modeAs === 'working' },
] : lockedAs === 'research' ? [
  { kind: 'run', working: false },
  { kind: 'export', id: 'export', label: 'PDF', primary: true, title: 'The report as it prints' },
  { kind: 'export', id: 'export-html', label: 'HTML file', title: 'The report as one web page' },
] : locked ? [
  { kind: 'run', working: false },
  { kind: 'export', id: 'pdf', label: 'Save · PDF', primary: true },
  { kind: 'action', id: 'unlock', label: 'Unlock' },
  { kind: 'export', id: 'client', label: 'Client copy · PDF', client: true },
  ...SAVES,
] : [
  { kind: 'run', working: false },
  { kind: 'export', id: 'pdf', label: 'Save · PDF', primary: true },
  // Brief Maker arms Draft it again on the first press and redrafts on the second (UAT round 4 F9)
  { kind: 'action', id: 'redraft', label: armed ? armedLabel : 'Draft it again', stays: !armed },   // as the page sends it (A7)
  { kind: 'export', id: 'client', label: 'Client copy · PDF', client: true, disabled: true },
  ...SAVES,
]
const base = {
  title: q.get('title') ?? 'Proper Crunch', tool: { name: 'Brief' }, toolKey: 'brief',
  onOpenFile: noop, onToggleSidebar: noop, sidebarOpen: false, onLineage: noop, onSave: noop, onRename: noop, onTrash: noop,
  onKeepOffline: noop, onExport: noop, targets: [{ app_id: 'ie.napkin.deck-maker', name: 'Deck Maker', version: '1' }],
  onSpinoff: noop, onToggleEdit: noop, saved: 'saved 5m ago',
  crew: chip ? { people: [], working: 'working', agent: 'judge', progress: [4, 4] as [number, number] } : { people: [] },
  onClientReview: locked ? () => { (window as unknown as { __review: number }).__review = 1 } : undefined,
  clientAnswered: q.get('answered') === '1',
  locked,
}
/** What the bar's buttons told the app, in order, for the test to read. */
function record(id: string) {
  const w = window as unknown as { __acted?: string[] }
  w.__acted = [...(w.__acted ?? []), id]
}
export function Harness() {
  const [armed, setArmed] = useState(false)
  const acted = (id: string) => {
    record(id)
    if (id === 'redraft') setArmed(a => !a)
  }
  const doc = { ...base, bar: barFrom({ v: 1, items: items(armed) } as never), onBarAction: acted }
  // The top bar, and the bottom line under it (os-bar-portals): the working chip and Decisions are the line's.
  return createElement('div', null,
    createElement(Toolbar, {
      agency: 'Napkin Studio', onAgency: noop, onHome: noop, needs: 0, onDecisions: noop, user: 'sam', onSignOut: noop,
      account: { name: 'Sam Agent', initials: 'SA', line: 'Studio A' },
      client: { name: 'Harbour Bakes', mono: 'HB', look: { cl: '#DA291C', ink: '#FFC72C' }, switcher: [{ id: 'c1', name: 'Harbour Bakes' }], onSwitch: noop },
      doc,
    } as never),
    createElement(DocLine, { doc: doc as never, needs: 1, onDecisions: noop }))
}
createRoot(document.getElementById('root')!).render(createElement(Harness))
