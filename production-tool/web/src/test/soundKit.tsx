// For the sound screens' tests: a film on the real CLAN store and the mock relay, and a screen mounted in the app's contexts.

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { vi } from 'vitest'
import { ClanDocumentStore } from '../../../clan-store/src'
import { ServicesContext, type Services } from '../app/context'
import { SnapshotStore } from '../doc/store'
import { initialUi, type UiState } from '../doc/ui'
import { JobRunner } from '../jobs/runner'
import { wireJobs } from '../jobs/wire'
import { mainVideo } from '../model/selectors'
import { ModelStore } from '../model/store'
import { MockRelay } from '../relay/mock'
import { MAYA } from './jobFixtures'

const wasmPath = join(__dirname, '../../../clan-store/src/wasm/napkin_wasm_bg.wasm')
if (!existsSync(wasmPath)) throw new Error(`no ${wasmPath}: run \`npm run clan-store\` first`)
const wasm = new Uint8Array(readFileSync(wasmPath))
/** Let what is under way finish: a file is hashed before it is sent, which takes a real moment. */
const turn = async () => {
  for (let k = 0; k < 3; k++) {
    for (let i = 0; i < 20; i++) await new Promise<void>((r) => setImmediate(r))
    await new Promise<void>((r) => setTimeout(r, 8))
  }
}

export async function soundFilm(opts: { soundOff?: boolean } = {}) {
  let t = 1_000_000
  const relay = new MockRelay({ renderer: { async render() { return [{ blob: new Blob(['x'], { type: 'video/mp4' }), mime: 'video/mp4', durationS: 12 }] } }, now: () => t, delayMs: 2000, persistKey: null, ...opts })
  const doc = new ModelStore(new ClanDocumentStore({ wasm, persistence: null, person: MAYA }), { debounceMs: 5 })
  await doc.create(MAYA, 'Harbour Tea')
  const ui = new SnapshotStore<UiState>(initialUi())
  const runner = new JobRunner(relay, doc, ui)
  const deps = { relay, doc, ui, runner }
  wireJobs(deps)
  /** Everything sent comes back. */
  const land = async () => {
    t += 5000
    await runner.pollNow()
    await relay.settled()
    await runner.pollNow()
    await turn()
    await doc.flush()
  }
  const film = { kind: 'video' as const, id: mainVideo(doc.get())!.id }
  return { ...deps, deps, land, film, sent: vi.spyOn(relay, 'createJob'), cue: (id: string) => doc.get().audio_cues![id] }
}
export type SoundFilm = Awaited<ReturnType<typeof soundFilm>>

let root: Root | null = null
export function unmount() {
  act(() => root?.unmount())
  root = null
  document.body.innerHTML = ''
}

/** A screen mounted on a film: find a button by its words or label, press it, type, and let what was sent land. */
export function show(s: SoundFilm, screen: ReactNode) {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => root!.render(<ServicesContext.Provider value={s.deps as unknown as Services}>{screen}</ServicesContext.Provider>))
  const nameOf = (b: Element) => b.getAttribute('aria-label') ?? b.textContent?.trim() ?? ''
  const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('button, [role="button"]')].find((b) => nameOf(b) === name)
  const settle = () => act(async () => { await turn() })
  const press = async (name: string) => {
    const b = button(name)
    if (!b) throw new Error(`no button “${name}” among: ${[...document.querySelectorAll('button')].map(nameOf).join(' | ')}`)
    act(() => b.click())
    await settle()
  }
  const type = async (label: string, value: string) => {
    const l = [...document.querySelectorAll('label')].find((x) => x.textContent === label)
    const el = (l ? document.getElementById(l.htmlFor) : document.querySelector(`[aria-label="${label}"]`)) as HTMLInputElement | HTMLTextAreaElement
    act(() => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value)
      el.dispatchEvent(new Event('input', { bubbles: true }))
      el.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    })
    await settle()
  }
  return { host, button, press, type, settle, land: () => act(async () => { await s.land() }), text: () => host.textContent ?? '' }
}
