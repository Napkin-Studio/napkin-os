// Camera moves, a shot per phase, the date scrubber and the checks of a phase (features/set-phases-more.clan), on the
// in-browser mock relay: festival v2 with dated phases. In Shots a shot is set to show Build (the room shows Build);
// Ask for a move fills the ask box; the Producer's move comes back as one row "Move for …" and Apply writes it; the
// plan draws the shot's camera and its move, and Play on the plan runs a marker along it; Look through plays the move
// with a time slider and Esc stops it before stepping out; the scrubber shows the phase standing on a day; asked in a
// phase, the card says "Checked in Build". With SHOTS=<dir> it saves screenshots.
import type { Page } from '@playwright/test'
import { expect, test } from '../fixtures'

test.use({ launchOptions: { args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] } })
test.setTimeout(240_000)

type Cam = { name?: string; phase?: string; pos?: number[] }
type SetDoc = { cameras?: Record<string, Cam>; camera_paths?: Record<string, { camera: string; keys: { t: number; pos: number[] }[] }> }
const setOf = (page: Page, setId: string) => page.evaluate((s) => (window.__pt.doc.get() as unknown as { sets: Record<string, SetDoc> }).sets[s]!, setId)
const shots = async (page: Page, name: string) => { if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }) }

async function room(page: Page) {
  await page.goto('/')
  await page.waitForFunction(() => !!window.__seed, null, { timeout: 30_000 })
  await page.evaluate(() => window.__seed.canvas())
  await page.waitForFunction(() => !!window.__canvas)
  await page.evaluate(() => window.__pt.ui.update((u: { configChoice: string }) => { u.configChoice = 'allon' }, 'e2e'))
  const { setId } = await page.evaluate(() => window.__seed.set({ open: true }))
  const r = page.locator('[data-set-room]')
  await expect(r.locator('[data-item="bar"]')).toBeVisible({ timeout: 30_000 })
  // dated phases, as the person would give them in Edit
  await page.evaluate(async (id) => {
    await window.__pt.doc.change((x: Record<string, Record<string, { phases?: unknown }>>) => {
      x.sets[id]!.phases = {
        build: { rank: 'a', name: 'Build', start: '2027-06-07', end: '2027-06-10' },
        show: { rank: 'b', name: 'Show', start: '2027-06-12', end: '2027-06-14' },
        dismantle: { rank: 'c', name: 'Dismantle', start: '2027-06-15', end: '2027-06-16' },
      }
    }, { action: 'set the phases' })
  }, setId)
  return { setId, r }
}

