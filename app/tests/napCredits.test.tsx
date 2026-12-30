// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Nap Credits in the shell (features/nap-credits.clan): the credits button's panel
// (your balance and jobs in credits, never money), Recharge (packs, VAT, Stripe or
// "not set up yet"), the out-of-credits notice, and the People page's Credits section
// (the two rates, packs, a person's seat).

import './domFakes.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { CreditsPanel } from '../src/components/CreditsButton.tsx'
import { allowanceNotice, readAllowance } from '../src/shell/allowance.ts'
import {
  credits, keepShare, parseAmount, priceLine, readWallet, returnedFromStripe, standing, taskName, when,
  type AdminCredits, type Mine, type Packs,
} from '../src/shell/credits.ts'
import CreditsSection from '../src/shell/people/CreditsSection.tsx'

const noop = () => {}
const wallet = { balance: 412, added: 750, used: 338, low: false, out: false, exempt: false }
const mine: Mine = {
  wallet,
  jobs: [
    { at: 1_798_600_000, task: 'production:frame', credits: 18.4 },
    { at: 1_798_590_000, task: 'brief', credits: 7.9 },
  ],
  ask: 'Sai at sai@napkin.ie',
}
const packs = (cards: boolean): Packs => ({
  packs: [
    { id: 'pitch', label: 'One pitch', credits: 300, eur: 45, vat_eur: 10.35, total_eur: 55.35, fixed: false },
    { id: 'pilot', label: 'Pilot pack', credits: 750, eur: 99, vat_eur: 22.77, total_eur: 121.77, fixed: true },
  ],
  vat_percent: 23, prices_include_vat: false, cards, ask: 'Sai at sai@napkin.ie',
})

function panel(extra: Partial<Parameters<typeof CreditsPanel>[0]> = {}) {
  return renderToStaticMarkup(createElement(CreditsPanel, { mine, view: 'balance', setView: noop, packs: null, back: null, now: 1_798_600_100_000, ...extra }))
}

test('the words: credits read whole, jobs by tool, a standing line', () => {
  assert.equal(credits(738), '738')
  assert.equal(credits(12.04), '12')
  assert.equal(credits(1234.25), '1,234.3')
  assert.equal(taskName('production:frame'), 'Production: frame')
  assert.equal(taskName('build_deck'), 'Deck')
  assert.equal(taskName('brief'), 'Brief Maker')
  assert.match(standing(wallet), /About 1 typical pitch left/)
  assert.match(standing({ ...wallet, balance: 64, low: true }), /Running low/)
  assert.match(standing({ ...wallet, balance: 0, out: true }), /out of credits/)
  assert.match(when(1_798_600_000, 1_798_600_100_000), /^Today /)
  assert.equal(readWallet(null), null)
  assert.equal(readWallet({ balance: 'x' }), null)
})

test('the panel shows your balance and jobs in credits, and no money', () => {
  const html = panel()
  assert.match(html, /data-testid="credits-balance">412</)
  assert.match(html, /Production: frame/)
  assert.match(html, /18\.4/)
  assert.match(html, /data-testid="credits-open-recharge"/)
  assert.doesNotMatch(html, /€|\$|usd|eur/i, 'no money in the balance view')
  assert.match(panel({ back: 'paid' }), /data-testid="credits-paid"/)
})

test('Recharge: packs with VAT added, one picked, Pay by card; or not set up yet', () => {
  const html = panel({ view: 'recharge', packs: packs(true) })
  assert.match(html, /aria-checked="true"[^>]*data-testid="credits-pack-pilot"/, 'the fixed-price offer is picked first')
  assert.match(html, /€99\.00 \+ VAT €22\.77 = €121\.77/)
  assert.match(html, /data-testid="credits-pay"[^>]*>Pay €121\.77 by card</)
  const off = panel({ view: 'recharge', packs: packs(false) })
  assert.match(off, /data-testid="credits-no-cards"/)
  assert.match(off, /not set up yet/)
  assert.doesNotMatch(off, /credits-pay/)
  assert.equal(priceLine(packs(true).packs[1], true), '€121.77 incl. VAT')
})

