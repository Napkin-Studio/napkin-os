// Build from everything linked (features/producer-reads-all.clan), on the in-browser MockRelay: it reads a brief by the rules
// (each line one thing), so what is tested is the way through: one button, the list to correct, Build it, the stages
// kept as undo steps, the count that follows an edit. With SHOTS=<dir> it saves the empty room, the list and the hand-over.
import type { Page } from '@playwright/test'
import { expect, test } from '../fixtures'

type SetDoc = { items: Record<string, { label?: string }>; requirements?: Record<string, { what: string; count?: number }> }
const setOf = (page: Page, id: string) => page.evaluate((s) => (window.__pt.doc.get() as unknown as { sets: Record<string, SetDoc> }).sets[s]!, id)
const shot = async (page: Page, name: string) => { if (process.env.SHOTS) { await page.waitForTimeout(400); await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }) } }

test('one button reads what is linked, the list is corrected, and it builds in stages', async ({ page }) => {
  await page.goto('/')
  await page.waitForFunction(() => !!window.__seed, null, { timeout: 30_000 })
  await page.evaluate(() => window.__seed.canvas())
  await page.waitForFunction(() => !!(window as unknown as { __canvas?: unknown }).__canvas)
  await page.evaluate(() => window.__pt.ui.update((u: { configChoice: string }) => { u.configChoice = 'allon' }, 'e2e'))
  const { briefId } = await page.evaluate((d) => window.__seed.brief(d, 'Quay Market'), { project_name: 'Quay Market', mandatories: ['6 market kiosks', '2 lamp towers', 'Ticket hut'] })
  const { setId } = await page.evaluate((b) => window.__seed.set({ empty: true, open: true, briefId: b }), briefId)
  const room = page.locator('[data-set-room]')
  await expect(room.locator('.sv-empty [data-needs-estimate]')).toHaveText(/^About \$\d\.\d0 and \d+ minutes in all/, { timeout: 20_000 })
  await shot(page, 'needs-empty')
  await room.getByRole('button', { name: 'Build from everything linked' }).click()

  // The list, before anything is built.
  const card = room.locator('[data-needs-run="read"]')
  await expect(card).toBeVisible({ timeout: 30_000 })
  expect(Object.keys((await setOf(page, setId)).items)).toHaveLength(0)
  await card.getByRole('button', { name: 'See the list' }).click()
  const row = (what: string) => room.locator('[data-need]').filter({ hasText: what })
  await expect(row('market kiosks')).toHaveAttribute('data-status', 'missing')
  // Correct one: 4 kiosks, not 6.
  await row('market kiosks').getByRole('button').first().click()
  const n = row('market kiosks').getByLabel('How many')
  await n.fill('4')
  await n.press('Enter')
  await expect.poll(async () => Object.values((await setOf(page, setId)).requirements!).find((r) => r.what.includes('kiosks'))!.count).toBe(4)
  await shot(page, 'needs-list')

  await card.getByRole('button', { name: 'Build it' }).click()
  const done = room.locator('[data-needs-run="built"]')
  await expect(done).toBeVisible({ timeout: 45_000 })
  const items = Object.values((await setOf(page, setId)).items)
  expect(items.filter((i) => i.label?.includes('kiosks'))).toHaveLength(4)
  await expect(row('market kiosks')).toHaveAttribute('data-status', 'met')
  await shot(page, 'needs-built')

  // The mark follows the set: take one away and it is no longer met. One undo puts it back.
  await room.getByRole('tab', { name: 'Items' }).click()
  await room.locator('[data-item]').filter({ hasText: 'kiosks' }).first().click()
  await page.keyboard.press('Delete')
  await room.getByRole('tab', { name: 'Needs' }).click()
  await expect(row('market kiosks')).toHaveAttribute('data-status', 'partly')
  await expect(row('market kiosks')).toContainText('3 there, 4 needed')
  await page.keyboard.press('ControlOrMeta+z')
  await expect(row('market kiosks')).toHaveAttribute('data-status', 'met')
})
