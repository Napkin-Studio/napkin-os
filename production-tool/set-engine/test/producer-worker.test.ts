// The Producer's Set worker (features/producer-run-host.clan): bundled by scripts/producer-worker.mjs into one Node file
// and run as a process, with no DOM, over the contract's example festival. What a run's tools and gates are told comes
// from this process, so it must start under plain Node and give the engine's own answers.
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import type { Json } from '../src/types'

const HERE = new URL('.', import.meta.url).pathname
const festival = JSON.parse(readFileSync(join(HERE, '..', '..', 'contracts', 'examples', 'set-plan.festival-v2.json'), 'utf8'))
const set = { name: festival.name, v: 0, site: festival.site, items: festival.items, requirements: { r_bar: { rank: 'a0', what: 'Bar', type: 'need', stage: 'structures', basis: 'stated' } } }

let dir = '', bundle = ''
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'producer-worker-'))
  bundle = execFileSync(process.execPath, [join(HERE, '..', 'scripts', 'producer-worker.mjs'), join(dir, 'worker.mjs')], { encoding: 'utf8' }).trim()
}, 120_000)
afterAll(() => rmSync(dir, { recursive: true, force: true }))

/** Each request a line in, each answer a line out. */
function ask(...requests: Json[]): Json[] {
  const r = spawnSync(process.execPath, [bundle], { input: requests.map((q, i) => JSON.stringify({ id: i, ...q })).join('\n') + '\n', encoding: 'utf8', timeout: 60_000 })
  expect(r.status).toBe(0)
  return r.stdout.trim().split('\n').map((l) => JSON.parse(l))
}

describe('the Producer worker', () => {
  test('starts under Node with no DOM and leaves the document store out', () => {
    const text = readFileSync(bundle, 'utf8')
    expect(text).not.toMatch(/indexedDB|@tiptap|napkin_wasm/)
    const [v] = ask({ op: 'version' })
    expect(v.ok).toBe(true)
    expect(v.value.engine).toBe('set-engine')
  })

  test('gives the engine\'s view, checks and needs', () => {
    const [view, check, measure] = ask({ op: 'view', set }, { op: 'check', set }, { op: 'measure', set })
    expect(view.value.items.find((i: Json) => i.id === 'main').pinned).toBe(true)
    expect(check.value.counts.error).toBe(0)
    expect(measure.value.lines[0]).toMatchObject({ id: 'r_bar', status: expect.any(String) })
  })

  test('refuses a pinned item moved, and makes a change on a copy', () => {
    const [moved, fine] = ask({ op: 'effects', set, proposal: { base_version: 0, set: { main: { at: [4, -90] } } } },
      { op: 'apply', set, proposal: { base_version: 0, set: { bar: { at: [60, 82] } } } })
    expect(moved.value.applied).toBe(0)
    expect(moved.value.refused[0].check).toBe('pinned_moved')
    expect(fine.value.applied).toBe(1)
    expect(fine.value.set.items.bar.at).toEqual([60, 82])
    expect(fine.value.set.v).toBe(1)
  })

  test('says the changes from one set to another as one proposal', () => {
    const after = { ...set, v: 1, items: { ...set.items, bar: { ...set.items.bar, at: [60, 82] } } }
    const [d] = ask({ op: 'diff', before: set, after })
    expect(d.value).toEqual({ base_version: 0, set: { bar: { at: [60, 82] } } })
  })

  test('answers a bad request with an error, and goes on', () => {
    const [bad, good] = ask({ op: 'nothing' }, { op: 'version' })
    expect(bad.ok).toBe(false)
    expect(good.ok).toBe(true)
  })
})
