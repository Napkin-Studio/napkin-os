// The plan a still is shot from (features/set-views.clan): the set in the engine's document form (engine.plan_form 1:
// items and cameras as maps keyed by id with their ranks), every camera given its aspect (16:9 when it names none, the
// checks' own assumption), and the pictures its art names, read from this browser's blob store (lib/blobs.ts getBlob,
// never a CDN <img>, so the WebGL readback stays untainted). Each camera is drawn as shots.ts drawnCamera says (its look
// point never under the ground), the same as look-through draws it. Light: no three, no engine.

import type { ProductionDocument } from '../../contracts/types'
import { getBlob } from '../../lib/blobs'
import { itemsInOrder, planSite, type SetEntity } from '../model'
import { phasesOf, setAtPhase } from '../phases'
import { aspectOf, drawnCamera, shotsOf } from './shots'

/** The phase a shot shows, when the set has it (features/set-phases-more.clan); null: All (unsaid, or a phase the set
 *  does not have, which the checks warn of). */
export function shotPhase(set: Pick<SetEntity, 'phases'>, cam: { phase?: unknown }): string | null {
  return typeof cam.phase === 'string' && phasesOf(set).some((p) => p.id === cam.phase) ? cam.phase : null
}

/** The set as the engine reads it for a still: full mode, every camera with an aspect. With a phase
 *  (features/set-phases-more.clan): only what stands in it, and the shots that show it or no phase. */
export function studioPlan(set0: SetEntity, phase: string | null = null): Record<string, unknown> {
  const set = phase ? setAtPhase(set0, phase) : set0
  const items = Object.fromEntries(itemsInOrder(set).map(({ id, ...it }) => [id, structuredClone(it)]))
  const cameras = Object.fromEntries(shotsOf(set).map((s, i) => {
    const c: Record<string, unknown> = { ...structuredClone(drawnCamera(s.cam)), rank: s.cam.rank ?? `c${String(i).padStart(4, '0')}` }
    if (!c.plan && !c.attach && c.aspect === undefined) c.aspect = aspectOf(s.cam)
    return [s.id, c]
  }))
  return { name: set.name, site: planSite(set.site), items, ...(Object.keys(cameras).length ? { cameras } : {}) }
}

const REF_ID = /^ref_[0-9A-HJKMNP-TV-Z]{26}$/

/** Every ref id the plan's items name (an artwork, an underlay), once each. */
export function refsNamed(plan: unknown): string[] {
  const out = new Set<string>()
  const walk = (v: unknown) => {
    if (typeof v === 'string') { if (REF_ID.test(v)) out.add(v) }
    else if (Array.isArray(v)) v.forEach(walk)
    else if (v && typeof v === 'object') Object.values(v).forEach(walk)
  }
  walk((plan as { items?: unknown }).items)
  return [...out].sort()
}

/** The pictures the plan's art names, by ref id, and the hashes they were read from (for the studio's cache key). */
export async function artImages(d: ProductionDocument, plan: unknown): Promise<{ images: Record<string, Blob>; shas: string[] }> {
  const images: Record<string, Blob> = {}
  const shas: string[] = []
  for (const id of refsNamed(plan)) {
    const sha = d.refs?.[id]?.asset
    if (!sha) continue
    const blob = await getBlob(sha)
    if (blob) { images[id] = blob; shas.push(sha) }
  }
  return { images, shas }
}

/** What a build depends on: the plan and the pictures' hashes. Same key, same build (the studio keeps it). */
export const planKey = (plan: unknown, shas: readonly string[]): string => `${JSON.stringify(plan)}|${shas.join(',')}`
