// The Production Tool's bottom line (features/os-bar-portals.clan; docs/os-frame/BUILD-PLAN.md §2.6): the shell's
// own BottomLine and plate (app/src/frame), the slate, with what the tool knows. Left: the plate (it opens the tool's
// card: this client's productions, New, All productions, How Production works). Then the film's save state, with
// Retry when a save did not land (it was beside the name: UAT acceptance A24); the agents at work (the status dot and
// its Jobs popover, from the top bar); powered by CLAN; and Decisions last (the film's drawer, or the open editor's own).

import { useRef, useState } from 'react'
import { BottomLine, DecisionsTab, Plate, type LineItem } from '@napkin/app/frame/BottomLine'
import { HowItWorksPanel, ToolCardPanel } from '@napkin/app/frame/ToolCard'
import { toolCardOf } from '@napkin/app/frame/toolCardModel'
import { useServices, useShell } from '../../app/context'
import { saveTime, useSave } from '../useSave'
import { JobTray } from '../JobTray'
import { Float } from '../Float'
import { usePanels } from '../chrome/panels'
import { libraryHref, useNeedsCount } from './bar'
import { filmHref, useFrameLibrary, useOwnDecisions } from './frameData'
import './frameLine.css'

/** "Saved 13:04", "Saving…", "Not saved": the film's save state in the line's words. */
function savedWords(s: ReturnType<typeof useSave>): { text: string; tone: LineItem['tone'] } {
  if (!s.can) return { text: 'Kept in this browser', tone: null }
  const st = s.state
  if (st.kind === 'saving') return { text: 'Saving…', tone: null }
  if (st.kind === 'saved') return { text: `Saved ${saveTime(st.at)}`, tone: null }
  if (st.kind === 'failed') return { text: 'Not saved', tone: 'bad' }
  return { text: 'Not saved yet', tone: null }
}

/** How long ago, in plain words, for the card's rows. */
function ago(iso: string, now = Date.now()): string {
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return ''
  const m = Math.max(0, Math.round((now - t) / 60000))
  if (m < 1) return 'just now'
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} hour${h === 1 ? '' : 's'} ago`
  const d = Math.round(h / 24)
  return d === 1 ? 'yesterday' : `${d} days ago`
}

export function FrameLine() {
  const save = useSave()
  const shell = useShell()
  const { project } = useServices()
  const panels = usePanels()
  const own = useOwnDecisions()
  const needs = useNeedsCount()
  const lib = useFrameLibrary()
  const plateRef = useRef<HTMLButtonElement | null>(null)
  const [cardOpen, setCardOpen] = useState(false)
  const [how, setHow] = useState(false)

  const s = savedWords(save)
  const items: LineItem[] = [
    {
      key: 'saved', tone: s.tone, testid: 'saved-line', title: save.state.kind === 'failed' ? save.state.why : undefined,
      node: <>{s.text}{save.can && save.state.kind === 'failed' && (
        <button type="button" className="fr-retry" aria-label={`Not saved: ${save.state.why}. Retry`} onClick={() => void save.save()}>Retry</button>
      )}</>,
    },
    { key: 'agents', node: <JobTray />, testid: 'line-agents' },
  ]

  // The plate's card: this client's productions, from the library (none in standalone dev: then no card).
  const client = lib.client
  const card = client && lib.rows ? toolCardOf({
    tool: 'prod',
    client: client.name,
    current: project.id,
    docs: lib.rows.filter((r) => r.client?.id === client.id).map((r) => ({ path: r.id, title: r.name || 'Untitled film', updatedAt: r.savedAt })),
    ago,
    onOpen: (id) => location.assign(filmHref(id)),
    onNew: () => { void shell.newProject() },
    onAll: libraryHref(client.id) ? () => location.assign(libraryHref(client.id)!) : undefined,
    onHow: () => setHow(true),
  }) : null

  const decisions = own ?? { on: panels.history, toggle: () => panels.toggle('history') }
  const said = needs ? `${needs} need${needs === 1 ? 's' : ''} you` : 'nothing needs your call'
  return (
    <>
      <BottomLine
        plate={<span ref={(el) => { plateRef.current = el?.querySelector('button') ?? null }} className="fr-plate-slot">
          <Plate tool="prod" open={cardOpen} title={card ? 'Production: this client’s productions, a new one, and how it works' : 'Production'}
            onOpen={card ? () => setCardOpen((o) => !o) : undefined} />
        </span>}
        items={items}
        end={<><span className="fr-powered">powered by <b>CLAN</b></span><DecisionsTab count={needs} said={said} open={decisions.on} onOpen={decisions.toggle} /></>}
      />
      {card && (
        <Float anchor={plateRef} open={cardOpen} onClose={() => setCardOpen(false)} side="above" role="menu" label="Production: the tool" className="fr-pop fr-pop-card pt-card">
          <ToolCardPanel tool="prod" card={card} close={() => setCardOpen(false)} />
        </Float>
      )}
      {how && <HowItWorksPanel tool="prod" onClose={() => setHow(false)} />}
    </>
  )
}
