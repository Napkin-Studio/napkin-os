// The characters a TrueType/OpenType font actually has, read from its cmap table (formats 4 and 12).
// Used to tell "the set's font draws this" from "this machine's fallback font drew it": pixel tests can't,
// because two fallbacks often resolve to the same system font (CJK, emoji). Ported from prototype/engine/cmap.js.
export function cmapOf(buf: ArrayBuffer): Set<number> {
  const v = new DataView(buf), u16 = (o: number) => v.getUint16(o), u32 = (o: number) => v.getUint32(o), i16 = (o: number) => v.getInt16(o)
  const n = u16(4); let cmap = 0
  for (let i = 0; i < n; i++) { const r = 12 + 16 * i; if (String.fromCharCode(v.getUint8(r), v.getUint8(r + 1), v.getUint8(r + 2), v.getUint8(r + 3)) === 'cmap') cmap = u32(r + 8) }
  const set = new Set<number>(); if (!cmap) return set
  const subs: [number, number, number][] = []; for (let i = 0, k = u16(cmap + 2); i < k; i++) subs.push([u16(cmap + 4 + 8 * i), u16(cmap + 6 + 8 * i), cmap + u32(cmap + 8 + 8 * i)])
  // prefer the full-Unicode table (3,10 or 0,4+), else the BMP one (3,1 or 0,3)
  const pick = subs.find(([p, e, o]) => u16(o) === 12 && ((p === 3 && e === 10) || p === 0)) || subs.find(([p, e, o]) => u16(o) === 4 && ((p === 3 && e === 1) || p === 0))
  if (!pick) return set
  const o = pick[2]
  if (u16(o) === 12) {
    for (let g = 0, ng = u32(o + 12); g < ng; g++) { const a = u32(o + 16 + 12 * g), b = u32(o + 20 + 12 * g); for (let c = a; c <= b && c - a < 0x30000; c++) set.add(c) }
  } else {
    const seg = u16(o + 6) / 2, ends = o + 14, starts = ends + 2 * seg + 2, deltas = starts + 2 * seg, ranges = deltas + 2 * seg
    for (let s = 0; s < seg; s++) {
      const e = u16(ends + 2 * s), st = u16(starts + 2 * s), d = i16(deltas + 2 * s), ro = u16(ranges + 2 * s)
      for (let c = st; c <= e && c !== 0xffff; c++) {
        let g; if (ro === 0) g = (c + d) & 0xffff; else { const at = ranges + 2 * s + ro + 2 * (c - st); g = u16(at); if (g) g = (g + d) & 0xffff }
        if (g) set.add(c)
      }
    }
  }
  return set
}
