// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The People page's "AI spend" section (features/spend-caps.clan): what each
// agency spent on AI this month, the cap every agency has, an agency's own cap,
// a top-up for this month, and who changed what. Admins only; the server
// (napkin-web usage.rs) decides. Plain words: the people who read it are not
// technical.

import { Fragment, useCallback, useEffect, useState, type ReactNode } from 'react'
import { PeopleError, type PeopleApi } from './api'
import {
  changeText, changeWhen, dollars, limitText, monthLabel, parseDollars, spendByTool, spendPercent, spendStatus,
  type Spend, type SpendAgency,
} from './model'

/** The small sheet open over the table: a top-up or an own cap, for one agency. */
export type SpendSheet = { kind: 'topup' | 'cap'; agency: string }

interface Props {
  api: PeopleApi
  /** An agency's shown name; its id when unknown. */
  nameOf: (agency: string) => string
  /** A person's shown name; their sign-in name when unknown. */
  personName: (id: string) => string
  /** The server refused this person (403). */
  onDenied: () => void
  /** What it shows before it has asked (tests). */
  initial?: Spend | null
  /** The server keeps no spend record (404): tests start there. */
  initialOff?: boolean
  initialOpen?: string | null
  initialSheet?: SpendSheet | null
}

type Flash = { kind: 'ok' | 'error'; text: ReactNode } | null

