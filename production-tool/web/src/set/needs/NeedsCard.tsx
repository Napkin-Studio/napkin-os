// The Producer's card while it reads, builds and hands over (features/producer-reads-all.clan). Reading and building show
// where it is and Stop; the hand-over is the check's own count, what is partly there or missing and why, what was assumed,
// and what the person must settle. Every word of it comes from the check, none from the model's opinion of its work.
import { useState } from 'react'
import { AgentAvatar, AgentFigure } from '../../ui/agents/AgentFigure'
import { SET_STAGES } from '../../contracts/types'
import { STAGE_NAMES, type BuildEnd } from './build'
import { isSite, namesSite, siteUnread, tallyWords } from './check'
import { estimateWords } from './estimate'
import { inOrder } from './list'
import { SITE_MOST, type NeedsAgent } from './useNeeds'
import type { SetEntity } from '../model'
import './needs.css'

const SHOWN = 8

/** Why it ended, as the card's heading. */
const ENDED: Record<BuildEnd['stop'], string> = {
  done: 'Built and checked against the list',
  stopped: 'Stopped. What was built is kept',
  failed: 'It ended early. What was built is kept',
  limit: 'It stopped at its limit. What was built is kept',
  site: 'Nothing built yet: the site drawing was not read',
}

/** The site drawing could not be read and nothing says how big the site is (check.ts siteUnread): read it again, or say the
 *  size and build at it. Never a guess: the list's own size is offered, and nothing when there is none. */
function SiteAsk({ set, needs, drawing, onList }: { set: SetEntity; needs: NeedsAgent; drawing: string; onList(): void }) {
  const lines = inOrder(set.requirements).filter((r) => r.type === 'need')
  const listed = lines.find((r) => isSite(r)) ?? lines.find((r) => namesSite(r.what))
  const [w, setW] = useState(listed?.w ? String(listed.w) : '')
  const [d, setD] = useState(listed?.d ? String(listed.d) : '')
  const W = Number(w), D = Number(d)
  const ok = W > 0 && D > 0 && W <= SITE_MOST && D <= SITE_MOST
  const go = async () => { if (!ok) return; await needs.sized(W, D); needs.build() }
  return (
    <>
      <p className="sa-heed" role="note" data-needs-site="">“{drawing}” could not be read, and nothing else says how big the site is. Built at a guess, everything would stand in the wrong place, so nothing is built until you choose.</p>
      <div className="sa-act">
        <button type="button" className="btn sm dark" onClick={needs.read}>Read it again</button>
        <button type="button" className="btn sm" onClick={onList}>See the list</button>
      </div>
      <form className="sn-size" aria-label="Build at a size you give" onSubmit={(e) => { e.preventDefault(); void go() }}>
        <span className="bc-note">Or build at the size you give:</span>
        <label>W <input type="number" inputMode="decimal" min={1} max={SITE_MOST} step="any" value={w} onChange={(e) => setW(e.target.value)} aria-label="Site width in metres" /> m</label>
        <label>D <input type="number" inputMode="decimal" min={1} max={SITE_MOST} step="any" value={d} onChange={(e) => setD(e.target.value)} aria-label="Site depth in metres" /> m</label>
        <button type="submit" className="btn sm" disabled={!ok}>Build at this size</button>
      </form>
    </>
  )
}

