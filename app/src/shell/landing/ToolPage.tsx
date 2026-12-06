// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// One tool, for one client: its home, as the approved mock draws it ("Tool
// homes", phase 2 and 33). Each tool in its own identity: Brief Maker's
// dog-eared sheets with a manila tab and serif titles, Research's ink band and
// lens dots on sans titles, Deck and the rest as plain cards; then the card
// that starts a new one, already the client's. Given its data; the lens dots
// are read from each research's own selection.

import type { ClientRecord, LibraryItem } from '../../host'
import { startsFromBrief, type Tool } from './tools'
import { initialsOf } from './model'
import { clientName, ago, stateWords } from '../nui/deskData'
import { ToolIcon } from '../nui/icons'
import type { Cov } from '../nui/lenses'
import { boardSub, explorationSub, type BoardCount, type TerritoryCount } from '../nui/territoryCounts'

interface Props {
  client: ClientRecord
  tool: Tool
  /** This client's documents of this tool, newest first. */
  items: LibraryItem[]
  /** Start a document of this tool that is already the client's. */
  /** Ideation replaced this tool (Territories): its documents open, nothing new starts here. */
  retired?: boolean
  onNew: () => void
  onOpenItem: (path: string) => void
  onBack: () => void
  /** Each research's lens dots, read from its own selection (useLensDots). */
  lenses?: Readonly<Record<string, Cov[]>>
  /** What each exploration holds (routes, greenlit), for the Territories page. */
  counts?: Readonly<Record<string, TerritoryCount>>
  /** What each board holds (cards, themes, greenlit), for the Ideation page. */
  boards?: Readonly<Record<string, BoardCount>>
  /** A line under the heading (Territories sent here from nothing says it starts from a brief). */
  note?: string
}

/** What each tool says under its name (the mock's tool headers). */
const LINE: Record<string, string> = {
  brief: 'Turn client notes, call transcripts, and verified research into a structured creative brief on a single sheet of paper.',
  research: 'Ask one sharp question. Napkin searches the open web, reads your files, pins every fact with a source, and puts every call on the record.',
  deck: 'A board deck from a brief and its facts.',
  prod: 'Script, storyboard and video for an ad, from a brief.',
  ideation: 'The room’s ideas on one board. Capture them as they are said, take them further with agents, group them into campaign themes, and greenlight the campaigns worth making.',
  territories: 'Pick the insights to work on. A crew of agents goes different ways from them, and you greenlight the routes worth making.',
}

const STATE_CLASS = (s: ReturnType<typeof stateWords>) => (s.needs ? 'needs' : s.working ? 'working' : s.text === 'Done' ? 'done' : 'draft')

