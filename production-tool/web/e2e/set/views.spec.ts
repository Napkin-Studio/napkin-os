// Shots and views (features/set-views.clan test plan), on the in-browser mock relay with flags.set on: festival v2 in
// the room's Shots workspace lists its cameras as shots; + Shot from this view (C) saves one; Send views to Storyboard
// makes each shot's still in the browser (WebGL on SwiftShader), uploads it with relay.upload and lands it as a
// `layout` ref named set_<camera>, in sets[id].views, with the set linked into the storyboard, whose card then shows
// the set as an input; look-through moves a camera; the node's selection bar sends too. B5: the same document and
// camera give the same pixels whatever was shot before. With SHOTS=<dir> it saves screenshots.
import type { Page } from '@playwright/test'
import { expect, test } from '../fixtures'

declare global {
  interface Window {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    __canvas?: any
  }
}

// WebGL in headless Chromium: SwiftShader, as the engine's own suites run (set-engine/harness/README.md).
test.use({
  launchOptions: {
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
    ...(process.env.E2E_CHROMIUM ? { executablePath: process.env.E2E_CHROMIUM } : {}),
  },
})
test.setTimeout(240_000)

type Doc = {
  sets?: Record<string, { name?: string; cameras?: Record<string, { pos?: number[]; look?: number[]; name?: string }>; views?: Record<string, { ref: string; at: string }> }>
  refs: Record<string, { key: string; variant: string; role: string; asset?: string }>
  links: Record<string, { from: { kind: string; id: string }; to: { kind: string; id: string }; role: string }>
  assets: Record<string, { w?: number; h?: number; origin?: string }>
  storyboards: Record<string, { id: string; title?: string }>
}
const docOf = (page: Page) => page.evaluate(() => window.__pt.doc.get() as unknown) as Promise<Doc>

async function canvasWithSets(page: Page) {
  await page.goto('/')
  await page.waitForFunction(() => !!window.__seed, null, { timeout: 30_000 })
  await page.evaluate(() => window.__seed.canvas())
  await page.waitForFunction(() => !!window.__canvas)
  await page.evaluate(() => window.__pt.ui.update((u: { configChoice: string }) => { u.configChoice = 'allon' }, 'e2e'))
}

/** A storyboard on the canvas (+ Node › Storyboard): a new project has none. */
async function addStoryboard(page: Page) {
  await page.getByRole('button', { name: '+ Node' }).click()
  await page.getByRole('menuitem', { name: /^Storyboard/ }).click()
  await expect.poll(async () => Object.keys((await docOf(page)).storyboards ?? {}).length).toBeGreaterThan(0)
}

async function shots(page: Page, name: string) {
  const dir = process.env.SHOTS
  if (!dir) return
  await page.waitForTimeout(300)
  await page.screenshot({ path: `${dir}/${name}.png` })
}

/** The set's views, their refs and its links, read from the document. */
async function viewsOf(page: Page, setId: string) {
  const d = await docOf(page)
  const set = d.sets?.[setId]
  const views = Object.entries(set?.views ?? {}).map(([cam, v]) => ({ cam, ...v, ref: d.refs[v.ref], asset: d.assets[d.refs[v.ref]?.asset ?? ''] }))
  const links = Object.values(d.links).filter((l) => l.from.kind === 'set' && l.from.id === setId)
  return { views, links, d }
}

test('B5: the same document and camera give the same pixels, whatever was shot before', async ({ page }) => {
  await canvasWithSets(page)
  const { setId } = await page.evaluate(() => window.__seed.set())
  const r = await page.evaluate(async (sid) => {
    const studio = await import('/src/set/views/studio.ts' as string)
    const plan = await import('/src/set/views/plan.ts' as string)
    const shotsMod = await import('/src/set/views/shots.ts' as string)
    const set = window.__pt.doc.get().sets[sid]
    const p = plan.studioPlan(set)
    const aspect = (id: string) => shotsMod.aspectOf(set.cameras[id])
    const a = new studio.Studio()
    const built = await a.prepare(p, {}, 'k')
    const h = async (s: { hash(c: string, a: number): Promise<string | null> }, id: string) => s.hash(id, aspect(id))
    const first = await h(a, 'gate')
    const main1 = await h(a, 'main')
    await h(a, 'aerial')
    await h(a, 'wheel')
    const again = await h(a, 'gate')
    const main2 = await h(a, 'main')
    // a second studio that never shot gate before main
    const b = new studio.Studio()
    await b.prepare(p, {}, 'k')
    const mainB = await h(b, 'main')
    const gateB = await h(b, 'gate')
    const size = await a.shoot('gate', 9 / 16)
    a.dispose(); b.dispose()
    return { built, first, again, main1, main2, mainB, gateB, tall: size && [size.w, size.h] }
  }, setId)
  expect(r.built.ok).toBe(true)
  expect(r.first).toMatch(/^[0-9a-f]+$/)
  expect(r.first).not.toBe(r.main1)
  expect(r.again).toBe(r.first)
  expect(r.main2).toBe(r.main1)
  expect(r.gateB).toBe(r.first)
  expect(r.mainB).toBe(r.main1)
  expect(r.tall).toEqual([900, 1600])
})

