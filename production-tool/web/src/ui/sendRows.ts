// "What the X agent will send" (features/production-new-ui.clan; mock production-new-ui-v2 sendplan/sendclips): the
// small disclosure beside a paid next step in the bar. No send tray and no price: the rows say what goes with the
// job, the brief included (brief/model.ts briefSendRow: the spine of the Brief node linked into this node or
// carried down to it), and that nothing goes until the person presses the action.

import type { Id, LinkEndpoint, Op, ProductionDocument, Shot } from '../contracts/types'
import { briefSendRow } from '../brief/model'
import { brandClanOf } from '../brandClan/model'
import { brandRows, CONTEXT_BUDGET, readsMedia } from '../jobs/context'
import { refsToSend, SET_REFS_MAX, type RefPicks } from '../set/refs'
import { notSentWhy } from '../set/briefPictures'
import { readers } from '../jobs/linkedText'
import { scopeOf } from '../model/scope'
import { lookLines } from '../jobs/looks'

export interface SendRow {
  key: string
  label: string
  detail?: string
  /** How it goes, as a small tag beside it (features/pt-media-inputs.clan): "words" for a media file sent as its card and
   *  words; "itself" where the clip's model takes the file (part 2). */
  tag?: 'words' | 'itself'
  /** Things the person can tick in or out of what goes (the Set's linked pictures, UAT 2026-12-21 R27), each with
   *  whether it goes; the disclosure calls its onChoose(row key, id, on). */
  choices?: { id: string; label: string; on: boolean; disabled?: boolean; title?: string }[]
}

/** The look, place and light lines a frame of `shot` adds to its words (jobs/looks.ts lookLines), as one send row: the
 *  person sees what goes (UAT 2026-12-12, #85: the list said only "Shot 1's words and camera"). Undefined when none. */
export function lookSendRow(d: ProductionDocument, storyboardId: Id | undefined, shot: Shot | undefined, label = 'Look, place and light'): SendRow | undefined {
  const lines = shot ? lookLines(d, storyboardId, shot) : []
  return lines.length ? { key: 'looks', label, detail: lines.join(' ') } : undefined
}

/** The rows for an action on `nodeId`: what the action names, then the brief when there is one (the parts `op`'s
 *  director reads), then the promise. */
export function sendRows(d: ProductionDocument, nodeId: Id | undefined, what: SendRow[], action: string, op?: Op, promise?: string): SendRow[] {
  const brief = nodeId ? briefSendRow(d, nodeId, op) : undefined
  const clan = nodeId ? brandClanSendRow(d, nodeId, op) : undefined
  const media = nodeId ? mediaSendRows(d, nodeId, op) : []
  return [
    ...what,
    ...media,
    ...(brief ? [{ key: brief.key, label: brief.label, detail: brief.detail }] : []),
    ...(clan ? [clan] : []),
    { key: 'promise', label: promise ?? `Nothing goes until you press ${action}.` },
  ]
}

/**
 * The media files a job on `nodeId` reads (features/pt-media-inputs.clan part 1), each once: linked into it, or up its chain
 * (a shot reads its storyboard's and its films'). In part 1 every one goes as its words: a video's card, length and stills
 * (as pictures Claude may add), an audio file's length and the person's words; motion and a voice go as themselves on a clip
 * whose model takes them (part 2). An op that reads
 * no media (its opReads row, jobs/context readsMedia) lists none.
 */
export function mediaSendRows(d: ProductionDocument, nodeId: Id, op?: Op): SendRow[] {
  if (op && !readsMedia(op)) return []
  const node: LinkEndpoint = d.shots?.[nodeId] ? { kind: 'shot', id: nodeId } : endOf(d, nodeId) ?? { kind: 'group', id: nodeId }
  const seen = new Set<Id>()
  const rows: SendRow[] = []
  for (const n of readers(d, node)) {
    for (const it of scopeOf(d, n)) {
      if (it.kind !== 'media' || it.via === 'mention' || seen.has(it.id)) continue
      seen.add(it.id)
      const m = d.media?.[it.id]
      if (!m) continue
      // An input offers its read's stills; a motion offers up to 3 from its window where the clip's model cannot take it.
      const stills = it.role === 'motion' ? Math.min(3, m.stills?.length ?? 0) : it.frames?.length ?? 0
      const words = m.words?.text?.trim()
      const detail = it.role === 'track' ? trackSendWords(m) : m.kind === 'video'
        ? `${it.role} · ${it.role === 'motion' ? 'itself where the clip\'s model takes it, else ' : ''}${m.card?.text ? 'its card' : 'its name and length'}${stills ? ` and ${it.role === 'motion' ? 'up to ' : ''}${stills} stills the Producer may add` : ''}`
        : `${it.role} · ${it.role === 'voice' ? 'itself where the clip\'s model takes it, else ' : ''}${words ? 'your words and its length' : m.has_speech === false ? 'its length: music or sound' : 'its name and length: no words typed'}`
      rows.push({ key: `media:${m.id}`, label: m.file_name, detail, ...(it.role === 'motion' || it.role === 'voice' ? {} : { tag: 'words' as const }) })
    }
  }
  return rows
}

