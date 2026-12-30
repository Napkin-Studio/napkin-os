// Nodes made from other nodes (ui-behaviour 3.5 Make film, 3.10 Plan shots; features/production-ui.clan):
// a Film from a Script, a Storyboard or both, and the Storyboard a Script drives when it has none.
// Engine-neutral, through CanvasAdapter v2, like nodes.ts.
//
// Each make is ONE undo step: the new node and every link it brings are written to the canvas in one
// undoable transact first, then the entity and the links to the document as a system write. The
// canvas's undo takes the node and the link elements away; the document follows (CanvasDocSync takes
// the entity out with its links; reconcileLinks takes out a link whose element went), and redo brings
// them back the same way. Nothing is hidden: what a make adds is on the canvas, beside what it came from.

import type { Link, LinkEndpoint, ProductionDocument, Radio, Script, Storyboard, Video } from '../../contracts/types'
import { systemUpdate } from '../../doc/store'
import { newId } from '../../lib/ulid'
import { ownShotsOf, storyboardOfScript } from '../../model/selectors'
import { CARD_SIZE } from '../boards/layout'
import type { CanvasElement } from '../core/canvasAdapter'
import type { CardKind } from './cardChrome'
import { cardOf, createNode, elementOfEnd, newEntity, placeNode, type NodeEnv } from './nodes'
import { newCardHeight, shownBox } from './shown'

type Doc = ProductionDocument
type Box = { x: number; y: number; w: number; h: number }

/** The gap between a node and the one made beside it. */
const BESIDE_GAP = 96

const overlaps = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

/** The flow, left to right (owner 2026-12-11): a Script drives a Storyboard, which renders a Film; a Radio ad sits where the Film does. */
const FLOW: Record<CardKind, number> = { script: 0, storyboard: 1, video: 2, radio: 2 }

/**
 * Where a new node of `kind` goes beside `src`, top-aligned and moved down clear of other nodes: on the flow side of it
 * (owner 2026-12-11; Script, then Storyboard, then Film, left to right). A storyboard goes right of its script and left of
 * its film; a script left of its storyboard; a film right of its storyboard or script. Nothing already there moves.
 */
export function besideBox(els: readonly CanvasElement[], src: Pick<CanvasElement, 'x' | 'y' | 'width' | 'height'> & { customData?: unknown }, kind: CardKind): Box {
  const size = CARD_SIZE[kind]
  const from = cardOf(src as CanvasElement)?.kind
  const left = !!from && FLOW[kind] < FLOW[from]
  // Every card in the way: the stage nodes, and the Brief card and pictures too (UAT 2026-11-21, F18: after Plan
  // shots the Brief card sat on top of the new Storyboard node).
  const inWay = (e: CanvasElement) => !!cardOf(e) || ['brief', 'brand_clan'].includes((e.customData as { kind?: string } | undefined)?.kind ?? '') || e.type === 'image'
  // As they draw: a card is taller than its element with its step foot (shown.ts), and so is the new one.
  const nodes = els.filter((e) => !e.isDeleted && inWay(e)).map(shownBox)
  const tall = newCardHeight(kind, size.h)
  let box: Box = { x: Math.round(left ? src.x - BESIDE_GAP - size.w : src.x + src.width + BESIDE_GAP), y: Math.round(src.y), ...size }
  for (let i = 0; i < 40; i++) {
    const hit = nodes.find((n) => overlaps(n, { ...box, h: tall }))
    if (!hit) break
    box = { ...box, y: hit.y + hit.h + 40 }
  }
  return box
}

/** The scripts that drive this node (`drives` links into it). */
export function drivers(d: Doc, to: LinkEndpoint): string[] {
  return Object.values(d.links ?? {}).filter((l) => l.role === 'drives' && l.from.kind === 'script' && l.to.kind === to.kind && l.to.id === to.id).map((l) => l.from.id)
}