test("the atlas draws its text in the repo's Geist and Geist Mono, not the fallback", async ({ page }) => {
  // no Google Fonts (blocked, offline): the page's link would otherwise supply a Geist of its own
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (route) => route.abort())
  await canvasWithSets(page)
  const { setId } = await page.evaluate(() => window.__seed.set())
  const r = await page.evaluate(async (sid) => {
    const studio = await import('/src/set/views/studio.ts' as string)
    const plan = await import('/src/set/views/plan.ts' as string)
    const fonts = await import('/src/set/views/fonts.ts' as string)
    const a = new studio.Studio()
    const built = await a.prepare(plan.studioPlan(window.__pt.doc.get().sets[sid]), {}, 'k')
    // the atlas the stills were drawn from, and what its text measures there
    const atlas = (a as unknown as { view: { last: { atlas: { canvases: Array<HTMLCanvasElement | OffscreenCanvas>; byId: Map<string, { r: { text: string } }> } } } }).view.last.atlas
    const c = atlas.canvases[0]!.getContext('2d') as CanvasRenderingContext2D
    const sample = [...atlas.byId.values()].map((v) => v.r.text).find((t) => t && t.length > 3) ?? 'MAIN STAGE'
    const width = (font: string) => { c.font = font; return c.measureText(sample).width }
    // the repo's files under names nothing else uses: what Geist must measure
    const ref = [new FontFace('GeistRef', `url("${fonts.GEIST_URL}")`, { weight: '100 900' }), new FontFace('GeistMonoRef', `url("${fonts.GEIST_MONO_URL}")`, { weight: '100 900' })]
    for (const f of ref) document.fonts.add(await f.load())
    const out = {
      ok: built.ok, sample, signs: atlas.byId.size,
      geist: width('700 100px Geist'), geistRef: width('700 100px GeistRef'),
      mono: width('600 100px "Geist Mono"'), monoRef: width('600 100px GeistMonoRef'),
      sans: width('700 100px sans-serif'), serif: width('700 100px serif'), monoFallback: width('600 100px monospace'),
    }
    a.dispose()
    return out
  }, setId)
  expect(r.ok).toBe(true)
  expect(r.signs).toBeGreaterThan(0)
  expect(r.geist).toBe(r.geistRef)
  expect(r.mono).toBe(r.monoRef)
  expect(r.geist).not.toBe(r.sans)
  expect(r.geist).not.toBe(r.serif)
  expect(r.mono).not.toBe(r.monoFallback)
})

