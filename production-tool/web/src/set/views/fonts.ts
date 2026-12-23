// The Set's own fonts (features/set-views.clan): the engine's text art (banners, signs, LED boards) is drawn in Geist
// and Geist Mono (set-engine/src/art/atlas.ts), in the room and in the stills. The page's Google Fonts link
// (index.html) may be slow, blocked or a different cut, and a canvas never waits for a font: whatever is loaded when
// the atlas draws is what the sign shows. So the repo's pinned files (fonts/Geist, fonts/GeistMono; licences/fonts.toml
// pins them by sha256, OFL-1.1) are added as FontFaces under the same family names, and everything that draws the
// atlas awaits setFonts() first. Faces added here come after the CSS ones, so they win for every character.
//
// Light: no engine import. The room's views and the studio both await it.

import geistUrl from '../../../../../fonts/Geist/Geist[wght].ttf?url'
import monoUrl from '../../../../../fonts/GeistMono/GeistMono[wght].ttf?url'

export const GEIST_URL = geistUrl
export const GEIST_MONO_URL = monoUrl

/** What the atlas asks for: the glyph probe (32px Geist, weight 400), sign text (700 Geist), sub-lines (600 Geist Mono).
 *  views/fonts.test.ts checks this against atlas.ts. */
export const ATLAS_FONTS = ['400 32px Geist', '700 32px Geist', '600 32px "Geist Mono"'] as const

let loading: Promise<boolean> | null = null

/** Resolves true once Geist and Geist Mono (the repo's files) are loaded for every weight the atlas draws, false
 *  when they can't be (no font API, the file failed): the atlas then draws in the fallback, and the next call tries again. */
export function setFonts(): Promise<boolean> {
  if (typeof document === 'undefined' || !document.fonts || typeof FontFace === 'undefined') return Promise.resolve(false)
  loading ??= (async () => {
    const faces = [
      new FontFace('Geist', `url("${geistUrl}")`, { weight: '100 900' }),
      new FontFace('Geist Mono', `url("${monoUrl}")`, { weight: '100 900' }),
    ]
    await Promise.all(faces.map((f) => f.load()))
    for (const f of faces) document.fonts.add(f)
    await Promise.all(ATLAS_FONTS.map((f) => document.fonts.load(f)))
    return true
  })().catch(() => {
    loading = null
    return false
  })
  return loading
}
