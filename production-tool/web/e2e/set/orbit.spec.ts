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
  await page.waitForFunction(() => !!window.__canvas)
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
  // A drag that starts on it while it is not selected turns the view: the bar stays, unpinned (#534). Drag back after.
  const still = await itemOf(page, setId, 'bar')
  const frames = Number(await page.locator('canvas[data-mode="orbit"]').getAttribute('data-frames'))
  for (const [from, to] of [[0, 90], [90, 0]] as const) {
    await page.mouse.move(cx + from, cy)
    await page.mouse.down()
    await page.mouse.move(cx + to, cy, { steps: 6 })
    await page.mouse.up()
  }
  await expect.poll(async () => Number(await page.locator('canvas[data-mode="orbit"]').getAttribute('data-frames'))).toBeGreaterThan(frames)
  expect(await itemOf(page, setId, 'bar')).toEqual(still)
  await expect(room.locator('[data-item][aria-selected="true"]')).toHaveCount(0)
  await page.mouse.click(cx, cy)
  await expect(room.locator('[data-item="bar"][aria-selected="true"]')).toHaveCount(1)
  // F frames it: the bar fills the view
  await page.keyboard.press('f')
  await expect.poll(async () => (await page.locator('[data-set-outline]').boundingBox())!.width).toBeGreaterThan(200)
  await shots(page, 'set-orbit-framed')

  // Move (G): the drag poses the built bar (nothing written yet), release writes one step, pinned.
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

test('W A S D move the view and never an item, in Plan and Orbit; G and R pick Move and Size', async ({ page }) => {
  test.setTimeout(150_000)   // 3 frames a second on SwiftShader
  const { setId, room } = await orbitRoom(page)
  const items = () => page.evaluate((s) => JSON.stringify((window.__pt.doc.get() as unknown as { sets: Record<string, { items: object }> }).sets[s]!.items), setId)
  const was = await items()
  await room.locator('[data-item="bar"]').click()
  const walk = async (key: string, ms = 400) => {
    const a = (await page.locator('.sv-label.on').boundingBox())!
    await page.keyboard.down(key)
    await page.waitForTimeout(ms)
    await page.keyboard.up(key)
    const b = (await page.locator('.sv-label.on').boundingBox())!
    return [b.x - a.x, b.y - a.y] as const
  }
  for (const mode of ['Orbit', 'Plan']) {
    await room.getByRole('radio', { name: mode }).click()
    await page.keyboard.press('Home')
    await page.waitForTimeout(500)
    // the view goes right, so what is in it goes left; back sends it up the screen, forward brings it down
    expect((await walk('d'))[0], `${mode} D`).toBeLessThan(-20)
    expect((await walk('a'))[0], `${mode} A`).toBeGreaterThan(20)
    expect((await walk('s'))[1], `${mode} S`).toBeLessThan(-10)
    expect((await walk('w'))[1], `${mode} W`).toBeGreaterThan(10)
    await room.getByRole('button', { name: 'Keys and mouse' }).click()
    await expect(room.getByRole('note')).toContainText(mode === 'Orbit' ? 'WASD to move around' : 'WASD to slide the view')
    await shots(page, `set-walk-${mode.toLowerCase()}`)
    await room.getByRole('button', { name: 'Keys and mouse' }).click()
  }
  expect(await items()).toBe(was)

  // the tools: G and R; W and S leave the tool as it is
  const on = (name: string) => expect(room.getByRole('button', { name, exact: true })).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('e')
  for (const k of ['w', 's']) { await page.keyboard.press(k); await on('Turn (E)') }
  await page.keyboard.press('g')
  await on('Move (G)')
  await page.keyboard.press('r')
  await on('Size (R)')

  // Ctrl+D still duplicates
  await page.keyboard.press('Control+d')
  await expect.poll(async () => Object.keys(JSON.parse(await items())).length).toBe(Object.keys(JSON.parse(was)).length + 1)
})

test('Plan: a box selects what it holds; a Kit tile dragged onto the ground is placed there', async ({ page }) => {
  await page.goto('/')
  await page.waitForFunction(() => !!window.__seed, null, { timeout: 30_000 })
  await page.evaluate(() => window.__seed.canvas())
  await page.waitForFunction(() => !!window.__canvas)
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

// The room's Orbit shows what the engine's own harness shows (the finished set: ground, stages, art, crowd), not the
// Layout boxes. From one camera at the same canvas size, the harness (set-engine/harness, festival v2, mode full,
// t 10, hype 0.6) draws 35 calls and 280,564 triangles on SwiftShader; the room must be within a quarter of that.
// To measure again: render festival v2 through harness/serve.mjs with this camera at 796 × 592 (SET.S.render).
const SAME_CAM = { pos: [-140, 90, 170], look: [0, 0, 0], fov: 45 }
const HARNESS = { calls: 35, tris: 280_564 }

test('Orbit draws the finished set as the engine’s harness does: same camera, same cost, ground and crowd', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const { view } = await orbitRoom(page)
  const size = await view.evaluate((c: HTMLCanvasElement) => [c.clientWidth, c.clientHeight])
  const n = Number(await view.getAttribute('data-frames'))
  await page.evaluate((cam) => (window as unknown as { __setView: { look(c: unknown): void } }).__setView.look(cam), SAME_CAM)
  await expect.poll(async () => Number(await view.getAttribute('data-frames'))).toBeGreaterThan(n)
  const calls = Number(await view.getAttribute('data-calls')), tris = Number(await view.getAttribute('data-tris'))
  test.info().annotations.push({ type: 'orbit', description: `${size.join('×')}: ${calls} calls, ${tris} tris (harness 796×592: ${HARNESS.calls}, ${HARNESS.tris})` })
  expect(Math.abs(tris - HARNESS.tris) / HARNESS.tris).toBeLessThan(0.25)
  expect(Math.abs(calls - HARNESS.calls) / HARNESS.calls).toBeLessThan(0.25)
  // the chip reads the renderer after each frame
  await expect(page.locator('.sv-budget')).toContainText(`${calls}/300 calls`)
  // pixels: green ground, and a crowd and signs in strong colours (the Layout boxes are tan and grey)
  const px = await view.evaluate((c: HTMLCanvasElement) => {
    const o = document.createElement('canvas'); o.width = c.width; o.height = c.height
    const g = o.getContext('2d')!; g.drawImage(c, 0, 0)
    const d = g.getImageData(0, 0, o.width, o.height).data
    // green: the ground; bright: saturated pixels that are not green (the crowd's clothes, the red signs and LED art)
    let green = 0, bright = 0, n = 0
    for (let i = 0; i < d.length; i += 4 * 3) {
      const r = d[i]!, gg = d[i + 1]!, b = d[i + 2]!; n++
      if (gg > r && gg > b && gg - b > 20) green++
      else if (Math.max(r, gg, b) - Math.min(r, gg, b) > 90) bright++
    }
    return { green: green / n, bright: bright / n }
  })
  await shots(page, 'orbit-after')
  expect(px.green).toBeGreaterThan(0.2)
  expect(px.bright).toBeGreaterThan(0.02)
})
