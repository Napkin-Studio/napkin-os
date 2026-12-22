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

/** An element's centre on the page. */
const centreOf = (page: Page, kind: string) => page.evaluate((k) => {
  const e = window.__canvas.elements().find((x: { isDeleted?: boolean; customData?: { kind?: string } }) => !x.isDeleted && x.customData?.kind === k)
  const p = window.__canvas.sceneToViewport({ x: e.x + e.width / 2, y: e.y + e.height / 2 }, window.__canvas.view())
  const host = document.querySelector('[data-own-canvas]')!.getBoundingClientRect()
  return [host.x + p.x, host.y + p.y] as [number, number]
}, kind)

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

test('a picture linked into a Set: the card counts it and the room’s Refs list it', async ({ page }) => {
  await canvasWithSets(page)
  await page.evaluate(() => window.__seed.set({ empty: true }))
  await drop(page, 250, 450)
  await expect.poll(() => page.evaluate(() => window.__canvas.elements().filter((e: { isDeleted?: boolean; customData?: { kind?: string } }) => !e.isDeleted && e.customData?.kind === 'pic').length)).toBe(1)
  // Link (L): the picture, then the Set card.
  await page.keyboard.press('l')
  await page.mouse.click(...await centreOf(page, 'pic'))
  await page.mouse.click(...await centreOf(page, 'set'))
  await expect.poll(() => page.evaluate(() => Object.values(window.__pt.doc.get().links).filter((l) => (l as { to: { kind: string } }).to.kind === 'set').length)).toBe(1)
  await expect(page.locator('.setcard-io')).toHaveText(/1 ref in/)
  await shots(page, 'set-card-linked')
  await page.locator('.setcard-open').click()
  const room = page.locator('[data-set-room]')
  await room.getByRole('tab', { name: 'Refs' }).click()
  await expect(room.locator('[data-ref]')).toHaveCount(1)
  // An empty set says what to do first.
  await room.getByRole('tab', { name: 'Items' }).click()
  await expect(room.getByRole('button', { name: 'Open the Kit' })).toBeVisible()
})

