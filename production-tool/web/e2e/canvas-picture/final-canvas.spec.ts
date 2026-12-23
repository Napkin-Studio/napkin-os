// The canvas and band fixes from the context track's final live test (2026-12-12; features/pt-step-controls.clan,
// pt-producer.clan, pt-link-anything.clan, pt-media-inputs.clan), on the in-browser mock: nothing is sent or paid.
// - The Producer's Characters and Locations boards sit under the Storyboard and Film cards as they draw, foot and all.
// - + Node's Storyboard lands clear of the one there, both with their step feet.
// - Zoomed out, a card's input chip has no ×: a double-click never unlinks it.
// - The Storyboard and Edit room bands keep their primary and Undo/Redo on screen at 1024-1440.
// - The Make room's Box tab shows its Make, and Auto first in its models when media goes.
// With SHOTS=<dir> the spec saves screenshots, light and dark, at 1280 and 1024.
import type { Page } from '@playwright/test'
import { expect, test } from '../fixtures'

type R = { x: number; y: number; w: number; h: number }
const SIZES: [number, number][] = [[1280, 800], [1024, 768]]

async function shots(page: Page, name: string, sizes = SIZES, after?: () => Promise<void>) {
  const dir = process.env.SHOTS
  if (!dir) return
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((t) => { document.documentElement.dataset.theme = t }, theme)
    for (const [w, h] of sizes) {
      await page.setViewportSize({ width: w, height: h })
      await page.waitForTimeout(300)
      if (after) await after()
      await page.screenshot({ path: `${dir}/${name}-${theme}-${w}.png` })
    }
  }
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light' })
  await page.setViewportSize({ width: 1440, height: 900 })
}

/** A project with a script, a storyboard of three drawn shots and a film on the canvas, the step controls on. */
async function seeded(page: Page) {
  await page.goto('/')
  await page.waitForFunction(() => !!window.__seed, null, { timeout: 30_000 })
  const png = await page.evaluate(() => {
    const c = document.createElement('canvas'); c.width = 64; c.height = 36
    const x = c.getContext('2d')!; x.fillStyle = '#C8553D'; x.fillRect(0, 0, 64, 36)
    return c.toDataURL('image/png')
  })
  await page.evaluate((pic) => (window.__seed as unknown as { market: (o: unknown) => Promise<void> }).market({
    title: 'Kilbeg Tea', shots: [{ pic, action: 'The kettle on the stove.', s: 5 }, { pic, action: 'Steam at the window.', s: 5 }, { pic, action: 'The door opens.', s: 5 }],
  }), png)
  await page.evaluate(() => window.__pt.ui.update((u: { configChoice: string }) => { u.configChoice = 'allon' }, 'e2e'))
  await page.evaluate(() => (window.__seed as unknown as { nodes: () => Promise<void> }).nodes())
  await page.locator('.bl-cardbox[data-node="storyboard"] .step-foot').waitFor()
  await fit(page)
}

async function fit(page: Page) {
  await page.getByRole('button', { name: /fit everything/ }).click()
  await page.waitForTimeout(500)
}

/** A card as it draws, in scene units (its card's box on screen, back through the view). */
const cardScene = (page: Page, node: string) => page.evaluate((n) => {
  const v = (window as unknown as { __canvas: { view: () => { zoom: number } } }).__canvas.view()
  return [...document.querySelectorAll<HTMLElement>(`.bl-cardbox[data-node="${n}"]`)].map((b) => {
    const el = (window as unknown as { __canvas: { elements: () => { id: string; x: number; y: number; width: number }[] } }).__canvas.elements().find((e) => e.id === b.dataset.el)!
    const card = (b.firstElementChild as HTMLElement).getBoundingClientRect()
    const box = b.getBoundingClientRect()
    return { x: el.x, y: el.y, w: el.width, h: Math.max(card.height, ...[...b.firstElementChild!.children].map((c) => c.getBoundingClientRect().bottom - box.top)) / v.zoom }
  })
}, node)

const overlaps = (a: R, b: R) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

