// A node's scope (ui-behaviour 3.16, 3.4, 3.6): everything linked into a node, read from the
// document alone. The node card's inputs strip, the editors' references lists and "What Dex will
// send" all read this one function, so they always agree, and each re-reads it on every document
// change, so a link added or taken away shows everywhere at once.
//
// What is in a node's scope, in the order the strip shows it:
// - upstream: the script that drives it, the storyboard that renders it (their links);
// - each other link into it: a board or group (and the references on it), a whole key (and each of
//   its views: owner 2026-10-15), a single reference with its role, a sketch area or drawing, a note or ink group, a document, the brand board,
//   a frame (a shot's frame or layout, a format set's master), a Brief node (features/brief-node.clan);
// - what upstream nodes have linked in (a storyboard sees its script's references), once; a node
//   has one brief: its own linked Brief node, else the nearest one upstream (a Script's brief carries
//   on to the Storyboard and Video it drives; an explicit link downstream overrides it);
// - @-mentions in its own text that nothing above brings in (not yet linked: the auto-link of
//   3.6 links them on pick), and @words that name no reference at all (3.6 unknown names).
//
// Board membership is the canvas's (what sits in the board's frame), which the document does not
// hold: pass `members` to resolve it. Without it, a board holds the references whose key is its
// name prefix (3.6: a picture dropped on a board is named with the board's prefix), else, for a
// picture board, those whose role is its purpose.

import type {
  Board, BoardPurpose, Id, Link, LinkEndpoint, LinkEndpointKind, LinkRole, NamedRef, ProductionDocument, RefRole, Sha256, Shot,
} from '../contracts/types'
import { beatsOf, currentFrame, refName, scenesOf, shotsOf, storyboardOfVideo } from './selectors'
import { keyViews } from '../lib/names'
import { routesAppName } from '../brief/routes'

type Doc = ProductionDocument

/** Where an item comes from: its own link, a board or group linked in, a node upstream, or only a mention in the text. */
export type ScopeVia = 'link' | 'board' | 'upstream' | 'mention'

export type ScopeKind = LinkEndpointKind | 'key' | 'unknown'

export interface ScopeItem {
  /** What it is: a link endpoint's kind, a key (a bare @key: the whole character), or an @word naming nothing. */
  kind: ScopeKind
  /** The entity id (ref_…, board_…), the scene id of a group, note or ink, or the @word for an unknown name. */
  id: Id
  via: ScopeVia
  /** The link into this node that brings it in: its own, its board's or group's, or the upstream node's. Absent for a mention only. */
  linkId?: Id
  /** The link's role (character, lighting, drives, input, note, …); a reference's own role when only mentioned. */
  role: LinkRole
  /** @name without the @ (maya_front, or maya for a key), for references and unknown names. */
  name?: string
  /** The chip's words: "@maya_front", "golden hour · lighting", "Locations · 2", "Script · First Light". */
  label: string
  /** A picture for the row. */
  asset?: Sha256
  /** A drawing: a sketch area, an ink group, or a picture drawn on the canvas. */
  drawn?: boolean
  /** Ids of the node's shots whose text names it ("@maya · character · 1 2 4 5"). */
  usedBy: Id[]
  /** For a board or group: how many references it brings in; for a key: how many views. */
  count?: number
  /** For a linked key: the views one job sends (at most 4; lib/names keyViews), by ref id. */
  sends?: Id[]
  /** A view of a linked key that stays out of a send (past the key's 4). */
  held?: boolean
  /** The board or group item this one came in through (via 'board'), or the upstream node (via 'upstream'). */
  through?: Id
  /** A linked text's words (features/canvas-text.clan): the node's input words. */
  words?: string
  /** A Research node (kind brief, features/pt-upstream-node-open.clan): background for jobs, never the node's brief. */
  research?: true
  /** A linked Film's (or ad render's) chosen shot frames, in shot order (features/pt-link-anything.clan): offered to
   *  Claude as pictures it may add, never sent as the video. */
  frames?: FilmFrame[]
  /** A linked media file's kind (features/pt-media-inputs.clan). A video linked as an input offers its read's stills as
   *  `frames` (n: the still's place, atS: its time); motion, voice and track go as words until part 2 sends the file. */
  mediaKind?: 'video' | 'audio'
}

