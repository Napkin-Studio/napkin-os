// The Producer's help with an ad's sound (features/audio-studio.clan): a plan for all of it, other ways to say a line, and
// a review of the mix. Each is a text job: it makes no sound and changes nothing in the ad. Its answer is kept in this
// browser with its job, and becomes sounds or a take only when the person picks it.

import type { AudioCue, AudioOwner, Id, JobInput, ProductionDocument, SoundBrief, SoundPlan } from '../contracts/types'
import { updateDoc } from '../doc/store'
import type { DocumentStore } from '../doc/types'
import type { UiState } from '../doc/ui'
import { isMoving, jobAt } from '../jobs/select'
import { purposeOf, type JobPurpose } from '../model/purpose'
import { pickTake, putCues, setPerformed, takesOfCue, type NewCue } from './cues'
import { cuesOf, sameWords, soundOf, spokenSeconds } from './kit'
import type { MixFound } from './lastMix'
import { filesOf } from './ownSounds'
import { sendCue, type SoundDeps } from './send'

type Jobs = Pick<UiState, 'jobs'>
const cues = (d: ProductionDocument, owner: AudioOwner) => cuesOf(d as { audio_cues?: Record<string, AudioCue> }, owner)
const inOrder = (d: ProductionDocument, owner: AudioOwner) => {
  const all = cues(d, owner)
  return owner.kind === 'video' ? [...all].sort((a, b) => (a.at_s ?? 0) - (b.at_s ?? 0)) : all
}
const linesOf = (d: ProductionDocument, owner: AudioOwner) => inOrder(d, owner).filter((c) => c.kind === 'line' && c.text.trim())
const same = (a: AudioOwner, b: AudioOwner) => a.kind === b.kind && a.id === b.id

// ── What is asked ──

/** The ad as the sound work reads it: its lines in order, else `lines` (a film's script before any is a sound).
 *  `shots`: a film's, each with where it starts. */
export function soundBrief(d: ProductionDocument, owner: AudioOwner, o: { lengthS: number; shots?: SoundBrief['shots']; lines?: readonly NewCue[]; brand?: string; note?: string }): SoundBrief {
  const own = linesOf(d, owner)
  const from: { text: string; who?: string; atS?: number }[] = own.length ? own.map((c) => ({ text: c.text, who: c.who, atS: c.at_s })) : (o.lines ?? []).map((l) => ({ text: l.text ?? '', who: l.who, atS: l.atS }))
  const files = filesOf(d, owner)
  return {
    kind: owner.kind === 'video' ? 'film' : 'radio', lengthS: Math.min(600, Math.max(1, o.lengthS)),
    lines: from.filter((l) => l.text.trim()).slice(0, 200).map((l) => ({ text: l.text.trim().slice(0, 2000), ...(l.who ? { who: l.who.slice(0, 60) } : {}), ...(l.atS !== undefined ? { atS: l.atS } : {}) })),
    ...(o.shots?.length ? { shots: o.shots.slice(0, 100).map((s) => ({ ...s, action: s.action.slice(0, 1000) })) } : {}),
    ...(o.brand?.trim() ? { brand: o.brand.trim().slice(0, 4000) } : {}), ...(o.note?.trim() ? { note: o.note.trim().slice(0, 1000) } : {}),
    ...(files.length ? { files } : {}),
  }
}

export const planJobId = (d: ProductionDocument, ui: Jobs, owner: AudioOwner) => jobAt(d, ui, (c) => c.for === 'sound_plan' && same(c.owner, owner))
export const readingsJobId = (d: ProductionDocument, ui: Jobs, cueId: Id) => jobAt(d, ui, (c) => c.for === 'readings' && c.cueId === cueId)
export const reviewJobId = (d: ProductionDocument, ui: Jobs, owner: AudioOwner) => jobAt(d, ui, (c) => c.for === 'sound_review' && same(c.owner, owner))

/** One ask at a time: the job already going, else a new one. */
const ask = (deps: SoundDeps, going: string | undefined, op: 'sound_plan' | 'readings' | 'sound_review', input: JobInput, purpose: JobPurpose) =>
  going && isMoving(deps.doc.get(), going) ? Promise.resolve(going) : deps.runner.submit(op, input, [], purpose)

/** Ask for a plan of the ad's sound. */
export async function sendPlan(deps: SoundDeps, ui: Jobs, owner: AudioOwner, brief: SoundBrief): Promise<string> {
  if (!brief.lines.length && !brief.shots?.length) throw new Error('There is nothing to plan from yet. Write a line first.')
  return ask(deps, planJobId(deps.doc.get(), ui, owner), 'sound_plan', { soundPlan: brief }, { for: 'sound_plan', owner })
}

