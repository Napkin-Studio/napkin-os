// A layout picture is a guide, never a picture to show (#547). A Set's views are placeholder renders (flat tents, toy
// figures): the storyboard frame is drawn from one, and the video is made from that frame. A joined Film box sent the view
// itself beside the frames, as one more reference, and the finished video cut to it for 1.7 s. So no video job carries a
// layout, whichever path assembled it (jobs/runner.ts submit reads this last, as it does jobs/onePicture.ts): the picture
// goes, and the words that named it say it plainly, because the relay refuses an @name it was given no picture for.

import type { Generation, Id, JobInput, JobInputRef, JobShot, Op, ProductionDocument, Sha256 } from '../contracts/types'
import { MENTION } from '../lib/names'
import { refName, refNamed } from '../model/selectors'

type Doc = ProductionDocument

/** The jobs whose pictures can end up in a film. */
const VIDEO_OPS: ReadonlySet<Op> = new Set<Op>(['clip', 'clip_edit', 'clip_patch'])

/** The refs that are a Set's views, whatever role they were given since. */
function viewRefs(d: Doc): Set<Id> {
  return new Set(Object.values(d.sets ?? {}).flatMap((s) => Object.values(s.views ?? {}).map((v) => v.ref as Id)))
}

/** Whether a reference is a layout guide: a Set's view, or any picture with the role layout. */
export function isLayoutGuide(d: Doc, refId: Id | undefined): boolean {
  return !!refId && (d.refs?.[refId]?.role === 'layout' || viewRefs(d).has(refId))
}

/** Whether a shot's words name a picture a video can use: an @name that is not a layout guide's. */
export function namesVideoPicture(d: Doc, words: string | undefined): boolean {
  for (const m of (words ?? '').matchAll(MENTION)) if (!isLayoutGuide(d, refNamed(d, m[1])?.id)) return true
  return false
}

/** What the words say for a layout once its picture is out: "the Hall exit view", else "the planned view". */
function plainName(d: Doc, r: JobInputRef): string {
  const shot = viewRefs(d).has(r.id) ? r.label?.split(' · ').at(-1)?.trim() : undefined
  return shot ? `the ${shot.replace(/\s+view$/i, '')} view` : 'the planned view'
}

const LAID_OUT = '(?:laid out|framed|composed|staged|blocked|set up)\\s+(?:exactly\\s+)?(?:as|like|from|to match|on)\\s+(?:in\\s+)?'

/** Words with a layout's @name out: the clause that only points at it goes, any other mention is said plainly. */
function sayPlainly(text: string, name: string, plain: string): string {
  const at = `@${name}(?![a-z0-9_-])`
  const out = text
    .replace(new RegExp(`\\s*\\(\\s*${LAID_OUT}${at}\\s*\\)`, 'gi'), '')
    .replace(new RegExp(`[,;]?\\s*${LAID_OUT}${at}`, 'gi'), '')
    .replace(new RegExp(at, 'gi'), plain)
  if (out === text) return text
  const t = out.replace(/^[\s,;.]+/, '').trim() || plain
  return t.charAt(0).toUpperCase() + t.slice(1)
}

/**
 * A video job's input with no layout in it. Not a video job, or nothing to take out: the same input. A Set view given as the
 * video's own first or last frame is refused in words, before anything is paid.
 */
export function withoutLayoutGuides(d: Doc, op: Op, input: JobInput): JobInput {
  if (!VIDEO_OPS.has(op)) return input
  const renders = new Set<Sha256>([...viewRefs(d)].flatMap((id) => d.refs?.[id]?.asset ?? []))
  const last = input.lastFrame && ('asset' in input.lastFrame ? input.lastFrame.asset.sha256 : input.lastFrame.sha256)
  if ((input.image && renders.has(input.image.sha256)) || (last && renders.has(last))) throw new Error(LAYOUT_NOT_A_FRAME)
  const guide = (r: JobInputRef) => r.role === 'layout' || isLayoutGuide(d, r.id) || renders.has(r.asset.sha256)
  const out = [...(input.refs ?? []), ...(input.offered ?? [])].filter(guide)
  // A layout the words name is out of them too, though its picture was never among the refs.
  const named = new Map<string, string>(out.flatMap((r) => (r.name ? [[r.name, plainName(d, r)] as const] : [])))
  for (const r of Object.values(d.refs ?? {})) {
    if (isLayoutGuide(d, r.id)) named.set(refName(r), named.get(refName(r)) ?? plainName(d, { id: r.id, label: r.label } as JobInputRef))
  }
  // A bare @key whose every picture is a layout (@set) stands for nothing a video is sent.
  for (const key of new Set([...named.keys()].map((n) => n.split('_', 1)[0]))) {
    if (Object.values(d.refs ?? {}).every((r) => r.key !== key || isLayoutGuide(d, r.id))) named.set(key, 'the planned layout')
  }
  if (!named.size && !out.length) return input
  const kept = (rs: readonly JobInputRef[] | undefined) => (rs ?? []).filter((r) => !guide(r))
  const plain = (t: string) => [...named].reduce((s, [name, words]) => sayPlainly(s, name, words), t)
  const shot = (s: JobShot): JobShot => ({
    ...s,
    action: plain(s.action),
    ...(s.direction ? { direction: plain(s.direction) } : {}),
    ...(s.direction_condensed ? { direction_condensed: plain(s.direction_condensed) } : {}),
    refs: s.refs.filter((n) => !named.has(n)),
    ...(s.beats ? { beats: s.beats.map((b) => ({ ...b, text: plain(b.text) })) } : {}),
  })
  const { refs: _refs, offered: _offered, ...rest } = input
  const refs = kept(input.refs)
  const offered = kept(input.offered) as NonNullable<JobInput['offered']>
  return {
    ...rest,
    ...(refs.length ? { refs } : {}),
    ...(offered.length ? { offered } : {}),
    ...(input.text ? { text: plain(input.text) } : {}),
    ...(input.shot ? { shot: shot(input.shot) } : {}),
    ...(input.shots ? { shots: input.shots.map(shot) } : {}),
    ...(input.cuts ? { cuts: input.cuts.map((c) => ({ ...c, text: plain(c.text) })) } : {}),
  }
}

/** Said when a layout is given as a video's frame. */
export const LAYOUT_NOT_A_FRAME = 'That picture is a Set view: a plan of the shot, not a finished frame. Draw the shot’s frame from it in the Storyboard, then make the video.'

/**
 * Whether a joined take went out with a layout beside its frames (made before #547). The relay makes a camera or words
 * change, and a Final, from the first take's own request, which only it holds: either would pay for the view again.
 */
export function madeWithLayout(d: Doc, take: Pick<Generation, 'job_id' | 'shot_ids'>): boolean {
  const job = take.job_id ? d.jobs?.[take.job_id] : undefined
  return take.shot_ids.length > 1 && !!job?.inputs?.some((r) => r.kind === 'ref' && isLayoutGuide(d, r.ref))
}
export const MADE_WITH_LAYOUT = 'This take was made with a Set view in it. Press Make on its box for a clean take, then change that one.'
