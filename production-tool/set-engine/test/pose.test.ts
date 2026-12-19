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