test('a shot shows a phase, the Producer adds its move, Play runs it on the plan and in Look through', async ({ page }) => {
  const { setId, r } = await room(page)
  await page.keyboard.press('3')
  await expect(r.getByRole('tab', { name: /Shots/ })).toHaveAttribute('aria-selected', 'true')
  const first = r.locator('[data-shot]').first()
  const camId = (await first.getAttribute('data-shot'))!
  await first.click()
  const insp = r.locator(`[data-shot-inspector="${camId}"]`)
  await expect(insp).toBeVisible()
  await expect(first.locator('[data-shot-shows]')).toHaveText('Shows All')
  await expect(r.locator('[data-shot-marks]')).toBeVisible()

  // Shows Build: written on the camera, the room shows Build, the row says so
  await insp.getByRole('radio', { name: 'Build' }).click()
  await expect.poll(async () => (await setOf(page, setId)).cameras![camId]!.phase).toBe('build')
  await expect(r.locator('[data-set-phases]')).toHaveAttribute('data-set-phases', 'build')
  await expect(first.locator('[data-shot-shows]')).toHaveText('Shows Build')

  // No move yet: Ask for a move fills the ask box and puts the cursor there
  await expect(insp.locator('[data-shot-move-group="none"]')).toBeVisible()
  await insp.getByRole('button', { name: 'Ask for a move' }).click()
  const box = r.getByRole('textbox', { name: 'Tell the Producer what to change…' })
  await expect(box).toBeFocused()
  await expect(box).toHaveValue(/^A camera move for the .+ shot: $/)
  await shots(page, 'set-moves-ask')
  await page.keyboard.type('a slow drone rise')
  await page.keyboard.press('Enter')

  // One row on the card, checked in Build; Apply writes the move
  const card = r.locator('[data-set-agent="proposal"]')
  await expect(card).toBeVisible({ timeout: 45_000 })
  await expect(card.locator('[data-set-agent-phase="build"]')).toHaveText('Checked in Build')
  await expect(card.locator('.sa-rounds li').first()).toContainText('Round 1 · in Build')
  const row = card.locator('[data-change^="@move:"]')
  await expect(row).toHaveCount(1)
  await expect(row).toContainText(/Move for .+8 s · 5 keys · (rises|falls)/)
  await shots(page, 'set-moves-card')
  await card.getByRole('button', { name: 'Apply 1 change' }).click()
  await expect.poll(async () => Object.values((await setOf(page, setId)).camera_paths ?? {}).filter((m) => m.camera === camId).length).toBe(1)

  // The row and the inspector show the move; Play on the plan runs a marker along it, Stop ends it
  await expect(first.locator('[data-shot-has-move]')).toHaveText('↗ move 8 s')
  await expect(insp.locator('[data-move-words]')).toContainText(/8 s · 5 keys · (rises|falls)/)
  await expect(r.locator('[data-shot-move]')).toBeVisible()
  await insp.getByRole('button', { name: '▶ Play on the plan' }).click()
  await expect(r.locator('[data-shot-play]')).toBeVisible()
  await shots(page, 'set-moves-play-plan')
  await insp.getByRole('button', { name: '❚❚ Stop' }).click()
  await expect(r.locator('[data-shot-play]')).toHaveCount(0)

  // Look through: Play, the time goes on; Esc stops the move, the next Esc steps out
  await insp.getByRole('button', { name: 'Look through' }).click()
  const look = r.locator(`[data-look-through="${camId}"]`)
  await expect(look).toBeVisible()
  await expect(look.locator('[data-look-phase]')).toHaveText('Shows Build: only what stands then')
  await expect(look).toHaveAttribute('data-state', 'ready', { timeout: 60_000 })
  await look.locator('[data-look-play]').click()
  await expect.poll(async () => Number(((await look.locator('[data-look-time]').textContent()) ?? '0').split(' ')[0])).toBeGreaterThan(0)
  await shots(page, 'set-moves-look-play')
  await page.keyboard.press('Escape')
  await expect(look).toBeVisible()
  await expect(look.locator('[data-look-time]')).toHaveText('0 / 8 s')
  await page.keyboard.press('Escape')
  await expect(look).toHaveCount(0)

  // Remove takes the move out (one undo puts it back)
  await insp.getByRole('button', { name: 'Remove' }).click()
  await expect.poll(async () => Object.keys((await setOf(page, setId)).camera_paths ?? {}).length).toBe(0)
  await page.locator('[data-set-viewport]').focus()
  await page.keyboard.press('Control+z')
  await expect.poll(async () => Object.keys((await setOf(page, setId)).camera_paths ?? {}).length).toBe(1)
})

test('the date scrubber shows the phase standing on a day', async ({ page }) => {
  const { r } = await room(page)
  const scrub = r.locator('.sv-scrub')
  await expect(scrub).toBeVisible()
  await expect(scrub.locator('[data-set-scrubday]')).toHaveText('Drag to pick a day')
  const range = scrub.locator('input[type="range"]')
  const day = (iso: string) => String(Math.round(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 86400000))
  await range.fill(day('2027-06-08'))
  await expect(r.locator('[data-set-phases]')).toHaveAttribute('data-set-phases', 'build')
  await expect(scrub.locator('[data-set-scrubday]')).toHaveText('Tue 8 Jun · Build')
  await range.fill(day('2027-06-11'))
  await expect(scrub.locator('[data-set-scrubday]')).toHaveText('Fri 11 Jun · after Build')
  await range.fill(day('2027-06-13'))
  await expect(r.locator('[data-set-phases]')).toHaveAttribute('data-set-phases', 'show')
  await shots(page, 'set-moves-scrubber')
})
