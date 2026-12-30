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

/** One row of the panel: the lines of one thing on one basis, its amounts side by side ("40 m · 120 m²"). */
export interface QuantityRow { item: string; kind: string; group: string; basis: QuantityLine['basis']; amounts: string[]; how: string[]; ids: string[] }

export function quantityRows(lines: readonly QuantityLine[]): QuantityRow[] {
  const rows = new Map<string, QuantityRow>()
  for (const l of lines) {
    const key = [l.group, l.kind, l.item, l.basis].join('\u0001')
    let r = rows.get(key)
    if (!r) rows.set(key, r = { item: l.item, kind: l.kind, group: l.group, basis: l.basis, amounts: [], how: [], ids: [] })
    r.amounts.push(quantityWords(l))
    if (!r.how.includes(l.how)) r.how.push(l.how)
    for (const id of l.ids) if (!r.ids.includes(id)) r.ids.push(id)
  }
  return [...rows.values()]
}

/** The ground as it is, not something to hire or build: an existing building, a keep-out, water, trees, and a path or an area
 *  that does not say what it is made of. */
export function isGround(r: Pick<QuantityRow, 'kind' | 'item'>): boolean {
  return r.kind === 'existing' || r.kind === 'keep_out' || r.kind === 'water' || r.kind === 'tree_scatter' || (r.kind === 'path' && r.item === 'Path') || (r.kind === 'area' && r.item.startsWith('Area'))
}
