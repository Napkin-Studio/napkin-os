// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The Decisions panel's views over the story (features/decisions-panel-plain.clan,
// mock: https://claude.ai/artifact/KgEWwnwqMuAK4fCc3W6Y3U): In short, then the
// tabs What happened · Parts · Linked, and Cost only when the document records
// spend. Rows and parts come first (`/story`); a row's steps, before → after,
// answers and prompt (`/story/row`) and a part's history (`/story/part`) are
// read when opened.

import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import type { Host, StoryPartDetail, StoryRow, StoryRowDetail, StoryView } from '../../../host'
import { LogoSpinner } from '../../../brand/LogoSpinner'
import {
  basisWords, beforeOf, changedOf, clean, dayOf, eventLine, hhmm, lineOf, promptLabel, stepLine, summaryOf, sure, usd,
} from './words'
import './story.css'

type Tab = 'happened' | 'parts' | 'linked' | 'cost'
/** Where the story is read from: the host's three calls. */
export type StorySource = Pick<Host, 'getStory' | 'getStoryRow' | 'getStoryPart'>
type Who = 'all' | 'person' | 'agent'

interface Props {
  source: StorySource
  /** "brief", "research": the document's kind, as its sentences say it. */
  noun: string
  /** The open document's version: the story is read again when it changes. */
  version?: string
  onShow?: (path: string) => void
  /** A story already in hand (tests, a page that read it): shown until the host's answer comes. */
  initial?: StoryView
  /** A decision to open at (features/portals-update-feedback.clan): the row that holds it is scrolled to and opened. */
  focusRow?: string
}

export function StoryViews({ source, noun, version, onShow, initial, focusRow }: Props) {
  const [story, setStory] = useState<StoryView | null>(initial ?? null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    source.getStory().then(s => { if (live) { setStory(s); setError(null) } }, e => { if (live) setError(e instanceof Error ? e.message : String(e)) })
    return () => { live = false }
  }, [source, version])

  const [tab, setTab] = useState<Tab>('happened')
  if (error) return <p className="nui-empty">The decisions could not be read: {error}</p>
  if (!story) return <div className="dp-loading"><LogoSpinner label="Reading what happened" /></div>
  if (story.problem) return <p className="nui-empty">{story.problem}</p>

  const tabs: [Tab, string][] = [['happened', 'What happened'], ['parts', 'Parts'], ['linked', 'Linked']]
  // Cost shows only when the document records spend.
  if (story.cost) tabs.push(['cost', 'Cost'])
  const now = tabs.some(t => t[0] === tab) ? tab : 'happened'
  const summary = summaryOf(story, noun)

  return (
    <div className="st" data-testid="story">
      {summary && (
        <div className="st-summary" data-testid="story-summary"><div className="st-lbl">In short</div>{summary}</div>
      )}
      <div className="st-tabs" role="tablist" style={{ gridTemplateColumns: `repeat(${tabs.length}, 1fr)` }}>
        {tabs.map(([k, label]) => (
          <button key={k} type="button" role="tab" data-st-tab={k} aria-selected={now === k} onClick={() => setTab(k)}>{label}</button>
        ))}
      </div>
      {now === 'happened' && <Happened source={source} story={story} noun={noun} focusRow={focusRow} onShow={onShow} onParts={() => setTab('parts')} onLinked={() => setTab('linked')} />}
      {now === 'parts' && <Parts source={source} story={story} noun={noun} />}
      {now === 'linked' && <Linked story={story} noun={noun} />}
      {now === 'cost' && story.cost && <Cost story={story} />}
    </div>
  )
}

function Happened({ source, story, noun, focusRow, onShow, onParts, onLinked }: {
  source: StorySource; story: StoryView; noun: string; focusRow?: string; onShow?: (path: string) => void; onParts: () => void; onLinked: () => void
}) {
  const [who, setWho] = useState<Who>('all')
  const [newest, setNewest] = useState(false)
  const others = story.rows.some(r => r.who.kind === 'person' && !r.who.you)
  const rows = useMemo(() => story.rows.map((r, i) => ({ r, i })), [story])
  const shown = rows.filter(({ r }) => who === 'all' || r.who.kind === who)
  const ordered = newest ? [...shown].reverse() : shown
  // Grouped by day, in the order shown.
  const days: { day: string; rows: typeof ordered }[] = []
  for (const x of ordered) {
    const d = dayOf(x.r.at)
    if (!days.length || days[days.length - 1].day !== d) days.push({ day: d, rows: [] })
    days[days.length - 1].rows.push(x)
  }
  return (
    <section>
      <div className="st-filters">
        {([['all', 'Everyone'], ['person', others ? 'People' : 'You'], ['agent', 'Agents']] as [Who, string][]).map(([k, l]) => (
          <button key={k} type="button" className="st-chip" aria-pressed={who === k} data-st-who={k} onClick={() => setWho(k)}>{l}</button>
        ))}
        <button type="button" className="st-order" data-testid="story-order" onClick={() => setNewest(v => !v)}>{newest ? 'Show oldest first' : 'Show newest first'}</button>
      </div>
      {!ordered.length && <p className="nui-empty">Nothing has happened yet.</p>}
      {days.map(g => (
        <Fragment key={g.day + g.rows[0].i}>
          <div className="st-day">{g.day}</div>
          <div className="st-list">
            {g.rows.map(({ r, i }) => (
              <RowItem key={r.id} source={source} row={r} story={story} index={i} noun={noun} focused={r.id === focusRow} onShow={onShow} onParts={onParts} onLinked={onLinked} />
            ))}
          </div>
        </Fragment>
      ))}
    </section>
  )
}

