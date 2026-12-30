// What was heard in a recording (features/audio-inputs.clan): its words, one line a turn, and the listening sheet Claude
// reads. Cutting a sheet to a room and taking its words out are the relay's rules too (relay/hearing.py; both are tested on
// contracts/examples/heard-cut.json). A person's correction is made in the words and in the sheet at once, so Claude never
// reads the old ones. Pure.

import type { MediaHeard, ProductionDocument } from '../contracts/types'
import { refsList } from '../model/selectors'

const LEFT_OUT = /^\((\d+) more turns were left out\.\)$/
const leftOut = (n: number) => `(${n} more turns were left out.)`
/** A turn of the sheet: `0.4-4.6 Speaker 1: "Hi." (2.0 words a second)`. */
const TURN = /^(\d+\.\d-\d+\.\d Speaker \d+): "(.*)" \((.*)\)$/
const SAID = /^(Speaker \d+): (.*)$/

/** A sheet within `limit` characters: its first and last line stay, whole turns are left out from the end, said how many.
 *  '' when not even one turn fits. */
export function cutTurns(sheet: string, limit: number): string {
  if (sheet.length <= limit) return sheet
  const lines = sheet.split('\n')
  if (lines.length < 3) return ''
  let body = lines.slice(1, -1)
  const already = LEFT_OUT.exec(body.at(-1)!)
  if (already) body = body.slice(0, -1)
  for (let n = body.length - 1; n > 0; n--) {
    const out = [lines[0], ...body.slice(0, n), leftOut(Number(already?.[1] ?? 0) + body.length - n), lines.at(-1)].join('\n')
    if (out.length <= limit) return out
  }
  return ''
}

/** The words' first turns within `limit` characters, and how many were left out. */
export function firstTurns(text: string, limit: number): string {
  const out = cutTurns(`\n${text}\n`, limit)
  return out.trim()
}

/** The sheet with every spoken word taken out: a recording to make it like gives its shape, never words to copy. */
export function shapeOnly(sheet: string): string {
  const seen = new Map<string, string>()
  return sheet.split('\n').map((line) => {
    const m = TURN.exec(line)
    if (!m) return line.replace(/^Unsure of the words: .*(?=Not heard:)/, '')
    const [, who, said, how] = m
    const key = (said.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []).join(' ')
    const hints = [`${said.split(/\s+/).filter(Boolean).length} words`, ...(/\?['\s]*$/.test(said) ? ['a question'] : []), ...(seen.has(key) ? [`the same words as at ${seen.get(key)}`] : [])]
    if (!seen.has(key)) seen.set(key, who.split('-')[0])
    return `${who} speaks: ${hints.join(', ')} (${how.replace(/pause after '.*?'(?=, |$)/g, 'pause inside')})`
  }).join('\n')
}

/** Its turns as a person reads them. */
export function turnsOf(h: Pick<MediaHeard, 'text'>): { who: string; said: string }[] {
  return h.text.split('\n').flatMap((l) => { const m = SAID.exec(l); return m ? [{ who: m[1], said: m[2] }] : [] })
}
/** How many turns the words were cut by, when it was a long one. */
export const turnsLeftOut = (h: Pick<MediaHeard, 'text'>): number => Number(LEFT_OUT.exec(h.text.split('\n').at(-1) ?? '')?.[1] ?? 0)

const TEXT_MAX = 60000
/** Words as a line holds them: one line, and never a quote mark that would end the sheet's own. */
const line = (s: string) => s.replace(/["“”]/g, "'").replace(/\s+/g, ' ').trim()
const kept = (h: MediaHeard, next: Pick<MediaHeard, 'text' | 'sheet'>): MediaHeard | null =>
  next.text.length > TEXT_MAX || next.sheet.length > TEXT_MAX ? null : { ...h, ...next, corrected: true }

/** One turn's words put right, in the words and in the sheet. Null: nothing to change, or too long to keep. */
export function correctTurn(h: MediaHeard, turn: number, words: string): MediaHeard | null {
  const said = line(words)
  if (!said || turnsOf(h)[turn] === undefined || said === turnsOf(h)[turn].said) return null
  const put = (text: string, is: RegExp, as: (m: RegExpExecArray) => string) => {
    let i = -1
    return text.split('\n').map((l) => { const m = is.exec(l); return m && ++i === turn ? as(m) : l }).join('\n')
  }
  return kept(h, { text: put(h.text, SAID, (m) => `${m[1]}: ${said}`), sheet: put(h.sheet, TURN, (m) => `${m[1]}: "${said}" (${m[3]})`) })
}

const whole = (name: string) => new RegExp(`(?<![\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'gu')

/** A name checked by a person: put right everywhere it was heard, and no longer asked about. The same name: it was right. */
export function checkName(h: MediaHeard, name: string, right: string): MediaHeard | null {
  const to = line(right)
  if (!to) return null
  const check = (h.check ?? []).filter((n) => n !== name)
  // The listener's doubt about it goes too: the person has said what it is.
  const parts = new Set(name.toLowerCase().split(' '))
  const sure = h.sheet.replace(/Unsure of the words: (.*?)\. (?=Not heard:)/, (_all, list: string) => {
    const left = list.split(', ').filter((w) => !parts.has(w.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')))
    return left.length ? `Unsure of the words: ${left.join(', ')}. ` : ''
  })
  const swap = (t: string) => (to === name ? t : t.replace(whole(name), () => to))
  const next = kept(h, { text: swap(h.text), sheet: swap(sure) })
  if (!next) return null
  if (check.length) next.check = check
  else delete next.check
  if (to === name && !h.corrected) delete next.corrected
  return next
}

/** The project's names, sent with a recording so they are spelled right: its brands, people and products, and who speaks in
 *  its script. At most 50, each as the contract takes it. */
export function namesOf(d: ProductionDocument): string[] {
  const all = [
    ...Object.values(d.brand_clans ?? {}).flatMap((b) => [b.client?.name, b.title]),
    ...refsList(d).filter((r) => r.role === 'character' || r.role === 'product' || r.role === 'logo').map((r) => r.label),
    ...Object.values(d.beats ?? {}).map((b) => b.speaker),
  ]
  const out = new Map<string, string>()
  for (const x of all) {
    const name = (x ?? '').replace(/[<>{}[\]\\]/g, ' ').replace(/\s+/g, ' ').trim()
    if (name && name.length <= 50 && name.split(' ').length <= 5 && !out.has(name.toLowerCase())) out.set(name.toLowerCase(), name)
  }
  return [...out.values()].slice(0, 50)
}
