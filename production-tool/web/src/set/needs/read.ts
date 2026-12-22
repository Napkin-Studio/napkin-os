// Reading everything linked, then one list (features/producer-reads-all.clan): each source is one or a few small calls to
// the relay (set_plan step read), a few at a time, then one call groups what they said (step merge). The relay keeps each
// reading by what went in, so a run that was stopped or failed starts again for free where it left off.
//
// Nothing is cut in silence. A part that runs out of time is halved and asked again, and a part of a drawing is read again
// in quarters, once; what still cannot be read is said on its source, `part` or `not_read`, with why, and the list says so too.
import type { AssetRef, RefRole, SetGroup, SetPlanInput, SetPlanResult, SetReading, SetSitePlan, SetSourceRead } from '../../contracts/types'
import { cutPlan, cutsOf, factsOf, quarters } from './ground'
import { factWords, makeList, onceEach, type Found, type Needs } from './list'
import { PICTURES_A_READ, textParts, type Source, type SourcePicture } from './sources'

/** Calls at once: the page's own limit to one host is 6, and the room still saves meanwhile. */
export const AT_ONCE = 4
/** A part shorter than this that still runs out of time is not halved again. */
const HALVE_MIN = 3000
/** Findings of one merge call. More go in batches, by stage, so the answer comes back in time. */
export const MERGE_MAX = 140

export interface Picture { asset: AssetRef; w: number; h: number }
export interface ReadDeps {
  send(input: SetPlanInput, signal: AbortSignal): Promise<SetPlanResult>
  /** A picture of a source ready to send: whole, or cut to a part of it (fractions), and the size of the whole. */
  picture(p: SourcePicture, cut?: readonly [number, number, number, number]): Promise<Picture>
  pdf(p: NonNullable<Source['pdf']>): Promise<AssetRef>
}
export interface ReadProgress { done: number; of: number; now: string }
export interface ReadResult { needs: Needs; reading: SetReading; found: Found[] }

type Cut = readonly [number, number, number, number]
/** A picture as sent: `pic` and `cut` say what it was made from, so a part of a drawing can be cut again. */
type Shown = { asset: AssetRef; role: RefRole; name: string; sitePlan?: SetSitePlan; of: string; pic: SourcePicture; cut?: Cut }
/** `quartered`: a call already cut in quarters, never cut again (each cut is a paid call). */
interface Call { source: number; reading: NonNullable<SetPlanInput['reading']>; shown: Shown[]; quartered?: boolean }

const EMPTY = { step: 'read' as const, base_version: 0, plan: { site: { w: 1, d: 1 }, items: {} } }
const isTimeout = (e: unknown) => (e as { code?: unknown } | null)?.code === 'timeout'
const isStop = (e: unknown, signal: AbortSignal) => signal.aborted || (e as { name?: unknown } | null)?.name === 'AbortError'
const said = (e: unknown) => (e instanceof Error && e.message ? e.message : 'It could not be read.')

/** A hash of what would be read, to tell whether anything linked has changed since the list was made. */
export function sourcesKey(sources: readonly Source[]): string {
  let h = 5381
  const s = JSON.stringify(sources.map((x) => [x.name, x.kind, x.text ?? '', x.size ?? '', x.pdf?.sha ?? '', (x.pictures ?? []).map((p) => [p.sha ?? p.name, p.role, p.sitePlan ?? null])]))
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 33) ^ s.charCodeAt(i)) >>> 0
  return `${h.toString(36)}.${s.length.toString(36)}`
}

/** The calls one source takes. A drawing: the whole with some of its cuts, then with the rest. */
async function callsFor(s: Source, i: number, deps: ReadDeps): Promise<Call[]> {
  const base = { kind: s.kind, name: s.name.slice(0, 200) }
  if (s.pdf) return [{ source: i, reading: { ...base, file: await deps.pdf(s.pdf) }, shown: [] }]
  if (s.text) {
    const parts = textParts(s.text)
    return parts.map((text, k) => ({ source: i, reading: { ...base, ...(parts.length > 1 ? { part: `part ${k + 1} of ${parts.length}` } : {}), text }, shown: [] }))
  }
  if (!s.pictures?.length) return []
  const shown = (p: SourcePicture, cut?: Cut, n?: string) => show(deps, p, cut, n)
  if (s.kind !== 'drawing') return [{ source: i, reading: base, shown: await Promise.all(s.pictures.map((p) => shown(p))) }]
  const p = s.pictures[0]!
  const whole = await shown(p)
  const cuts = cutsOf(whole.w, whole.h)
  if (!cuts.length) return [{ source: i, reading: base, shown: [whole] }]
  const each = await Promise.all(cuts.map((c, k) => shown(p, c, `closer cut ${k + 1}`)))
  // To scale, two or three cuts a call: every place on it comes back, and in the time there is. With no scale it gives no
  // places, so it goes in fewer calls.
  const size = p.sitePlan ? (each.length > 4 ? 3 : 2) : 4
  const out: Call[] = []
  for (let k = 0; k < each.length; k += size) out.push({ source: i, reading: { ...base, part: `the whole, and closer cuts ${k + 1} to ${Math.min(each.length, k + size)} of ${each.length}` }, shown: [whole, ...each.slice(k, k + size)] })
  return out
}