test('Shots: save a camera (C), send the views, find them linked on the storyboard', async ({ page }) => {
  await canvasWithSets(page)
  await addStoryboard(page)
  const { setId } = await page.evaluate(() => window.__seed.set({ open: true }))
  const room = page.locator('[data-set-room]')
  await expect(room.locator('[data-item="bar"]')).toBeVisible({ timeout: 30_000 })
  await page.keyboard.press('3')
  await expect(room.getByRole('tab', { name: /Shots/ })).toHaveAttribute('aria-selected', 'true')
  const rows = room.locator('[data-shot]')
  await expect(rows).toHaveCount(8)
  await expect(rows.first()).toContainText('aerial')
  await shots(page, 'set-shots-list')

  // + Shot from this view (C): a new camera, last, picked
  await page.locator('[data-set-viewport]').focus()
  await page.keyboard.press('c')
  await expect(rows).toHaveCount(9)
  await expect(rows.last()).toContainText('Shot 1')
  await expect(rows.last()).toHaveAttribute('aria-current', 'true')
  const cam = (await docOf(page)).sets![setId]!.cameras!.shot_1!
  expect(cam.pos!.length).toBe(3)
  await expect(room.locator('[data-shot-inspector="shot_1"]')).toBeVisible()
  // the lens presets write the plan's fov
  await room.locator('[data-shot-inspector="shot_1"]').getByRole('radio', { name: '24' }).click()
  await expect(room.locator('[data-shot-inspector="shot_1"]').getByRole('radio', { name: '24' })).toHaveAttribute('aria-checked', 'true')
  await shots(page, 'set-shots-new')

  // Send the shots, from the button under the list; the band's ⋯ offers it too
  await room.getByRole('button', { name: 'More', exact: true }).click()
  await expect(page.getByRole('menuitem', { name: /^Send views to Storyboard/ }).first()).toBeEnabled()
  await page.keyboard.press('Escape')
  await expect(room.locator('[data-shots-sent]')).toHaveText('None sent yet')
  await room.getByRole('button', { name: 'Send all 9 shots to Storyboard' }).click()
  await expect(room.locator('.vw-sending')).toBeVisible()
  await shots(page, 'set-shots-sending')
  await expect.poll(async () => (await viewsOf(page, setId)).views.length, { timeout: 200_000, intervals: [1000] }).toBe(9)
  const { views, links, d } = await viewsOf(page, setId)
  for (const v of views) {
    expect(v.ref).toMatchObject({ key: 'set', role: 'layout' })
    expect(v.asset).toMatchObject({ origin: 'drawn' })
  }
  expect(views.find((v) => v.cam === 'shot_1')!.ref).toMatchObject({ variant: 'shot-1' })
  expect(views.find((v) => v.cam === 'gate')!.asset).toMatchObject({ w: 1600, h: 900 })
  expect(views.find((v) => v.cam === 'plan')!.asset).toMatchObject({ w: 1600, h: 1600 })
  const sb = Object.values(d.storyboards)[0]!.id
  expect(links).toEqual([expect.objectContaining({ to: { kind: 'storyboard', id: sb }, role: 'made_for' })])
  // the rows show their views
  await expect(rows.first().locator('img')).toBeVisible()
  await expect(room.getByText(/9 views sent/)).toBeVisible()
  await shots(page, 'set-shots-sent')

  // one undo step takes the send back; redo brings it again
  await page.keyboard.press('Control+z')
  await expect.poll(async () => (await viewsOf(page, setId)).views.length).toBe(0)
  await page.keyboard.press('Control+Shift+z')
  await expect.poll(async () => (await viewsOf(page, setId)).views.length).toBe(9)

  // the list and the card say how many shots have gone (#561)
  await expect(room.locator('[data-shots-sent]')).toHaveText('9 of 9 sent')

  // the card shows the active shot's view; the storyboard's card shows the set as an input
  await room.getByRole('button', { name: 'Canvas' }).click()
  await expect(room).toHaveCount(0)
  await expect(page.locator('.setcard-io')).toHaveText('9 of 9 shots sent · 0 refs in')
  await expect(page.locator('.setcard-tag')).toHaveText('view · Shot 1')
  await expect(page.locator('.in-strip').filter({ hasText: 'Set · ' }).first()).toBeVisible()
  expect(await page.locator('.in-strip').filter({ hasText: 'Set · ' }).first().getAttribute('aria-label')).toContain('Set · ')
  await shots(page, 'set-card-view')
})

test('look through a shot: dragging moves the camera, one step; Esc steps out', async ({ page }) => {
  await canvasWithSets(page)
  const { setId } = await page.evaluate(() => window.__seed.set({ open: true }))
  const room = page.locator('[data-set-room]')
  await expect(room.locator('[data-item="bar"]')).toBeVisible({ timeout: 30_000 })
  await page.keyboard.press('3')
  await room.locator('[data-shot="gate"]').dblclick()
  const look = room.locator('[data-look-through="gate"]')
  await expect(look).toBeVisible()
  // Ready, not just "no wait message": the message only shows once the frame has a size, so under load its absence
  // came before the studio was built and the drag was (rightly) ignored.
  await expect(look).toHaveAttribute('data-state', 'ready', { timeout: 120_000 })
  await shots(page, 'set-look-through')
  const was = (await docOf(page)).sets![setId]!.cameras!.gate!
  const c = (await look.locator('[data-look-canvas]').boundingBox())!
  await page.mouse.move(c.x + c.width / 2, c.y + c.height / 2)
  await page.mouse.down()
  await page.mouse.move(c.x + c.width / 2 + 120, c.y + c.height / 2, { steps: 4 })
  await page.mouse.up()
  await expect.poll(async () => (await docOf(page)).sets![setId]!.cameras!.gate!.look).not.toEqual(was.look)
  expect((await docOf(page)).sets![setId]!.cameras!.gate!.pos).toEqual(was.pos)
  await page.keyboard.press('Escape')
  await expect(look).toHaveCount(0)
  await expect(room).toBeVisible()
  await page.keyboard.press('Control+z')
  await expect.poll(async () => (await docOf(page)).sets![setId]!.cameras!.gate!.look).toEqual(was.look)
})

