// Build phases in the room (features/set-phases.clan; issue #559): the set's phases in order, which items stand in the
// phase the person is looking at, the words for the phase bar and its legend, and a free id for a new phase. The rules
// are the engine's (set-engine plan/phases.ts: pure data, no three), so the view, the checks and the Producer agree.

import { phaseCounts, phasesOf, planAtPhase, spanOf, standing, type Phase } from '../../../set-engine/src/plan/phases'
import { PHASE_LIMITS } from '../../../set-engine/src/plan/schema'
import type { SetEntity } from './model'

export { phaseCounts, phasesOf, planAtPhase, spanOf, standing }
export type { Phase }

/** The most phases a set may name. */
export const MAX_PHASES = PHASE_LIMITS.max

/** A colour per phase, by its place in the list (the legend's dot and the outliner's chip). */
const COLOURS = ['#c2410c', '#0f766e', '#6d28d9', '#b45309', '#1d4ed8', '#be185d', '#4d7c0f', '#0e7490', '#7c2d12', '#4338ca', '#a16207', '#9d174d']
export const phaseColour = (k: number): string => COLOURS[((k % COLOURS.length) + COLOURS.length) % COLOURS.length]!

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const day = (iso: string): string => { const [, m, d] = iso.split('-'); return `${Number(d)} ${MONTHS[Number(m) - 1] ?? ''}`.trim() }
/** A phase's dates in words: "1 Jun – 7 Jun", "from 1 Jun", "to 7 Jun", or nothing. */
export function dateWords(p: Pick<Phase, 'start' | 'end'>): string {
  if (p.start && p.end) return p.start === p.end ? day(p.start) : `${day(p.start)} – ${day(p.end)}`
  if (p.start) return `from ${day(p.start)}`
  if (p.end) return `to ${day(p.end)}`
  return ''
}

/** The set as it stands in a phase: the same set with only the items that stand in it (and those they are placed
 *  from). null (All), or a phase the set does not have, is the set itself. */
export function setAtPhase(set: SetEntity, phaseId: string | null): SetEntity {
  return planAtPhase(set, phaseId)
}

/** An id for a new phase: phase_2, phase_3, … the next one free. */
export function freePhaseId(list: readonly Pick<Phase, 'id'>[]): string {
  for (let n = list.length + 1; ; n++) if (!list.some((p) => p.id === `phase_${n}`)) return `phase_${n}`
}

/** What an item's phases say, for the outliner's chip and the card: "Build", "Build → out in Dismantle". */
export function spanWords(it: Record<string, unknown>, phases: readonly Phase[]): string {
  const name = (id: unknown) => phases.find((p) => p.id === id)?.name
  const a = name(it.phase_in), b = name(it.phase_out)
  return a && b ? `${a} → out in ${b}` : a ? a : b ? `out in ${b}` : ''
}
