// Split into layers as a job (features/delayering.clan, phase 2d): the paid split, then the free read step sent on its
// own as soon as the split lands, then the layers ingested into the session (layers/model.ts ingestSplit). A read that
// fails or is stopped leaves the split's own names. Pure but for landLayers, which keeps a job's layers in this browser
// (JobLocal.layers) for the editor to read.

import type { JobLocal } from '../../doc/ui'
import type { UiStore } from '../../projects/uiStore'
import { ingestSplit } from '../../layers/model'
import type { DelayerInput, DelayerResult, LayerMaps, LayerStack } from '../../layers/types'
import type { Edit } from './edits'

/** The fewest and most layers a person can ask for (besides the background), and the default: 7, as the relay's
 *  (delayer.DEFAULT_MAX_LAYERS). Runway bills every image a split returns and fills what it is allowed (UAT 2026-12-07:
 *  13 of 13 at 12 layers, 53 credits); a poster needed 6 in the probe. */
export const MIN_LAYERS = 2
export const MAX_LAYERS = 24
export const DEFAULT_LAYERS = 7

export const clampLayers = (n: number) => Math.max(MIN_LAYERS, Math.min(MAX_LAYERS, Math.round(n)))

/** A delayer job's layers kept for the editor (the runner's landing for image_edit). */
export function landLayers(ui: Pick<UiStore, 'update'>, job: { jobId: string; layers?: DelayerResult }) {
  const layers = job.layers
  if (!layers) return
  ui.update((u) => {
    const local = (u.jobs[job.jobId] ?? {}) as JobLocal
    u.jobs[job.jobId] = { ...local, layers }
  }, 'layers landed')
}

/** The split's input: the picture (a hash the agency holds), the person's words when they gave any, the cap. */
export function splitInput(image: string, words: string | undefined, max: number): DelayerInput {
  const said = (words ?? '').trim().slice(0, 1000)
  return { step: 'split', image, ...(said ? { words: said } : {}), max_layers: clampLayers(max) }
}

export const readInput = (splitJob: string): DelayerInput => ({ step: 'read', split_job: splitJob })

type Split = Extract<Edit, { kind: 'split' }>
interface JobNow { state?: string; layers?: DelayerResult }

/** What a split row needs next: send its read, ingest the layers, wait, or say it did not work. */
export type SplitMove = { kind: 'read' } | { kind: 'ingest'; result: DelayerResult } | { kind: 'wait' } | { kind: 'failed' }

const over = (s?: string) => s === 'failed' || s === 'cancelled' || s === 'uncertain'

export function splitMove(e: Split, split: JobNow, read: JobNow = {}): SplitMove {
  if (e.maps) return { kind: 'wait' }
  if (over(split.state)) return { kind: 'failed' }
  if (split.state !== 'completed' || !split.layers) return { kind: 'wait' }
  if (!e.readJob) return { kind: 'read' }
  if (read.state === 'completed' && read.layers?.read) return { kind: 'ingest', result: read.layers }
  // The read did not work (or came back without names): the split's own names, kinds by rule.
  if (over(read.state) || (read.state === 'completed' && !read.layers?.read)) return { kind: 'ingest', result: split.layers }
  return { kind: 'wait' }
}

/** The split's layers as the session's working layers (not yet in the document: Apply writes them). */
export function ingestFor(result: DelayerResult, of: LayerStack['of'], jobId: string, provider?: string, now = new Date().toISOString()): { maps: LayerMaps; stackId: string } {
  const maps = ingestSplit(result, { of, jobId, ...(provider ? { provider } : {}), now })
  return { maps, stackId: Object.keys(maps.layer_stacks)[0] }
}
