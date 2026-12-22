// Build phases in the Set room (features/set-phases.clan; issue #559), and roofs off in Orbit (#558): festival v2 with
// two items given a phase in the inspector. The phase bar shows the site as it stands in a phase (the items not standing
// leave the view and dim in the list, the checks become that phase's), All puts everything back, and each write is one
// undo step. In Orbit, Roofs off hides the tents' roofs in the view only: nothing is written.
import type { Page } from '@playwright/test'
import { expect, test } from '../fixtures'

test.use({ launchOptions: { args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] } })

type Item = { phase_in?: string; phase_out?: string; pinned?: unknown }
type SetDoc = { items: Record<string, Item>; phases?: Record<string, { name: string; rank: string }>; cameras?: Record<string, { roof_off?: boolean }> }
const setOf = (page: Page, setId: string) => page.evaluate((s) => (window.__pt.doc.get() as unknown as { sets: Record<string, SetDoc> }).sets[s]!, setId)

async function room(page: Page) {
  await page.goto('/')
  await page.waitForFunction(() => !!window.__seed, null, { timeout: 30_000 })
  await page.evaluate(() => window.__seed.canvas())
  await page.waitForFunction(() => !!window.__canvas)
  await page.evaluate(() => window.__pt.ui.update((u: { configChoice: string }) => { u.configChoice = 'allon' }, 'e2e'))
  const { setId } = await page.evaluate(() => window.__seed.set({ open: true }))
  const r = page.locator('[data-set-room]')
  await expect(r.locator('[data-item="bar"]')).toBeVisible({ timeout: 20_000 })
  return { setId, r }
}

test('phases: set an item\'s phase, see the site in a phase, name the phases', async ({ page }) => {
  const { setId, r } = await room(page)
  const bar = r.locator('[data-set-phases]')
  // The defaults, All shown: nothing written yet.
  await expect(bar.getByRole('radio')).toHaveText([/^All/, /^Build/, /^Show/, /^Dismantle/])
  await expect(bar.getByRole('radio', { name: /^All/ })).toHaveAttribute('aria-checked', 'true')
  expect((await setOf(page, setId)).phases).toBeUndefined()

  // The bar goes in at the show; it is not pinned by that.
  await r.locator('[data-item="bar"]').click()
  await r.getByRole('combobox', { name: 'Goes in' }).selectOption('show')
  await expect.poll(async () => (await setOf(page, setId)).items.bar!.phase_in).toBe('show')
  expect((await setOf(page, setId)).items.bar!.pinned).toBeUndefined()

  // In Build the bar does not stand: dimmed in the list, and one fewer standing; in Show it does.
  await bar.getByRole('radio', { name: /^Build/ }).click()
  await expect(bar).toHaveAttribute('data-set-phases', 'build')
  await expect(r.locator('[data-item="bar"]')).toHaveAttribute('data-away', '')
  await expect(r.locator('[data-item="main"]')).not.toHaveAttribute('data-away', '')
  await expect(r.locator('.sr-checks')).toContainText(/in Build|All clear/)
  await bar.getByRole('radio', { name: /^Show/ }).click()
  await expect(r.locator('[data-item][data-away]')).toHaveCount(0)

  // Several at once, then one undo puts both back.
  await r.locator('[data-item="main"]').click()
  await r.locator('[data-item="bar"]').click({ modifiers: ['ControlOrMeta'] })
  await r.getByRole('combobox', { name: 'Comes out' }).selectOption('dismantle')
  await expect.poll(async () => { const s = await setOf(page, setId); return [s.items.main!.phase_out, s.items.bar!.phase_out] }).toEqual(['dismantle', 'dismantle'])
  await bar.getByRole('radio', { name: /^Dismantle/ }).click()
  await expect(r.locator('[data-item][data-away]')).toHaveCount(2)
  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(async () => (await setOf(page, setId)).items.main!.phase_out).toBeUndefined()
  await expect(r.locator('[data-item][data-away]')).toHaveCount(0)

  // Name the phases: the list is written when the person first changes it, and the bar follows.
  await bar.getByRole('button', { name: 'Edit the phases' }).click()
  const list = page.getByRole('dialog', { name: 'Build phases' })
  const name = list.getByRole('textbox', { name: 'Name of phase 1' })
  await name.fill('Week 1')
  await name.press('Enter')
  await expect.poll(async () => Object.values((await setOf(page, setId)).phases ?? {}).map((p) => p.name).sort()).toEqual(['Dismantle', 'Show', 'Week 1'])
  await list.getByRole('button', { name: '+ Phase' }).click()
  await expect(bar.getByRole('radio')).toHaveText([/^All/, /^Week 1/, /^Show/, /^Dismantle/, /^Phase 4/])
  await list.getByRole('button', { name: 'Done' }).click()
  await bar.getByRole('radio', { name: /^All/ }).click()
  await expect(bar).toHaveAttribute('data-set-phases', 'all')
})

test('Orbit: roofs off hides tent roofs in the view only', async ({ page }) => {
  const { setId, r } = await room(page)
  await r.getByRole('radio', { name: 'Orbit' }).click()
  const view = page.locator('canvas[data-set-viewport][data-mode="orbit"]')
  await expect(view).toHaveAttribute('data-frames', /\d+/, { timeout: 30_000 })
  const before = JSON.stringify(await setOf(page, setId))
  const roof = r.locator('[data-set-roof]')
  await expect(roof).toHaveText('Roofs on')
  await expect(view).toHaveAttribute('data-roofs', 'on')
  const tris = Number(await view.getAttribute('data-tris'))
  await roof.click()
  await expect(roof).toHaveText('Roofs off')
  await expect(roof).toHaveAttribute('aria-pressed', 'true')
  await expect(view).toHaveAttribute('data-roofs', 'off')
  // nothing is written: the set is as it was, and no camera says roofs off
  expect(JSON.stringify(await setOf(page, setId))).toBe(before)
  expect(tris).toBeGreaterThan(0)
  await roof.click()
  await expect(view).toHaveAttribute('data-roofs', 'on')
  // Plan has no such control
  await r.getByRole('radio', { name: 'Plan' }).click()
  await expect(r.locator('[data-set-roof]')).toHaveCount(0)
})
