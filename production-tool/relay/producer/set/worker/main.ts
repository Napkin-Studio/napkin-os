// The Set engine for a Producer run (features/producer-run-host.clan): one Node process per run, one JSON line in on
// stdin and one out on stdout for each request. Every number a Set tool or a gate gives comes from here: the engine's
// compile and checks (production-tool/set-engine), its pin-checked proposal (applyProposal), its quantities, and the
// needs check the browser uses (web/src/set/needs/check.ts). Python never works out geometry.
//
//   {id, op, ...}  ->  {id, ok: true, value} | {id, ok: false, error}
//
//   version                     the engine and Node it runs on
//   view       {set}            the set as built: items with their facts, the site, the issue count
//   check      {set}            the engine's issues, errors first
//   measure    {set, stage?}    each line of the needs list against the set as built, and the site it needs
//   quantities {set, ids?}      what the set needs, counted
//   effects    {set, proposal}  what a proposal would do, made on a copy: kept, refused, changes, new issues
//   apply      {set, proposal}  the same, and the set it leaves (Python keeps it only when all of it was kept)
//   diff       {before, after}  the changes from one set to another, as one proposal the browser applies
//
// A set here is the document's Set entity as the run keeps it: {name, v, site, items, cameras?, phases?,
// requirements?}. Nothing is kept between requests but the last compile, by the set's own hash.

import { createInterface } from 'node:readline'
import { compile } from '../../../../set-engine/src/plan/compile'
import { applyProposal } from '../../../../set-engine/src/plan/proposal'
import { builtFrom, docForm } from '../../../../web/src/set/built'
import { planDiff, planIn, planOf } from '../../../../web/src/set/agent/diff'
import { checkAll, lineFor, planHash, siteFor, tally } from '../../../../web/src/set/needs/check'
import { inOrder } from '../../../../web/src/set/needs/list'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any

const ISSUES_MAX = 60
const LEVELS: Record<string, number> = { error: 0, warn: 1, info: 2 }

/** The set as the web's SetEntity (what check.ts and diff.ts read). */
function entity(set: Json): Json {
  if (!set || typeof set !== 'object' || typeof set.site !== 'object' || typeof set.items !== 'object' || Array.isArray(set.items)) throw new Error('a set is { name, v, site, items }')
  return { id: 'run', field_v: {}, engine: { plan_form: 1, kit: 1 }, name: set.name ?? 'Set', v: set.v ?? 0, site: set.site, items: set.items, ...(set.cameras ? { cameras: set.cameras } : {}), ...(set.phases ? { phases: set.phases } : {}), requirements: set.requirements ?? {} }
}

let last: { key: string; built: Json } | null = null
/** One compile of the set (boxes, no art), kept by the set's own hash: reads after a change pay for one compile. */
function built(set: Json): Json {
  const e = entity(set), key = `${e.v}:${planHash(e)}`
  if (last?.key === key) return last.built
  const plan = planIn(planOf(e))
  const C = compile(docForm(plan), { mode: 'boxes', art: false })
  last = { key, built: builtFrom(plan, C) }
  return last.built
}

const issueOut = (i: Json) => ({ check: i.check, id: i.id, level: i.level, msg: i.msg, ...(i.fix ? { fix: i.fix } : {}), ...(i.ids ? { ids: i.ids.slice(0, 20) } : {}), ...(i.fix_patch ? { fix_patch: i.fix_patch } : {}) })
const issuesOf = (b: Json) => [...b.issues].sort((x: Json, y: Json) => (LEVELS[x.level] ?? 3) - (LEVELS[y.level] ?? 3)).map(issueOut)
const counts = (issues: Json[]) => ({ error: issues.filter((i) => i.level === 'error').length, warn: issues.filter((i) => i.level === 'warn').length, info: issues.filter((i) => i.level === 'info').length })

