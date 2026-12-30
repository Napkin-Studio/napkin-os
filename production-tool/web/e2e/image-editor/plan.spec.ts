// Make N changes (features/claude-layer.clan item 11): two masks, each with its own words, are planned in one call and
// run straight through on the MockRelay (its passthrough plan: one step per mask). The Fill button reads "Make 2
// changes"; the plan row says how it will run; each step lands as a row and Apply saves them. One mask alone is a Fill
// as before. Nothing here reaches a relay or a paid service.
import type { Page } from '@playwright/test'
import { editRows, expect, openEditor, session, stroke, test } from '../fixtures'

async function maskWithWords(page: Page, from: [number, number], to: [number, number], words: string) {
  await stroke(page, from, to, 16)
  await page.locator('#ie-fill').fill(words)
}

test('two worded masks: Make 2 changes, one plan row, two step rows run through, then Apply', async ({ page }) => {
  const seeded = await openEditor(page, { mockDelay: 1200 })
  await page.keyboard.press('b')
  await page.locator('.ie-actseg').getByRole('button', { name: 'Fill area', exact: true }).click()
  await maskWithWords(page, [0.15, 0.3], [0.35, 0.3], 'a red scarf')
  // One worded mask: the Fill button, as before.
  await expect(page.locator('.ie-action').getByRole('button', { name: 'Fill', exact: true })).toBeVisible()
  await page.locator('.ie-strip').getByRole('button', { name: 'New mask' }).click()
  await maskWithWords(page, [0.6, 0.7], [0.8, 0.7], 'a blue hat')
  // Switching masks shows each one's own words.
  await page.locator('.ie-elist > li', { hasText: 'Mask 1' }).locator('.ie-ebody').click()
  await expect(page.locator('#ie-fill')).toHaveValue('a red scarf')
  await expect(page.locator('.ie-elist > li', { hasText: 'Mask 2' })).toContainText('a blue hat · not sent')

  const make = page.locator('.ie-action').getByRole('button', { name: 'Make 2 changes' })
  await expect(make).toBeVisible()
  await make.click()
  const tray = page.getByRole('dialog')
  await expect(tray).toContainText('Mask 1 · a red scarf')
  await expect(tray).toContainText('Mask 2 · a blue hat')
  await expect(tray).toContainText('Dex plans it: one pass or steps')
  await expect(tray).not.toContainText(/\$|credit/i)
  await tray.getByRole('button', { name: 'Make 2 changes' }).click()

  // One plan job, then its steps, straight through.
  await expect.poll(async () => (await editRows(page)).find((r) => r.startsWith('3 Plan') || r.includes('Plan ·')) ?? '', { timeout: 20_000 }).toContain('Plan · 2 steps')
  await expect.poll(async () => (await editRows(page)).filter((r) => /Step \d · Mask \d/.test(r) && r.includes('ready')).length, { timeout: 40_000 }).toBe(2)
  const rows = await editRows(page)
  expect(rows.some((r) => r.includes('Step 1 · Mask 1: "a red scarf"'))).toBe(true)
  expect(rows.some((r) => r.includes('Step 2 · Mask 2: "a blue hat"'))).toBe(true)
  // Each step was a region_edit with `planned`, on the plan's model as the pick.
  const steps = await page.evaluate((id) => {
    const s = window.__pt.ui.get().imageEdits[id]
    return s.edits.filter((e: { plan?: unknown }) => e.plan).map((e: { jobId: string }) => window.__pt.ui.get().jobs[e.jobId]?.request)
  }, seeded.frameId)
  expect(steps).toHaveLength(2)
  for (const r of steps) {
    expect(r.op).toBe('region_edit')
    expect(r.input.planned.step).toBeGreaterThan(0)
    expect(r.modelChoice).toBeTruthy()
    expect(r.autoModel).toBeUndefined()
  }

  // One decision in History, Dex's: the plan and its words.
  await expect.poll(() => page.evaluate(async () => {
    const chain = await window.__pt.doc.chain?.()
    return (chain ?? []).some((e: { action: string; agent?: string }) => e.action === 'planned 2 changes in 2 steps')
  }), { timeout: 10_000 }).toBe(true)

  // Apply saves both changes as v2.
  await page.getByRole('button', { name: 'Apply as new version' }).click()
  await expect.poll(async () => (await session(page, seeded.frameId)).edits.length).toBe(0)
  const v = await page.evaluate((shotId) => { const d = window.__pt.doc.get(); return d.frames[d.shots[shotId].pick.current].version }, seeded.shotId)
  expect(v).toBe(2)
})