export function ToolPage({ client, tool, items, onNew, onOpenItem, onBack, lenses = {}, counts = {}, boards = {}, note, retired }: Props) {
  const [one, many] = tool.noun
  const name = clientName(client)
  const kind = tool.id === 'brief' ? 'brief' : tool.id === 'research' ? 'research' : 'other'
  const card = (i: LibraryItem) => {
    const st = stateWords(i)
    const words = st.needs && st.text !== 'Failed' ? 'Needs your call' : st.text
    // Only a person's username (name@agency) is a name; a bare id is not shown.
    const editor = i.last_editor && i.last_editor.includes('@') ? ` · ${i.last_editor.split('@')[0].replace(/^./, c => c.toUpperCase())}` : ''
    const updated = `${ago(i.updated_at)}${editor}`
    const title = i.title || 'Untitled'
    if (kind === 'brief') {
      return (
        <button key={i.path} type="button" className="home-card bm-card" data-testid="work-item" onClick={() => onOpenItem(i.path)}>
          <span className="bm-tab">{initialsOf(title)}</span><span className="bm-peek" aria-hidden />
          <b>{title}</b>
          <span className={`home-st ${STATE_CLASS(st)}`}>{words}</span>
          <dl className="bm-meta"><div><dt>Updated</dt><dd>{updated}</dd></div></dl>
        </button>
      )
    }
    if (kind === 'research') {
      const d = lenses[i.path] ?? []
      return (
        <button key={i.path} type="button" className="home-card rs-card" data-testid="work-item" onClick={() => onOpenItem(i.path)}>
          <span className="rs-band"><ToolIcon tool="research" />{initialsOf(title)}</span>
          <b>{title}</b>
          {d.length > 0 && <span className="lens" aria-label={`${d.filter(x => x === 'filled').length} lenses run, ${d.filter(x => x === 'none').length} skipped`}>{d.map((c, k) => <i key={k} className={`cov ${c}`} />)}</span>}
          <span className={`home-st ${STATE_CLASS(st)}`}>{words} · {updated}</span>
        </button>
      )
    }
    const sub = tool.id === 'territories' ? `${words} · ${explorationSub(counts[i.path], ago(i.updated_at))}`
      : tool.id === 'ideation' ? `${words} · ${boardSub(boards[i.path], ago(i.updated_at))}` : `${words} · ${updated}`
    return (
      <button key={i.path} type="button" className="home-card" data-testid="work-item" onClick={() => onOpenItem(i.path)}>
        <small>{initialsOf(title)}</small><b>{title}</b><span className={`home-st ${STATE_CLASS(st)}`}>{sub}</span>
      </button>
    )
  }
  return (
    <div className="nui nui-page" data-testid="tool-page" data-client={client.id} data-tool={tool.id}>
      <div className="studio-shell">
        <section className="app-head">
          <div className="app-head-text">
            <div className="eyebrow" id="hero-eyebrow">{name} · {many.charAt(0).toUpperCase() + many.slice(1)}</div>
            <h1 className="hero-title" id="hero-title" tabIndex={-1}>{tool.id === 'research' ? tool.name : tool.full}<span className="period-dot" aria-hidden /></h1>
            <p className="hero-sub" id="hero-sub">{LINE[tool.id] ?? ''}</p>
            {note && <p className="nui-note" role="status" data-testid="tool-note"><b>{note}</b></p>}
          </div>
        </section>
        <section className="section-block"
          aria-label={`${tool.full} documents for ${name}`}>
          <div className="sec-num lc-sr">Client: {name} · {items.length === 0 ? `No ${many} for ${name} yet.` : `${items.length} ${items.length === 1 ? one : many} for ${name}.`}</div>
          <h2 className="sec-title">{retired ? 'Pick one to open' : `Pick one to open, or start a new ${one === 'research' ? 'research question' : one}`}</h2>
          <div className={`home-grid ${kind === 'brief' ? 'bm-homes' : kind === 'research' ? 'rs-homes' : ''}`}>
            {items.map(card)}
            {!retired && <button type="button" className="home-card home-new" data-testid="new-doc" onClick={onNew} aria-label={startsFromBrief(tool) ? `Start ${one} for ${name} from a brief` : `New ${one} for ${name}`}>
              <small>NEW</small><b>{startsFromBrief(tool) ? 'Start from a brief' : `+ New ${one === 'research' ? 'research question' : one}`}</b>
              <span>{startsFromBrief(tool) ? 'Opens the Brief; Portals makes it' : kind === 'brief' ? 'From notes, calls and decks' : kind === 'research' ? 'Sources pinned to every fact' : tool.id === 'ideation' ? 'Start empty; link a brief or research later' : `For ${name}, theirs from the start`}</span>
            </button>}
          </div>
          {retired && <p className="nui-empty" data-testid="retired">Ideation replaced {tool.full}. These still open as they were; new work starts in Ideation.</p>}
          {items.length === 0 && !retired && <p className="nui-empty">Nothing yet. Start the first {one} for {name}; it is theirs from the start.</p>}
          <p className="nui-more"><button type="button" className="side-link" onClick={onBack}>Back to {name}</button></p>
        </section>
      </div>
    </div>
  )
}