function RowItem({ source, row, story, index, noun, focused, onShow, onParts, onLinked }: {
  source: StorySource; row: StoryRow; story: StoryView; index: number; noun: string; focused?: boolean
  onShow?: (path: string) => void; onParts: () => void; onLinked: () => void
}) {
  const [open, setOpen] = useState(false)
  const [detail, setDetail] = useState<StoryRowDetail | null>(null)
  const [error, setError] = useState<string | null>(null)
  const at = useRef<HTMLDivElement | null>(null)
  // Opened at this row (Portals' "Open the research at these"): bring it into view, once.
  useEffect(() => {
    if (!focused) return
    at.current?.scrollIntoView?.({ block: 'center' })
  }, [focused])
  const line = lineOf(row, noun, beforeOf(story.rows, index))
  const changed = changedOf(row, story.parts_total)
  const opens = row.n > 1 || !!row.prompt || row.step === 'answer' || row.step === 'used' || row.parts.length > 0
  const toggle = () => {
    const next = !open
    setOpen(next)
    if (next && !detail) source.getStoryRow(row.id).then(setDetail, e => setError(e instanceof Error ? e.message : String(e)))
  }
  const same = row.flags?.includes('same_words')
  return (
    <div ref={at} className={`st-item${open ? ' open' : ''}${focused ? ' st-focus' : ''}`} data-kind={row.who.kind} data-testid="story-row" data-row-id={row.id}>
      <button type="button" className="st-head" aria-expanded={opens ? open : undefined} disabled={!opens} onClick={toggle}>
        <span className="st-when">{hhmm(row.at)}</span>
        <span className={`st-av ${row.who.kind}`} aria-hidden>{line.person ? (line.who === 'You' ? 'You' : line.who.slice(0, 2)) : 'AI'}</span>
        <span className="st-what">
          <span className="st-s"><b>{line.who}</b> {line.what}{(same || (row.repeats ?? 0) > 0) && <span className="st-dot" aria-label="Worth a look"> ●</span>}</span>
          {line.detail && <span className="st-d">{line.detail}</span>}
          {changed.length > 0 && (
            <span className="st-fl"><span className="st-k">Changed</span>{changed.map(c => <span key={c} className="st-fc">{c}</span>)}</span>
          )}
        </span>
        <span className="st-caret" aria-hidden>{opens ? '›' : ''}</span>
      </button>
      {open && (
        <div className="st-body">
          {error && <p className="dp-err" role="alert">{error}</p>}
          {!detail && !error && <span className="st-d">Reading…</span>}
          {detail && <RowBody row={row} detail={detail} noun={noun} onShow={onShow} onParts={onParts} onLinked={onLinked} />}
        </div>
      )}
    </div>
  )
}

