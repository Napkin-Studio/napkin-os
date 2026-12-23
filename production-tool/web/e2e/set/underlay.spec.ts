// The drawing under a Set's plan (features/set-underlay.clan; issues #550, #551), on the in-browser mock relay: a
// picture linked into the set is put under the plan from the Refs tab, its scale is set with two clicks on a known
// length, it is dragged into place and locked, turned from the keyboard, and one undo takes a step back. It is saved
// with the set (a reload keeps it). It is drawn in Plan only, never in Orbit; and the Producer's ask carries it as the
// site map with where it lies on the ground (sitePlan), while the plan that goes has no drawing in it.
// With SHOTS=<dir> it saves the room with the drawing under the plan.
import type { Page } from '@playwright/test'
import { expect, test } from '../fixtures'

declare global {
  interface Window {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    __canvas?: any
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    __setView?: any
  }
}

type Underlay = { ref: string; px: [number, number]; m_per_px: number; at: [number, number]; yaw?: number; locked?: boolean; hidden?: boolean; cal?: { m: number } }
const underlayOf = (page: Page, id: string) => page.evaluate((sid) => ((window.__pt.doc.get() as unknown as { sets?: Record<string, { site: { underlay?: Underlay } }> }).sets?.[sid]?.site.underlay) ?? null, id)

async function canvasWithSets(page: Page) {
  await page.goto('/')
  await page.waitForFunction(() => !!window.__seed, null, { timeout: 30_000 })
  await page.evaluate(() => window.__seed.canvas())
  await page.waitForFunction(() => !!window.__canvas)
  await page.evaluate(() => window.__pt.ui.update((u: { configChoice: string }) => { u.configChoice = 'allon' }, 'e2e'))
}

/** Drop a "site plan" on the canvas: 800 × 450, with a green hall a fifth of its width long (x 320..480) at y 120..210. */
async function drop(page: Page, x: number, y: number) {
  await page.evaluate(async ({ x, y }) => {
    const dt = new DataTransfer()
    const o = new OffscreenCanvas(800, 450)
    const g = o.getContext('2d')!
    g.fillStyle = '#d9c8a8'; g.fillRect(0, 0, 800, 450)
    g.fillStyle = '#1f7a58'; g.fillRect(320, 120, 160, 90)
    dt.items.add(new File([await o.convertToBlob({ type: 'image/png' })], 'site-map.png', { type: 'image/png' }))
    const t = document.elementFromPoint(x, y)!
    t.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: dt }))
    t.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: dt }))
  }, { x, y })
}

const centreOf = (page: Page, kind: string) => page.evaluate((k) => {
  const e = window.__canvas.elements().find((x: { isDeleted?: boolean; customData?: { kind?: string } }) => !x.isDeleted && x.customData?.kind === k)
  const p = window.__canvas.sceneToViewport({ x: e.x + e.width / 2, y: e.y + e.height / 2 }, window.__canvas.view())
  const host = document.querySelector('[data-own-canvas]')!.getBoundingClientRect()
  return [host.x + p.x, host.y + p.y] as [number, number]
}, kind)

/** A ground point of the set, on the page. */
const onPage = (page: Page, x: number, z: number) => page.evaluate(({ x, z }) => {
  const r = document.querySelector('[data-set-viewport]')!.getBoundingClientRect()
  const p = window.__setView.screen(x, z)
  return [r.left + p.x, r.top + p.y] as [number, number]
}, { x, z })

