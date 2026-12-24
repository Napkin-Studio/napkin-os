// The selection bar's contents (features/canvas-edit-tools.clan; ui-behaviour 3.9),
// pure: what is selected in, the bar's actions out, in the table's order, most
// likely first. Actions that are not built yet are kept in their place, greyed,
// with the reason; More always holds Copy link to this, Duplicate, Lock and Delete.
// And the in-page question before deleting a node something is still being made on
// (3.3 Delete): "Fin is still making clip 4. Stop it and delete?".

import type { DocJob, ProductionDocument } from '../../contracts/types'
import { CAST, castOf, MAKER_OF } from '../../ui/agents/cast'
import { shotNumber } from '../../model/selectors'
import type { CardKind } from '../nodes/cardChrome'

export type { CardKind }

/** What is selected, as the bar reads it. */
export interface SelInfo {
  /** The document's nodes among it. */
  cards: CardKind[]
  /** Links among it. */
  links: number
  /** One whole group (ink when every member is a pen stroke; a key's views, owner 2026-10-15), or null. */
  group: { ink: boolean; key?: { label: string; stacked: boolean } } | null
  /** How many things: groups count once. */
  units: number
  /** Every selected thing is locked. */
  locked: boolean
  /** Pictures and scamps among it, which Resize… makes at other shapes (features/resize-selection.clan). */
  pictures?: number
  /** Sound is on (config flags.sound, features/audio-studio.clan): radio ads are offered. Off: nothing here makes one. */
  sound?: boolean
  /** Actions that cannot run on this selection now, with why ("Write the script first"). */
  off?: Partial<Record<ActionId, string>>
}

export type ActionId =
  | 'open' | 'make-video' | 'plan-shots' | 'make-clips' | 'render-ad' | 'make-sizes'
  | 'generate' | 'convert' | 'group' | 'ungroup' | 'move-to-board' | 'delete' | 'stack' | 'spread' | 'resize'
  | 'make-radio'

export interface BarAction {
  id: ActionId
  label: string
  /** The one primary (#D63B1F) action, only when it makes something. */
  primary?: boolean
  /** An icon button (Delete). */
  icon?: boolean
  /** Not built yet: shown greyed, with why. */
  off?: string
}

export interface MoreAction {
  id: 'copy-link' | 'rename' | 'duplicate' | 'lock' | 'unlock' | 'delete'
  label: string
  off?: string
}

const LATER = 'Not built yet.'
const OFF: Partial<Record<ActionId, string>> = {
  'render-ad': 'Render the ad from the Film for now (Open).',
  convert: 'The Knowledge agent reading your ink comes in a later build.',
  'move-to-board': 'Drag it onto a board for now.',
}

const base = (id: ActionId, label: string, extra: Partial<BarAction> = {}): BarAction => ({ id, label, ...(OFF[id] ? { off: OFF[id] } : {}), ...extra })
const DELETE = base('delete', 'Delete', { icon: true })

/**
 * The bar for a selection (the 3.9 table), or [] when the canvas's picture bar has it instead. Make film
 * is also on a Script or a Storyboard alone, and on two scripts or two storyboards (3.5: Dex asks which
 * one drives); an action this selection cannot run now is greyed with its reason (`s.off`).
 */
