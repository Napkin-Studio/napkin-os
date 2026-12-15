// Relaid sizes in the Art Director (features/delayering.clan, phase 2c), on the in-browser MockRelay (the probe's split B,
// six layers, named by the mock's read; the mock planner's rules relayout; the mock composes a relaid size with the shared
// compositor): make a 4:1 billboard and a 9:16 story from a poster, split the master in the set view, Update sizes plans
// each again from its layers (relayout), and the 4:1 and the 9:16 both show the carton and the headline unchanged (their
// own pixels, fitted whole). Then the Layers toggle: drag the carton on the 4:1 (Size.placed by person), tick a layer off
// for every size, Update sizes keeps the drag, and Reset to plan takes it back. Nothing is paid.
// With SHOTS=<dir> it saves the set view and the size view with Layers on at 1280, 1440 and 1920.
import type { Page } from '@playwright/test'
import { expect, test } from '../fixtures'

type Placed = { stack_id: string; layers: Record<string, { box?: { x: number; y: number; w: number; h: number }; hidden?: boolean; by: string }>; background?: string }
type SizeRow = { id: string; method: string; status?: string; asset?: string; rank: string; format: { format_id: string }; delivery: { width: number; height: number }; placed?: Placed }
type LayerRow = { id: string; name: string; kind: string; box: { x: number; y: number; w: number; h: number }; stack_id: string; visible: boolean }

const sizes = (page: Page) => page.evaluate(() => (Object.values(window.__pt.doc.get().sizes ?? {}) as SizeRow[]).sort((a, b) => (a.rank < b.rank ? -1 : 1)))
const master = (page: Page) => page.evaluate(() => {
  const d = window.__pt.doc.get()
  const set = Object.values(d.format_sets)[0] as { id: string; master: { stack_id?: string } }
  const layers = Object.values(d.stack_layers ?? {}) as LayerRow[]
  return { set: set.id, stack: set.master.stack_id, layers: layers.filter((l) => l.stack_id === set.master.stack_id) }
})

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

/** The colour of the size's picture on the stage at (fx, fy) of it, as drawn. */
const pixel = (page: Page, fx: number, fy: number) => page.evaluate(async ({ fx, fy }) => {
  const img = document.querySelector('.artdir-pic img.cb-made') as HTMLImageElement
  await img.decode()
  const c = new OffscreenCanvas(img.naturalWidth, img.naturalHeight)
  const g = c.getContext('2d')!
  g.drawImage(img, 0, 0)
  const d = g.getImageData(Math.floor(fx * img.naturalWidth), Math.floor(fy * img.naturalHeight), 1, 1).data
  return [d[0], d[1], d[2]]
}, { fx, fy })

/** Where the rule puts a layer on a size (the master fitted whole and centred): 0-1 of the size. */
function ruleFrac(l: LayerRow, size: SizeRow, sw = 1080, sh = 1350) {
  const W = size.delivery.width, H = size.delivery.height
  const k = Math.min(W / sw, H / sh)
  const ox = (W - sw * k) / 2, oy = (H - sh * k) / 2
  return { x: (ox + l.box.x * k) / W, y: (oy + l.box.y * k) / H, w: (l.box.w * k) / W, h: (l.box.h * k) / H }
}

// The mock's layer colours (relay/mockRender.ts renderLayer): the product hsl(20 55% 45%), the lettering hsl(220 55% 45%).
const PRODUCT = [178, 95, 52]
const TEXT = [52, 87, 178]
const near = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]!) <= 12)

/** A poster on the canvas, Make all sizes with the 96-sheet (4:1) and the Reels story (9:16) ticked. `splitFirst`: Make's
 *  "Split the master into layers first" (on by default with flags.layers; UAT 2026-12-07, finding 3). */
