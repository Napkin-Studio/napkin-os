// The linking rules of ui-behaviour.md 3.4, as data (features/canvas-core.clan).
// LINK_TABLE keeps the spec's words column by column, with the machine columns
// beside them. canLink says whether one kind may feed another and in which
// roles; checkLink applies the limits on a graph. Pure, engine-free.
// contract-v3 publishes linkRole/linkRule and checks them against this file.

import { GENERATING_KINDS, nodeEntry, type NodeKind, type OffCanvasKind } from './nodes'

export type LinkKind = NodeKind | OffCanvasKind

/** A link's role. A reference link's label is the reference's own role (character, location, …). */
export type LinkRole =
  | 'drives' | 'renders' | 'reference' | 'input' | 'note' | 'context' | 'brand'
  | 'master' | 'frame' | 'layout' | 'made_from' | 'note_on_shot' | 'brief'
  /** A media file's uses (features/pt-media-inputs.clan). */
  | 'motion' | 'voice' | 'track'
  /** A Set's link into the storyboard or shot it was made for (features/set-contracts.clan). */
  | 'made_for'
  /** A recording to make it like (features/audio-inputs.clan): its structure, pace and feel, never its words. */
  | 'like'

/** One end of a link: a kind, a board's purpose ('brand'), or a reference's role ('product', 'key_visual'). */
export interface LinkEnd {
  kind: LinkKind
  purpose?: string
  role?: string
  /** A media file's kind (features/pt-media-inputs.clan): each kind has its own uses. */
  mediaKind?: 'video' | 'audio'
}

type Match = LinkEnd

/**
 * How many links a target takes:
 * - 'many': no limit;
 * - 'one-per-target': one link in this role per target (an input port's general rule);
 * - 'one-per-source': one link per source and target (a board or group).
 */
export type LinkLimit = 'many' | 'one-per-target' | 'one-per-source'

export interface LinkRow {
  // The spec's columns, as written.
  fromTo: string
  roleLabel: string
  allowed: string
  effect: string
  // The machine columns.
  sources: readonly Match[]
  /** 'generating' stands for every generating node but a radio ad, which has rows of its own. */
  targets: readonly (Match | 'generating')[]
  /** The roles, per source kind where they differ. */
  roles: readonly LinkRole[]
  rolesBySource?: Partial<Record<LinkKind, readonly LinkRole[]>>
  limit: LinkLimit
  /** Made by the system only; a person cannot drag it. */
  system?: boolean
}

const GENERATING = 'generating' as const

