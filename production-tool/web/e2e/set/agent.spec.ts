// The Set agent (features/set-agent.clan test plan), on the in-browser MockRelay (its set_plan answers by the rules from
// the contracts' example festival) with flags.set on: a brief linked into an empty set is laid out in rounds (site,
// units, people, then fix rounds), the proposal arrives as a Booth card with ghosts, one change is unticked, and Apply
// writes the rest as ONE undo step, which one undo takes back. A pinned item is never moved: the engine's refusal shows
// as it is, with Unpin and ask again. With SHOTS=<dir> it saves the card and the ghosts.
import type { Page } from '@playwright/test'
import { expect, test } from '../fixtures'

declare global {
  interface Window {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    __canvas?: any
  }
}

type SetItem = { at?: [number, number]; pinned?: boolean | string[]; pitch?: number; kind?: string }
const setOf = (page: Page, id: string) => page.evaluate((sid) => (window.__pt.doc.get() as unknown as { sets?: Record<string, { v: number; items: Record<string, SetItem> }> }).sets?.[sid] ?? null, id)
const undoLabel = (page: Page) => page.evaluate(() => (window.__pt.doc as { undoLabels?: () => { undo: string | null } }).undoLabels?.().undo ?? null)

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
  await page.waitForTimeout(400)
  await page.screenshot({ path: `${dir}/${name}.png` })
}

const BRIEF = { project_name: 'Summer Fields', single_minded_proposition: 'A festival you can walk end to end in ten minutes.', tone_and_world: ['Bright, open, easy'] }

test('from a brief: the rounds lay out the site, and Apply writes the ticked changes as one undo step', async ({ page }) => {
  await canvasWithSets(page)
  const { briefId } = await page.evaluate((d) => window.__seed.brief(d, 'Summer Fields'), BRIEF)
  const { setId } = await page.evaluate((b) => window.__seed.set({ empty: true, open: true, briefId: b }), briefId)
  const room = page.locator('[data-set-room]')
  // (one button builds from everything linked now: needs.spec.ts; an ask on an empty set still lays it out in rounds)
  await room.getByRole('textbox', { name: 'Tell the Producer what to change…' }).fill('Lay the set out from the brief.')
  await page.keyboard.press('Enter')
  // The rounds show while they run, with Stop; then the proposal.
  const card = room.locator('[data-set-agent="proposal"]')
  await expect(card).toBeVisible({ timeout: 45_000 })
  await expect(card.locator('.sa-rounds li').first()).toHaveText(/^Round 1 · paths and fences/)
  await expect(card.locator('.sa-rounds li')).not.toHaveCount(0)
  // The set itself has not changed: the rounds worked on a copy.
  expect(Object.keys((await setOf(page, setId))!.items)).toHaveLength(0)
  const rows = card.locator('[data-change]')
  const n = await rows.count()
  expect(n).toBeGreaterThan(10)
  await expect(card.getByRole('button', { name: `Apply ${n} changes` })).toBeEnabled()
  // Ghosts over the viewport, and the checks if applied.
  await expect(room.locator('[data-set-ghosts]')).not.toHaveAttribute('data-set-ghosts', '0')
  await expect(card.locator('.sa-delta')).not.toContainText('…', { timeout: 20_000 })
  await shots(page, 'set-agent-proposal')

  // Unticking a path unticks what is placed along it ("needs street").
  const needing = await card.locator('[data-change]').filter({ hasText: 'needs street' }).count()
  await card.locator('[data-change="street"] input[type="checkbox"]').uncheck()
  await expect(card.locator('[data-change="street"] input[type="checkbox"]')).not.toBeChecked()
  const left = n - 1 - needing
  await expect(card.getByRole('button', { name: `Apply ${left} changes` })).toBeEnabled()
  await shots(page, 'set-agent-unticked')

  await card.getByRole('button', { name: `Apply ${left} changes` }).click()
  await expect.poll(async () => Object.keys((await setOf(page, setId))!.items).length).toBe(left)
  const items = (await setOf(page, setId))!.items
  expect(items.street).toBeUndefined()
  expect(Object.values(items).some((it) => it.pinned)).toBe(false)
  await expect.poll(() => undoLabel(page)).toBe(`Apply the Producer's proposal (${left} changes)`)
  await expect(room.getByText(`Applied ${left} of ${n} · by you`)).toBeVisible()
  await shots(page, 'set-agent-applied')

  // One undo takes the whole proposal back.
  await page.locator('[data-set-viewport]').focus()
  await page.keyboard.press('Control+z')
  await expect.poll(async () => Object.keys((await setOf(page, setId))!.items).length).toBe(0)
})

