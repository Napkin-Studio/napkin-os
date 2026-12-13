// A card's input chip never unlinks from a double-click zoomed out (final live test 2026-12-12: at 25-46% the chip was
// ~24x4 px, its × most of it, and a double-click on "Text: Kilbeg Tea" unlinked it without asking).
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { chipUnlinks, CHIP_UNLINK_ZOOM } from './boost'

const css = readFileSync(new URL('./nodes.css', import.meta.url), 'utf8')
const layer = readFileSync(new URL('./NodeLayer.tsx', import.meta.url), 'utf8')

describe("a card's input chip ×", () => {
  it('is offered only where the chip is big enough to aim at', () => {
    for (const z of [0.25, 0.46, 0.58, 0.66]) expect(chipUnlinks(z)).toBe(false)
    for (const z of [CHIP_UNLINK_ZOOM, 1, 2]) expect(chipUnlinks(z)).toBe(true)
  })
  it('is gone from the cards when the layer is zoomed out, and hits only on itself', () => {
    expect(css).toMatch(/\.node-layer\.far \.bl-ins \.in-x\s*\{\s*display:\s*none/)
    const hit = css.match(/\.node-layer \.bl-ins \.in-x::before\s*\{[^}]*\}/)?.[0] ?? ''
    expect(hit).toMatch(/width:\s*18px/)
    expect(layer).toMatch(/chipUnlinks\(view\.zoom\) \? '' : 'far'/)
  })
})