async function makeTwo(page: Page, splitFirst: boolean) {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/?mockDelay=150')
  await page.waitForFunction(() => !!window.__seed, null, { timeout: 30_000 })
  await page.evaluate(() => window.__seed.canvas())
  await page.waitForFunction(() => !!window.__canvas)
  // The master's layers are behind flags.layers: the dev switch's "All flags on".
  await page.evaluate(() => window.__pt.ui.update((u: { configChoice: string }) => { u.configChoice = 'allon' }, 'e2e'))
  // A finished poster, 1080 x 1350 (the probe's own size), dropped on the canvas.
  await page.evaluate(async () => {
    const o = new OffscreenCanvas(1080, 1350)
    const g = o.getContext('2d')!
    g.fillStyle = '#E9E2D0'; g.fillRect(0, 0, 1080, 1350)
    g.fillStyle = '#1F4D2B'; g.fillRect(680, 660, 400, 616)
    const dt = new DataTransfer()
    dt.items.add(new File([await o.convertToBlob({ type: 'image/png' })], 'poster.png', { type: 'image/png' }))
    const t = document.elementFromPoint(720, 420)!
    t.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, clientX: 720, clientY: 420, dataTransfer: dt }))
    t.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, clientX: 720, clientY: 420, dataTransfer: dt }))
  })
  await expect.poll(() => page.evaluate(() => window.__canvas.elements().filter((e: { customData?: { kind?: string } }) => e.customData?.kind === 'pic').length), { timeout: 15_000 }).toBe(1)
  const p = await page.evaluate(() => {
    const e = window.__canvas.elements().find((x: { customData?: { kind?: string } }) => x.customData?.kind === 'pic')
    const v = window.__canvas.view()
    const a = window.__canvas.sceneToViewport({ x: e.x, y: e.y }, v)
    const b = window.__canvas.sceneToViewport({ x: e.x + e.width, y: e.y + e.height }, v)
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
  })
  await page.mouse.click(p.x, p.y)
  await page.getByRole('button', { name: 'Art Director…' }).click()

  // Campaign launch, with only the 96-sheet (4:1) and the Reels story (9:16) ticked.
  await page.getByRole('radio', { name: 'Campaign launch' }).click()
  await page.getByRole('button', { name: 'Next', exact: true }).click()
  await page.getByRole('button', { name: 'Nothing in particular: keep the middle' }).click()
  const rows = page.locator('.cf-tray .cf-row')
  await expect(rows.first()).toBeVisible()
  for (let i = 0; i < await rows.count(); i++) {
    const row = rows.nth(i)
    const name = (await row.locator('.cf-name').textContent()) ?? ''
    const box = row.locator('input[type="checkbox"]')
    if (await box.isDisabled()) continue
    const want = /^96-sheet/i.test(name) || /^Reels 9:16$|Reels/i.test(name) && !/·/.test(name)
    if ((await box.isChecked()) !== want) await box.click()
  }
  const first = page.getByRole('checkbox', { name: /Split the master into layers first/ })
  await expect(first).toBeChecked()
  if (!splitFirst) await first.uncheck()
  await page.getByRole('button', { name: /^Make 2 sizes$/ }).click()
}

