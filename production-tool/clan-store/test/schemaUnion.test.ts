// A document touched by another build (UAT 2026-12-06): fields this build does not know must not make every write fail,
// and must not stop the document moving to this build's schema (src/schemaUnion.ts, store.ts open and patch).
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