test("the Producer's cast boards sit under the cards as they draw, their titles clear of the feet", async ({ page }) => {
  await seeded(page)
  const sbId = await page.locator('.bl-cardbox[data-node="storyboard"]').getAttribute('data-id')
  const made = await page.evaluate(async (id) => {
    const ctrl = (window as unknown as { __ctrl: { boardFor: (p: string, s: object, n: object) => Promise<{ frameId: string }> } }).__ctrl
    const c = await ctrl.boardFor('character', { cols: 4, rows: 2 }, { kind: 'storyboard', id })
    const l = await ctrl.boardFor('location', { cols: 2, rows: 1 }, { kind: 'storyboard', id })
    return [c.frameId, l.frameId]
  }, sbId)
  await fit(page)
  const frames = await page.evaluate((ids) => (window as unknown as { __canvas: { elements: () => { id: string; x: number; y: number; width: number; height: number }[] } }).__canvas.elements()
    .filter((e) => ids.includes(e.id)).map((e) => ({ x: e.x, y: e.y, w: e.width, h: e.height })), made)
  expect(frames).toHaveLength(2)
  const cards = [...await cardScene(page, 'storyboard'), ...await cardScene(page, 'video'), ...await cardScene(page, 'script')]
  // Each board, its title on its top edge (12 above it) included, clear of every card as it draws.
  for (const f of frames) for (const c of cards) expect(overlaps({ ...f, y: f.y - 12, h: f.h + 12 }, c), JSON.stringify({ f, c })).toBe(false)
  // The Characters board under the storyboard, with the mock's gap between its title and the storyboard's foot.
  const sb = (await cardScene(page, 'storyboard'))[0]
  expect(frames[0].y - 12 - (sb.y + sb.h)).toBeGreaterThanOrEqual(40)
  await shots(page, 'boards-under-cards', SIZES, () => fit(page))
})

test('+ Node: a new Storyboard lands clear of the one there, both with their feet', async ({ page }) => {
  await seeded(page)
  await page.getByRole('button', { name: '+ Node' }).click()
  await page.getByRole('menuitem', { name: /^Storyboard/ }).first().click()
  await expect(page.locator('.bl-cardbox[data-node="storyboard"]')).toHaveCount(2)
  await page.locator('.bl-cardbox[data-node="storyboard"] .step-foot').nth(1).waitFor()
  await page.waitForTimeout(300)
  const boxes = await page.evaluate(() => [...document.querySelectorAll('.bl-cardbox[data-node="storyboard"] > .bl-card')].map((c) => {
    const r = c.getBoundingClientRect()
    const foot = c.querySelector('.step-foot')!.getBoundingClientRect()
    return { x: r.x, y: r.y, w: r.width, h: Math.max(r.bottom, foot.bottom) - r.y }
  }))
  expect(overlaps(boxes[0], boxes[1]), JSON.stringify(boxes)).toBe(false)
  await shots(page, 'new-storyboard-clear', [[1280, 800]])
})

test("zoomed out, a card's input chip has no ×: a double-click never unlinks it", async ({ page }) => {
  await seeded(page)
  const links = () => page.evaluate(() => Object.keys(window.__pt.doc.get().links).length)
  const before = await links()
  // Zoom out to about 40%.
  for (let i = 0; i < 6 && (await page.evaluate(() => (window as unknown as { __canvas: { view: () => { zoom: number } } }).__canvas.view().zoom)) > 0.45; i++) {
    await page.getByRole('button', { name: 'Zoom out' }).click()
    await page.waitForTimeout(150)
  }
  const chip = page.locator('.bl-cardbox[data-node="video"] .bl-ins .in-chip').first()
  await expect(chip).toBeVisible()
  await expect(page.locator('.node-layer.far')).toHaveCount(1)
  await expect(chip.locator('.in-x')).toBeHidden()
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light' })
  if (process.env.SHOTS) {
    await chip.hover()
    await page.screenshot({ path: `${process.env.SHOTS}/chip-zoomed-out-hover-light-1280.png` })
  }
  const r = (await chip.boundingBox())!
  // Anywhere on the chip, its right end (where the × was) too.
  await page.mouse.dblclick(r.x + r.width - 2, r.y + r.height / 2)
  await page.waitForTimeout(400)
  // It opened what it shows, or nothing; it never unlinked.
  expect(await links()).toBe(before)
  const back = page.locator('.band .band-back')
  if (await back.count()) await back.click()
  // Close up, the × is there to aim at (on hover).
  await fit(page)
  for (let i = 0; i < 6 && (await page.evaluate(() => (window as unknown as { __canvas: { view: () => { zoom: number } } }).__canvas.view().zoom)) < 0.9; i++) {
    await page.getByRole('button', { name: 'Zoom in' }).click()
    await page.waitForTimeout(150)
  }
  await expect(page.locator('.node-layer.far')).toHaveCount(0)
})

/** The band's end (primary, Undo/Redo) whole on screen, and what scrolls under it. */
const band = (page: Page) => page.evaluate(() => {
  const b = document.querySelector('.band')!
  const end = b.querySelector('.band-end')!.getBoundingClientRect()
  const prim = b.querySelector('.band-primary')?.getBoundingClientRect()
  const undo = b.querySelector('.undobtns')?.getBoundingClientRect()
  return { vw: innerWidth, end: end.right, prim: prim ? [prim.left, prim.right] : null, undo: undo ? [undo.left, undo.right] : null, over: b.scrollWidth - b.clientWidth }
})

