// The whole brief and its pictures for the Set's Producer (features/producer-whole-brief.clan), on the in-browser
// MockRelay: a made-up brief with objectives, a budget figure and three named pictures is linked to an empty set; the
// Refs tab lists the pictures under From the brief, and the Ask's first round carries brief.whole and the three pictures
// as refs from the brief. With SHOTS=<dir> it saves the Refs tab.
import { expect, test } from '../fixtures'

test('an Ask carries the whole brief and its named pictures as pictures', async ({ page }) => {
  await page.goto('/')
  await page.waitForFunction(() => !!window.__seed, null, { timeout: 30_000 })
  await page.evaluate(() => window.__seed.canvas())
  await page.waitForFunction(() => !!(window as unknown as { __canvas?: unknown }).__canvas)
  await page.evaluate(() => window.__pt.ui.update((u: { configChoice: string }) => { u.configChoice = 'allon' }, 'e2e'))
  const hashes = await page.evaluate(() => window.__seed.pictures(['#a0522d', '#f5deb3', '#4682b4']))
  const data = {
    project_name: 'Quay Market',
    single_minded_proposition: 'The slowest market on the quay.',
    objectives: { commercial: 'Lift footfall by 12% over the two weekends.' },
    budget_and_scope: { value: 'Build budget EUR 80,000 all in; 24 stalls of 3 x 3 m.' },
    mandatories: ['Keep the fire lane 6 m wide'],
    reference_assets: [
      { type: 'image', name: 'stall.png', path: 'human/assets/stall.png', label: 'stall.png', sha256: hashes[0], media_type: 'image/png', caption: 'Timber stall front', role: 'material' },
      { type: 'image', name: 'canvas.png', path: 'human/assets/canvas.png', label: 'canvas.png', sha256: hashes[1], media_type: 'image/png', caption: 'Cream canvas roofs', role: 'colour' },
      { type: 'image', name: 'quay.png', path: 'human/assets/quay.png', label: 'quay.png', sha256: hashes[2], media_type: 'image/png', caption: 'The quay at dusk', role: 'mood' },
    ],
  }
  const { briefId } = await page.evaluate((d) => window.__seed.brief(d, 'Quay Market'), data)
  await page.evaluate((b) => window.__seed.set({ empty: true, open: true, briefId: b }), briefId)
  // What goes to the relay, as it goes.
  await page.evaluate(() => {
    const relay = window.__pt.relay
    const create = relay.createJob.bind(relay)
    const w = window as unknown as { __sent: unknown[] }
    w.__sent = []
    relay.createJob = (req: unknown) => { w.__sent.push(JSON.parse(JSON.stringify(req))); return create(req) }
  })
  const room = page.locator('[data-set-room]')
  await room.getByRole('tab', { name: /Refs/ }).or(room.getByRole('button', { name: /^Refs/ })).first().click()
  const group = room.locator('[data-group="brief"]')
  await expect(group).toContainText('From the brief')
  await expect(group.locator('.sl-ref')).toHaveCount(3)
  await expect(group).toContainText('Timber stall front')
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/brief-whole-refs.png` })

  await room.getByRole('textbox', { name: 'Tell the Producer what to change…' }).fill('Lay the set out from the brief.')
  await page.keyboard.press('Enter')
  await expect.poll(() => page.evaluate(() => (window as unknown as { __sent: { op: string }[] }).__sent.filter((r) => r.op === 'set_plan').length), { timeout: 45_000 }).toBeGreaterThan(0)
  const first = await page.evaluate(() => (window as unknown as { __sent: { op: string; input: { brief?: { whole?: { parts: { path: string; text: string }[] } }; setPlan: { refs?: { from?: string; role: string; name: string }[] } } }[] }).__sent.find((r) => r.op === 'set_plan')!)
  const parts = first.input.brief!.whole!.parts
  expect(parts.map((p) => p.path)).toEqual(expect.arrayContaining(['objectives.commercial', 'budget_and_scope']))
  expect(parts.find((p) => p.path === 'budget_and_scope')!.text).toContain('EUR 80,000')
  const fromBrief = (first.input.setPlan.refs ?? []).filter((r) => r.from === 'brief')
  expect(fromBrief.map((r) => [r.name, r.role])).toEqual([['Timber stall front', 'texture'], ['Cream canvas roofs', 'colour'], ['The quay at dusk', 'style']])
})
