// The NodeRegistry (features/canvas-core.clan): every kind of thing on the
// canvas, from ui-behaviour.md 3.3 (nodes) and 3.4 (link endpoints), with the
// customData tag that identifies it. Node identity is the tag; the element
// column is only a hint each adapter maps. Pure, engine-free.
//
// Tag status: 'v2' tags are in the scene today (contracts/customdata.schema.json);
// 'v3' tags come with contract-v3, and are read once a feature puts them in the
// scene (LIVE_V3_TAGS: 'sketch', from frame-aspect); 'unassigned' kinds have no tag yet, and
// contract-v3 decides whether they need one. Nothing here writes a tag.

import type { ElementLike } from './canvasAdapter'

export type NodeKind =
  | 'script' | 'storyboard' | 'video'
  | 'board' | 'sketch'
  | 'picture' | 'drawing' | 'generated'
  | 'note' | 'ink_group' | 'group'
  | 'document' | 'format_set' | 'brief' | 'brand_clan'
  /** A Video file or Audio file node (features/pt-media-inputs.clan): an input only. */
  | 'media'
  /** A Set node (features/set-contracts.clan): a 3D set blocked out with the Set agent. */
  | 'set'
/** Not nodes: the tool's own marks. */
export type SystemKind = 'pin' | 'provenance'
/** Linkable, but not an element on the canvas. */
export type OffCanvasKind = 'shot'
export type RegistryKind = NodeKind | SystemKind | OffCanvasKind

export type TagStatus = 'v2' | 'v3' | 'unassigned'
export type ElementHint = 'frame' | 'rectangle' | 'image' | 'text' | 'arrow' | 'group'

export interface NodeEntry {
  kind: RegistryKind
  label: string
  /** The customData kind that marks it, or null when it is found another way (groups) or has no tag yet. */
  tag: string | null
  tagStatus: TagStatus
  element: ElementHint | null
  /** Sends work to an agent; has an inputs strip and a send tray (3.3). */
  generates: boolean
  /** Has an Open (an editor route). */
  opensEditor: boolean
  /** Its port colour (3.4); null where the spec gives none yet. */
  port: 'coral' | 'blue' | 'ink' | 'grey' | null
  /** A system entry, not a node (pin, provenance). */
  system: boolean
  onCanvas: boolean
}

const entry = (e: Omit<NodeEntry, 'system' | 'onCanvas'> & Partial<Pick<NodeEntry, 'system' | 'onCanvas'>>): NodeEntry =>
  ({ system: false, onCanvas: true, ...e })

/** The registry, in the order of 3.3, then the 3.4 endpoints, then the system entries. */
export const NODE_REGISTRY: readonly NodeEntry[] = [
  entry({ kind: 'script', label: 'Script', tag: 'script', tagStatus: 'v3', element: 'rectangle', generates: true, opensEditor: true, port: 'coral' }),
  entry({ kind: 'storyboard', label: 'Storyboard', tag: 'storyboard', tagStatus: 'v3', element: 'rectangle', generates: true, opensEditor: true, port: 'blue' }),
  entry({ kind: 'video', label: 'Film', tag: 'video', tagStatus: 'v3', element: 'rectangle', generates: true, opensEditor: true, port: 'ink' }),
  // A reference; product and key visual are reference roles, not kinds.
  entry({ kind: 'picture', label: 'Reference', tag: 'pic', tagStatus: 'v2', element: 'image', generates: false, opensEditor: false, port: 'grey' }),
  // "Frame (made from a sketch)" and "generated picture".
  entry({ kind: 'generated', label: 'Frame', tag: 'gen', tagStatus: 'v2', element: 'image', generates: false, opensEditor: true, port: 'grey' }),
  entry({ kind: 'sketch', label: 'Sketch area', tag: 'sketch', tagStatus: 'v3', element: 'rectangle', generates: true, opensEditor: false, port: null }),
  entry({ kind: 'ink_group', label: 'Ink group', tag: null, tagStatus: 'unassigned', element: 'group', generates: false, opensEditor: false, port: null }),
  entry({ kind: 'document', label: 'Document', tag: 'document', tagStatus: 'unassigned', element: 'rectangle', generates: false, opensEditor: false, port: null }),
  // features/pt-media-inputs.clan: a video or audio file the person brought, read once; an input only.
  entry({ kind: 'media', label: 'Media file', tag: 'media', tagStatus: 'v3', element: 'rectangle', generates: false, opensEditor: false, port: null }),
  // features/brief-node.clan: a Brief Maker brief's spine, read-only; found by its card's tag (own engine).
  entry({ kind: 'brief', label: 'Brief', tag: 'brief', tagStatus: 'v3', element: 'rectangle', generates: false, opensEditor: false, port: null }),
  // A Brand Clan node (Brand Clan phase 2, DESIGN 4a): the client's look, frozen; an input only, like the Brief node.
  entry({ kind: 'brand_clan', label: 'Brand Clan', tag: 'brand_clan', tagStatus: 'v3', element: 'rectangle', generates: false, opensEditor: false, port: null }),
  // features/set-contracts.clan: a Set (sets[id]); pictures and a brand feed it, it feeds the storyboards and shots it was
  // made for. A generating node since features/set-agent.clan (PLAN §3.2): it sends set_plan jobs, so what feeds any
  // generating node (a note, a document, a board, a brand board) feeds it, and a Brief does. Read in the scene once
  // set-views puts it there.
  entry({ kind: 'set', label: 'Set', tag: 'set', tagStatus: 'v3', element: 'rectangle', generates: true, opensEditor: true, port: null }),
  entry({ kind: 'format_set', label: 'Format set', tag: 'format_set', tagStatus: 'unassigned', element: 'rectangle', generates: true, opensEditor: true, port: null }),
  // A brand board is a board with purpose 'brand'.
  entry({ kind: 'board', label: 'Board', tag: 'board', tagStatus: 'v3', element: 'frame', generates: false, opensEditor: false, port: null }),
  entry({ kind: 'drawing', label: 'Drawing', tag: 'drawn', tagStatus: 'v2', element: 'frame', generates: false, opensEditor: false, port: 'grey' }),
  // A note, and loose text.
  entry({ kind: 'note', label: 'Note', tag: 'note', tagStatus: 'v2', element: 'text', generates: false, opensEditor: false, port: null }),
  // 3.4's "Board or group": any other group of elements (Ctrl+G).
  entry({ kind: 'group', label: 'Group', tag: null, tagStatus: 'unassigned', element: 'group', generates: false, opensEditor: false, port: null }),
  entry({ kind: 'shot', label: 'Shot', tag: null, tagStatus: 'v3', element: null, generates: false, opensEditor: false, port: null, onCanvas: false }),
  entry({ kind: 'pin', label: 'Pin', tag: 'pin', tagStatus: 'v2', element: 'rectangle', generates: false, opensEditor: false, port: null, system: true }),
  entry({ kind: 'provenance', label: 'Provenance arrow', tag: 'provenance', tagStatus: 'v2', element: 'arrow', generates: false, opensEditor: false, port: null, system: true }),
]

