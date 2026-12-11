// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Spend caps in the shell (features/spend-caps.clan): the People page's "AI spend"
// section (what each agency spent, the cap every agency has, top-ups, who changed
// what) and the notice every signed-in person sees when their agency's AI
// allowance is nearly or fully used.

import './domFakes.ts'
import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { AllowanceNoticeView } from '../src/components/AllowanceNotice.tsx'
import { httpHost } from '../src/host/http.ts'
import { ALLOWANCE_EVENT, allowanceNotice, readAllowance } from '../src/shell/allowance.ts'
import { PeopleError, httpPeopleApi } from '../src/shell/people/api.ts'
import PeoplePage from '../src/shell/people/PeoplePage.tsx'
import {
  changeText, dollars, limitText, monthLabel, parseDollars, spendByTool, spendPercent, spendStatus, toolName,
} from '../src/shell/people/model.ts'
import { fakePeopleApi, mockSpend } from './peopleFake.ts'

const noop = () => {}
const names = (id: string) => (id === 'bg' ? 'Boys+Girls' : id === 'pluto' ? 'Pluto' : id === 'napkin' ? 'Napkin' : id)

function page(extra: object = {}, user = 'engineer@napkin') {
  return renderToStaticMarkup(createElement(PeoplePage, {
    user, onClose: noop, api: fakePeopleApi(), initial: { people: [], agencies: [] }, initialTab: 'spend',
    initialSpend: { initial: mockSpend(), ...extra },
  }))
}

