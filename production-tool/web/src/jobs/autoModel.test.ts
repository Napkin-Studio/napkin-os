// Auto (features/claude-layer.clan item 13): with no pick, a job on an Auto op asks the relay to let Dex pick its model
// (JobRequest.autoModel). A pick always goes as the pick and never with autoModel; a take, an edit plan and its steps, an
// op Dex does not pick for, and an agency with Claude off never go Auto. The relay has the last say.

import { describe, expect, it, vi } from 'vitest'
import type { JobInput, JobRequest, Op } from '../contracts/types'
import { emptyDocument, SnapshotDocumentStore, SnapshotStore } from '../doc/store'
import { initialUi, type UiState } from '../doc/ui'
import { MAYA } from '../test/jobFixtures'
import { JobRunner } from './runner'

function setup(claude = true) {
  const doc = new SnapshotDocumentStore(emptyDocument(MAYA, 'Test ad'), null, 0)
  const ui = new SnapshotStore<UiState>(initialUi())
  ui.update((u) => { u.me = { participantId: 'p_1', handle: 'maya', team: 'napkin', workspace: 'w', tenant: { id: 't', agency: 'napkin' }, allow: { claude, makers: ['runway'] } } as never })
  const sent: JobRequest[] = []
  const relay = {
    kind: 'http',
    createJob: vi.fn(async (req: JobRequest) => {
      sent.push(req)
      return { jobId: req.jobId, state: 'submitted', projectId: doc.get().project.id, nextPollS: 600 }
    }),
    getJob: vi.fn(),
    cancelJob: vi.fn(),
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const runner = new JobRunner(relay as any, doc, ui)
  const send = async (op: Op, input: JobInput, pick?: { provider: 'runway'; model: string }) => {
    await runner.submit(op, input, [], { for: 'canvas' }, undefined, pick)
    return sent.at(-1)!
  }
  return { runner, send }
}

describe('a job with no pick goes on Auto', () => {
  it('generate, frame, region_edit and a single clip ask for Auto; a pick, even the default, never does', async () => {
    const { runner, send } = setup()
    expect((await send('generate', { text: 'a cup' })).autoModel).toBe(true)
    expect((await send('region_edit', { text: 'a red cup' })).autoModel).toBe(true)
    expect((await send('clip', { text: 'x' })).autoModel).toBe(true)
    const picked = await send('generate', { text: 'a cup' }, { provider: 'runway', model: 'gemini_image3_pro' })
    expect(picked.autoModel).toBeUndefined()
    expect(picked.modelChoice).toEqual({ provider: 'runway', model: 'gemini_image3_pro' })
    runner.stop()
  })

  it('a take, an edit plan or its steps, a view, and the Producer off: no Auto', async () => {
    const { runner, send } = setup()
    expect((await send('clip', { text: 'x', mode: 'take' } as JobInput)).autoModel).toBeUndefined()
    expect((await send('region_edit', { planned: { planJobId: 'job_01K6XA7Q3M9V2D4R8T0B5C1E6F', step: 1 } } as JobInput)).autoModel).toBeUndefined()
    expect((await send('view', { text: 'x' })).autoModel).toBeUndefined()
    runner.stop()
    const off = setup(false)
    expect((await off.send('generate', { text: 'a cup' })).autoModel).toBeUndefined()
    off.runner.stop()
  })
})
