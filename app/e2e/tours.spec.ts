// Guided tours, end to end (features/guided-tours.clan): the real shell, the real napkin-web with the runtime flag
// `tours` on (stack.mjs writes it for the second server), real documents. Every client name is a placeholder (Client A).
//
//   npm run e2e            (in app/; starts the stack, see stack.mjs)
//
// stack.mjs runs two servers: the main one as develop does (flag off) and a second, on 127.0.0.1:$NAPKIN_E2E_TOURS_PORT
// (18082), with the `tours` flag on. The tours run on the second, so no tour ever covers another spec's screen; the
// last test checks the main server for the flag-off promise.

import { expect, test, type Page } from '@playwright/test'
import { seedClients } from './seedClients'

const TOURS_URL = `http://127.0.0.1:${process.env.NAPKIN_E2E_TOURS_PORT || '18082'}`
const WELCOME_STEPS = 11

const box = async (page: Page, id: string) => {
  const b = await page.getByTestId(id).first().boundingBox()
  expect(b, `${id} is on screen`).not.toBeNull()
  return b!
}
const near = (a: number, b: number, tol: number, what: string) => expect(Math.abs(a - b), `${what}: ${a} vs ${b}`).toBeLessThanOrEqual(tol)
const intersects = (a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

/** The spotlight is the element's box plus the mock's 6 px padding. */
async function spotAround(page: Page, target: { x: number; y: number; width: number; height: number }, what: string) {
  const s = await box(page, 'tour-spot')
  near(s.x, target.x - 6, 8, `${what} left`)
  near(s.y, target.y - 6, 8, `${what} top`)
  near(s.width, target.width + 12, 12, `${what} width`)
  near(s.height, target.height + 12, 12, `${what} height`)
}

const label = (page: Page) => page.getByTestId('tour-label')

test.describe('tours on', () => {
  test.use({ baseURL: TOURS_URL })
  test.beforeAll(async ({ request }) => {
    // the second server starts beside the first; wait for it
    await expect.poll(async () => (await request.get(`${TOURS_URL}/api/healthz`).catch(() => null))?.status(), { timeout: 60_000 }).toBe(200)
  })
  // The spotlight and bubble glide into place; with reduced motion they are where they will be at once, so boxes can be compared.
  test.use({ reducedMotion: 'reduce' })

  test('the welcome tour: card, live and picture steps, keyboard, reload, replay', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    // No visit before the seed: the first time the desk shows is what offers the welcome, once.
    await seedClients(page, 2)
    await page.goto('/#clients')

    // A new person sees the card by itself, on the desk.
    const card = page.getByTestId('tour-card')
    await expect(card).toBeVisible()
    await expect(card).toContainText('STEP 1 OF 11')
    await expect(card).toContainText('Welcome to Napkin Studio')
    await expect(card.getByRole('button', { name: 'Skip for now' })).toBeVisible()
    await card.getByRole('button', { name: 'Show me around' }).click()

    // Step 2 lights the real "New client" control.
    await expect(label(page)).toHaveText(`STEP 2 OF ${WELCOME_STEPS}`)
    await expect(page.getByTestId('tour-bubble')).toHaveAttribute('data-live', 'true')
    await spotAround(page, await box(page, 'add-client'), 'add-client')
    // The bubble never covers its target.
    const bub = await box(page, 'tour-bubble')
    expect(intersects(bub, await box(page, 'add-client'))).toBe(false)

    // Next to the dial step: the dial is not open, so the picture shows.
    await page.getByTestId('tour-next').click()
    await expect(label(page)).toHaveText('STEP 3 OF 11')
    await page.getByTestId('tour-next').click()
    await expect(label(page)).toHaveText('STEP 4 OF 11')
    // No still is served here (public/tours/stills is empty): the picture is dropped, never an empty box over the page,
    // and the bubble waits in the middle of the dimmed page.
    await expect(page.getByTestId('tour-bubble')).toHaveAttribute('data-live', 'false')
    await expect(page.getByTestId('tour-bubble')).toHaveAttribute('data-side', 'center')
    await expect(page.getByTestId('tour-picture')).toHaveCount(0)
    await expect(page.getByTestId('client-circle').first()).toBeVisible()

    // Back, with a click on the spotlight meaning Next.
    await page.getByTestId('tour-back').click()
    await expect(label(page)).toHaveText('STEP 3 OF 11')
    await page.getByTestId('tour-spot').click()
    await expect(label(page)).toHaveText('STEP 4 OF 11')

    // The keyboard: Tab stays inside the bubble, ArrowRight steps, Escape closes.
    for (let i = 0; i < 5; i++) {
      await page.keyboard.press('Tab')
      expect(await page.evaluate(() => !!document.activeElement?.closest('[data-testid="tour-bubble"]')), `Tab ${i} stays in the bubble`).toBe(true)
    }
    await page.keyboard.press('Shift+Tab')
    expect(await page.evaluate(() => !!document.activeElement?.closest('[data-testid="tour-bubble"]'))).toBe(true)
    await page.keyboard.press('ArrowRight')
    await expect(label(page)).toHaveText('STEP 5 OF 11')
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('tour-overlay')).toHaveCount(0)
    await expect(page.getByTestId('desk')).toBeVisible() // nothing was closed or left behind it

    // It was offered once: a reload does not start it again.
    await page.reload()
    await expect(page.getByTestId('tour-help')).toBeVisible()
    await page.waitForTimeout(1500)
    await expect(page.getByTestId('tour-card')).toHaveCount(0)
    await expect(page.getByTestId('tour-overlay')).toHaveCount(0)

    // Help replays it from step 1, and Escape returns focus to the Help pill.
    await page.getByTestId('tour-help').focus()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('tour-card')).toContainText('STEP 1 OF 11')
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('tour-card')).toHaveCount(0)
    await expect(page.getByTestId('tour-help')).toBeFocused()

    // Through to the end: the Help step lights the pill, and the tour closes with its toast.
    await page.getByTestId('tour-help').click()
    await page.getByTestId('tour-card').getByRole('button', { name: 'Show me around' }).click()
    for (let i = 2; i <= WELCOME_STEPS; i++) {
      await expect(label(page)).toHaveText(`STEP ${i} OF ${WELCOME_STEPS}`)
      if (i === WELCOME_STEPS) {
        await expect(page.getByTestId('tour-help')).toBeVisible()
        await expect(page.getByTestId('tour-next')).toHaveText('Done')
      }
      await page.getByTestId('tour-next').click()
    }
    await expect(page.getByTestId('tour-toast')).toHaveText('That’s the tour. Click Help (bottom right) anytime to see it again.')
  })

  test('a picture shows once it has loaded, with its highlight', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    // A still served for every picture (1x1 PNG; browsers read it whatever the name says).
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==', 'base64')
    await page.route('**/tours/stills/*.jpg', r => r.fulfill({ status: 200, contentType: 'image/png', body: png }))
    await seedClients(page, 2)
    await page.goto('/#clients')
    // A new person: the welcome card offers itself.
    await page.getByTestId('tour-card').getByRole('button', { name: 'Show me around' }).click()
    await expect(label(page)).toHaveText('STEP 2 OF 11')
    await page.getByTestId('tour-next').click()
    await page.getByTestId('tour-next').click()
    await expect(label(page)).toHaveText('STEP 4 OF 11')
    await expect(page.getByTestId('tour-picture')).toBeVisible()
    await expect(page.getByTestId('tour-picture')).not.toHaveAttribute('data-loading', /.*/)
    await expect(page.getByTestId('tour-spot')).toBeVisible()
    await expect(page.getByTestId('tour-bubble')).toHaveAttribute('data-live', 'false')
  })

  test('a tool: the intro once, live and chapter steps, ✓ Done kept after reload, and no second intro in another browser', async ({ page, browser }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    const { ids: [a] } = await seedClients(page, 1)
    // The welcome is not what this is about: turn it down first.
    await page.goto('/#clients')
    await page.getByTestId('tour-card').getByRole('button', { name: 'Skip for now' }).click()
    await page.goto(`/#tool-${a}-brief`)
    await expect(page.getByTestId('tool-page')).toBeVisible()

    const intro = page.getByTestId('tour-intro')
    await expect(intro).toContainText('New to Brief Maker?')
    await expect(intro.getByRole('button', { name: 'Show me around' })).toBeVisible()
    await expect(intro.getByRole('button', { name: 'Become a pro' })).toBeVisible()
    await expect(intro.getByRole('button', { name: 'Not now' })).toBeVisible()
    await intro.getByRole('button', { name: 'Show me around' }).click()

    // Step 1 is live on "New brief".
    await expect(label(page)).toHaveText('STEP 1 OF 11')
    await expect(page.getByTestId('tour-bubble')).toHaveAttribute('data-live', 'true')
    await spotAround(page, await box(page, 'new-doc'), 'new-doc')
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('tour-overlay')).toHaveCount(0)
    await expect(page.getByTestId('tool-page')).toBeVisible() // the tour never navigated
    await expect(page).toHaveURL(new RegExp(`#tool-${a}-brief$`))

    // Help in a tool is a menu: the basics, and Become a pro with its chapters.
    await page.getByTestId('tour-help').click()
    const menu = page.getByTestId('tour-menu')
    await expect(menu).toContainText('The basics, in 11 steps')
    await expect(menu).toContainText('Every feature, in 6 short chapters')
    await page.getByTestId('tour-menu-pro').click()
    const picker = page.getByTestId('tour-picker')
    await expect(picker).toContainText('Become a pro at Brief Maker')
    await expect(picker.getByTestId('tour-chapter')).toHaveCount(6)
    await expect(picker).not.toContainText('✓ Done')
    await picker.getByTestId('tour-chapter').first().click()
    await expect(label(page)).toHaveText('PRO · ANSWERING NAPKIN’S QUESTIONS · 1 OF 1')
    await expect(page.getByTestId('tour-next')).toHaveText('Done · more chapters')
    await page.getByTestId('tour-next').click()
    await expect(page.getByTestId('tour-picker')).toContainText('✓ Done')
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('tour-picker')).toHaveCount(0)

    // Kept on the server: after a reload the chapter is still done.
    await page.reload()
    await expect(page.getByTestId('tour-help')).toBeVisible()
    await page.getByTestId('tour-help').click()
    await page.getByTestId('tour-menu-pro').click()
    await expect(page.getByTestId('tour-picker').getByTestId('tour-chapter').first()).toContainText('✓ Done')
    await page.keyboard.press('Escape')

    // The same person in another browser: no intro again.
    const other = await browser.newContext({ storageState: await page.context().storageState(), viewport: { width: 1280, height: 800 } })
    const p2 = await other.newPage()
    await p2.goto(`/#tool-${a}-brief`)
    await expect(p2.getByTestId('tool-page')).toBeVisible()
    await expect(p2.getByTestId('tour-help')).toBeVisible()
    await p2.waitForTimeout(1500)
    await expect(p2.getByTestId('tour-intro')).toHaveCount(0)
    await other.close()
  })

  test('inside a document: the highlight is inside the tool’s frame and the frame is never reloaded', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    const { ids: [a], api } = await seedClients(page, 1)
    expect((await page.request.post(`${api}/documents`, { data: { app_id: 'ie.napkin.brief-maker', title: 'Spring brief for Client A', client_id: a } })).status()).toBe(200)
    await page.goto('/#clients')
    await page.getByTestId('tour-card').getByRole('button', { name: 'Skip for now' }).click()
    await page.goto(`/#tool-${a}-brief`)
    await page.getByTestId('tour-intro').getByRole('button', { name: 'Not now' }).click()
    await page.getByTestId('work-item').first().click()
    const frame = page.locator('iframe').first()
    await expect(frame).toBeVisible({ timeout: 30_000 })
    await expect(page.frameLocator('iframe').locator('#prompt')).toBeVisible({ timeout: 30_000 })

    let loads = 0
    page.on('framenavigated', f => { if (f !== page.mainFrame()) loads++ })
    await page.getByTestId('tour-help').click()
    await page.getByTestId('tour-menu-quick').click()
    await expect(label(page)).toHaveText('STEP 1 OF 11') // "Start a brief": its button is on another screen, so a picture
    await expect(page.getByTestId('tour-bubble')).toHaveAttribute('data-live', 'false')
    await expect(page.getByTestId('tour-picture')).toHaveCount(0) // none served: the page stays, dimmed
    await page.getByTestId('tour-next').click()
    await expect(page.getByTestId('tour-bubble')).toContainText('Write the ask')
    await expect(page.getByTestId('tour-bubble')).toHaveAttribute('data-live', 'true')

    // The spotlight is where the frame's own #prompt is, plus the frame's offset.
    const want = (await page.frameLocator('iframe').locator('#prompt').boundingBox())!
    const fb = (await frame.boundingBox())!
    const spot = await box(page, 'tour-spot')
    expect(spot.x).toBeGreaterThanOrEqual(fb.x - 8)
    expect(spot.y).toBeGreaterThanOrEqual(fb.y - 8)
    expect(spot.x + spot.width).toBeLessThanOrEqual(fb.x + fb.width + 8)
    expect(spot.y + spot.height).toBeLessThanOrEqual(fb.y + fb.height + 8)
    await spotAround(page, want, 'prompt')

    // Close: the frame is as it was, and was not loaded again.
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('tour-overlay')).toHaveCount(0)
    await expect(page.frameLocator('iframe').locator('#prompt')).toBeVisible()
    expect(loads, 'the frame was not loaded again').toBe(0)
  })

  for (const [name, w, h] of [['1024x640', 1024, 640], ['phone 390x844', 390, 844]] as const) {
    test(`at ${name}: the bubble fits, stays off its target, and the Help pill keeps clear of Decisions`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h })
      await seedClients(page, 1)
      await page.goto('/#clients')
      // Turn the welcome down to see the page as it is, with the Help pill on it.
      await page.getByTestId('tour-card').getByRole('button', { name: 'Skip for now' }).click()
      const help = await box(page, 'tour-help')
      for (const id of ['decisions', 'bottom-line']) {
        const el = page.getByTestId(id).first()
        if (await el.count() && await el.isVisible()) expect(intersects(help, (await el.boundingBox())!), `tour-help over ${id}`).toBe(false)
      }
      await page.getByTestId('tour-help').click()
      await page.getByTestId('tour-card').getByRole('button', { name: 'Show me around' }).click()
      const vp = { x: 0, y: 0, width: w, height: h }
      for (let step = 2; step <= 6; step++) {
        await expect(label(page)).toHaveText(`STEP ${step} OF 11`)
        const b = await box(page, 'tour-bubble')
        expect(b.x, `bubble left, step ${step}`).toBeGreaterThanOrEqual(-1)
        expect(b.y, `bubble top, step ${step}`).toBeGreaterThanOrEqual(-1)
        expect(b.x + b.width, `bubble right, step ${step}`).toBeLessThanOrEqual(vp.width + 1)
        expect(b.y + b.height, `bubble bottom, step ${step}`).toBeLessThanOrEqual(vp.height + 1)
        if (w < 720) await expect(page.getByTestId('tour-bubble')).toHaveAttribute('data-sheet', 'true')
        else if (await page.getByTestId('tour-bubble').getAttribute('data-live') === 'true') {
          expect(intersects(b, await box(page, 'tour-spot')), `bubble over its target, step ${step}`).toBe(false)
        }
        await page.getByTestId('tour-next').click()
      }
    })
  }
})

test('with the flag off (the main server) there is no Help pill and no tour', async ({ page }) => {
  await page.request.get('/api/session') // the session first, as the other specs here do
  await page.goto('/')
  await expect(page.getByTestId('desk')).toBeVisible()
  await page.waitForTimeout(1500)
  await expect(page.getByTestId('tour-help')).toHaveCount(0)
  await expect(page.getByTestId('tour-card')).toHaveCount(0)
  const r = await page.request.get('/api/me/tours')
  expect(r.status()).toBe(404)
})
