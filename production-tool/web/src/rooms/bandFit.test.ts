// The editors' bands at a laptop's width (final live test 2026-12-12): at 1280 Make the storyboard was cut off and the Edit
// room's "15 s · target 8 s" pushed Undo/Redo off the right edge; under 1440 the Box tab's Make drew at 0x0, because the
// rule that hid Captions' "from the script" (.rm-wide) also hid every full-width button with that class.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8')
const rooms = read('./rooms.css')
const shell = read('../ui/shell/shell.css')
const bars = read('../ui/chrome/TopBars.tsx')

describe('the band keeps its page actions on screen', () => {
  it('the primary and Undo/Redo sit in one end that never scrolls off', () => {
    expect(bars).toMatch(/<span className="band-end">\s*\{primary && <span className="band-primary">\{primary\}<\/span>\}\s*\{undo && !undoMore && <UndoButtons \/>\}/)
    const end = shell.match(/\.band \.band-end \{[^}]*\}/)?.[0] ?? ''
    expect(end).toMatch(/position:\s*sticky/)
    expect(end).toMatch(/right:\s*0/)
  })
  it('a room hides only words when narrow, never the full-width buttons', () => {
    expect(rooms).not.toMatch(/\.rm-wide\s*[,{][^}]*display:\s*none/)
    expect(rooms).not.toMatch(/\.rm-wide,/)
    expect(rooms).toMatch(/\.rooms \.rm-wideword \{ display: none; \}/)
  })
})
