// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The credits button in the OS bar (features/nap-credits.clan): your own balance,
// shown only once your seat has a wallet. Its panel lists your newest jobs with the
// credits each took, and Recharge lists the packs and opens Stripe's page to pay.
// Credits only, never money, except the price of the pack you buy.

import { useCallback, useEffect, useState } from 'react'
import { Pop } from '../shell/nui/Pop'
import {
  CREDITS_EVENT, CREDITS_EVERY_MS, checkout, credits, fetchMine, fetchPacks, forgetStripeReturn, priceLine, returnedFromStripe,
  standing, taskName, when, type Mine, type Packs, type Wallet,
} from '../shell/credits'
import './CreditsButton.css'

type View = 'balance' | 'recharge'
type Back = 'paid' | 'cancelled' | null

interface PanelProps {
  mine: Mine
  view: View
  setView: (v: View) => void
  packs: Packs | null
  back: Back
  /** Opens Stripe's page (tests pass their own). */
  pay?: (pack: string) => Promise<{ url: string } | { error: string }>
  now?: number
}

/** The panel's contents, drawn from what napkin-web said (tests draw it directly). */
export function CreditsPanel({ mine, view, setView, packs, back, pay = checkout, now }: PanelProps) {
  const w = mine.wallet as Wallet
  const [pick, setPick] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const chosen = pick ?? packs?.packs.find(p => p.fixed)?.id ?? packs?.packs[0]?.id ?? null
  const pack = packs?.packs.find(p => p.id === chosen) ?? null

  const go = async () => {
    if (!pack) return
    setBusy(true)
    setErr(null)
    const r = await pay(pack.id)
    if ('url' in r) { window.location.assign(r.url); return }
    setErr(r.error)
    setBusy(false)
  }

  if (view === 'recharge') {
    return (
      <div className="cr-panel" data-testid="credits-recharge">
        <div className="cr-head"><b>Recharge your credits</b><small>You have <span className="cr-num">{credits(w.balance)}</span></small></div>
        {!packs ? <p className="cr-note">Reading the packs…</p> : !packs.cards ? (
          <p className="cr-note" data-testid="credits-no-cards">Card payments are not set up yet. To get more credits, ask {packs.ask || mine.ask || 'your Napkin admin'}.</p>
        ) : (
          <>
            <div className="cr-packs" role="radiogroup" aria-label="Packs">
              {packs.packs.map(p => (
                <button key={p.id} type="button" role="radio" aria-checked={p.id === chosen} className={`cr-pack${p.id === chosen ? ' on' : ''}`}
                  data-testid={`credits-pack-${p.id}`} onClick={() => setPick(p.id)}>
                  <span className="cr-pack-top"><span className="cr-num cr-pack-n">{credits(p.credits)}</span> credits{p.label ? <small> · {p.label}</small> : null}</span>
                  <span className="cr-pack-price">{priceLine(p, packs.prices_include_vat)}</span>
                </button>
              ))}
            </div>
            {err && <p className="cr-err" role="alert">{err}</p>}
            <button type="button" className="cr-pay" data-testid="credits-pay" disabled={busy || !pack} onClick={() => void go()}>
              {busy ? 'Opening Stripe…' : pack ? `Pay ${pack.total_eur.toLocaleString('en-IE', { style: 'currency', currency: 'EUR' })} by card` : 'Pick a pack'}
            </button>
            <p className="cr-note">Opens Stripe’s secure payment page. The credits land on your seat as soon as Stripe confirms the payment, and Stripe emails your receipt.</p>
          </>
        )}
        <button type="button" className="cr-link" onClick={() => setView('balance')}>Back</button>
      </div>
    )
  }

  return (
    <div className="cr-panel" data-testid="credits-panel">
      {back === 'paid' && <p className="cr-ok" role="status" data-testid="credits-paid">Payment received. Your credits arrive as soon as Stripe confirms it, usually within a minute.</p>}
      {back === 'cancelled' && <p className="cr-note" role="status">The payment was cancelled; nothing was charged.</p>}
      <div className="cr-big"><span className="cr-num" data-testid="credits-balance">{credits(w.balance)}</span><span>credits left on your seat</span></div>
      <p className="cr-note">{standing(w)}</p>
      <div className="cr-rule" />
      <div className="cr-label">Your recent work</div>
      {mine.jobs.length === 0 ? <p className="cr-note">Nothing yet.</p> : (
        <ul className="cr-jobs">
          {mine.jobs.slice(0, 8).map((j, i) => (
            <li key={`${j.at}-${i}`}><span className="cr-when">{when(j.at, now)}</span><span className="cr-what">{taskName(j.task)}</span><span className="cr-num">{credits(j.credits)}</span></li>
          ))}
        </ul>
      )}
      <div className="cr-foot">
        <button type="button" className="cr-pay" data-testid="credits-open-recharge" onClick={() => setView('recharge')}>Recharge</button>
        <small>A typical pitch uses about 300 credits.</small>
      </div>
    </div>
  )
}

/** Reads your wallet when you are signed in; draws nothing until your seat has one. */
export default function CreditsButton({ user }: { user?: string | null }) {
  const [mine, setMine] = useState<Mine | null>(null)
  const [open, setOpen] = useState(false)
  const [view, setView] = useState<View>('balance')
  const [packs, setPacks] = useState<Packs | null>(null)
  const [back, setBack] = useState<Back>(null)
  // The button, as state (a callback ref), so the panel can be placed against it.
  const [btn, setBtn] = useState<HTMLButtonElement | null>(null)

  const read = useCallback(() => { void fetchMine().then(m => { if (m) setMine(m) }) }, [])

  useEffect(() => {
    if (!user) return
    read()
    const timer = window.setInterval(read, CREDITS_EVERY_MS)
    window.addEventListener(CREDITS_EVENT, read)
    return () => { window.clearInterval(timer); window.removeEventListener(CREDITS_EVENT, read) }
  }, [user, read])

  // Back from Stripe: say so, and read every 5 s for a minute while the webhook lands.
  useEffect(() => {
    const r = returnedFromStripe()
    if (!r || !user) return
    forgetStripeReturn()
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setBack(r)
    setOpen(true)
    if (r !== 'paid') return
    let n = 0
    const timer = window.setInterval(() => { read(); if (++n >= 12) window.clearInterval(timer) }, 5000)
    return () => window.clearInterval(timer)
  }, [user, read])

  useEffect(() => {
    if (open && view === 'recharge' && !packs) void fetchPacks().then(setPacks)
  }, [open, view, packs])

  const close = useCallback((refocus: boolean) => {
    setOpen(false)
    setView('balance')
    setBack(null)
    if (refocus) btn?.focus()
  }, [btn])

  const w = mine?.wallet
  if (!user || !mine || !w) return null
  const tone = w.out ? 'out' : w.low ? 'low' : 'ok'
  return (
    <>
      <button ref={setBtn} type="button" className={`cr-btn cr-${tone}`} aria-haspopup="dialog" aria-expanded={open}
        aria-label={`${credits(w.balance)} credits left: your recent work and Recharge`} data-testid="credits-button" data-tone={tone}
        onClick={() => (open ? close(false) : setOpen(true))}>
        <span className="cr-dot" aria-hidden />
        <span className="cr-num">{credits(w.balance)}</span>
        <span className="cr-word">credits</span>
      </button>
      {open && (
        <Pop anchor={btn} align="right" onClose={close} label="Your credits" className="p33-pop cr-pop" testid="credits-pop">
          <CreditsPanel mine={mine} view={view} setView={setView} packs={packs} back={back} />
        </Pop>
      )}
    </>
  )
}
