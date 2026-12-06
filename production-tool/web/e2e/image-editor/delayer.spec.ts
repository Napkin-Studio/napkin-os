// Split into layers in the Image editor (features/delayering.clan, phase 2d), on the in-browser MockRelay (the probe's
// split B, six layers, named by the mock's read): open a canvas picture, split it, see its layers, pick one on the
// picture (by its pixels) and in the panel, move, hide, rename and reorder them (each an Edits row), open one alone in
// the Booth and come back, then Apply: v2 keeps its layers as its own stack. Nothing is paid.
import type { Page } from '@playwright/test'
import { at, expect, test } from '../fixtures'

interface OnCanvas { id: string; node: string; sha: string; x: number; y: number; w: number; h: number }

async function openPicture(page: Page) {
  await page.goto('/?mockDelay=300')
  await page.waitForFunction(() => !!window.__seed, null, { timeout: 30_000 })
  await page.evaluate(() => window.__seed.canvas())
  await page.waitForFunction(() => !!window.__canvas)
  // Split into layers is behind flags.layers: the dev switch's "All flags on".
  await page.evaluate(() => window.__pt.ui.update((u: { configChoice: string }) => { u.configChoice = 'allon' }, 'e2e'))
  // A poster-shaped picture, 1080 x 1350 (the probe's own size), dropped on the canvas.
  await page.evaluate(async () => {
    const o = new OffscreenCanvas(1080, 1350)
    const g = o.getContext('2d')!
    g.fillStyle = '#E9E2D0'
    g.fillRect(0, 0, 1080, 1350)
    g.fillStyle = '#1F4D2B'
    g.fillRect(680, 660, 400, 616)
    const dt = new DataTransfer()
    dt.items.add(new File([await o.convertToBlob({ type: 'image/png' })], 'poster.png', { type: 'image/png' }))
    const t = document.elementFromPoint(720, 420)!
    t.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, clientX: 720, clientY: 420, dataTransfer: dt }))
    t.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, clientX: 720, clientY: 420, dataTransfer: dt }))
  })
  await expect.poll(async () => (await pictures(page)).length, { timeout: 15_000 }).toBe(1)
  const [p] = await pictures(page)
  await page.mouse.click(p.x + p.w / 2, p.y + p.h / 2)
  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  await page.locator('canvas.ie-pic:not([hidden])').waitFor()
  return p
}

function pictures(page: Page): Promise<OnCanvas[]> {
  return page.evaluate(() => {
    const c = window.__canvas
    const v = c.view()
    return c.elements().filter((e: { customData?: { kind?: string } }) => e.customData?.kind === 'pic').map((e: { id: string; x: number; y: number; width: number; height: number; customData: { id: string; asset: string } }) => {
      const a = c.sceneToViewport({ x: e.x, y: e.y }, v)
      const b = c.sceneToViewport({ x: e.x + e.width, y: e.y + e.height }, v)
      return { id: e.id, node: e.customData.id, sha: e.customData.asset, x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y }
    })
  })
}

/** The session's working layers, front first: [name, x, visible]. */
const layerRows = (page: Page) => page.locator('.lyr-row .lyr-nm').allTextContents()
const editRows = (page: Page) => page.locator('.ie-elist li').allTextContents()

async function split(page: Page) {
  await page.getByRole('group', { name: 'What to do' }).getByRole('button', { name: 'Layers' }).click()
  await page.locator('#lyr-words').fill('the carton, the headline, the logo')
  await page.locator('.lyr-split').getByRole('button', { name: 'Split', exact: true }).click()
  const tray = page.getByRole('dialog')
  await expect(tray).toContainText('Up to 12 layers')
  await expect(tray).not.toContainText('$')
  await tray.getByRole('button', { name: 'Split', exact: true }).click()
  await expect(page.locator('.ie-elist li', { hasText: 'Split into' })).toContainText('Split into 6 layers', { timeout: 30_000 })
}

