// The preview pose (render/batch.ts poseBatches, for the room's Orbit drag; features/set-engine.clan): parts are
// moved or hidden by their item's sid with no rebuild, a pose never accumulates, and null puts the built matrices back.
import * as THREE from 'three'
import { expect, test } from 'vitest'
import { build, makeMaterials, poseBatches } from '../src/render/batch'
import { compile } from '../src/plan/compile'
import golden from './golden/festival.json'

const festival = (golden as unknown as Record<string, { plan: unknown }>).v2!.plan

const where = (mesh: THREE.InstancedMesh, i: number) => { const m = new THREE.Matrix4(); mesh.getMatrixAt(i, m); return new THREE.Vector3().setFromMatrixPosition(m) }

test('a pose moves one item’s instances only, never accumulates, and comes back', () => {
  const C = compile(structuredClone(festival), { mode: 'boxes', art: false })
  const B = build(C.parts, makeMaterials(null))
  const sid = [...C.items.values()].find((r) => r.solids?.length && !r.group)!.id
  const all = B.batches.flatMap((mesh) => (mesh.userData.sids as (string | null)[]).map((s, i) => ({ mesh, i, s, p: where(mesh, i) })))
  const mine = all.filter((x) => x.s === sid), others = all.filter((x) => x.s !== sid)
  expect(mine.length).toBeGreaterThan(0)

  const by = new Map([[sid, new THREE.Matrix4().makeTranslation(3, 0, -2)]])
  expect(poseBatches(B.batches, by)).toBe(mine.length)
  poseBatches(B.batches, by)   // the same pose twice is the same pose
  for (const x of mine) expect(where(x.mesh, x.i).distanceTo(x.p.clone().add(new THREE.Vector3(3, 0, -2)))).toBeLessThan(1e-4)
  for (const x of others.slice(0, 200)) expect(where(x.mesh, x.i).distanceTo(x.p)).toBeLessThan(1e-6)

  poseBatches(B.batches, new Map([[sid, null]]))   // hidden: scaled to nothing
  const m = new THREE.Matrix4(); mine[0]!.mesh.getMatrixAt(mine[0]!.i, m)
  expect(m.determinant()).toBe(0)

  poseBatches(B.batches, null)
  for (const x of mine) expect(where(x.mesh, x.i).distanceTo(x.p)).toBeLessThan(1e-6)
  for (const mesh of B.batches) expect(mesh.userData.base).toBeUndefined()
})

test('a tent’s roof is hidden alone by its tagged key, and comes back (issue #558)', () => {
  const C = compile({ site: { w: 60, d: 40 }, items: [{ id: 'hall', kind: 'tent', at: [0, 0], w: 20, d: 10, h: 5 }, { id: 'bar', kind: 'stall', at: [15, 12] }] }, { art: false })
  const B = build(C.parts, makeMaterials(null))
  const all = B.batches.flatMap((mesh) => (mesh.userData.sids as (string | null)[]).map((s, i) => ({ mesh, i, s, tag: (mesh.userData.tags as (string | null)[] | undefined)?.[i] ?? null })))
  const det = (x: { mesh: THREE.InstancedMesh; i: number }) => { const m = new THREE.Matrix4(); x.mesh.getMatrixAt(x.i, m); return m.determinant() }
  const roof = all.filter((x) => x.s === 'hall' && x.tag === 'roof'), walls = all.filter((x) => x.s === 'hall' && x.tag !== 'roof')
  expect(roof.length).toBe(1)
  expect(walls.length).toBeGreaterThan(0)
  expect(all.filter((x) => x.s === 'bar' && x.tag).length).toBe(0)
  expect(poseBatches(B.batches, new Map([['hall#roof', null]]))).toBe(1)
  expect(det(roof[0]!)).toBe(0)
  for (const w of walls) expect(det(w)).not.toBe(0)
  poseBatches(B.batches, null)
  expect(det(roof[0]!)).not.toBe(0)
})
