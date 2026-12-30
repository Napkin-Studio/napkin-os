// A size of an Art Director set (features/art-director.clan, slices B, C and E), on the in-browser mock relay: Make
// sizes plans each size first (the Booth shows "Plan for this size"), Edit in image editor opens the size's plate with
// its type and safe area drawn over it, › moves to the next size, a Fill applied makes v2 on that size only, Back lands
// on the screen on that size, which now says it was edited by hand. Redo with words goes to the planner only.
// With SHOTS=<dir> it saves the screen and the editor at 1280, 1440 and 1920.
import type { Page } from '@playwright/test'
import { expect, stroke, test } from '../fixtures'

declare global {
  interface Window {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    __canvas?: any
  }
}

async function drop(page: Page, x: number, y: number) {
  await page.evaluate(async ({ x, y }) => {
    const dt = new DataTransfer()
    const o = new OffscreenCanvas(800, 450)
    const g = o.getContext('2d')!
    const sky = g.createLinearGradient(0, 0, 800, 450)
    sky.addColorStop(0, '#d9c8a8'); sky.addColorStop(1, '#b99f78')
    g.fillStyle = sky; g.fillRect(0, 0, 800, 450)
    g.fillStyle = '#1f7a58'; g.fillRect(360, 150, 80, 200)
    dt.items.add(new File([await o.convertToBlob({ type: 'image/png' })], 'kv.png', { type: 'image/png' }))
    const t = document.elementFromPoint(x, y)!
    t.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: dt }))
    t.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: dt }))
  }, { x, y })
}

/** The canvas elements of a kind, in page pixels. */
const elsOf = (page: Page, kind: string) => page.evaluate((k) => window.__canvas.elements().filter((e: { isDeleted?: boolean; customData?: { kind?: string } }) => !e.isDeleted && e.customData?.kind === k)
  .map((e: { x: number; y: number; width: number; height: number }) => {
    const v = window.__canvas.view()
    const a = window.__canvas.sceneToViewport({ x: e.x, y: e.y }, v)
    const b = window.__canvas.sceneToViewport({ x: e.x + e.width, y: e.y + e.height }, v)
    return { x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y }
  }), kind)

type SizeRow = { id: string; status?: string; plan?: { words: string; notes?: string }; edited?: { frame: string }; plate?: string; asset?: string; rank: string }
const sizes = (page: Page) => page.evaluate(() => (Object.values(window.__pt.doc.get().sizes ?? {}) as SizeRow[]).sort((a, b) => (a.rank < b.rank ? -1 : 1)))
const sizeFrames = (page: Page, id: string) => page.evaluate((sid) => Object.values(window.__pt.doc.get().frames).filter((f) => (f as { size_id?: string }).size_id === sid)
  .map((f) => ({ version: (f as { version: number }).version, kind: (f as { kind: string }).kind })), id)

async function shots(page: Page, name: string) {
  const dir = process.env.SHOTS
  if (!dir) return
  for (const [w, h] of [[1280, 800], [1440, 900], [1920, 1080]]) {
    await page.setViewportSize({ width: w, height: h })
    await page.waitForTimeout(300)
    await page.screenshot({ path: `${dir}/${name}-${w}.png` })
  }
  await page.setViewportSize({ width: 1440, height: 900 })
}