export default function SpendSection({ api, nameOf, personName, onDenied, initial = null, initialOff = false, initialOpen = null, initialSheet = null }: Props) {
  const [spend, setSpend] = useState<Spend | null>(initial)
  const [off, setOff] = useState(initialOff)
  const [flash, setFlash] = useState<Flash>(null)
  const [busy, setBusy] = useState(false)
  const [open, setOpen] = useState<string | null>(initialOpen)
  const [sheet, setSheet] = useState<SpendSheet | null>(initialSheet)
  const [amount, setAmount] = useState('')
  const [dflt, setDflt] = useState(initial?.default_cap_usd != null ? initial.default_cap_usd.toFixed(2) : '')

  const failed = useCallback((e: unknown) => {
    if (e instanceof PeopleError && e.status === 403) { onDenied(); return }
    if (e instanceof PeopleError && e.status === 404) { setOff(true); return }
    setFlash({ kind: 'error', text: e instanceof Error ? e.message : String(e) })
  }, [onDenied])

  const load = useCallback(async (month?: string) => {
    try {
      const s = await api.usage(month)
      setSpend(s)
      setDflt(s.default_cap_usd != null ? s.default_cap_usd.toFixed(2) : '')
    } catch (e) { failed(e) }
  }, [api, failed])

  // A read from the server: the section is set when it answers.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { if (!initial && !initialOff) void load() }, [initial, initialOff, load])

  if (off) return <p className="pa-lede" data-testid="spend-off">Spend is not recorded on this server.</p>
  if (!spend) return <p className="pa-lede" data-testid="spend-section"><small>Reading what was spent…</small></p>

  const isCurrent = spend.month === spend.current
  const months = spend.months.includes(spend.month) ? spend.months : [spend.month, ...spend.months]

  /** Run a change, say what happened, and read the month again. */
  const change = async (run: () => Promise<unknown>, said: ReactNode, done?: () => void) => {
    setBusy(true)
    setFlash(null)
    try {
      await run()
      done?.()
      setFlash({ kind: 'ok', text: said })
      await load(spend.month)
    } catch (e) { failed(e) } finally { setBusy(false) }
  }

  const dfltValue = parseDollars(dflt)
  const sheetAmount = parseDollars(amount)
  const sheetOk = sheet?.kind === 'topup' ? sheetAmount != null && sheetAmount > 0 : sheetAmount != null
  const openSheet = (s: SpendSheet) => { setFlash(null); setAmount(''); setSheet(s) }
  const saveSheet = () => {
    if (!sheet || sheetAmount == null) return
    const who = nameOf(sheet.agency)
    if (sheet.kind === 'topup') {
      void change(() => api.topUp(sheet.agency, sheetAmount), <><b>{who}</b> has {dollars(sheetAmount)} more to spend this month.</>, () => setSheet(null))
    } else {
      void change(() => api.setAgencyCap(sheet.agency, sheetAmount), <><b>{who}</b> now has its own cap: {dollars(sheetAmount)} a month.</>, () => setSheet(null))
    }
  }

  const sheetAgency = sheet ? spend.agencies.find(a => a.agency === sheet.agency) : undefined

  return (
    <section data-testid="spend-section">
      <div className="sp-head">
        <label htmlFor="sp-month">Month</label>
        <select id="sp-month" data-testid="spend-month" value={spend.month} onChange={e => { setFlash(null); setSheet(null); void load(e.target.value) }}>
          {months.map(m => <option key={m} value={m}>{monthLabel(m)}{m === spend.current ? ' (this month)' : ''}</option>)}
        </select>
      </div>

      {flash && <div className={flash.kind === 'ok' ? 'pa-ok' : 'pa-err'} role="status">{flash.text}</div>}

      <div className="pa-sheet sp-default" data-testid="spend-default-cap">
        <h2>The most each agency can spend</h2>
        <div className="sp-default-row">
          <span>Every agency: $</span>
          <input type="text" inputMode="decimal" aria-label="Monthly cap for every agency, in dollars" data-testid="spend-default-input" placeholder="No cap" value={dflt} onChange={e => setDflt(e.target.value)} />
          <span>a month</span>
          <button type="button" className="pa-btn pa-primary" data-testid="spend-default-save" disabled={busy || dfltValue == null || dfltValue === spend.default_cap_usd}
            onClick={() => void change(() => api.setDefaultCap(dfltValue), <>Every agency can now spend {dollars(dfltValue ?? 0)} a month.</>)}>Save</button>
          <button type="button" className="pa-btn" data-testid="spend-default-remove" disabled={busy || spend.default_cap_usd == null}
            onClick={() => void change(() => api.setDefaultCap(null), <>The cap every agency has is removed.</>)}>Remove</button>
        </div>
        <div className="pa-hint">An agency with its own cap uses that instead. Napkin is never capped.</div>
      </div>

      {sheet && (
        <section className="pa-sheet" aria-label={sheet.kind === 'topup' ? 'Top up this month' : 'Set its own cap'} data-testid="spend-sheet">
          <h2>{sheet.kind === 'topup' ? `Top up ${nameOf(sheet.agency)} this month` : `${nameOf(sheet.agency)}: its own cap`}</h2>
          <div className="sp-default-row">
            <label htmlFor="sp-amount">{sheet.kind === 'topup' ? 'Extra to spend, in dollars' : 'Most it can spend a month, in dollars'}</label>
            <input id="sp-amount" type="text" inputMode="decimal" placeholder="25.00" autoFocus value={amount} onChange={e => setAmount(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && sheetOk && !busy) saveSheet() }} />
          </div>
          <div className="pa-hint">
            {sheet.kind === 'topup'
              ? 'Only for this month. Next month it goes back to the usual cap.'
              : sheetAgency?.own_cap && sheetAgency.cap_usd != null ? `Now ${dollars(sheetAgency.cap_usd)} a month.` : 'It uses the cap every agency has now.'}
          </div>
          <div className="pa-acts pa-end">
            <button type="button" className="pa-btn" onClick={() => setSheet(null)}>Cancel</button>
            <button type="button" className="pa-btn pa-primary" data-testid="spend-sheet-save" disabled={busy || !sheetOk} onClick={saveSheet}>{sheet.kind === 'topup' ? 'Top up' : 'Save'}</button>
          </div>
        </section>
      )}

      <table className="pa-table sp-table">
        <thead><tr><th>AGENCY</th><th>SPENT</th><th>LIMIT</th><th>USED</th><th>STATUS</th><th /></tr></thead>
        <tbody>
          {spend.agencies.length === 0 && <tr><td colSpan={6}><small>Nothing spent yet.</small></td></tr>}
          {spend.agencies.map(a => <SpendRow key={a.agency} a={a} name={nameOf(a.agency)} personName={personName} isCurrent={isCurrent} busy={busy}
            open={open === a.agency} onToggle={() => setOpen(open === a.agency ? null : a.agency)}
            onTopUp={() => openSheet({ kind: 'topup', agency: a.agency })} onCap={() => openSheet({ kind: 'cap', agency: a.agency })}
            onDefault={() => void change(() => api.setAgencyCap(a.agency, null), <><b>{nameOf(a.agency)}</b> uses the cap every agency has.</>)} />)}
        </tbody>
      </table>

      <h2 className="sp-sub">Changes</h2>
      {spend.changes.length === 0
        ? <p className="pa-lede"><small data-testid="spend-changes-none">No changes yet.</small></p>
        : <ul className="sp-changes" data-testid="spend-changes">{spend.changes.slice(0, 10).map((c, i) => (
          <li key={i}><small>{changeWhen(c.at)} · {changeText(c, nameOf)} · by {c.by}</small></li>
        ))}</ul>}
    </section>
  )
}