function RowBody({ row, detail, noun, onShow, onParts, onLinked }: {
  row: StoryRow; detail: StoryRowDetail; noun: string; onShow?: (path: string) => void; onParts: () => void; onLinked: () => void
}) {
  const same = detail.changes.some(c => c.same)
  return (
    <>
      {(row.repeats ?? 0) > 0 && <div className="st-flag">{row.repeats === 1 ? 'One question was asked twice.' : `${row.repeats} questions were asked twice.`}</div>}
      {detail.prompt && (
        <div className="st-prompt" data-testid="story-prompt">
          <div className="st-lbl">{promptLabel(detail.prompt.source, detail.prompt.at)}</div>
          <pre>{detail.prompt.text}</pre>
          {detail.prompt.cut && <div className="st-d">Cut here: the prompt is longer.</div>}
        </div>
      )}
      {detail.qa.length > 0 && (
        <ol className="st-qa">
          {detail.qa.map((x, i) => (
            <li key={i}>{x.q && <span className="st-q">Q: {x.q}</span>}<span className="st-a">{row.who.you ? 'You' : 'A'}: {x.a}</span></li>
          ))}
        </ol>
      )}
      {detail.steps.length > 1 && (
        <ul className="st-steps">
          {detail.steps.map((s, i) => {
            const l = stepLine(s, noun)
            return <li key={i} className={l.warn ? 'w' : ''}><span className="st-when">{hhmm(s.at)}</span><span><b>{l.who}</b> {l.text}</span></li>
          })}
        </ul>
      )}
      {detail.changes.map((c, i) => (
        <div className="st-chg" key={i}>
          <div className="st-pn">{c.label}</div>
          <div className="st-was"><span className="st-lab">Before</span><span>{c.was}</span></div>
          <div className="st-now"><span className="st-lab">After</span><span>{c.now}</span></div>
          {c.why && <div className="st-why">Why: {clean(c.why)}</div>}
          {c.same && <div className="st-flag">The rewrite came back word for word the same.</div>}
        </div>
      ))}
      {same && !detail.changes.length && <div className="st-flag">A rewrite came back word for word the same.</div>}
      <div className="st-links">
        {onShow && row.parts[0] && <button type="button" className="side-link" onClick={() => onShow(row.parts[0].path)}>Show in document</button>}
        {row.parts.length > 0 && <button type="button" className="side-link" onClick={onParts}>See Parts</button>}
        {row.step === 'used' && <button type="button" className="side-link" onClick={onLinked}>See Linked</button>}
      </div>
    </>
  )
}

function Parts({ source, story, noun }: { source: StorySource; story: StoryView; noun: string }) {
  if (!story.parts.length) return <p className="nui-empty">No part has changed yet.</p>
  const total = story.parts.length
  return (
    <section className="st-list">
      {story.parts.map(p => <PartItem key={p.path} source={source} part={p} story={story} noun={noun} />)}
      <p className="st-note">{total === 1 ? '1 part' : `${total} parts`} changed in this {noun}.</p>
    </section>
  )
}

function PartItem({ source, part, story, noun }: { source: StorySource; part: StoryView['parts'][number]; story: StoryView; noun: string }) {
  const [open, setOpen] = useState(false)
  const [detail, setDetail] = useState<StoryPartDetail | null>(null)
  const [error, setError] = useState<string | null>(null)
  const toggle = () => {
    const next = !open
    setOpen(next)
    if (next && !detail) source.getStoryPart(part.path).then(setDetail, e => setError(e instanceof Error ? e.message : String(e)))
  }
  const by = part.last ? (part.last.kind === 'person' ? (part.last.you ? 'You' : part.last.name) : 'Agents') : null
  const meta = [part.you ? `You ${part.you}×` : '', part.agents ? `Agents ${part.agents}×` : '', part.flags ? `Review agent sent it back ${part.flags}×` : '']
    .filter(Boolean).join(' · ')
  // The rows, by id, so history groups under the row it happened in.
  const rowIndex = new Map(story.rows.map((r, i) => [r.id, i]))
  return (
    <div className={`st-pc${open ? ' open' : ''}`} data-testid="story-part">
      <button type="button" className="st-pc-head" aria-expanded={open} onClick={toggle}>
        <span className="st-pc-top">
          <span className="st-pn">{part.label}</span>
          {by && <span className={`st-tag ${part.last?.kind === 'person' ? 'p' : 'a'}`}>Last changed by {by}</span>}
          {part.confirm && <span className="st-tag w">To confirm</span>}
        </span>
        {(meta || part.last_at) && <span className="st-meta">{meta}{part.last_at ? ` · last ${hhmm(part.last_at)}` : ''}</span>}
        {part.now && <span className="st-tx">{clean(part.now)}</span>}
        <span className="st-more">{open ? 'Hide' : 'Why, and how it got here ›'}</span>
      </button>
      {open && (
        <div className="st-pbody">
          {error && <p className="dp-err" role="alert">{error}</p>}
          {!detail && !error && <span className="st-d">Reading…</span>}
          {detail && <PartBody detail={detail} story={story} noun={noun} rowIndex={rowIndex} />}
        </div>
      )}
    </div>
  )
}