/** A track's row (features/pt-media-inputs.clan part 3): the film is timed to it, its words go as words, and the sound
 *  itself plays under the film only in the render (no model hears it). */
function trackSendWords(m: NonNullable<ProductionDocument['media']>[string]): string {
  const words = m.words?.text?.trim()
  const len = `${(Math.round(m.duration_s * 10) / 10).toFixed(1)} s`
  return `track · the film is timed to its ${len}${words ? '; your words go with it' : m.has_speech === false ? ': music or sound' : '; no words typed'}. Its sound plays under the film when you render the ad`
}

/** The node `id` names, as a link end. */
function endOf(d: ProductionDocument, id: Id): LinkEndpoint | undefined {
  if (d.scripts?.[id]) return { kind: 'script', id }
  if (d.storyboards?.[id]) return { kind: 'storyboard', id }
  if (d.videos?.[id]) return { kind: 'video', id }
  if (d.format_sets?.[id]) return { kind: 'format_set', id }
  if (d.sets?.[id]) return { kind: 'set', id }
  return undefined
}

/** The Brand Clan a job on `nodeId` sends (A50: the job sent its rules, colours and type and the list did not say so): its
 *  name and version, what of it goes by default for `op` (jobs/context brandRows, the tray's own rows), and where it comes
 *  from. Undefined with no Brand Clan linked into the node or up the canvas, or when `op` reads no brand. */
export function brandClanSendRow(d: ProductionDocument, nodeId: Id, op?: Op): SendRow | undefined {
  const end = endOf(d, nodeId)
  const bc = end ? brandClanOf(d, nodeId) : undefined
  if (!end || !bc) return undefined
  // Only what `op` reads (its opReads kinds; the relay keeps no other): a Set's Producer reads the colours, not the type.
  const reads = CONTEXT_BUDGET[op ?? 'frame']?.[1]
  const rows = brandRows(d, op ?? 'frame', end, {}).filter((r) => r.ref === bc.node.id && r.on && (!reads || reads.includes(r.kind)))
  if (!rows.length) return undefined
  const rules = rows.filter((r) => r.kind === 'brand_rule')
  const tone = rules.some((r) => r.key === 'tone')
  const n = rules.length - (tone ? 1 : 0)
  // Imagery bans and style are their own kind (features/claude-layer.clan item 2): "imagery", not more rules.
  const parts = [tone ? 'tone' : '', n ? `${n} ${n === 1 ? 'rule' : 'rules'}` : '', rows.some((r) => r.kind === 'imagery') ? 'imagery' : '', rows.some((r) => r.kind === 'palette') ? 'colours' : '', rows.some((r) => r.kind === 'typography') ? 'type' : ''].filter(Boolean)
  const t = bc.at
  const named = (kind: string, title: string | undefined) => (title?.trim() && title.trim().toLowerCase() !== kind.toLowerCase() ? `${kind} · ${title.trim()}` : `the ${kind}`)
  const from = bc.via === 'link' ? 'linked'
    : `from ${d.scripts?.[t] ? named('Script', d.scripts[t].title) : d.storyboards?.[t] ? named('Storyboard', d.storyboards[t].title) : d.videos?.[t] ? named('Film', d.videos[t].title) : 'upstream'}`
  return { key: `brand_clan:${bc.node.id}`, label: `Brand Clan · ${bc.node.title} v${bc.node.source.version}`, detail: [parts.join(', '), from].filter(Boolean).join(' · ') }
}

/** What goes with Make clips on a storyboard: the drawn frames (an end card is typeset in the render, never drawn,
 *  so it is no frame: jobs/frames.ts needsFrame), and that Make clips opens the Film room, where each box is made
 *  on its own Make (UAT round 3, R3-F10: "6 frames" for 5 and a type end card; "Nothing goes until you press Make
 *  clips" when Make clips sends nothing). */
export function makeClipsRows(frames: number, endCards: number, named: number): { what: SendRow[]; promise: string } {
  return {
    what: [
      { key: 'frames', label: `${frames} ${frames === 1 ? 'frame' : 'frames'}, their words and camera`, ...(endCards ? { detail: endCards === 1 ? 'the end card is typeset from its words, no clip' : 'the end cards are typeset from their words, no clips' } : {}) },
      { key: 'refs', label: `${named} named ${named === 1 ? 'picture' : 'pictures'}` },
    ],
    promise: 'Make clips opens the Film room. Nothing goes until you press Make on a box there.',
  }
}