test('split a canvas picture, pick, move, hide, rename and reorder its layers, open one alone, and Apply keeps them', async ({ page }) => {
  const p = await openPicture(page)
  await split(page)
  // The read's names, front first, Background last and guessed; the Frame row is gone.
  const names = await layerRows(page)
  expect(names).toEqual(['Small print at the bottom', 'Button: Now in Dunnes Stores, Cork', 'Kestrel logo', 'Headline and subhead', 'Oat milk carton', 'Background'])
  await expect(page.locator('.lyr-row').last().locator('.lyr-guess')).toHaveText('guessed')
  await expect(page.getByRole('button', { name: 'Pick Frame' })).toHaveCount(0)
  await expect(page.locator('.lyr-applyline')).toHaveText('Apply as v2 · keeps 6 layers')
  await expect(page.locator('canvas.lyr-stage:not([hidden])')).toHaveCount(1)

  // Pick the carton on the picture with Select (V): by its pixels. Its mock pixels are a rounded box, so its very
  // corner is see-through and a click there takes nothing (the background is locked).
  await page.keyboard.press('v')
  const [cx, cy] = await at(page, 0.81, 0.72)
  await page.mouse.click(cx, cy)
  await expect(page.locator('.sp-crumb')).toContainText('← Picture›Oat milk carton')
  await page.keyboard.press('Escape')
  await expect(page.locator('.ie-edits')).toHaveCount(1)
  await expect(page.locator('.lyr-row.on')).toHaveCount(0)
  const [kx, ky] = await at(page, 0.6295, 0.4895) // inside the carton's box, in its rounded top-left corner
  await page.mouse.click(kx, ky)
  await expect(page.locator('.lyr-row.on')).toHaveCount(0)

  // Move it: one drag, one row. The Booth shows it alone, its x moved; Esc back to the picture and its Edits.
  await page.mouse.move(cx, cy)
  await page.mouse.down()
  await page.mouse.move(cx - 60, cy - 40, { steps: 8 })
  await page.mouse.up()
  await expect(page.getByLabel('x of Oat milk carton')).not.toHaveValue(/^678\.9/)
  // Arrows nudge it (Shift: 10 px), written as one more row after a pause.
  const x0 = Number(await page.getByLabel('x of Oat milk carton').inputValue())
  await page.keyboard.press('Shift+ArrowRight')
  await page.keyboard.press('ArrowRight')
  await expect.poll(async () => Number(await page.getByLabel('x of Oat milk carton').inputValue())).toBeCloseTo(x0 + 11, 1)
  await page.keyboard.press('Escape')
  await expect.poll(() => editRows(page)).toContainEqual(expect.stringContaining('Moved Oat milk carton'))
  expect((await editRows(page)).filter((r) => r.includes('Moved Oat milk carton'))).toHaveLength(2)

  // Pick in the panel; a held click opens it alone; the crumb goes back.
  await page.getByRole('button', { name: 'Pick Kestrel logo' }).click()
  await expect(page.locator('.sp-crumb')).toContainText('Kestrel logo')
  await expect(page.getByLabel('x of Kestrel logo')).toHaveValue(/^69/)
  await page.locator('.sp-crumb').getByRole('button', { name: '← Picture' }).click()
  await expect(page.locator('.ie-layers')).toHaveCount(1)

  // Hide one; rename one by double-click; reorder by its grip (the logo to the front).
  await page.getByRole('button', { name: 'Hide Small print at the bottom' }).click()
  await expect(page.getByRole('button', { name: 'Show Small print at the bottom' })).toBeVisible()
  await page.getByRole('button', { name: 'Pick Headline and subhead' }).dblclick()
  await page.getByLabel('Rename Headline and subhead').fill('Headline')
  await page.keyboard.press('Enter')
  await expect.poll(() => layerRows(page)).toContain('Headline')
  const grip = page.getByLabel('Drag Kestrel logo to reorder')
  const gb = (await grip.boundingBox())!
  const top = (await page.locator('.lyr-row').first().boundingBox())!
  await page.mouse.move(gb.x + gb.width / 2, gb.y + gb.height / 2)
  await page.mouse.down()
  await page.mouse.move(gb.x + gb.width / 2, top.y + 2, { steps: 6 })
  await page.mouse.up()
  await expect.poll(async () => (await layerRows(page))[0]).toBe('Kestrel logo')
  const rows = await editRows(page)
  for (const want of ['Moved Oat milk carton', 'Hid Small print at the bottom', 'Renamed Headline and subhead to Headline', 'Reordered Kestrel logo']) expect(rows.some((r) => r.includes(want))).toBe(true)

  // Apply: v2 with its own stack, every layer kept (the hidden one too).
  await page.getByRole('button', { name: 'Apply as new version' }).click()
  await expect(page.locator('.ie-vbtn')).toContainText('v2 of 2')
  const kept = await page.evaluate((node) => {
    const d = window.__pt.doc.get()
    const f = Object.values(d.frames as Record<string, { node?: string; version: number; stack_id?: string }>).find((x) => x.node === node && x.version === 2)!
    const ls = Object.values((d.stack_layers ?? {}) as Record<string, { stack_id: string; name: string; visible: boolean; rank: string }>).filter((l) => l.stack_id === f.stack_id)
      .sort((a, b) => (a.rank < b.rank ? 1 : -1))
    return { stack: f.stack_id, layers: ls.map((l) => [l.name, l.visible]) }
  }, p.node)
  expect(kept.stack).toBeTruthy()
  expect(kept.layers).toEqual([['Kestrel logo', true], ['Small print at the bottom', false], ['Button: Now in Dunnes Stores, Cork', true], ['Headline', true], ['Oat milk carton', true], ['Background', true]])
  // Opened again, v2 shows its own layers.
  await expect.poll(() => layerRows(page)).toEqual(['Kestrel logo', 'Small print at the bottom', 'Button: Now in Dunnes Stores, Cork', 'Headline', 'Oat milk carton', 'Background'])

  // On the canvas: the picture says so, and its More menu downloads the layers (a zip) or opens Split again.
  await page.locator('.image-editor .tba-crumb').getByRole('button', { name: 'Canvas' }).click()
  await expect(page.locator('.image-editor')).toHaveCount(0)
  await expect(page.locator('.vstrip .lyr-count')).toHaveText('6 layers')
  const [q] = await pictures(page)
  await page.mouse.click(q.x + q.w / 2, q.y + q.h / 2)
  await page.getByRole('button', { name: 'More picture actions' }).click()
  const zip = page.waitForEvent('download')
  await page.getByRole('menuitem', { name: 'Download layers' }).click()
  expect((await zip).suggestedFilename()).toMatch(/-layers\.zip$/)
  await page.getByRole('button', { name: 'More picture actions' }).click()
  await page.getByRole('menuitem', { name: 'Split into layers' }).click()
  await expect(page.locator('.lyr-split')).toContainText('v2 keeps 6 layers')
})

