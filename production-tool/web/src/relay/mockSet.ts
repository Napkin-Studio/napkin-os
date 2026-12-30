/** The mock's Set agent (features/set-plan-relay.clan): the relay's passthrough planner (relay/setplan.py
 *  PassthroughPlanner), answering set_plan from the contracts' example festival by the rules. A layout step adds the
 *  festival's items of that step's kinds the set does not have yet; a change answers the example proposal when the set
 *  has every item it names, else nothing. The proposal names the version it was made against; the browser applies it. */
import festival from '../../../contracts/examples/set-plan.festival-v2.json'
import example from '../../../contracts/examples/set-proposal.festival-v2.json'
import type { SetFinding, SetItem, SetPatch, SetPlan, SetPlanInput, SetPlanResult, SetProposal } from '../contracts/types'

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
  if (step === 'read' || step === 'merge' || step === 'check') return mockRead(input)
  if (input.requirements?.some((r) => r.type === 'need')) return mockStage(input)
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
  const move = mockMove(input)
  if (move) return move
  const ex = example as unknown as SetProposal
  const named = [...Object.keys(ex.set ?? {}), ...(ex.remove ?? [])]
  if (named.every((id) => id in have) && !(ex.add ?? []).some((a) => a.id in have)) {
    return { proposal: { ...ex, base_version: input.base_version }, words: "No model here: the example festival's proposal.", by: 'rules' }
  }
  return { proposal: base, words: 'No model here: nothing proposed for this set.', by: 'rules' }
}

/** No model here: an ask for a camera move on a set with a shot answers a slow five-key rise for the shot the words name
 *  (or the first), from where it stands to 40 m, looking where it looks (features/set-phases-more.clan). */
function mockMove(input: SetPlanInput): SetPlanResult | null {
  const words = (input.words ?? '').toLowerCase()
  if (!/\b(move|rise|drone|fly|dolly|crane)\b/.test(words) || !/\b(camera|shot|drone)\b/.test(words)) return null
  const cams = Object.entries((input.plan.cameras ?? {}) as Record<string, { name?: string; pos?: [number, number, number]; look?: [number, number, number] }>)
    .filter(([, c]) => Array.isArray(c.pos) && Array.isArray(c.look))
  if (!cams.length) return null
  const [id, cam] = cams.find(([cid, c]) => words.includes((c.name ?? cid).toLowerCase())) ?? cams[0]!
  const [x, y, z] = cam.pos!, look = cam.look!
  const n = 5, keys = Array.from({ length: n }, (_, k) => {
    const u = k / (n - 1)
    return { t: k * 2, pos: [x + (look[0] - x) * 0.4 * u, Math.max(3, y) + (40 - Math.max(3, y)) * u, z + (look[2] - z) * 0.4 * u] as [number, number, number], look }
  })
  const mid = `${id}_rise`.slice(0, 64)
  const taken = new Set(Object.keys(input.plan.camera_paths ?? {}))
  const moveId = taken.has(mid) ? `${mid.slice(0, 60)}_2` : mid
  return {
    proposal: { base_version: input.base_version, set: {}, add: [], remove: [], moves: { add: [{ id: moveId, camera: id, name: `${cam.name ?? id} rise`, keys }], why: { [moveId]: `No model here: a slow rise from where ${cam.name ?? id} stands to 40 m, looking where it looks.` } } },
    words: `No model here: a slow rise for ${cam.name ?? id}.`,
    by: 'rules',
  }
}

/** No model here: each line of a source's words is one thing it needs, with the first number in it as how many; a picture
 *  says nothing. Findings of one name are one group, and nothing is judged (features/producer-reads-all.clan). */
function mockRead(input: SetPlanInput): SetPlanResult {
  if (input.step === 'merge') {
    const by = new Map<string, string[]>()
    for (const f of input.findings ?? []) by.set(f.what.toLowerCase(), [...(by.get(f.what.toLowerCase()) ?? []), f.id])
    return { words: 'Put together.', by: 'rules', groups: [...by.values()].filter((ids) => ids.length > 1).map((ids) => ({ ids })) }
  }
  if (input.step === 'check') return { words: 'Checked.', by: 'rules', judged: (input.requirements ?? []).map((r) => ({ id: r.id, status: 'unknown', why: 'No model here to judge it.' })) }
  const lines = (input.reading?.text ?? '').split('\n').map((l) => l.replace(/^[-\s]+/, '').trim()).filter((l) => l.length > 2).slice(0, 40)
  const findings = lines.map((l): SetFinding => {
    const n = /\b(\d{1,3})\b/.exec(l)
    const what = l.replace(/^[^:|]{1,40}[:|]\s*/, '').replace(/[|,].*$/, '').replace(/\b\d+\b/g, '').replace(/\s+/g, ' ').trim().slice(0, 80) || l.slice(0, 80)
    return { what, type: 'need', stage: 'people', kind: 'prop', basis: 'stated', ...(n ? { count: Number(n[1]) } : {}), where: l.slice(0, 60) }
  })
  return { words: `Read: ${findings.length} found.`, by: 'rules', read: { about: 'No model here: each line of the words is one thing.' }, findings }
}

/** No model here: every line asked for, as plain boxes in its place (or in a row), at its size and count. */
function mockStage(input: SetPlanInput): SetPlanResult {
  const add: NonNullable<SetPatch['add']> = [], meets: Record<string, string[]> = {}
  const { w, d } = input.plan.site
  let n = Object.keys(input.plan.items ?? {}).length
  for (const r of input.requirements ?? []) {
    if (r.type !== 'need' || r.items?.length) continue
    const spots = r.places ?? Array.from({ length: Math.min(12, r.count ?? 1) }, () => r.at)
    spots.forEach((at, i) => {
      const id = `${r.id}_${i + 1}`.slice(-64), k = n++
      add.push({ id, kind: 'prop', label: r.what.slice(0, 60), at: at ?? [-w / 2 + 4 + (k % 12) * (w / 13), -d / 2 + 4 + Math.floor(k / 12) * 6], w: r.w ?? 2, d: r.d ?? 2, h: r.h ?? 2 })
      ;(meets[r.id] ??= []).push(id)
    })
  }
  return { proposal: { base_version: input.base_version, set: {}, add, remove: [] }, words: 'No model here: a box for each thing on the list.', by: 'rules', meets }
}