/** Ask for up to three other ways to say a line. */
export async function sendReadings(deps: SoundDeps, ui: Jobs, cueId: Id, scene?: string): Promise<string> {
  const d = deps.doc.get()
  const cue = d.audio_cues?.[cueId]
  if (!cue?.text.trim()) throw new Error('Write the line first.')
  const lines = linesOf(d, cue.owner)
  const i = lines.findIndex((c) => c.id === cueId)
  const about = cue.voice_id ? d.voices?.[cue.voice_id]?.about : undefined
  const before = lines[i - 1]?.text.trim().slice(-1000)
  const after = lines[i + 1]?.text.trim().slice(0, 1000)
  return ask(deps, readingsJobId(d, ui, cueId), 'readings', { reading: {
    text: cue.text.trim(), ...(cue.who ? { who: cue.who } : {}), ...(scene?.trim() ? { scene: scene.trim().slice(0, 1500) } : {}), ...(about ? { voice: about.slice(0, 500) } : {}),
    ...(before ? { before } : {}), ...(after ? { after } : {}), ...(cue.note ? { note: cue.note } : {}),
  } }, { for: 'readings', cueId })
}

const reviewCues = (d: ProductionDocument, owner: AudioOwner) => inOrder(d, owner).slice(0, 200).map((c) => {
  const long = c.kind === 'line' ? soundOf(d, c)?.duration_s : c.length_s ?? soundOf(d, c)?.duration_s
  return { id: c.id, kind: c.kind, text: c.text, ...(c.who ? { who: c.who } : {}), ...(c.at_s !== undefined ? { atS: c.at_s } : {}), ...(long ? { lengthS: long } : {}), ...(c.gain_db ? { gainDb: c.gain_db } : {}) }
})

/** Ask for a review of the sound, from its words and what the last check measured. */
export async function sendReview(deps: SoundDeps, ui: Jobs, owner: AudioOwner, brief: SoundBrief, found: MixFound | undefined): Promise<string> {
  if (!found?.current) throw new Error('Check the sound first: the review reads what the check measured.')
  const d = deps.doc.get()
  const takes = linesOf(d, owner).flatMap((c) => { const t = takesOfCue(d, c.id).find((x) => x.id === c.pick); return t?.check ? [{ cueId: c.id, check: { ok: t.check.ok, missed: t.check.missed, added: t.check.added } }] : [] })
  return ask(deps, reviewJobId(d, ui, owner), 'sound_review', { soundReview: { ad: brief, cues: reviewCues(d, owner), report: found.mix.report, ...(takes.length ? { takes } : {}) } }, { for: 'sound_review', owner })
}

// ── What came back ──

type Answered = 'soundPlan' | 'readings' | 'soundReview'
/** The newest answer of one kind this browser has for `match`, not put away: its job's id. */
function answered(d: ProductionDocument, ui: Jobs, what: Answered, match: (p: JobPurpose) => boolean): string | undefined {
  return Object.values(d.jobs).filter((j) => ui.jobs[j.id]?.[what] && !ui.jobs[j.id].putAway && (() => { const p = purposeOf(j); return !!p && match(p) })())
    .sort((a, b) => (a.created_at < b.created_at ? 1 : -1))[0]?.id
}

export interface PlanItem {
  id: string
  group: 'Voices' | 'Sounds' | 'Silences' | 'Music'
  title: string
  where?: string
  why?: string
  /** What accepting it adds. Neither: it is advice, with nothing to add. */
  add?: NewCue & { afterLine: number }
  /** The lines it says how to say: accepted, they get `note`. */
  direct?: { cueIds: Id[]; note: string }
  added: boolean
}
export interface PlanFound { jobId: string; items: PlanItem[]; current: boolean }

const afterWords = (n: number, lines: SoundBrief['lines']) => (n <= 0 || !lines.length ? 'before the first line' : `after “${lines[Math.min(n, lines.length) - 1].text.slice(0, 40)}”`)

/** The line cue a plan's line is now: the same words, at the same place when two say them. */
function cueOfLine(d: ProductionDocument, owner: AudioOwner, sent: SoundBrief, n: number): AudioCue | undefined {
  const want = sent.lines[Math.min(n, sent.lines.length) - 1]
  if (!want) return undefined
  const now = linesOf(d, owner)
  const nth = sent.lines.slice(0, Math.min(n, sent.lines.length)).filter((l) => sameWords(l.text, want.text)).length
  return now.filter((c) => sameWords(c.text, want.text))[nth - 1]
}