for (const width of [1280, 1440, 1920]) {
  test(`the layered editor fits at ${width} px: the Booth, the panel and the stage side by side`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 1920 ? 1080 : width === 1440 ? 900 : 800 })
    await openPicture(page)
    await split(page)
    const stage = (await page.locator('.ie-frame').boundingBox())!
    const booth = (await page.locator('.ie-layers').boundingBox())!
    expect(stage.x + stage.width).toBeLessThanOrEqual(booth.x + 1)
    expect(booth.x + booth.width).toBeLessThanOrEqual(width + 1)
    // No row's name, chip or buttons spill out of the panel.
    for (const r of await page.locator('.lyr-row').all()) {
      const b = (await r.boundingBox())!
      expect(b.x + b.width).toBeLessThanOrEqual(booth.x + booth.width + 1)
    }
    await page.screenshot({ path: test.info().outputPath(`layers-${width}.png`) })
    await page.locator('.ie-layers').screenshot({ path: test.info().outputPath(`panel-${width}.png`) })
    // One layer alone in the Booth.
    await page.getByRole('button', { name: 'Pick Oat milk carton' }).click()
    await expect(page.locator('.lyr-one')).toBeVisible()
    const one = (await page.locator('.lyr-one').boundingBox())!
    expect(one.x + one.width).toBeLessThanOrEqual(width + 1)
    await page.screenshot({ path: test.info().outputPath(`one-${width}.png`) })
  })
}

