// Skye sees the cast (features/claude-layer.clan item 7): the refs the words name go with their front picture
// (WriteInput context.refs[].asset), at most 14; every other ref goes by name only, as before.
import { describe, expect, it, vi } from 'vitest'
import type { ProductionDocument, WriteInput } from '../contracts/types'
import { makeAjv, SCHEMA } from '../test/schemas'
import { withPictures, writeRefs, WRITE_PICTURES_MAX } from './skye'

vi.mock('../jobs/assets', () => ({ assetRef: async (_relay: unknown, sha: string) => ({ sha256: sha, url: `https://cdn.test/${sha}`, mime: 'image/png' }) }))

const sha = (c: string) => `sha256:${c.repeat(64)}`
const ref = (key: string, variant: string, asset?: string) => ({ id: `ref_${key}_${variant}`, v: 1, field_v: {}, key, variant, role: 'character', ...(asset ? { asset } : {}) })
const doc = (): ProductionDocument => ({
  refs: {
    ref_maya_front: ref('maya', 'front', sha('a')), ref_maya_side: ref('maya', 'side', sha('b')),
    ref_leo_main: ref('leo', 'main', sha('c')), ref_ana_main: ref('ana', 'main'),
  },
  keys: { key_maya: { id: 'key_maya', v: 1, field_v: {}, key: 'maya', role: 'character' } },
} as unknown as ProductionDocument)
const relay = {} as never

describe('the refs the words name carry their front picture to Skye', () => {
  it('a key by its bare name sends its front; a named view its own; an unnamed ref and one with no picture go by name only', async () => {
    const d = doc()
    const refs = await withPictures(d, writeRefs(d), 'MAYA looks up at @maya. @leo_main waves. @ana_main nods.', relay)
    const by = Object.fromEntries(refs.map((r) => [r.name, r.asset?.sha256]))
    expect(by.maya).toBe(sha('a'))
    expect(by.leo_main).toBe(sha('c'))
    expect(by.maya_side).toBeUndefined()
    expect(by.ana_main).toBeUndefined()
    // "@maya" is not "@maya_front": a view goes only when its own name is said.
    expect(by.maya_front).toBeUndefined()
  })

  it('without a relay nothing changes; never more than 14 pictures; the request stays valid', async () => {
    const d = doc()
    expect(await withPictures(d, writeRefs(d), '@maya', undefined)).toEqual(writeRefs(d))
    const many = doc()
    for (let i = 0; i < 20; i++) (many.refs as Record<string, unknown>)[`ref_p${i}_main`] = ref(`p${i}`, 'main', sha('d'))
    const words = Array.from({ length: 20 }, (_, i) => `@p${i}_main`).join(' ')
    const out = await withPictures(many, writeRefs(many), words, relay)
    expect(out.filter((r) => r.asset).length).toBe(WRITE_PICTURES_MAX)
    const ajv = makeAjv()
    const input: WriteInput = { intent: 'draft', mode: 'draft', target: { kind: 'scene', id: 'scene_01K7A000000000000000000001' }, base_hash: sha('e'), lines: [], context: { target_s: 15, neighbours: '', refs: out.slice(0, 64) } } as never
    const ok = ajv.validate(`${SCHEMA('relay-api')}#/$defs/WriteInput`, input)
    expect(ok ? true : ajv.errors).toBe(true)
  })
})
