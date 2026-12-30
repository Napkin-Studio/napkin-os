// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The People page's "Credits" section (features/nap-credits.clan), admins only: the two
// rates (cost in: dollars of our cost per credit; cost out: euros a credit sells for),
// the recharge packs and VAT, each person's seat, and adding credits to one. A change
// applies to the next job that starts; no deploy. napkin-web (usage/credits.rs) decides.

import { useCallback, useEffect, useState } from 'react'
import {
  CreditsError, PITCH_USD, credits, euros, httpCreditsAdmin, keepShare, parseAmount,
  type AdminCredits, type CreditsAdminApi, type Pack,
} from '../credits'

interface Props {
  api?: CreditsAdminApi
  personName: (id: string) => string
  onDenied: () => void
  /** What it shows before it has asked (tests). */
  initial?: AdminCredits | null
}

type Flash = { kind: 'ok' | 'error'; text: string } | null
type Sheet = { person: string; credits: string; eur: string; eurTyped: boolean; note: string } | null

function pct(x: number | null): string {
  return x == null ? '—' : `${Math.round(x * 100)}%`
}

function changeLine(what: Record<string, unknown>): string {
  const r = what.rates as { usd_per_credit?: number; eur_per_credit?: number } | undefined
  if (r) return `Rates: $${r.usd_per_credit} in · €${r.eur_per_credit} out`
  const a = what.add as { person?: string; credits?: number; eur?: number } | undefined
  if (a) return `Added ${a.credits} credits to ${a.person}${a.eur ? ` for ${euros(a.eur)}` : ''}`
  if (what.packs) return `Packs and VAT (${String(what.vat_percent)}%${what.prices_include_vat ? ', prices include VAT' : ''})`
  return 'A change'
}