export const LINK_TABLE: readonly LinkRow[] = [
  {
    fromTo: 'Script → Storyboard', roleLabel: '`drives`', allowed: 'One script per storyboard',
    effect: 'Plan shots reads this script. Re-planning merges by shotId and never wipes.',
    sources: [{ kind: 'script' }], targets: [{ kind: 'storyboard' }], roles: ['drives'], limit: 'one-per-target',
  },
  {
    fromTo: 'Storyboard → Video', roleLabel: '`renders`', allowed: 'One storyboard per video; a storyboard can render many videos (cutdowns)',
    effect: 'One clip per shot, from each shot\'s selected frame.',
    sources: [{ kind: 'storyboard' }], targets: [{ kind: 'video' }], roles: ['renders'], limit: 'one-per-target',
  },
  // Owner ruling (Shrey, 2026-10-13), closing the 3.4/3.5 gap: a script may drive a
  // video straight. On Make film Dex asks "Plan a storyboard first?"; planning the
  // storyboard first stays the recommended path, and each tool works on its own.
  {
    fromTo: 'Script → Video', roleLabel: '`drives`', allowed: 'One script per video',
    effect: 'Make clips straight from the script. Make film asks first: "Plan a storyboard first?" (Plan the storyboard first is recommended).',
    sources: [{ kind: 'script' }], targets: [{ kind: 'video' }], roles: ['drives'], limit: 'one-per-target',
  },
  {
    fromTo: 'Reference → any generating node, or a Shot', roleLabel: 'its role (`character`, `location`, `lighting`, …)', allowed: 'Many',
    effect: 'The reference joins that node\'s `@` vocabulary and gets its own link with a "<name> · <role>" chip in the inputs strip. The Director agent words its role ("lighting reference: match its light only").',
    sources: [{ kind: 'picture' }], targets: [GENERATING, { kind: 'shot' }], roles: ['reference'], limit: 'many',
  },
  {
    fromTo: 'Board or group → any generating node', roleLabel: '`input`', allowed: 'One link per board or group',
    effect: 'Everything on the board or in the group joins the node\'s scope. The strip shows "Loc1 · Coast · 3".',
    sources: [{ kind: 'board' }, { kind: 'group' }], targets: [GENERATING], roles: ['input'], limit: 'one-per-source',
  },
  {
    fromTo: 'Note, ink group or Document → any generating node', roleLabel: '`note` or `context`', allowed: 'Many',
    effect: 'The text joins the node\'s instructions (a note) or its background (a document). A document is used only once linked.',
    sources: [{ kind: 'note' }, { kind: 'ink_group' }, { kind: 'document' }], targets: [GENERATING], roles: ['note', 'context'],
    rolesBySource: { note: ['note'], ink_group: ['note'], document: ['context'] }, limit: 'many',
  },
  {
    fromTo: 'Brand board → any generating node', roleLabel: '`brand`', allowed: 'One',
    effect: 'The Director agent writes the brand rules into every prompt; the Review agent judges results against them (3.18).',
    sources: [{ kind: 'board', purpose: 'brand' }], targets: [GENERATING], roles: ['brand'], limit: 'one-per-target',
  },
  // UAT round 3 R2-5: "Not a target for a brand board" on a note. A Brand board linked into a note means "use this
  // brand" for whatever the note feeds (jobs/context.ts brandWork): the palette as accents, the type, the rules.
  {
    fromTo: 'Brand board → Note', roleLabel: '`brand`', allowed: 'One',
    effect: 'Use this brand: whatever the note feeds reads the brand rules, the palette (as accents) and the type.',
    sources: [{ kind: 'board', purpose: 'brand' }], targets: [{ kind: 'note' }], roles: ['brand'], limit: 'one-per-target',
  },
  {
    fromTo: 'Frame, key visual or Video → Format set', roleLabel: '`master`', allowed: 'One master per set',
    effect: 'Art Director adapts the master (3.19). Created by Art Director.',
    sources: [{ kind: 'generated' }, { kind: 'picture', role: 'key_visual' }, { kind: 'video' }], targets: [{ kind: 'format_set' }],
    roles: ['master'], limit: 'one-per-target', system: true,
  },
  {
    fromTo: 'Image, frame or generated picture → Shot', roleLabel: '`frame` or `layout` (asks which on drop)', allowed: 'One `frame`, one `layout` per shot',
    effect: 'Used as the shot\'s frame, or as a layout guide.',
    sources: [{ kind: 'picture' }, { kind: 'drawing' }, { kind: 'generated' }], targets: [{ kind: 'shot' }], roles: ['frame', 'layout'], limit: 'one-per-target',
  },
  {
    fromTo: 'Sketch area → Frame', roleLabel: '`made from`', allowed: 'Created by the system only',
    effect: 'Records where a frame came from.',
    sources: [{ kind: 'sketch' }], targets: [{ kind: 'generated' }], roles: ['made_from'], limit: 'one-per-target', system: true,
  },
  {
    fromTo: 'Ink group → Shot', roleLabel: '`note on shot N`', allowed: 'Many',
    effect: 'Attaches the ink as a note on that shot (artboard 5).',
    sources: [{ kind: 'ink_group' }], targets: [{ kind: 'shot' }], roles: ['note_on_shot'], limit: 'many',
  },
  // features/brief-node.clan (owner 2026-11-17): a Brief node feeds what makes the film, never a shot (a sketch
  // area since features/pt-link-anything.clan, below). One brief per node; a Script's brief carries on to the Storyboard and Video it drives
  // (model/scope.ts) unless they have one of their own.
  {
    fromTo: 'Brief → Script, Storyboard, Video or Format set', roleLabel: '`brief`', allowed: 'One brief per node (and one research beside it)',
    effect: 'The brief\'s spine goes with every job from that node (and from what its Script drives), within each op\'s budget.',
    sources: [{ kind: 'brief' }], targets: [{ kind: 'script' }, { kind: 'storyboard' }, { kind: 'video' }, { kind: 'format_set' }],
    roles: ['brief'], limit: 'one-per-target',
  },
  // features/pt-link-anything.clan (owner 2026-12-11): a Brief feeds a sketch area too; its Generate reads the brief as a
  // Script's jobs do (brief/model.ts withBrief, through the selection's scope).
  {
    fromTo: 'Brief → Sketch area', roleLabel: '`brief`', allowed: 'One brief per sketch area',
    effect: 'The brief\'s spine goes with the sketch area\'s Generate, within the op\'s budget.',
    sources: [{ kind: 'brief' }], targets: [{ kind: 'sketch' }], roles: ['brief'], limit: 'one-per-target',
  },
  // A note, a text or a document into one shot (the Storyboard editor's shot inputs): that shot's frame and clip read its
  // words (jobs/linkedText.ts) and a frame the document's excerpt (jobs/context.ts); no other shot does.
  {
    fromTo: 'Note or Document → Shot', roleLabel: '`note` or `context`', allowed: 'Many',
    effect: 'The text joins that shot\'s words (a note) or its background (a document); no other shot reads it.',
    sources: [{ kind: 'note' }, { kind: 'document' }], targets: [{ kind: 'shot' }], roles: ['note', 'context'],
    rolesBySource: { note: ['note'], document: ['context'] }, limit: 'many',
  },
  // A Film feeds the next thing made (owner 2026-12-10/11): its shots' chosen frames go as pictures Claude may add, each
  // with its card; Claude attaches only those it gives a reason for (model/scope.ts filmFrames, jobs/select.ts).
  {
    fromTo: 'Film → Script, Storyboard, Film or Sketch area', roleLabel: '`input`', allowed: 'One link per Film',
    effect: 'Its shots\' chosen frames are offered to Claude as pictures; Claude adds the ones it has a reason for.',
    sources: [{ kind: 'video' }], targets: [{ kind: 'script' }, { kind: 'storyboard' }, { kind: 'video' }, { kind: 'sketch' }],
    roles: ['input'], limit: 'one-per-source',
  },
  // A Brand Clan supplies its look and words to every generating node, including sketch areas, or to a note
  // whose words then feed a generating node. The nearest link up the canvas wins (brandClan/model.ts).
  {
    fromTo: 'Brand Clan → any generating node or Note', roleLabel: '`brand`', allowed: 'One Brand Clan per target',
    effect: 'Its words (tone, rules) and look (colours, type, imagery bans) go with jobs from that node, or jobs from nodes that read the note; a closer Brand Clan link wins.',
    sources: [{ kind: 'brand_clan' }], targets: [GENERATING, { kind: 'generated' }, { kind: 'note' }],
    roles: ['brand'], limit: 'one-per-target',
  },
  // Video and audio files (features/pt-media-inputs.clan, owner 2026-12-11): read once, linked with a use. The relay sends
  // the file itself where the model takes it (part 2); everywhere else it goes as its card and the person's words (an input's stills are offered to Claude).
  {
    fromTo: 'Video file → Script, Storyboard, Film, Sketch area or Shot', roleLabel: '`input`', allowed: 'One link per file and target',
    effect: 'Claude reads its card and may add its stills as pictures, with a reason. Every model gets it.',
    sources: [{ kind: 'media', mediaKind: 'video' }], targets: [{ kind: 'script' }, { kind: 'storyboard' }, { kind: 'video' }, { kind: 'sketch' }, { kind: 'shot' }],
    roles: ['input'], limit: 'one-per-source',
  },
  {
    fromTo: 'Video file → Storyboard, Film or Shot', roleLabel: '`motion`', allowed: 'One motion per target',
    effect: 'Move like this: shots copy its camera and pace.',
    sources: [{ kind: 'media', mediaKind: 'video' }], targets: [{ kind: 'storyboard' }, { kind: 'video' }, { kind: 'shot' }],
    roles: ['motion'], limit: 'one-per-target',
  },
  {
    fromTo: 'Audio file → Script or Storyboard', roleLabel: '`track`', allowed: 'One track per target',
    effect: 'The film is timed to it: its length and words go to the script and the shot plan.',
    sources: [{ kind: 'media', mediaKind: 'audio' }], targets: [{ kind: 'script' }, { kind: 'storyboard' }],
    roles: ['track'], limit: 'one-per-target',
  },
  // A Film takes a track per file (part 3, mock 08: a lane each), each at its own start and level; the first times it.
  {
    fromTo: 'Audio file → Film', roleLabel: '`track`', allowed: 'Any number; one per file',
    effect: 'Plays under the film at its start and level; the film is timed to its first track.',
    sources: [{ kind: 'media', mediaKind: 'audio' }], targets: [{ kind: 'video' }],
    roles: ['track'], limit: 'many',
  },
  {
    fromTo: 'Audio file → Film or Shot', roleLabel: '`voice`', allowed: 'One voice per target',
    effect: 'Speak in this voice.',
    sources: [{ kind: 'media', mediaKind: 'audio' }], targets: [{ kind: 'video' }, { kind: 'shot' }],
    roles: ['voice'], limit: 'one-per-target',
  },
  // Into a radio ad a sound to play is the first of its uses.
  {
    fromTo: 'Audio file → Radio ad', roleLabel: '`track`', allowed: 'Any number; one per file',
    effect: 'A sound the ad can use: a cue plays the file as it is.',
    sources: [{ kind: 'media', mediaKind: 'audio' }], targets: [{ kind: 'radio' }], roles: ['track'], limit: 'many',
  },
  // What a recording is for (features/audio-inputs.clan): both send it once to ElevenLabs to be written down.
  {
    fromTo: 'Audio file → Script, Storyboard, Film, Shot or Radio ad', roleLabel: '`input`', allowed: 'Any number; one per file',
    effect: 'Read it: what is said in it informs the work.',
    sources: [{ kind: 'media', mediaKind: 'audio' }], targets: [{ kind: 'script' }, { kind: 'storyboard' }, { kind: 'video' }, { kind: 'shot' }, { kind: 'radio' }],
    roles: ['input'], limit: 'many',
  },
  {
    fromTo: 'Audio file → Script, Storyboard, Film or Radio ad', roleLabel: '`like`', allowed: 'Any number; one per file',
    effect: 'Make it like this: its structure, pace and feel, never its words, names or claims.',
    sources: [{ kind: 'media', mediaKind: 'audio' }], targets: [{ kind: 'script' }, { kind: 'storyboard' }, { kind: 'video' }, { kind: 'radio' }],
    roles: ['like'], limit: 'many',
  },
  // A radio ad (features/audio-studio.clan): sound only, so pictures, boards and notes do not feed it.
  {
    fromTo: 'Script → Radio ad', roleLabel: '`drives`', allowed: 'One script per radio ad',
    effect: 'Its lines, voice-over and sounds become the ad\'s cues when the person asks for it.',
    sources: [{ kind: 'script' }], targets: [{ kind: 'radio' }], roles: ['drives'], limit: 'one-per-target',
  },
  {
    fromTo: 'Brief → Radio ad', roleLabel: '`brief`', allowed: 'One brief per radio ad',
    effect: 'The ad is made for this brief.',
    sources: [{ kind: 'brief' }], targets: [{ kind: 'radio' }], roles: ['brief'], limit: 'one-per-target',
  },
  {
    fromTo: 'Brand Clan → Radio ad', roleLabel: '`brand`', allowed: 'One Brand Clan per radio ad',
    effect: 'The ad is made for this brand.',
    sources: [{ kind: 'brand_clan' }], targets: [{ kind: 'radio' }], roles: ['brand'], limit: 'one-per-target',
  },
  {
    fromTo: 'Film → Radio ad', roleLabel: '`input`', allowed: 'One link per Film',
    effect: 'The film the radio ad goes with.',
    sources: [{ kind: 'video' }], targets: [{ kind: 'radio' }], roles: ['input'], limit: 'one-per-source',
  },
  // A Set (features/set-contracts.clan, contracts item 47): pictures in any role (a site map, artwork for its surfaces, …)
  // and one Brand Clan feed it; it feeds the storyboards and shots it was made for, its views going as layout pictures.
  {
    fromTo: 'Reference → Set', roleLabel: 'its role (`site_map`, `artwork`, `location`, …)', allowed: 'Many',
    effect: 'The Set agent lays the set out from a site map and puts artwork on its surfaces as it is.',
    sources: [{ kind: 'picture' }], targets: [{ kind: 'set' }], roles: ['reference'], limit: 'many',
  },
  {
    fromTo: 'Brand Clan → Set', roleLabel: '`brand`', allowed: 'One Brand Clan per set',
    effect: 'Its colours and rules go with the Set agent\'s jobs.',
    sources: [{ kind: 'brand_clan' }], targets: [{ kind: 'set' }], roles: ['brand'], limit: 'one-per-target',
  },
  {
    fromTo: 'Set → Storyboard', roleLabel: '`made_for`', allowed: 'One link per set and storyboard',
    effect: 'Its camera views go to the storyboard\'s frame jobs as layout pictures.',
    sources: [{ kind: 'set' }], targets: [{ kind: 'storyboard' }], roles: ['made_for'], limit: 'one-per-source',
  },
  {
    fromTo: 'Set → Shot', roleLabel: '`made_for`', allowed: 'One set per shot',
    effect: 'Its view for that shot goes to the shot\'s frame job as a layout picture.',
    sources: [{ kind: 'set' }], targets: [{ kind: 'shot' }], roles: ['made_for'], limit: 'one-per-target',
  },
]

