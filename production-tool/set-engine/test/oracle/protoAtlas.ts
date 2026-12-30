// A stand-in for the prototype's Atlas (signs.js) that draws nothing and records each call: which surfaces asked for
// art, at what size, in what order. Whether a text sign gets a cell is decided as signs.js decides it (blank text
// after cleaning, without blank_ok, gets none).
import type { Json } from '../../src/types'

export function protoAtlas(clean: (s: string) => string): Json {
  const calls: string[] = []
  const seg = new Intl.Segmenter()
  return {
    calls, issues: [],
    text(id: string, w: number, h: number, spec: Json = {}) {
      calls.push(['text', id, w.toFixed(4), h.toFixed(4)].join(' '))
      let text = clean(String(spec.text === undefined ? '' : spec.text).slice(0, 4000))
      const gs = [...seg.segment(text)].map((x) => x.segment)
      if (gs.length > 500) text = gs.slice(0, 500).join('')
      if (!text.trim() && !spec.blank_ok) return null
      return { page: 0, rect: [0, 0, 1, 1], id }
    },
    image(id: string, _src: Json, w: number, h: number) {
      calls.push(['image', id, w.toFixed(4), h.toFixed(4)].join(' '))
      return { page: 0, rect: [0, 0, 1, 1], id }
    },
  }
}
export const artCalls = (C: Json): string[] => C.art.map((r: Json) => [r.kind, r.id, r.w.toFixed(4), r.h.toFixed(4)].join(' '))
