// What the job needs, line by line, with whether the set meets it (features/producer-reads-all.clan; issue #549): the Needs
// tab of the left panel. What the person has to settle comes first (questions, sources that disagree), then the lines by
// stage, then what a set cannot hold, then what was read and what was not. A line opens to be corrected; its mark follows the
// set as it is edited. The words are short on purpose: a head of production reads this standing up.
import { useState } from 'react'
import { SET_STAGES, type SetRequirement, type SetStage } from '../../contracts/types'
import { STAGE_NAMES } from './build'
import type { NeedState } from './check'
import { tallyWords } from './check'
import { factWords, inOrder } from './list'
import type { NeedsAgent } from './useNeeds'
import type { SetEntity } from '../model'
import './needs.css'

const MARK = { met: '✓', partly: '◐', missing: '○', unknown: '?' } as const
const SAID = { met: 'Met', partly: 'Partly', missing: 'Missing', unknown: 'Not checked' } as const
const BASIS = { stated: '', measured: 'measured on the drawing', assumed: 'assumed' } as const
type Line = SetRequirement & { id: string }

function Num({ label, value, onSet }: { label: string; value: number | undefined; onSet(v: number | undefined): void }) {
  return (
    <label className="sn-num"><span>{label}</span>
      <input inputMode="decimal" defaultValue={value ?? ''} key={value ?? ''} aria-label={label}
        onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
        onBlur={(e) => { const t = e.target.value.trim().replace(',', '.'), v = t === '' ? undefined : Number(t); if (v !== undefined && !(Number.isFinite(v) && v >= 0)) { e.target.value = String(value ?? ''); return } if (v !== value) onSet(v) }} />
    </label>
  )
}

function Row({ r, state, needs, onShow }: { r: Line; state?: NeedState; needs: NeedsAgent; onShow(ids: string[]): void }) {
  const [open, setOpen] = useState(false)
  const status = state?.status ?? 'unknown'
  const facts = factWords(r), from = r.sources?.[0]
  return (
    <div className={`sn-row ${status} ${open ? 'open' : ''}`} data-need={r.id} data-status={status}>
      <button type="button" className="sn-line" aria-expanded={open} onClick={() => { setOpen(!open); if (!open && state?.items.length) onShow(state.items) }}>
        <span className="sn-mark" role="img" aria-label={SAID[status]} title={SAID[status]}>{MARK[status]}</span>
        <span className="sn-what">{r.what}</span>
        {facts && <span className="sn-facts pt-mono">{facts}</span>}
        {((status !== 'met' || r.on) && state?.why) && <span className="sn-why">{state.why}</span>}
        {(from || BASIS[r.basis]) && <span className="sn-from faint">{[from ? `${from.name}${from.where ? `, ${from.where}` : ''}` : '', BASIS[r.basis]].filter(Boolean).join(' · ')}</span>}
      </button>
      {open && (
        <div className="sn-edit">
          <label className="sn-name"><span>What</span>
            <input defaultValue={r.what} key={r.what} aria-label="What" onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
              onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== r.what) needs.edit(r.id, { what: v }) }} /></label>
          <div className="sn-nums">
            <Num label="How many" value={r.count} onSet={(v) => needs.edit(r.id, { count: v === undefined ? undefined : Math.round(v) })} />
            <Num label="Width, m" value={r.w} onSet={(v) => needs.edit(r.id, { w: v || undefined })} />
            <Num label="Depth, m" value={r.d} onSet={(v) => needs.edit(r.id, { d: v || undefined })} />
            <Num label="Height, m" value={r.h} onSet={(v) => needs.edit(r.id, { h: v || undefined })} />
          </div>
          {state?.status === 'met' && state.why && <p className="sn-note">{state.why}</p>}
          {r.why && <p className="sn-note">{r.why}</p>}
          {(r.sources?.length ?? 0) > 1 && <ul className="sn-sources">{r.sources!.map((s, i) => <li key={i}>{s.name}{s.where ? `, ${s.where}` : ''}{s.says ? `: ${s.says}` : ''}</li>)}</ul>}
          <button type="button" className="btn sm" onClick={() => needs.remove(r.id)}>Take off the list</button>
        </div>
      )}
    </div>
  )
}

function Conflict({ r, needs }: { r: Line; needs: NeedsAgent }) {
  return (
    <div className="sn-clash" data-need={r.id}>
      <p>{r.what}</p>
      <div className="sn-pick">
        {(r.options ?? []).map((o, k) => <button key={k} type="button" className="btn sm" title={o.source} onClick={() => needs.choose(r.id, k)}>Use {o.says}</button>)}
        {!r.options?.length && <button type="button" className="btn sm" onClick={() => needs.choose(r.id, -1)}>I have dealt with it</button>}
      </div>
    </div>
  )
}