/** The storyboard this script drives (its newest `drives` link, as the Script editor shows it), if any. */
export function drivenStoryboard(d: Doc, scriptId: string): Storyboard | undefined {
  const ids = Object.values(d.links ?? {})
    .filter((l) => l.role === 'drives' && l.from.kind === 'script' && l.from.id === scriptId && l.to.kind === 'storyboard' && !d.storyboards[l.to.id]?.implicit)
    .sort((a, b) => (a.id < b.id ? 1 : -1)).map((l) => l.to.id)
  return ids.map((id) => d.storyboards[id]).find(Boolean) ?? storyboardOfScript(d, scriptId)
}

export const newLink = (from: LinkEndpoint, to: LinkEndpoint, role: Link['role']): Link => ({ id: newId('link'), v: 1, field_v: {}, from, to, role })

/** Write a new node and its links: the canvas first (one undoable step), then the document (a system write). `more`: what
 *  goes in with it, in the same write (a radio ad's cues). */
export async function place(env: NodeEnv, kind: CardKind, entity: Storyboard | Video | Script | Radio | { id: string }, box: Box, links: { link: Link; from: string; to: string }[], action: string, more?: (d: Doc) => void): Promise<CanvasElement> {
  const { canvas } = env
  const el = canvas.node({ x: box.x, y: box.y, width: box.w, height: box.h, customData: { kind, id: entity.id } })
  const ends = new Map<string, string>([[entity.id, el.id]])
  for (const e of canvas.elements()) {
    const c = cardOf(e)
    if (c) ends.set(c.id, e.id)
  }
  canvas.transact((all) => {
    let out: CanvasElement[] = [...all, el]
    for (const l of links) {
      // A brief, a Brand Clan or a file has no card kind: its element is found by what the link names.
      const from = ends.get(l.from) ?? elementOfEnd(all, env.doc.get(), l.link.from)?.id
      const to = ends.get(l.to)
      if (!from || !to) continue
      const arrow = canvas.link({ fromElId: from, toElId: to, role: l.link.role, linkId: l.link.id })
      out = canvas.bindArrow([...out, arrow], arrow)
    }
    return out
  }, { undoable: true })
  await systemUpdate(env.doc, (d) => {
    if (kind === 'storyboard') d.storyboards[entity.id] = entity as Storyboard
    else if (kind === 'video') d.videos[entity.id] = entity as Video
    else if (kind === 'script') d.scripts[entity.id] = entity as Script
    else (d.radios ??= {})[entity.id] = entity as Radio
    more?.(d)
    for (const l of links) d.links[l.link.id] = l.link
  }, action)
  canvas.select([el.id])
  return el
}

/**
 * The Storyboard a Script drives (3.10 Plan shots): the one it drives already, else a new one beside
 * the script on the canvas with the `drives` link, as one undo step. `made` says which.
 */
export async function storyboardFor(env: NodeEnv, scriptId: string): Promise<{ storyboardId: string; made: boolean; el?: CanvasElement }> {
  const d = env.doc.get()
  if (!d.scripts[scriptId]) throw new Error('This script is gone.')
  const there = drivenStoryboard(d, scriptId)
  if (there) return { storyboardId: there.id, made: false }
  return { ...(await newStoryboardFor(env, scriptId)), made: true }
}

/** A new Storyboard beside a script, driven by it, always a new one (never the project's main storyboard). */
async function newStoryboardFor(env: NodeEnv, scriptId: string): Promise<{ storyboardId: string; el: CanvasElement }> {
  const d = env.doc.get()
  const made = newEntity(d, 'storyboard')
  // Named after the script that drives it (UAT round 4 A18: Script "Copperell Refill" drove "Storyboard 2").
  const named = d.scripts[scriptId].title?.trim()
  const sb = { ...(made.entity as Storyboard), ...(named ? { title: named.slice(0, 200) } : {}), target_s: d.scripts[scriptId].target_s || (made.entity as Storyboard).target_s }
  const src = elementOfEnd(env.canvas.elements(), d, { kind: 'script', id: scriptId })
  const box = src ? besideBox(env.canvas.elements(), src, 'storyboard') : placeNode(env.canvas, d, 'storyboard').box
  const link = newLink({ kind: 'script', id: scriptId }, { kind: 'storyboard', id: sb.id }, 'drives')
  const el = await place(env, 'storyboard', sb, box, [{ link, from: scriptId, to: sb.id }], `add a storyboard for scripts[${scriptId}]`)
  return { storyboardId: sb.id, el }
}