function view(set: Json): Json {
  const b = built(set), e = entity(set)
  const items = Object.entries<Json>(e.items).map(([id, it]) => {
    const x = b.items.get(id)
    return { id, kind: it.kind, ...(it.label ? { label: it.label } : {}), ...(it.name ? { name: it.name } : {}), group: x?.group, facts: x?.facts ?? '', ...(it.at ? { at: it.at } : {}), h: x?.h, ...(it.pinned ? { pinned: it.pinned } : {}), ...(it.phase_in ? { phase_in: it.phase_in } : {}), ...(it.phase_out ? { phase_out: it.phase_out } : {}) }
  })
  return { name: e.name, version: e.v, site: e.site, items, cameras: Object.keys(e.cameras ?? {}).length, phases: e.phases ? Object.keys(e.phases).length : 0, people: b.people, issues: counts(b.issues) }
}

function measure(set: Json, stage?: string): Json {
  const e = entity(set), b = built(set), states = checkAll(e, b)
  const lines = inOrder(e.requirements).filter((r: Json) => !stage || r.stage === stage).map((r: Json) => {
    const s = states.get(r.id)
    return { ...lineFor(r, s), type: r.type, stage: r.stage, status: s?.status ?? 'unknown', why: s?.why ?? '', ...(s?.ask ? { ask: true } : {}), ...(r.type === 'conflict' ? { settled: !!r.settled } : {}) }
  })
  return { lines, tally: tally(e, states), site: e.site, site_needed: siteFor(e), plan: planHash(e) }
}

/** A proposal against the set, made on a copy by the engine's own pin-checked path. */
function propose(set: Json, proposal: Json): Json {
  const e = entity(set), before = built(set)
  const plan = { ...planOf(e), version: e.v }
  const doc = { name: plan.name, version: e.v, site: plan.site, items: plan.items, ...(plan.cameras ? { cameras: plan.cameras } : {}), ...(plan.phases ? { phases: plan.phases } : {}) }
  const r = applyProposal(doc, proposal)
  const next = { ...set, v: r.plan.version ?? e.v, site: r.plan.site, items: r.plan.items, ...(r.plan.cameras ? { cameras: r.plan.cameras } : {}), ...(r.plan.phases ? { phases: r.plan.phases } : {}) }
  const refused = r.issues.filter((i: Json) => i.level === 'error').map(issueOut)
  let after = null
  if (!r.stale && r.applied > 0) {
    const b = built(next), was = new Set(before.issues.map((i: Json) => `${i.check}|${i.id}|${i.msg}`))
    after = { issues: counts(b.issues), new: issuesOf(b).filter((i: Json) => !was.has(`${i.check}|${i.id}|${i.msg}`)).slice(0, 20) }
  }
  return { r, next, out: { stale: !!r.stale, applied: r.applied, refused, changes: r.changes, after } }
}

function quantitiesOf(set: Json, ids?: string[]): Json {
  const b = built(set)
  return (ids?.length ? b.measure(ids) : b.quantities ?? []).slice(0, 200)
}

const OPS: Record<string, (m: Json) => Json> = {
  version: () => ({ engine: 'set-engine', node: process.version }),
  view: (m) => view(m.set),
  check: (m) => { const b = built(m.set); const all = issuesOf(b); return { counts: counts(all), issues: all.slice(0, ISSUES_MAX), more: Math.max(0, all.length - ISSUES_MAX) } },
  measure: (m) => measure(m.set, m.stage),
  quantities: (m) => quantitiesOf(m.set, m.ids),
  effects: (m) => propose(m.set, m.proposal).out,
  apply: (m) => { const p = propose(m.set, m.proposal); return { ...p.out, set: p.next } },
  diff: (m) => planDiff(planOf(entity(m.before)), planOf(entity(m.after))),
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', (line) => {
  let id: Json = null
  try {
    const m = JSON.parse(line)
    id = m.id ?? null
    const op = OPS[m.op]
    if (!op) throw new Error(`no op ${String(m.op).slice(0, 40)}`)
    process.stdout.write(JSON.stringify({ id, ok: true, value: op(m) }) + '\n')
  } catch (e) {
    process.stdout.write(JSON.stringify({ id, ok: false, error: (e instanceof Error ? `${e.name}: ${e.message}` : String(e)).slice(0, 500) }) + '\n')
  }
})
rl.on('close', () => process.exit(0))
