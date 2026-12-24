// Which row of its lane a sound is drawn on (rooms/SoundLanes.tsx).

/** Bars that overlap go on rows of their own, so none hides another. */
export function rowsOf(bars: readonly { startS: number; lengthS: number }[], minS: number): number[] {
  const ends: number[] = []
  return bars.map((b) => {
    const row = ends.findIndex((e) => e <= b.startS + 1e-6)
    const at = row < 0 ? ends.length : row
    ends[at] = b.startS + Math.max(minS, b.lengthS)
    return at
  })
}
