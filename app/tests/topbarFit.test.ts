// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Owner, 2026-11-23: at laptop widths the document bar must keep the title and the way into the other tools (Portals,
// which replaced Continue in; features/os-bar-portals.clan). The OS frame (owner, 2026-12-04) centres the name on the
// screen and puts what you can do on the right: Portals, Share ▾, ⋯, you, Decisions. What gives way when it is tight is
// the Working chip, then Share (into ⋯), then Portals' padding; every control that moved off the bar is checked here
// where it lives now. This runs the real Toolbar and CSS in Chromium, so it needs the browser
// (`npx playwright install chromium`); without one it says so and skips rather than pass for nothing.

import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import type { Page } from 'playwright'

const app = resolve(process.cwd())
const LONG = 'Harbour Bakes Oven Crisps launch plan'

async function harness(prefix: string) {
  const { build } = await import('esbuild')
  const dir = mkdtempSync(join(tmpdir(), prefix))
  await build({
    entryPoints: [join(app, 'tests/fixtures/topbarHarness.tsx')], outdir: dir, bundle: true, format: 'iife', platform: 'browser',
    jsx: 'automatic', logLevel: 'silent', define: { 'process.env.NODE_ENV': '"development"', 'import.meta.env': '{}', 'import.meta.env.DEV': 'true', 'import.meta.env.BASE_URL': '"/"' },
    loader: { '.svg': 'dataurl', '.png': 'dataurl', '.woff': 'dataurl', '.woff2': 'dataurl', '.ttf': 'dataurl', '.jpg': 'dataurl' },
  })
  for (const theme of ['light', 'dark'])
    writeFileSync(join(dir, `${theme}.html`), `<!doctype html><html data-theme="${theme}"><head><meta charset="utf-8"><link rel="stylesheet" href="topbarHarness.css"></head><body><div id="root"></div><script src="topbarHarness.js"></script></body></html>`)
  return dir
}

async function launch(t: { skip: (m: string) => void }) {
  const { chromium } = await import('playwright')
  try { return await chromium.launch() } catch (e) { t.skip(`no Chromium here: ${(e as Error).message.split('\n')[0]}`); return null }
}

/** Share ▾'s rows, opened from the bar or, once Share has moved into ⋯, from ⋯'s first row. */
async function shareRows(page: Page): Promise<string[]> {
  if (await page.getByTestId('share').count()) await page.getByTestId('share').click()
  else { await page.getByTestId('doc-more').click(); await page.getByTestId('doc-menu-share').click() }
  const rows = await page.getByTestId('share-menu').getByRole('menuitem').allInnerTexts()
  await page.keyboard.press('Escape')
  return rows
}

async function moreRows(page: Page): Promise<string[]> {
  await page.getByTestId('doc-more').click()
  const rows = await page.getByTestId('doc-menu').getByRole('menuitem').allInnerTexts()
  await page.keyboard.press('Escape')
  return rows
}

/** The checks every width and state shares: the title's room, the bar inside the window, Portals whole and working. */
async function frameHolds(page: Page, width: number, at: string) {
  const name = (await page.locator('[data-testid="doc-name"] b').boundingBox())!
  assert.ok(name.width >= 150, `the title keeps room at ${at} (${Math.round(name.width)}px)`)
  const slot = (await page.locator('#tb-app').boundingBox())!
  const right = (await page.locator('.tb-right').boundingBox())!
  assert.ok(right.x >= slot.x + slot.width - 1, `nothing on the right sits over the name at ${at}`)
  assert.ok(right.x + right.width <= width + 1, `the right of the bar is inside the window at ${at}`)
  const portals = page.getByTestId('portals')
  const box = (await portals.boundingBox())!
  assert.ok(box.x >= right.x - 1 && box.x + box.width <= right.x + right.width + 1, `Portals is not clipped at ${at}`)
  await portals.click({ timeout: 2000 })
  assert.equal(await page.getByTestId('portals-menu').count(), 1, `Portals opens its panel at ${at}`)
  await page.keyboard.press('Escape')
  assert.ok(await page.getByTestId('doc-more').isVisible(), `⋯ is always there at ${at}`)
}