test('look through: every change to the shot draws in the same 3D canvas, and stepping out gives it back', async ({ page }) => {
  // #562: each change made a new WebGL context of 1600 × 1600 and left the last one open, until the browser closed the
  // oldest at 16. Counted here as the page makes them.
  await page.addInitScript(() => {
    const w = window as unknown as { __gl: Set<WebGL2RenderingContext> }
    w.__gl = new Set()
    const get = HTMLCanvasElement.prototype.getContext as (this: HTMLCanvasElement, ...a: unknown[]) => unknown
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...a: unknown[]) {
      const g = get.apply(this, a)
      if (g && a[0] === 'webgl2') w.__gl.add(g as WebGL2RenderingContext)
      return g
    } as typeof HTMLCanvasElement.prototype.getContext
  })
  const live = () => page.evaluate(() => [...(window as unknown as { __gl: Set<WebGL2RenderingContext> }).__gl].filter((g) => !g.isContextLost()).length)
  await canvasWithSets(page)
  await page.evaluate(() => window.__seed.set({ open: true }))
  const room = page.locator('[data-set-room]')
  await expect(room.locator('[data-item="bar"]')).toBeVisible({ timeout: 30_000 })
  await page.keyboard.press('3')
  await room.locator('[data-shot="gate"]').click()
  const insp = room.locator('[data-shot-inspector="gate"]')
  await insp.getByRole('button', { name: 'Look through' }).click()
  const look = room.locator('[data-look-through="gate"]')
  await expect(look).toHaveAttribute('data-state', 'ready', { timeout: 120_000 })
  const open = await live()
  const picture = () => look.locator('[data-look-canvas]').evaluate((c: HTMLCanvasElement) => c.toDataURL().length)
  const was = await picture()
  // aim up, by hand: the view follows, and the aim keeps its height when the camera's changes (#561)
  const aim = insp.getByRole('textbox', { name: 'Aim height in metres' })
  await aim.fill('30')
  await aim.press('Enter')
  await expect.poll(picture).not.toBe(was)
  await shots(page, 'set-look-aimed-up')
  for (const h of ['3', '4', '5', '6']) {
    const height = insp.getByRole('textbox', { name: /^Height in metres/ })
    await height.fill(h)
    await height.press('Enter')
    await expect(look.getByText(new RegExp(`raised ${h} m`))).toBeVisible()
    await page.waitForTimeout(1500)
  }
  await expect(aim).toHaveValue('30')
  expect(await live()).toBe(open)
  await page.keyboard.press('Escape')
  await expect(look).toHaveCount(0)
  await expect(room).toBeVisible()
  await expect.poll(live).toBe(open - 1)
})

test('look through: W A S D walk the shot’s camera at its own height, saved once, undone in one step', async ({ page }) => {
  await canvasWithSets(page)
  const { setId } = await page.evaluate(() => window.__seed.set({ open: true }))
  const room = page.locator('[data-set-room]')
  await expect(room.locator('[data-item="bar"]')).toBeVisible({ timeout: 30_000 })
  await page.keyboard.press('3')
  await room.locator('[data-shot="gate"]').dblclick()
  const look = room.locator('[data-look-through="gate"]')
  await expect(look).toHaveAttribute('data-state', 'ready', { timeout: 120_000 })
  const cam = async () => { const c = (await docOf(page)).sets![setId]!.cameras!.gate!; return { pos: c.pos!, look: c.look! } }
  const steps = () => page.evaluate(() => (window.__pt.doc as unknown as { undoer: { serialize(): { undo: unknown[] } } }).undoer.serialize().undo.length)
  const was = await cam(), before = await steps()
  // the gate shot faces north (-z): forward and right, and nothing is written on the way
  await page.keyboard.down('w')
  await page.waitForTimeout(500)
  expect(await cam()).toEqual(was)
  await page.keyboard.down('d')
  await page.waitForTimeout(500)
  await page.keyboard.up('w')
  await page.keyboard.up('d')
  await expect.poll(cam).not.toEqual(was)
  const now = await cam()
  expect(now.pos[2]!).toBeLessThan(was.pos[2]! - 0.5)
  expect(now.pos[0]!).toBeGreaterThan(was.pos[0]! + 0.3)
  expect(now.pos[1]).toBe(was.pos[1])
  expect(now.look[1]).toBe(was.look[1])
  for (const k of [0, 2]) expect(now.look[k]! - was.look[k]!).toBeCloseTo(now.pos[k]! - was.pos[k]!, 1)
  // the document is written first and its undo step is recorded just after, so a slow machine may read in between
  await expect.poll(steps).toBe(before + 1)
  await shots(page, 'set-look-walked')
  await page.keyboard.press('Control+z')
  await expect.poll(cam).toEqual(was)
  // stepping out straight after a walk still saves it
  await page.keyboard.down('Shift')
  await page.keyboard.down('W')
  await page.waitForTimeout(400)
  await page.keyboard.up('Shift')
  await page.keyboard.up('w')
  await page.keyboard.press('Escape')
  await expect(look).toHaveCount(0)
  await expect.poll(async () => (await cam()).pos[2]!).toBeLessThan(was.pos[2]! - 1)
  await expect.poll(steps).toBe(before + 1)
})