export function barFor(s: SelInfo): BarAction[] {
  if (!s.units) return []
  const act = (id: ActionId, label: string, extra: Partial<BarAction> = {}): BarAction => {
    const a = base(id, label, extra)
    return s.off?.[id] ? { ...a, off: s.off[id] } : a
  }
  if (s.group && s.units === 1) {
    // A key's views (owner 2026-10-15): derived from their names, so no Ungroup; Stack or Spread instead.
    if (s.group.key) return [s.group.key.stacked ? act('spread', 'Spread') : act('stack', 'Stack'), ...(s.pictures ? [act('resize', 'Resize…')] : []), act('move-to-board', 'Move to board'), DELETE]
    // An ink group generates as it is, with no Ungroup first (owner, container-select): the strokes become a Drawing;
    // Resize… makes it a picture at other shapes (features/resize-selection.clan).
    return s.group.ink
      ? [act('generate', 'Generate', { primary: true }), act('convert', 'Convert to text'), ...(s.pictures ? [act('resize', 'Resize…')] : []), act('ungroup', 'Ungroup'), act('move-to-board', 'Move to board'), DELETE]
      : [act('ungroup', 'Ungroup'), act('move-to-board', 'Move to board'), DELETE]
  }
  const only = s.cards.length === s.units && !s.links
  if (only && s.units === 2 && s.cards.includes('script') && s.cards.includes('storyboard')) {
    return [act('make-video', 'Make film', { primary: true }), act('plan-shots', 'Plan shots'), act('group', 'Group')]
  }
  if (only && s.units === 1) {
    switch (s.cards[0]) {
      case 'script': return [act('open', 'Open'), act('plan-shots', 'Plan shots'), act('make-video', 'Make film'), ...(s.sound ? [act('make-radio', 'Make radio ad')] : [])]
      case 'storyboard': return [act('open', 'Open'), act('make-clips', 'Make clips…'), act('make-video', 'Make film')]
      case 'video': return [act('open', 'Open'), act('render-ad', 'Render ad…'), act('make-sizes', 'Art Director…')]
      case 'radio': return [act('open', 'Open'), act('move-to-board', 'Move to board')]
    }
  }
  if (s.links === s.units) return [DELETE]
  // Two scripts or two storyboards (and no video): Make film asks which one drives (3.5).
  const scripts = s.cards.filter((c) => c === 'script').length
  const boards = s.cards.filter((c) => c === 'storyboard').length
  if (only && !s.cards.includes('video') && !s.cards.includes('radio') && scripts <= 3 && boards <= 3 && (scripts > 1 || boards > 1)) {
    return [act('make-video', 'Make film', { primary: true }), act('group', 'Group'), act('move-to-board', 'Move to board'), DELETE]
  }
  // Nodes with pictures among them: Resize… makes only the pictures at other shapes.
  return [...(s.pictures ? [act('resize', 'Resize…')] : []), act('group', 'Group'), act('move-to-board', 'Move to board'), DELETE]
}

/** More (⋯): on every bar with nodes or a single link, as 3.9 says. */
export function moreFor(s: SelInfo): MoreAction[] {
  // A radio ad (features/audio-studio.clan) is renamed and copied here; the other nodes' copies are not built yet.
  const radio = s.units === 1 && s.cards.length === 1 && s.cards[0] === 'radio'
  return [
    { id: 'copy-link', label: 'Copy link to this', off: LATER },
    ...(radio ? [{ id: 'rename' as const, label: 'Rename' }] : []),
    { id: 'duplicate', label: 'Duplicate', ...(radio && s.sound ? {} : { off: LATER }) },
    s.locked ? { id: 'unlock', label: 'Unlock' } : { id: 'lock', label: 'Lock' },
    { id: 'delete', label: 'Delete' },
  ]
}

/** Does the bar end in More? (Rows with Delete as their last action end there instead.) */
export function hasMore(bar: readonly BarAction[]): boolean {
  return bar.length > 0 && bar.at(-1)!.id !== 'delete'
}

const VERB: Partial<Record<DocJob['op'], string>> = { write: 'writing', shot_list: 'planning', generate: 'drawing', view: 'drawing', frame: 'drawing', stitch: 'putting together', clip: 'making', clip_edit: 'changing' }

/** What a running job is making, in words: 'clip 4', 'frame 2', 'the shots', 'the ad'. */
function making(d: ProductionDocument, j: DocJob): string {
  const n = j.node.kind === 'shot' ? shotNumber(d, j.node.id) : 0
  switch (j.op) {
    case 'clip': case 'clip_edit': case 'clip_patch': return n ? `clip ${n}` : 'a clip'
    case 'frame': case 'frame_edit': return n ? `frame ${n}` : 'a frame'
    case 'shot_list': return 'the shots'
    case 'write': return 'a draft'
    case 'stitch': return 'the ad'
    case 'cutdown': return 'a version of the film'
    case 'vo': case 'sfx': case 'music': case 'listen': case 'revoice': case 'audio_mix': return 'its sound'
    default: return 'a picture'
  }
}

/** The question before deleting a node with a job still running on it (3.3 Delete). */
export function busyQuestion(d: ProductionDocument, j: DocJob): string {
  const who = CAST[j.op === 'shot_list' ? 'dex' : j.crew ? castOf(j.crew) : MAKER_OF[j.op] ?? 'dex'].given
  return `The ${who} is still ${VERB[j.op] ?? 'making'} ${making(d, j)}. Stop it and delete?`
}
