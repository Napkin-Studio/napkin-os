// A document touched by another build (UAT 2026-12-06): fields this build does not know must not make every write fail,
// and must not stop the document moving to this build's schema (src/schemaUnion.ts, store.ts open and patch).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import Ajv2020 from 'ajv/dist/2020.js'
import addFormats from 'ajv-formats'
import { describe, expect, it } from 'vitest'
import { allowing, newProblems, unexpectedNames } from '../src/schemaUnion'
import { APP_SCHEMA } from '../src/app-template.gen'

describe('the unknown field names of a refusal', () => {
  it('are read from the host and from ajv wording, once each', () => {
    expect(unexpectedNames(new Error("agent output rejected: Additional properties are not allowed ('poster' was unexpected); Additional properties are not allowed ('poster' was unexpected); Additional properties are not allowed ('poster_of' was unexpected)"))).toEqual(['poster', 'poster_of'])
    expect(unexpectedNames('/assets/x must NOT have additional properties (poster)')).toEqual(['poster'])
    expect(unexpectedNames('something else went wrong')).toEqual([])
  })
})

describe('a schema allowing names', () => {
  const schema = { type: 'object', additionalProperties: false, properties: { a: { type: 'string' } },
    $defs: { size: { type: 'object', additionalProperties: false, properties: { plan: { type: 'object' } } }, open: { type: 'object' } } }
  it('adds each name, any value, to every closed object and nothing else', () => {
    const out = allowing(schema, ['poster'])
    expect(out.properties).toMatchObject({ a: { type: 'string' }, poster: {} })
    expect(out.$defs.size.properties).toMatchObject({ plan: { type: 'object' }, poster: {} })
    expect((out.$defs.open as Record<string, unknown>).properties).toBeUndefined()
    expect(schema.properties).not.toHaveProperty('poster') // the original is untouched
  })
  it('keeps a name a closed object already defines', () => {
    expect(allowing(schema, ['plan']).$defs.size.properties.plan).toEqual({ type: 'object' })
  })
  it('works on the app schema itself and keeps this build\'s new size fields', () => {
    const out = allowing(APP_SCHEMA, ['poster', 'poster_of']) as unknown as { $defs: Record<string, { properties?: Record<string, unknown> }> }
    const size = out.$defs.size!.properties!
    expect(size).toHaveProperty('plan')
    expect(size).toHaveProperty('poster')
  })
})

describe('the problems a write brings', () => {
  it('are only the ones the document did not already have', () => {
    const before = ['/assets/a must NOT have additional properties (poster)']
    expect(newProblems([...before], before)).toEqual([])
    expect(newProblems([...before, '/sizes/s1 must NOT have additional properties (bogus)'], before)).toEqual(['/sizes/s1 must NOT have additional properties (bogus)'])
  })
})

// Delayering (features/delayering.clan): a document this build wrote with layers must stay writable in a build that has
// not got them (an older deploy, or a branch cut before them), and must still move to that build's schema when it opens.
describe('a document with layer stacks, under a schema without them', () => {
  // The older build's app schema: no layer maps, no stack pointers, no Size.placed, and none of their $defs.
  const stripped = (() => {
    const s = structuredClone(APP_SCHEMA) as unknown as { properties: Record<string, unknown>; $defs: Record<string, { properties?: Record<string, unknown> }> }
    delete s.properties.layer_stacks
    delete s.properties.stack_layers
    delete s.$defs.frame!.properties!.stack_id
    delete (s.$defs.format_set!.properties!.master as { properties: Record<string, unknown> }).properties.stack_id
    delete s.$defs.size!.properties!.placed
    // phase 2c: a size's method override and its plan's relayout
    delete s.$defs.size!.properties!.method_by
    delete (s.$defs.size!.properties!.plan as { properties: Record<string, unknown> }).properties.relayout
    for (const k of Object.keys(s.$defs)) if (k.startsWith('layer-stack.')) delete s.$defs[k]
    return s
  })()
  const example = JSON.parse(readFileSync(join(__dirname, '..', '..', 'contracts', 'examples', 'document.layers.json'), 'utf8'))
  const ajv = () => {
    const Ajv = ((Ajv2020 as unknown as { default?: typeof Ajv2020 }).default ?? Ajv2020)
    const formats = ((addFormats as unknown as { default?: typeof addFormats }).default ?? addFormats)
    const a = new Ajv({ allErrors: true, strict: false })
    formats(a)
    return a
  }
  const lines = (v: { errors?: { instancePath: string; message?: string; params?: { additionalProperty?: string } }[] | null }) =>
    (v.errors ?? []).map((e) => `${e.instancePath} ${e.message}${e.params?.additionalProperty ? ` (${e.params.additionalProperty})` : ''}`)

  it('the stripped schema is the older build\'s: it refuses the layer fields, and nothing else', () => {
    expect(JSON.stringify(stripped)).not.toContain('layer_stacks')
    const v = ajv().compile(stripped)
    expect(v(example)).toBe(false)
    expect(unexpectedNames(lines(v).join('; ')).sort()).toEqual(['layer_stacks', 'method_by', 'placed', 'relayout', 'stack_id', 'stack_layers'])
  })

  it('opens: it moves to that schema with exactly the layer names allowed, and is valid there', () => {
    const v0 = ajv().compile(stripped)
    v0(example)
    const names = unexpectedNames(lines(v0).join('; '))
    const v = ajv().compile(allowing(stripped, names))
    expect(v(example), lines(v).join('\n')).toBe(true)
  })

  it('accepts a write: a change elsewhere brings no new problem, and a write to a layer is not refused either', () => {
    const v = ajv().compile(stripped)
    v(example)
    const before = lines(v)
    const next = structuredClone(example)
    const sizeId = Object.keys(next.sizes)[0]!
    next.sizes[sizeId].status = 'ready'
    const layerId = Object.keys(next.stack_layers)[0]!
    next.stack_layers[layerId].visible = false
    v(next)
    expect(newProblems(lines(v), before)).toEqual([])
    // and under this build's own schema both are plainly valid
    const own = ajv().compile(APP_SCHEMA)
    expect(own(example), lines(own).join('\n')).toBe(true)
    expect(own(next), lines(own).join('\n')).toBe(true)
  })
})
