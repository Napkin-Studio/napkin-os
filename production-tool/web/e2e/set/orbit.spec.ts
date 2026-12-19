// The Set room's Orbit view (features/set-node.clan, Orbit): festival v2 in 3D on SwiftShader (WebGL in software, so
// it runs on a machine with no GPU). A click picks the item the plan and the Items list select; a drag with Move shows
// the move on the built set before anything is written, writes one step on release (pinned where it was put), and one
// undo puts back the place and the pin; Turn works the same way; the camera turns, zooms and frames the selection.
// With SHOTS=<dir> it saves the view mid-drag and after.
import type { Page } from '@playwright/test'
import { expect, test } from '../fixtures'

test.use({ launchOptions: { args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] } })

type SetItem = { at?: [number, number]; yaw?: number; pinned?: boolean | string[] }
const itemOf = (page: Page, setId: string, id: string) => page.evaluate(({ s, i }) => ((window.__pt.doc.get() as unknown as { sets?: Record<string, { items: Record<string, SetItem> }> }).sets?.[s]?.items[i] ?? null), { s: setId, i: id })

async function shots(page: Page, name: string) {
  const dir = process.env.SHOTS
  if (!dir) return
  await page.waitForTimeout(250)
  await page.screenshot({ path: `${dir}/${name}.png` })
}

async function orbitRoom(page: Page) {
  await page.goto('/')
  await page.waitForFunction(() => !!window.__seed, null, { timeout: 30_000 })
  await page.evaluate(() => window.__seed.canvas())
  await page.evaluate(() => window.__pt.ui.update((u: { configChoice: string }) => { u.configChoice = 'allon' }, 'e2e'))
  const { setId } = await page.evaluate(() => window.__seed.set({ open: true }))
  const room = page.locator('[data-set-room]')
  await expect(room.locator('[data-item="bar"]')).toBeVisible({ timeout: 20_000 })
  await room.getByRole('radio', { name: 'Orbit' }).click()
  const view = page.locator('canvas[data-set-viewport][data-mode="orbit"]')
  await expect(view).toHaveAttribute('data-frames', /\d+/, { timeout: 30_000 })
  return { setId, room, view }
}

/** The centre of the selection's outline (the overlay draws the selected item's box in 3D). */
async function outlineCentre(page: Page) {
  const b = (await page.locator('[data-set-outline]').boundingBox())!
  return [b.x + b.width / 2, b.y + b.height / 2] as const
}

const builds = (page: Page) => page.locator('canvas[data-mode="orbit"]').getAttribute('data-builds').then(Number)

test('Orbit: pick, move with a preview, one undo; turn; the camera', async ({ page }) => {
  const { setId, room } = await orbitRoom(page)
  await expect(room.locator('.sv-budget')).toContainText(/calls/)
  await shots(page, 'set-orbit')

  // Pick: where the bar's box is drawn, a click selects the bar (the same id the Items list selects).
  await room.locator('[data-item="bar"]').click()
  await expect(page.locator('[data-set-outline]')).toHaveCount(1)
  const [cx, cy] = await outlineCentre(page)
  await page.keyboard.press('Escape')
  await expect(room.locator('[data-item="bar"][aria-selected="true"]')).toHaveCount(0)
  await page.mouse.click(cx, cy)
  await expect(room.locator('[data-item="bar"][aria-selected="true"]')).toHaveCount(1)
  // F frames it: the bar fills the view
  await page.keyboard.press('f')
  await expect.poll(async () => (await page.locator('[data-set-outline]').boundingBox())!.width).toBeGreaterThan(200)
  await shots(page, 'set-orbit-framed')

  // Move (W): the drag poses the built bar (nothing written yet), release writes one step, pinned.
  const was = (await itemOf(page, setId, 'bar'))!
  const before = await builds(page)
  const [mx, my] = await outlineCentre(page)
  await page.mouse.move(mx, my)
  await page.mouse.down()
  await page.mouse.move(mx + 40, my + 5, { steps: 4 })
  await page.mouse.move(mx + 90, my + 10, { steps: 4 })
  await expect(room.locator('.sv-tag')).toContainText(/m/)
  expect((await itemOf(page, setId, 'bar'))!.at).toEqual(was.at)
  expect(await builds(page)).toBe(before)   // the preview did not rebuild the scene
  await shots(page, 'set-orbit-dragging')
  await page.mouse.up()
  await expect.poll(async () => (await itemOf(page, setId, 'bar'))!.at).not.toEqual(was.at)
  const moved = (await itemOf(page, setId, 'bar'))!
  expect(moved.pinned).toEqual(['at'])
  expect(moved.at![0]).toBeGreaterThan(was.at![0])
  // the 3D view follows the compile
  await expect.poll(() => builds(page)).toBeGreaterThan(before)
  await shots(page, 'set-orbit-moved')

  await page.keyboard.press('Control+z')
  await expect.poll(async () => (await itemOf(page, setId, 'bar'))!.at).toEqual(was.at)
  expect((await itemOf(page, setId, 'bar'))!.pinned ?? false).toBeFalsy()

  // Turn (E): a drag from the bar around its place turns it in 15° steps; one undo turns it back.
  await page.keyboard.press('e')
  const [tx, ty] = await outlineCentre(page)
  await page.mouse.move(tx, ty)
  await page.mouse.down()
  await page.mouse.move(tx + 80, ty - 20, { steps: 5 })
  await page.mouse.move(tx + 60, ty - 120, { steps: 5 })
  await page.mouse.up()
  await expect.poll(async () => (await itemOf(page, setId, 'bar'))!.yaw ?? 0).not.toBe(was.yaw ?? 0)
  expect((await itemOf(page, setId, 'bar'))!.pinned).toEqual(['yaw'])
  await page.keyboard.press('Control+z')
  await expect.poll(async () => (await itemOf(page, setId, 'bar'))!.yaw ?? 0).toBe(was.yaw ?? 0)

  // The camera: a middle drag turns around the site (a left drag on empty ground does too), the wheel zooms.
  const box = (await page.locator('canvas[data-mode="orbit"]').boundingBox())!
  const first = await outlineCentre(page)
  await page.mouse.move(box.x + box.width / 2, box.y + 12)
  await page.mouse.down({ button: 'middle' })
  await page.mouse.move(box.x + box.width / 2 + 160, box.y + 20, { steps: 6 })
  await page.mouse.up({ button: 'middle' })
  const turned = await outlineCentre(page)
  expect(Math.hypot(turned[0] - first[0], turned[1] - first[1])).toBeGreaterThan(10)
  await expect(room.locator('[data-item="bar"][aria-selected="true"]')).toHaveCount(1)   // turning the camera keeps the selection
  // the wheel zooms toward the pointer
  const w0 = (await page.locator('[data-set-outline]').boundingBox())!.width
  await page.mouse.move(...turned)
  await page.mouse.wheel(0, -400)
  await expect.poll(async () => (await page.locator('[data-set-outline]').boundingBox())!.width).toBeGreaterThan(w0 * 1.2)

  // Back to the plan: the plan view takes over the same set.
  await room.getByRole('radio', { name: 'Plan' }).click()
  await expect(page.locator('canvas[data-set-viewport][data-mode="plan"]')).toBeVisible()
})