test('a size planned, opened in the image editor, edited, and back on the screen as edited', async ({ page }) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/?mockDelay=150')
  await page.waitForFunction(() => !!window.__seed, null, { timeout: 30_000 })
  await page.evaluate(() => window.__seed.canvas())
  await page.waitForFunction(() => !!window.__canvas)
  await drop(page, 600, 420)
  await expect.poll(async () => (await elsOf(page, 'pic')).length, { timeout: 15_000 }).toBe(1)
  const [p] = await elsOf(page, 'pic')
  await page.mouse.click(p.x + p.w / 2, p.y + p.h / 2)
  await page.getByRole('button', { name: 'Art Director…' }).click()
  await page.getByRole('radio', { name: 'Social' }).click()
  await page.getByRole('button', { name: 'Next', exact: true }).click()
  await page.getByRole('button', { name: 'Nothing in particular: keep the middle' }).click()
  await page.getByRole('button', { name: /^Make \d+ sizes?$/ }).click()

  // Every size planned (the mock's rules plan), then made with its plate.
  await expect.poll(async () => {
    const s = await sizes(page)
    return s.length > 0 && s.every((z) => z.plan && z.status !== 'making' && z.plate)
  }, { timeout: 60_000 }).toBe(true)

  const [card] = await elsOf(page, 'format_set')
  await page.mouse.dblclick(card.x + card.w / 2, card.y + 20)
  const screen = page.getByRole('dialog', { name: 'Art Director' })
  await expect(screen).toBeVisible()
  await screen.getByRole('button', { name: /^Feed 1:1|^Meta feed image 1:1|1:1/ }).first().click().catch(() => undefined)
  await expect(screen.locator('.artdir-plan h4')).toHaveText('Plan for this size')
  await expect(screen.locator('.artdir-planwords')).not.toBeEmpty()
  await shots(page, 'artdir-screen')

  const before = await sizes(page)
  const pos = await screen.locator('.artdir-pos').textContent()
  const first = before[Number(/^(\d+)/.exec(pos ?? '1')?.[1] ?? 1) - 1]
  await screen.getByRole('button', { name: 'Edit in image editor' }).click()
  const editor = page.locator('.artdir-editor [data-image-editor]')
  await expect(editor).toBeVisible()
  await expect(editor.locator('[data-size-overlay]')).toBeVisible()
  await expect(editor.locator('.ie-meta')).toContainText('without type')
  await shots(page, 'artdir-editor')

  // › to the next size and back.
  const next = editor.locator('.ie-foot button', { hasText: '›' })
  if (await next.count()) {
    await next.click()
    await expect(editor.locator('.ie-foot button', { hasText: '‹' })).toBeVisible()
    await editor.locator('.ie-foot button', { hasText: '‹' }).click()
  }

  // A Fill on the plate, applied: v1 (as made) and v2 (the edit) on this size; the type laid again.
  await page.keyboard.press('b')
  await stroke(page, [0.4, 0.4], [0.6, 0.4], 16)
  await page.locator('.ie-actseg').getByRole('button', { name: 'Fill area', exact: true }).click()
  await page.locator('#ie-fill').fill('a red balloon')
  await page.locator('.ie-action').getByRole('button', { name: 'Fill', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Fill', exact: true }).click()
  await expect(page.locator('.ie-elist li', { hasText: 'Fill Mask 1' })).toContainText('ready', { timeout: 20_000 })
  await page.getByRole('button', { name: 'Apply as new version' }).click()
  await expect.poll(async () => (await sizes(page)).find((s) => s.id === first.id)?.edited?.frame, { timeout: 15_000 }).toBeTruthy()
  expect(await sizeFrames(page, first.id)).toEqual([{ version: 1, kind: 'mock' }, { version: 2, kind: 'edited' }])
  await expect.poll(async () => (await sizes(page)).find((s) => s.id === first.id)?.status, { timeout: 15_000 }).not.toBe('making')
  const after = await sizes(page)
  for (const s of before) if (s.id !== first.id) expect(after.find((x) => x.id === s.id)?.asset).toBe(s.asset)

  // Back: the screen, on that size, which says it was edited by hand.
  await editor.locator('.band-back, button', { hasText: 'Art Director' }).first().click()
  await expect(screen).toBeVisible()
  await expect(screen.locator('.artdir-made')).toContainText('edited by hand')

  // Redo with words: to the planner for this size only (the mock echoes the words in the plan).
  await screen.getByRole('textbox', { name: 'Tell it what to change on this size…' }).fill('the line at the top')
  // The Redo beside the words box (every size is a redraw now, so a look check may carry its own Redo above it).
  await screen.locator('.bsec', { has: page.getByRole('textbox', { name: 'Tell it what to change on this size…' }) })
    .getByRole('button', { name: 'Redo', exact: true }).first().click()
  const tray = page.getByRole('dialog').filter({ hasText: 'Redo with your words' })
  if (await tray.count()) await tray.getByRole('button', { name: /Send|Make|Redo/ }).last().click()
  await expect.poll(async () => (await sizes(page)).find((s) => s.id === first.id)?.plan?.notes, { timeout: 30_000 }).toBe('the line at the top')
  await expect(screen.locator('.artdir-asked')).toContainText('the line at the top')
})