const BY_KIND = new Map(NODE_REGISTRY.map((e) => [e.kind, e]))

export function nodeEntry(kind: RegistryKind): NodeEntry {
  const e = BY_KIND.get(kind)
  if (!e) throw new Error(`No registry entry for ${kind}`)
  return e
}

/** The kinds that send work to an agent. */
export const GENERATING_KINDS: readonly NodeKind[] = NODE_REGISTRY.filter((e) => e.generates).map((e) => e.kind as NodeKind)

/**
 * What an element is. Only tags that are live in the scene today (v2) are read;
 * any other tag is 'unknown' until its contract lands. An untagged text is a
 * note (loose text); an untagged stroke or shape is a 'stroke' (the person's
 * own marks, not yet a node). Groups are found by groupOf, not here.
 */
export type Classified = 'picture' | 'drawing' | 'generated' | 'note' | 'sketch' | 'set' | SystemKind | 'stroke' | 'unknown'

function tagOf(el: ElementLike): string | undefined {
  const c = el.customData as { kind?: unknown } | undefined
  return c && typeof c === 'object' && 'kind' in c && typeof c.kind === 'string' ? c.kind : undefined
}

/** The v3 tags this build reads: the sketch area (features/frame-aspect.clan) and the Set card (features/set-node.clan;
 *  only flags.set makes one, and only SetLayer draws it). The others wait for canvas-nodes. */
const LIVE_V3_TAGS: readonly string[] = ['sketch', 'set']
const LIVE_TAGS = new Map(NODE_REGISTRY.filter((e) => e.tag && (e.tagStatus === 'v2' || LIVE_V3_TAGS.includes(e.tag))).map((e) => [e.tag!, e.kind]))

export function classify(el: ElementLike): Classified {
  const c = el.customData as unknown
  const tagged = !!c && typeof c === 'object' && 'kind' in c
  if (tagged) {
    const kind = LIVE_TAGS.get(tagOf(el) ?? '')
    if (!kind) return 'unknown'
    // A note is words: the tag on anything but text is not one (canvas/sceneRead.ts isText).
    if (kind === 'note' && el.type !== 'text') return 'unknown'
    // A sketch area is a rectangle (adapter sketchArea).
    if (kind === 'sketch' && el.type !== 'rectangle') return 'unknown'
    // A Set card is a rectangle (set/canvas.ts placeSet). It is no picture input: a selection plan passes it by.
    if (kind === 'set' && el.type !== 'rectangle') return 'unknown'
    return kind as Classified
  }
  if (el.type === 'text') return 'note'
  if (el.type === 'image' || el.type === 'frame' || el.type === 'magicframe' || el.type === 'arrow') return 'unknown'
  return 'stroke'
}

export interface FoundGroup {
  /** The engine's group id. */
  id: string
  kind: 'ink_group' | 'group'
  memberIds: string[]
}

/**
 * The groups on the canvas, outermost only, from groupIds. A group whose live
 * members are all untagged strokes is an ink group; any other is a group.
 */
export function groupOf(els: readonly ElementLike[]): FoundGroup[] {
  const live = els.filter((e) => !e.isDeleted)
  const members = new Map<string, ElementLike[]>()
  const outer = new Set<string>()
  for (const e of live) {
    const ids = e.groupIds ?? []
    ids.forEach((g, i) => {
      if (!members.has(g)) members.set(g, [])
      members.get(g)!.push(e)
      // groupIds run from the innermost group to the outermost.
      if (i === ids.length - 1) outer.add(g)
    })
  }
  const inner = new Set(live.flatMap((e) => (e.groupIds ?? []).slice(0, -1)))
  return [...members.entries()]
    .filter(([g]) => outer.has(g) && !inner.has(g))
    .map(([id, ms]) => ({
      id,
      kind: ms.every((m) => classify(m) === 'stroke') ? 'ink_group' as const : 'group' as const,
      memberIds: ms.map((m) => m.id),
    }))
}