test('Plan: a box selects what it holds; a Kit tile dragged onto the ground is placed there', async ({ page }) => {
  await page.goto('/')
  await page.waitForFunction(() => !!window.__seed, null, { timeout: 30_000 })
  await page.evaluate(() => window.__seed.canvas())
  await page.evaluate(() => window.__pt.ui.update((u: { configChoice: string }) => { u.configChoice = 'allon' }, 'e2e'))
  const { setId } = await page.evaluate(() => window.__seed.set({ open: true }))
  const room = page.locator('[data-set-room]')
  await expect(room.locator('[data-item="bar"]')).toBeVisible({ timeout: 20_000 })
  const view = page.locator('canvas[data-set-viewport][data-mode="plan"]')
  const box = (await view.boundingBox())!

  // Select tool (Q): a box over the whole view selects every item in it; Esc clears.
  await page.keyboard.press('q')
  await page.mouse.move(box.x + 4, box.y + 4)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 4 })
  await expect(page.locator('[data-set-band]')).toHaveCount(1)
  await page.mouse.move(box.x + box.width - 4, box.y + box.height - 4, { steps: 4 })
  await page.mouse.up()
  await expect(page.locator('[data-set-band]')).toHaveCount(0)
  await expect.poll(() => room.locator('[data-item][aria-selected="true"]').count()).toBeGreaterThan(10)
  await shots(page, 'set-plan-boxed')
  await page.keyboard.press('Escape')
  await expect(room.locator('[data-item][aria-selected="true"]')).toHaveCount(0)

  // Drag a stage from the Kit to a point on the plan: one new item where it was dropped (snapped to 0.5 m).
  const count = await page.evaluate((s) => Object.keys((window.__pt.doc.get() as unknown as { sets: Record<string, { items: object }> }).sets[s]!.items).length, setId)
  await room.getByRole('tab', { name: 'Kit' }).click()
  await room.locator('[data-kit="stage"]').dragTo(view, { targetPosition: { x: 60, y: 60 } })
  await expect.poll(() => page.evaluate((s) => Object.keys((window.__pt.doc.get() as unknown as { sets: Record<string, { items: object }> }).sets[s]!.items).length, setId)).toBe(count + 1)
  const added = await page.evaluate((s) => {
    const items = (window.__pt.doc.get() as unknown as { sets: Record<string, { items: Record<string, { kind: string; at?: [number, number] }> }> }).sets[s]!.items
    return Object.values(items).filter((i) => i.kind === 'stage').map((i) => i.at!)
  }, setId)
  // the new stage is far up and left of the site's middle (where the view's corner is), on the 0.5 m grid
  const corner = added.find((a) => a[0] < -60 && a[1] < -40)
  expect(corner).toBeTruthy()
  expect(corner!.every((v) => Number.isInteger(v * 2))).toBe(true)
  await page.keyboard.press('Control+z')
  await expect.poll(() => page.evaluate((s) => Object.keys((window.__pt.doc.get() as unknown as { sets: Record<string, { items: object }> }).sets[s]!.items).length, setId)).toBe(count)
})
