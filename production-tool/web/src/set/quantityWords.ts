// The Quantities panel's words and its file (features/set-production-kit.clan): how a line's number reads, the lines
// under their group headings, and the CSV a download saves. The counting itself is the engine's (plan/quantities.ts).

import { quantitiesCsv, type QuantityLine } from '../../../set-engine/src/plan/quantities'
import { fmt } from './model'

/** A number as a head of production reads it: whole units, one decimal for metres and m². */
export const quantityWords = (l: QuantityLine): string => `${l.unit === 'each' ? l.quantity.toLocaleString('en') : fmt(l.quantity, 1)}${l.unit === 'each' ? '' : ` ${l.unit}`}`

/** The file a download saves: named for the set, UTF-8 with a byte-order mark so a spreadsheet reads "m²". */
export function quantitiesFile(lines: readonly QuantityLine[], setName: string): { name: string; text: string } {
  const safe = setName.trim().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'set'
  return { name: `${safe}-quantities.csv`, text: `\uFEFF${quantitiesCsv(lines)}` }
}

/** Lines under their group headings, in the order the engine gives them (named groups first, the rest last). */
export function byGroup(lines: readonly QuantityLine[]): { group: string; lines: QuantityLine[] }[] {
  const out: { group: string; lines: QuantityLine[] }[] = []
  for (const l of lines) {
    const g = out.find((x) => x.group === l.group)
    if (g) g.lines.push(l)
    else out.push({ group: l.group, lines: [l] })
  }
  return out
}
