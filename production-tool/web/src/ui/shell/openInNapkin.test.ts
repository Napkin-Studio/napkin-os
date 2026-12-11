// Portals › Made from and Made into open the document in Napkin in a tab of its own, as a node's "Open in … ↗" does
// (features/pt-upstream-node-open.clan; Shrey 2026-12-11: "check when I click go to brief/research/ideation … it actually
// works"). In the same tab the OS takes the launch link's entry and one of its own, so Back needed two presses to come home
// to the canvas, the first landing on Napkin's home; a tab of its own closes back onto the canvas.
import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { openInNapkin } from './openInNapkin'

describe('a document Portals names opens in a tab of its own', () => {
  it('opens the OS link in a new tab, never this one', () => {
    const tab = { opener: {} as unknown }
    const open = vi.fn(() => tab as unknown as Window)
    const assign = vi.fn()
    openInNapkin('/?open=doc-brief', { open, location: { assign } } as unknown as Window)
    expect(open).toHaveBeenCalledWith('/?open=doc-brief', '_blank')
    // the new tab cannot reach back into this one (what rel="noreferrer" gives the node links)
    expect(tab.opener).toBeNull()
    expect(assign).not.toHaveBeenCalled()
  })
  it('a browser that refuses the tab still gets there, in this one', () => {
    const assign = vi.fn()
    openInNapkin('/?open=doc-brief', { open: () => null, location: { assign } } as unknown as Window)
    expect(assign).toHaveBeenCalledWith('/?open=doc-brief')
  })
  it('Portals uses it for Made from and Made into', () => {
    const src = readFileSync(new URL('./FramePortals.tsx', import.meta.url), 'utf8')
    expect(src).toContain('onOpen: (path) => openInNapkin(pageBriefSource().openUrl(path))')
  })
})
