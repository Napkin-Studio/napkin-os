// Research on the new UI (features/research-new-ui.clan), on the real shell and the real server:
// the SDK's packed example document is uploaded and opened from its link. The report body as the
// mock draws it, the evidence map in the widened Booth beside it, a finding opened in the Booth
// with its trail and the way back, a count in the band opening its list, a gap put into Ask the
// research, and the same document at 390 px with the Booth as a bottom sheet. No model and no
// middleware call: nothing here presses Ask, Rewrite or Research again. The example is invented
// (EXAMPLE).

import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test, type Page } from '@playwright/test'

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)))
let example: Buffer
let work: string

test.beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), 'napkin-e2e-research-'))
  execFileSync('cargo', ['run', '-q', '-p', 'clan-sdk', '--example', 'make_campaign_research', '--', join(work, 'app.clan'), join(work, 'example.clan')], { cwd: root, stdio: 'ignore' })
  example = readFileSync(join(work, 'example.clan'))
})
test.afterAll(() => { if (work) rmSync(work, { recursive: true, force: true }) })

async function openExample(page: Page) {
  await page.goto('/')
  const { tenant } = await (await page.request.get('/api/session')).json() as { tenant: string }
  const r = await page.request.post(`/api/t/${tenant}/documents/upload`, { data: example, headers: { 'content-type': 'application/octet-stream' } })
  expect(r.status()).toBe(200)
  const { path } = await r.json() as { path: string }
  await page.goto(`/?open=${encodeURIComponent(path)}`)
  const app = page.frameLocator('iframe').first()
  await expect(app.locator('.rp-band')).toBeVisible({ timeout: 30_000 })
  return app
}

test('the report reads as the mock, the map widens the inspector beside it, a finding opens with its trail', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  const app = await openExample(page)

  // The band, the stat row and 00 the ask, with Read the ask again under it.
  await expect(app.locator('.rp-band h1')).toContainText('Lúnasa 0.0 launch')
  await expect(app.locator('.rp-stats')).toContainText('18 pins')
  await expect(app.locator('.rp-stats .rp-need')).toContainText('need')
  await expect(app.locator('#rp-ask .rs-h > span')).toHaveText('00 — The ask')
  await expect(app.locator('#rp-ask .rp-af')).toHaveCount(8)
  await expect(app.locator('#rp-ask [data-act="extract"]')).toHaveText('Read the ask again')
  // Lens × market sections are numbered from 01; what to confirm and what was not researched follow.
  await expect(app.locator('#rp-body .rp-sec .rs-h > span').first()).toHaveText(/^01 — Market structure/)
  for (const id of ['rp-confirm', 'rp-notr'])
    await expect(app.locator(`#${id}`)).toBeVisible()
  // Summary figures are the OS's fields; Everything recorded is still there.
  await expect(app.locator('.rep-sum clan-field').first()).toBeVisible()
  await expect(app.locator('details#records')).toHaveCount(1)

  // Lock is the Booth's one primary, under Your call; the OS bar has Continue in and no Lock.
  const pv = app.locator('#pv')
  await expect(pv.locator('.pv-box.call')).toBeVisible()
  await expect(pv.locator('button.pv-btn.primary.big')).toHaveText('Lock the report')
  await expect(page.getByRole('button', { name: /^Lock (the|and) / })).toHaveCount(0)
  await expect(page.getByRole('button', { name: /Continue in/ })).toBeVisible()

  // The evidence map widens the Booth; the report stays beside it.
  const before = (await app.locator('#insp').boundingBox())!.width
  await app.locator('[data-view="map"]').click()
  await expect(app.locator('#pv-msvg')).toBeVisible()
  expect(await app.locator('#pv-canvas [data-node]').count()).toBeGreaterThan(0)
  const after = (await app.locator('#insp').boundingBox())!.width
  expect(after).toBeGreaterThan(before)
  expect((await app.locator('#report').boundingBox())!.width).toBeGreaterThanOrEqual(340)

  // A finding sentence in the report opens the finding in the Booth, under "← Report"; a row in it
  // goes deeper, its crumb comes back out, and "← Report" returns to the report view.
  await app.locator('[data-view="report"]').click()
  await app.locator('#rp-body .rp-fs').first().click()
  const crumbs = pv.locator('.pv-crumb')
  await expect(crumbs.locator('.cur')).toHaveCount(1)
  await expect(crumbs.locator('[data-pv-pop]')).toHaveCount(1)
  await pv.locator('button.pv-row[data-pv]').first().click()
  await expect(crumbs.locator('[data-pv-pop]')).toHaveCount(2)
  await crumbs.locator('[data-pv-pop="1"]').click()
  await expect(crumbs.locator('[data-pv-pop]')).toHaveCount(1)
  await crumbs.locator('[data-pv-pop="0"]').click()
  await expect(pv.locator('.pv-hrow')).toContainText('Report')

  // A count in the band opens its list in the Booth: the gaps, each offering Research this.
  await app.locator('.rp-stats [data-act="stat-open"][data-g="gaps"]').click()
  await expect(crumbs.locator('.cur')).toContainText('Couldn’t find')
  // Research this puts the gap into the one Ask the research box, about its lens; nothing is sent.
  await pv.locator('[data-act="gap-ask"]').first().click()
  await expect(app.locator('#rqin-_new')).toHaveValue(/^Look again: /)
  await expect(app.locator('#rqlens-_new')).toHaveValue(/^[a-z_]+$/)
  await expect(app.locator('.rq-box')).toHaveCount(1)
})

test('at 390 px the report fits and the Booth is a bottom sheet', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const app = await openExample(page)
  const frame = page.frames().find(f => f.url().includes('/s/'))!
  expect(await frame.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
  const insp = app.locator('#insp')
  expect(await insp.evaluate(el => getComputedStyle(el).position)).toBe('fixed')
  await app.locator('#insp-grab').click()
  await expect(insp).toHaveClass(/\bopen\b/)
  await expect(app.locator('#pv button.pv-btn.primary.big')).toBeVisible()
})

// UAT round 4 (features/research-narrow-overlap.clan): between the 900 px bottom sheet and a wide
// window, the report and the inspector sit side by side and never overlap, even when the report
// holds an unbroken word (a source's file name, a link) wider than its column. Before, such a word
// widened the report's grid track, and the band, the stat line and the ask ran under the panel.
for (const width of [1200, 1050]) {
  test(`at ${width} px the inspector never covers the report`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 })
    const app = await openExample(page)
    await app.locator('#rp-body .rp-fs').first().evaluate(el => el.append(' (source: Oatly_IE_UK_oat_drink_category_size_2024_2025_share_by_brand_final_v2.xlsx)'))
    const apart = async () => {
      const insp = (await app.locator('#insp').boundingBox())!
      for (const sel of ['#report', '.rp-band', '.rp-stats', '#rp-ask', '#rp-body .rp-fs >> nth=0']) {
        const b = (await app.locator(sel).boundingBox())!
        expect(b.x + b.width, `${sel} ends before the inspector`).toBeLessThanOrEqual(insp.x + 0.5)
      }
    }
    await apart()
    // The evidence map widens the inspector; the report still stands beside it.
    await app.locator('[data-view="map"]').click()
    await expect(app.locator('#pv-msvg')).toBeVisible()
    await apart()
  })
}