/** The refusals of 3.4, as written. */
export const REFUSALS = [
  { fromTo: 'Anything → Reference, Product, Document, Media file, Brief, Brand Clan or Brand board', allowed: 'Refused', effect: 'These are inputs only.' },
  { fromTo: 'Film → anything but a Script, Storyboard, Film, Sketch area, Format set or Radio ad', allowed: 'Refused', effect: 'A film feeds the next thing made as its frames, or a cut-down set as its master.' },
  { fromTo: 'Radio ad → anything', allowed: 'Refused', effect: 'Nothing is made from a radio ad yet.' },
  { fromTo: 'A link that would form a loop', allowed: 'Refused', effect: '"That would make a loop."' },
] as const

export const LOOP = 'That would make a loop.'

// ── words ──

/** How the refusals name an end: "a script", "a product", "a brand board", "an ink group". */
export function endName(end: LinkEnd): string {
  let name: string
  if (end.kind === 'board' && end.purpose === 'brand') name = 'brand board'
  else if (end.kind === 'picture' && end.role) name = end.role.replace(/_/g, ' ')
  else if (end.kind === 'media' && end.mediaKind) name = `${end.mediaKind} file`
  else name = nodeEntry(end.kind).label.toLowerCase()
  return `${/^[aeiou]/.test(name) ? 'an' : 'a'} ${name}`
}