test('a removal marked with another worded mask goes in the plan, one pass when the words say so', async ({ page }) => {
  await openEditor(page, { mockDelay: 800 })
  await page.keyboard.press('b')
  await page.locator('.ie-actseg').getByRole('button', { name: 'Fill area', exact: true }).click()
  await maskWithWords(page, [0.15, 0.3], [0.35, 0.3], 'warmer evening light #onepass')
  await page.locator('.ie-strip').getByRole('button', { name: 'New mask' }).click()
  await stroke(page, [0.6, 0.7], [0.8, 0.7], 16)
  await page.locator('.ie-actseg').getByRole('button', { name: 'Remove', exact: true }).click()
  await page.getByRole('button', { name: 'Add to the changes' }).click()
  await page.locator('.ie-action').getByRole('button', { name: 'Make 2 changes' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Make 2 changes' }).click()
  await expect.poll(async () => (await editRows(page)).join('\n'), { timeout: 20_000 }).toContain('Plan · one pass on')
  await expect.poll(async () => (await editRows(page)).filter((r) => r.includes('One pass:') && r.includes('ready')).length, { timeout: 30_000 }).toBe(1)
})

// UAT 2026-12-07: step rows with long words ran past the Booth's edge at 1440. Each row stays inside the Edits section, its
// words cut with an ellipsis (the whole label is its title), at the laptop and desktop widths.
for (const width of [1280, 1440]) {
  test(`step rows with long words stay inside the Booth at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 800 })
    await openEditor(page, { mockDelay: 300 })
    await page.keyboard.press('b')
    await page.locator('.ie-actseg').getByRole('button', { name: 'Fill area', exact: true }).click()
    await maskWithWords(page, [0.15, 0.3], [0.35, 0.3], 'A tall cream gable-top oat milk carton, slightly turned, with the same green band and lettering as before')
    await page.locator('.ie-strip').getByRole('button', { name: 'New mask' }).click()
    await maskWithWords(page, [0.6, 0.7], [0.8, 0.7], 'Repaint this whole area so it clearly changes: a sprig of golden oat stalks lying across the cream panel')
    await page.locator('.ie-action').getByRole('button', { name: 'Make 2 changes' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Make 2 changes' }).click()
    await expect.poll(async () => (await editRows(page)).filter((r) => /Step \d · Mask \d/.test(r) && r.includes('ready')).length, { timeout: 40_000 }).toBe(2)
    const box = (await page.locator('.ie-edits').boundingBox())!
    for (const li of await page.locator('.ie-elist > li').all()) {
      const b = (await li.boundingBox())!
      expect(b.x + b.width).toBeLessThanOrEqual(box.x + box.width + 1)
    }
    const step = page.locator('.ie-elist > li', { hasText: 'Step 1 · Mask 1' })
    await expect(step.locator('.ie-ebody')).toHaveAttribute('title', /A tall cream gable-top oat milk carton/)
    const undo = (await step.locator('.ie-undo').boundingBox())!
    expect(undo.x + undo.width).toBeLessThanOrEqual(box.x + box.width + 1) // its undo is on the row, not past the edge
    await page.locator('.ie-edits').screenshot({ path: test.info().outputPath(`edits-${width}.png`) })
  })
}
