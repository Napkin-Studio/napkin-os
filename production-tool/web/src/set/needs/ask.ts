// What a later ask carries of the set's list (features/producer-reads-all.clan): the lines it is about, by the items it is
// focused on and by its words, and the rules, which hold for everything; and the pictures those lines were read from, so the
// one that matters goes and not only the first few linked.
import type { ProductionDocument, SetNeedLine } from '../../contracts/types'
import type { SetEntity } from '../model'
import { linkedRefs } from '../refs'
import { lineFor, type NeedStates } from './check'
import { inOrder, wordsOf } from './list'

export const ASK_LINES = 25
const ASK_RULES = 10

export function linesForAsk(set: SetEntity, words: string, scope: readonly string[], states?: NeedStates): SetNeedLine[] {
  const said = new Set(wordsOf(words))
  // the names of the items in focus say what the ask is about as much as its words do
  for (const id of scope) for (const w of wordsOf(`${set.items[id]?.label ?? ''} ${set.items[id]?.name ?? ''}`)) said.add(w)
  const lines = inOrder(set.requirements).filter((r) => r.type === 'need' || r.type === 'rule')
  const scored = lines.map((r) => {
    const own = wordsOf(r.what), hits = own.filter((w) => said.has(w)).length
    return { r, n: (r.items?.some((i) => scope.includes(i)) ? 10 : 0) + (own.length ? (hits / own.length) * 5 : 0) }
  })
  const about = scored.filter((x) => x.r.type === 'need' && x.n >= 1.6).sort((a, b) => b.n - a.n)
  const rules = scored.filter((x) => x.r.type === 'rule').sort((a, b) => b.n - a.n).slice(0, ASK_RULES)
  return [...about.slice(0, ASK_LINES - rules.length), ...rules].map((x) => lineFor(x.r, states?.get(x.r.id)))
}

/** The linked pictures an ask is about: those its lines were read from, then those its words name. */
export function picturesForAsk(doc: ProductionDocument, set: SetEntity, words: string, lines: readonly SetNeedLine[]): string[] {
  const from = new Set(lines.flatMap((l) => (set.requirements?.[l.id]?.type === 'need' ? (set.requirements[l.id]!.sources ?? []).map((s) => s.name) : [])))
  const said = new Set(wordsOf(words))
  const n = (r: { name: string; label?: string }) => (from.has((r.label ?? r.name).replace(/\s+/g, ' ').trim()) ? 2 : 0) + wordsOf(r.label ?? r.name.replace(/_/g, ' ')).filter((w) => said.has(w)).length
  return linkedRefs(doc, set.id).map((r) => ({ id: r.id, n: n(r) })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n).map((x) => x.id)
}
