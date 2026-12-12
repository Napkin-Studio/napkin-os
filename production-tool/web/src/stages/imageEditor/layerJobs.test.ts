// Split into layers as a job (features/delayering.clan, phase 2d): the free read is sent as soon as the split lands; its
// names are ingested, or the split's own when the read fails; the split's input; the logo and a reference from a layer.
import { describe, expect, it } from 'vitest'
import job from '../../../../contracts/examples/job.delayer.json'
import probeB from '../../../../contracts/examples/delayer-result.probe-b.json'
import type { DelayerResult } from '../../layers/types'
import { MAYA, modelStore, SHA } from '../../test/model'
import { systemUpdate } from '../../doc/store'
import type { Edit } from './edits'
import { clampLayers, ingestFor, landLayers, readInput, splitInput, splitMove } from './layerJobs'
import { addRefIn, logoFromLayerIn } from './layerRefs'

const row: Extract<Edit, { kind: 'split' }> = { id: 's1', kind: 'split', jobId: 'job_1', max: 12 }
const split = probeB as DelayerResult
const read = job.layers as DelayerResult

describe('the split, then its read', () => {
  it('waits for the split; a split that did not work says so', () => {
    expect(splitMove(row, { state: 'running' })).toEqual({ kind: 'wait' })
    expect(splitMove(row, { state: 'failed' })).toEqual({ kind: 'failed' })
    expect(splitMove(row, { state: 'cancelled' })).toEqual({ kind: 'failed' })
  })
  it('sends the read as soon as the split landed, then ingests what it named', () => {
    expect(splitMove(row, { state: 'completed', layers: split })).toEqual({ kind: 'read' })
    const reading = { ...row, readJob: 'job_2' }
    expect(splitMove(reading, { state: 'completed', layers: split }, { state: 'running' })).toEqual({ kind: 'wait' })
    expect(splitMove(reading, { state: 'completed', layers: split }, { state: 'completed', layers: read })).toEqual({ kind: 'ingest', result: read })
  })
  it('a read that fails (or names nothing) leaves the split\'s own names', () => {
    const reading = { ...row, readJob: 'job_2' }
    expect(splitMove(reading, { state: 'completed', layers: split }, { state: 'failed' })).toEqual({ kind: 'ingest', result: split })
    expect(splitMove(reading, { state: 'completed', layers: split }, { state: 'completed', layers: split })).toEqual({ kind: 'ingest', result: split })
    const ingested = ingestFor(split, { kind: 'frame', id: 'frame_1' }, 'job_1')
    expect(Object.values(ingested.maps.stack_layers).map((l) => l.name)).toContain('Kestrel oat milk carton')
    expect(splitMove({ ...reading, ...ingested }, { state: 'completed', layers: split })).toEqual({ kind: 'wait' })
  })
  it('the inputs: the picture, the words only when given, the cap kept to 2-24', () => {
    expect(splitInput('sha256:x', '  ', 30)).toEqual({ step: 'split', image: 'sha256:x', max_layers: 24 })
    expect(splitInput('sha256:x', 'the bottle', 1)).toEqual({ step: 'split', image: 'sha256:x', words: 'the bottle', max_layers: 2 })
    expect(clampLayers(12.4)).toBe(12)
    expect(readInput('job_1')).toEqual({ step: 'read', split_job: 'job_1' })
  })
  it('a delayer job\'s layers are kept in this browser for the editor', () => {
    const jobs: Record<string, unknown> = { job_1: { request: { op: 'delayer' } } }
    landLayers({ update: (fn) => fn({ jobs } as never) }, { jobId: 'job_1', layers: split })
    expect(jobs.job_1).toMatchObject({ request: { op: 'delayer' }, layers: split })
  })
})

describe('a layer as a reference', () => {
  it('Use as logo: a new @logo_main with the layer\'s pixels, or the logo ref takes them (the old marked); no Brand Clan', async () => {
    const s = modelStore()
    await s.create(MAYA, 'Logo')
    await systemUpdate(s, (d) => {
      const made = logoFromLayerIn(d, SHA('a'))
      expect(made).toMatchObject({ key: 'logo', variant: 'main', role: 'logo', asset: SHA('a') })
      const again = logoFromLayerIn(d, SHA('b'))
      expect(again.id).toBe(made.id)
      expect(again.asset).toBe(SHA('b'))
      expect(Object.keys(d.brand_clans ?? {})).toHaveLength(0)
      const ref = addRefIn(d, { key: 'carton', variant: 'main', role: 'product', asset: SHA('c') })
      expect(ref).toMatchObject({ key: 'carton', role: 'product', asset: SHA('c') })
      expect(() => addRefIn(d, { key: '9x', variant: 'main', role: 'product', asset: SHA('c') })).toThrow(/letters or digits/)
    })
  })
})