const matches = (m: Match | 'generating', e: LinkEnd) =>
  m === GENERATING
    ? e.kind !== 'radio' && (GENERATING_KINDS as readonly string[]).includes(e.kind)
    : m.kind === e.kind && (m.purpose === undefined || m.purpose === e.purpose) && (m.role === undefined || m.role === e.role)
      && (m.mediaKind === undefined || m.mediaKind === e.mediaKind)

/** Inputs only: nothing links into a reference, a product, a document, a brief or a brand board. */
const inputOnly = (e: LinkEnd) => e.kind === 'picture' || e.kind === 'document' || e.kind === 'media' || e.kind === 'brief' || e.kind === 'brand_clan' || (e.kind === 'board' && e.purpose === 'brand')

/** What a Film may feed: the next thing made (its frames), or a cut-down set (as its master, the system's). */
const FILM_FEEDS: readonly LinkKind[] = ['script', 'storyboard', 'video', 'sketch', 'format_set', 'radio']

/** What a radio ad takes, said when anything else is linked into it. */
export const RADIO_TAKES = 'Link a script, a brief, a Brand Clan, a film or an audio file.'

const SYSTEM_REASON: Partial<Record<LinkRole, string>> = {
  master: 'Made only by Art Director.',
  made_from: 'Made only when a sketch area makes a frame.',
}