/** One chosen shot frame of a Film, as a job may offer it. */
export interface FilmFrame {
  /** The frame (frames[id]). */
  id: Id
  shotId: Id
  /** The shot's number on its storyboard, 1-based. */
  n: number
  asset: Sha256
  /** A media file's still: its time in the file (features/pt-media-inputs.clan). */
  atS?: number
}

/** A Film's chosen shot frames, in its storyboard's shot order: each shot's current pick, when it has one. */
export function filmFrames(d: Doc, videoId: Id): FilmFrame[] {
  const sb = storyboardOfVideo(d, videoId)
  if (!sb) return []
  return shotsOf(d, sb.id).flatMap((s, i) => {
    const f = currentFrame(d, s)
    return f?.asset ? [{ id: f.id, shotId: s.id, n: i + 1, asset: f.asset }] : []
  })
}

/** A media file's stills as offered frames (features/pt-media-inputs.clan): each with an id of its own (the file's id with
 *  its place in the last character, as the relay's refs need a distinct id) and its time. */
export function mediaStills(d: Doc, mediaId: Id): FilmFrame[] {
  const m = d.media?.[mediaId]
  if (!m || m.kind !== 'video') return []
  const ulid = mediaId.replace(/^media_/, '')
  return (m.stills ?? []).slice(0, 6).map((st, i) => ({ id: `still_${ulid.slice(0, 25)}${i}`, shotId: '', n: i + 1, asset: st.asset, atS: st.at_s }))
}

/** "12.4 s": a media file's length as its card and chips say it. */
export const secondsWords = (s: number) => `${(Math.round(s * 10) / 10).toFixed(1)} s`

/** A chip's few words of a text: its first line, cut at a word near 28 characters. */
export function firstWords(words: string, max = 28): string {
  const line = words.trim().split('\n')[0].trim()
  if (line.length <= max) return line
  const cut = line.slice(0, max + 1)
  const at = cut.lastIndexOf(' ')
  return `${(at > 8 ? cut.slice(0, at) : line.slice(0, max)).trimEnd()}…`
}

/** The words of the texts linked into a node (its own links, and up its chain), for its job's input words. */
export function linkedWords(items: readonly ScopeItem[]): { id: Id; linkId?: Id; words: string }[] {
  return items.filter((it) => it.kind === 'text' && it.via !== 'mention' && it.words?.trim()).map((it) => ({ id: it.id, ...(it.linkId ? { linkId: it.linkId } : {}), words: it.words!.trim() }))
}

export interface ScopeOptions {
  /** The references on a board or in a group, as the canvas places them. */
  members?: (endpoint: LinkEndpoint) => Id[] | undefined
}

/** "Script · First Light", or "Script" while it has only its default name. */
const titled = (kind: string, title: string | undefined) => (title && title.trim().toLowerCase() !== kind.toLowerCase() ? `${kind} · ${title}` : kind)
const values = <T>(m: Record<string, T> | undefined): T[] => Object.values(m ?? {})
const MENTION = /(?<![\w@])@([a-z][a-z0-9]{1,23}(?:_[a-z0-9][a-z0-9-]{0,31})?)/g
const UPSTREAM: LinkRole[] = ['drives', 'renders']
const ORDER: ScopeKind[] = ['brief', 'brand_clan', 'script', 'storyboard', 'video', 'board', 'group', 'ref', 'key', 'sketch', 'ink', 'frame', 'render', 'shot', 'note', 'text', 'document', 'media', 'format_set', 'set', 'unknown']
const PURPOSE_ROLES: Partial<Record<BoardPurpose, RefRole[]>> = {
  character: ['character'], location: ['location'], product: ['product'],
  reference: ['lighting', 'composition', 'style', 'wardrobe', 'pose', 'prop', 'texture', 'colour', 'layout', 'other'],
  brand: ['logo', 'palette', 'typography', 'brand_rule', 'document'],
}