test('the Storyboard and Edit room bands keep the primary and Undo/Redo on screen at 1024-1440', async ({ page }) => {
  await seeded(page)
  await page.evaluate(() => window.__seed.storyboard())
  await page.locator('.band .band-primary').waitFor()
  for (const w of [1440, 1280, 1024]) {
    await page.setViewportSize({ width: w, height: 800 })
    await page.waitForTimeout(200)
    const b = await band(page)
    expect(b.end, `storyboard ${w}`).toBeLessThanOrEqual(w)
    expect(b.prim![1]).toBeLessThanOrEqual(w)
    expect(b.undo![1]).toBeLessThanOrEqual(w)
    // Nothing hides under the end at a laptop's width: the band fits.
    expect(b.over, `storyboard ${w}`).toBeLessThanOrEqual(0)
  }
  await shots(page, 'band-storyboard', [[1440, 900], [1280, 800], [1024, 768]])
  await page.evaluate(() => window.__pt.ui.update((u: { stage: string }) => { u.stage = 'video' }, 'e2e'))
  await page.getByRole('button', { name: 'Go to Edit' }).click()
  await page.locator('.rm-bandtools .rm-tltools').waitFor()
  for (const w of [1440, 1280, 1024]) {
    await page.setViewportSize({ width: w, height: 800 })
    await page.waitForTimeout(200)
    const b = await band(page)
    expect(b.undo![1], `edit ${w}`).toBeLessThanOrEqual(w)
    expect(b.prim![1]).toBeLessThanOrEqual(w)
    expect(b.over, `edit ${w}`).toBeLessThanOrEqual(0)
  }
  await shots(page, 'band-edit', [[1440, 900], [1280, 800], [1024, 768]])
})

test("the Make room's Box tab shows its Make, and Auto first when media goes", async ({ page }) => {
  await seeded(page)
  // Runway's models (nothing is sent: no Make is pressed), and a motion video linked into shot 1.
  await page.evaluate(() => window.__pt.ui.update((u: { providerChoice: string }) => { u.providerChoice = 'runway' }, 'e2e'))
  await page.evaluate(async () => {
    const d = window.__pt.doc.get()
    const shot = Object.values(d.shots as Record<string, { id: string; rank: string }>).sort((a, b) => (a.rank < b.rank ? -1 : 1)).at(-1)!
    const sha = `sha256:${'e'.repeat(64)}`
    const media = 'media_01K7A0000000000000000000MV'
    await window.__pt.doc.change((x: Record<string, Record<string, unknown>>) => {
      x.assets[sha] = { sha256: sha, kind: 'video', mime: 'video/mp4', duration_s: 24, origin: 'uploaded', rights: 'unknown' }
      x.media = { ...(x.media ?? {}), [media]: { id: media, v: 1, field_v: {}, kind: 'video', title: 'run', file_name: 'run.mp4', asset: sha, duration_s: 24, read: { state: 'read' } } }
      x.links.link_01K7A00000000000000000MV01 = { id: 'link_01K7A00000000000000000MV01', v: 1, field_v: {}, from: { kind: 'media', id: media }, to: { kind: 'shot', id: shot.id }, role: 'motion', window: { in_s: 2, out_s: 7 } }
    }, { action: 'e2e seed', quiet: true, undo: false })
  })
  await page.evaluate(() => window.__pt.ui.update((u: { stage: string }) => { u.stage = 'video' }, 'e2e'))
  await page.locator('.jc-box').first().waitFor()
  // The seed's shots are one video: the last one made on its own, so its box has one shot and media goes as itself.
  const lone = page.locator('.jc-box.one .jc-bhd').last()
  if (!(await page.locator('.jc-box.one').count())) {
    await page.locator('.jc-gap').last().click()
    await page.locator('.jc-box.one').first().waitFor()
  }
  for (const w of [1280, 1024]) {
    await page.setViewportSize({ width: w, height: 800 })
    await lone.click()
    await page.getByRole('tab', { name: 'Box' }).click()
    const make = page.locator('.jc-boxtab .rm-wide.primary').first()
    await make.scrollIntoViewIfNeeded()
    const r = (await make.boundingBox())!
    expect(r.width, `Make at ${w}`).toBeGreaterThan(40)
    expect(r.height).toBeGreaterThan(20)
    const models = page.locator('.jc-boxtab .jc-models [role="radio"]')
    await expect(models.first()).toContainText('Auto')
    await expect(models.first()).toHaveAttribute('aria-checked', 'true')
    await expect(page.locator('.jc-boxtab .jc-models [role="radio"][aria-checked="true"]')).toHaveCount(1)
  }
  await shots(page, 'box-tab', SIZES, async () => {
    await page.locator('.jc-boxtab .jc-models').scrollIntoViewIfNeeded()
  })
  // A model picked: Auto goes off; Auto again takes the pick away.
  await page.locator('.jc-boxtab .jc-models [role="radio"]').nth(1).click()
  await expect(page.locator('.jc-boxtab .jc-models [role="radio"]').first()).toHaveAttribute('aria-checked', 'false')
  await page.locator('.jc-boxtab .jc-models [role="radio"]').first().click()
  await expect(page.locator('.jc-boxtab .jc-models [role="radio"]').first()).toHaveAttribute('aria-checked', 'true')
})
