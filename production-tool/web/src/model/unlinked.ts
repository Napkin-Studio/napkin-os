// What an action's node leaves out (owner 2026-11-23, features/uat-flow-fixes.clan): the named pictures and the Brief
// the project has that no link, board or upstream node brings into the node's scope. Nothing here links anything.
import type { Id, NamedRef, ProductionDocument } from '../contracts/types'
import { briefsList, briefOf } from '../brief/model'
import { scopeOf } from './scope'
import { beatsOf, refNamed, refsList, scriptOfStoryboard, scriptText, shotSubjects, shotsOf, storyboardOfScript, storyboardOfVideo } from './selectors'
import { isActive } from '../jobs/runner'
import { castFor } from '../jobs/briefBrand'
import { keptFromFirst } from '../jobs/cast'
import { MENTION } from '../lib/names'
import { linkedIntoSet } from '../set/pictureRole'

export interface Unlinked {
  /** One picture per @key, the first of its views: what "Link it" links. A key with any view in scope is not listed. */
  refs: NamedRef[]
  /** The project's Brief (the oldest) when none reaches the node, link or upstream. */
  brief?: { id: Id }
}

/**
 * The rule: a named picture counts when the project has it (a reference with an @key) and the node's action can't reach it
 * (final click-through 2026-12-12: "@maeve … are not linked to the Script/Storyboard/Film" while the Producer had put them
 * on boards linked into the storyboard, and Storyboard 2's frames did send @exterior_wide). The action reaches a picture,
 * or another view of its key, when it is in the scope (a link, a board, an upstream node; a bare mention in the node's text
 * brings nothing) of the node or of the storyboards the action works on: a Script's Plan shots plans the storyboards it
 * drives, a Film's clips are its storyboard's shots. It reaches it too when a shot of those storyboards names it or has it
 * linked (a frame or a clip asks for it, jobs/candidates.ts), and when their plan casts it (jobs/briefBrand.ts castFor:
 * every named picture for a storyboard with no brief, else the linked ones and those the brief or script name) while a
 * plan is still to come: a Script's, or a storyboard with no shots yet. The Brief counts when the project has one and none
 * is in the node's scope. A picture that feeds a set is the set's reference, not one this node lost: it is not listed (UAT
 * 2026-12-21, #552: dropped drawings now take their files' names, and every node would have named all of them).
 */
export function unlinkedFor(d: ProductionDocument, nodeId: Id): Unlinked {
  const reach = reachedKeys(d, nodeId)
  const seen = new Set<string>()
  const refs: NamedRef[] = []
  for (const r of refsList(d)) {
    if (seen.has(r.key) || reach(r) || linkedIntoSet(d, r.id)) continue
    seen.add(r.key)
    refs.push(r)
  }
  const first = briefsList(d)[0]
  return { refs, ...(first && !briefOf(d, nodeId) ? { brief: { id: first.id } } : {}) }
}

/** The storyboards an action on the node works on: a Script's the ones it drives, a Film's its own, a storyboard itself. */
function storyboardsOf(d: ProductionDocument, nodeId: Id): Id[] {
  if (d.storyboards[nodeId]) return [nodeId]
  if (d.videos[nodeId]) { const sb = storyboardOfVideo(d, nodeId); return sb ? [sb.id] : [] }
  if (d.scripts[nodeId]) {
    const driven = Object.values(d.links ?? {}).filter((l) => l.role === 'drives' && l.from.id === nodeId && l.to.kind === 'storyboard' && d.storyboards[l.to.id]).map((l) => l.to.id)
    const main = storyboardOfScript(d, nodeId)?.id
    return [...new Set([...driven, ...(main ? [main] : [])])]
  }
  return []
}

/** Whether the action on the node reaches a named picture (by its key), as unlinkedFor says. */
function reachedKeys(d: ProductionDocument, nodeId: Id): (r: NamedRef) => boolean {
  const keys = new Set<string>()
  const add = (name: string) => keys.add(d.refs[name]?.key ?? refNamed(d, name)?.key ?? d.keys?.[name]?.key ?? name.split('_')[0])
  const boards = storyboardsOf(d, nodeId)
  for (const id of [nodeId, ...boards]) {
    for (const i of scopeOf(d, id)) {
      if (i.via === 'mention') continue
      if (i.kind === 'key' && i.name) keys.add(i.name)
      if (i.kind === 'ref' && d.refs[i.id]) keys.add(d.refs[i.id].key)
    }
  }
  const casts: ((r: NamedRef) => boolean)[] = []
  for (const sb of boards) {
    const shots = shotsOf(d, sb)
    // The person kept from frame 1 ("Keep a person from this frame"): later frames send them by name (jobs/cast.ts castRefs),
    // so the Storyboard, its Script and its Film reach them (UAT 2026-12-12, #102: "@orla is not linked…" after keeping her).
    const kept = keptFromFirst(d, sb)
    if (kept) keys.add(kept.key)
    for (const s of shots) {
      for (const n of shotSubjects(d, s)) add(n)
      const said = [s.action, s.direction, ...beatsOf(d, s.id).map((b) => b.text)].filter(Boolean).join('\n')
      for (const m of said.matchAll(MENTION)) add(m[1])
      for (const i of scopeOf(d, s.id)) {
        if (i.via === 'mention') continue
        if (i.kind === 'key' && i.name) keys.add(i.name)
        if (i.kind === 'ref' && d.refs[i.id]) keys.add(d.refs[i.id].key)
      }
    }
    // A plan still to come (a Script's Plan shots, a storyboard with no shots) casts as jobs/plan.ts does.
    if (d.scripts[nodeId] || !shots.length) {
      const script = scriptOfStoryboard(d, sb)
      const cast = castFor(d, sb, script ? scriptText(d, script.id) : '')
      casts.push(cast ?? (() => true))
    }
  }
  // A Script that drives no storyboard yet: its Plan shots makes one, cast from the Script's own brief and words.
  if (d.scripts[nodeId] && !boards.length) casts.push(castFor(d, nodeId, scriptText(d, nodeId)) ?? (() => true))
  return (r) => keys.has(r.key) || casts.some((c) => c(r))
}

/** Whether an action is already running on this node or from it (a job on it, or one that takes it as an input): its link
 *  notice has had its say then (UAT round 4 F21: "not linked … Plan shots won’t use them" stayed up while the Director
 *  agent was planning the shots). */
export function workingFrom(d: ProductionDocument, nodeId: Id): boolean {
  return Object.values(d.jobs ?? {}).some((j) => isActive(j.state) && (j.node?.id === nodeId || (j.inputs ?? []).some((r) => r.ref === nodeId)))
}

/** "Run without it": the nodes (and what they lacked) whose notice the person hid, until the page is reloaded. */
export const dismissed = new Set<string>()
export const resetLinkNotices = () => dismissed.clear()
const NODE: Record<string, string> = { script: 'Script', storyboard: 'Storyboard', video: 'Film' }
const ACTION: Record<string, string> = { script: 'Plan shots', storyboard: 'Drawing', video: 'Making the film' }

/** "@a is not linked to the Script. Plan shots won’t use it." */
export function noticeWords(kind: 'script' | 'storyboard' | 'video', names: string[]): string {
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
  return `${list} ${names.length === 1 ? 'is' : 'are'} not linked to the ${NODE[kind]}. ${ACTION[kind]} won’t use ${names.length === 1 ? 'it' : 'them'}.`
}
