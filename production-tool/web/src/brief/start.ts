// Napkin's briefs here (features/brief-node.clan): the list Assets › From Napkin shows, and the brief a project is
// born with. There is no brief screen and no brief typed here: the person links one of the agency's Brief Maker
// briefs from Assets › From Napkin, or continues in Production from Brief Maker, and the canvas gets its Brief
// node, alone (owner 2026-11-18: a blank canvas asks nothing).
//
// Continue in › Production is a spin-off (features/production-spinoff.clan): the OS writes the project with the
// brief carried whole under data.upstream.<brief id>, and the project's manifest says which brief that is
// (lineage.carried). The page makes the Brief node from that carried brief, never reading the OS for it.

import type { NodeEnv } from '../canvas/nodes/nodes'
import type { SpunOffFrom } from '../../../clan-store/src'
import { bringBrief } from './canvas'
import { briefFromDocument } from './model'
import { BriefReadError, type BriefSource, type NapkinKind, type OsBriefItem, type OsBriefRead } from './os'
import { BRIEF_APP_ID } from './spine'
import { isTerritories } from './routes'
import { parentTitle } from './parentTitle'
import { isResearch, RESEARCH_APP_ID } from './research'

/** Whether Assets › From Napkin lists anything: this page can read Napkin's library. */
export async function offersStartFromBrief(src: BriefSource): Promise<boolean> {
  return src.available()
}

/** What each kind is called in the picker's words (features/pt-from-napkin-any.clan). */
const NONE: Readonly<Record<NapkinKind, { none: string; make: string; unread: string }>> = {
  brief: { none: 'No briefs', make: 'Write one in Brief Maker, then link it here.', unread: 'Napkin’s briefs could not be read just now.' },
  research: { none: 'No research', make: 'Make one in the Research Tool, then link it here.', unread: 'Napkin’s research could not be read just now.' },
  board: { none: 'No Ideation boards', make: 'Make one in Ideation, then link it here.', unread: 'Napkin’s Ideation boards could not be read just now.' },
}

/** The documents of one kind the picker lists, newest first, and the words to show when there are none or they cannot be
 *  read. By default the film's client's only, and only those are asked for (UAT 2026-12-21, #523: every client's briefs
 *  stood in one client's film); a film with no client lists the documents that have none. `all` (the person asked for it):
 *  every client's, this client's first. */
export async function briefChoices(src: BriefSource, kind: NapkinKind = 'brief', clientId?: string | null, all = false): Promise<{ items: OsBriefItem[]; empty?: string }> {
  try {
    const own = (i: OsBriefItem) => (i.client?.id ?? null) === (clientId ?? null)
    const got = await (all || !clientId ? src.list(kind) : src.list(kind, clientId))
    const items = (all ? [...got] : got.filter(own))
      .sort((a, b) => (own(a) ? 0 : 1) - (own(b) ? 0 : 1) || (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0))
    const w = NONE[kind]
    return items.length ? { items } : { items, empty: `${w.none}${all ? '' : clientId ? ' for this client' : ' without a client'} yet. ${w.make}` }
  } catch (e) {
    return { items: [], empty: e instanceof BriefReadError ? e.message : NONE[kind].unread }
  }
}

/** The brief a project was spun off from, as the OS would have read it: from what the project carries. Null when the
 *  carried data holds no brief under the parent's id (a project made some other way). */
export function carriedBrief(from: SpunOffFrom, upstream: Record<string, Record<string, unknown>> | undefined): OsBriefRead | null {
  const data = upstream?.[from.document_id]
  if (!data || typeof data !== 'object') return null
  // A research parent comes through as the Research node it is (brief/research.ts), never as a brief. Its findings and pinned
  // facts were carried as members, beside the data (SpunOffFrom.findings, .facts): put back where the OS's read has them.
  const research = isResearch(data)
  const full = research && (from.findings?.length || from.facts)
    ? { ...data, projection: { findings: Object.fromEntries((from.findings ?? []).map((f, i) => [typeof f.id === 'string' ? f.id : `f${i}`, f])), pins: from.facts ?? 0 } }
    : data
  return { documentId: from.document_id, title: parentTitle(data, from.title, research ? 'Research' : 'Brief'), appId: research ? RESEARCH_APP_ID : BRIEF_APP_ID, dataSha256: from.data_sha256, version: from.version, data: full }
}

/** Bring the brief this project was born with: its Brief node alone (brief/canvas.ts bringBrief), made from the carried
 *  brief. Once: a project that has a Brief node for it already is left as it is. Null when there is nothing to bring. */
export async function bringCarriedBrief(env: NodeEnv, from: SpunOffFrom | null): Promise<Awaited<ReturnType<typeof bringBrief>> | null> {
  if (!from) return null
  const doc = env.doc.get()
  if (briefFromDocument(doc, from.document_id)) return null
  // A Territories parent is not a brief (its routes are brought by routes.ts): its data is no spine.
  if (isTerritories(doc.upstream?.[from.document_id])) return null
  const read = carriedBrief(from, doc.upstream)
  return read ? bringBrief(env, read, 'spinoff') : null
}
