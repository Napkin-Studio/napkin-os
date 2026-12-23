// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The Decisions panel's words (features/decisions-panel-plain.clan). The host
// sends the story's structure (`/story`); every sentence a person reads is
// written here, one pattern for every line:
//
//   [who]  [did what, past tense, plain words]
//          [one line: the detail that matters]
//          Changed: [the parts, by name]
//
// who is "You", the person's name, or the agent by its role ("Brief agent",
// from roles.js). No ids, no system words, never "changed the document".

import type { StoryPartEvent, StoryRow, StoryStep, StoryView, StoryWho } from '../../../host'
import { roles } from '../../agents/engine'
import { personName } from '../words'

export interface Line {
  who: string
  what: string
  detail: string
  person: boolean
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** The name a line starts with: "You", a person's name, or the agent's role. */
export function nameOf(who: StoryWho, agent: string, action: string, kind?: string, polarity?: 'good' | 'bad'): string {
  if (who.kind === 'person') return who.you ? 'You' : personName(who.name)
  const role = roles.ofDecision({ agent: agent || who.id, action, kind, polarity })
  if (role) return roles.name(role)
  if (/^research/.test(action)) return roles.name('research')
  return 'The agents'
}

/** "Brief agent" for a step's agent; "Review agent" for a verdict. */
function stepName(s: StoryStep): string {
  const polarity = s.step === 'flag' ? 'bad' : s.step === 'pass' ? 'good' : undefined
  return nameOf(s.who, s.agent, s.step === 'flag' || s.step === 'pass' ? 'judge' : s.step, polarity ? 'verdict' : undefined, polarity)
}

/** An agent's recorded sentence without its machine prefixes. */
export function clean(text: string | undefined): string {
  if (!text) return ''
  return text
    .replace(/^(The client's words, written out|From the facts|The client wrote it|Rewritten on the Review agent's note):\s*/i, '')
    .replace(/\bthe the\b/gi, 'the')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Part names in a sentence: "audience, barrier and job". */
export function listOf(names: string[], max = 6): string {
  const ns = names.map(n => n.replace(/^(Objectives|Desired response) › /, '').toLowerCase())
  if (ns.length <= 1) return ns[0] ?? ''
  const shown = ns.slice(0, max)
  const more = ns.length - shown.length
  if (more > 0) return `${shown.join(', ')} and ${more} more`
  return `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`
}

/** What the row's parts are called on its Changed line. */
export function changedOf(r: StoryRow, total: number): string[] {
  if (r.step === 'lock' || r.step === 'unlock' || r.step === 'used') return ['The document']
  if (!r.parts.length) return []
  if (total >= 3 && r.parts.length >= total) return [`All ${total} parts`]
  return r.parts.map(p => p.label)
}

/** Context a row's words depend on: the rows before it. */
export interface Before {
  locks: number
  /** The last person row before this one answered questions. */
  afterAnswers: boolean
}

export function beforeOf(rows: StoryRow[], i: number): Before {
  let locks = 0
  let afterAnswers = false
  for (let j = 0; j < i; j++) {
    if (rows[j].step === 'lock') locks++
    if (rows[j].who.kind === 'person') afterAnswers = rows[j].step === 'answer'
  }
  return { locks, afterAnswers }
}

/** A row in words. `noun` is the document's kind ("brief"). */
export function lineOf(r: StoryRow, noun: string, before: Before): Line {
  const who = nameOf(r.who, r.agent, r.action, r.kind)
  const person = r.who.kind === 'person'
  const t = r.tally
  const n = (k: string) => t[k] ?? 0
  let what: string
  let detail = ''
  if (person) {
    switch (r.step) {
      case 'start':
        what = /brief_input/.test(r.action) ? 'wrote the ask' : `started the ${noun}`
        detail = r.prompt ? 'Open to read the prompt.' : ''
        break
      case 'answer':
        what = r.n === 1 ? 'answered a question' : `answered ${r.n} questions`
        detail = r.n === 1 ? clean(r.text) : r.repeats ? `${plural(r.repeats, 'question was', 'questions were')} asked twice.` : 'Open to see each question and answer.'
        break
      case 'lock':
        what = before.locks ? `locked the ${noun} again` : `locked the ${noun}`
        detail = 'Any change from here makes a new version.'
        break
      case 'unlock':
        what = `unlocked the ${noun}`
        detail = /unlocked to change it|^$/i.test(r.text ?? '') ? '' : clean(r.text)
        break
      case 'used':
        what = r.used_in ? `used the ${noun} in ${r.used_in}` : `used the ${noun} in another document`
        break
      case 'agree':
        what = 'checked a finding and agreed with it'
        break
      case 'disagree':
        what = 'checked a finding and disagreed with it'
        break
      case 'attach':
        what = 'linked another document in'
        break
      case 'detach':
        what = 'removed a linked document'
        break
      case 'spinoff':
        what = `made a new document from this ${noun}`
        break
      default:
        what = r.parts.length ? `changed the ${listOf(r.parts.map(p => p.label))}` : `changed the ${noun}`
        detail = r.n > 1 ? plural(r.n, 'change') + '.' : ''
    }
    return { who, what, detail, person }
  }
  switch (r.step) {
    case 'draft': {
      what = r.run === 0 ? `drafted the ${noun}` : before.afterAnswers ? `redrafted the ${noun} with your answers` : `redrafted the ${noun}`
      const parts = plural(r.written, 'part')
      detail = n('flag') ? `Wrote ${parts}. The Review agent sent ${n('flag') === 1 ? '1 back and it was' : `${n('flag')} back and they were`} rewritten.` : `Wrote ${parts}.`
      break
    }
    case 'rewrite':
      what = n('flag') ? `fixed ${plural(r.written, 'part')}` : `rewrote ${plural(r.written, 'part')}`
      detail = n('flag') ? `After the Review agent's ${plural(n('flag'), 'note')}.` : ''
      break
    case 'research':
      what = 'researched'
      detail = `${plural(n('research'), 'round')} of research.`
      break
    case 'build':
      what = `built the ${noun}`
      break
    case 'extract':
      what = 'read what you sent'
      detail = r.parts.length ? `Took the client's words for ${plural(r.parts.length, 'part')}.` : ''
      break
    case 'questions':
      what = 'listed questions only the client can answer'
      break
    case 'flag':
      what = `sent ${plural(n('flag'), 'part')} back`
      break
    case 'pass':
      what = `checked ${plural(Math.max(1, r.parts.length), 'part')}`
      break
    case 'finding':
      what = `suggested ${plural(n('finding'), 'finding')}`
      break
    case 'start':
      what = `started the ${noun}`
      break
    case 'spinoff':
      what = `made this ${noun} from another document`
      break
    case 'attach':
      what = 'linked another document in'
      break
    default:
      what = r.parts.length ? `changed the ${listOf(r.parts.map(p => p.label))}` : `worked on the ${noun}`
  }
  return { who, what, detail, person }
}

/** One step inside an opened row. */
export function stepLine(s: StoryStep, noun: string): { who: string; text: string; warn: boolean } {
  const who = stepName(s)
  const parts = s.parts.length
  const names = listOf(s.parts)
  const one = s.n === 1 && s.text ? clean(s.text) : ''
  switch (s.step) {
    case 'extract': return { who, text: parts ? `took the client's words for ${plural(parts, 'part')}` : 'read what you sent', warn: false }
    case 'capture': return { who, text: 'read the material and kept its sentences', warn: false }
    case 'score': return { who, text: one || "scored the client's own brief", warn: false }
    case 'research': return { who, text: `found facts to support it (${plural(s.n, 'round')})`, warn: false }
    case 'draft': return { who, text: `wrote ${parts > 1 ? plural(parts, 'part') : names || `the ${noun}`}`, warn: false }
    case 'flag': return { who, text: `sent ${plural(Math.max(parts, 1), 'part')} back${names ? `: ${names}` : ''}`, warn: true }
    case 'rewrite': return { who, text: `rewrote ${parts > 1 ? `those ${parts}` : names || 'it'}`, warn: false }
    case 'pass': return { who, text: `passed ${parts > 1 ? plural(parts, 'part') : names || 'it'}`, warn: false }
    case 'questions': return { who, text: 'listed the questions only the client can answer', warn: false }
    case 'review': return { who, text: `reviewed the whole ${noun}`, warn: false }
    default: return { who, text: one || (names ? `changed the ${names}` : `worked on the ${noun}`), warn: false }
  }
}

/** A part's event in words. */
export function eventLine(e: StoryPartEvent): { who: string; text: string } {
  const polarity = e.step === 'flag' ? 'bad' : e.step === 'pass' ? 'good' : undefined
  const who = nameOf(e.who, e.agent, polarity ? 'judge' : e.step, polarity ? 'verdict' : undefined, polarity)
  const text = {
    extract: "took the client's words",
    draft: 'wrote it',
    rewrite: "rewrote it after the Review agent's note",
    flag: 'sent it back',
    pass: 'passed it',
    answer: 'answered a question',
    start: 'wrote the ask',
    questions: 'listed questions for the client',
  }[e.step] ?? 'changed it'
  return { who, text }
}

/** Two or three sentences that tell the whole story. */
export function summaryOf(story: StoryView, noun: string): string {
  const out: string[] = []
  story.rows.forEach((r, i) => {
    if (!['start', 'draft', 'rewrite', 'answer', 'lock', 'unlock', 'build', 'research', 'used'].includes(r.step)) return
    if (r.step === 'research' && r.who.kind === 'agent' && story.rows.some(x => x.step === 'draft')) return
    const l = lineOf(r, noun, beforeOf(story.rows, i))
    out.push(`${l.who === 'You' ? 'you' : /agent$/.test(l.who) ? `the ${l.who}` : l.who === 'The agents' ? 'the agents' : l.who} ${l.what}`)
  })
  if (!out.length) return ''
  // Join into sentences of up to three clauses.
  const sentences: string[] = []
  for (let i = 0; i < out.length; i += 3) {
    const c = out.slice(i, i + 3)
    const s = c.length === 1 ? c[0] : `${c.slice(0, -1).join(', ')} and ${c[c.length - 1]}`
    sentences.push(s.charAt(0).toUpperCase() + s.slice(1) + '.')
  }
  return sentences.slice(0, 4).join(' ')
}

/** The state card's two words and line. */
export function stateOf(story: StoryView, calls: number, noun: string): { kind: 'locked' | 'ready' | 'blocked'; big: string; line: string } {
  const locked = !!story.lock.locked && !story.lock.reopened?.length
  if (locked) {
    const last = [...story.rows].reverse().find(r => r.step === 'lock')
    const by = last ? nameOf(last.who, last.agent, last.action) : ''
    return { kind: 'locked', big: 'Locked', line: `${by ? `${by === 'You' ? 'You' : by} locked it${last ? ` at ${hhmm(last.at)}` : ''}. ` : ''}Any change from here makes a new version.` }
  }
  if (story.lock.blockers > 0 || calls > 0) {
    const k = Math.max(story.lock.blockers, calls)
    return { kind: 'blocked', big: "Can't lock yet", line: `${plural(k, 'thing needs', 'things need')} you before the ${noun} can lock.` }
  }
  return { kind: 'ready', big: 'Ready to lock', line: `Nothing stands in the way. Lock the ${noun} when you are happy with it.` }
}

/** "05:31" from a stamp. */
export function hhmm(ts: string): string {
  const m = /T(\d\d:\d\d)/.exec(ts)
  return m ? m[1] : ''
}

/** "Mon 24 Nov" from a stamp. */
export function dayOf(ts: string): string {
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleDateString('en-IE', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).replace(',', '')
}

export function usd(n: number): string {
  return `$${n.toFixed(2)}`
}

/** What a prompt is, as its label says it. */
export function promptLabel(source: 'brief_input' | 'chat' | 'deck', at?: string): string {
  if (source === 'brief_input') return 'The prompt, as pasted in'
  if (source === 'chat') return `The prompt, typed in the chat${at ? ` at ${hhmm(at)}` : ''}`
  return 'The prompt'
}

/** Words for a part's confidence line. */
export function sure(level: string): string {
  return ({ high: 'High', medium: 'Medium', low: 'Low' } as Record<string, string>)[level] ?? level
}

/** Where a part's words came from. */
export function basisWords(basis?: string): string | null {
  if (!basis) return null
  return ({ client: "the client's words", research: 'research facts', assumption: 'a guess, to confirm with the client' } as Record<string, string>)[basis] ?? basis
}