test('a draft brief at 1024, 1280 and 1440: the title, Portals and ⋯ stay; Share and Draft it again are a press away', async t => {
  const browser = await launch(t); if (!browser) return
  const dir = await harness('topbar-')
  try {
    assert.ok(readFileSync(join(dir, 'topbarHarness.css'), 'utf8').includes('tb-centred'), 'the bar CSS is in the bundle')
    for (const width of [1024, 1280, 1440]) {
      for (const chip of [false, true]) {
        const page = await browser.newPage({ viewport: { width, height: 700 } })
        await page.goto(`file://${join(dir, 'light.html')}?chip=${chip ? 1 : 0}&title=${encodeURIComponent(LONG)}`)
        await page.waitForSelector('[data-testid="doc-name"]')
        await page.waitForTimeout(150)
        const at = `${width}px, chip ${chip}`
        await frameHolds(page, width, at)
        if (chip) {
          // the agents at work are the bottom line's now (os-bar-portals), in full words: the top bar has room for neither
          assert.equal(await page.locator('header.tb-locked [data-testid="agent-working"]').count(), 0, `nothing about the run on the top bar at ${at}`)
          assert.match(await page.locator('[data-testid="bottom-line"] [data-testid="agent-working"]').innerText(), /Working · step 4\/4/, `the line says the agents work at ${at}`)
        }
        // the plate is the "Smaller tab" (owner, 2026-12-04): 34px, on the line's foot at its left, so it stands 6px above the line
        const plate = (await page.getByTestId('plate').boundingBox())!
        const line = (await page.getByTestId('bottom-line').boundingBox())!
        assert.ok(plate.x <= 1 && Math.abs(plate.height - 34) <= 1, `the plate is the smaller tab, at the line's left, at ${at} (${Math.round(plate.x)}, ${Math.round(plate.height)}px)`)
        assert.ok(Math.abs(plate.y + plate.height - (line.y + line.height)) <= 1, `the plate stands on the line's foot at ${at}`)
        assert.ok(Math.abs(line.y - plate.y - 6) <= 1, `the plate rises 6px above the line at ${at} (${Math.round(line.y - plate.y)}px)`)
        assert.ok(await page.locator('[data-testid="bottom-line"] [data-testid="decisions"]').isVisible(), `Decisions is on the line at ${at}`)
        const share = await shareRows(page)
        assert.ok(share[0].startsWith('Download PDF'), `Download PDF is first in Share at ${at} (${share.join(' | ')})`)
        assert.ok(share.some(r => r.startsWith('Send the client copy')), `the client copy has its row at ${at}`)
        assert.ok(share.some(r => r.startsWith('Grid PDF')), `the brief's other formats are in Share at ${at}`)
        const more = await moreRows(page)
        assert.ok(more.some(r => r.startsWith('Draft it again')), `Draft it again is in ⋯ at ${at} (${more.join(' | ')})`)
        await page.close()
      }
    }
  } finally {
    await browser.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the name is centred on the screen while it fits (owner, 2026-12-04)', async t => {
  const browser = await launch(t); if (!browser) return
  const dir = await harness('topbar-centre-')
  try {
    for (const width of [1280, 1440, 1920]) {
      const page = await browser.newPage({ viewport: { width, height: 700 } })
      await page.goto(`file://${join(dir, 'light.html')}?title=${encodeURIComponent('Proper Crunch')}`)
      await page.waitForSelector('[data-testid="doc-name"]'); await page.waitForTimeout(150)
      const name = (await page.locator('[data-testid="doc-name"]').boundingBox())!
      const centre = name.x + name.width / 2
      // within 3px: the name's column is exactly centred; the name's own 2px side margin is the rest
      assert.ok(Math.abs(centre - width / 2) <= 3, `the name's centre is the screen's at ${width}px (${Math.round(centre)} vs ${width / 2})`)
      await page.close()
    }
  } finally {
    await browser.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a locked brief or research report at 1024, 1280 and 1440, light and dark: the title and Portals stay; Download PDF, the client\'s answer and Unlock are a press away', async t => {
  const browser = await launch(t); if (!browser) return
  const dir = await harness('topbar-locked-')
  try {
    for (const theme of ['light', 'dark']) {
      for (const width of [1024, 1280, 1440]) for (const kind of ['1', 'research']) {
        for (const answered of [false, true]) {
          const page = await browser.newPage({ viewport: { width, height: 700 } })
          await page.goto(`file://${join(dir, `${theme}.html`)}?locked=${kind}&answered=${answered ? 1 : 0}&title=${encodeURIComponent(LONG)}`)
          await page.waitForSelector('[data-testid="doc-name"]')
          await page.waitForTimeout(200)
          const at = `${width}px, ${theme}, ${kind === '1' ? 'brief' : 'research'}, ${answered ? 'answered' : 'not answered'}`
          await frameHolds(page, width, at)
          console.log(`# fit ${await page.locator('header.tb-locked').getAttribute('data-fit')} at ${at}`)
          const share = await shareRows(page)
          assert.ok(share[0].startsWith('Download PDF'), `Download PDF is first in Share at ${at}`)
          assert.ok(share.some(r => r.startsWith(answered ? 'Record another client answer' : 'Record the client’s answer')), `client review is in Share at ${at} (${share.join(' | ')})`)
          if (kind === 'research') assert.ok(share.some(r => r.startsWith('HTML file')), `the report's HTML file is in Share at ${at}`)
          else {
            assert.ok(share.some(r => r.startsWith('Send the client copy')), `the client copy at ${at}`)
            assert.ok((await moreRows(page)).some(r => r.startsWith('Unlock')), `Unlock is in ⋯ at ${at}`)
          }
          await page.close()
        }
      }
    }
  } finally {
    await browser.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

// UAT round 4 F9 and acceptance run A7: Draft it again arms on the first press ("Click again to redraft"). The bar must
// not re-fit on the new words, and the menu that holds it stays open so the second press lands on it.
test('in ⋯, the first press on Draft it again keeps the menu open on "Click again to redraft" and does not re-fit the bar; the second redrafts', async t => {
  const browser = await launch(t); if (!browser) return
  const dir = await harness('topbar-stays-')
  try {
    let exercised = 0
    for (let width = 1000; width <= 1500; width += 50) {
      const page = await browser.newPage({ viewport: { width, height: 700 } })
      await page.goto(`file://${join(dir, 'dark.html')}?chip=1&title=${encodeURIComponent(LONG)}`)
      await page.waitForSelector('[data-testid="doc-name"]'); await page.waitForTimeout(150)
      exercised++
      const fit = await page.locator('header.tb-locked').getAttribute('data-fit')
      await page.getByTestId('doc-more').click()
      const menu = page.getByTestId('doc-menu')
      await menu.getByRole('menuitem', { name: /^Draft it again/ }).click()
      assert.equal(await menu.count(), 1, `the menu stays open after the first press at ${width}px`)
      await menu.getByRole('menuitem', { name: /^Click again to redraft/ }).waitFor({ timeout: 2000 })
      assert.equal(await page.locator('header.tb-locked').getAttribute('data-fit'), fit, `arming does not re-fit the bar at ${width}px`)
      await menu.getByRole('menuitem', { name: /^Click again to redraft/ }).click()
      assert.equal(await page.getByTestId('doc-menu').count(), 0, `the second press closes it at ${width}px`)
      assert.deepEqual(await page.evaluate(() => (window as unknown as { __acted?: string[] }).__acted), ['redraft', 'redraft'], `both presses reached the app at ${width}px`)
      await page.close()
    }
    assert.ok(exercised > 10, `exercised at ${exercised} widths`)
  } finally {
    await browser.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

// The owner's rule (2026-12-04): no control of the old bar goes missing in any scenario. Before there is a brief and
// while its crew works, the bar shows no Portals or Share (as develop showed no lineage or Continue in), but ⋯ stays,
// with Rename, Open a file…, Trash and Share › inside, as develop's name menu stayed open then.
test('in a mode (the prompt, the crew at work) ⋯ stays in the bar, with Share inside it', async t => {
  const browser = await launch(t); if (!browser) return
  const dir = await harness('topbar-mode-')
  try {
    for (const mode of ['ask', 'working']) {
      for (const width of [1280, 1440, 1920]) {
        const at = `${mode} at ${width}px`
        const page = await browser.newPage({ viewport: { width, height: 700 } })
        await page.goto(`file://${join(dir, 'light.html')}?mode=${mode}&title=${encodeURIComponent('Proper Crunch')}`)
        await page.waitForSelector('[data-testid="doc-name"]'); await page.waitForTimeout(150)
        assert.equal(await page.getByTestId('portals').count(), 0, `no Portals before there is a brief: ${at}`)
        assert.equal(await page.getByTestId('share').count(), 0, `Share is inside ⋯: ${at}`)
        assert.ok(await page.getByTestId('doc-more').isVisible(), `⋯ stays: ${at}`)
        const more = await moreRows(page)
        for (const want of ['Rename', 'Open a file…', 'Move to Trash']) assert.ok(more.some(r => r.startsWith(want)), `${want} in ⋯: ${at} (${more.join(' | ')})`)
        const share = await shareRows(page)
        assert.ok(share.some(r => r.startsWith('Download a copy')), `Share › Download a copy: ${at} (${share.join(' | ')})`)
        await page.close()
      }
    }
  } finally {
    await browser.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the avatar menu is the Production Tool\'s: who you are, then Theme as Light · Dark · System, which applies at once and stays open', async t => {
  const browser = await launch(t); if (!browser) return
  const dir = await harness('topbar-theme-')
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 700 } })
    await page.emulateMedia({ colorScheme: 'light' })
    await page.goto(`file://${join(dir, 'light.html')}?title=${encodeURIComponent('Proper Crunch')}`)
    await page.waitForSelector('[data-testid="doc-name"]')
    await page.getByTestId('account-button').click()
    const menu = page.getByTestId('account-menu')
    assert.match(await menu.getByTestId('account-me').innerText(), /Sam Agent\s+@sam\s+Studio A/)
    const choices = menu.getByTestId('theme-choices')
    assert.deepEqual(await choices.getByRole('radio').allInnerTexts(), ['Light', 'Dark', 'System'])
    const theme = () => page.evaluate(() => [document.documentElement.dataset.theme, localStorage.getItem('napkin.theme')])
    await choices.getByRole('radio', { name: 'Dark' }).click()
    assert.deepEqual(await theme(), ['dark', 'dark'], 'Dark: applied and remembered')
    assert.equal(await menu.count(), 1, 'the menu stays open')
    assert.equal(await choices.getByRole('radio', { name: 'Dark' }).getAttribute('aria-checked'), 'true')
    await choices.getByRole('radio', { name: 'System' }).click()
    assert.deepEqual(await theme(), ['light', null], 'System: forgotten, and the OS (light here) decides')
    assert.equal(await choices.getByRole('radio', { name: 'System' }).getAttribute('aria-checked'), 'true')
    await choices.getByRole('radio', { name: 'Light' }).click()
    assert.deepEqual(await theme(), ['light', 'light'])
    const rows = await menu.getByRole('menuitem').allInnerTexts()
    assert.ok(rows.some(r => r.startsWith('Sign out')), `Sign out stays (${rows.join(' | ')})`)
    assert.ok(!rows.some(r => /mode$/m.test(r.split('\n')[0])), 'no "Dark mode" row beside the choices')
    await page.close()
  } finally {
    await browser.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