export function NeedsCard({ set, needs, onList }: { set: SetEntity; needs: NeedsAgent; onList(): void }) {
  const r = needs.run
  if (!r) return null
  if (r.controller) {
    const p = r.reading, b = r.building
    return (
      <article className="bc sa-card working" role="status" aria-label="The Producer at work" data-needs-run={r.phase}>
        <header className="sa-hd"><AgentFigure agent="set" size={26} state="working" decorative />
          <span className="sa-who">{r.phase === 'reading' ? 'Reading everything linked' : r.phase === 'building' ? 'Building from the list' : 'Checking the list'}</span></header>
        {p && <><progress className="sn-bar" value={p.done} max={Math.max(1, p.of)} aria-label="How much is read" /><p className="bc-note">{p.done} of {p.of} · {p.now}</p></>}
        {b && (
          <ol className="sn-stages">{SET_STAGES.map((s) => (
            <li key={s} className={b.done.includes(s) ? 'done' : s === b.stage ? 'now' : ''} aria-current={s === b.stage ? 'step' : undefined}>
              <span aria-hidden="true">{b.done.includes(s) ? '✓' : s === b.stage ? '▸' : '·'}</span>{STAGE_NAMES[s]}{s === b.stage && !b.done.includes(s) && <span className="faint">{b.words}</span>}
            </li>
          ))}</ol>
        )}
        <div className="sa-act"><button type="button" className="btn sm" onClick={needs.stop}>Stop</button><span className="faint sa-note">{r.phase === 'building' ? 'Each stage that is done is kept.' : 'What has been read is kept.'}</span></div>
      </article>
    )
  }
  if (r.phase === 'failed') {
    return (
      <article className="bc sa-card" data-needs-run="failed">
        <header className="sa-hd"><AgentAvatar agent="set" size={20} decorative /><span className="sa-who">Producer · note</span></header>
        <p className="bc-note ink">{r.error}</p>
        <div className="sa-act"><button type="button" className="btn sm" onClick={needs.read}>Go on</button><button type="button" className="later" onClick={needs.dismiss}>OK</button></div>
      </article>
    )
  }
  const lines = inOrder(set.requirements), t = needs.tally
  const clashes = lines.filter((x) => x.type === 'conflict' && !x.settled).length, asks = set.reading?.questions?.length ?? 0
  const missed = (set.reading?.sources ?? []).filter((s) => s.state !== 'read')
  const open = lines.filter((x) => x.type === 'need' || x.type === 'rule').map((x) => ({ x, s: needs.states?.get(x.id) })).filter(({ s }) => s && s.status !== 'met')
  const settle = clashes + asks
  const toBuild = open.filter(({ x, s }) => x.type === 'need' && (s!.status === 'missing' || s!.status === 'partly')).length
  const unread = siteUnread(set)
  if (r.phase === 'read') {
    return (
      <article className="bc sa-card" data-needs-run="read">
        <header className="sa-hd"><AgentAvatar agent="set" size={20} decorative /><span className="sa-who">Here is what the job needs</span></header>
        <p className="bc-note ink">{t?.of ?? 0} things to build or respect{settle ? `, and ${settle} for you to settle` : ''}. Look through the list and correct what is wrong before it is built.</p>
        {missed.length > 0 && <p className="sa-heed" role="note">Not fully read: {missed.map((s) => s.name).join(', ')}. The list says why.</p>}
        {unread ? <SiteAsk set={set} needs={needs} drawing={unread} onList={onList} /> : <div className="sa-act">
          <button type="button" className="btn sm dark" disabled={!toBuild} onClick={needs.build}>Build it</button>
          <button type="button" className="btn sm" onClick={onList}>See the list</button>
          {toBuild > 0 && needs.estimate && <span className="faint sa-note" data-needs-estimate="">{estimateWords(needs.estimate)}</span>}
        </div>}
      </article>
    )
  }
  const end = r.end
  const assumed = lines.filter((x) => x.type === 'need' && x.basis === 'assumed')
  return (
    <article className="bc sa-card" aria-label="What was built" data-needs-run="built" data-needs-end={end?.stop}>
      <header className="sa-hd"><AgentAvatar agent="set" size={20} decorative /><span className="sa-who">{ENDED[end?.stop ?? 'done']}</span></header>
      {end?.error && <p className="sa-heed" role="note">{end.error}</p>}
      {unread && (end?.stop === 'site' || !Object.keys(set.items).length) ? <SiteAsk set={set} needs={needs} drawing={unread} onList={onList} /> : <>
      {t && <p className="bc-note ink"><b>{tallyWords(t)}</b></p>}
      {open.length > 0 && <ul className="sn-list">{open.slice(0, SHOWN).map(({ x, s }) => <li key={x.id}><b>{x.what}</b> <span className="faint">{s!.why}</span></li>)}{open.length > SHOWN && <li className="faint">and {open.length - SHOWN} more on the list</li>}</ul>}
      {assumed.length > 0 && <p className="bc-note">Assumed, please confirm: {assumed.slice(0, SHOWN).map((x) => x.what).join(', ')}{assumed.length > SHOWN ? ` and ${assumed.length - SHOWN} more` : ''}.</p>}
      {settle > 0 && <p className="sa-heed" role="note">{settle} {settle === 1 ? 'thing is' : 'things are'} for you to settle: they are at the top of the list.</p>}
      {missed.length > 0 && <p className="sa-heed" role="note">Not fully read, so something may be missing from the list: {missed.map((s) => s.name).join(', ')}.</p>}
      {end?.notes.map((n) => <p key={n} className="sa-heed" role="note">{n}</p>)}
      {end?.refused.slice(0, 3).map((x) => <p key={`${x.id}:${x.why}`} className="sa-refused-note">⊘ {x.why}</p>)}
      <div className="sa-act">
        {toBuild > 0 && <button type="button" className="btn sm dark" onClick={needs.build}>{end?.stop === 'done' ? 'Try what is missing again' : 'Go on building'}</button>}
        <button type="button" className="btn sm" onClick={onList}>See the list</button>
        <button type="button" className="later" onClick={needs.dismiss}>OK</button>
      </div>
      <p className="faint sa-note">Each stage is one Undo step.</p>
      </>}
    </article>
  )
}
