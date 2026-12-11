// The words of a media file's uses (features/pt-media-inputs.clan part 1; mock pt-media-inputs-v1 05, 05b, 03b, 04). Part 1
// sends every media file as its words and stills; the file itself goes to the models that take it with part 2, and the
// words say so plainly.

import type { CanvasElement } from '../core/canvasAdapter'
import type { LinkRole } from '../core/links'
import type { ProductionDocument } from '../../contracts/types'
import { cardOf } from './nodes'

/** A use's name, as the choices and the link tip say it. */
export const ROLE_WORDS: Partial<Record<LinkRole, string>> = { input: 'input', motion: 'motion', track: 'track', voice: 'voice' }

/** What each use does, in the person's words (mock 05, 05b). `len`: an audio file's length, for its track. */
export function roleWords(role: LinkRole, len?: number): { title: string; does: string; note: string } {
  switch (role) {
    case 'input': return { title: 'Input', does: 'Claude reads its card and may use its stills as pictures', note: 'Every model gets it' }
    case 'motion': return { title: 'Motion', does: 'Move like this: shots copy its camera and pace', note: 'Goes as its card and 3 stills for now; the video itself follows' }
    case 'track': return { title: 'Track', does: `Plays under the film; the film is timed to its ${len !== undefined ? `${(Math.round(len * 10) / 10).toFixed(1)} s` : 'length'}`, note: 'Its words go to the script and the shot plan' }
    case 'voice': return { title: 'Voice', does: 'Speak in this voice', note: 'Goes as your typed words for now; the voice itself follows' }
    default: return { title: role, does: '', note: '' }
  }
}

/** "Film · Morning run", "Storyboard", "Shot 2": the node a link goes into. */
export function targetName(d: ProductionDocument, el: CanvasElement): string {
  const c = cardOf(el)
  const t = c ? (c.kind === 'script' ? d.scripts[c.id]?.title : c.kind === 'storyboard' ? d.storyboards[c.id]?.title : d.videos[c.id]?.title) : undefined
  const word = c ? (c.kind === 'video' ? 'Film' : c.kind === 'script' ? 'Script' : 'Storyboard') : (el.customData as { kind?: string } | undefined)?.kind === 'sketch' ? 'Sketch area' : 'it'
  return t?.trim() && t.trim().toLowerCase() !== word.toLowerCase() ? `${word} · ${t.trim()}` : word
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
