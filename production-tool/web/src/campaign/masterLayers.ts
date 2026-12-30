// The master's layers in the Art Director (features/delayering.clan, phase 2c; behind flags.layers): Split the master
// into layers from the set view, as the Image editor splits a picture (stages/imageEditor/layerJobs.ts: the paid split,
// then its free read, then the layers ingested), but landed straight into the document: one stack of the set's
// (layer_stacks[..].of {kind format_set}) that format_set.master.stack_id names and every relaid size reads. A new split
// replaces the old stack; the set's sizes are then out of date, so Update sizes plans each again from the layers.
// The master's layers are edited for every size here: ticked off (Use the Brand logo is the logo layer off), Set as type
// after the person confirms the words. Each marks the relaid sizes out of date.

import { newUlidId } from '../../../clan-store/src'
import type { DelayerResult, DocJob, PersonRef, ProductionDocument, SizeMethod, StackLayer } from '../contracts/types'
import { landUpdate, systemUpdate, updateDoc } from '../doc/store'
import type { DocumentStore } from '../doc/types'
import type { JobLocal } from '../doc/ui'
import { assetRef } from '../jobs/assets'
import { landingWhy } from '../jobs/landing'
import type { JobRunner } from '../jobs/runner'
import { ingestSplit } from '../layers/model'
import { purposeOf } from '../model/purpose'
import type { UiStore } from '../projects/uiStore'
import type { Relay } from '../relay'
import { readInput, splitInput } from '../stages/imageEditor/layerJobs'
import { checksFor } from './checks'
import { planThenSend, sizesOf, splitFell, staleByLayers, type SendDeps } from './make'

export interface MasterSplitDeps { doc: DocumentStore; runner: JobRunner; relay: Relay; ui: Pick<UiStore, 'get' | 'update'> }

const over = (s?: string) => s === 'failed' || s === 'cancelled' || s === 'uncertain'

/** The set's newest split of its master, and the read of it, as the document has them. */
export function masterJobs(d: Pick<ProductionDocument, 'jobs'>, setId: string): { split?: DocJob; read?: DocJob } {
  const mine = Object.values(d.jobs ?? {}).filter((j) => { const p = purposeOf(j); return p?.for === 'master_layers' && p.setId === setId })
  const newest = (js: DocJob[]) => js.sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : a.id < b.id ? 1 : -1))[0]
  const split = newest(mine.filter((j) => j.purpose === 'master_layers split'))
  const read = split ? newest(mine.filter((j) => j.purpose === 'master_layers read' && j.parent_ids.includes(split.id))) : undefined
  return { split, read }
}

/** Where the set's split stands, for the Booth. */
export type SplitState = { kind: 'none' } | { kind: 'splitting' } | { kind: 'reading' } | { kind: 'failed'; message?: string } | { kind: 'done' }

export function masterSplitState(d: ProductionDocument, setId: string, stateOf: (id: string) => string | undefined): SplitState {
  const set = d.format_sets[setId]
  const { split } = masterJobs(d, setId)
  const stackJob = set?.master.stack_id ? d.layer_stacks?.[set.master.stack_id]?.job_id : undefined
  if (!split) return set?.master.stack_id ? { kind: 'done' } : { kind: 'none' }
  if (stackJob === split.id) return { kind: 'done' }
  const s = stateOf(split.id) ?? split.state
  if (over(s)) return { kind: 'failed', message: split.error?.message }
  if (s !== 'completed') return { kind: 'splitting' }
  return { kind: 'reading' }
}

/** Split the master into layers: the paid split on the master's picture (by the hash the relay now holds), the person's
 *  words as they are (none: the relay's house words). Its read follows when it lands (advanceMasterSplit). */
export async function splitMaster(deps: Pick<MasterSplitDeps, 'doc' | 'runner' | 'relay'>, setId: string, words: string | undefined, max: number): Promise<string | null> {
  const set = deps.doc.get().format_sets[setId]
  if (!set?.master.asset) return null
  const picture = await assetRef(deps.relay, set.master.asset, deps.doc.get())
  const jobId = newUlidId('job')
  await deps.runner.submit('delayer', { delayer: splitInput(picture.sha256, words, max) }, [], { for: 'master_layers', setId, step: 'split' }, jobId)
  return jobId
}

