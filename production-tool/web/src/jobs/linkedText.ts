// Texts linked into a node are its notes (features/canvas-text.clan; owner 2026-10-16: "yes, text should link to nodes
// too"). Which ones a job reads is decided here (linkedTexts): the node's, a shot's storyboard's and the videos that
// storyboard renders, a frame only its own shot's. How they travel is jobs/context.ts: as JobInput.context items of kind
// note titled "Linked note", direction Dex follows and never copies (features/pt-context-budgets.clan, owner 2026-12-11),
// never joined onto JobInput.text, which holds the person's own words. The job's inputs keep a 'text' row for each.

import type { Id, LinkEndpoint, Op, ProductionDocument } from '../contracts/types'
import { linkedWords, scopeOf } from '../model/scope'

type Doc = ProductionDocument

/** The ops that read a node's linked notes: making from it, planning it, writing it (a relay test holds that each of them
 *  keeps the note kind in common opReads). */
export const READS_WORDS: readonly Op[] = ['generate', 'shot_list', 'frame', 'clip', 'write']

/** The nodes whose linked texts a job on `node` reads: the node, and for a shot its storyboard and the videos it renders to.
 *  `from`: the selection a canvas Generate is made from (features/claude-layer.clan item 1): its job runs on a node nothing
 *  links into, so what is linked into the selected pictures, notes and sketch is read instead, after the node's own. */
export function readers(d: Doc, node: LinkEndpoint, from: readonly LinkEndpoint[] = []): Id[] {
  const extra = from.map((e) => e.id)
  const own = ownReaders(d, node)
  return [...own, ...extra.filter((id, i) => !own.includes(id) && extra.indexOf(id) === i)]
}

function ownReaders(d: Doc, node: LinkEndpoint): Id[] {
  if (node.kind !== 'shot') return [node.id]
  const sb = d.shots[node.id]?.storyboard_id
  if (!sb) return [node.id]
  const videos = Object.values(d.links ?? {}).filter((l) => l.role === 'renders' && l.from.id === sb).map((l) => l.to.id)
  const own = d.storyboards[sb]?.video_id
  return [node.id, sb, ...videos, ...(own ? [own] : [])]
}

/** The ops on a shot that read only the texts linked into that shot (UAT round 3 R3-12, round 4 S2-1: the note that
 *  feeds the script reached every frame through the storyboard, and Dex drew all four beats as a 2x2 collage in frame
 *  3). A frame has its own beat (input.shot, and shot 1's beat as input.script); the note stays for planning. */
const OWN_WORDS_ONLY: readonly Op[] = ['frame']

/** The linked texts a job on `node` reads, each once, in link order. `op`: a frame on a shot reads the shot's own. */
export function linkedTexts(d: Doc, node: LinkEndpoint, op?: Op, scopeFrom: readonly LinkEndpoint[] = []): { id: Id; linkId?: Id; words: string }[] {
  const out = new Map<Id, { id: Id; linkId?: Id; words: string }>()
  const from = op && node.kind === 'shot' && OWN_WORDS_ONLY.includes(op) ? [node.id] : readers(d, node, scopeFrom)
  for (const n of from) for (const t of linkedWords(scopeOf(d, n))) if (!out.has(t.id)) out.set(t.id, t)
  return [...out.values()]
}