test('coming back from Stripe is read from the address', () => {
  assert.equal(returnedFromStripe('?credits=paid'), 'paid')
  assert.equal(returnedFromStripe('?credits=cancelled&x=1'), 'cancelled')
  assert.equal(returnedFromStripe('?credits=free'), null)
  assert.equal(returnedFromStripe(''), null)
})

test('the notice: a seat with credits is held to them, not to the agency cap', () => {
  const out = readAllowance({ allowance: 'reached', credits: { ...wallet, balance: 0, out: true } })
  assert.match(allowanceNotice(out)?.text ?? '', /out of credits/)
  const ok = readAllowance({ allowance: 'reached', credits: wallet })
  assert.equal(allowanceNotice(ok), null, 'credits left: the cap says nothing to this seat')
  const napkin = readAllowance({ allowance: 'none', credits: { ...wallet, balance: -3, out: true, exempt: true } })
  assert.equal(allowanceNotice(napkin), null, 'Napkin is never stopped')
  const capped = readAllowance({ allowance: 'reached' })
  assert.match(allowanceNotice(capped)?.text ?? '', /allowance/, 'no wallet: as before')
})

const admin: AdminCredits = {
  month: '2026-12', current: '2026-12', months: ['2026-12'],
  settings: {
    rates: [{ from: 0, usd_per_credit: 0.1, eur_per_credit: 0.15, by: 'default' }],
    packs: [{ id: 'pilot', credits: 750, eur: 99, label: 'Pilot pack' }], vat_percent: 23, prices_include_vat: false, usd_per_eur: 1.0733,
  },
  rate: { from: 0, usd_per_credit: 0.1, eur_per_credit: 0.15, by: 'default' },
  pack_prices: [{ id: 'pilot', label: 'Pilot pack', credits: 750, eur: 99, vat_eur: 22.77, total_eur: 121.77, fixed: true }],
  people: [
    { person: 'maya@acme', agency: 'acme', has_wallet: true, balance: 412, added: 750, used: 338, used_month: 338, eur_charged: 99, usd_month: 33.8, eur_value_month: 50.7, exempt: false },
    { person: 'sai@napkin', agency: 'napkin', has_wallet: false, balance: 0, added: 0, used: 0, used_month: 1204, eur_charged: 0, usd_month: 120.4, eur_value_month: 180.6, exempt: true },
  ],
  changes: [{ at: '2026-12-30T10:00:00Z', by: 'engineer@napkin', what: { rates: { usd_per_credit: 0.1, eur_per_credit: 0.15 } } }],
  cards: false, low_credits: 100,
}

test('the admin section: the two rates with what they mean, packs, seats and money', () => {
  const html = renderToStaticMarkup(createElement(CreditsSection, { personName: (id: string) => (id === 'maya@acme' ? 'Maya Rao' : id), onDenied: noop, initial: admin }))
  assert.match(html, /data-testid="credits-cost-in"[^>]*value="0\.1"/)
  assert.match(html, /data-testid="credits-cost-out"[^>]*value="0\.15"/)
  assert.match(html, /data-testid="credits-per-dollar">10</)
  assert.match(html, /data-testid="credits-keep">38%</)
  assert.match(html, /data-testid="credits-pitch">297 credits · €44\.55</)
  assert.match(html, /data-testid="credits-cards">not set up yet</)
  assert.match(html, /€121\.77/)
  assert.match(html, /data-testid="credits-row-maya@acme"/)
  assert.match(html, /Maya Rao/)
  assert.match(html, /counted, never stopped/)
  assert.match(html, /Rates: \$0\.1 in · €0\.15 out/)
})

test('the margin and amounts', () => {
  assert.equal(Math.round((keepShare(0.1, 0.15, 1.0733) ?? 0) * 100), 38)
  assert.equal(Math.round((keepShare(0.1, 0.5, 1.0733) ?? 0) * 100), 81)
  assert.equal(keepShare(0, 0.15, 1.07), null)
  assert.equal(parseAmount('0,15'), 0.15)
  assert.equal(parseAmount('abc'), null)
  assert.equal(parseAmount('-1'), null)
})
