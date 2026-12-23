// The room's door to the list and the staged build (features/producer-reads-all.clan): read everything linked, show the
// list, build from it, stop, carry on, and check what cannot be measured. The run is kept outside React (as agent/store.ts), so
// it goes on while the room is closed. What it makes is in the document: the list as soon as it is read, each stage as it
// ends. So a page closed half way loses at most the call in flight, and the next press goes on from there.
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { useDoc, useServices } from '../../app/context'
import { useUpstreamPaths } from '../../brief/openPath'
import { pageBriefSource } from '../../brief/os'
import { systemUpdate, updateDoc } from '../../doc/store'
import type { SetNeedFacts, SetRequirement, SetStage } from '../../contracts/types'
import { getBlob } from '../../lib/blobs'
import { planIn } from '../agent/diff'
import { askSetAgent } from '../agent/jobs'
import type { Built, SetEngine } from '../engine'
import { setOf, setsOf, writeAccepted, type SetEntity } from '../model'
import { refPicks } from '../refPicks'
import { linkedRefs } from '../refs'
import { scopeOf } from '../../model/scope'
import { buildAll, judge, toDo, type BuildDeps, type BuildEnd, type BuildProgress } from './build'
import { checkAll, isSite, namesSite, tally, type NeedStates, type Tally } from './check'
import { both, buildEstimate, readEstimate, type Estimate } from './estimate'
import { inOrder, ranked, type Needs } from './list'
import { pictureDeps, picturesFor } from './pictures'
import { readAll, sourcesKey, type ReadProgress } from './read'
import { gather, type Source } from './sources'

export interface NeedsRun {
  phase: 'reading' | 'building' | 'checking' | 'read' | 'built' | 'failed'
  controller?: AbortController
  reading?: ReadProgress
  building?: BuildProgress
  end?: BuildEnd
  error?: string
}
const runs = new Map<string, NeedsRun>()
const subs = new Set<() => void>()
const put = (id: string, r: NeedsRun | undefined) => { if (r) runs.set(id, r); else runs.delete(id); for (const f of subs) f() }
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f) } }
/** For tests: forget every run. */
export function resetNeeds(): void { for (const r of runs.values()) r.controller?.abort(); runs.clear(); for (const f of subs) f() }

export interface NeedsAgent {
  run: NeedsRun | undefined
  busy: boolean
  /** Whether anything is linked to read. */
  linked: number
  states: NeedStates | null
  tally: Tally | null
  /** What a read and a build would come to; null until what is linked has been looked at. */
  estimate: Estimate | null
  /** What would be read, by name; what cannot be read among it. */
  toRead: { name: string; not?: string }[]
  /** Something linked has changed since the list was made. */
  changed: boolean
  look(): void
  read(): void
  build(): void
  check(): void
  stop(): void
  dismiss(): void
  edit(id: string, change: Partial<Pick<SetRequirement, 'what' | 'stage'> & SetNeedFacts>): void
  add(what: string, stage: SetStage): void
  remove(id: string): void
  choose(id: string, option: number): void
  /** The person says how big the site is (NeedsCard, when the site drawing could not be read): the list's site line, as theirs. */
  sized(w: number, d: number): Promise<void>
}

/** The largest site a person may give, in metres (set.schema.json requirement w and d). */
export const SITE_MOST = 10_000

/** Change the list as the person's step. */
const change = (store: Parameters<typeof updateDoc>[0], setId: string, fn: (n: Needs) => void, words: string) =>
  updateDoc(store, (d) => { const s = setsOf(d)[setId]; if (s) { s.requirements ??= {}; fn(s.requirements) } }, words)