const sent = new Set<string>()

// ── Make all sizes with "Split the master into layers first" (UAT 2026-12-07, finding 3) ─────────────────────────────
// The master was split only after Make, so every size was planned without layers and made by redraw. Now, with
// flags.layers on, Make may split first: the sizes wait on the split job (job_id, making), the read lands the stack as
// the set's master stack (advanceMasterSplit), and then the waiting sizes are planned with it (planAfterSplit). A split
// that fails or is stopped plans them as before, and each plan says so. One person action: the Make.

/** The methods the agency runs, kept for the plan after the split (this browser; a reload plans with the planner's own). */
const afterSplit = new Map<string, readonly SizeMethod[]>()

/** Split the master, the set's sizes waiting on it. Returns the split job's id. */
export async function splitThenPlan(deps: SendDeps, setId: string, sizeIds: readonly string[], opts: { max: number; words?: string; available?: ReadonlySet<SizeMethod> }): Promise<string | null> {
  const jobId = await splitMaster(deps, setId, opts.words, opts.max)
  if (!jobId) return null
  if (opts.available) afterSplit.set(jobId, [...opts.available])
  await systemUpdate(deps.doc, (x) => {
    for (const id of sizeIds) {
      const s = x.sizes[id]
      if (!s || s.set_id !== setId) continue
      s.job_id = jobId
      s.status = 'making'
    }
  }, 'sync')
  return jobId
}

/** The set's sizes still waiting on this split (Make's split first). */
export function waitingOnSplit(d: ProductionDocument, setId: string, splitId: string): string[] {
  return sizesOf(d, setId).filter((s) => s.job_id === splitId && s.status === 'making' && s.media === 'image').map((s) => s.id)
}

/** The sizes that waited on the split are planned now: with the stack once it landed, else (`fell`) without it, saying
 *  so. How many. Safe to call again: a size is planned once (it then names its plan job). */
export async function planAfterSplit(deps: SendDeps, setId: string, splitId: string, fell?: string): Promise<number> {
  const ids = waitingOnSplit(deps.doc.get(), setId, splitId)
  if (!ids.length) return 0
  const kept = afterSplit.get(splitId)
  afterSplit.delete(splitId)
  await planThenSend(deps, setId, ids, undefined, kept ? new Set(kept) : undefined, !fell, fell)
  return ids.length
}

/** Splits that failed or were stopped with sizes still waiting on them: each set's sizes planned without the layers. */
export async function planAfterFailedSplits(deps: SendDeps, d: ProductionDocument): Promise<number> {
  let n = 0
  for (const j of Object.values(d.jobs ?? {})) {
    const p = purposeOf(j)
    if (p?.for !== 'master_layers' || p.step !== 'split' || !over(j.state) || sent.has(`fell:${j.id}`)) continue
    if (!waitingOnSplit(d, p.setId, j.id).length) continue
    sent.add(`fell:${j.id}`)
    n += await planAfterSplit(deps, p.setId, j.id, splitFell(j.error?.message ? new Error(j.error.message) : undefined))
  }
  return n
}

/** The next step of the set's split: send the read once the split landed; land the layers once the read did (or the
 *  split's own names, kinds by rule, when the read fails). Safe to call again: each step goes once. */
export async function advanceMasterSplit(deps: MasterSplitDeps, setId: string, now = new Date().toISOString()): Promise<'read' | 'landed' | null> {
  const d = deps.doc.get()
  const set = d.format_sets[setId]
  const { split, read } = masterJobs(d, setId)
  if (!set || !split) return null
  if (set.master.stack_id && d.layer_stacks?.[set.master.stack_id]?.job_id === split.id) return null
  const stateOf = (id: string) => deps.runner.liveInfo(id)?.state ?? d.jobs[id]?.state
  const layersOf = (id: string) => (deps.ui.get().jobs[id] as JobLocal | undefined)?.layers
  const splitLayers = layersOf(split.id)
  if (stateOf(split.id) !== 'completed' || !splitLayers) return null
  if (!read) {
    if (sent.has(`read:${split.id}`)) return null
    sent.add(`read:${split.id}`)
    await deps.runner.submit('delayer', { delayer: readInput(split.id) }, [split.id], { for: 'master_layers', setId, step: 'read' }, newUlidId('job'))
    return 'read'
  }
  const rs = stateOf(read.id)
  const named = layersOf(read.id)
  const result = rs === 'completed' && named?.read ? named : over(rs) || (rs === 'completed' && !named?.read) ? splitLayers : undefined
  if (!result || sent.has(`land:${split.id}`)) return null
  sent.add(`land:${split.id}`)
  await landMasterStack(deps.doc, setId, result, split.id, split.provider, now)
  // Make's split first: the sizes waiting on this split are planned now, with the stack.
  await planAfterSplit(deps, setId, split.id)
  return 'landed'
}

