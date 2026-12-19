// The Set node and its room (features/set-node.clan test plan), on the in-browser mock relay with flags.set on (the
// dev switch's "All flags on"): + Node › Set puts a card on the canvas; festival v2 (window.__seed.set) opens in the
// room; an item moved with the keys is pinned where it was put, and one undo puts back the place and the pin; Fix
// applies a check's fix through the engine's pin check; light and dark; reduced motion. With SHOTS=<dir> it saves the
// room at 1440 × 900 in light and dark.
import type { Page } from '@playwright/test'
import { expect, test } from '../fixtures'

declare global {
  interface Window {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    __canvas?: any
  }
}

type SetItem = { at?: [number, number]; pinned?: boolean | string[]; pitch?: number }
const setOf = (page: Page, id: string) => page.evaluate((sid) => (window.__pt.doc.get() as unknown as { sets?: Record<string, { items: Record<string, SetItem> }> }).sets?.[sid] ?? null, id)
const setCards = (page: Page) => page.evaluate(() => window.__canvas.elements().filter((e: { isDeleted?: boolean; customData?: { kind?: string } }) => !e.isDeleted && e.customData?.kind === 'set').length)

async function canvasWithSets(page: Page) {
  await page.goto('/')
  await page.waitForFunction(() => !!window.__seed, null, { timeout: 30_000 })
  await page.evaluate(() => window.__seed.canvas())
  await page.waitForFunction(() => !!window.__canvas)
  await page.evaluate(() => window.__pt.ui.update((u: { configChoice: string }) => { u.configChoice = 'allon' }, 'e2e'))
}

async function shots(page: Page, name: string) {
  const dir = process.env.SHOTS
  if (!dir) return
  await page.waitForTimeout(300)
  await page.screenshot({ path: `${dir}/${name}.png` })
}

test('+ Node › Set puts a Set card on the canvas', async ({ page }) => {
  await canvasWithSets(page)
  await page.getByRole('button', { name: '+ Node' }).click()
  await page.getByRole('menuitem', { name: /^Set/ }).click()
  await expect.poll(() => setCards(page)).toBe(1)
  await expect(page.locator('.setcard-box')).toHaveCount(1)
})

test('festival v2 in the room: move with the keys pins it; one undo puts back the place and the pin', async ({ page }) => {
  await canvasWithSets(page)
  const { setId } = await page.evaluate(() => window.__seed.set({ open: true }))
  const room = page.locator('[data-set-room]')
  await expect(room).toBeVisible()
  await expect(room.locator('[data-item="bar"]')).toBeVisible({ timeout: 20_000 })
  await shots(page, 'set-room-light')

  const was = (await setOf(page, setId))!.items.bar!
  await room.locator('[data-item="bar"]').click()
  await page.locator('[data-set-viewport]').focus()
  await page.keyboard.press('ArrowRight')
  await expect.poll(async () => (await setOf(page, setId))!.items.bar!.at).toEqual([was.at![0] + 0.5, was.at![1]])
  expect((await setOf(page, setId))!.items.bar!.pinned).toEqual(['at'])
  await expect(room.getByText('Pinned where you put it. Claude won’t move it.')).toBeVisible()
  await shots(page, 'set-room-moved')

  await page.keyboard.press('Control+z')
  await expect.poll(async () => (await setOf(page, setId))!.items.bar!.at).toEqual(was.at)
  expect((await setOf(page, setId))!.items.bar!.pinned ?? false).toBeFalsy()

  // Esc steps out: first the selection, then the room; a double-click on the card opens it again.
  await page.keyboard.press('Escape')
  await expect(room).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(room).toHaveCount(0)
  await shots(page, 'set-card')
  // The card draws over its canvas element and lets the pointer through to it (like the Art Director's).
  const box = (await page.locator('.setcard-box').boundingBox())!
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2)
  await expect(page.locator('[data-set-room]')).toBeVisible()
})

test('Fix applies a fire-lane fix through the engine’s pin check', async ({ page }) => {
  await canvasWithSets(page)
  const { setId } = await page.evaluate(() => window.__seed.set({ open: true }))
  const room = page.locator('[data-set-room]')
  const fix = room.getByRole('button', { name: /^Fix: Widened so the lane is 4 m/ }).first()
  await expect(fix).toBeVisible({ timeout: 20_000 })
  const before = (await setOf(page, setId))!.items.food!.pitch
  await fix.click()
  await expect.poll(async () => (await setOf(page, setId))!.items.food!.pitch).not.toBe(before)
})

test('the room in dark, and with reduced motion', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
  await canvasWithSets(page)
  await page.evaluate(() => window.__seed.set({ open: true }))
  const room = page.locator('[data-set-room]')
  await expect(room.locator('[data-item="main"]')).toBeVisible({ timeout: 20_000 })
  await shots(page, 'set-room-dark')
  // Reduced motion: Frame all cuts, it does not fly (nothing animates on the overlay).
  const animating = await room.evaluate((el) => el.getAnimations({ subtree: true }).filter((a) => a.playState === 'running').length)
  expect(animating).toBe(0)
})