test('split the master, re-lay a 4:1 and a 9:16 from its layers, drag a layer on one, Update sizes keeps it, Reset to plan', async ({ page }) => {
  test.setTimeout(180_000)
  // Split later (this test): Make's "Split the master into layers first" unticked.
  await makeTwo(page, false)
  await expect.poll(async () => {
    const s = await sizes(page)
    return s.length === 2 && s.every((z) => z.status !== 'making' && z.asset)
  }, { timeout: 60_000 }).toBe(true)
  const made = await sizes(page)
  expect(made.map((s) => s.delivery.width / s.delivery.height).sort()).toEqual([1440 / 2560, 4])

  // The Art Director screen, its set view: The master's layers, split.
  await page.evaluate(() => {
    const e = window.__canvas.elements().find((x: { customData?: { kind?: string } }) => x.customData?.kind === 'format_set')
    window.__canvas.select([e.id])
  })
  await page.keyboard.press('Enter')
  const screen = page.getByRole('dialog', { name: 'Art Director' })
  await expect(screen).toBeVisible()
  await screen.locator('.sp-crumb').getByRole('button', { name: '← Art Director' }).click()
  const section = screen.getByLabel("The master's layers")
  await expect(section).toContainText('Split the master into layers')
  await section.getByRole('textbox').first().fill('the carton, the headline, the logo')
  await section.getByRole('button', { name: 'Split the master into layers…' }).click()
  const tray = page.getByRole('dialog', { name: 'Split the master into layers' })
  await expect(tray).toContainText('The master')
  await tray.getByRole('button', { name: 'Send' }).click()
  await expect.poll(async () => (await master(page)).layers.length, { timeout: 30_000 }).toBe(6)
  const m = await master(page)
  expect(await page.evaluate((id) => (window.__pt.doc.get().layer_stacks[id] as { of: unknown }).of, m.stack!)).toEqual({ kind: 'format_set', id: m.set })
  const panel = screen.locator('.lyr-master')
  await expect(panel.locator('.lyr-nm')).toHaveText(['Small print at the bottom', 'Button: Now in Dunnes Stores, Cork', 'Kestrel logo', 'Headline and subhead', 'Oat milk carton', 'Background'])
  await expect(panel).toContainText('Remade at each shape, no objects, no words')
  await expect(panel).toContainText('Kept exactly, placed by the plan')
  await expect(panel).toContainText('Kept as lettering')
  await shots(page, 'relayout-master')

  // Every size made before the split is out of date: Update sizes plans each again from the layers (relayout).
  await screen.getByRole('button', { name: 'Update sizes' }).click()
  const upd = page.getByRole('dialog', { name: 'Update sizes' })
  if (await upd.count()) await upd.getByRole('button', { name: /^Send/ }).click()
  await expect.poll(async () => (await sizes(page)).map((s) => [s.method, s.status === 'making']), { timeout: 60_000 }).toEqual([['relayout', false], ['relayout', false]])

  // The 4:1 and the 9:16 each show the carton and the headline as the master has them, fitted whole.
  const carton = m.layers.find((l) => l.kind === 'product')!
  const headline = m.layers.find((l) => l.name === 'Headline and subhead')!
  for (const s of await sizes(page)) {
    await screen.locator(`.artdir-thumb[aria-label]`).nth((await sizes(page)).findIndex((z) => z.id === s.id)).click()
    await expect(screen.locator('.artdir-pic img.cb-made')).toBeVisible()
    const c = ruleFrac(carton, s)
    const h = ruleFrac(headline, s)
    await expect.poll(async () => near(await pixel(page, c.x + c.w * 0.5, c.y + c.h * 0.12), PRODUCT), { timeout: 15_000 }).toBe(true)
    expect(near(await pixel(page, h.x + h.w * 0.5, h.y + h.h * 0.2), TEXT)).toBe(true)
  }

  // The 4:1: the Layers toggle outlines its layers; drag the carton to the left.
  const wide = (await sizes(page)).find((s) => s.delivery.width / s.delivery.height === 4)!
  await screen.locator('.artdir-thumb').nth((await sizes(page)).findIndex((z) => z.id === wide.id)).click()
  await expect(screen.getByLabel('Method for this size').getByRole('button', { name: 'Re-lay layers' })).toHaveAttribute('aria-pressed', 'true')
  await screen.getByRole('button', { name: 'Layers', exact: true }).click()
  const box = screen.locator(`.lyr-sizebox[data-layer="${carton.id}"]`)
  await expect(box).toBeVisible()
  const b = (await box.boundingBox())!
  await page.mouse.move(b.x + b.width / 2, b.y + b.height * 0.2)
  await page.mouse.down()
  await page.mouse.move(b.x + b.width / 2 - 60, b.y + b.height * 0.2, { steps: 6 })
  await page.mouse.move(b.x + b.width / 2 - 120, b.y + b.height * 0.2, { steps: 6 })
  await page.mouse.up()
  const was = (await sizes(page)).find((s) => s.id === wide.id)!.asset
  await expect.poll(async () => (await sizes(page)).find((s) => s.id === wide.id)?.placed?.layers[carton.id]?.by, { timeout: 10_000 }).toBe('person')
  const dragged = (await sizes(page)).find((s) => s.id === wide.id)!.placed!.layers[carton.id]!.box!
  // A layer picked on the size: the Booth shows it alone.
  await expect(screen.getByLabel('Oat milk carton on this size')).toBeVisible()
  // Composed again from the layers (free): the carton is drawn where it was dragged, and no longer where it was.
  await expect.poll(async () => { const z = (await sizes(page)).find((s) => s.id === wide.id)!; return z.status !== 'making' && z.asset !== was }, { timeout: 30_000 }).toBe(true)
  const fw = wide.delivery.width, fh = wide.delivery.height
  await expect.poll(async () => near(await pixel(page, (dragged.x + dragged.w / 2) / fw, (dragged.y + dragged.h * 0.2) / fh), PRODUCT), { timeout: 10_000 }).toBe(true)
  const old = ruleFrac(carton, wide)
  expect(near(await pixel(page, old.x + old.w * 0.9, old.y + old.h * 0.2), PRODUCT)).toBe(false)
  await shots(page, 'relayout-size-layers')
  await page.keyboard.press('Escape')

  // A layer ticked off for every size: the relaid sizes are out of date; Update sizes keeps the carton where it was dragged.
  await screen.locator('.sp-crumb').getByRole('button', { name: '← Art Director' }).click()
  await screen.locator('.lyr-master').getByRole('button', { name: 'Hide Small print at the bottom' }).click()
  await expect(screen.getByRole('button', { name: 'Update sizes' })).toBeVisible()
  await screen.getByRole('button', { name: 'Update sizes' }).click()
  const upd2 = page.getByRole('dialog', { name: 'Update sizes' })
  if (await upd2.count()) await upd2.getByRole('button', { name: /^Send/ }).click()
  await expect.poll(async () => (await sizes(page)).every((s) => s.status !== 'making' && s.status !== 'stale'), { timeout: 60_000 }).toBe(true)
  const kept = (await sizes(page)).find((s) => s.id === wide.id)!
  expect(kept.placed!.layers[carton.id]).toEqual({ box: dragged, by: 'person' })

  // Reset to plan: the carton goes back where the plan has it (the rule's, for the mock's rules plan).
  await screen.locator('.artdir-thumb').nth((await sizes(page)).findIndex((z) => z.id === wide.id)).click()
  const onSize = screen.locator('.lyr-onsize')
  await expect(onSize).toContainText('Placed by you')
  await onSize.getByRole('button', { name: 'Reset to plan' }).click()
  await expect.poll(async () => (await sizes(page)).find((s) => s.id === wide.id)?.placed?.layers[carton.id], { timeout: 10_000 }).toBeUndefined()
})

test('Make splits the master first: the sizes are planned with its layers and re-laid at Make', async ({ page }) => {
  test.setTimeout(120_000)
  await makeTwo(page, true)
  // The split, its read, then the plan with the stack: both sizes re-laid from the layers, never redrawn first.
  await expect.poll(async () => (await master(page)).layers.length, { timeout: 30_000 }).toBe(6)
  await expect.poll(async () => (await sizes(page)).map((s) => [s.method, s.status !== 'making' && !!s.asset]), { timeout: 60_000 })
    .toEqual([['relayout', true], ['relayout', true]])
})