/** The kind of the entity with this id, among the nodes a link can point at. */
export function nodeKindOf(d: Doc, id: Id): LinkEndpointKind | null {
  const maps: [LinkEndpointKind, Record<string, unknown> | undefined][] = [
    ['script', d.scripts], ['storyboard', d.storyboards], ['video', d.videos], ['sketch', d.sketches], ['format_set', d.format_sets],
    ['shot', d.shots], ['board', d.boards], ['ref', d.refs], ['frame', d.frames], ['render', d.renders], ['document', d.documents],
    ['brief', d.briefs], ['brand_clan', d.brand_clans], ['media', d.media], ['set', d.sets],
  ]
  for (const [k, m] of maps) if (m?.[id]) return k
  return null
}

/** The shots whose text belongs to a node: a script's (through its scenes), a storyboard's, a video's storyboard's, a shot itself. */
function shotsFor(d: Doc, kind: LinkEndpointKind | null, id: Id): Shot[] {
  if (kind === 'shot') return d.shots[id] ? [d.shots[id]] : []
  if (kind === 'storyboard') return shotsOf(d, id)
  if (kind === 'script') {
    // Its scenes' shots, and the shots of the storyboards it drives (what the Script editor shows).
    const scenes = new Set(scenesOf(d, id).map((s) => s.id))
    const boards = new Set(values(d.links).filter((l) => l.role === 'drives' && l.from.id === id && l.to.kind === 'storyboard').map((l) => l.to.id))
    return values(d.shots).filter((s) => (s.scene_id && scenes.has(s.scene_id)) || boards.has(s.storyboard_id))
      .sort((a, b) => (a.storyboard_id < b.storyboard_id ? -1 : a.storyboard_id > b.storyboard_id ? 1 : a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0))
  }
  if (kind === 'video') {
    const sb = values(d.links).find((l) => l.role === 'renders' && l.to.kind === 'video' && l.to.id === id)
    return sb ? shotsOf(d, sb.from.id) : []
  }
  return []
}

/** What a fragment names: its mention nodes' ids (with the label each was inserted with), and the
 *  @words typed in its text and in the flat fields. */
function mentionsIn(prose: unknown, texts: (string | undefined)[]): { ids: { id: Id; label?: string }[]; words: string[] } {
  const ids: { id: Id; label?: string }[] = []
  const all = [...texts]
  const walk = (n: unknown) => {
    if (!n || typeof n !== 'object') return
    const node = n as { type?: string; text?: unknown; attrs?: { id?: unknown; label?: unknown }; content?: unknown[] }
    if (node.type === 'mention' && typeof node.attrs?.id === 'string') ids.push({ id: node.attrs.id, ...(typeof node.attrs.label === 'string' ? { label: node.attrs.label } : {}) })
    if (node.type === 'text' && typeof node.text === 'string') all.push(node.text)
    for (const c of node.content ?? []) walk(c)
  }
  walk(prose)
  const words: string[] = []
  for (const t of all) for (const m of (t ?? '').matchAll(MENTION)) words.push(m[1])
  return { ids, words }
}

/** What a reference id or @name stands for: a ref (one look) or a key (the whole character). */
function resolve(d: Doc, idOrName: { id?: Id; name?: string }): { kind: 'ref' | 'key'; id: Id } | null {
  if (idOrName.id) {
    if (d.refs?.[idOrName.id]) return { kind: 'ref', id: idOrName.id }
    if (d.keys?.[idOrName.id]) return { kind: 'key', id: idOrName.id }
    return null
  }
  const name = idOrName.name ?? ''
  const ref = values(d.refs).find((r) => refName(r) === name)
  if (ref) return { kind: 'ref', id: ref.id }
  const key = !name.includes('_') ? values(d.keys).find((k) => k.key === name) : undefined
  return key ? { kind: 'key', id: key.id } : null
}

/** Whether an @word names a Brand Clan node's logo (it has one): @logo, @brand_logo, or @<name>_logo where <name> is the
 *  Brand Clan's title or client name, whole or any one of its words, without spaces or marks ("LEGRANT Group": legrant,
 *  legrantgroup). */
function namesClanLogo(d: Doc, clanId: Id, word: string): boolean {
  const clan = d.brand_clans?.[clanId]
  if (!clan?.logo) return false
  const w = word.toLowerCase()
  if (w === 'logo' || w === 'brand_logo') return true
  const m = /^([a-z0-9]+)_logo$/.exec(w)
  if (!m) return false
  const slug = (x: string) => x.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '')
  const names = [clan.title, clan.client?.name].filter((x): x is string => !!x?.trim())
  return names.some((n) => slug(n) === m[1] || n.split(/\s+/).some((part) => slug(part).length > 1 && slug(part) === m[1]))
}

