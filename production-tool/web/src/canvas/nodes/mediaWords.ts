// The words of a media file's uses (features/pt-media-inputs.clan; mock pt-media-inputs-v1 05, 05b, 03b, 04). Motion and a
// voice go as themselves to the models whose capability sheet takes them (part 2), as words (a motion with 3 stills)
// everywhere else.

import type { CanvasElement } from '../core/canvasAdapter'
import type { LinkRole } from '../core/links'
import type { MediaFile, ProductionDocument } from '../../contracts/types'
import { HEAR_MAX_S, TOO_LONG } from '../../doc/media'
import { shotNumber } from '../../model/selectors'
import { cardOf } from './nodes'
import { SHEETS } from '../../contracts/load'

/** The models that take a kind as themselves on some clip ("WAN 3, Hailuo 3, Seedance 2.5"), from the capability sheets. */
export function takers(kind: 'video' | 'audio'): string[] {
  const out: string[] = []
  for (const sheet of Object.values(SHEETS)) for (const m of Object.values(sheet?.models ?? {})) if (m.media?.[kind] && m.maker !== 'napkin' && !out.includes(m.label)) out.push(m.label)
  return out
}
const list = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}` : xs[0] ?? '')

/** A use's name, as the choices and the link tip say it. */
export const ROLE_WORDS: Partial<Record<LinkRole, string>> = { input: 'read it', like: 'make it like this', motion: 'motion', track: 'put it in the ad', voice: 'voice' }

/** The uses a person is offered, in the order they are asked: an audio file is read or copied only where sound is on
 *  (config flags.sound), for that is what writes it down (features/audio-inputs.clan). */
const ORDER: readonly LinkRole[] = ['input', 'like', 'track', 'voice', 'motion']
export function usesOf(m: Pick<MediaFile, 'kind'> | undefined, roles: readonly LinkRole[], sound: boolean): LinkRole[] {
  if (m?.kind !== 'audio') return [...roles]
  return ORDER.filter((r) => roles.includes(r) && (sound || (r !== 'input' && r !== 'like')))
}

/** What a file is sent for, said where the person chooses it. */
const sent = (m: Pick<MediaFile, 'duration_s' | 'heard'>) => (m.heard ? 'Already written down' : m.duration_s > HEAR_MAX_S ? TOO_LONG.replace(/\.$/, '') : 'Sent to ElevenLabs to be written down')

/** What each use does, in the person's words (mock 05, 05b; features/audio-inputs.clan). */
export function roleWords(role: LinkRole, m: Pick<MediaFile, 'kind' | 'duration_s' | 'heard'>, sound = false): { title: string; does: string; note: string } {
  const audio = m.kind === 'audio'
  switch (role) {
    case 'input': return audio ? { title: 'Read it', does: 'What is said in it informs the work', note: sent(m) }
      : { title: 'Input', does: 'Claude reads its card and may use its stills as pictures', note: 'Every model gets it' }
    case 'like': return { title: 'Make it like this', does: 'Copies its structure, pace and feel, never its words or names', note: sent(m) }
    case 'motion': return { title: 'Motion', does: 'Move like this: shots copy its camera and pace', note: `Goes as itself to ${list(takers('video'))}; as words + 3 stills to the others` }
    case 'track': return sound ? { title: 'Put it in the ad', does: 'Plays as it is, and is never made again. You say what it is and when it plays', note: 'Nothing is sent' }
      : { title: 'Put it in the ad', does: `Plays under the film; the film is timed to its ${(Math.round(m.duration_s * 10) / 10).toFixed(1)} s`, note: 'Its words go to the script and the shot plan' }
    case 'voice': return { title: 'Voice', does: 'Speak in this voice', note: `Goes as itself to ${list(takers('audio'))}; others get its words` }
    default: return { title: role, does: '', note: '' }
  }
}

/** "Film · Morning run", "Storyboard", "Shot 2", "Radio ad": a link's end in words. */
export function endWords(d: ProductionDocument, end: { kind: string; id: string }): string {
  if (end.kind === 'shot') return `Shot ${shotNumber(d, end.id) || ''}`.trim()
  const [word, t] = end.kind === 'script' ? ['Script', d.scripts[end.id]?.title] : end.kind === 'storyboard' ? ['Storyboard', d.storyboards[end.id]?.title]
    : end.kind === 'video' ? ['Film', d.videos[end.id]?.title] : end.kind === 'radio' ? ['Radio ad', d.radios?.[end.id]?.title] : end.kind === 'sketch' ? ['Sketch area', undefined] : ['it', undefined]
  return t?.trim() && t.trim().toLowerCase() !== word.toLowerCase() ? `${word} · ${t.trim()}` : word
}

/** The node a link goes into, in words. */
export function targetName(d: ProductionDocument, el: CanvasElement): string {
  return endWords(d, (cardOf(el) ?? el.customData ?? { kind: '', id: '' }) as { kind: string; id: string })
}

/** Keep a floating sheet inside the layer it floats in: moved left or up by what would fall outside (8 px clear). */
export function keepInside(el: HTMLElement | null) {
  const host = el?.offsetParent as HTMLElement | null
  if (!el || !host) return
  const over = (n: number, max: number) => Math.max(0, n - max + 8)
  const left = el.offsetLeft - over(el.offsetLeft + el.offsetWidth, host.clientWidth)
  const top = el.offsetTop - over(el.offsetTop + el.offsetHeight, host.clientHeight)
  el.style.left = `${Math.max(8, left)}px`
  el.style.top = `${Math.max(8, top)}px`
}