/** A picture of a source, whole or a cut of it, ready to send, with the size of the whole. */
async function show(deps: ReadDeps, p: SourcePicture, cut?: Cut, n?: string): Promise<Shown & { w: number; h: number }> {
  const { asset, w, h } = await deps.picture(p, cut)
  const sitePlan = p.sitePlan && (cut ? cutPlan(p.sitePlan, cut) : p.sitePlan)
  return { asset, role: p.role, name: `${p.name}${n ? ` (${n})` : ''}`.slice(-80), of: p.name, pic: p, ...(cut ? { cut } : {}), ...(sitePlan ? { sitePlan } : {}), w, h }
}

/** Run `fn` over a list, a few at a time, in order of starting. */
async function pool<T>(list: readonly T[], n: number, fn: (x: T, i: number) => Promise<void>): Promise<void> {
  let next = 0
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => { while (next < list.length) { const i = next++; await fn(list[i]!, i) } }))
}

/** Pictures that are not drawings go a few to a call: one source here, each picture named in its findings. */
function together(sources: readonly Source[]): { sources: Source[]; names: string[][] } {
  const looks = sources.filter((s) => s.kind === 'picture' && s.pictures && !s.state)
  const rest = sources.filter((s) => !looks.includes(s))
  const out = [...rest], names = rest.map((s) => [s.name])
  for (let i = 0; i < looks.length; i += PICTURES_A_READ) {
    const some = looks.slice(i, i + PICTURES_A_READ)
    out.push(some.length === 1 ? some[0]! : { name: `Pictures: ${some.map((s) => s.name).join(', ')}`.slice(0, 200), kind: 'picture', pictures: some.flatMap((s) => s.pictures!) })
    names.push(some.map((s) => s.name))
  }
  return { sources: out, names }
}

