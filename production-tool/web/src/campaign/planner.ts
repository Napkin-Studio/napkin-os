// The size planner's choice, its words and this browser's memory of it (features/art-director.clan, owner 2026-12-06,
// decision A). The control is PlannerChoice.tsx.

import type { Config, PersonRef, SizePlanner } from '../contracts/types'

/** The warning Fable shows before it takes effect, in the owner's words. */
export const FABLE_WARNING = 'Fable 5.2 runs on Amazon’s global route: the master picture, the brief and linked context may be processed outside the EU. Use Opus 5.5 for client work that must stay in the EU.'
/** Said under the control while Fable is the set's planner. */
export const FABLE_ON = 'Fable 5.2 plans on the global route: may be processed outside the EU.'

export const PLANNER_LABEL: Record<SizePlanner, string> = { opus: 'Opus 5.5 · EU', fable: 'Fable 5.2 · global' }

const KEY = 'napkin.artDirector.planner'
const keyFor = (by: PersonRef) => `${KEY}:${by}`

/** This person's last choice in this browser, if any (storage may be unavailable: then none). */
export function rememberedPlanner(by: PersonRef): SizePlanner | undefined {
  try {
    const v = globalThis.localStorage?.getItem(keyFor(by))
    return v === 'opus' || v === 'fable' ? v : undefined
  } catch {
    return undefined
  }
}

export function rememberPlanner(by: PersonRef, planner: SizePlanner): void {
  try {
    globalThis.localStorage?.setItem(keyFor(by), planner)
  } catch {
    // a browser that keeps nothing: the choice still holds on the set
  }
}

/** The agency's default planner (config director.sizePlanner), else Opus. */
export const defaultPlanner = (config: Pick<Config, 'director'> | null | undefined): SizePlanner =>
  config?.director?.sizePlanner === 'fable' ? 'fable' : 'opus'

/** The planner a new set starts with: the person's last choice here, else the agency's default. */
export const startingPlanner = (by: PersonRef, config: Pick<Config, 'director'> | null | undefined): SizePlanner =>
  rememberedPlanner(by) ?? defaultPlanner(config)