function PartBody({ detail, story, noun, rowIndex }: { detail: StoryPartDetail; story: StoryView; noun: string; rowIndex: Map<string, number> }) {
  const now = detail.now
  // History grouped by the row each event belongs to, named by that row's sentence.
  const groups: { title: string; events: StoryPartDetail['events'] }[] = []
  for (const e of detail.events) {
    const i = rowIndex.get(e.row)
    const title = i === undefined ? 'Earlier' : (() => {
      const l = lineOf(story.rows[i], noun, beforeOf(story.rows, i))
      return `${l.who} ${l.what} · ${hhmm(story.rows[i].at)}`
    })()
    if (!groups.length || groups[groups.length - 1].title !== title) groups.push({ title, events: [] })
    groups[groups.length - 1].events.push(e)
  }
  let last: string | undefined
  return (
    <>
      {now && (
        <div className="st-why-box">
          <h4>Why it reads like this</h4>
          {(now.because ?? []).length > 0 && <ul>{now.because!.map((b, i) => <li key={i}>{clean(b)}</li>)}</ul>}
          <dl className="st-kv">
            {basisWords(now.basis) && <><dt>Based on</dt><dd>{basisWords(now.basis)}</dd></>}
            {now.certainty && <><dt>Confidence</dt><dd>{sure(now.certainty[0])}{now.certainty[1] ? `: ${now.certainty[1]}` : ''}</dd></>}
            {now.would_change_if && <><dt>Would change if</dt><dd>{now.would_change_if}</dd></>}
          </dl>
        </div>
      )}
      <div>
        <h4>How it got here</h4>
        {groups.map((g, gi) => (
          <div className="st-round" key={gi}>
            <div className="st-rh">{g.title}</div>
            {g.events.map((e, i) => {
              const l = eventLine(e)
              const writes = e.step === 'draft' || e.step === 'rewrite'
              const same = writes && e.step === 'rewrite' && !!e.text && e.text === last
              if (writes && e.text) last = e.text
              const cls = e.who.kind === 'person' ? 'you' : e.step === 'flag' ? 'rv' : e.step === 'pass' ? 'rv ok' : 'ag'
              return (
                <div className={`st-ev ${cls}`} key={i}>
                  <span className="st-when">{hhmm(e.at)}</span>
                  <div>
                    <span className="st-who">{l.who}</span> {l.text}
                    {e.text && (e.step === 'flag' || e.step === 'pass' ? <div className="st-sm">{clean(e.text)}</div> : <q>{clean(e.text)}</q>)}
                    {writes && (e.because ?? []).length > 0 && <div className="st-sm">Why: {(e.because ?? []).filter(b => !/^The Review agent's note/.test(b)).map(clean).join(' ')}</div>}
                    {e.ask && e.ask !== e.text && <div className="st-sm">Asked for: {clean(e.ask)}</div>}
                    {(e.together ?? []).length > 0 && <div className="st-sm">Checked together with: {e.together!.join(', ')}</div>}
                    {same && <div className="st-same">Same words as before. Nothing changed.</div>}
                  </div>
                </div>
              )
            })}
          </div>
        ))}
      </div>
    </>
  )
}

function Linked({ story, noun }: { story: StoryView; noun: string }) {
  const { from, used } = story.linked
  return (
    <section>
      <div className="st-sect">Made from</div>
      {from.length ? <div className="st-list">{from.map(d => <div className="st-link" key={d.document_id}><b>{d.title}</b></div>)}</div>
        : <p className="st-note">Not made from another document.</p>}
      <div className="st-sect">Used in</div>
      {used.length ? <div className="st-list">{used.map((d, i) => <div className="st-link" key={i}><b>{d.title}</b>{d.at && <span className="st-d">Used the {noun} at {hhmm(d.at)}, {dayOf(d.at)}.</span>}</div>)}</div>
        : <p className="st-note">Not used in another document yet.</p>}
    </section>
  )
}

function Cost({ story }: { story: StoryView }) {
  const c = story.cost!
  const table = (title: string, lines: typeof c.by_model) => {
    if (!lines.length) return null
    const max = Math.max(...lines.map(l => l.usd), 0.0001)
    return (
      <>
        <div className="st-sect">{title}</div>
        <div className="st-cost">
          <table className="st-bars">
            <tbody>
              {lines.map(l => (
                <tr key={l.name}>
                  <td>{l.name.replace(/_/g, ' ')}</td>
                  <td className="st-bar-cell"><div className="st-bartrack"><div className="st-bar" style={{ width: `${(l.usd / max) * 100}%` }} /></div></td>
                  <td className="r">{l.calls}</td>
                  <td className="r">{usd(l.usd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </>
    )
  }
  return (
    <section data-testid="story-cost">
      {c.total > 0 && (
        <div className="st-cost">
          <div className="st-lbl">Spent making this document</div>
          <div className="st-big">{usd(c.total)}</div>
          <div className="st-lbl">{c.calls === 1 ? '1 paid call' : `${c.calls} paid calls`}{c.estimated ? ' · some are estimates' : ''}</div>
        </div>
      )}
      {table('By model', c.by_model)}
      {table('By step', c.by_step)}
      {c.carried.map(l => (
        <p className="st-note" key={l.name}>Spent making {l.name}, which this was made from: {usd(l.usd)} over {l.calls === 1 ? '1 call' : `${l.calls} calls`}.</p>
      ))}
    </section>
  )
}
