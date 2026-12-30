// Water, outlines and hospitality in the Set room (features/set-kit-more.clan; issue #531), with real pointer events:
// the Kit places a pond, a moat, a sofa and a container; the moat's Ring switch rings the container; a path across it
// is said and "Fix: add a bridge" adds one; the Draw tool (K) clicks an area's corners and an L-shaped building's
// outline; Orbit's Site marks switch; Quantities name the new pieces. With SHOTS=<dir> it saves each step at 1440.
import type { Page } from '@playwright/test'
import { expect, test } from '../fixtures'

test.use({ launchOptions: { args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] } })

type Item = { kind: string; form?: string; loop?: boolean; points?: [number, number][]; zone?: { poly?: [number, number][] }; outline?: [number, number][]; label?: string }
const items = (page: Page) => page.evaluate(() => {
  const sets = (window.__pt.doc.get() as unknown as { sets?: Record<string, { items: Record<string, unknown> }> }).sets ?? {}
  return Object.values(sets)[0]?.items ?? {}
}) as Promise<Record<string, Item>>
const idOf = async (page: Page, pick: (it: Item) => boolean) => Object.entries(await items(page)).find(([, it]) => pick(it))?.[0]

async function shots(page: Page, name: string) {
  const dir = process.env.SHOTS
  if (!dir) return
  await page.waitForTimeout(300)
  await page.screenshot({ path: `${dir}/${name}.png` })
}

test('water, a moat with its bridge fix, drawn corners, hospitality and site marks', async ({ page }) => {
  await page.goto('/')
  await page.waitForFunction(() => !!window.__seed, null, { timeout: 30_000 })
  await page.evaluate(() => window.__seed.canvas())
  await page.waitForFunction(() => !!window.__canvas)
  await page.evaluate(() => window.__pt.ui.update((u: { configChoice: string }) => { u.configChoice = 'allon' }, 'e2e'))
  await page.evaluate(() => window.__seed.set({ empty: true, open: true }))
  const room = page.locator('[data-set-room]')
  const kit = async (key: string) => { await room.getByRole('tab', { name: 'Kit' }).click(); await room.locator(`[data-kit="${key}"]`).click() }

  // The Kit: Site has water and a moat, Hospitality its pieces.
  await room.getByRole('tab', { name: 'Kit' }).click()
  await expect(room.locator('[data-kit="water"]')).toBeVisible()
  await expect(room.locator('[data-kit="sofa"]')).toContainText('Lounge sofa')
  await shots(page, 'kit-more-kit')
  await kit('container')
  await kit('moat')
  await kit('sofa')
  await expect.poll(async () => Object.values(await items(page)).map((i) => i.kind).sort()).toEqual(['container', 'furniture', 'water'])

  // The moat's Ring switch: a ring channel round the container, said in its words.
  const moat = (await idOf(page, (i) => i.kind === 'water'))!
  await room.locator(`[data-item="${moat}"]`).click()
  await expect(room.getByRole('radio', { name: 'Channel' })).toHaveAttribute('aria-checked', 'true')
  await room.getByRole('switch', { name: 'Ring (a moat)' }).click()
  await expect.poll(async () => (await items(page))[moat]?.loop).toBe(true)
  await expect(room.getByText(/A ring channel round the /)).toBeVisible()
  await page.keyboard.press('f')
  await shots(page, 'kit-more-moat')

  // A path across the ring: two wet stretches, each with "Fix: add a bridge".
  await kit('path')
  const fixes = room.getByRole('button', { name: 'Fix: add a bridge' })
  await expect(fixes.first()).toBeVisible({ timeout: 20_000 })
  await page.keyboard.press('f')
  await shots(page, 'kit-more-crossing')
  await fixes.first().click()
  await expect.poll(async () => Object.values(await items(page)).filter((i) => i.kind === 'bridge').length).toBe(1)
  await shots(page, 'kit-more-bridge')
  await page.keyboard.press('Home')

  // Draw corners: K opens the menu; an area's four corners, closed on the first.
  const view = page.locator('canvas[data-set-viewport]')
  const box = (await view.boundingBox())!
  const at = (dx: number, dy: number) => [box.x + box.width / 2 + dx, box.y + box.height / 2 + dy] as const
  await room.locator('[data-item]').first().click()
  await page.keyboard.press('Escape')
  await page.keyboard.press('k')
  await room.getByRole('menuitem', { name: /An area/ }).click()
  await expect(room.locator('[data-set-drawhint]')).toContainText('Click each corner on the plan')
  for (const [dx, dy] of [[-260, -160], [-140, -160], [-140, -80], [-260, -80]] as const) { const [x, y] = at(dx, dy); await page.mouse.click(x, y) }
  await expect(room.locator('[data-set-drawhint]')).toContainText('4 corners')
  await shots(page, 'kit-more-drawing')
  { const [x, y] = at(-260, -160); await page.mouse.click(x, y) }
  await expect.poll(async () => Object.values(await items(page)).find((i) => i.kind === 'area')?.zone?.poly?.length).toBe(4)

  // A building outline: an L of six corners, closed with a double-click.
  await page.keyboard.press('Escape')
  await page.keyboard.press('k')
  await room.getByRole('menuitem', { name: /A building outline/ }).click()
  for (const [dx, dy] of [[140, 60], [300, 60], [300, 100], [220, 100], [220, 170]] as const) { const [x, y] = at(dx, dy); await page.mouse.click(x, y) }
  { const [x, y] = at(140, 170); await page.mouse.dblclick(x, y) }
  await expect.poll(async () => Object.values(await items(page)).find((i) => i.kind === 'existing')?.outline?.length).toBe(6)
  await expect(room.locator('[data-si-own="outline"]')).toContainText('6 corners')
  await shots(page, 'kit-more-outline')

  // Quantities name the new pieces; water is the ground as it is.
  await room.getByRole('tab', { name: 'Quantities' }).click()
  await expect(room.locator('[data-quantity="Lounge sofa"]')).toBeVisible()
  await expect(room.locator('[data-quantity="Container unit 20 ft"]')).toBeVisible()
  await expect(room.locator('[aria-label="The ground as it is"] [data-quantity^="Water"]').first()).toBeVisible()
  await shots(page, 'kit-more-quantities')

  // Orbit: the Site marks switch (shown in the room by default; off hides them in this view only).
  await room.getByRole('radio', { name: 'Orbit' }).click()
  const orbit = page.locator('canvas[data-set-viewport][data-mode="orbit"]')
  await expect(orbit).toHaveAttribute('data-frames', /\d+/, { timeout: 30_000 })
  await expect(orbit).toHaveAttribute('data-marks', 'on')
  await shots(page, 'kit-more-orbit')
  await room.getByRole('button', { name: 'Site marks' }).click()
  await expect(orbit).toHaveAttribute('data-marks', 'off')
  await shots(page, 'kit-more-orbit-marks-off')
})
