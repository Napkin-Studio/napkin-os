// Layer stacks in the document (features/delayering.clan): Clean up keeps every picture a stack reads, and deleting a frame
// takes its stack and layers with it, unless the Art Director's master or a relaid size still reads that stack.
import { describe, expect, it } from 'vitest'
import type { ProductionDocument } from '../contracts/types'
import { ingestSplit } from '../layers/model'
import { addFrame, addShots, id, MAYA, SHA } from '../test/model'
import { makeAjv, loadJson, SCHEMA } from '../test/schemas'
import type { DelayerResult } from '../layers/types'
import { roots, unused } from './gc'
import { removeFrame, removeShot, restore } from './remove'
import { emptyDocument } from './store'

const validate = makeAjv().getSchema(SCHEMA('document'))!
const SPLIT = loadJson<DelayerResult>('examples/delayer-result.probe-b.json')

/** A shot with two frame versions; v2 is split into layers (the probe's split). */
function layered() {
  const d: ProductionDocument = emptyDocument(MAYA, 'Rain')
  const [s] = addShots(d, 1)
  const f1 = addFrame(d, s, SHA('a'), { pick: true })
  const f2 = addFrame(d, s, SHA('b'), { pick: true, parent: f1 })
  const maps = ingestSplit(SPLIT, { of: { kind: 'frame', id: f2.id }, jobId: id('job'), provider: 'runway' })
  d.layer_stacks = maps.layer_stacks
  d.stack_layers = maps.stack_layers
  const stackId = Object.keys(maps.layer_stacks)[0]!
  f2.stack_id = stackId
  for (const sha of [SPLIT.source, ...SPLIT.layers.map((l) => l.asset), SHA('9')]) d.assets[sha] = { sha256: sha, kind: 'image', mime: 'image/png', origin: 'extracted', locations: [] }
  return { d, s, f1, f2, stackId }
}

describe('Clean up keeps what a layer stack reads', () => {
  it('the source, the composite, every layer, its variants and a relaid size\'s background are roots', () => {
    const { d, stackId } = layered()
    d.layer_stacks![stackId]!.composite = SHA('c')
    const first = Object.values(d.stack_layers!)[1]!
    first.variants = [{ asset: SHA('v') }]
    const keep = roots(d, [])
    for (const sha of [SPLIT.source, SHA('c'), SHA('v'), ...SPLIT.layers.map((l) => l.asset)]) expect(keep.has(sha), sha).toBe(true)
    expect(unused(d, [])).toContain(SHA('9'))
    expect(unused(d, [])).not.toContain(SPLIT.layers[0]!.asset)
  })
})

describe('deleting a frame takes its layers', () => {
  it('its stack and every layer of it go; Undo (restore) brings them back; the document stays valid', () => {
    const { d, f2, stackId } = layered()
    expect(validate(d), JSON.stringify(validate.errors)).toBe(true)
    const before = structuredClone(d)
    const r = removeFrame(d, f2.id)
    expect(d.layer_stacks).toEqual({})
    expect(d.stack_layers).toEqual({})
    expect(r.removed.filter((m) => m.map === 'stack_layers')).toHaveLength(SPLIT.layers.length)
    expect(r.removed.some((m) => m.map === 'layer_stacks' && m.value.id === stackId)).toBe(true)
    expect(validate(d), JSON.stringify(validate.errors)).toBe(true)
    restore(d, r)
    expect(d.layer_stacks).toEqual(before.layer_stacks)
    expect(d.stack_layers).toEqual(before.stack_layers)
  })

  it('a frame without layers takes nothing else', () => {
    const { d, f1, stackId } = layered()
    removeFrame(d, f1.id)
    expect(Object.keys(d.layer_stacks!)).toEqual([stackId])
    expect(Object.keys(d.stack_layers!)).toHaveLength(SPLIT.layers.length)
  })

  it('deleting the shot takes its frames\' layers too', () => {
    const { d, s } = layered()
    removeShot(d, s.id)
    expect(d.layer_stacks).toEqual({})
    expect(d.stack_layers).toEqual({})
  })

  it('a stack the Art Director\'s master or a relaid size reads stays', () => {
    for (const owner of ['master', 'size'] as const) {
      const { d, f2, stackId } = layered()
      const set = { id: id('fset'), v: 1, field_v: {}, master: { kind: 'frame' as const, id: f2.id, ...(owner === 'master' ? { stack_id: stackId } : {}) },
        pack: { pack_id: 'social', pack_version: '1' } }
      d.format_sets[set.id] = set
      if (owner === 'size') {
        const size = { id: id('size'), v: 1, field_v: {}, set_id: set.id, rank: 'a0', format: { pack_id: 'social', pack_version: '1', format_id: 'square' },
          aspect: { w: 1, h: 1 }, delivery: { width: 1080, height: 1080 }, method: 'relayout' as const, media: 'image' as const,
          placed: { stack_id: stackId, layers: {} } }
        d.sizes[size.id] = size
      }
      removeFrame(d, f2.id)
      expect(Object.keys(d.layer_stacks!), owner).toEqual([stackId])
      expect(Object.keys(d.stack_layers!), owner).toHaveLength(SPLIT.layers.length)
    }
  })
})