/** The layers land as the set's master stack (one landing write): the old stack and its layers go, each size's placement
 *  of the old stack goes with them, and every size made, unlocked and not edited by hand is out of date. */
export async function landMasterStack(doc: DocumentStore, setId: string, result: DelayerResult, jobId: string, provider: string | undefined, now: string) {
  const maps = ingestSplit(result, { of: { kind: 'format_set', id: setId }, jobId, ...(provider ? { provider } : {}), now })
  const stackId = Object.keys(maps.layer_stacks)[0]!
  return landUpdate(doc, (x) => {
    const set = x.format_sets[setId]
    if (!set) return
    const old = set.master.stack_id
    x.layer_stacks ??= {}
    x.stack_layers ??= {}
    if (old) {
      delete x.layer_stacks[old]
      for (const [id, l] of Object.entries(x.stack_layers)) if (l.stack_id === old) delete x.stack_layers[id]
    }
    Object.assign(x.layer_stacks, maps.layer_stacks)
    Object.assign(x.stack_layers, maps.stack_layers)
    set.master = { ...set.master, stack_id: stackId }
    for (const s of sizesOf(x, setId)) {
      if (s.placed && s.placed.stack_id !== stackId) delete s.placed
      if (s.media === 'image' && s.asset && !s.locked && !s.edited && s.status !== 'making') s.status = 'stale'
    }
  }, landingWhy(doc, jobId, 'the layers of the master'))
}

/** The relaid sizes are out of date after a change to the master's layers (a layer off, Set as type). The master picture
 *  the planner read is the same, so their plans still hold: Update sizes lays them out again without planning
 *  (make.planHolds). */
function staleRelaid(x: ProductionDocument, setId: string) {
  const set = x.format_sets[setId]
  const ids: string[] = []
  for (const s of sizesOf(x, setId)) {
    if (s.method !== 'relayout' || s.locked || !s.asset || s.status === 'making') continue
    // Out of date already for another reason (a new master, What must stay): that reason stands.
    if (s.status !== 'stale') ids.push(s.id)
    s.status = 'stale'
    if (set) s.checks = checksFor(s, set, x)
  }
  staleByLayers(ids)
}

/** A layer of the master on or off for every size (the panel's eye); Use the Brand logo is the logo layer off. */
export function setMasterLayerVisible(doc: DocumentStore, setId: string, layerId: string, visible: boolean) {
  return updateDoc(doc, (x) => {
    const l = x.stack_layers?.[layerId]
    if (!l) return
    l.visible = visible
    staleRelaid(x, setId)
  }, `${visible ? 'show' : 'hide'} stack_layers[${layerId}] on every size of format_sets[${setId}]`)
}

/** Set as type (owner Q2): only after the person confirms the words against the lettering; the type engine then lays them
 *  on every relaid size and the lettering is not drawn. `words` null: back to lettering. */
export function setMasterLayerAsType(doc: DocumentStore, setId: string, layerId: string, words: string | null, by: PersonRef) {
  return updateDoc(doc, (x) => {
    const l: StackLayer | undefined = x.stack_layers?.[layerId]
    if (!l || l.kind !== 'text') return
    if (words === null) {
      if (l.text) l.text = { ...l.text, as_type: false }
    } else {
      const said = words.trim().slice(0, 2000)
      const changed = said !== (l.text?.words ?? '').trim()
      l.text = { words: said, read_by: changed ? 'person' : l.text?.read_by ?? 'person', confirmed: true, as_type: true, ...(l.text?.style ? { style: l.text.style } : {}) }
    }
    staleRelaid(x, setId)
  }, words === null ? `keep stack_layers[${layerId}] as lettering` : `set stack_layers[${layerId}] as type, its words confirmed by ${by}`)
}
