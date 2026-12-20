// The layer base (features/delayering.clan, phase 1): the contract's examples, the compositor held to the same
// vectors as the relay's layercompose.py, the model's ranks, transforms, ingest and copy, and the layers zip.
import { strFromU8, unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { loadJson, makeAjv, SCHEMA } from '../test/schemas'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { CONTRACTS } from '../test/schemas'
import { compose, composedFrom, drawPlan, q, type DrawStep } from './compose'
import { layersZip } from './export'
import { copyStack, frontFirst, ingestSplit, layerCount, layersOf, moveBy, moveTo, normaliseAngle, onPicture, rankAt, scaleAbout } from './model'
import type { DelayerResult, LayerMaps, Placement, StackLayer } from './types'

const ajv = makeAjv()
const check = (ref: string, data: unknown) => {
  const v = ajv.getSchema(ref)
  if (!v) throw new Error(`no schema ${ref}`)
  return v(data) ? [] : (v.errors ?? []).map((e) => `${e.instancePath} ${e.message}`)
}

// The same pairs as contracts/check.py's CASES for the layer stack.
const CASES: [RegExp, string][] = [
  [/^layer-stack\..*\.json$/, SCHEMA('layer-stack')],
  [/^layer-placement\..*\.json$/, `${SCHEMA('layer-stack')}#/$defs/placement`],
  [/^delayer-input\..*\.json$/, `${SCHEMA('layer-stack')}#/$defs/delayerInput`],
  [/^delayer-result\..*\.json$/, `${SCHEMA('layer-stack')}#/$defs/delayerResult`],
]

describe('the layer stack contract', () => {
  const files = readdirSync(join(CONTRACTS, 'examples')).filter((f) => f.endsWith('.json'))
  for (const [re, ref] of CASES) {
    const matched = files.filter((f) => re.test(f))
    it(`${re} has examples`, () => expect(matched.length).toBeGreaterThan(0))
    for (const f of matched) it(`${f} validates`, () => expect(check(ref, loadJson(`examples/${f}`))).toEqual([]))
  }
  // The schema-level invalid cases (check.py's layer_stack_rules refuses missing-stack too).
  const refused: [string, string][] = [
    ['layer-stack.bad-rank', SCHEMA('layer-stack')], ['layer-stack.zero-box', SCHEMA('layer-stack')],
    ['layer-stack.text-unconfirmed-missing', SCHEMA('layer-stack')], ['layer-placement.no-by', `${SCHEMA('layer-stack')}#/$defs/placement`],
    ['delayer-input.too-many-layers', `${SCHEMA('layer-stack')}#/$defs/delayerInput`],
    ['delayer-input.read-without-split', `${SCHEMA('layer-stack')}#/$defs/delayerInput`],
  ]
  for (const [name, ref] of refused) {
    it(`invalid/${name} is refused`, () => expect(check(ref, loadJson(`examples/invalid/${name}.json`)).length).toBeGreaterThan(0))
  }
})

interface Vector { name: string; stack: { w: number; h: number }; layers: StackLayer[]; out: { w: number; h: number }; placement?: Placement; size?: { w: number; h: number }; steps: DrawStep[]; composedFrom: string }
const VECTORS = loadJson<{ cases: Vector[] }>('examples/layer-compose.json').cases

describe('the compositor agrees with the relay (examples/layer-compose.json)', () => {
  for (const c of VECTORS) {
    it(c.name, () => {
      expect(drawPlan(c.stack, c.layers, c.out, c.placement, c.size)).toEqual(c.steps)
      expect(composedFrom(c.layers)).toBe(c.composedFrom)
    })
  }
  it('rounds half up, as the relay does', () => {
    expect([q(0.0005), q(2.4445), q(-0.0005), q(1 / 3)]).toEqual([0.001, 2.445, 0, 0.333])
  })
  it('draws each step about its centre, faded and rotated, and counts what is not loaded', () => {
    const calls: string[] = []
    const ctx = new Proxy({}, {
      get: (_t, k: string) => (k === 'imageSmoothingEnabled' || k === 'imageSmoothingQuality' || k === 'globalAlpha' ? undefined
        : (...a: unknown[]) => { calls.push(`${k}(${a.filter((x) => typeof x !== 'object').join(',')})`) }),
      set: (_t, k: string, v) => { calls.push(`${k}=${v}`); return true },
    }) as unknown as CanvasRenderingContext2D
    const steps: DrawStep[] = [
      { asset: 'a', x: 10, y: 20, w: 100, h: 50, rotation: 90, opacity: 0.5 },
      { asset: 'gone', x: 0, y: 0, w: 1, h: 1, rotation: 0, opacity: 1 },
    ]
    const missing = compose(ctx, steps, { w: 200, h: 100 }, (sha) => (sha === 'a' ? ({} as CanvasImageSource) : undefined))
    expect(missing).toBe(1)
    expect(calls).toContain('globalAlpha=0.5')
    expect(calls).toContain('translate(60,45)')
    expect(calls).toContain(`rotate(${Math.PI / 2})`)
    expect(calls).toContain('drawImage(-50,-25,100,50)')
  })
})

const RESULT = loadJson<DelayerResult>('examples/delayer-result.probe-b.json')
let n = 0
const ids = (prefix: string) => `${prefix}_01JF8Z6Q${String(++n).padStart(18, '0')}`

describe('a split as entities', () => {
  const maps = ingestSplit(RESULT, { of: { kind: 'frame', id: 'frame_01JF8Z6Q000000000000000FRM' }, jobId: 'job_01JF8Z6Q0000000000000000SP', provider: 'runway', now: '2026-12-06T17:30:00Z', newId: ids })
  const stackId = Object.keys(maps.layer_stacks)[0]
  const layers = layersOf(maps, stackId)

  it('makes one stack and one layer per split layer, bottom first, valid against the contract', () => {
    expect(layers.map((l) => l.name)).toEqual(RESULT.layers.map((l) => l.name))
    expect(layers[0]).toMatchObject({ kind: 'background', guessed: true, locked: true })
    expect(layers.slice(1).every((l) => !l.locked && l.visible && l.rotation === 0 && l.opacity === 1)).toBe(true)
    expect(check(SCHEMA('layer-stack'), maps)).toEqual([])
    expect(maps.layer_stacks[stackId]).toMatchObject({ w: 1080, h: 1350, source: RESULT.source, model: 'seedream5.5_layers' })
  })
  it('keeps the words a name quoted, unconfirmed', () => {
    const head = layers.find((l) => l.name === 'Headline and subhead')
    expect(head?.text).toEqual({ words: 'Oat milk that tastes of oats.\nGrown and milled in Cork.', read_by: 'model', confirmed: false, as_type: false })
  })
  it('takes the read step\'s names, kinds and words where the Producer ran', () => {
    const read = ingestSplit({ ...RESULT, read: [{ z: 1, name: 'Oat milk carton', kind: 'product' }, { z: 5, name: 'Legal line', kind: 'text', words: 'Kestrel Oat Ltd.' }], read_by: 'claude' }, { of: { kind: 'picture', id: 'node_01JF8Z6Q00000000000000000N' }, newId: ids })
    const ls = layersOf(read, Object.keys(read.layer_stacks)[0])
    expect(ls[1].name).toBe('Oat milk carton')
    expect(ls[5]).toMatchObject({ name: 'Legal line', text: { words: 'Kestrel Oat Ltd.', read_by: 'claude', confirmed: false } })
  })
  it('lists front first for the panel and moves a layer with one rank', () => {
    expect(frontFirst(layers).map((l) => l.id)).toEqual([...layers].reverse().map((l) => l.id))
    const top = layers[layers.length - 1]
    const mv = moveTo(layers, top.id, 1)!
    expect(mv.id).toBe(top.id)
    const after = layersOf({ stack_layers: { ...maps.stack_layers, [top.id]: { ...top, rank: mv.rank } } }, stackId)
    expect(after[1].id).toBe(top.id)
    expect(after[0].kind).toBe('background')
    expect(moveTo(layers, top.id, layers.length - 1)).toBeNull()
    expect(rankAt(layers, 0) < layers[0].rank).toBe(true)
    expect(rankAt(layers, layers.length) > layers[layers.length - 1].rank).toBe(true)
  })
  it('copies the stack on Apply, with changes, leaving the old one as it was', () => {
    const product = layers.find((l) => l.kind === 'product')!
    const next = copyStack(maps, stackId, { kind: 'frame', id: 'frame_01JF8Z6Q000000000000000FR2' }, { [product.id]: { box: moveBy(product.box, 10, -5), visible: false } }, ids)
    const nid = Object.keys(next.layer_stacks)[0]
    const copied = layersOf(next, nid)
    expect(copied).toHaveLength(layers.length)
    expect(copied.every((l, i) => l.from === layers[i].id && l.asset === layers[i].asset && l.stack_id === nid)).toBe(true)
    const moved = copied.find((l) => l.from === product.id)!
    expect(moved.visible).toBe(false)
    expect(moved.box.x).toBeCloseTo(product.box.x + 10)
    expect(maps.stack_layers[product.id].visible).toBe(true)
    expect(next.layer_stacks[nid].composite).toBeUndefined()
    expect(layerCount(next, nid)).toBe(layers.length)
    expect(check(SCHEMA('layer-stack'), { layer_stacks: { ...maps.layer_stacks, ...next.layer_stacks }, stack_layers: { ...maps.stack_layers, ...next.stack_layers } })).toEqual([])
  })
})

describe('transforms', () => {
  it('scales about the centre or a corner, keeping the ratio unless told otherwise', () => {
    expect(scaleAbout({ x: 0, y: 0, w: 100, h: 50 }, 2)).toEqual({ x: -50, y: -25, w: 200, h: 100 })
    expect(scaleAbout({ x: 10, y: 10, w: 100, h: 50 }, 0.5, 0.5, { x: 10, y: 10 })).toEqual({ x: 10, y: 10, w: 50, h: 25 })
    expect(scaleAbout({ x: 0, y: 0, w: 100, h: 50 }, 2, 1).h).toBe(50)
  })
  it('keeps angles in -180..180 and snaps to 15 degrees', () => {
    expect([normaliseAngle(190), normaliseAngle(-190), normaliseAngle(44, true), normaliseAngle(360)]).toEqual([-170, 170, 45, 0])
  })
  it('knows a layer moved wholly off the picture', () => {
    expect(onPicture({ x: -20, y: 40, w: 288, h: 80 }, 1080, 1350)).toBe(true)
    expect(onPicture({ x: 1080, y: 0, w: 10, h: 10 }, 1080, 1350)).toBe(false)
  })
})

describe('download layers', () => {
  it('zips each layer bottom first with stack.json and the composite, and names what is missing', async () => {
    const maps: LayerMaps = loadJson('examples/layer-stack.master.json')
    const stackId = Object.keys(maps.layer_stacks)[0]
    const bytes = new Map<string, Uint8Array>()
    for (const l of Object.values(maps.stack_layers)) bytes.set(l.asset, new Uint8Array([1, 2, 3]))
    const lost = Object.values(maps.stack_layers).find((l) => l.kind === 'logo')!.asset
    bytes.delete(lost)
    const { zip, name, missing } = await layersZip(maps, stackId, async (sha) => bytes.get(sha) ?? null, 'Kestrel Oat 4:5')
    expect(name).toBe('kestrel-oat-4-5-layers.zip')
    expect(missing).toEqual([lost, maps.layer_stacks[stackId].composite])
    const files = unzipSync(zip)
    expect(Object.keys(files).sort()).toEqual(['layers/00-background.png', 'layers/01-kestrel-oat-milk-carton.png', 'layers/02-headline-and-subhead.png',
      'layers/04-dark-green-rounded-button-with-white.png', 'layers/05-small-print-at-the-bottom.png', 'stack.json'])
    const manifest = JSON.parse(strFromU8(files['stack.json']))
    expect(manifest).toMatchObject({ w: 1080, h: 1350, order: 'bottom first', composite: null })
    expect(manifest.layers[3]).toMatchObject({ file: null, kind: 'logo' })
    expect(manifest.layers[2]).toMatchObject({ words_confirmed: true, kind: 'text' })
  })
})
