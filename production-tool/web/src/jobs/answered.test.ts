// One answer settles a doubt for the whole storyboard (#543: the Camera agent asked "a real photo or a toy scene?" again on
// every frame, in new words each time, after the first was answered).
import { describe, expect, it } from 'vitest'
import type { Ask, ProductionDocument } from '../contracts/types'
import { OP_READS } from '../contracts/load'
import { SnapshotStore, updateDoc } from '../doc/store'
import { initialUi, type UiState } from '../doc/ui'
import { shotsOf } from '../model/selectors'
import { MockRelay } from '../relay/mock'
import { addShots, planned, snapshotDoc } from '../test/jobFixtures'
import { makeAjv, SCHEMA } from '../test/schemas'
import { ANSWERED, answeredNote } from './answered'
import { drawFrame, type FrameDeps } from './frames'
import { JobRunner } from './runner'

const LOOK = 'Should this frame be a photo of the real build, or a toy scene?'

async function board() {
  const doc = snapshotDoc()
  await updateDoc(doc, (d) => { addShots(d, [planned('She walks in.'), planned('She crosses the lawn.'), planned('She books a table.')]) }, 'shots')
  const relay = new MockRelay({ renderer: { async render() { return [] } }, persistKey: null })
  const ui = new SnapshotStore<UiState>(initialUi())
  const deps: FrameDeps = { relay, doc, ui, runner: new JobRunner(relay, doc, ui) }
  const ask = (d: ProductionDocument, n: number, patch: { text?: string; answer?: { option_id?: string; text?: string }; kind?: Ask['question']['kind']; at?: string; op?: string } = {}) => {
    const shot = shotsOf(d)[n - 1]
    const q = `q_${n}${Object.keys(d.asks).length}`
    const job = `job_${q}`
    d.jobs[job] = { id: job, v: 1, field_v: {}, op: patch.op ?? 'frame', state: 'completed', purpose: 'frame first', node: { kind: 'shot', id: shot.id }, ask_id: q } as never
    d.asks[q] = { id: q, v: 1, field_v: {}, node: { kind: 'shot', id: shot.id }, job_id: job, crew: 'wren', state: patch.answer ? 'answered' : 'open',
      question: { id: q, kind: patch.kind ?? 'ambiguity', text: patch.text ?? LOOK, options: [{ id: 'photo', label: 'A real photo, @mia_front in it', value: 'photo' }, { id: 'toy', label: 'A toy scene', value: 'toy' }], allow_text: true },
      answers: patch.answer ? [{ ...patch.answer, by: 'human:x', at: patch.at ?? '2026-12-21T10:00:00Z' }] : [] } as never
  }
  return { doc, deps, ui, ask, sb: () => shotsOf(doc.get())[0].storyboard_id }
}

describe('what was answered goes with the next frame (#543)', () => {
  it('the answer to frame 1 is in frame 2\'s request, with only what was chosen', async () => {
    const b = await board()
    const first = await drawFrame(b.deps, 0, 'first')
    expect(b.ui.get().jobs[first].request!.input.context ?? []).toEqual([])
    await updateDoc(b.doc, (d) => b.ask(d, 1, { answer: { option_id: 'photo' } }), 'ask')
    const second = await drawFrame(b.deps, 1, 'next', { text: 'Wider.', loose: true })
    const request = b.ui.get().jobs[second].request!
    const note = request.input.context!.find((c) => c.title === ANSWERED)!
    expect(note.kind).toBe('note')
    expect(note.text).toContain(`Shot 1: asked "${LOOK}", the person answered "A real photo, mia (front) in it".`)
    // Not the answer that was turned down, and no @name the relay would look for among the frame's pictures.
    expect(note.text).not.toMatch(/"A toy scene"|@/)
    // The person's own words for this frame stay theirs, and are what a later update keeps.
    expect(request.input.text).toBe('Wider.')
    const valid = makeAjv().compile({ $ref: SCHEMA('relay-api') + '#/$defs/JobRequest' })
    expect(valid(request), JSON.stringify(valid.errors)).toBe(true)
  })

  it('counts answers in words, the newest first; not open questions, a recast, or another step\'s', async () => {
    const b = await board()
    await updateDoc(b.doc, (d) => {
      b.ask(d, 2)
      b.ask(d, 1, { kind: 'recast', answer: { option_id: 'photo' } })
      b.ask(d, 1, { op: 'region_edit', answer: { option_id: 'photo' } })
    }, 'asks')
    expect(answeredNote(b.doc.get(), b.sb())).toBeUndefined()
    await updateDoc(b.doc, (d) => {
      b.ask(d, 1, { answer: { text: 'Late afternoon.' }, text: 'What time is it?', at: '2026-12-21T09:00:00Z' })
      for (let i = 0; i < 5; i++) b.ask(d, 3, { answer: { text: `Answer ${i} ${'long '.repeat(80)}` }, text: 'long '.repeat(80), at: `2026-12-21T1${i}:00:00Z` })
    }, 'asks')
    const note = answeredNote(b.doc.get(), b.sb())!
    expect(note.text.indexOf('Answer 4')).toBeLessThan(note.text.indexOf('Answer 3'))
    expect(note.text).not.toContain('Late afternoon') // the oldest goes first
    // It leaves room for the brand's look and the linked notes, and the frame does read notes.
    expect(note.text.length).toBeLessThan(OP_READS.frame!.context.chars * 0.6)
    expect(OP_READS.frame!.context.kinds).toContain('note')
    expect(answeredNote(b.doc.get(), 'sb_other')).toBeUndefined()
  })
})