test('one layer\'s actions: Set as type after the words are confirmed, Use as logo, Fill behind, Regenerate, Merge down, Delete', async ({ page }) => {
  await openPicture(page)
  await split(page)
  const open = async (name: string) => {
    await page.getByRole('button', { name: `Pick ${name}` }).click()
    await expect(page.locator('.sp-crumb')).toContainText(name)
  }
  const back = () => page.locator('.sp-crumb').getByRole('button', { name: '← Picture' }).click()

  // Set as type: refused until the person confirms the words against the crop.
  await open('Headline and subhead')
  await page.getByRole('group', { name: 'Layer actions' }).getByRole('button', { name: 'Set as type' }).click()
  const setIt = page.locator('.lyr-act').getByRole('button', { name: 'Set as type' })
  await expect(setIt).toBeDisabled()
  await page.getByLabel('The words on this layer').fill('Oat milk that tastes of oats.')
  await page.getByRole('button', { name: 'These are the words' }).click()
  await expect(setIt).toBeEnabled()
  await setIt.click()
  await expect(page.locator('.ie-text')).toHaveText('Oat milk that tastes of oats.')

  // Use as logo: the project's logo ref takes the layer's pixels (one undo step); no Brand Clan is written.
  await back()
  await open('Kestrel logo')
  await page.getByRole('group', { name: 'Layer actions' }).getByRole('button', { name: 'Use as logo' }).click()
  await page.locator('.lyr-act').getByRole('button', { name: 'Use as logo' }).click()
  await expect(page.locator('[role="status"]', { hasText: "project's logo now" })).toBeVisible()
  const logo = await page.evaluate(() => Object.values(window.__pt.doc.get().refs as Record<string, { role: string; asset: string; key: string }>).find((r) => r.role === 'logo'))
  expect(logo?.key).toBe('logo')
  expect(await page.evaluate(() => Object.keys(window.__pt.doc.get().brand_clans ?? {}).length)).toBe(0)

  // Fill behind: the Remove on the background under the carton, a job in Edits; when it lands the background has new pixels.
  await back()
  await open('Oat milk carton')
  const bgBefore = await page.evaluate(() => (window.__pt.ui.get().imageEdits as Record<string, { edits: { kind: string; maps?: { stack_layers: Record<string, { kind: string; asset: string }> } }[] }>))
  const bgAsset = Object.values(Object.values(bgBefore)[0].edits.find((e) => e.kind === 'split')!.maps!.stack_layers).find((l) => l.kind === 'background')!.asset
  await page.getByRole('group', { name: 'Layer actions' }).getByRole('button', { name: 'Fill behind' }).click()
  await page.locator('.lyr-act').getByRole('button', { name: 'Fill behind' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Fill behind' }).click()
  // Regenerate: words, the tray, a job; the old pixels kept to flip back.
  await page.getByRole('group', { name: 'Layer actions' }).getByRole('button', { name: 'Regenerate' }).click()
  await page.locator('#lyr-regen').fill('the same carton in blue')
  await expect.poll(async () => page.locator('.lyr-act').getByRole('button', { name: 'Regenerate' }).isEnabled(), { timeout: 20_000 }).toBe(true)
  await page.locator('.lyr-act').getByRole('button', { name: 'Regenerate' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Regenerate' }).click()
  await expect(page.getByRole('group', { name: 'Versions of this layer' }).getByRole('button')).toHaveCount(2, { timeout: 30_000 })
  await back()
  await expect.poll(() => editRows(page), { timeout: 30_000 }).toContainEqual(expect.stringContaining('Fill behind Oat milk carton'))
  await expect.poll(async () => (await editRows(page)).find((r) => r.includes('Fill behind'))).toContain('ready')
  // The background has the fill's pixels now (its old ones kept to flip back).
  const filled = await page.evaluate(() => Object.values(window.__pt.ui.get().imageEdits as Record<string, { edits: { kind: string; job?: string; made?: string }[] }>)[0]
    .edits.find((e) => e.kind === 'layerjob' && e.job === 'fill_behind')?.made)
  expect(filled).toBeTruthy()
  expect(filled).not.toBe(bgAsset)

  // Merge down: the button onto the headline (one layer, at the bottom one's place); Delete; both undo.
  const before = (await layerRows(page)).length
  await open('Button: Now in Dunnes Stores, Cork')
  await page.getByRole('group', { name: 'Layer actions' }).getByRole('button', { name: 'Merge down' }).click()
  await page.locator('.lyr-act').getByRole('button', { name: 'Merge down' }).click()
  await expect(page.locator('.sp-crumb')).toContainText('Button: Now in Dunnes Stores, Cork and Kestrel logo')
  await back()
  expect((await layerRows(page)).length).toBe(before - 1)
  await open('Small print at the bottom')
  await page.getByRole('group', { name: 'Layer actions' }).getByRole('button', { name: 'Delete' }).click()
  await page.locator('.lyr-act').getByRole('button', { name: 'Delete Small print at the bottom' }).click()
  expect((await layerRows(page)).length).toBe(before - 2)
  await page.keyboard.press('Control+z')
  expect((await layerRows(page)).length).toBe(before - 1)
})