/** What the Set agent will send for an ask (features/set-agent.clan): the set as it is (its site, items and cameras; its
 *  pins included: what is pinned never moves), its checks, the scope, the pictures linked into it (refsToSend: at most 8,
 *  with each step's first round), and how many rounds may go; then the brief linked to the set and its Brand Clan, as for
 *  any job (the parts and kinds opReads.set_plan reads); then that nothing goes until Ask. */
export function setPlanRows(d: ProductionDocument, setId: Id, o: { items: number; checks: number; scope: readonly string[]; layout: boolean; picks?: RefPicks }): SendRow[] {
  const n = (k: number, one: string, many: string) => `${k.toLocaleString('en')} ${k === 1 ? one : many}`
  const what: SendRow[] = [
    o.items ? { key: 'set', label: `The set: ${n(o.items, 'item', 'items')}`, detail: 'its site, items and cameras, and what is pinned (the Producer never moves it)' }
      : { key: 'set', label: 'The empty site', detail: 'its size; the Producer lays it out in three steps: paths, then units, then people' },
    ...(o.checks ? [{ key: 'checks', label: n(o.checks, 'check', 'checks'), detail: 'errors first, at most 40 a round' }] : []),
    ...(o.scope.length ? [{ key: 'scope', label: `About ${o.scope.slice(0, 3).map((x) => `"${x}"`).join(', ')}${o.scope.length > 3 ? ` and ${o.scope.length - 3} more` : ''}`, detail: 'the focus to start from, not a limit: the Producer may change other items when the ask needs it' }] : []),
    ...(Object.keys(d.sets?.[setId]?.requirements ?? {}).length ? [{ key: 'needs', label: 'What the job needs', detail: 'the lines of the list your words are about, and its rules' }] : []),
    ...picturesRow(d, setId, o.picks),
    { key: 'rounds', label: o.layout ? 'Up to 3 rounds a step' : 'Up to 3 rounds', detail: `each round sends the set as the last one left it, with its checks; ${o.layout ? '' : 'a note of 4 points or more goes in up to 4 parts, a round each; '}Stop ends it` },
  ]
  return sendRows(d, setId, what, 'Ask', 'set_plan', 'Nothing goes until you press Ask. Nothing changes in the set until you apply the proposal.')
}

/** The linked pictures row of an ask (set/refs.ts refsToSend): how many go and their names, which are left out, and a
 *  tick per picture so the person chooses which go (UAT 2026-12-21 R27). */
function picturesRow(d: ProductionDocument, setId: Id, picks?: RefPicks): SendRow[] {
  const { send, total, choices } = refsToSend(d, setId, picks)
  if (!total) return []
  const own = send.filter((r) => !r.from), mine = send.filter((r) => r.from === 'brief')
  const names = own.map((r) => r.name.replace(/ \(ref_[0-9A-Z]+\)$/, '')).join(', ')
  // The linked brief's own pictures (features/producer-whole-brief.clan), listed apart: "From the brief: …".
  const briefNames = mine.length ? `${names ? '; ' : ''}from the brief: ${mine.map((r) => r.name).join(', ')}` : ''
  const failed = choices.filter((c) => c.fromBrief && c.on && notSentWhy(c.id)).map((c) => `${c.name} (${notSentWhy(c.id)})`)
  const out = choices.filter((c) => !c.on).map((c) => c.name)
  // The drawing under the plan (features/set-underlay.clan) goes as the site plan, with where it lies on the ground.
  const drawn = send.find((r) => r.sitePlan)
  const plan = drawn ? `. ${drawn.name.replace(/ \(ref_[0-9A-Z]+\)$/, '')} is the drawing under the plan: it goes as the site plan, with its ${drawn.sitePlan!.calibrated ? 'scale' : 'size (not to scale yet)'}, place and turn` : ''
  const left = out.length ? `. Left out: ${out.join(', ')}. At most ${SET_REFS_MAX} go: tick the ones that matter most` : ''
  return [{
    key: 'refs',
    label: `${send.length} linked ${send.length === 1 ? 'picture' : 'pictures'}${send.length < total ? ` of ${total}` : ''}`,
    detail: `${names || briefNames ? `${names}${briefNames}` : 'none ticked'}: with each step's first round, for the look; the Producer says which it used${plan}${left}${failed.length ? `. Not sent last time: ${failed.join(', ')}` : ''}`,
    choices: choices.map((c) => {
      const full = !c.on && choices.filter((x) => x.on && picks?.on.includes(x.id)).length >= SET_REFS_MAX
      return { id: c.id, label: c.fromBrief ? `From the brief: ${c.name}` : c.name, on: c.on, ...(full ? { disabled: true, title: `${SET_REFS_MAX} ticked pictures already go: untick one first` } : { title: c.on ? 'Goes to the Producer: untick to leave it out' : 'Left out: tick to send it instead of the last one that goes' }) }
    }),
  }]
}