/** Read every source and make the list. Throws only when the person stops; what a source could not give is on it. */
export async function readAll(all: readonly Source[], deps: ReadDeps, before: Needs, signal: AbortSignal, onProgress?: (p: ReadProgress) => void): Promise<ReadResult> {
  const { sources, names } = together(all)
  const state: (SetSourceRead & { tried: number; ok: number; fails: string[]; about2: string[] })[] = sources.map((s) => ({ name: s.name, kind: s.kind, state: s.state ?? 'read', ...(s.size ? { size: s.size } : {}), ...(s.why ? { why: s.why } : {}), tried: 0, ok: 0, fails: [], about2: [] }))
  const stop = () => { if (signal.aborted) throw new DOMException('Stopped', 'AbortError') }
  const calls: Call[] = []
  const toDo = sources.map((s, i) => ({ s, i })).filter(({ s }) => s.state !== 'not_read')
  let done = 0
  const tell = (now: string) => onProgress?.({ done, of: Math.max(done, calls.length), now })
  // The pictures are cut and sent first, a few at a time: a file that will not open is its own source's trouble.
  await pool(toDo, AT_ONCE, async ({ s, i }) => {
    stop()
    try { calls.push(...await callsFor(s, i, deps)) } catch (e) { if (isStop(e, signal)) throw e; state[i]!.tried++; state[i]!.fails.push(said(e)) }
  })
  calls.sort((a, b) => a.source - b.source)
  const found: Found[][] = calls.map(() => [])
  const one = async (c: Call, k: number): Promise<void> => {
    stop()
    const st = state[c.source]!
    tell(st.name)
    st.tried++
    const input: SetPlanInput = { ...EMPTY, reading: c.reading, ...(c.shown.length ? { refs: c.shown.map(({ asset, role, name }) => ({ asset, role, name })) } : {}) }
    try {
      let answer: SetPlanResult
      try { answer = await deps.send(input, signal) } catch (e) {
        if (isStop(e, signal)) throw e
        const text = c.reading.text
        if (isTimeout(e) && text && text.length > HALVE_MIN) {
          st.tried--
          const halves = textParts(text, Math.ceil(text.length / 2) + 1)
          for (const [n, half] of halves.entries()) await one({ ...c, reading: { ...c.reading, part: `${c.reading.part ?? 'whole'}, ${n + 1} of ${halves.length}`.slice(0, 80), text: half } }, k)
          return
        }
        if (isTimeout(e) && c.shown.length > 2) {
          // a drawing with several cuts: the whole with one cut each time
          st.tried--
          for (const cut of c.shown.slice(1)) await one({ ...c, shown: [c.shown[0]!, cut] }, k)
          return
        }
        if (isTimeout(e) && c.reading.kind === 'drawing' && !c.quartered && c.shown.length) {
          // the whole, or the whole with one cut, still too much: the part it was about, in four overlapping quarters
          const whole = c.shown[0]!, at = c.shown.at(-1)!
          const parts = quarters(at.cut ?? [0, 0, 1, 1])
          if (parts.length) {
            st.tried--
            for (const [n, q] of parts.entries()) {
              stop()
              const name = `${at.cut ? at.name.replace(/^.*\(|\)$/g, '') : 'the whole'}, quarter ${n + 1} of 4`
              await one({ ...c, quartered: true, reading: { ...c.reading, part: name.slice(0, 80) }, shown: [whole, await show(deps, at.pic, q, name)] }, k)
            }
            return
          }
        }
        if ((e as { code?: unknown }).code !== 'internal') throw e
        answer = await deps.send(input, signal)   // an answer that could not be read is worth one more try
      }
      st.ok++
      if (answer.read?.about) st.about2.push(answer.read.about)
      if (answer.read?.unread) st.fails.push(`Not read: ${answer.read.unread}`)
      const manyPictures = c.reading.kind === 'picture' && names[c.source]!.length > 1
      for (const [n, f] of (answer.findings ?? []).entries()) {
        const on = f.picture ? c.shown[f.picture - 1] : undefined
        found[k]!.push({ id: `f${k}_${found[k]!.length + n}`, source: manyPictures && on ? on.of : st.name, kind: c.reading.kind, finding: f, facts: factsOf(f, on?.sitePlan, on?.of) })
      }
    } catch (e) {
      if (isStop(e, signal)) throw e
      st.fails.push(isTimeout(e) ? 'Part of it was too much to read in the time there is.' : said(e))
    }
  }
  await pool(calls, AT_ONCE, async (c, k) => { await one(c, k); done++; tell(state[c.source]!.name) })
  stop()

  const listed = onceEach(found.flat().map((f, i) => ({ ...f, id: `f${i + 1}` })))
  const grouped = await mergeAll(listed, deps, signal, () => tell('Putting it together'))
  const needs = makeList(listed, grouped.groups, before)
  const read: SetSourceRead[] = state.map((s): SetSourceRead => {
    const got = s.state === 'not_read' ? 'not_read' : !s.ok ? 'not_read' : s.state === 'part' || s.fails.length ? 'part' : 'read'
    const why = [s.why, ...new Set(s.fails)].filter(Boolean).join(' ')
    return { name: s.name, kind: s.kind, state: got, ...(s.size ? { size: s.size.slice(0, 80) } : {}), ...(s.about2[0] ? { about: s.about2[0].slice(0, 400) } : {}), ...(why ? { why: why.slice(0, 600) } : {}) }
  }).sort((a, b) => WORST.indexOf(a.state) - WORST.indexOf(b.state))
  return { needs, found: listed, reading: { at: new Date().toISOString(), key: sourcesKey(all), sources: read.slice(0, 100), ...(grouped.questions.length ? { questions: grouped.questions.slice(0, 12) } : {}) } }
}
const WORST: readonly SetSourceRead['state'][] = ['not_read', 'part', 'read']

/** Group the findings: one call, or one a batch when there are many. A batch that fails groups nothing, and every finding
 *  stays a line of its own: a longer list, never a shorter one. */
async function mergeAll(found: readonly Found[], deps: ReadDeps, signal: AbortSignal, tell: () => void): Promise<{ groups: SetGroup[]; questions: string[] }> {
  if (found.length < 2) return { groups: [], questions: [] }
  tell()
  const batches: Found[][] = []
  if (found.length <= MERGE_MAX) batches.push([...found])
  else {
    // the same thing is nearly always given the same stage by every source, so a stage is never split if it can be helped
    const by = new Map<string, Found[]>()
    for (const f of found) by.set(f.finding.stage, [...(by.get(f.finding.stage) ?? []), f])
    for (const list of by.values()) for (let i = 0; i < list.length; i += MERGE_MAX) {
      const some = list.slice(i, i + MERGE_MAX), last = batches.at(-1)
      if (last && last.length + some.length <= MERGE_MAX) last.push(...some)
      else batches.push(some)
    }
  }
  const out: { groups: SetGroup[]; questions: string[] } = { groups: [], questions: [] }
  await pool(batches, AT_ONCE, async (some) => {
    const input: SetPlanInput = { ...EMPTY, step: 'merge', findings: some.map((f) => ({ id: f.id, source: f.source.slice(0, 200), what: f.finding.what, ...(factWords(f.facts) ? { says: factWords(f.facts).slice(0, 200) } : {}), ...(f.facts.kind ? { kind: f.facts.kind } : {}), type: f.finding.type, stage: f.finding.stage })) }
    try {
      const a = await deps.send(input, signal)
      out.groups.push(...(a.groups ?? []))
      out.questions.push(...(a.questions ?? []))
    } catch (e) { if (isStop(e, signal)) throw e }
  })
  return out
}