export type CanLink = { ok: true; roles: LinkRole[] } | { ok: false; reason: string }

const toEnd = (e: LinkKind | LinkEnd): LinkEnd => (typeof e === 'string' ? { kind: e } : e)

/** The rows that link these two ends, most specific first (a brand board's brand row before a board's input row). */
function rowsFor(from: LinkEnd, to: LinkEnd): LinkRow[] {
  return LINK_TABLE.filter((r) => r.sources.some((m) => matches(m, from)) && r.targets.some((m) => matches(m, to)))
    // A brand board feeds as a brand board, not as a plain board.
    .filter((r) => !(from.kind === 'board' && from.purpose === 'brand' && r.roles.includes('input')))
}

/**
 * May `from` feed `to`, and in which roles? System-only roles (made_from, master)
 * count only with {system: true}.
 */
export function canLink(fromIn: LinkKind | LinkEnd, toIn: LinkKind | LinkEnd, opts: { system?: boolean } = {}): CanLink {
  const from = toEnd(fromIn)
  const to = toEnd(toIn)
  if (inputOnly(to)) return { ok: false, reason: `${cap(endName(from))} cannot feed ${endName(to)}` }
  if (from.kind === 'radio') return { ok: false, reason: 'Nothing is made from a radio ad yet.' }
  if (from.kind === 'video' && !FILM_FEEDS.includes(to.kind)) return { ok: false, reason: `${cap(endName(from))} cannot feed ${endName(to)}` }
  const rows = rowsFor(from, to)
  if (!rows.length && to.kind === 'radio') return { ok: false, reason: `${cap(endName(from))} cannot feed a radio ad. ${RADIO_TAKES}` }
  if (!rows.length) return { ok: false, reason: `Not a target for ${endName(from)}` }
  const people = opts.system ? rows : rows.filter((r) => !r.system)
  if (!people.length) return { ok: false, reason: SYSTEM_REASON[rows[0].roles[0]] ?? 'Made only by the system.' }
  const roles = [...new Set(people.flatMap((r) => r.rolesBySource?.[from.kind] ?? r.roles))]
  return { ok: true, roles }
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

// ── a graph, and the limits on it ──

export interface GraphNode {
  id: string
  kind: LinkKind
  purpose?: string
  role?: string
  mediaKind?: 'video' | 'audio'
}

export interface GraphLink {
  from: string
  to: string
  role: LinkRole
}

export interface LinkGraph {
  nodes: readonly GraphNode[]
  links: readonly GraphLink[]
}

/** The words for a limit that is already used, by role. */
const LIMIT_REASON: Partial<Record<LinkRole, string>> = {
  // drives is worded by its target (a storyboard or a video), in checkLink.
  renders: 'This film already has a storyboard.',
  master: 'This set already has a master.',
  frame: 'This shot already has a frame.',
  layout: 'This shot already has a layout.',
  brand: 'This already has a brand board.',
  brief: 'This already has a brief.',
  motion: 'This already has a video to move like.',
  voice: 'This already has a voice.',
  track: 'This already has a track.',
}

function reaches(graph: LinkGraph, start: string, goal: string): boolean {
  const seen = new Set<string>()
  const stack = [start]
  while (stack.length) {
    const id = stack.pop()!
    if (id === goal) return true
    if (seen.has(id)) continue
    seen.add(id)
    for (const l of graph.links) if (l.from === id) stack.push(l.to)
  }
  return false
}

/**
 * May this link be made on this graph? Applies canLink, then:
 * - a loop is refused ("That would make a loop.");
 * - a target with a running job is refused with the job's line (`busy` gives it,
 *   e.g. "Fin is still making clip 4."), then "Link it when that's done.";
 * - each limit of 3.4: one script per storyboard (and per video), one storyboard per video, one
 *   master per set, one frame and one layout per shot, one brand link, one input
 *   link per board or group, and otherwise one link per role on an input port
 *   unless the table says Many.
 */
export function checkLink(
  graph: LinkGraph, fromId: string, toId: string, role: LinkRole,
  opts: { busy?: (nodeId: string) => string | undefined; system?: boolean } = {},
): { ok: true } | { ok: false; reason: string } {
  const from = graph.nodes.find((n) => n.id === fromId)
  const to = graph.nodes.find((n) => n.id === toId)
  if (!from || !to) return { ok: false, reason: 'That is no longer on the canvas.' }
  if (fromId === toId) return { ok: false, reason: LOOP }
  const can = canLink(from, to, { system: opts.system })
  if (!can.ok) return can
  if (!can.roles.includes(role)) return { ok: false, reason: `${cap(endName(from))} feeds ${endName(to)} as ${can.roles.join(' or ')}.` }
  if (reaches(graph, toId, fromId)) return { ok: false, reason: LOOP }
  const running = opts.busy?.(toId)
  if (running) return { ok: false, reason: `${running} Link it when that's done.` }
  if (graph.links.some((l) => l.from === fromId && l.to === toId && l.role === role)) return { ok: false, reason: 'These are already linked.' }
  const row = rowsFor(from, to).find((r) => (r.rolesBySource?.[from.kind] ?? r.roles).includes(role))!
  // A Research node is not a brief (model/scope.ts): it takes its own slot, so a node holds one brief and one research
  // (features/pt-from-napkin-any.clan). Its graph node says so with purpose 'research'.
  const slot = (id: string) => (role === 'brief' ? graph.nodes.find((n) => n.id === id)?.purpose : undefined)
  if (row.limit === 'one-per-target' && graph.links.some((l) => l.to === toId && l.role === role && slot(l.from) === slot(fromId))) {
    if (role === 'drives') return { ok: false, reason: `This ${nodeEntry(to.kind).label.toLowerCase()} already has a script.` }
    if (role === 'brief' && slot(fromId) === 'research') return { ok: false, reason: 'This already has a research.' }
    return { ok: false, reason: LIMIT_REASON[role] ?? `This already has a ${role.replace(/_/g, ' ')} link.` }
  }
  if (row.limit === 'one-per-source' && graph.links.some((l) => l.from === fromId && l.to === toId)) {
    return { ok: false, reason: `This ${from.kind === 'board' ? 'board' : from.kind === 'video' ? 'film' : from.kind === 'media' ? 'file' : 'group'} is already linked here.` }
  }
  return { ok: true }
}
