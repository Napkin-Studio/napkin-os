// Names and kinds of dropped pictures (UAT 2026-12-21, #552 and #526): a picture takes its name from its file, its kind can
// be changed on the name it has, and Remove name saves on a picture that feeds something.
import type { Page } from '@playwright/test'
import { expect, test } from '../fixtures'

declare global {
  interface Window {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    __canvas?: any
  }
}

interface Ref { id: string; key: string; variant: string; role: string; node?: string }
const refs = (page: Page) => page.evaluate(() => Object.values(window.__pt.doc.get().refs as Record<string, Ref>).map((r) => [`${r.key}_${r.variant}`, r.role]).sort())

async function drop(page: Page, names: string[]) {
  await page.goto('/')
  await page.waitForFunction(() => !!window.__seed, null, { timeout: 30_000 })
  await page.evaluate(() => window.__seed.canvas())
  await page.waitForFunction(() => !!window.__canvas)
  await page.evaluate(async (names) => {
    const dt = new DataTransfer()
    for (const [i, n] of names.entries()) {
      const o = new OffscreenCanvas(400, 300)
      const g = o.getContext('2d')!
      g.fillStyle = `hsl(${i * 70} 60% 50%)`
      g.fillRect(0, 0, 400, 300)
      dt.items.add(new File([await o.convertToBlob({ type: 'image/png' })], n, { type: 'image/png' }))
    }
    const t = document.elementFromPoint(720, 420)!
    for (const type of ['dragover', 'drop']) t.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, clientX: 720, clientY: 420, dataTransfer: dt }))
  }, names)
  await expect.poll(() => page.evaluate(() => window.__canvas.elements().filter((e: { customData?: { kind?: string } }) => e.customData?.kind === 'pic').length)).toBe(names.length)
}

test('dropped files name their pictures; a kind is changed on the name; Remove name saves on a linked one', async ({ page }) => {
  await drop(page, ['site-plan-2026.png', 'bridge render.png', 'IMG_0412.png'])
  await expect.poll(() => refs(page)).toEqual([['bridgerender_main', 'other'], ['siteplan2026_main', 'site_map']])

  // The second picture alone: its kind is in its bar, and changes on the name it has.
  await page.evaluate(() => {
    const r = Object.values(window.__pt.doc.get().refs as Record<string, Ref>).find((x) => x.key === 'bridgerender')!
    window.__canvas.select(window.__canvas.elements().filter((e: { customData?: { id?: string } }) => e.customData?.id === r.node).map((e: { id: string }) => e.id))
  })
  await page.getByRole('button', { name: 'other', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Rename @bridgerender_main' })).toBeVisible()
  await page.getByRole('button', { name: 'More…' }).click()
  await page.getByRole('radio', { name: 'plan or drawing' }).click()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect.poll(() => refs(page)).toEqual([['bridgerender_main', 'layout'], ['siteplan2026_main', 'site_map']])

  // It feeds a storyboard; its name still comes off, and the document keeps the change.
  await page.getByRole('button', { name: '+ Node' }).click()
  await page.getByRole('menuitem', { name: /^Storyboard/ }).click()
  await expect(page.locator('.bl-cardbox[data-node="storyboard"]')).toHaveCount(1)
  const node = await page.evaluate(async () => {
    const d = window.__pt.doc.get()
    const r = Object.values(d.refs as Record<string, Ref>).find((x) => x.key === 'bridgerender')!
    const from = window.__canvas.elements().find((e: { customData?: { id?: string } }) => e.customData?.id === r.node)
    const to = window.__canvas.elements().find((e: { customData?: { kind?: string } }) => e.customData?.kind === 'storyboard')
    const { linkNodes } = await import('/src/canvas/nodes/nodes.ts' as string)
    const { updateDoc } = await import('/src/doc/store.ts' as string)
    await linkNodes(window.__canvas, d, from, to, (l: { id: string }) => updateDoc(window.__pt.doc, (x: { links: Record<string, unknown> }) => { x.links[l.id] = l }, 'link'))
    window.__canvas.select([from.id])
    return r.id
  })
  const linked = () => page.evaluate((id) => Object.values(window.__pt.doc.get().links as Record<string, { from: { id: string } }>).filter((l) => l.from.id === id).length, node)
  await expect.poll(linked).toBe(1)
  await page.getByRole('button', { name: 'Remove name' }).click()
  await expect.poll(() => refs(page)).toEqual([['siteplan2026_main', 'site_map']])
  await page.evaluate(() => window.__pt.doc.flush())
  await expect(page.locator('.storenote')).toHaveCount(0)
  expect(await refs(page)).toEqual([['siteplan2026_main', 'site_map']])
  expect(await linked()).toBe(0)
})
