// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The guided tours' pictures (features/guided-tours.clan): one 1280x800 still for each id in
// src/tour/content/stills.ts, taken on a deployed stack as the made-up cast. A person runs
// it, never CI, and the owner reviews every picture before it is committed.
//
// The cast (owner, 2026-12-10): client "Kestrel Oat", agency "Wrenfield Creative", person
// "Orla Fennick". The account must already hold that client with finished documents (a brief, a
// research report, an ideation board with campaign routes, a deck, a production) written with
// those names: this script only opens them, it creates nothing except the empty "new" screens.
//
// Run it (the sign-in comes only from the environment and is never printed):
//   cd app
//   NAPKIN_UAT_URL=https://<the stack> NAPKIN_UAT_USER=<account> NAPKIN_UAT_PW=<password> \
//   TOUR_STILLS=/tmp/tour-stills npx playwright test -c uat/uat.config.ts uat/tourStills.uat.ts
// then look at every picture, and copy the good ones to app/public/tours/stills/.
//
// Optional: TOUR_ONLY=brief,deck (tools to take), TOUR_CLIENT (default Kestrel Oat) and, for what the
// script cannot guess on your documents, TOUR_IDEA_CARD, TOUR_IDEA_CARD_2, TOUR_THEME, TOUR_ROUTE,
// TOUR_SLIDE, TOUR_SHOT (a piece of the visible text of that card, theme, route, slide or shot).
// ls-deck2 (a deck with files attached and sources brought in) is not scripted: set that screen up by hand.
// Each picture is tried alone: a miss is listed at the end and the rest still get taken.
// Next to each picture, <id>.boxes.json holds where each step's target really is, to check r against.

import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { STILLS, TOURS } from '../src/tour/content'
import type { Target } from '../src/tour/types'

const out = process.env.TOUR_STILLS
const base = process.env.NAPKIN_UAT_URL
const user = process.env.NAPKIN_UAT_USER
const pw = process.env.NAPKIN_UAT_PW
const CLIENT = process.env.TOUR_CLIENT || 'Kestrel Oat'
const only = (process.env.TOUR_ONLY || '').split(',').map(s => s.trim()).filter(Boolean)

test.use({ baseURL: base, viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 })

const missed: string[] = []
const taken: string[] = []

async function signIn(page: Page) {
  await page.goto('/')
  const box = page.getByPlaceholder('name@agency')
  if (await box.isVisible({ timeout: 15_000 }).catch(() => false)) {
    await box.fill(user!)
    const field = page.locator('input[name="password"]')
    if (await field.isVisible()) await field.fill(pw!)
    await page.getByRole('button', { name: 'Sign in' }).click()
  }
  const notice = page.getByRole('button', { name: 'I understand' })
  const desk = page.getByRole('heading', { name: /^Clients/ })
  await expect(desk.or(notice).first()).toBeVisible({ timeout: 30_000 })
  if (await notice.isVisible()) await notice.click()
  await expect(desk).toBeVisible()
}

/** Where a step's target is now, in the page's pixels (the frame's offset is added by Playwright). */
async function measure(page: Page, t: Target) {
  const root = t.in === 'frame' ? page.frameLocator('iframe').first() : page
  const rects: { x: number; y: number; width: number; height: number }[] = []
  for (const sel of t.sel) {
    const loc = root.locator(sel)
    const n = Math.min(await loc.count().catch(() => 0), 5)
    for (let i = 0; i < n; i++) {
      const b = await loc.nth(i).boundingBox({ timeout: 1500 }).catch(() => null)
      if (b) { rects.push(b); break }
    }
    if (rects.length && !t.union) break
  }
  if (!rects.length) return null
  const x = Math.min(...rects.map(r => r.x)), y = Math.min(...rects.map(r => r.y))
  return { x: Math.round(x), y: Math.round(y), w: Math.round(Math.max(...rects.map(r => r.x + r.width)) - x), h: Math.round(Math.max(...rects.map(r => r.y + r.height)) - y) }
}

/** Take the picture for a still id and write the measured boxes of every step that uses it. */
async function shot(page: Page, id: string) {
  if (!STILLS[id]) throw new Error(`${id} is not in STILLS`)
  await page.waitForTimeout(1200)
  await page.screenshot({ path: join(out!, `${id}.jpg`), type: 'jpeg', quality: 80 })
  const boxes: Record<string, unknown> = {}
  for (const t of Object.values(TOURS)) {
    const all = [...t.quick.map(s => ({ k: `${t.id}/quick/${s.id}`, s })), ...t.pro.flatMap(c => c.steps.map(s => ({ k: `${t.id}/${c.id}/${s.id}`, s })))]
    for (const { k, s } of all) if (s.still === id && s.target) boxes[k] = { want: s.r, found: await measure(page, s.target) }
  }
  writeFileSync(join(out!, `${id}.boxes.json`), JSON.stringify(boxes, null, 1))
  taken.push(id)
}

/** One picture on its own: a failure is noted and the run goes on. */
async function attempt(id: string, fn: () => Promise<void>) {
  try { await fn() } catch (e) { missed.push(`${id}: ${String(e instanceof Error ? e.message : e).split('\n')[0].slice(0, 160)}`) }
}

