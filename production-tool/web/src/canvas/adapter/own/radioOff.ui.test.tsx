// @vitest-environment happy-dom
// A project that holds a radio ad, opened with sound off (features/audio-studio.clan): the card still draws, the document keeps every part, and nothing offers another.

import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ClanDocumentStore } from '../../../../../clan-store/src'
import { ShellContext } from '../../../app/context'
import { CONFIGS } from '../../../contracts/load'
import type { AudioCue, AudioTake, ProductionDocument } from '../../../contracts/types'
import { SnapshotStore, updateDoc } from '../../../doc/store'
import { initialAppUi, type AppUi } from '../../../doc/ui'
import { ModelStore } from '../../../model/store'
import { ProjectIndex } from '../../../projects/projectIndex'
import type { MakeClan } from '../../../projects/session'
import { Shell } from '../../../projects/shell'
import { memoryStorage } from '../../../projects/storage'
import { RadioRoom } from '../../../radio/RadioRoom'
import { MockRelay } from '../../../relay/mock'
import { asset, MAYA, SHA, wasm } from '../../../test/model'
import { show, unmount } from '../../../test/soundKit'
import { OwnAdapter } from './adapter'
import { CanvasController } from '../../controller'
import { cardOf, createNode } from '../../nodes/nodes'
import { NodeCard } from '../../nodes/cards'

const CUE = (n: number) => `cue_01K7D000000000000000000AC${n}`
const TAKE = 'atk_01K7D000000000000000000AT1'
const fresh = (id: string) => ({ id, v: 1, field_v: {} })
afterEach(unmount)

/** Two lines, the first with a take. */
function fill(d: ProductionDocument, radio: string) {
  const owner = { kind: 'radio' as const, id: radio }
  d.assets[SHA('a')] = asset(SHA('a'), 'audio' as never, { mime: 'audio/wav' })
  d.audio_takes = { [TAKE]: { ...fresh(TAKE), cue_id: CUE(1), asset: SHA('a'), duration_s: 2, model: '', performed: 'First light.', words: 'First light.', how: 'made' } as AudioTake }
  d.audio_cues = {
    [CUE(1)]: { ...fresh(CUE(1)), owner, kind: 'line', text: 'First light.', order_key: 'a1', pick: TAKE } as AudioCue,
    [CUE(2)]: { ...fresh(CUE(2)), owner, kind: 'line', text: 'Tea first.', order_key: 'a2' } as AudioCue,
  }
}

describe('a project that holds a radio ad, opened with sound off', () => {
  it('opens as it was saved, draws the card, keeps its sounds through a canvas change, and says the room is off', async () => {
    const wrong = vi.spyOn(console, 'error').mockImplementation(() => {})
    const makeClan: MakeClan = (persistence, opts = {}) =>
      new ModelStore(new ClanDocumentStore({ wasm: wasm(), persistence, saveDebounceMs: 0, person: opts.person }), { debounceMs: 1, undo: opts.undo })
    const storage = memoryStorage()
    const me = { participantId: MAYA.id, handle: 'maya', team: 'napkin', workspace: MAYA.tenant_id, tenant: { id: MAYA.tenant_id, agency: 'napkin' }, allow: { claude: true, makers: [] }, quotas: null }
    const shell = new Shell({ relay: new MockRelay({ renderer: { async render() { return [] } }, persistKey: null }), app: new SnapshotStore<AppUi>({ ...initialAppUi(), me } as AppUi, null),
      index: new ProjectIndex(storage, () => new Date('2026-12-16T10:00:00Z')), storage, remoteConfig: null, makeClan, summaryDelayMs: 1 })
    expect(CONFIGS.live.flags.sound).not.toBe(true)
    const { id } = await shell.newProject()
    const first = shell.get().session!.services
    const a = new OwnAdapter()
    const el = await createNode({ canvas: a, doc: first.doc }, 'radio')
    const radio = cardOf(el)!.id!
    await updateDoc(first.doc, (d) => fill(d, radio), 'fill')
    await first.doc.flush()
    const parts = (d: ProductionDocument) => JSON.parse(JSON.stringify([d.radios, d.audio_cues, d.audio_takes])) as unknown
    const saved = parts(first.doc.get())
    await shell.goHome()

    await shell.open(id)
    const s = shell.get().session!.services
    expect(s).not.toBe(first)
    expect(parts(s.doc.get())).toEqual(saved)
    // The canvas with its node in it is read again and moved about: nothing of the ad is taken out.
    const ctrl = new CanvasController(a, s)
    await ctrl.sync.nodes(a.elements({ includeDeleted: true }))
    expect(parts(s.doc.get())).toEqual(saved)

    const kit = { deps: s } as never
    const draw = (what: ReturnType<typeof createElement>) => show(kit, createElement(ShellContext.Provider, { value: shell }, what))
    const card = draw(createElement(NodeCard, { kind: 'radio', id: radio, onOpen: () => {} }))
    expect(card.text()).toContain('1 of 2 lines recorded')
    unmount()
    expect(draw(createElement(RadioRoom)).text()).toContain('Radio is off right now.')
    expect(parts(s.doc.get())).toEqual(saved)
    expect(wrong.mock.calls).toEqual([])
    wrong.mockRestore()
  })
})
