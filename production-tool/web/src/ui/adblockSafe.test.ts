// No class name an ad blocker hides (UAT 2026-12-06, features/art-director.clan): the Art Director screen's classes began
// with "ad-" (for Art Director) and the Assets drawer's with "ad-" (for Assets drawer). EasyList, the list uBlock Origin,
// Helium, AdBlock and Brave hide by default, has "##.ad-head", "##.ad-row", "##.ad-tabs", "##.ad-body" and many like them,
// so for everyone with an ad blocker the screen drew nothing and the drawer lost its tabs. Our own test browsers run no
// blocker, so nothing caught it. This test reads every class name the app writes and refuses the shapes those lists hide.
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const SRC = dirname(dirname(fileURLToPath(import.meta.url)))

/** Class-name shapes ad blockers hide by default: ad, ads, ad-*, ad_*, ads-*, advert*, sponsor*, banner-ad*. */
export const BLOCKED = /^(ads?|ads?[-_].*|advert.*|sponsor.*|banner[-_]?ad.*)$/i

function files(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n)
    if (statSync(p).isDirectory()) files(p, out)
    else if (/\.(tsx|css)$/.test(n) && !/\.test\./.test(n)) out.push(p)
  }
  return out
}

/** The class names a file writes: className strings (static parts) and CSS class selectors. */
export function classNames(text: string, css: boolean): string[] {
  const out: string[] = []
  if (css) {
    for (const m of text.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)) out.push(m[1]!)
  } else {
    for (const m of text.matchAll(/className=(?:"([^"]*)"|'([^']*)'|\{`([^`]*)`\})/g)) {
      const raw = (m[1] ?? m[2] ?? m[3] ?? '').replace(/\$\{[^}]*\}/g, ' ')
      out.push(...raw.split(/\s+/).filter(Boolean))
    }
  }
  return out
}

describe('class names ad blockers hide', () => {
  it('the shape test catches what EasyList hides and lets ordinary names through', () => {
    for (const bad of ['ad', 'ads', 'ad-head', 'ad-row', 'ad_box', 'ads-banner', 'advert', 'sponsored', 'banner-ad']) expect(BLOCKED.test(bad)).toBe(true)
    for (const ok of ['artdir-row', 'artcard-tile', 'assetd-tabs', 'add-node', 'adjust', 'address', 'shadow', 'bad-tile']) expect(BLOCKED.test(ok)).toBe(false)
  })
  it('none is written anywhere in the app', () => {
    const found: string[] = []
    for (const f of files(SRC)) {
      const names = classNames(readFileSync(f, 'utf8'), f.endsWith('.css'))
      for (const n of names) if (BLOCKED.test(n)) found.push(`${f.slice(SRC.length + 1)}: ${n}`)
    }
    expect(found).toEqual([])
  })
  // features/delayering.clan (design.ux.principles): the picture layers' new code names its classes lyr-, so nothing it
  // writes can take an ad-blocked shape; it reuses only the app's shared classes besides.
  it('the layer files write lyr- classes (and the shared ones), never an ad-blocked shape', () => {
    const SHARED = new Set(['bsec', 'r', 'faint', 'on', 'off', 'btn', 'sm', 'xs', 'dark', 'ghost', 'icon', 'input', 'textarea', 'pt-mono', 'pt-seg', 'pt-menu', 'pt-menurow',
      'sp-crumb', 'x', 'spacer', 'row', 'ie-error', 'ie-note', 'ie-action', 'ie-layers', 'primary'])
    // phase 2c: the Art Director's master's layers and the layers on one size
    const own = [join(SRC, 'layers'), join(SRC, 'stages', 'imageEditor', 'LayerBooth.tsx'), join(SRC, 'campaign', 'MasterLayersSection.tsx'), join(SRC, 'campaign', 'SizeLayers.tsx')]
    const found: string[] = []
    for (const f of own.flatMap((p) => (statSync(p).isDirectory() ? files(p) : [p]))) {
      for (const n of classNames(readFileSync(f, 'utf8'), f.endsWith('.css'))) {
        if (BLOCKED.test(n) || !(n.startsWith('lyr-') || SHARED.has(n))) found.push(`${f.slice(SRC.length + 1)}: ${n}`)
      }
    }
    expect(found).toEqual([])
  })
})