/** A new, empty Script beside a storyboard, driving it, one undo step (UAT round 5, S3-4: a brief storyboard's
 *  script, drafted from the brief before its shots are planned). A driver it had is replaced: one script drives it. */
export async function newScriptFor(env: NodeEnv, storyboardId: string): Promise<{ scriptId: string; el: CanvasElement }> {
  const d = env.doc.get()
  const made = newEntity(d, 'script')
  const src = elementOfEnd(env.canvas.elements(), d, { kind: 'storyboard', id: storyboardId })
  const box = src ? besideBox(env.canvas.elements(), src, 'script') : placeNode(env.canvas, d, 'script').box
  const old = Object.values(d.links ?? {}).filter((l) => l.role === 'drives' && l.to.kind === 'storyboard' && l.to.id === storyboardId).map((l) => l.id)
  if (old.length) await systemUpdate(env.doc, (x) => { for (const id of old) delete x.links[id] }, `unlink the script driving storyboards[${storyboardId}]`)
  const link = newLink({ kind: 'script', id: made.entity.id }, { kind: 'storyboard', id: storyboardId }, 'drives')
  const el = await place(env, 'script', made.entity, box, [{ link, from: made.entity.id, to: storyboardId }], `add a script for storyboards[${storyboardId}]`)
  return { scriptId: made.entity.id, el }
}

/**
 * A Storyboard or Film made from a note (the link picker's "New storyboard / film from this text"; UAT round 3 R3-1:
 * Plan shots read the project's first script and the plan wrote Mia's shots over the harbour picnic). It gets a Script
 * of its own holding the note's words (`words(scriptId)` puts them on its page; `link` ties the note into it), which
 * drives it, so its plan reads those words and never another script. Three steps on the canvas, each its own undo.
 */
export async function madeFromNote(env: NodeEnv, kind: 'storyboard' | 'video', at: { x: number; y: number },
  words: (scriptId: string) => Promise<void>, link: (script: CanvasElement) => Promise<unknown>): Promise<{ script: CanvasElement; made: CanvasElement }> {
  const script = await createNode(env, 'script', at)
  const sc = cardOf(script)
  if (!sc) throw new Error('The script was not made.')
  await words(sc.id)
  await link(script)
  const made = kind === 'storyboard' ? (await newStoryboardFor(env, sc.id)).el : (await makeVideo(env, { scriptId: sc.id })).el
  return { script, made }
}

/**
 * Make a storyboard from these shots (3.13, decided 2026-10-15): a video's own shot list (an implicit
 * storyboard) is shown as a Storyboard node beside the video, with a `renders` link into the video and the
 * script's `drives` link into it, as one undo step. Its shots, frames and clips stay as they are. It keeps
 * its video_id, so taking the node away (Undo, or deleting it) puts the shots back in the video
 * (CanvasDocSync.nodes) instead of deleting them.
 */
