// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// At most one read of a kind in flight (features/phase-0b-gens.clan). A poll that fires while the last one
// is still waiting used to start another request; on a slow server they piled up. Now a call made while a
// read runs waits for one follow-up read, shared by every call made meanwhile, so each caller still gets
// an answer that started after it asked, and the server sees at most one running and one queued.

type Slot<T> = { running: Promise<T>; queued: Promise<T> | null }

const slots = new WeakMap<object, Map<string, Slot<unknown>>>()

/** Run `ask` for (`owner`, `name`), coalescing calls made while one is in flight. */
export function coalesced<T>(owner: object, name: string, ask: () => Promise<T>): Promise<T> {
  let byName = slots.get(owner)
  if (!byName) { byName = new Map(); slots.set(owner, byName) }
  const slot = byName.get(name) as Slot<T> | undefined
  const start = (): Promise<T> => {
    const running = ask()
    const s: Slot<T> = { running, queued: null }
    byName!.set(name, s as Slot<unknown>)
    const done = () => {
      const now = byName!.get(name) as Slot<T> | undefined
      if (now === s && !s.queued) byName!.delete(name)
    }
    running.then(done, done)
    return running
  }
  if (!slot) return start()
  if (slot.queued) return slot.queued
  const queued = slot.running.then(start, start)
  slot.queued = queued
  return queued
}