function SpendRow({ a, name, personName, isCurrent, busy, open, onToggle, onTopUp, onCap, onDefault }: {
  a: SpendAgency
  name: string
  personName: (id: string) => string
  isCurrent: boolean
  busy: boolean
  open: boolean
  onToggle: () => void
  onTopUp: () => void
  onCap: () => void
  onDefault: () => void
}) {
  const st = spendStatus(a)
  const pct = spendPercent(a)
  const tools = spendByTool(a.tasks)
  return (
    <Fragment>
      <tr data-testid={`spend-row-${a.agency}`} data-allowance={a.exempt ? 'exempt' : a.allowance}>
        <td>
          <button type="button" className="pa-link sp-name" aria-expanded={open} aria-label={`${name}: who and what`} data-testid={`spend-expand-${a.agency}`} onClick={onToggle}>{open ? '▾' : '▸'} <b>{name}</b></button>
        </td>
        <td data-testid={`spend-spent-${a.agency}`}>{dollars(a.spent_usd)}</td>
        <td data-testid={`spend-limit-${a.agency}`}>{limitText(a)}</td>
        <td>
          {pct == null ? <small>—</small> : (
            <span className="sp-meter">
              <span className="sp-bar" role="img" aria-label={`${pct} percent used`}><span className={`sp-fill sp-${a.allowance}`} style={{ width: `${Math.min(100, pct)}%` }} /></span>
              <small data-testid={`spend-pct-${a.agency}`}>{pct}%</small>
            </span>
          )}
        </td>
        <td data-testid={`spend-status-${a.agency}`}><span className={`pa-status pa-st-${st.tone}`}>{st.text}</span></td>
        <td className="sp-acts">
          {!a.exempt && (
            <>
              {isCurrent && <button type="button" className="pa-link" data-testid={`spend-topup-${a.agency}`} aria-label={`Top up ${name} this month`} disabled={busy} onClick={onTopUp}>Top up this month</button>}
              <button type="button" className="pa-link" data-testid={`spend-cap-${a.agency}`} aria-label={`Set its own cap for ${name}`} disabled={busy} onClick={onCap}>Set its own cap</button>
              {a.own_cap && <button type="button" className="pa-link" data-testid={`spend-default-${a.agency}`} aria-label={`${name} uses the default`} disabled={busy} onClick={onDefault}>Use the default</button>}
            </>
          )}
        </td>
      </tr>
      {open && (
        <tr className="pa-activity" data-testid={`spend-detail-${a.agency}`}>
          <td colSpan={6}>
            <div className="sp-detail">
              <div>
                <b>By person</b>
                {a.people.length === 0 ? <small>Nothing yet.</small> : <ul>{a.people.map(([p, usd]) => <li key={p}><small>{personName(p)} · {dollars(usd)}</small></li>)}</ul>}
              </div>
              <div>
                <b>By tool</b>
                {tools.length === 0 ? <small>Nothing yet.</small> : <ul>{tools.map(([t, usd]) => <li key={t}><small>{t} · {dollars(usd)}</small></li>)}</ul>}
              </div>
            </div>
          </td>
        </tr>
      )}
    </Fragment>
  )
}
