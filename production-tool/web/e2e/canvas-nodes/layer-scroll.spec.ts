// The cards on the canvas stay on their nodes (UAT 2026-12-21, #540 and #524): the card layer was a box that could still
// be scrolled (overflow: hidden), so a focus or a scroll into view in a card near the edge moved every card off its node.
// The Storyboard was then missing where its links and bar pointed, and a click on the card as drawn hit empty canvas.
import type { Page } from '@playwright/test'
import { expect, test } from '../fixtures'

declare global {
  interface Window {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    __canvas?: any
  }
}

/** A project on the canvas with a new Storyboard whose card runs off the bottom of the view. */
async function storyboardAtTheEdge(page: Page): Promise<string> {
  await page.goto('/?mockDelay=1500')
  await page.waitForFunction(() => !!window.__seed, null, { timeout: 30_000 })
  await page.evaluate(() => window.__seed.canvas())
  await page.waitForFunction(() => !!window.__canvas)
  await page.getByRole('button', { name: '+ Node' }).click()
  await page.getByRole('menuitem', { name: /^Storyboard/ }).click()
  const card = page.locator('.bl-cardbox[data-node="storyboard"]')
  await expect(card).toHaveCount(1)
  const id = (await card.getAttribute('data-el'))!
  await placeTop(page, id, 150)
  return id
}

/** Pans so the node's top is `up` px above the bottom of the canvas (below it when negative). */
const placeTop = (page: Page, id: string, up: number) => page.evaluate(([el, up]) => {
  const c = window.__canvas
  const e = c.elements().find((x: { id: string }) => x.id === el)
  const v = c.view()
  const h = document.querySelector('.node-layer')!.clientHeight
  c.setViewport({ scrollX: 300 / v.zoom - e.x, scrollY: (h - up) / v.zoom - e.y })
}, [id, up] as [string, number])

/** How far the Storyboard's card is drawn from its node on the canvas (page pixels). */
const adrift = (page: Page, id: string) => page.evaluate((el) => {
  const c = window.__canvas
  const e = c.elements().find((x: { id: string }) => x.id === el)
  const at = c.sceneToViewport({ x: e.x, y: e.y }, c.view())
  const r = document.querySelector(`.bl-cardbox[data-el="${el}"]`)!.getBoundingClientRect()
  return Math.round(Math.hypot(r.left - at.x, r.top - at.y))
}, id)

const cardOf = (page: Page) => page.locator('.bl-cardbox[data-node="storyboard"]')
const settled = (page: Page, id: string) => expect.poll(() => adrift(page, id)).toBe(0)

/** Types the ad in a line in the card and picks "Plan shots from the line", all from the keyboard. */
async function planFromTheLine(page: Page, line: string) {
  await cardOf(page).locator('textarea').focus()
  await page.keyboard.type(line)
  await page.keyboard.press('Enter')
  const plan = page.getByRole('button', { name: /Plan shots from the line/ })
  await plan.waitFor()
  await plan.focus()
}
const planState = (page: Page) => page.evaluate(() => Object.values(window.__pt.doc.get().jobs as Record<string, { op: string; state: string }>).find((j) => j.op === 'shot_list')?.state)

test('#540: typing the line and planning from it leaves the Storyboard on its node', async ({ page }) => {
  const id = await storyboardAtTheEdge(page)
  await settled(page, id)
  await planFromTheLine(page, 'A kettle boils in an empty kitchen')
  await settled(page, id)
  await page.keyboard.press('Enter')
  await expect.poll(() => planState(page)).toBeTruthy()
  await settled(page, id)
})

test('#524: showing the waiting question brings the canvas to it, and the Storyboard still takes a click', async ({ page }) => {
  const id = await storyboardAtTheEdge(page)
  await settled(page, id)
  await planFromTheLine(page, 'A kettle boils [ask]')
  await page.keyboard.press('Enter')
  await expect.poll(() => planState(page), { timeout: 20_000 }).toBe('needs_input')
  // The person moves on: the Storyboard and its question are just below the view. Decisions, then Open on the question.
  await placeTop(page, id, -200)
  await page.getByRole('button', { name: /^Decisions/ }).click()
  await page.locator('.dtree-drawer').getByRole('button', { name: 'Open', exact: true }).first().click()
  await expect(page.locator('.nl-ask button').first()).toBeInViewport()
  await settled(page, id)
  // A click on the card as drawn selects its node: the bar comes, over it.
  await page.evaluate(() => window.__canvas.select([]))
  const head = (await cardOf(page).locator('.bl-cardhead').boundingBox())!
  await page.mouse.click(head.x + head.width / 2, head.y + head.height / 2)
  await expect.poll(() => page.evaluate(() => window.__canvas.view().selectedIds as string[])).toEqual([id])
})
