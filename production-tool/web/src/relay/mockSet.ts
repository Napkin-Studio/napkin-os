/** The mock's Set agent (features/set-plan-relay.clan): the relay's passthrough planner (relay/setplan.py
 *  PassthroughPlanner), answering set_plan from the contracts' example festival by the rules. A layout step adds the
 *  festival's items of that step's kinds the set does not have yet; a change answers the example proposal when the set
 *  has every item it names, else nothing. The proposal names the version it was made against; the browser applies it. */
import festival from '../../../contracts/examples/set-plan.festival-v2.json'
import example from '../../../contracts/examples/set-proposal.festival-v2.json'
import type { SetItem, SetPatch, SetPlan, SetPlanInput, SetPlanResult, SetProposal } from '../contracts/types'

/** What each layout step may add (relay/setplan.py STEP_KINDS). */
export const SET_STEP_KINDS: Record<'site' | 'units' | 'people', readonly string[]> = {
  site: ['path', 'fence', 'area', 'existing', 'keep_out'],
  units: ['stage', 'arch', 'wheel', 'stall', 'shop', 'toilet_block', 'tent', 'led_wall', 'deck', 'prop', 'ride',
    'line_array', 'giant_can', 'stall_grid', 'shop_row', 'stall_row', 'row', 'bridge', 'truss', 'portal', 'generator',
    'water_point'],
  people: ['crowd_zone', 'queue', 'walk', 'seated', 'table_rule', 'tree_scatter', 'bunting', 'banner_row', 'pole_row',
    'banner', 'sign'],
}
const STEP_WORDS = {
  site: 'the paths and the fences, and the ground as it is (areas, existing buildings, keep-outs)', units: 'the structures and the rows that place them',
  people: 'the crowds, queues, seating, trees and dressing',
} as const

export function mockSetPlan(input: SetPlanInput): SetPlanResult {
  const have = input.plan.items ?? {}
  const base = { base_version: input.base_version, set: {}, add: [], remove: [] }
  const step = input.step
  if (step !== 'change') {
    const kinds = SET_STEP_KINDS[step]
    const items = (festival as unknown as SetPlan).items
    const add = Object.entries(items)
      .filter(([id, it]) => kinds.includes(it.kind) && !(id in have))
      .map(([id, it]) => {
        const { rank: _rank, pinned: _pinned, ...fields } = it as SetItem
        return { id, ...fields } as NonNullable<SetPatch['add']>[number]
      })
    return { proposal: { ...base, add }, words: `No model here: ${STEP_WORDS[step]} of the example festival.`, by: 'rules' }
  }
  const ex = example as unknown as SetProposal
  const named = [...Object.keys(ex.set ?? {}), ...(ex.remove ?? [])]
  if (named.every((id) => id in have) && !(ex.add ?? []).some((a) => a.id in have)) {
    return { proposal: { ...ex, base_version: input.base_version }, words: "No model here: the example festival's proposal.", by: 'rules' }
  }
  return { proposal: base, words: 'No model here: nothing proposed for this set.', by: 'rules' }
}
