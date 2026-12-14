// What a box's Make sends of the media linked into its shot (features/pt-media-inputs.clan, part 2; mock pt-media-inputs-v1
// 07, 07b, 09b-d): each motion and voice as itself or as words on the model the box shows, what stops it there, and the
// model that takes them all ("Use WAN 3"). A box of several shots made as one take sends none of them as themselves yet.

import type { Config, ModelChoice, ProductionDocument } from '../contracts/types'
import { autoOffered, modelLabel } from '../capabilities'
import { lineTag, secs, sendPlan, type SendPlan } from '../jobs/mediaSend'
import { selectedFrame } from '../jobs/frames'
import { startPicture } from '../jobs/startFrame'
import type { TrayRow } from '../ui/MakeTray'
import type { Box } from './model'

export interface BoxMedia extends SendPlan {
  /** No model picked and Auto on: the relay picks, and may switch to the taker with its reason in History. */
  auto: boolean
  /** The model the box shows (a pick, else the routed one) by name. */
  label?: string
}

/** The media facts of a box of one shot; undefined when no motion or voice reaches it. */
export function boxMedia(doc: ProductionDocument, b: Pick<Box, 'shotIds' | 'together'>, model: ModelChoice | undefined, picked: ModelChoice | undefined, config: Config): BoxMedia | undefined {
  if (b.shotIds.length !== 1) return undefined
  const id = b.shotIds[0]
  const hasFrame = !!selectedFrame(doc, id) || !!startPicture(doc, id)
  const plan = sendPlan(doc, id, model, hasFrame, { config, words: !!(doc.shots[id]?.action ?? '').trim() })
  if (!plan.lines.length) return undefined
  return { ...plan, auto: !picked && autoOffered('clip', config), ...(model ? { label: modelLabel(model.provider, model.model) ?? model.model } : {}) }
}

/**
 * What a box on Auto sends when its media has a taker (the tray says "Auto · WAN 3", final live test 2026-12-12): the one
 * model that takes it, by name; several, none, so the relay's Auto picks one of them with its reason in History. Undefined
 * when the box is not on Auto or nothing would switch: it sends the model it shows, as before.
 */
export function autoSend(m: BoxMedia | undefined): { choice?: ModelChoice } | undefined {
  if (!m?.auto || !m.taker) return undefined
  const takers = m.takers ?? [m.taker]
  return takers.length === 1 ? { choice: { provider: m.taker.provider, model: m.taker.model } } : {}
}

/** The tray's rows for the media (mock 07, 07b): file · use · window, and how it goes. */
export function mediaTrayRows(m: BoxMedia): TrayRow[] {
  // On Auto with a taker, the clip goes on the taker: its lines go as themselves.
  const onTaker = m.auto && !!m.taker
  return m.lines.map((x) => {
    const itself = x.itself || onTaker
    // Where the model cannot take it: a motion as its card and up to 3 stills from its window, offered to Claude (jobs/candidates
    // motionStillCandidates); a voice as the person's typed line.
    const at = (x.m.media.stills ?? []).filter((s) => s.at_s >= x.m.window.inS - 0.01 && s.at_s <= x.m.window.outS + 0.01)
    const three = (at.length <= 3 ? at : [at[0], at[Math.floor((at.length - 1) / 2)], at[at.length - 1]]).map((s) => s.at_s.toFixed(1))
    const stills = x.m.use === 'motion' && !itself ? three.length : 0
    const detail = itself ? undefined : x.m.use === 'motion' ? (three.length ? `The card, and stills at ${three.slice(0, -1).join(', ')}${three.length > 1 ? ' and ' : ''}${three.at(-1)} s` : 'The card') : x.m.media.words?.text?.trim() ? `“${x.m.media.words.text.trim()}” as the line` : 'Its name and length: no words typed'
    return {
      key: `media:${x.m.media.id}`, label: `${x.m.media.file_name} · ${x.m.use} · ${secs(x.m.window.inS).replace(' s', '')}–${secs(x.m.window.outS)}`,
      ...(detail ? { detail } : {}), tag: itself ? 'goes as itself' : lineTag({ ...x, itself }, stills), tone: itself ? 'itself' : 'words',
    } satisfies TrayRow
  })
}

/** The words of the note under the rows: Auto's switch (mock 07) or a picked model that cannot take the file (07b). */
export function mediaNote(m: BoxMedia): { kind: 'auto' | 'picked'; head: string; text: string } | undefined {
  if (!m.taker || !m.lines.some((x) => !x.itself)) return undefined
  const kinds = [...new Set(m.lines.filter((x) => !x.itself).map((x) => x.m.use))]
  const what = kinds.length > 1 ? 'the motion and the voice' : kinds[0] === 'motion' ? 'the motion' : 'the voice'
  const shown = m.label ?? 'this model'
  // The files go as themselves; one goes as itself (final click-through 2026-12-12: "WAN 3 takes the motion themselves").
  const self = kinds.length > 1 ? 'themselves' : 'itself'
  if (m.auto) {
    const names = (m.takers ?? [m.taker]).map((t) => t.label)
    // One model takes them (beside a frame, WAN 3): Auto makes it there. Several (a clip from words): the Director agent picks one of them.
    if (names.length === 1) return { kind: 'auto', head: `Auto: ${m.taker.label} for this shot`, text: `, not ${shown}. ${m.taker.label} takes ${what} ${self}; ${shown} would get only words${kinds.includes('motion') ? ' and 3 stills' : ''}.` }
    const or = `${names.slice(0, -1).join(', ')} or ${names.at(-1)}`
    return { kind: 'auto', head: `Auto: ${or} for this shot`, text: `, not ${shown}: they take ${what} ${self}; ${shown} would get only words${kinds.includes('motion') ? ' and 3 stills' : ''}. The Director agent picks one.` }
  }
  return { kind: 'picked', head: `${shown} can't take the ${kinds.includes('motion') ? 'video' : 'voice'} itself:`, text: ` it goes as words${kinds.includes('motion') ? ' and 3 stills' : ''}${kinds.length > 1 ? ', and the voice as your typed line' : ''}. ${m.taker.label} takes ${kinds.length > 1 ? 'both' : 'it'}. You picked ${shown}, so it stays.` }
}