/** Where a sound of the plan starts in a film: its own time, its shot's, or the end of the line it follows. */
function startOf(d: ProductionDocument, owner: AudioOwner, sent: SoundBrief, x: { atS?: number; shotId?: string; afterLine: number }): number {
  if (x.atS !== undefined) return x.atS
  const shot = sent.shots?.find((s) => s.id === x.shotId)
  if (shot?.atS !== undefined) return shot.atS
  if (x.afterLine <= 0) return 0
  const cue = cueOfLine(d, owner, sent, x.afterLine)
  const line = sent.lines[Math.min(x.afterLine, sent.lines.length) - 1]
  return cue ? (cue.at_s ?? 0) + (soundOf(d, cue)?.duration_s ?? spokenSeconds(cue.text)) : line ? (line.atS ?? 0) + spokenSeconds(line.text) : 0
}

/** The plan as a list to accept from. Its sounds that are in the ad already say so. */
export function planItems(d: ProductionDocument, owner: AudioOwner, sent: SoundBrief, plan: SoundPlan): PlanItem[] {
  const film = owner.kind === 'video'
  const all = cues(d, owner)
  // A person's own sound is in the ad when a sound of it plays the file.
  const isIn = (c: SoundPlan['cues'][number]) => (c.mediaId ? all.some((x) => x.media_id === c.mediaId) : has(c.kind, c.text))
  const fileOf = (c: SoundPlan['cues'][number]) => (c.mediaId ? sent.files?.find((f) => f.id === c.mediaId) : undefined)
  const titleOf = (c: SoundPlan['cues'][number]) => { const f = fileOf(c); return f ? `Your file ${f.name}` : c.text }
  const has = (kind: AudioCue['kind'], text: string) => all.some((c) => c.kind === kind && c.text.trim() === text.trim())
  // In a film a sound put on a shot says which: that is where it goes.
  const whereOf = (c: SoundPlan['cues'][number]) => { const n = film && c.atS === undefined ? (sent.shots ?? []).findIndex((x) => x.id === c.shotId) + 1 : 0; return n ? `on shot ${n}` : afterWords(c.afterLine, sent.lines) }
  const place = (x: SoundPlan['cues'][number]): NewCue & { afterLine: number } => ({
    kind: x.kind, text: fileOf(x)?.about ?? x.text, afterLine: x.afterLine, ...(x.mediaId ? { mediaId: x.mediaId } : {}), ...(film ? { atS: startOf(d, owner, sent, x) } : {}), ...(x.lengthS ? { lengthS: x.lengthS } : x.kind === 'pause' ? { lengthS: 1 } : {}),
    ...(!film && (x.under ?? (x.kind === 'ambience' || x.kind === 'music')) ? { under: true } : {}),
  })
  const quiet = (n: number) => { const c = cueOfLine(d, owner, sent, n); const i = c ? all.findIndex((y) => y.id === c.id) : -1; return all[i + 1]?.kind === 'pause' }
  return [
    ...plan.casting.map((c, i): PlanItem => {
      const said = linesOf(d, owner).filter((l) => (l.who ?? 'Voice-over').toLowerCase() === c.who.toLowerCase() && !l.locked)
      const free = said.filter((l) => !l.note && !l.performed)
      return { id: `voice-${i}`, group: 'Voices', title: `${c.who}: ${c.about}`, ...(c.direction ? { why: c.direction } : {}),
        ...(c.direction && free.length ? { direct: { cueIds: free.map((l) => l.id), note: c.direction } } : {}), added: !!c.direction && said.some((l) => l.note === c.direction) }
    }),
    // A pause is a radio ad's: a film's sounds have times of their own.
    ...plan.cues.filter((c) => !(film && c.kind === 'pause') && c.kind !== 'music').map((c, i): PlanItem => ({
      id: `cue-${i}`, group: c.kind === 'pause' ? 'Silences' : 'Sounds', title: c.kind === 'pause' ? 'A pause' : titleOf(c), where: whereOf(c), why: c.purpose, add: place(c), added: c.kind === 'pause' ? quiet(c.afterLine) : isIn(c),
    })),
    ...plan.silence.map((s, i): PlanItem => ({
      id: `silence-${i}`, group: 'Silences', title: film ? 'Leave it quiet' : 'A pause', where: afterWords(s.afterLine, sent.lines), why: s.why,
      ...(film ? {} : { add: { kind: 'pause' as const, text: '', lengthS: 1, afterLine: s.afterLine } }), added: !film && quiet(s.afterLine),
    })),
    ...(plan.music.use ? [{
      id: 'music', group: 'Music' as const, title: plan.music.brief, where: 'under all of it', ...(plan.music.why ? { why: plan.music.why } : {}),
      add: { kind: 'music' as const, text: plan.music.brief, lengthS: sent.lengthS, afterLine: 0, ...(film ? { atS: 0 } : { under: true }) }, added: has('music', plan.music.brief),
    }] : [{ id: 'music', group: 'Music' as const, title: 'No music', ...(plan.music.why ? { why: plan.music.why } : {}), added: false }]),
    // Music that comes in at its own moment, beside the bed.
    ...plan.cues.filter((c) => c.kind === 'music' && !(plan.music.use && c.text.trim() === plan.music.brief.trim())).map((c, i): PlanItem => ({
      id: `music-${i}`, group: 'Music', title: titleOf(c), where: whereOf(c), why: c.purpose, add: place(c), added: isIn(c),
    })),
  ]
}