export async function storyboardFromShots(env: NodeEnv, videoId: string): Promise<{ storyboardId: string; el: CanvasElement }> {
  const d = env.doc.get()
  if (!d.videos[videoId]) throw new Error('This video is gone.')
  const own = ownShotsOf(d, videoId)
  if (!own) throw new Error('This video has no shots of its own.')
  const script = Object.values(d.links ?? {}).find((l) => l.role === 'drives' && l.from.kind === 'script' && l.to.kind === 'video' && l.to.id === videoId && d.scripts[l.from.id])?.from.id
  const src = elementOfEnd(env.canvas.elements(), d, { kind: 'video', id: videoId })
  const box = src ? besideBox(env.canvas.elements(), src, 'storyboard') : placeNode(env.canvas, d, 'storyboard').box
  const { implicit: _implicit, ...shown } = own
  const n = Object.values(d.storyboards).filter((x) => !x.implicit).length
  const sb: Storyboard = { ...shown, title: n ? `Storyboard ${n + 1}` : 'Storyboard' }
  const links = [{ link: newLink({ kind: 'storyboard', id: sb.id }, { kind: 'video', id: videoId }, 'renders'), from: sb.id, to: videoId }]
  if (script) links.push({ link: newLink({ kind: 'script', id: script }, { kind: 'storyboard', id: sb.id }, 'drives'), from: script, to: sb.id })
  const el = await place(env, 'storyboard', sb, box, links, `make a storyboard from the shots of videos[${videoId}]`)
  return { storyboardId: sb.id, el }
}

/** What Make film was given: at most one script and one storyboard (an ambiguous selection is asked about first). */
export interface MakeVideoFrom { scriptId?: string; storyboardId?: string }

export interface MadeVideo {
  el: CanvasElement
  videoId: string
  /** How many links the make wrote. */
  links: number
  /** The toast: "Video made from Script and Storyboard · 2 links". */
  label: string
}

/**
 * Make film (3.5), as one undo step: the Film node to the right of the storyboard (else the script),
 * with a `renders` link from the storyboard, the script's `drives` link into the storyboard when it is
 * missing, or, from a script alone, a `drives` link from the script into the video (Dex then asks how to
 * make its clips, before anything is spent). No job starts.
 */
export async function makeVideo(env: NodeEnv, from: MakeVideoFrom): Promise<MadeVideo> {
  const d = env.doc.get()
  const { scriptId, storyboardId } = from
  if (!scriptId && !storyboardId) throw new Error('Select a script or a storyboard to make a video from.')
  if (scriptId && !d.scripts[scriptId]) throw new Error('That script is gone.')
  if (storyboardId && !d.storyboards[storyboardId]) throw new Error('That storyboard is gone.')
  const made = newEntity(d, 'video')
  const sb = storyboardId ? d.storyboards[storyboardId] : undefined
  const video = { ...(made.entity as Video), ...(sb ? { ratio: sb.ratio, target_s: sb.target_s } : scriptId ? { target_s: d.scripts[scriptId].target_s || (made.entity as Video).target_s } : {}) }
  const links: { link: Link; from: string; to: string }[] = []
  const vEnd = { kind: 'video' as const, id: video.id }
  if (storyboardId) {
    // The drives link only when the storyboard has no script yet (one script per storyboard).
    if (scriptId && !drivers(d, { kind: 'storyboard', id: storyboardId }).length) {
      links.push({ link: newLink({ kind: 'script', id: scriptId }, { kind: 'storyboard', id: storyboardId }, 'drives'), from: scriptId, to: storyboardId })
    }
    links.push({ link: newLink({ kind: 'storyboard', id: storyboardId }, vEnd, 'renders'), from: storyboardId, to: video.id })
  } else if (scriptId) {
    links.push({ link: newLink({ kind: 'script', id: scriptId }, vEnd, 'drives'), from: scriptId, to: video.id })
  }
  const srcEnd = storyboardId ? { kind: 'storyboard' as const, id: storyboardId } : { kind: 'script' as const, id: scriptId! }
  const src = elementOfEnd(env.canvas.elements(), d, srcEnd)
  const box = src ? besideBox(env.canvas.elements(), src, 'video') : placeNode(env.canvas, d, 'video').box
  const el = await place(env, 'video', video, box, links, `make a video from ${scriptId && storyboardId ? 'a script and a storyboard' : srcEnd.kind === 'script' ? 'a script' : 'a storyboard'}`)
  const words = scriptId && storyboardId ? 'Script and Storyboard' : storyboardId ? 'Storyboard' : 'Script'
  return { el, videoId: video.id, links: links.length, label: `Video made from ${words} · ${links.length} ${links.length === 1 ? 'link' : 'links'}` }
}
