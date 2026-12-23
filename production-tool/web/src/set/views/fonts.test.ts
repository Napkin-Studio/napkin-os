import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { ATLAS_FONTS, GEIST_MONO_URL, GEIST_URL, setFonts } from './fonts'

const atlas = readFileSync(new URL('../../../../set-engine/src/art/atlas.ts', import.meta.url), 'utf8')

describe('the Set fonts', () => {
  it('loads every weight the atlas draws its text in', () => {
    // every font the atlas sets: `700 %spx ${this.font}`, `32px ${this.font}, sans-serif` (a bare size is weight 400)
    const asks = [...atlas.matchAll(/`(?:(\d{3}) )?(?:\$\{[^}]+\}|%s|\d+)px \$\{this\.(font|mono)\}/g)]
    expect(asks.length).toBeGreaterThan(3)
    for (const [, w = '400', fam] of asks) {
      const family = fam === 'mono' ? '"Geist Mono"' : 'Geist'
      expect(ATLAS_FONTS.some((f) => f.startsWith(`${w} `) && f.endsWith(` ${family}`)), `${w} ${family}`).toBe(true)
    }
    expect(atlas).toMatch(/constructor\(font = 'Geist', mono = 'Geist Mono'/)
  })

  it("points at the repo's pinned files", () => {
    expect(decodeURIComponent(GEIST_URL)).toMatch(/Geist\[wght\]\.ttf$/)
    expect(decodeURIComponent(GEIST_MONO_URL)).toMatch(/GeistMono\[wght\]\.ttf$/)
  })

  it('says false where there is no font API', async () => {
    expect(await setFonts()).toBe(false)
  })
})
