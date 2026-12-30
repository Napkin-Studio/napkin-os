// "Claude decides" (features/pt-step-controls.clan; owner 2026-12-11): one switch per step, kept on the node with the work,
// stored only as false (absent is on). The storyboard step's is the Storyboard's (frames and the plan), the video step's the
// Film's (clips), a sketch area's its own (a Generate from it). It decides what a job on the node is offered
// (jobs/candidates.ts mayOffer) and, with flags.stepControls, what the step's button does (jobs/producer.ts step runs).

import type { Id, ProductionDocument } from '../contracts/types'
import { videoOfStoryboard } from '../model/selectors'

type Doc = ProductionDocument

/** A node that has the switch. */
export type StepNode = 'storyboard' | 'video' | 'sketch'

const table = (d: Doc, kind: StepNode) => (kind === 'storyboard' ? d.storyboards : kind === 'video' ? d.videos : d.sketches) as Record<Id, { claude_decides?: false } | undefined> | undefined

/** Whether Claude decides on a node's step (absent node or field: on). */
export function decidesOn(d: Doc, kind: StepNode, id: Id | undefined): boolean {
  return !id || table(d, kind)?.[id]?.claude_decides !== false
}

/** Set a node's switch: off stores false, on takes the field away. One write, one undo step (the caller's updateDoc). */
export function setDecides(d: Doc, kind: StepNode, id: Id, on: boolean) {
  const e = table(d, kind)?.[id]
  if (!e) return
  if (on) delete e.claude_decides
  else e.claude_decides = false
}

/** The ops a Film's step makes (a clip and its edits): their switch is the Film's. */
const VIDEO_OPS = new Set(['clip', 'clip_edit', 'clip_patch'])

/** The node whose switch a job of `op` on a shot of `storyboardId` reads: the Film for a clip, else the storyboard. */
export function shotStep(d: Doc, storyboardId: Id | undefined, op: string): { kind: StepNode; id: Id | undefined } {
  if (VIDEO_OPS.has(op)) return { kind: 'video', id: videoOfStoryboard(d, storyboardId)?.id }
  return { kind: 'storyboard', id: storyboardId }
}

/** The switch of the node `id` names, whatever kind it is (a node with none: on). */
export function nodeDecides(d: Doc, id: Id | undefined): boolean {
  if (!id) return true
  if (d.storyboards?.[id]) return decidesOn(d, 'storyboard', id)
  if (d.videos?.[id]) return decidesOn(d, 'video', id)
  if (d.sketches?.[id]) return decidesOn(d, 'sketch', id)
  return true
}

/** The kind of a node with the switch, or undefined. */
export function stepNodeOf(d: Doc, id: Id | undefined): StepNode | undefined {
  if (!id) return undefined
  return d.storyboards?.[id] ? 'storyboard' : d.videos?.[id] ? 'video' : d.sketches?.[id] ? 'sketch' : undefined
}
