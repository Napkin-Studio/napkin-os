// Editing a node's inputs from its strip (ui-behaviour 3.16): what "+ Link input" offers, and the
// question a chip's × asks first when shots use what it brings in. Pure: read from the document as the
// canvas has it alive (model/live.ts), so a deleted picture is never offered.

import type { BriefNode, LinkRole, Id, LinkEndpoint, ProductionDocument, Sha256 } from '../contracts/types'
import { isKeyGroup, keyViews } from '../lib/names'
import type { LinkRole as CoreRole } from '../canvas/core/links'
import { ROLE_WORDS, usesOf } from '../canvas/nodes/mediaWords'
import { linkInputCheck } from '../canvas/nodes/nodes'
import { firstWords, nodeKindOf, type ScopeItem } from '../model/scope'
import { refName, refsList, shotNumber } from '../model/selectors'
import { routesAppName } from '../brief/routes'

type Doc = ProductionDocument

/** One thing "+ Link input" can link: a board, a key's group of views, a single reference, a brief, a text, a document or a Film. */
export interface LinkChoice {
  from: LinkEndpoint
  /** "Locations · board", "@home · 3 views", "@home_closeup". */
  label: string
  /** What it is: "board", "group", or the reference's role. */
  what: string
  asset?: Sha256
  /** Already linked into this node. */
  linked: boolean
  /** Why it cannot be linked here, when it cannot (and is not linked already). */
  reason?: string
  /** A media file's use (features/pt-media-inputs.clan): one row per use it may have here. */
  role?: LinkRole
}

/** The node a strip belongs to, as a link end. */
export function nodeEnd(d: Doc, nodeId: Id): LinkEndpoint | null {
  const kind = nodeKindOf(d, nodeId)
  return kind ? { kind, id: nodeId } : null
}

/** What "+ Link input" offers for a node: its boards, then the keys with two or more views, then each reference, the briefs,
 *  the texts and documents (into one shot, features/pt-link-anything.clan) and the Films. linkRule says which may feed it.
 *  `sound`: an audio file may be read or copied too (features/audio-inputs.clan). */