function boardMembers(d: Doc, b: Board): Id[] {
  const refs = values(d.refs)
  const byPrefix = b.name_prefix ? refs.filter((r) => r.key === b.name_prefix) : []
  if (byPrefix.length) return byPrefix.map((r) => r.id)
  const roles = PURPOSE_ROLES[b.purpose]
  return roles ? refs.filter((r) => roles.includes(r.role)).map((r) => r.id) : []
}

const isDrawn = (d: Doc, r: NamedRef) => !!r.asset && d.assets?.[r.asset]?.origin === 'drawn'

function refItem(d: Doc, r: NamedRef, via: ScopeVia, role: LinkRole, linkId?: Id, through?: Id, ownLink = false): ScopeItem {
  const name = refName(r)
  const label = ownLink && r.label ? `${r.label} · ${role}` : ownLink && role !== r.role ? `@${name} · ${role}` : `@${name}`
  return { kind: 'ref', id: r.id, via, role, name, label, ...(r.asset ? { asset: r.asset } : {}), ...(isDrawn(d, r) ? { drawn: true } : {}), usedBy: [], ...(linkId ? { linkId } : {}), ...(through ? { through } : {}) }
}

/** One link's items: the thing it brings in, and for a board or group the references on it. */
function linkItems(d: Doc, l: Link, via: ScopeVia, opts: ScopeOptions, through?: Id): ScopeItem[] {
  const e = l.from
  const base = { via, linkId: l.id, role: l.role, usedBy: [] as Id[], ...(through ? { through } : {}) }
  switch (e.kind) {
    case 'ref': {
      const r = d.refs?.[e.id]
      return r ? [refItem(d, r, via, l.role, l.id, through, true)] : []
    }
    case 'key': {
      // The whole character: one chip, "@samurai · 3 views", then each view with its own role.
      const k = d.keys?.[e.id]
      if (!k) return []
      const { views, sent } = keyViews(d, k.key)
      const n = views.length
      const head: ScopeItem = {
        ...base, kind: 'key', id: e.id, name: k.key, label: `@${k.key} · ${n} ${n === 1 ? 'view' : 'views'}`, count: n,
        sends: sent.map((r) => r.id), ...(sent[0]?.asset ? { asset: sent[0].asset } : {}),
      }
      return [head, ...views.map((r) => ({ ...refItem(d, r, via === 'link' ? 'board' : via, r.role, l.id, e.id), ...(sent.includes(r) ? {} : { held: true }) }))]
    }
    case 'board':
    case 'group': {
      const b = e.kind === 'board' ? d.boards?.[e.id] : undefined
      const members = (opts.members?.(e) ?? (b ? boardMembers(d, b) : [])).filter((id) => d.refs?.[id])
      const title = b?.title ?? (l.label || 'Group')
      // A Characters or Locations board counts its characters or places, not their pictures (live round 4: "Characters · 6").
      const cast = b?.purpose === 'character' || b?.purpose === 'location'
      const shown = cast ? new Set(members.map((id) => d.refs[id].key)).size : members.length
      const head: ScopeItem = { ...base, kind: e.kind, id: e.id, label: members.length ? `${title} · ${shown}` : title, count: members.length }
      return [head, ...members.map((id) => refItem(d, d.refs[id], via === 'link' ? 'board' : via, d.refs[id].role, l.id, e.id))]
    }
    case 'script': {
      const s = d.scripts?.[e.id]
      return [{ ...base, kind: 'script', id: e.id, label: titled('Script', s?.title) }]
    }
    case 'storyboard': {
      const s = d.storyboards?.[e.id]
      return [{ ...base, kind: 'storyboard', id: e.id, label: titled('Storyboard', s?.title) }]
    }
    case 'video': {
      const v = d.videos?.[e.id]
      const frames = filmFrames(d, e.id)
      return [{ ...base, kind: 'video', id: e.id, label: titled('Film', v?.title), ...(frames.length ? { frames } : {}) }]
    }
    case 'document': {
      const doc = d.documents?.[e.id]
      return [{ ...base, kind: 'document', id: e.id, label: doc ? `${doc.file_name} · ${doc.pages} ${doc.pages === 1 ? 'page' : 'pages'}` : 'Document' }]
    }
    case 'sketch': {
      const s = d.sketches?.[e.id]
      return [{ ...base, kind: 'sketch', id: e.id, label: `Sketch${s?.ratio ? ` · ${s.ratio}` : ''}`, drawn: true }]
    }
    case 'media': {
      // A Video or Audio file (features/pt-media-inputs.clan): "run-ref.mp4 · motion"; a video linked as an input offers its stills.
      const m = d.media?.[e.id]
      if (!m) return []
      // As an input its stills are offered to Claude (jobs/candidates.ts, with where they came from); every other use goes as
      // words, or as itself where the clip's model takes it (features/pt-claude-picks.clan: media are words, not pictures).
      const stills = l.role === 'input' ? mediaStills(d, e.id) : []
      return [{ ...base, kind: 'media', id: e.id, mediaKind: m.kind, label: `${m.file_name} · ${l.role}`, ...(stills.length ? { frames: stills } : {}) }]
    }
    case 'frame': {
      const f = d.frames?.[e.id]
      return [{ ...base, kind: 'frame', id: e.id, label: `Frame v${f?.version ?? 1} · ${l.role}`, ...(f ? { asset: f.asset } : {}) }]
    }
    case 'render': {
      // An ad render is a video file: what a picture job may use of it is its film's frames (features/pt-link-anything.clan).
      const r = d.renders?.[e.id]
      const frames = r?.video_id ? filmFrames(d, r.video_id) : []
      return [{ ...base, kind: 'render', id: e.id, label: `Ad v${r?.version ?? 1}`, ...(r ? { asset: r.asset } : {}), ...(frames.length ? { frames } : {}) }]
    }
    case 'ink':
      return [{ ...base, kind: 'ink', id: e.id, label: l.label || 'Ink', drawn: true }]
    case 'note':
      return [{ ...base, kind: 'note', id: e.id, label: l.label || 'Note' }]
    case 'brief': {
      // A Brief node (features/brief-node.clan): "Brief · First Light brief · v2".
      const b = d.briefs?.[e.id]
      if (b?.research) return [{ ...base, kind: 'brief', id: e.id, research: true, label: `Research · ${b.title} · v${b.source.version}` }]
      return b ? [{ ...base, kind: 'brief', id: e.id, label: b.route ? `${routesAppName(b.source.app_id)} · ${b.route.name} · v${b.route.version ?? 1}` : `Brief · ${b.title} · v${b.source.version}` }] : []
    }
    case 'brand_clan': {
      // A Brand Clan node (Brand Clan phase 2): "Brand Clan · Zero · v2".
      const b = d.brand_clans?.[e.id]
      return b ? [{ ...base, kind: 'brand_clan', id: e.id, label: `Brand Clan · ${b.title} · v${b.source.version}` }] : []
    }
    case 'set': {
      // A Set node (features/set-node.clan): "Set · Summer Sound". Its stills go as layout pictures (set-views).
      const x = d.sets?.[e.id]
      if (!x) return []
      // Into a storyboard its views come too, in shot order, each a layout picture (features/set-views.clan); a shot
      // gets its one view through that still's own layout link.
      const views = l.to.kind === 'shot' ? [] : Object.entries(x.views ?? {})
        .filter(([cam]) => x.cameras?.[cam])
        .sort(([a], [b]) => { const ra = x.cameras?.[a]?.rank ?? '', rb = x.cameras?.[b]?.rank ?? ''; return ra < rb ? -1 : ra > rb ? 1 : a < b ? -1 : 1 })
        .map(([, v]) => d.refs?.[v.ref]).filter((r): r is NamedRef => !!r)
      const head: ScopeItem = { ...base, kind: 'set', id: e.id, label: titled('Set', x.name), ...(views.length ? { count: views.length } : {}) }
      return [head, ...views.map((r) => refItem(d, r, via === 'link' ? 'board' : via, 'layout', l.id, e.id))]
    }
    case 'text': {
      // A text on the canvas (features/canvas-text.clan): its words are the node's input words.
      const t = d.texts?.[e.id]
      return t ? [{ ...base, kind: 'text', id: e.id, label: `Text: ${firstWords(t.words)}`, words: t.words }] : []
    }
    default:
      return [{ ...base, kind: e.kind, id: e.id, label: l.label || e.kind }]
  }
}