export function useNeeds(set: SetEntity, engine: SetEngine | null, built: Built | null): NeedsAgent {
  const { runner, doc: store, relay } = useServices()
  const doc = useDoc()
  const run = useSyncExternalStore(subscribe, () => runs.get(set.id))
  const busy = !!run?.controller
  const [seen, setSeen] = useState<{ sources: Source[]; key: string } | null>(null)

  const linked = useMemo(() => new Set([...scopeOf(doc, set.id).filter((i) => i.via === 'link').map((i) => i.id), ...linkedRefs(doc, set.id).map((r) => r.id)]).size, [doc, set.id])
  const paths = useUpstreamPaths()
  const sourcesNow = useCallback(async (): Promise<Source[]> => {
    const now = setOf(store.get(), set.id)
    const os = pageBriefSource()
    return now ? gather(store.get(), now, { ...(await os.available().catch(() => false) ? { os } : {}), paths, blob: getBlob, off: refPicks(set.id)?.off ?? [] }) : []
  }, [store, set.id, paths])
  const look = useCallback(() => { void sourcesNow().then((sources) => setSeen({ sources, key: sourcesKey(sources) })).catch(() => {}) }, [sourcesNow])

  const states = useMemo(() => (built && set.requirements ? checkAll(set, built) : null), [set, built])
  const counts = useMemo(() => (states ? tally(set, states) : null), [set, states])
  const open = useMemo(() => (states ? (['site', 'ground', 'structures', 'inside', 'people', 'cameras'] as const).reduce((n, s) => n + toDo(set, s, states).length, 0) : undefined), [set, states])
  const estimate = useMemo((): Estimate | null => {
    if (set.requirements) return buildEstimate(set, open)
    return seen ? both(readEstimate(seen.sources), buildEstimate(set, undefined, seen.sources.length)) : null
  }, [set, seen, open])

  const start = useCallback((phase: NeedsRun['phase'], go: (signal: AbortSignal, tell: (r: Partial<NeedsRun>) => void) => Promise<NeedsRun>) => {
    if (runs.get(set.id)?.controller) return
    const controller = new AbortController()
    put(set.id, { phase, controller })
    const mine = () => runs.get(set.id)?.controller === controller
    const tell = (r: Partial<NeedsRun>) => { if (mine()) put(set.id, { ...runs.get(set.id)!, ...r }) }
    void go(controller.signal, tell).then((end) => { if (mine()) put(set.id, end) }, (e: unknown) => {
      if (!mine()) return
      const stopped = controller.signal.aborted || (e as { name?: unknown } | null)?.name === 'AbortError'
      put(set.id, { phase: 'failed', error: stopped ? 'Stopped. What was read is kept, so starting again is quicker.' : e instanceof Error ? e.message : 'Something went wrong. Try again.' })
    })
  }, [set.id])

  const send = useCallback((input: Parameters<typeof askSetAgent>[3], signal: AbortSignal) => askSetAgent(runner, store, set.id, input, signal), [runner, store, set.id])
  const deps = useCallback((signal: AbortSignal, sources: () => Promise<Source[]>): BuildDeps => {
    const pics = pictureDeps(relay)
    return {
      send,
      accept: (plan, patch) => engine!.accept(planIn(plan), patch),
      build: (plan) => engine!.compile(planIn(plan)),
      now: async () => { await store.flush().catch(() => {}); return setOf(store.get(), set.id) },
      write: (accepted, words) => writeAccepted(store, set.id, accepted, words),
      note: async (fn) => {
        await systemUpdate(store, (d) => {
          const s = setsOf(d)[set.id]
          if (!s) return
          const done = [...(s.reading?.built ?? [])]
          fn(s.requirements ?? {}, done)
          if (s.reading) s.reading.built = done
        }, 'keep what the build found')
      },
      pictures: async (lines) => { if (signal.aborted) return []; const s = setOf(store.get(), set.id); return s ? picturesFor(s, await sources(), lines, pics) : [] },
    }
  }, [engine, relay, send, set.id, store])

  const read = useCallback(() => start('reading', async (signal, tell) => {
    const sources = await sourcesNow()
    setSeen({ sources, key: sourcesKey(sources) })
    const before = setOf(store.get(), set.id)?.requirements ?? {}
    const { needs, reading } = await readAll(sources, { send, ...pictureDeps(relay) }, before, signal, (p) => tell({ reading: p }))
    // The list is written once, as the Producer's: a line the person changed on the way is kept (makeList), and edits made
    // while it was being read are the document's own, so they are read again here.
    await systemUpdate(store, (d) => {
      const s = setsOf(d)[set.id]
      if (!s) return
      const late = Object.entries(s.requirements ?? {}).filter(([id, r]) => r.edited && !needs[id]?.edited)
      s.requirements = late.length ? ranked([...late.map(([id, r]) => ({ id, r })), ...inOrder(needs).filter((r) => !late.some(([id]) => id === r.id)).map(({ id, ...r }) => ({ id, r }))]) : needs
      s.reading = { ...reading, ...(s.reading?.built?.length ? { built: s.reading.built } : {}) }
    }, 'list what the job needs')
    return { phase: 'read' }
  }), [start, sourcesNow, store, set.id, send, relay])

  const build = useCallback(() => {
    if (!engine) return
    start('building', async (signal, tell) => {
      let got: Promise<Source[]> | undefined
      const end = await buildAll(deps(signal, () => (got ??= sourcesNow())), signal, (p) => tell({ building: p }))
      return { phase: 'built', end }
    })
  }, [engine, start, deps, sourcesNow])

  const check = useCallback(() => {
    if (!engine) return
    start('checking', async (signal) => {
      await judge(deps(signal, sourcesNow), (i) => send(i, signal))
      return runs.get(set.id)?.end ? { phase: 'built', end: runs.get(set.id)!.end } : { phase: 'read' }
    })
  }, [engine, start, deps, sourcesNow, send, set.id])

  const stop = useCallback(() => runs.get(set.id)?.controller?.abort(), [set.id])
  const dismiss = useCallback(() => { if (!runs.get(set.id)?.controller) put(set.id, undefined) }, [set.id])
  const edit = useCallback<NeedsAgent['edit']>((id, c) => void change(store, set.id, (n) => {
    const r = n[id] as (SetRequirement & Record<string, unknown>) | undefined
    if (!r) return
    for (const [k, v] of Object.entries(c)) if (v === undefined || v === '') delete r[k]; else (r as Record<string, unknown>)[k] = v
    // a count that no longer agrees with the places drawn: the person's number stands, and the places go
    if ('count' in c && r.places && r.places.length !== r.count) delete r.places
    r.edited = true; r.basis = 'stated'
    delete r.judged; delete r.why
  }, `change what the job needs: "${set.requirements?.[id]?.what ?? ''}"`), [store, set.id, set.requirements])
  const add = useCallback<NeedsAgent['add']>((what, stage) => {
    const text = what.replace(/\s+/g, ' ').trim().slice(0, 200)
    if (!text) return
    void change(store, set.id, (n) => {
      let k = 1
      while (n[`r_own_${k}`]) k++
      const next = ranked([...inOrder(n).map(({ id, ...r }) => ({ id, r })), { id: `r_own_${k}`, r: { what: text, type: 'need', stage, basis: 'stated', edited: true, sources: [{ name: 'You' }] } }])
      for (const id of Object.keys(next)) n[id] = next[id]!
    }, `add to what the job needs: "${text}"`)
  }, [store, set.id])
  const remove = useCallback<NeedsAgent['remove']>((id) => void change(store, set.id, (n) => {
    delete n[id]
    for (const [k, r] of Object.entries(n)) if (r.about === id) delete n[k]
  }, `take out of what the job needs: "${set.requirements?.[id]?.what ?? ''}"`), [store, set.id, set.requirements])
  const choose = useCallback<NeedsAgent['choose']>((id, k) => void change(store, set.id, (n) => {
    const c = n[id], o = c?.options?.[k], r = c?.about ? n[c.about] : undefined
    if (!c) return
    c.settled = true
    if (!r || !o) return
    const { count, w, d, h } = o
    if (count !== undefined) { r.count = count; if (r.places && r.places.length !== count) delete r.places }
    if (w) r.w = w
    if (d) r.d = d
    if (h) r.h = h
    r.edited = true; r.basis = 'stated'
    delete r.why; delete r.judged
  }, `choose for "${set.requirements?.[id]?.what ?? ''}"`), [store, set.id, set.requirements])

  const sized = useCallback<NeedsAgent['sized']>(async (w, d) => {
    if (!(w > 0 && d > 0 && w <= SITE_MOST && d <= SITE_MOST)) return
    await change(store, set.id, (n) => {
      const lines = inOrder(n).filter((r) => r.type === 'need')
      const r = lines.find((x) => isSite(x)) ?? lines.find((x) => namesSite(x.what))
      if (r) {
        const line = n[r.id]!
        Object.assign(line, { w, d, edited: true, basis: 'stated' })
        delete line.why; delete line.judged
        return
      }
      let k = 1
      while (n[`r_own_${k}`]) k++
      const next = ranked([{ id: `r_own_${k}`, r: { what: 'Site', type: 'need', stage: 'site', basis: 'stated', w, d, edited: true, sources: [{ name: 'You' }] } }, ...inOrder(n).map(({ id, ...x }) => ({ id, r: x }))])
      for (const id of Object.keys(next)) n[id] = next[id]!
    }, `the site is ${w} × ${d} m`)
  }, [store, set.id])

  // Look at what is linked once, when there is no list yet: the button then says what it will take.
  const none = !set.requirements && linked > 0
  useEffect(() => { if (none) look() }, [none, look])
  return {
    run, busy, linked, toRead: (seen?.sources ?? []).map((s) => ({ name: s.name, ...(s.state === 'not_read' ? { not: s.why ?? 'It cannot be read.' } : {}) })), states, tally: counts, estimate, changed: !!seen && !!set.reading?.key && seen.key !== set.reading.key,
    look, read, build, check, stop, dismiss, edit, add, remove, choose, sized,
  }
}