test('a picture linked into a Set goes to the Producer with the ask, named, and the send list says so', async ({ page }) => {
  await canvasWithSets(page)
  await page.evaluate(() => window.__seed.set({ empty: true }))
  await drop(page, 250, 450)
  await expect.poll(() => page.evaluate(() => window.__canvas.elements().filter((e: { isDeleted?: boolean; customData?: { kind?: string } }) => !e.isDeleted && e.customData?.kind === 'pic').length)).toBe(1)
  await page.keyboard.press('l')
  await page.mouse.click(...await centreOf(page, 'pic'))
  await page.mouse.click(...await centreOf(page, 'set'))
  await expect(page.locator('.setcard-io')).toHaveText(/1 ref in/)
  await page.locator('.setcard-open').click()
  const room = page.locator('[data-set-room]')
  const ask = room.locator('[data-set-ask]')
  await ask.getByRole('button', { name: 'What the Set agent will send' }).click()
  const list = page.getByRole('dialog', { name: 'What the Set agent will send' })
  await expect(list.getByText('1 linked picture', { exact: true })).toBeVisible()
  await expect(list.getByText(/^sitemap_main: with each step's first round/)).toBeVisible()
  await page.keyboard.press('Escape')
  await ask.getByRole('textbox', { name: 'Tell the Producer what to change…' }).fill('A small market on this site')
  await ask.getByRole('button', { name: 'Ask' }).click()
  // The first round's request carries the picture, uploaded, with its role and name (relay-api setPlan.refs).
  const sent = async () => page.evaluate(() => Object.values((window.__pt.ui.get() as unknown as { jobs: Record<string, { request?: { op: string; input: { setPlan?: { step: string; refs?: { role: string; name?: string; asset: { url: string } }[] } } } }> }).jobs)
    .map((j) => j.request).filter((r) => r?.op === 'set_plan').map((r) => r!.input.setPlan!))
  await expect.poll(async () => (await sent()).length, { timeout: 30_000 }).toBeGreaterThan(0)
  const first = (await sent())[0]!
  expect(first.refs).toHaveLength(1)
  // Named in full by its @name, as the send list shows it (R26): not an art slot's picture, so no ref id after it.
  expect(first.refs![0]!.name).toBe('sitemap_main')
  // Its name and kind come from the file dropped, site-map.png (UAT 2026-12-21, #552); it went as picture_main, a style.
  expect(first.refs![0]!.role).toBe('site_map')
  expect(first.refs![0]!.asset.url).toMatch(/^https:\/\//)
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
  await expect(room.getByText('Pinned where you put it. The Producer won’t move it.')).toBeVisible()
  await shots(page, 'set-room-moved')

  await page.keyboard.press('Control+z')
  await expect.poll(async () => (await setOf(page, setId))!.items.bar!.at).toEqual(was.at)
  expect((await setOf(page, setId))!.items.bar!.pinned ?? false).toBeFalsy()

  // The panel's way to the same move (ui-spec §13b): the inspector's Place X, also pinned.
  const x = room.getByRole('textbox', { name: 'Place X' })
  await x.fill(String(was.at![0] + 2))
  await x.press('Enter')
  await expect.poll(async () => (await setOf(page, setId))!.items.bar!.at).toEqual([was.at![0] + 2, was.at![1]])
  expect((await setOf(page, setId))!.items.bar!.pinned).toEqual(['at'])
  await page.keyboard.press('Control+z')
  await expect.poll(async () => (await setOf(page, setId))!.items.bar!.at).toEqual(was.at)

  // Esc clears the selection and never leaves the room (#535); ← Canvas does. A double-click on the card opens it again.
  await room.locator('[data-item="bar"]').click()
  await page.keyboard.press('Escape')
  await expect(room.locator('[data-item][aria-selected="true"]')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expect(room).toBeVisible()
  await room.getByRole('button', { name: 'Canvas' }).click()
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

test('the view fills the room between the left panel and the Booth, open or hidden, at laptop and desktop widths', async ({ page }) => {
  await canvasWithSets(page)
  // An empty set: nothing in the view to push it wide (the owner's 2026-12-20 screenshot: the room stopped at ~985 px).
  await page.evaluate(() => window.__seed.set({ open: true, empty: true }))
  const room = page.locator('[data-set-room]')
  await expect(room.getByText(/^An empty site/)).toBeVisible({ timeout: 20_000 })
  // Empty room to the right of the work: the room's right edge less the right edge of the last thing in its row
  // (the Booth's column, else the view).
  const gap = () => page.evaluate(() => {
    const r = document.querySelector('[data-set-room]')!
    const main = r.querySelector('.sr-main')!.getBoundingClientRect()
    const booth = r.querySelector('.booth-col')?.getBoundingClientRect()
    const right = booth && booth.width > 1 ? booth.right : main.right
    return Math.round(r.getBoundingClientRect().right - right)
  })
  for (const width of [1280, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 })
    await expect.poll(gap, { message: `Booth open at ${width}` }).toBe(0)
    await shots(page, `set-room-fill-${width}`)
  }
  await room.locator('.booth').getByRole('button', { name: /^Hide/ }).click()
  for (const width of [1280, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 })
    await expect.poll(gap, { message: `Booth hidden at ${width}` }).toBe(0)
    await shots(page, `set-room-fill-hidden-${width}`)
  }
  // One Booth tab on the edge: a hidden Booth on the page under the room (a stage's, fixed to the window like the
  // room's) does not show through (UAT 2026-12-20: two BOOTH tabs).
  await page.evaluate(() => {
    const b = document.createElement('button'); b.className = 'booth-edge on'; b.dataset.e2ePageBooth = ''
    document.body.appendChild(b)
  })
  const tabs = await page.evaluate(() => [...document.querySelectorAll('.booth-edge')].filter((e) => getComputedStyle(e).visibility === 'visible').length)
  expect(tabs, 'Booth tabs on the window edge').toBe(1)
  // The checks line, closed on an empty site (all clear), sits whole above the frame's bottom line, not under it.
  const line = room.getByRole('button', { name: /^Checks: all clear/ })
  await expect(line).toBeVisible()
  const [lineBottom, frameTop] = await page.evaluate(() => [
    document.querySelector('.sd-line')!.getBoundingClientRect().bottom,
    document.querySelector('.fr-line')?.getBoundingClientRect().top ?? innerHeight,
  ])
  expect(lineBottom, 'the checks line ends above the frame line').toBeLessThanOrEqual(frameTop)
})

test('the Set card moves on the canvas when dragged by its middle, like the other nodes', async ({ page }) => {
  await canvasWithSets(page)
  await page.evaluate(() => window.__seed.set())
  const el = () => page.evaluate(() => window.__canvas.elements().find((e: { isDeleted?: boolean; customData?: { kind?: string } }) => !e.isDeleted && e.customData?.kind === 'set'))
  const was = await el()
  const [x, y] = await centreOf(page, 'set')
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 60, y + 40, { steps: 8 })
  await page.mouse.move(x + 120, y + 80, { steps: 8 })
  await page.mouse.up()
  await expect.poll(async () => { const e = await el(); return [Math.round(e.x - was.x), Math.round(e.y - was.y)] }).not.toEqual([0, 0])
  // A click in its middle selects it: the node's actions bar comes up.
  await page.mouse.click(1, 1)
  const [cx, cy] = await centreOf(page, 'set')
  await page.mouse.click(cx, cy)
  await expect(page.getByRole('toolbar', { name: 'Node actions' })).toBeVisible()
})

// features/set-production-kit.clan (issues #563, #553): the Kit's production tiles place what they say, the Quantities
// tab counts them from the plan, and its CSV downloads.
test('production kit: trackway and a keep-out from the Kit; Quantities counts the trackway in panels and downloads a CSV', async ({ page }) => {
  await canvasWithSets(page)
  await page.evaluate(() => window.__seed.set({ empty: true }))
  await page.locator('.setcard-open').click()
  const room = page.locator('[data-set-room]')
  await room.getByRole('tab', { name: 'Quantities' }).click()
  await expect(room.getByText(/Nothing to count yet/)).toBeVisible()
  await room.getByRole('tab', { name: 'Kit' }).click()
  await expect(room.locator('[data-kit="trackway"]')).toHaveText(/Trackway.*2\.5 × 3 m each/)
  await room.locator('[data-kit="trackway"]').click()
  await room.getByRole('tab', { name: 'Kit' }).click()
  await room.locator('[data-kit="keep_out"]').click()
  const kinds = async () => {
    const sets = await page.evaluate(() => (window.__pt.doc.get() as unknown as { sets?: Record<string, { items: Record<string, { kind: string; made_of?: string }> }> }).sets ?? {})
    return Object.values(sets).flatMap((s) => Object.values(s.items)).map((i) => `${i.kind}${i.made_of ? `:${i.made_of}` : ''}`).sort()
  }
  await expect.poll(kinds).toEqual(['keep_out', 'path:trackway'])
  // a 40 m run of trackway 3 m wide: 120 m², 16 panels of 2.5 × 3 m, the panels under Assumptions
  await room.getByRole('tab', { name: 'Quantities' }).click()
  const measured = room.getByRole('region', { name: 'Measured' }), assumed = room.getByRole('region', { name: 'Assumptions' })
  await expect(measured.locator('[data-quantity="Trackway"]').filter({ hasText: 'm²' })).toHaveText(/120 m²/)
  await expect(measured.locator('[data-quantity="Keep-out"]')).toHaveText(/600 m²/)
  await expect(assumed.locator('[data-quantity="Trackway panel (2.5 × 3 m)"] .sq-qty')).toHaveText('16')
  await shots(page, 'set-quantities')
  const [file] = await Promise.all([page.waitForEvent('download'), room.getByRole('button', { name: 'Download CSV' }).click()])
  expect(file.suggestedFilename()).toMatch(/-quantities\.csv$/)
})
