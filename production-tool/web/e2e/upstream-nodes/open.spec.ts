// A node from another tool opens its own document (features/pt-upstream-node-open.clan; Shrey 2026-12-11: "check when I click go
// to brief/research/ideation on the node, it actually works"). The card's "Open in … ↗" sits on the node layer, which lets the
// canvas have every pointer event it does not claim: a real click on the link went to the canvas (it selected the node and
// its Booth showed the brief) and no tab opened. With real pointer events: the click opens the document's page in a new tab.
import type { Page } from '@playwright/test'
import { expect, test } from '../fixtures'

const BRIEF = { project_name: 'Weekend by Rail', single_minded_proposition: 'The weekend starts when you sit down.', tone_and_world: ['Warm, wry'] }
const RESEARCH = { campaign: { name: { value: 'Lune launch' } }, report: { headline: { text: 'Lune lands well in Ireland.' } } }

async function openCanvas(page: Page) {
  await page.goto('/')
  await page.waitForFunction(() => !!window.__seed, null, { timeout: 30_000 })
  await page.evaluate(() => window.__seed.canvas())
  await page.waitForFunction(() => !!(window as unknown as { __canvasEnv?: unknown }).__canvasEnv)
}

/** Click the link where it is drawn, as a person does (page.mouse, no locator click), and say which page opened. */
async function clickOpen(page: Page, link: string): Promise<string | null> {
  const a = page.locator(link).first()
  await expect(a).toBeVisible()
  const box = (await a.boundingBox())!
  const opened = page.context().waitForEvent('page', { timeout: 5_000 }).catch(() => null)
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  const tab = await opened
  return tab ? tab.url() : null
}

test.describe('Open in … on an upstream node’s card', () => {
  test('a Brief node opens its brief in a new tab', async ({ page }) => {
    await openCanvas(page)
    await page.evaluate((d) => window.__seed.brief(d, 'Weekend by Rail'), BRIEF)
    expect(await clickOpen(page, '[data-node="brief"] a.bn-link')).toMatch(/\/\?open=doc-seed$/)
  })

  test('a Research node opens its research in a new tab', async ({ page }) => {
    await openCanvas(page)
    await page.evaluate((d) => window.__seed.brief(d, 'Lune launch'), RESEARCH)
    expect(await clickOpen(page, '[data-node="brief"] a.rs-link')).toMatch(/\/\?open=doc-seed$/)
  })

  test('an Ideation node opens its board in a new tab', async ({ page }) => {
    await openCanvas(page)
    await page.evaluate(() => window.__seed.route())
    expect(await clickOpen(page, '[data-node="brief"] a.tn-link')).toMatch(/\/\?open=doc-seed-board$/)
  })
})