/** The last plan of an ad, if this browser has one that was not put away. */
export function planFound(d: ProductionDocument, ui: Jobs, owner: AudioOwner): PlanFound | undefined {
  const jobId = answered(d, ui, 'soundPlan', (p) => p.for === 'sound_plan' && same(p.owner, owner))
  const kept = jobId ? ui.jobs[jobId] : undefined
  const sent = kept?.request?.input.soundPlan
  if (!jobId || !kept?.soundPlan || !sent) return undefined
  const now = linesOf(d, owner)
  // Planned from the script, before any line was a sound: still right.
  const current = !now.length || (now.length === sent.lines.length && now.every((c, i) => sameWords(c.text, sent.lines[i].text)))
  return { jobId, items: planItems(d, owner, sent, kept.soundPlan), current }
}

/** Put the accepted parts of a plan into the ad, in one undo step. Nothing is made. Resolves the new sounds' ids. */
export async function acceptPlan(store: DocumentStore, ui: Jobs, owner: AudioOwner, jobId: string, ids: ReadonlySet<string>): Promise<Id[]> {
  const kept = ui.jobs[jobId]
  const sent = kept?.request?.input.soundPlan
  if (!kept?.soundPlan || !sent) throw new Error('This plan is not here any more. Plan the sound again.')
  const pick = planItems(store.get(), owner, sent, kept.soundPlan).filter((x) => ids.has(x.id) && !x.added && (x.add || x.direct))
  if (!pick.length) return []
  const made: Id[] = []
  await updateDoc(store, (d) => {
    // Several after the same line stay in the plan's order; the bed is first, so all of it plays over.
    const last = new Map<number, Id>()
    for (const { add } of [...pick].sort((a, b) => Number(b.id === 'music') - Number(a.id === 'music'))) {
      if (!add) continue
      const { afterLine, ...cue } = add
      const at = Math.min(Math.max(0, afterLine), sent.lines.length)
      const after = last.get(at) ?? (at ? cueOfLine(d, owner, sent, at)?.id : null)
      const [id] = putCues(d, owner, [{ ...cue, ...(after !== undefined ? { after } : {}) }])
      last.set(at, id)
      made.push(id)
    }
    for (const { direct } of pick) for (const id of direct?.cueIds ?? []) { const c = d.audio_cues?.[id]; if (c) c.note = direct!.note.slice(0, 500) }
  }, `add ${pick.length} ${pick.length === 1 ? 'part' : 'parts'} of the sound plan`)
  return made
}

export interface Reading { label: string; performed: string; why?: string }
/** The last readings of a line, if they are of the words it has now. */
export function readingsFound(d: ProductionDocument, ui: Jobs, cueId: Id): { jobId: string; readings: Reading[] } | undefined {
  const jobId = answered(d, ui, 'readings', (p) => p.for === 'readings' && p.cueId === cueId)
  const cue = d.audio_cues?.[cueId]
  const readings = jobId && cue ? ui.jobs[jobId].readings!.filter((r) => sameWords(cue.text, r.performed)).slice(0, 3) : []
  return jobId && readings.length ? { jobId, readings } : undefined
}

/** Have a line said as one of its readings: the take that already says it so, else a new one is made. */
export async function takeReading(deps: SoundDeps, ui: Jobs, cueId: Id, performed: string, lengthS?: number): Promise<void> {
  await setPerformed(deps.doc, cueId, performed)
  const have = takesOfCue(deps.doc.get(), cueId).find((t) => t.performed === performed)
  if (have) await pickTake(deps.doc, have.id)
  else await sendCue(deps, ui, cueId, lengthS)
}

export interface ReviewFound { jobId: string; fixes: { cueId: Id; fix: string; why?: string }[]; verdict?: string; current: boolean }
/** The last review of an ad: its fixes for sounds still there, and whether the sounds are still what it read. */
export function reviewFound(d: ProductionDocument, ui: Jobs, owner: AudioOwner): ReviewFound | undefined {
  const jobId = answered(d, ui, 'soundReview', (p) => p.for === 'sound_review' && same(p.owner, owner))
  const kept = jobId ? ui.jobs[jobId] : undefined
  if (!jobId || !kept?.soundReview) return undefined
  const { fixes, verdict } = kept.soundReview
  return { jobId, fixes: fixes.filter((f) => d.audio_cues?.[f.cueId]).slice(0, 5), ...(verdict ? { verdict } : {}), current: JSON.stringify(kept.request?.input.soundReview?.cues) === JSON.stringify(reviewCues(d, owner)) }
}