/**
 * Everything linked into a node, and what its text names (ui-behaviour 3.16). One item per thing:
 * the first way it comes in wins (its own link, then a board, then upstream, then a mention).
 */
export function scopeOf(d: Doc, nodeId: Id, opts: ScopeOptions = {}): ScopeItem[] {
  const kind = nodeKindOf(d, nodeId)
  const links = values(d.links)
  const into = (id: Id) => links.filter((l) => l.to.id === id).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const items: ScopeItem[] = []
  const seen = new Set<string>()
  const add = (it: ScopeItem) => {
    const k = `${it.kind}:${it.id}`
    if (seen.has(k)) return
    // One brief per node: its own link first, else the nearest upstream; any other is not in scope. A Research node is not a
    // brief: it never takes the brief's place, nor is it kept out by one (features/pt-upstream-node-open.clan).
    if (it.kind === 'brief' && !it.research && items.some((x) => x.kind === 'brief' && !x.research)) return
    seen.add(k)
    items.push(it)
  }
  const own = into(nodeId)
  // A reference's own link before the board it also sits on, so its chip shows.
  const grouped = (l: Link) => Number(l.from.kind === 'board' || l.from.kind === 'group' || l.from.kind === 'key')
  for (const l of [...own].sort((a, b) => grouped(a) - grouped(b))) for (const it of linkItems(d, l, 'link', opts)) add(it)
  // Upstream: what the driving script or rendering storyboard has linked in, up the chain, once.
  const visited = new Set([nodeId])
  const stack = own.filter((l) => UPSTREAM.includes(l.role)).map((l) => l.from.id)
  // An implicit storyboard is part of its video and has no drives/renders link of its own (it is owned
  // by `video_id`): walk up to the video so it inherits the video's scope, and the script that drives
  // the video. Without this, a shot made "straight from the script" carried none of the script's
  // references — @on linked to the Script reached no shot (owner 2026-11-04).
  const selfSb = d.storyboards?.[nodeId]
  if (selfSb?.implicit && selfSb.video_id) stack.push(selfSb.video_id)
  while (stack.length) {
    const up = stack.shift()!
    if (visited.has(up)) continue
    visited.add(up)
    for (const l of into(up)) {
      if (UPSTREAM.includes(l.role)) { stack.push(l.from.id); add({ ...linkItems(d, l, 'upstream', opts, up)[0], linkId: l.id }); continue }
      for (const it of linkItems(d, l, 'upstream', opts, up)) add(it)
    }
  }
  // A Format set made from a video (its master: the video, or an ad render of it) reads that video's brief, as
  // a Storyboard reads its Script's; an explicit link into the set overrides it (owner 2026-11-18, features/brief-node.clan).
  if (kind === 'format_set' && !items.some((x) => x.kind === 'brief' && !x.research)) {
    const m = d.format_sets?.[nodeId]?.master
    const film = m?.kind === 'video' ? m.id : m?.kind === 'render' ? d.renders?.[m.id]?.video_id : undefined
    const carried = film && d.videos?.[film] ? scopeOf(d, film, opts).find((x) => x.kind === 'brief' && !x.research) : undefined
    if (carried) add({ ...carried, via: 'upstream', through: film })
  }
    // The node's own text: its shots (action, direction, beats) and, for a script, its scenes.
  const shots = shotsFor(d, kind, nodeId)
  const named = new Map<string, Id[]>() // kind:id → shots naming it
  const unknown = new Map<string, Id[]>()
  const note = (k: string, shot: Id | null, into: Map<string, Id[]>) => {
    const list = into.get(k) ?? []
    if (shot && !list.includes(shot)) list.push(shot)
    into.set(k, list)
  }
  const take = (prose: unknown, texts: (string | undefined)[], shot: Id | null, extra: Id[] = []) => {
    const m = mentionsIn(prose, texts)
    for (const { id, label } of [...m.ids, ...extra.map((id) => ({ id, label: undefined }))]) {
      const r = resolve(d, { id })
      if (r) note(`${r.kind}:${r.id}`, shot, named)
      else if (label) note(label, shot, unknown) // a mention whose reference is gone
    }
    for (const w of m.words) {
      const r = resolve(d, { name: w })
      if (r) note(`${r.kind}:${r.id}`, shot, named)
      else note(w, shot, unknown)
    }
  }
  if (kind === 'script') for (const sc of scenesOf(d, nodeId)) take(sc.prose, [sc.text], null)
  for (const s of shots) {
    take(s.prose, [s.action, s.direction], s.id, s.refs ?? [])
    for (const b of beatsOf(d, s.id)) take(b.prose, [b.text], s.id)
  }
  // A key mention (@maya) is used by every look of that key in scope.
  const keyOf = (refId: Id) => {
    const r = d.refs?.[refId]
    return r ? values(d.keys).find((k) => k.key === r.key)?.id : undefined
  }
  for (const it of items) {
    if (it.kind !== 'ref') continue
    const direct = named.get(`ref:${it.id}`) ?? []
    const viaKey = (keyOf(it.id) && named.get(`key:${keyOf(it.id)}`)) || []
    it.usedBy = shots.map((s) => s.id).filter((id) => direct.includes(id) || viaKey.includes(id))
  }
  // A linked key is used wherever the key or any of its views is named.
  for (const it of items) {
    if (it.kind !== 'key') continue
    const views = items.filter((x) => x.kind === 'ref' && x.through === it.id)
    const used = new Set([...(named.get(`key:${it.id}`) ?? []), ...views.flatMap((v) => v.usedBy)])
    it.usedBy = shots.map((s) => s.id).filter((id) => used.has(id))
  }
  for (const [k, used] of named) {
    const [kk, id] = k.split(/:(.*)/s) as ['ref' | 'key', Id]
    if (seen.has(k)) continue
    if (kk === 'key' && items.some((it) => it.kind === 'ref' && d.refs[it.id]?.key === d.keys[id]?.key)) continue // a look of it is in scope
    if (kk === 'ref') add({ ...refItem(d, d.refs[id], 'mention', d.refs[id].role), usedBy: used })
    else add({ kind: 'key', id, via: 'mention', role: d.keys[id].role, name: d.keys[id].key, label: `@${d.keys[id].key}`, usedBy: used })
  }
  for (const [w, used] of unknown) {
    // @logo, @<brand>_logo: the logo of a Brand Clan in scope, never "no ref yet" (UAT 2026-12-11, #18: @legrant_logo with the
    // LEGRANT Brand Clan linked). The Brand Clan's item counts the shots that name it.
    const clan = items.find((it) => it.kind === 'brand_clan' && namesClanLogo(d, it.id, w))
    if (clan) { clan.usedBy = [...new Set([...clan.usedBy, ...used])]; continue }
    add({ kind: 'unknown', id: w, via: 'mention', role: 'other', name: w, label: `@${w}`, usedBy: used })
  }
  const rank = (it: ScopeItem) => (it.via === 'mention' ? 100 : 0) + (it.via === 'upstream' ? 50 : 0) + ORDER.indexOf(it.kind)
  return items.map((it, i) => ({ it, i })).sort((a, b) => {
    // A board's references stay right after their board.
    const ra = a.it.through && a.it.via === 'board' ? rank(items.find((x) => x.id === a.it.through) ?? a.it) : rank(a.it)
    const rb = b.it.through && b.it.via === 'board' ? rank(items.find((x) => x.id === b.it.through) ?? b.it) : rank(b.it)
    return ra - rb || a.i - b.i
  }).map((x) => x.it)
}

/** The items a node's inputs strip shows: one chip per link into it (3.16), upstream nodes first. */
export function inputChips(items: ScopeItem[]): ScopeItem[] {
  return items.filter((it) => it.via === 'link')
}

/** The references (and keys, and unknown names) in scope, for an editor's references list. */
export function scopeRefs(items: ScopeItem[]): ScopeItem[] {
  return items.filter((it) => it.kind === 'ref' || it.kind === 'key' || it.kind === 'unknown')
}