test('a pinned item never moves: the refusal shows as the engine says it, and the rest applies', async ({ page }) => {
  await canvasWithSets(page)
  const { setId } = await page.evaluate(() => window.__seed.set({ open: true }))
  const room = page.locator('[data-set-room]')
  await expect(room.locator('[data-item="bar"]')).toBeVisible({ timeout: 20_000 })
  // The person pins the bar.
  await room.locator('[data-item="bar"]').click()
  await page.locator('[data-set-viewport]').focus()
  await page.keyboard.press('p')
  await expect.poll(async () => (await setOf(page, setId))!.items.bar!.pinned).toBeTruthy()
  const bar = (await setOf(page, setId))!.items.bar!.at
  const pitch = (await setOf(page, setId))!.items.food!.pitch
  await page.keyboard.press('Escape')

  // `/` puts the cursor in the Ask box.
  await page.keyboard.press('/')
  await expect(room.getByRole('textbox', { name: 'Tell the Producer what to change…' })).toBeFocused()
  await page.keyboard.type('Widen the food aisles and give the bar room.')
  await page.keyboard.press('Enter')
  const card = room.locator('[data-set-agent="proposal"]')
  await expect(card).toBeVisible({ timeout: 45_000 })
  const refused = card.locator('[data-refused="bar"]')
  await expect(refused).toContainText('"bar" is pinned')
  await expect(refused.getByRole('button', { name: 'Unpin “bar” and ask again' })).toBeVisible()
  await expect(card.locator('[data-change="bar"]')).toHaveCount(0)
  await shots(page, 'set-agent-refused')

  const apply = card.getByRole('button', { name: /^Apply \d+ changes?$/ })
  await apply.click()
  await expect.poll(async () => (await setOf(page, setId))!.items.food!.pitch).not.toBe(pitch)
  expect((await setOf(page, setId))!.items.bar!.at).toEqual(bar)
  expect((await setOf(page, setId))!.items.main!.pinned).toBe(true)
  await page.locator('[data-set-viewport]').focus()
  await page.keyboard.press('Control+z')
  await expect.poll(async () => (await setOf(page, setId))!.items.food!.pitch).toBe(pitch)
})

test('a check offers Ask the Producer; a proposal the set moved past cannot be applied and offers Ask again', async ({ page }) => {
  await canvasWithSets(page)
  const { setId } = await page.evaluate(() => window.__seed.set({ open: true }))
  const room = page.locator('[data-set-room]')
  const ask = room.locator('.sd-row').getByRole('button', { name: 'Ask the Producer' }).first()
  await expect(ask).toBeVisible({ timeout: 20_000 })
  await ask.click()
  const card = room.locator('[data-set-agent="proposal"]')
  await expect(card).toBeVisible({ timeout: 45_000 })
  // Someone moves the gate meanwhile: the set's version moves on.
  const v = (await setOf(page, setId))!.v
  await room.locator('[data-item="gate"]').click()
  await page.locator('[data-set-viewport]').focus()
  await page.keyboard.press('ArrowLeft')
  await expect.poll(async () => (await setOf(page, setId))!.v).toBeGreaterThan(v)
  await expect(card.getByText(/The set changed since the Producer proposed this/)).toBeVisible()
  await expect(card.getByRole('button', { name: /^Apply / })).toBeDisabled()
  await expect(card.getByRole('button', { name: /^Ask again on v\d+$/ })).toBeVisible()
  await shots(page, 'set-agent-stale')
})