export default function CreditsSection({ api = httpCreditsAdmin, personName, onDenied, initial = null }: Props) {
  const [data, setData] = useState<AdminCredits | null>(initial)
  const [off, setOff] = useState(false)
  const [flash, setFlash] = useState<Flash>(null)
  const [busy, setBusy] = useState(false)
  const [costIn, setCostIn] = useState(initial ? String(initial.rate.usd_per_credit) : '')
  const [costOut, setCostOut] = useState(initial ? String(initial.rate.eur_per_credit) : '')
  const [fx, setFx] = useState(initial ? String(initial.settings.usd_per_eur) : '')
  const [packs, setPacks] = useState<Pack[]>(initial?.settings.packs ?? [])
  const [vat, setVat] = useState(initial ? String(initial.settings.vat_percent) : '')
  const [incl, setIncl] = useState(initial?.settings.prices_include_vat ?? false)
  const [sheet, setSheet] = useState<Sheet>(null)

  const failed = useCallback((e: unknown) => {
    if (e instanceof CreditsError && e.status === 403) { onDenied(); return }
    if (e instanceof CreditsError && e.status === 404) { setOff(true); return }
    setFlash({ kind: 'error', text: e instanceof Error ? e.message : String(e) })
  }, [onDenied])

  const take = (d: AdminCredits) => {
    setData(d)
    setCostIn(String(d.rate.usd_per_credit))
    setCostOut(String(d.rate.eur_per_credit))
    setFx(String(d.settings.usd_per_eur))
    setPacks(d.settings.packs)
    setVat(String(d.settings.vat_percent))
    setIncl(d.settings.prices_include_vat)
  }

  const load = useCallback(async (month?: string) => {
    try { take(await api.load(month)) } catch (e) { failed(e) }
  }, [api, failed])

  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { if (!initial) void load() }, [initial, load])

  if (off) return <p className="pa-lede" data-testid="credits-off">Credits are not kept on this server (it keeps no spend record).</p>
  if (!data) return <p className="pa-lede" data-testid="credits-section"><small>Reading credits…</small></p>

  const cin = parseAmount(costIn), cout = parseAmount(costOut), rate = parseAmount(fx)
  const keep = cin != null && cout != null && rate != null ? keepShare(cin, cout, rate) : null
  const pitch = cin ? Math.round(PITCH_USD / cin) : null
  const ratesChanged = cin !== data.rate.usd_per_credit || cout !== data.rate.eur_per_credit || rate !== data.settings.usd_per_eur
  const vatN = parseAmount(vat)
  const packsChanged = JSON.stringify(packs) !== JSON.stringify(data.settings.packs) || vatN !== data.settings.vat_percent || incl !== data.settings.prices_include_vat
  const packsOk = vatN != null && packs.length > 0 && packs.every(p => p.id && p.credits > 0 && (p.eur == null || p.eur >= 0.5))

  const change = async (run: () => Promise<unknown>, said: string, done?: () => void) => {
    setBusy(true)
    setFlash(null)
    try {
      await run()
      done?.()
      setFlash({ kind: 'ok', text: said })
      take(await api.load(data.month))
    } catch (e) { failed(e) } finally { setBusy(false) }
  }

  const sheetCredits = sheet ? Number(sheet.credits.trim()) : NaN
  const sheetEur = sheet ? parseAmount(sheet.eur || '0') : null
  const sheetOk = !!sheet && /^[^@\s]+@[a-z0-9-]+$/i.test(sheet.person.trim()) && Number.isFinite(sheetCredits) && sheetCredits !== 0 && sheetEur != null
  const openSheet = (person: string) => setSheet({ person, credits: '750', eur: (750 * data.rate.eur_per_credit).toFixed(2), eurTyped: false, note: '' })
  const setSheetCredits = (v: string) => setSheet(s => s && ({
    ...s, credits: v, eur: s.eurTyped ? s.eur : Number.isFinite(Number(v)) && Number(v) > 0 ? (Number(v) * data.rate.eur_per_credit).toFixed(2) : '0',
  }))

  const fxNow = data.settings.usd_per_eur || 1
  const months = data.months.includes(data.month) ? data.months : [data.month, ...data.months]

  return (
    <div className="cr-admin" data-testid="credits-section">
      {flash && <div className={flash.kind === 'ok' ? 'pa-ok' : 'pa-err'} role="status">{flash.text}</div>}

      <section className="pa-sheet" aria-label="The two rates" data-testid="credits-rates">
        <b>The two rates</b>
        <div className="cr-admin-grid">
          <label>Cost in: our cost per credit (US$)
            <input inputMode="decimal" value={costIn} onChange={e => setCostIn(e.target.value)} data-testid="credits-cost-in" />
          </label>
          <label>Cost out: we charge per credit (€, before VAT)
            <input inputMode="decimal" value={costOut} onChange={e => setCostOut(e.target.value)} data-testid="credits-cost-out" />
          </label>
          <label>US$ per €, for the margin only
            <input inputMode="decimal" value={fx} onChange={e => setFx(e.target.value)} data-testid="credits-fx" />
          </label>
        </div>
        <div className="cr-admin-facts">
          <span>US$1 of cost = <b data-testid="credits-per-dollar">{cin ? credits(1 / cin) : '—'}</b> credits</span>
          <span>We keep <b data-testid="credits-keep">{pct(keep)}</b> of each credit</span>
          <span>A typical pitch (US${PITCH_USD.toFixed(2)}) = <b data-testid="credits-pitch">{pitch != null ? `${credits(pitch)} credits · ${cout != null ? euros(pitch * cout) : '—'}` : '—'}</b></span>
        </div>
        <div className="pa-acts">
          <button type="button" className="pa-btn pa-primary" data-testid="credits-rates-save" disabled={busy || !ratesChanged || cin == null || cout == null || rate == null}
            onClick={() => void change(() => api.setRates(cin as number, cout as number, rate as number), `Saved. Jobs that start from now use US$${cin} in and €${cout} out; jobs already counted keep their rate.`)}>Save rates</button>
          <span className="pa-hint">Applies to the next job that starts. No deploy.</span>
        </div>
      </section>

      <section className="pa-sheet" aria-label="Recharge packs" data-testid="credits-packs">
        <b>Recharge packs</b>
        <div className="pa-hint">What people can buy by card. With no fixed price a pack costs its credits × cost out, so it follows the rate. Card payments: <b data-testid="credits-cards">{data.cards ? 'on' : 'not set up yet'}</b>.</div>
        <table className="pa-table cr-admin-packs">
          <thead><tr><th>Name</th><th>Credits</th><th>Fixed price (€, empty: follows the rate)</th><th>A person pays</th><th /></tr></thead>
          <tbody>
            {packs.map((p, i) => {
              const shown = data.pack_prices.find(x => x.id === p.id)
              return (
                <tr key={i}>
                  <td><input aria-label="Pack name" value={p.label} onChange={e => setPacks(ps => ps.map((x, j) => j === i ? { ...x, label: e.target.value } : x))} /></td>
                  <td><input aria-label="Credits" inputMode="numeric" value={String(p.credits)} onChange={e => setPacks(ps => ps.map((x, j) => j === i ? { ...x, credits: Math.max(0, Math.floor(Number(e.target.value) || 0)) } : x))} /></td>
                  <td><input aria-label="Fixed price" inputMode="decimal" value={p.eur == null ? '' : String(p.eur)} onChange={e => setPacks(ps => ps.map((x, j) => j === i ? { ...x, eur: e.target.value.trim() === '' ? null : parseAmount(e.target.value) } : x))} /></td>
                  <td className="cr-num">{shown ? euros(shown.total_eur) : 'after saving'}</td>
                  <td><button type="button" className="pa-link" aria-label={`Remove the ${p.label || p.id} pack`} disabled={packs.length < 2} onClick={() => setPacks(ps => ps.filter((_, j) => j !== i))}>Remove</button></td>
                </tr>
              )
            })}
          </tbody>
        </table>
        <div className="pa-acts">
          <button type="button" className="pa-link" disabled={packs.length >= 8} onClick={() => setPacks(ps => [...ps, { id: `pack-${Date.now().toString(36)}`, credits: 1000, eur: null, label: '' }])}>Add a pack</button>
        </div>
        <div className="cr-admin-grid">
          <label>VAT (%)
            <input inputMode="decimal" value={vat} onChange={e => setVat(e.target.value)} data-testid="credits-vat" />
          </label>
          <label className="cr-admin-check">
            <input type="checkbox" checked={incl} onChange={e => setIncl(e.target.checked)} data-testid="credits-incl" /> Pack prices already include VAT
          </label>
        </div>
        <div className="pa-acts">
          <button type="button" className="pa-btn pa-primary" data-testid="credits-packs-save" disabled={busy || !packsChanged || !packsOk}
            onClick={() => void change(() => api.setPacks(packs, vatN as number, incl), 'Saved the packs.')}>Save packs</button>
          <span className="pa-hint">{incl ? 'A €99 pack charges €99, VAT included.' : `A €99 pack charges €99 + ${vatN ?? '?'}% VAT.`}</span>
        </div>
      </section>

      {sheet && (
        <section className="pa-sheet" aria-label="Add credits" data-testid="credits-sheet">
          <b>Add credits to a seat</b>
          <div className="cr-admin-grid">
            <label>Person (user@agency)
              <input value={sheet.person} onChange={e => setSheet(s => s && ({ ...s, person: e.target.value }))} data-testid="credits-sheet-person" />
            </label>
            <label>Credits (a minus number removes them)
              <input inputMode="numeric" value={sheet.credits} onChange={e => setSheetCredits(e.target.value)} data-testid="credits-sheet-credits" />
            </label>
            <label>Charged (€, before VAT). Starts at credits × cost out; type a pack price instead
              <input inputMode="decimal" value={sheet.eur} onChange={e => setSheet(s => s && ({ ...s, eur: e.target.value, eurTyped: true }))} data-testid="credits-sheet-eur" />
            </label>
            <label>Note (optional, e.g. an invoice number)
              <input value={sheet.note} maxLength={200} onChange={e => setSheet(s => s && ({ ...s, note: e.target.value }))} />
            </label>
          </div>
          <div className="pa-acts pa-end">
            <button type="button" className="pa-btn" onClick={() => setSheet(null)}>Cancel</button>
            <button type="button" className="pa-btn pa-primary" data-testid="credits-sheet-save" disabled={busy || !sheetOk}
              onClick={() => void change(() => api.add(sheet.person.trim(), sheetCredits, sheetEur ?? 0, sheet.note),
                `Added ${credits(sheetCredits)} credits to ${personName(sheet.person.trim())}.`, () => setSheet(null))}>Add credits</button>
          </div>
        </section>
      )}

      <div className="pa-acts cr-admin-head">
        <b>People</b>
        <label className="pa-hint">Month{' '}
          <select value={data.month} onChange={e => void load(e.target.value)} data-testid="credits-month">
            {months.map(m => <option key={m} value={m}>{m}</option>)}
          </select>
        </label>
        <span className="cr-admin-spacer" />
        {!sheet && <button type="button" className="pa-btn" data-testid="credits-add-anyone" onClick={() => openSheet('')}>Add credits to someone</button>}
      </div>
      <div className="cr-admin-scroll">
        <table className="pa-table cr-admin-people" data-testid="credits-people">
          <thead><tr><th>Person</th><th>Balance</th><th>Added</th><th>Used this month</th><th>Charged</th><th>Our cost this month</th><th>We keep</th><th /></tr></thead>
          <tbody>
            {data.people.length === 0 && <tr><td colSpan={8}><small>Nobody has credits or spend this month yet.</small></td></tr>}
            {data.people.map(p => {
              const k = p.eur_value_month > 0 ? 1 - (p.usd_month / fxNow) / p.eur_value_month : null
              return (
                <tr key={p.person} data-testid={`credits-row-${p.person}`}>
                  <td><b>{personName(p.person)}</b><br /><small>{p.person}{p.exempt ? ' · counted, never stopped' : ''}</small></td>
                  <td className="cr-num">{p.has_wallet ? credits(p.balance) : <small>no seat credits</small>}</td>
                  <td className="cr-num">{p.has_wallet ? credits(p.added) : '—'}</td>
                  <td className="cr-num">{credits(p.used_month)}</td>
                  <td className="cr-num">{p.eur_charged ? euros(p.eur_charged) : '—'}</td>
                  <td className="cr-num">${p.usd_month.toFixed(2)}</td>
                  <td className="cr-num">{pct(k)}</td>
                  <td><button type="button" className="pa-link" data-testid={`credits-add-${p.person}`} aria-label={`Add credits to ${personName(p.person)}`} disabled={busy} onClick={() => openSheet(p.person)}>Add credits</button></td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      <b>Changes</b>
      {data.changes.length === 0 ? <p className="pa-lede"><small>No changes yet.</small></p> : (
        <ul className="cr-admin-changes">
          {data.changes.slice(0, 20).map((c, i) => <li key={i}><small>{c.at.slice(0, 16).replace('T', ' ')} · {c.by}</small> {changeLine(c.what)}</li>)}
        </ul>
      )}
    </div>
  )
}