test('the AI spend tab: one row per agency, dollars with two decimals, a bar and a plain status word', () => {
  const html = page()
  assert.match(html, /data-testid="spend-tab"[^>]*>AI spend</)
  assert.match(html, /data-testid="spend-section"/)
  for (const a of ['napkin', 'pluto', 'saltmarsh', 'bg']) assert.match(html, new RegExp(`data-testid="spend-row-${a}"`))
  assert.match(html, /data-testid="spend-spent-pluto">\$42\.00</)
  assert.match(html, /data-testid="spend-limit-pluto">\$50\.00</)
  assert.match(html, /data-testid="spend-pct-pluto">84%</)
  assert.match(html, /data-testid="spend-status-pluto"><span class="pa-status pa-st-wait">Nearly used up</)
  assert.match(html, /data-testid="spend-status-saltmarsh"><span class="pa-status pa-st-off">No cap</)
  assert.match(html, /data-testid="spend-limit-saltmarsh">No limit</)
  assert.match(html, /data-testid="spend-status-bg"><span class="pa-status pa-st-warn">Used up</)
  assert.match(html, /data-testid="spend-limit-bg">\$50\.00 \+ \$10\.00 top-up</)
  assert.match(html, /data-testid="spend-status-napkin"><span class="pa-status pa-st-off">Napkin: never capped</)
  assert.match(html, /sp-fill sp-reached" style="width:100%"/, 'the bar stops at full')
})

test('actions: Top up and its own cap for an agency; none for Napkin; Use the default only with its own cap', () => {
  const html = page()
  assert.match(html, /data-testid="spend-topup-pluto"/)
  assert.match(html, /data-testid="spend-cap-pluto"/)
  assert.doesNotMatch(html, /data-testid="spend-default-pluto"/)
  assert.match(html, /data-testid="spend-default-bg"/)
  assert.doesNotMatch(html, /spend-topup-napkin|spend-cap-napkin|spend-default-napkin/)
  // an earlier month cannot be topped up (a top-up is for this month only)
  const past = renderToStaticMarkup(createElement(PeoplePage, {
    user: 'engineer@napkin', onClose: noop, api: fakePeopleApi(), initial: { people: [], agencies: [] }, initialTab: 'spend',
    initialSpend: { initial: { ...mockSpend(), month: '2026-11' } },
  }))
  assert.doesNotMatch(past, /spend-topup-/)
  assert.match(past, /<option value="2026-11" selected="">November 2026</)
  assert.match(html, /<option value="2026-12" selected="">December 2026 \(this month\)</)
})

test('the default cap line says Napkin is never capped; Remove is off with no default', () => {
  const html = page()
  assert.match(html, /data-testid="spend-default-cap"/)
  assert.match(html, /Every agency: \$/)
  assert.match(html, /value="50\.00"/)
  assert.match(html, /Napkin is never capped/)
  const none = page({ initial: { ...mockSpend(), default_cap_usd: null } })
  assert.match(none, /data-testid="spend-default-remove" disabled=""/)
})

test('a row opens to spend per person and per tool, with friendly tool names', () => {
  const html = page({ initialOpen: 'pluto' })
  assert.match(html, /data-testid="spend-detail-pluto"/)
  assert.match(html, /<small>maeve@pluto · \$30\.00<\/small>/)
  assert.match(html, /<small>Deck · \$20\.00<\/small>/)
  assert.match(html, /<small>Brief · \$17\.00<\/small>/, 'draft_brief and fix_parts add up as Brief')
  assert.match(html, /<small>Ideation · \$5\.00<\/small>/)
  assert.doesNotMatch(page(), /spend-detail-/)
  assert.deepEqual(['build_deck', 'run_ideation', 'draft_brief', 'regenerate_field', 'fix_parts', 'start_campaign', 'compose_report', 'answer_question', 'odd_task'].map(toolName),
    ['Deck', 'Ideation', 'Brief', 'Brief', 'Brief', 'Research', 'Research', 'Research', 'odd_task'])
  assert.deepEqual(spendByTool([['draft_brief', 1], ['build_deck', 5], ['fix_parts', 2]]), [['Deck', 5], ['Brief', 3]])
})

test('the sheets and the Changes list', () => {
  const top = page({ initialSheet: { kind: 'topup', agency: 'pluto' } })
  assert.match(top, /data-testid="spend-sheet"/)
  assert.match(top, /Top up pluto this month|Top up Pluto this month/)
  assert.match(top, /Only for this month/)
  assert.match(top, /data-testid="spend-sheet-save" disabled=""/, 'nothing typed yet')
  const cap = page({ initialSheet: { kind: 'cap', agency: 'bg' } })
  assert.match(cap, /its own cap/)
  assert.match(cap, /Now \$50\.00 a month\./)
  const html = page()
  assert.match(html, /<small>2026-12-09 10:00 · Topped up Boys\+Girls by \$10\.00 for December 2026 · by engineer@napkin<\/small>/)
  assert.match(html, /<small>2026-12-01 09:00 · Set the cap every agency has to \$50\.00 a month · by engineer@napkin<\/small>/)
})

test('a server that keeps no spend record shows one quiet line', () => {
  const html = renderToStaticMarkup(createElement(PeoplePage, {
    user: 'engineer@napkin', onClose: noop, api: fakePeopleApi({ spend: null }), initial: { people: [], agencies: [] }, initialTab: 'spend', initialSpend: { initialOff: true },
  }))
  assert.match(html, /data-testid="spend-off">Spend is not recorded on this server\.</)
  assert.doesNotMatch(html, /spend-default-cap|spend-row-/)
})

test('the plain-word helpers', () => {
  assert.equal(dollars(0), '$0.00')
  assert.equal(dollars(12.5), '$12.50')
  assert.equal(parseDollars(' $25 '), 25)
  assert.equal(parseDollars('12.5'), 12.5)
  assert.equal(parseDollars('1,200.00'), 1200)
  for (const bad of ['', 'abc', '-3', '1.234', '1e3']) assert.equal(parseDollars(bad), null, bad)
  assert.equal(parseDollars('0', 0.01), null)
  assert.equal(monthLabel('2026-12'), 'December 2026')
  const a = mockSpend().agencies
  assert.equal(spendPercent(a[0]), null)
  assert.equal(spendPercent(a[2]), null)
  assert.equal(spendPercent(a[3]), 100)
  assert.equal(spendStatus(a[1]).text, 'Nearly used up')
  assert.equal(limitText(a[0]), 'Never capped')
  assert.equal(changeText({ at: '', by: '', agency: '*', what: { default_cap_usd: null } }, names), 'Removed the cap every agency has')
  assert.equal(changeText({ at: '', by: '', agency: 'bg', what: { cap_usd: null } }, names), 'Boys+Girls goes back to the default cap')
  assert.equal(changeText({ at: '', by: '', agency: 'bg', what: { cap_usd: 20 } }, names), 'Set Boys+Girls\'s own cap to $20.00 a month')
})

test('the fake and the real routes agree: caps, top-ups and a 404', async () => {
  const fake = fakePeopleApi()
  await fake.topUp('pluto', 20)
  const after = (await fake.usage()).agencies.find(a => a.agency === 'pluto')!
  assert.equal(after.limit_usd, 70)
  assert.equal(after.allowance, 'ok')
  await fake.setDefaultCap(null)
  assert.equal((await fake.usage()).agencies.find(a => a.agency === 'saltmarsh')!.allowance, 'none')
  await assert.rejects(() => fake.topUp('napkin', 5), /never capped/)
  await assert.rejects(() => fakePeopleApi({ spend: null }).usage(), (e: unknown) => e instanceof PeopleError && e.status === 404)

  const g = globalThis as Record<string, unknown>
  const had = g.fetch
  const seen: string[] = []
  g.fetch = async (url: string, init?: { method?: string; body?: string }) => {
    seen.push(`${init?.method ?? 'GET'} ${url} ${init?.body ?? ''}`.trim())
    return { ok: true, status: 200, json: async () => ({}) }
  }
  try {
    await httpPeopleApi.usage('2026-11'); await httpPeopleApi.usage()
    await httpPeopleApi.setDefaultCap(50); await httpPeopleApi.setDefaultCap(null)
    await httpPeopleApi.setAgencyCap('w+k', 20); await httpPeopleApi.setAgencyCap('bg', null)
    await httpPeopleApi.topUp('bg', 10)
  } finally { g.fetch = had }
  assert.deepEqual(seen, [
    'GET /api/admin/usage?month=2026-11',
    'GET /api/admin/usage',
    'PUT /api/admin/usage/default-cap {"cap_usd":50}',
    'PUT /api/admin/usage/default-cap {"cap_usd":null}',
    'PUT /api/admin/usage/w%2Bk/cap {"cap_usd":20}',
    'PUT /api/admin/usage/bg/cap {"cap_usd":null}',
    'POST /api/admin/usage/bg/top-up {"usd":10}',
  ])
})

// ── the notice ───────────────────────────────────────────────────────────────

const view = (allowance: object | null, dismissed = false) => renderToStaticMarkup(createElement(AllowanceNoticeView, { allowance: allowance as never, dismissed, onDismiss: noop }))

test('the notice: quiet when nearly used up, clear when used up, nothing otherwise', () => {
  const ask = 'Sai at sai@napkin.ie'
  const near = view({ allowance: 'near', ask })
  assert.match(near, /data-testid="allowance-notice"/)
  assert.match(near, /Your agency has used most of this month’s AI allowance\./)
  assert.match(near, />Dismiss</)
  const reached = view({ allowance: 'reached', ask })
  assert.match(reached, /Your agency has used this month’s AI allowance\. Nothing new can start; work already running will finish\. To get more, ask Sai at sai@napkin\.ie\./)
  assert.match(reached, /role="alert"/)
  assert.doesNotMatch(reached, /Dismiss/)
  for (const none of [view({ allowance: 'none', ask }), view({ allowance: 'ok', ask }), view(null)]) assert.equal(none, '')
  // closing is for "nearly" only
  assert.equal(view({ allowance: 'near', ask }, true), '')
  assert.match(view({ allowance: 'reached', ask }, true), /allowance-notice/)
  // never money
  assert.doesNotMatch(near + reached, /\$|\d/)
})

test('the notice reads only what it knows', () => {
  assert.equal(readAllowance(null), null)
  assert.equal(readAllowance({ allowance: 'lots' }), null)
  assert.deepEqual(readAllowance({ allowance: 'near', ask: 'Sai', spent: 5 }), { allowance: 'near', ask: 'Sai' })
  assert.equal(allowanceNotice({ allowance: 'ok' }), null)
  assert.match(allowanceNotice({ allowance: 'reached' })!.text, /ask your Napkin admin\.$/)
})

const had = globalThis.fetch
afterEach(() => { globalThis.fetch = had })

test('a start refused at the cap shows the server\'s own words, and asks the notice to look again', async () => {
  const words = 'Your agency has used this month\'s AI allowance, so nothing new can start. Work already running will finish. To get more, ask Sai at sai@napkin.ie.'
  const g = globalThis as Record<string, unknown>
  const heard: string[] = []
  g.dispatchEvent = (e: Event) => { heard.push(e.type); return true }
  globalThis.fetch = (async (input: string | URL) => {
    const url = String(input)
    if (url === '/api/session') return new Response(JSON.stringify({ tenant: 't1', sandbox_origin: null, quota: { used: 0, cap: 40 } }), { status: 200 })
    return new Response(JSON.stringify({ ok: false, error: words, cap: true }), { status: 429, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  await assert.rejects(() => httpHost.agentPrompt('hello'), (e: Error) => e.message === words)
  assert.deepEqual(heard, [ALLOWANCE_EVENT])
})