const frameOf = (page: Page) => page.frameLocator('iframe').first()
/** Click visible text in the page or the tool's frame. */
async function click(page: Page, text: string | RegExp, wait = 2000) {
  for (const root of [frameOf(page), page]) {
    const loc = root.getByText(text).first()
    if (await loc.isVisible().catch(() => false)) { await loc.click(); await page.waitForTimeout(wait); return }
  }
  throw new Error(`no visible "${String(text)}"`)
}
const clickEnv = (page: Page, name: string, fallback?: string | RegExp) => {
  const v = process.env[name] || fallback
  if (!v) throw new Error(`set ${name} to a piece of the card's text`)
  return click(page, v, 2500)
}

const TOOL_LABEL = { brief: 'Brief', research: 'Research', ideation: 'Ideation', deck: 'Deck', prod: 'Production' } as const
type ToolId = keyof typeof TOOL_LABEL

async function openClient(page: Page) {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: /^Clients/ })).toBeVisible()
  await page.getByRole('button', { name: new RegExp(`^${CLIENT}\\b`) }).first().click()
  await expect(page.getByTestId('dial')).toBeVisible()
  await page.waitForTimeout(800)
}
async function toolPage(page: Page, tool: ToolId) {
  await openClient(page)
  await page.getByTestId('dial').getByRole('button', { name: new RegExp(`^${TOOL_LABEL[tool]},`) }).click()
  await expect(page.getByTestId('tool-page')).toBeVisible()
  await page.waitForTimeout(1500)
}
/** The tool's first document (or the one named by TOUR_DOC_<TOOL>), waiting for the app to draw. */
async function openDoc(page: Page, tool: ToolId) {
  await toolPage(page, tool)
  const named = process.env[`TOUR_DOC_${tool.toUpperCase()}`]
  const card = named ? page.getByTestId('tool-page').getByText(named).first() : page.locator('[data-testid="tool-page"] .home-card:not(.home-new)').first()
  await card.click()
  if (tool === 'prod') {
    await page.waitForURL(/\/production\/d\//, { timeout: 60_000 })
    await expect(page.getByText('Downloading the project')).toHaveCount(0, { timeout: 120_000 })
    await page.waitForTimeout(5000)
  } else {
    await expect(frameOf(page).locator('html')).toBeVisible({ timeout: 60_000 })
    await expect.poll(() => frameOf(page).locator('html').evaluate(() => document.readyState), { timeout: 60_000 }).toBe('complete')
    await page.waitForTimeout(6000)
  }
}
/** The Share and Portals menus on the open document; Escape closes each. */
async function menus(page: Page, key: string, share: boolean) {
  if (share) await attempt(`${key}-share`, async () => {
    await page.locator('[data-testid="share"], [data-testid="doc-more"]').first().click()
    await page.waitForTimeout(1500)
    await shot(page, `${key}-share`); await page.keyboard.press('Escape'); await page.waitForTimeout(600)
  })
  await attempt(`${key}-portals`, async () => {
    await page.getByTestId('portals').click(); await page.waitForTimeout(1800)
    await shot(page, `${key}-portals`); await page.keyboard.press('Escape'); await page.waitForTimeout(600)
  })
}
/** A tool's own page with its documents, and its "new" screen (empty, never saved). */
async function listAndNew(page: Page, tool: ToolId, list: string, newShot?: string, newLabel?: RegExp) {
  await attempt(list, async () => { await toolPage(page, tool); await shot(page, list) })
  if (newShot) await attempt(newShot, async () => {
    await toolPage(page, tool); await page.getByTestId('new-doc').click(); await page.waitForTimeout(6000)
    if (newLabel) await click(page, newLabel, 1500)
    await shot(page, newShot)
  })
}
const wants = (t: string) => !only.length || only.includes(t)

test('take the guided tours\' pictures', async ({ page }) => {
  test.skip(!out || !base || !user || !pw, 'Set TOUR_STILLS, NAPKIN_UAT_URL, NAPKIN_UAT_USER and NAPKIN_UAT_PW (see the top of this file).')
  test.setTimeout(45 * 60_000)
  mkdirSync(out!, { recursive: true })
  await signIn(page)

  if (wants('main')) {
    await attempt('m-desk', async () => { await page.goto('/#agency'); await page.waitForTimeout(3000); await shot(page, 'm-desk') })
    await attempt('m-form', async () => {
      await page.getByTestId('add-client').click(); await page.waitForTimeout(1200)
      await page.getByPlaceholder('e.g. Larkfield Dairy').fill(CLIENT)
      await shot(page, 'm-form'); await page.getByRole('button', { name: 'Cancel' }).first().click()
    })
    await attempt('m-dial', async () => { await openClient(page); await shot(page, 'm-dial') })
    await attempt('m-client', async () => { await openClient(page); await page.locator('.dial-hub').first().click(); await page.waitForTimeout(3000); await shot(page, 'm-client') })
  }

  if (wants('brief')) {
    await listAndNew(page, 'brief', 't-brief-list', 'ls-brief')
    await attempt('b2-doc', async () => {
      await openDoc(page, 'brief')
      await shot(page, 't-brief-doc'); await shot(page, 'b2-doc')
      await menus(page, 'brief', true)
      await click(page, 'REVIEW', 1800).then(() => shot(page, 'b3-review'), e => missed.push(`b3-review: ${e.message}`))
      await click(page, 'REVIEW', 800).catch(() => {})
      await attempt('b2-part', async () => {
        await frameOf(page).locator('[data-clan-part]').first().click(); await page.waitForTimeout(2500); await shot(page, 'b2-part')
        await click(page, /^Redraft/, 2500); await shot(page, 'b2-redraft')
      })
    })
  }

  if (wants('research')) {
    await listAndNew(page, 'research', 't-research-list', 'ls-research')
    await attempt('t-research-doc', async () => {
      await openDoc(page, 'research'); await shot(page, 't-research-doc'); await shot(page, 'r2-doc')
      await menus(page, 'research', true)
      await attempt('r2-menu', async () => { await page.getByTestId('doc-more').click(); await page.waitForTimeout(1500); await shot(page, 'r2-menu'); await page.keyboard.press('Escape') })
      await attempt('r2-askbox', async () => {
        const ask = frameOf(page).getByText('Ask the research').first(); await ask.scrollIntoViewIfNeeded(); await page.waitForTimeout(1200); await shot(page, 'r2-askbox')
      })
      await attempt('r3-map', async () => { await click(page, 'Evidence map', 3000); await shot(page, 'r3-map'); await click(page, 'Report', 2000) })
      await attempt('r-section', async () => { await click(page, /^§1/, 4000); await shot(page, 'r-section') })
    })
  }

  if (wants('ideation')) {
    await listAndNew(page, 'ideation', 't-ideation-list')
    await attempt('i-board', async () => {
      await openDoc(page, 'ideation'); await click(page, 'BOARD', 3000).catch(() => {}); await shot(page, 'i-board')
      await menus(page, 'ideation', true)
      await attempt('i-card', async () => { await clickEnv(page, 'TOUR_IDEA_CARD'); await shot(page, 'i-card') })
      await attempt('i-multi', async () => {
        const text = process.env.TOUR_IDEA_CARD_2; if (!text) throw new Error('set TOUR_IDEA_CARD_2')
        await frameOf(page).getByText(text).first().click({ modifiers: ['Shift'] }); await page.waitForTimeout(3000); await shot(page, 'i-multi'); await page.keyboard.press('Escape')
      })
      await attempt('i-theme', async () => { await clickEnv(page, 'TOUR_THEME'); await shot(page, 'i-theme') })
      await attempt('i-world', async () => { await click(page, 'GREENLIGHT', 4000); await shot(page, 't-ideation-doc'); await clickEnv(page, 'TOUR_ROUTE'); await shot(page, 'i-world') })
    })
  }

  if (wants('deck')) {
    await listAndNew(page, 'deck', 't-deck-list', 'ls-deck')
    await attempt('d-deck', async () => {
      await openDoc(page, 'deck'); await shot(page, 'd-deck')
      await menus(page, 'deck', false)
      await attempt('d3-layout', async () => {
        await clickEnv(page, 'TOUR_SLIDE');
        const layout = frameOf(page).getByText('Layout').first(); await layout.scrollIntoViewIfNeeded(); await page.waitForTimeout(1200); await shot(page, 'd3-layout')
      })
      await attempt('d-again', async () => { await clickEnv(page, 'TOUR_SLIDE'); await click(page, 'Make this slide again…', 2500); await shot(page, 'd-again') })
      await attempt('d-ask', async () => { await click(page, /Back to the ask/, 5000); await shot(page, 'd-ask') })
    })
  }

  if (wants('prod')) {
    await listAndNew(page, 'prod', 't-prod-list')
    await attempt('p-canvas', async () => {
      await openDoc(page, 'prod'); await shot(page, 'p-canvas')
      await menus(page, 'prod', true)
      const doc = page.url().split('/production/d/')
      const room = `${doc[0]}/production/d/${doc[1].split('/')[0]}`
      await attempt('p-story', async () => { await page.goto(`${room}/storyboard`); await page.waitForTimeout(9000); await shot(page, 'p-story') })
      await attempt('p-make', async () => { await page.goto(`${room}/video/make`); await page.waitForTimeout(9000); await shot(page, 'p-make') })
      await attempt('p3-shot', async () => { await clickEnv(page, 'TOUR_SHOT'); await shot(page, 'p3-shot') })
      await attempt('p-edit', async () => { await page.goto(`${room}/video/edit`); await page.waitForTimeout(9000); await shot(page, 'p-edit'); await shot(page, 'p3-edit') })
    })
  }

  const left = Object.keys(STILLS).filter(id => !taken.includes(id))
  console.log(`tour stills: ${taken.length} taken in ${out}`)
  if (left.length) console.log(`tour stills not taken (${left.length}): ${left.join(', ')}`)
  if (missed.length) console.log(`why:\n  ${missed.join('\n  ')}`)
})