export function linkChoices(d: Doc, nodeId: Id, sound = false): LinkChoice[] {
  const to = nodeEnd(d, nodeId)
  if (!to) return []
  const into = Object.values(d.links ?? {}).filter((l) => l.to.id === nodeId)
  const choice = (from: LinkEndpoint, label: string, what: string, asset?: Sha256, role?: LinkRole): LinkChoice => {
    const linked = into.some((l) => l.from.id === from.id && (!role || l.role === role))
    const check = linked ? null : linkInputCheck(d, from, to, role)
    const wrong = check?.ok && role && check.role !== role
    return { from, label, what, ...(asset ? { asset } : {}), linked, ...(role ? { role } : {}), ...(check && !check.ok ? { reason: check.reason } : wrong ? { reason: `Not as ${role} here` } : {}) }
  }
  const out: LinkChoice[] = []
  const film = (v: { id: Id; title?: string }) => choice({ kind: 'video', id: v.id }, v.title?.trim() && v.title.trim().toLowerCase() !== 'film' ? `Film · ${v.title.trim()}` : 'Film', 'film')
  const brief = (b: BriefNode) => choice({ kind: 'brief', id: b.id }, b.route ? `${routesAppName(b.source.app_id)} · ${b.route.name} · v${b.route.version ?? 1}` : b.research ? `Research · ${b.title} · v${b.source.version}` : `${b.title} · v${b.source.version}`, 'brief')
  // A radio ad (features/audio-studio.clan) takes only these: its script, a brief, a Brand Clan, films and audio files.
  if (to.kind === 'radio') {
    const named = (t: string | undefined, word: string) => (t?.trim() && t.trim().toLowerCase() !== word.toLowerCase() ? `${word} · ${t.trim()}` : word)
    const byId = <T extends { id: Id }>(m: Record<Id, T> | undefined) => Object.values(m ?? {}).sort((a, z) => (a.id < z.id ? -1 : 1))
    for (const s of byId(d.scripts)) out.push(choice({ kind: 'script', id: s.id }, named(s.title, 'Script'), 'script'))
    for (const b of byId(d.briefs)) out.push(brief(b))
    for (const b of byId(d.brand_clans)) out.push(choice({ kind: 'brand_clan', id: b.id }, named(b.title, 'Brand Clan'), 'brand'))
    for (const m of byId(d.media)) if (m.kind === 'audio') for (const role of usesOf(m, ['track', 'input', 'like'], sound) as LinkRole[]) out.push(choice({ kind: 'media', id: m.id }, m.file_name, sound ? ROLE_WORDS[role as CoreRole]! : 'audio file', undefined, role))
    for (const v of byId(d.videos)) out.push(film(v))
    return out
  }
  for (const b of Object.values(d.boards ?? {}).sort((a, z) => (a.rank < z.rank ? -1 : a.rank > z.rank ? 1 : 0))) {
    out.push(choice({ kind: 'board', id: b.id }, b.title || 'Board', 'board'))
  }
  for (const k of Object.values(d.keys ?? {}).sort((a, z) => (a.key < z.key ? -1 : 1))) {
    if (!isKeyGroup(d, k.key)) continue
    const { views, sent } = keyViews(d, k.key)
    out.push(choice({ kind: 'key', id: k.id }, `@${k.key} · ${views.length} views`, 'group', sent[0]?.asset ?? views[0]?.asset))
  }
  for (const r of refsList(d).sort((a, z) => (refName(a) < refName(z) ? -1 : 1))) {
    out.push(choice({ kind: 'ref', id: r.id }, r.label ? `${r.label} · @${refName(r)}` : `@${refName(r)}`, r.role, r.asset))
  }
  // A Brief node already in the film (features/brief-node.clan): linkRule says where it may feed.
  for (const b of Object.values(d.briefs ?? {}).sort((a, z) => (a.title < z.title ? -1 : 1))) {
    out.push(brief(b))
  }
  // The texts on the canvas and the documents (features/pt-link-anything.clan: a note or a document into one shot).
  for (const t of Object.values(d.texts ?? {}).filter((x) => x.words.trim()).sort((a, z) => (a.id < z.id ? -1 : 1))) {
    out.push(choice({ kind: 'text', id: t.id }, `Text: ${firstWords(t.words)}`, 'text'))
  }
  for (const doc of Object.values(d.documents ?? {}).sort((a, z) => (a.file_name < z.file_name ? -1 : 1))) {
    out.push(choice({ kind: 'document', id: doc.id }, doc.file_name, 'document'))
  }
  // Video and audio files (features/pt-media-inputs.clan): one row per use each may have here (a video as input or motion,
  // an audio file as track or voice, and to be read or copied); only the uses linkRule allows into this node.
  for (const m of Object.values(d.media ?? {}).sort((a, z) => (a.file_name < z.file_name ? -1 : 1))) {
    for (const role of (m.kind === 'video' ? ['motion', 'input'] : usesOf(m, ['input', 'like', 'voice', 'track'], sound)) as LinkRole[]) {
      const c = choice({ kind: 'media', id: m.id }, `${m.file_name} · ${ROLE_WORDS[role as CoreRole] ?? role}`, m.kind === 'video' ? 'video file' : 'audio file', undefined, role)
      if (!c.reason || c.linked) out.push(c)
    }
  }
  // A Film feeds the next thing made (its chosen frames go as pictures Claude may add); never itself.
  for (const v of Object.values(d.videos ?? {}).filter((x) => x.id !== nodeId).sort((a, z) => (a.id < z.id ? -1 : 1))) {
    out.push(film(v))
  }
  return out
}

/** The choices whose words match what was typed (every word, anywhere in the label or what it is). */
export function searchChoices(choices: readonly LinkChoice[], typed: string): LinkChoice[] {
  const words = typed.toLowerCase().replace(/@/g, '').split(/\s+/).filter(Boolean)
  if (!words.length) return [...choices]
  return choices.filter((c) => {
    const hay = `${c.label} ${c.what}`.toLowerCase().replace(/@/g, '')
    return words.every((w) => hay.includes(w))
  })
}

/** The shots (by number) that use what a chip brings in: its own, or, for a board or group, any of its references'. */
function chipShots(d: Doc, items: readonly ScopeItem[], chip: ScopeItem): number[] {
  const ids = new Set(chip.usedBy)
  for (const it of items) if (it.linkId === chip.linkId && it !== chip) for (const s of it.usedBy) ids.add(s)
  return [...ids].map((s) => shotNumber(d, s)).filter((n) => n > 0).sort((a, b) => a - b)
}

const list = (ns: number[]) => (ns.length === 1 ? `${ns[0]}` : `${ns.slice(0, -1).join(', ')} and ${ns.at(-1)}`)

/** The question a chip's × asks before it unlinks (3.16), or null when no shot uses it. */
export function unlinkQuestion(d: Doc, items: readonly ScopeItem[], chip: ScopeItem): string | null {
  const shots = chipShots(d, items, chip)
  if (!shots.length) return null
  const name = chip.kind === 'ref' || chip.kind === 'key' ? `@${chip.name}` : chip.label
  return `${shots.length === 1 ? 'Shot' : 'Shots'} ${list(shots)} ${shots.length === 1 ? 'uses' : 'use'} ${name}. Unlink anyway?`
}