test('a linked picture goes under the plan, is set to scale with two clicks, moved, locked, kept over a reload, and never leaves the Plan view', async ({ page }) => {
  await canvasWithSets(page)
  const { setId } = await page.evaluate(() => window.__seed.set({ empty: true }))
  await drop(page, 250, 450)
  await expect.poll(() => page.evaluate(() => window.__canvas.elements().filter((e: { isDeleted?: boolean; customData?: { kind?: string } }) => !e.isDeleted && e.customData?.kind === 'pic').length)).toBe(1)
  await page.keyboard.press('l')
  await page.mouse.click(...await centreOf(page, 'pic'))
  await page.mouse.click(...await centreOf(page, 'set'))
  await expect(page.locator('.setcard-io')).toHaveText(/1 ref in/)
  await page.locator('.setcard-open').click()
  const room = page.locator('[data-set-room]')
  const view = room.locator('.sv')

  // One prop in the middle, so the set is not empty (the empty site's prompt sits over the middle of the view).
  await room.getByRole('tab', { name: 'Kit' }).click()
  await room.locator('[data-kit="prop"]').click()
  await expect(room.locator('[data-item="prop_1"]')).toBeVisible()

  // ── put it under the plan ──
  await room.getByRole('tab', { name: 'Refs' }).click()
  await expect(view).not.toHaveAttribute('data-set-underlay', /.+/)
  await room.getByRole('button', { name: /^Put .+ under the plan$/ }).click()
  // (the seed's empty set is 300 × 220 m; the canvas keeps the dropped picture at 910 × 512)
  await expect.poll(async () => (await underlayOf(page, setId))?.px).toEqual([910, 512])
  const put = (await underlayOf(page, setId))!
  expect(put.m_per_px).toBeCloseTo(300 / 910, 5)                                          // fitted to the site's width
  expect(put.at).toEqual([0, 0])
  await expect(view).toHaveAttribute('data-set-underlay', put.ref)                        // drawn, in Plan
  const panel = room.locator('[data-set-underlay-panel]')
  await expect(panel.locator('[data-set-underlay-scale]')).toHaveText(/Not to scale yet/)
  await expect(panel.locator('[data-set-underlay-size]')).toHaveText('300 × 168.8 m')
  await expect(room.locator('[data-ref]').getByText('Under the plan')).toBeVisible()

  // ── set the scale: the hall is a fifth of the drawing's width (182 px) and 91 m in real life: 0.5 m a pixel ──
  const [W, H] = put.px, m0 = put.m_per_px
  const a: [number, number] = [(0.4 - 0.5) * W * m0, (165 / 450 - 0.5) * H * m0], b: [number, number] = [(0.6 - 0.5) * W * m0, a[1]]
  await panel.getByRole('button', { name: 'Set the scale' }).click()
  const steps = room.locator('[data-set-scale]')
  await expect(steps).toHaveText(/Click one end of a length you know/)
  await page.mouse.click(...await onPage(page, a[0], a[1]))
  await expect(steps).toHaveText(/Now click the other end/)
  await page.mouse.click(...await onPage(page, b[0], b[1]))
  await expect(room.locator('[data-set-calpoint]')).toHaveCount(2)
  await steps.getByLabel('How long is that in real life?').fill('91')
  await page.keyboard.press('Enter')
  await expect.poll(async () => (await underlayOf(page, setId))?.m_per_px).toBeCloseTo(0.5, 2)
  const scaled = (await underlayOf(page, setId))!
  expect(scaled.cal?.m).toBe(91)
  // the first point clicked stayed where it was: the drawing grew around it
  expect(Math.abs(scaled.at[0] - (a[0] + 0.1 * W * 0.5))).toBeLessThan(1)
  expect(Math.abs(scaled.at[1] - (a[1] + (0.5 - 165 / 450) * H * 0.5))).toBeLessThan(1)
  await expect(panel.locator('[data-set-underlay-scale]')).toHaveText('To scale: set from a length of 91 m.')
  await expect(panel.locator('[data-set-underlay-size]')).toHaveText(/^45\d(\.\d)? × 25\d(\.\d)? m$/)
  await expect(steps).toHaveCount(0)

  // one undo takes the scale back; redo sets it again
  await page.locator('[data-set-viewport]').focus()
  await page.keyboard.press('Control+z')
  await expect.poll(async () => (await underlayOf(page, setId))?.m_per_px).toBe(put.m_per_px)
  await page.keyboard.press('Control+Shift+z')
  await expect.poll(async () => (await underlayOf(page, setId))?.m_per_px).toBeCloseTo(0.5, 2)

  // ── move it: a drag on the drawing (not on an item) moves it; locked, a drag does not ──
  const drag = async () => {
    const [x, y] = await onPage(page, -30, 20)
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 20, y + 10, { steps: 4 })
    await page.mouse.move(x + 60, y + 30, { steps: 4 })
    await page.mouse.up()
  }
  await drag()
  await expect.poll(async () => (await underlayOf(page, setId))!.at[0]).toBeGreaterThan(scaled.at[0] + 1)
  const moved = (await underlayOf(page, setId))!
  expect(moved.at[1]).toBeGreaterThan(scaled.at[1])
  expect(moved.m_per_px).toBe(scaled.m_per_px)
  await panel.getByRole('switch', { name: 'Lock the drawing in place' }).click()
  await expect.poll(async () => (await underlayOf(page, setId))!.locked).toBe(true)
  await drag()
  await page.waitForTimeout(300)
  expect((await underlayOf(page, setId))!.at).toEqual(moved.at)

  // ── turn it from the keyboard ──
  const turn = panel.getByRole('textbox', { name: 'Turn the drawing' })
  await turn.fill('90')
  await turn.press('Enter')
  await expect.poll(async () => (await underlayOf(page, setId))!.yaw).toBe(90)
  await turn.fill('0')
  await turn.press('Enter')
  await expect.poll(async () => (await underlayOf(page, setId))!.yaw).toBe(0)
  if (process.env.SHOTS) { await page.waitForTimeout(300); await page.screenshot({ path: `${process.env.SHOTS}/set-underlay.png` }) }

  // ── Plan only: Orbit never draws it ──
  const orbit = room.getByRole('radio', { name: 'Orbit' })
  if (await orbit.getAttribute('aria-disabled') !== 'true') {
    await orbit.click()
    await expect(room.locator('[data-set-viewport][data-mode="orbit"]')).toBeVisible()
    await expect(view).not.toHaveAttribute('data-set-underlay', /.+/)
    await room.getByRole('radio', { name: 'Plan' }).click()
    await expect(view).toHaveAttribute('data-set-underlay', put.ref)
  }

  // ── saved with the set: a reload keeps it ──
  const before = (await underlayOf(page, setId))!
  await page.evaluate(() => window.__pt.doc.flush?.())
  await page.reload()
  await page.waitForFunction(() => !!window.__seed && !!window.__canvas && !!window.__pt?.doc, null, { timeout: 30_000 })
  await page.evaluate(() => window.__pt.ui.update((u: { configChoice: string }) => { u.configChoice = 'allon' }, 'e2e'))
  await expect.poll(() => underlayOf(page, setId), { timeout: 20_000 }).toEqual(before)
  await page.locator('.setcard-open').click()
  await expect(room).toBeVisible()
  await expect(view).toHaveAttribute('data-set-underlay', before.ref, { timeout: 20_000 })
  await room.getByRole('tab', { name: 'Refs' }).click()
  await expect(panel.locator('[data-set-underlay-scale]')).toHaveText('To scale: set from a length of 91 m.')
  await expect(panel.getByRole('switch', { name: 'Lock the drawing in place' })).toHaveAttribute('aria-checked', 'true')

  // ── what is sent: the Producer gets the picture as the site map with where it lies; the plan has no drawing ──
  const ask = room.locator('[data-set-ask]')
  await ask.getByRole('button', { name: 'What the Set agent will send' }).click()
  const list = page.getByRole('dialog', { name: 'What the Set agent will send' })
  await expect(list.getByText(/is the drawing under the plan: it goes as the site plan, with its scale, place and turn/)).toBeVisible()
  await page.keyboard.press('Escape')
  await ask.getByRole('textbox', { name: 'Tell the Producer what to change…' }).fill('Lay the site out from the drawing')
  await ask.getByRole('button', { name: 'Ask' }).click()
  type Sent = { plan: { site: Record<string, unknown> }; refs?: { role: string; sitePlan?: { mPerPx: number; px: number[]; at: number[]; yaw: number; calibrated: boolean } }[] }
  const sent = async () => page.evaluate(() => Object.values((window.__pt.ui.get() as unknown as { jobs: Record<string, { request?: { op: string; input: { setPlan?: unknown } } }> }).jobs)
    .map((j) => j.request).filter((r) => r?.op === 'set_plan').map((r) => r!.input.setPlan)) as Promise<Sent[]>
  await expect.poll(async () => (await sent()).length, { timeout: 30_000 }).toBeGreaterThan(0)
  const first = (await sent())[0]!
  expect(first.refs).toHaveLength(1)
  expect(first.refs![0]!.role).toBe('site_map')
  expect(first.refs![0]!.sitePlan).toEqual({ mPerPx: before.m_per_px, px: [910, 512], at: before.at, yaw: 0, calibrated: true })
  for (const s of await sent()) expect(Object.keys(s.plan.site).sort()).toEqual(['d', 'use', 'w'])

  // ── Remove takes it out; the picture stays linked ──
  await panel.getByRole('button', { name: 'Remove the drawing' }).click()
  await expect.poll(() => underlayOf(page, setId)).toBeNull()
  await expect(view).not.toHaveAttribute('data-set-underlay', /.+/)
  await expect(room.locator('[data-ref]')).toHaveCount(1)
})