/** Add a line of the person's own. */
function Own({ needs }: { needs: NeedsAgent }) {
  const [what, setWhat] = useState(''), [stage, setStage] = useState<SetStage>('structures')
  return (
    <form className="sn-own" onSubmit={(e) => { e.preventDefault(); needs.add(what, stage); setWhat('') }}>
      <input value={what} onChange={(e) => setWhat(e.target.value)} onKeyDown={(e) => e.stopPropagation()} placeholder="Add something it needs" aria-label="Add something the job needs" />
      <select value={stage} onChange={(e) => setStage(e.target.value as SetStage)} aria-label="Which stage it belongs to">{SET_STAGES.map((s) => <option key={s} value={s}>{STAGE_NAMES[s]}</option>)}</select>
      <button type="submit" className="btn sm" disabled={!what.trim()}>Add</button>
    </form>
  )
}

export function NeedsPanel({ set, needs, onShow }: { set: SetEntity; needs: NeedsAgent; onShow(ids: string[]): void }) {
  const lines = inOrder(set.requirements)
  if (!lines.length) {
    return (
      <div className="sn">
        <p className="sl-empty faint">{needs.linked ? 'Nothing listed yet. The Producer reads everything linked to this set and lists what the job needs, for you to correct.' : 'Nothing is linked to this set. On the canvas, link a brief, its drawings or your notes into it, and the Producer lists what the job needs.'}</p>
        {needs.linked > 0 && !needs.busy && <button type="button" className="btn sm primary" onClick={needs.read}>Read everything linked</button>}
        <Own needs={needs} />
      </div>
    )
  }
  const clashes = lines.filter((r) => r.type === 'conflict' && !r.settled), cannot = lines.filter((r) => r.type === 'cannot')
  const asks = set.reading?.questions ?? [], sources = set.reading?.sources ?? []
  const unread = sources.filter((s) => s.state !== 'read').length
  return (
    <div className="sn">
      <div className="sn-head">
        <b data-needs-tally="">{needs.tally ? tallyWords(needs.tally) : 'Checking…'}</b>
        <span className="pt-grow" />
        {!needs.busy && (needs.tally?.unknown ?? 0) > 0 && <button type="button" className="btn sm" onClick={needs.check} title="Ask the Producer about the lines that cannot be measured">Check the rest</button>}
      </div>
      {(asks.length > 0 || clashes.length > 0) && (
        <section aria-label="For you to settle">
          <div className="sl-ghead static"><span>For you to settle</span><span className="pt-mono">{asks.length + clashes.length}</span></div>
          {asks.map((q) => <p key={q} className="sn-ask">{q}</p>)}
          {clashes.map((r) => <Conflict key={r.id} r={r} needs={needs} />)}
        </section>
      )}
      {SET_STAGES.map((stage) => {
        const own = lines.filter((r) => r.stage === stage && (r.type === 'need' || r.type === 'rule'))
        return own.length > 0 && (
          <section key={stage} aria-label={STAGE_NAMES[stage]}>
            <div className="sl-ghead static"><span>{STAGE_NAMES[stage]}</span><span className="pt-mono">{own.filter((r) => needs.states?.get(r.id)?.status === 'met').length} of {own.length}</span></div>
            {own.map((r) => <Row key={r.id} r={r} state={needs.states?.get(r.id)} needs={needs} onShow={onShow} />)}
          </section>
        )
      })}
      <Own needs={needs} />
      {cannot.length > 0 && (
        <section aria-label="Not something a set holds">
          <div className="sl-ghead static"><span>Not something a set holds</span><span className="pt-mono">{cannot.length}</span></div>
          <ul className="sn-list">{cannot.map((r) => <li key={r.id}>{r.what}{r.sources?.[0] && <span className="faint"> {r.sources[0].name}{r.sources[0].where ? `, ${r.sources[0].where}` : ''}</span>}</li>)}</ul>
        </section>
      )}
      {sources.length > 0 && (
        <section aria-label="What was read">
          <div className="sl-ghead static"><span>What was read</span><span className="pt-mono">{unread ? `${sources.length - unread} of ${sources.length}` : sources.length}</span></div>
          <ul className="sn-list">{sources.map((s, i) => (
            <li key={i} className={s.state} data-source={s.state}><b>{s.name}</b>{s.state !== 'read' && <span className="sn-part"> {s.state === 'part' ? 'Partly read' : 'Not read'}</span>}{s.why && <span className="faint"> {s.why}</span>}</li>
          ))}</ul>
          {!needs.busy && <button type="button" className="btn sm" onClick={needs.read} title="Only what has changed is read again">{needs.changed ? 'Something linked has changed: read it again' : 'Read again'}</button>}
        </section>
      )}
    </div>
  )
}
