// Radio ads made on the canvas (features/audio-studio.clan): from a script, or as a copy of another. As the other makes
// (make.ts), each is one undo step: the canvas's undo takes the node away, and its cues, takes and links go with it
// (CanvasDocSync.nodes, removeNode); redo brings them back.

import { radioFromScript } from '../../../../clan-store/src'
import type { AudioCue, AudioTake, Link, Radio } from '../../contracts/types'
import { newId } from '../../lib/ulid'
import { putPatches } from '../../radio/edits'
import { radioCues } from '../../radio/radio'
import type { CanvasElement, Pt } from '../core/canvasAdapter'
import { besideBox, newLink, place } from './make'
import { elementOfEnd, newEntity, placeNode, type NodeEnv } from './nodes'

export interface MadeRadio { el: CanvasElement; radioId: string; /** What its Undo chip says. */ label: string }

const clampLength = (s: number | undefined, fallback: number) => (s && s >= 10 ? Math.min(120, Math.round(s)) : fallback)

/** A radio ad beside a script (or centred on `at`), driven by it: named after it, at its length,
 *  with a cue for each line and sound the script has heard. */
export async function makeRadio(env: NodeEnv, scriptId: string, at?: Pt): Promise<MadeRadio> {
  const d = env.doc.get()
  const script = d.scripts[scriptId]
  if (!script) throw new Error('That script is gone.')
  const base = newEntity(d, 'radio').entity as Radio
  const named = script.title?.trim()
  const radio: Radio = { ...base, ...(named && named !== 'Script' ? { title: named.slice(0, 200) } : {}), length_s: clampLength(script.target_s, base.length_s) }
  const link = newLink({ kind: 'script', id: scriptId }, { kind: 'radio', id: radio.id }, 'drives')
  const src = at ? undefined : elementOfEnd(env.canvas.elements(), d, { kind: 'script', id: scriptId })
  const box = src ? besideBox(env.canvas.elements(), src, 'radio') : placeNode(env.canvas, d, 'radio', at).box
  const cues = radioFromScript(d, scriptId, radio.id, { newId })
  const el = await place(env, 'radio', radio, box, [{ link, from: scriptId, to: radio.id }], `make a radio ad from scripts[${scriptId}]`, (x) => { if (cues.length) putPatches(x, cues) })
  return { el, radioId: radio.id, label: 'Radio ad made from Script' }
}

/** A copy of a radio ad beside it: its cues with their takes (the same files), and what is linked into it. */
export async function copyRadio(env: NodeEnv, radioId: string): Promise<MadeRadio> {
  const d = env.doc.get()
  const from = d.radios?.[radioId]
  if (!from) throw new Error('That radio ad is gone.')
  const radio: Radio = { id: newId('rad'), v: 1, field_v: {}, title: `${from.title.slice(0, 190)} copy`, length_s: from.length_s, target: 'radio' }
  const cues: AudioCue[] = []
  const takes: AudioTake[] = []
  for (const c of radioCues(d, radioId)) {
    const id = newId('cue')
    const ids = new Map<string, string>()
    for (const t of Object.values(d.audio_takes ?? {}).filter((x) => x.cue_id === c.id)) {
      const take = { ...structuredClone(t), id: newId('atk'), v: 1, field_v: {}, cue_id: id }
      ids.set(t.id, take.id)
      takes.push(take)
    }
    const { pick, ...rest } = structuredClone(c)
    cues.push({ ...rest, id, v: 1, field_v: {}, owner: { kind: 'radio', id: radio.id }, ...(pick && ids.has(pick) ? { pick: ids.get(pick)! } : {}) })
  }
  const links = Object.values(d.links ?? {}).filter((l) => l.to.kind === 'radio' && l.to.id === radioId)
    .map((l) => ({ link: { ...structuredClone(l), id: newId('link'), v: 1, field_v: {}, to: { kind: 'radio', id: radio.id } } as Link, from: l.from.id, to: radio.id }))
  const src = elementOfEnd(env.canvas.elements(), d, { kind: 'radio', id: radioId })
  const box = src ? besideBox(env.canvas.elements(), src, 'radio') : placeNode(env.canvas, d, 'radio').box
  const el = await place(env, 'radio', radio, box, links, `copy radios[${radioId}]`, (x) => {
    if (cues.length) x.audio_cues ??= {}
    if (takes.length) x.audio_takes ??= {}
    for (const c of cues) x.audio_cues![c.id] = c
    for (const t of takes) x.audio_takes![t.id] = t
  })
  return { el, radioId: radio.id, label: 'Radio ad copied' }
}