test('look through a shot: a document change mid-drag keeps the move', async ({ page }) => {
  // UAT push 2026-12-20: under load a re-render landed mid-drag, the effect that lets a stored camera win dropped the
  // move in hand, and nothing was written. Any document update re-renders the room, so rename the set mid-drag.
  await canvasWithSets(page)
  const { setId } = await page.evaluate(() => window.__seed.set({ open: true }))
  const room = page.locator('[data-set-room]')
  await expect(room.locator('[data-item="bar"]')).toBeVisible({ timeout: 30_000 })
  await page.keyboard.press('3')
  await room.locator('[data-shot="gate"]').dblclick()
  const look = room.locator('[data-look-through="gate"]')
  // Ready, not just "no wait message": the message only shows once the frame has a size, so under load its absence
  // came before the studio was built and the drag was (rightly) ignored.
  await expect(look).toHaveAttribute('data-state', 'ready', { timeout: 120_000 })
  const was = (await docOf(page)).sets![setId]!.cameras!.gate!
  const c = (await look.locator('[data-look-canvas]').boundingBox())!
  await page.mouse.move(c.x + c.width / 2, c.y + c.height / 2)
  await page.mouse.down()
  await page.mouse.move(c.x + c.width / 2 + 120, c.y + c.height / 2, { steps: 4 })
  await page.evaluate(async (id) => {
    await window.__pt.doc.change((x: Record<string, Record<string, { name?: string }>>) => { x.sets[id]!.name = 'Renamed mid-drag' },
      { action: 'e2e', quiet: true, undo: false })
  }, setId)
  await expect.poll(async () => (await docOf(page)).sets![setId]!.name).toBe('Renamed mid-drag')
  await page.mouse.up()
  // On a miss, say what the room was doing: still looking through, ready, and the set as the document has it.
  const said = async () => JSON.stringify({ open: await look.count(), state: await look.getAttribute('data-state').catch(() => null), name: (await docOf(page)).sets![setId]!.name })
  await expect.poll(async () => (await docOf(page)).sets![setId]!.cameras!.gate!.look, { message: `camera unchanged after the drag; ${await said()}` }).not.toEqual(was.look)
})

test('the node’s selection bar sends the views to the project’s storyboard', async ({ page }) => {
  await canvasWithSets(page)
  await addStoryboard(page)
  const { setId, elementId } = await page.evaluate(() => window.__seed.set())
  await page.evaluate((id) => window.__canvas.select([id]), elementId)
  const bar = page.getByRole('toolbar', { name: 'Node actions' })
  await expect(bar.getByRole('button', { name: 'Send views to Storyboard' })).toBeVisible()
  await shots(page, 'set-selbar')
  await bar.getByRole('button', { name: 'Send views to Storyboard' }).click()
  await expect(page.locator('.setcard-sending')).toBeVisible()
  await expect.poll(async () => (await viewsOf(page, setId)).views.length, { timeout: 200_000, intervals: [1000] }).toBe(8)
  expect((await viewsOf(page, setId)).links).toHaveLength(1)
  await expect(page.locator('.setcard-sending')).toHaveText(/8 views sent/)
  await expect(page.locator('.setcard-tag')).toHaveText(/^view · /)
})
