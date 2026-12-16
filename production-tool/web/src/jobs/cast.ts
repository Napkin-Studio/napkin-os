// Who a storyboard's frames show (features/pt-canvas-r2.clan; UAT round 2 R2-4: frames 2-4 copied frame 3, doubled Mia
// and the puppy and changed her hair, because a frame got only @anchor and @previous, as objects).
//
// - A frame sends a character picture only when its shot's words name or imply a person (namesPerson): a named
//   character, an @mention, a spoken line's speaker, or a person word ("a woman", "her hand"). UAT round 3 R3-F1:
//   frame 1 went as "the person from shot 1" into every later frame, so a kettle insert and a wall close were
//   drawn with Maya. That round-2 decision is reversed (features/pt-film-r3.clan).
// - Then: the shot's own named character when it has one; else the project's character the storyboard offers,
//   when it is the only one (its front asked for: moved from offered to required); else a character the person kept from frame 1
//   ("Keep a person from this frame"). Frame 1 itself never goes as an unnamed person: it is the anchor already.
// - "Keep a person from this frame" names frame 1's picture as <name>_front, a character, so every later frame (and
//   the canvas) has it by name.

import type { Id, JobInputRef, JobOfferRef, JobShot, NamedRef, ProductionDocument, Sha256, Shot } from '../contracts/types'
import type { DocumentStore } from '../doc/types'
import { updateDoc } from '../doc/store'
import { cleanKey, nameOf, nameProblem } from '../lib/names'
import { newId } from '../lib/ulid'
import { beatsOf, currentFrame, keyNamed, keysList, refsList, shotSubjects, shotsOf } from '../model/selectors'
import type { Relay } from '../relay'
import { namedInput } from './select'

/** The character kept from a storyboard's first frame (a character ref on that picture), if any. */
export function keptFromFirst(d: ProductionDocument, storyboardId: Id | undefined): NamedRef | undefined {
  const first = shotsOf(d, storyboardId)[0]
  const frame = first ? currentFrame(d, first.id) : undefined
  if (!frame) return undefined
  return refsList(d).find((r) => r.asset === frame.asset && (keyNamed(d, r.key)?.role ?? r.role) === 'character')
}

/** People a shot brings in of their own (PERSON_NOUNS: someone else, unless a character is named). */
const OTHERS = String.raw`wom[ae]n|m[ae]n|girls?|boys?|guys?|lad(?:y|ies)|gentlem[ae]n|persons?|people|someone|somebody|anyone|everyone|child(?:ren)?|kids?|bab(?:y|ies)|toddlers?|teens?|teenagers?|adults?|friends?|flatmates?|roommates?|housemates?|neighbou?rs?|couple|family|mum|mom|dad|mother|father|sisters?|brothers?|wife|husband|partner|customers?|shoppers?|workers?|chef|cook|driver|crowd|audience|strangers?|passers?-?by|colleagues?|guests?`
/** People by role or job (UAT 2026-12-11, #54: "a leader and two colleagues" was read as no one, and the frames came out as
 *  an empty desk). A person is seen; but a role may be the film's own character ("The shopkeeper", #85), so these are not
 *  "someone else" (PERSON_NOUNS) by themselves. Words that also name things (speakers, trainers, servers, models) are left out. */
const ROLES = String.raw`individuals?|humans?|silhouettes?|youths?|elders?|pensioners?|seniors?|couples|families|parents?|grand(?:ma|pa|mother|father|parent|son|daughter|child(?:ren)?)s?|grann(?:y|ies)|aunts?|aunties?|uncles?|cousins?|sons?|daughters?|siblings?|wives|husbands|partners|mums|moms|dads|mothers|fathers|`
  + String.raw`leaders?|co-?workers?|team(?:mates?|s)?|managers?|boss(?:es)?|staff(?:ers?)?|employees?|employers?|owners?|founders?|ceos?|executives?|directors?|supervisors?|interns?|assistants?|receptionists?|secretar(?:y|ies)|clerks?|cashiers?|`
  + String.raw`shopkeepers?|shop ?owners?|shop ?assistants?|retailers?|vendors?|traders?|merchants?|sellers?|salespe(?:rson|ople)|business(?:m[ae]n|wom[ae]n|people|person)|entrepreneurs?|professionals?|consultants?|advis[eo]rs?|analysts?|accountants?|lawyers?|solicitors?|`
  + String.raw`clients?|buyers?|visitors?|patrons?|diners?|passengers?|commuters?|travell?ers?|tourists?|patients?|students?|pupils?|teachers?|tutors?|`
  + String.raw`labourers?|builders?|engineers?|technicians?|mechanics?|electricians?|plumbers?|farmers?|fisherm[ae]n|bakers?|butchers?|chefs|cooks|waiters?|waitress(?:es)?|baristas?|bartenders?|drivers|couriers?|postm[ae]n|cyclists?|joggers?|athletes?|`
  + String.raw`doctors?|nurses?|carers?|caregivers?|officers?|police(?:m[ae]n|wom[ae]n)?|firefighters?|soldiers?|developers?|designers?|artists?|musicians?|singers?|dancers?|actors?|actress(?:es)?|presenters?|narrators?|crowds|audiences|heroes|hero(?:ine)?|villains?`
/** Words that mean a person is seen (or heard in the shot): a person word, a role, a body part of one, or a pronoun. */
const PERSON_WORDS = new RegExp(String.raw`\b(?:${OTHERS}|${ROLES}|she|he|her|his|him|hers|they|them|their|hands?|fingers?|faces?|eyes|lips|mouth|arms?|feet|legs)\b`, 'i')

/** Words that bring in a person of their own: "a flatmate", "the neighbour", "a woman". Unless the shot names a character
 *  too, that person is someone else, never the project's character (UAT round 4, R4-F2: "Behind the thin wall, a flatmate
 *  keeps snoring" drew @maya as the flatmate). Pronouns and body parts ("her hand", "she whispers") are not here: they
 *  carry on with whoever the film is about. */
const PERSON_NOUNS = new RegExp(String.raw`\b(?:${OTHERS})\b`, 'i')

/** Verbs only a person does in a shot ("smiles", "nods", "types"): with one of them the words are about someone, named or
 *  not, so a frame is never told it shows no one (#54: when unsure, the no-one line stays off). */
const PERSON_VERBS = /\b(?:smil(?:es|ing)|laugh(?:s|ing)|grin(?:s|ning)|nod(?:s|ding)|frown(?:s|ing)|wink(?:s|ing)|sigh(?:s|ing)|shrug(?:s|ging)|talk(?:s|ing)|speak(?:s|ing)|chat(?:s|ting)|whisper(?:s|ing)|shout(?:s|ing)|says|saying|tells|asks|answers|replies|explains|listens|greets|hugs|embraces|shakes hands|high-fives|walks|walking|strides|glances|stares|gazes|blinks|typing|types on|leads|presents|pitches|meets|celebrat(?:es|ing))\b/i

/** The people words in a text, by lower case ("shopkeeper", "leader"): what a continuity sheet person can be matched by when a
 *  shot names them by their role (jobs/looks.ts, #85). Pure. */
export function roleWords(text: string): string[] {
  const re = new RegExp(String.raw`\b(?:${OTHERS}|${ROLES})\b`, 'gi')
  return [...new Set([...text.matchAll(re)].map((m) => m[0].toLowerCase()))]
}

/** Crowd words a staging uses for unnamed people in the background (features/pt-storyboard-continuity.clan). */
const CROWD = /\b(?:fans|punters|regulars|drinkers|supporters|spectators|onlookers|revell?ers|bystanders|crowd(?:ed|s)?|packed|full of)\b/i

/** Whether a shot's staging brings people into the picture (features/pt-storyboard-continuity.clan): a person word, a
 *  role, a crowd, or a character's name ("Maya stands at the bar", "@maya at the bar"). */
export function stagingShowsPeople(d: ProductionDocument, staging: string): boolean {
  const plain = staging.replace(/@([a-z0-9]+)(?:_[a-z0-9-]+)?/gi, ' $1 ')
  if (PERSON_WORDS.test(plain) || CROWD.test(plain)) return true
  return keysList(d).some((k) => k.role === 'character' && new RegExp(`\\b${k.key.replace(/[^a-z0-9]/gi, '')}\\b`, 'i').test(plain))
}

/** Whether a staging puts unnamed people in the picture besides the named ones (`named`, as the sheet names them): a
 *  crowd, a person word or a role once their names are taken out ("the bar fills with fans", "a barman behind the bar").
 *  Pronouns and body parts are not: they carry on with the named. Pure (features/pt-storyboard-continuity.clan). */
export function backgroundPeople(staging: string, named: readonly string[]): boolean {
  let plain = staging.replace(/@[a-z0-9_-]+/gi, ' ')
  for (const n of named) {
    for (const w of n.split(/\s+/).filter((x) => x.length > 1)) plain = plain.replace(new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi'), ' ')
  }
  return new RegExp(String.raw`\b(?:${OTHERS}|${ROLES})\b`, 'i').test(plain) || CROWD.test(plain)
}

/** A shot's words, its @mentions as spaces. */
const plainWords = (shot: Shot) => [shot.action ?? '', shot.direction ?? ''].join(' ')

/** Whether a shot's words name or imply a person: a character it names (its refs or an @mention of a character key),
 *  a spoken line or its speaker, a character key's name in plain words, or a person word. A kettle insert or a wall
 *  close names no one (UAT round 3 R3-F1). */
export function namesPerson(d: ProductionDocument, shot: Shot): boolean {
  if (namedCharacters(d, shot).size) return true
  if (beatsOf(d, shot.id).some((b) => b.kind === 'line' || !!b.speaker)) return true
  return PERSON_WORDS.test(plainWords(shot).replace(/@[a-z0-9_-]+/gi, ' '))
}

/** The character keys a shot names: its refs, an @mention of the key or one of its views, a spoken line's speaker who
 *  is that character, or the key's name in plain words ("Maya whispers"). `numbered` (flags.storyboardContinuity;
 *  features/pt-storyboard-continuity.clan): a key's name in plain words does not name it when the shot @-names a key
 *  numbered from it: a second attempt's @man2 is the man, and "a man" there is never the first attempt's @man. */
export function namedCharacters(d: ProductionDocument, shot: Shot, numbered = false): Set<string> {
  const out = new Set<string>()
  const keyOf = (name: string) => name.toLowerCase().split('_')[0]
  const isCharacter = (name: string) => (keyNamed(d, keyOf(name))?.role ?? refsList(d).find((r) => nameOf(r) === name.toLowerCase())?.role) === 'character'
  for (const n of shotSubjects(d, shot)) if (isCharacter(n)) out.add(keyOf(n))
  for (const m of plainWords(shot).matchAll(/@([a-z0-9][a-z0-9_-]*)/gi)) if (isCharacter(m[1])) out.add(keyOf(m[1]))
  const plain = plainWords(shot).replace(/@[a-z0-9_-]+/gi, ' ')
  for (const k of keysList(d)) {
    if (k.role !== 'character') continue
    const word = k.key.replace(/[^a-z0-9]/gi, '')
    const re = new RegExp(`\\b${word}\\b`, 'i')
    const sibling = numbered && [...out].some((x) => new RegExp(`^${word.toLowerCase()}\\d+$`).test(x))
    if ((!sibling && re.test(plain)) || beatsOf(d, shot.id).some((b) => !!b.speaker && re.test(b.speaker))) out.add(k.key.toLowerCase())
  }
  return out
}

/** The shot brings in a person of its own (a person noun) and names no character: someone else is seen. */
export function unnamedPerson(d: ProductionDocument, shot: Shot): string | undefined {
  if (namedCharacters(d, shot).size) return undefined
  return PERSON_NOUNS.exec(plainWords(shot).replace(/@[a-z0-9_-]+/gi, ' '))?.[0]
}

/** What the Director agent reads about an unnamed person: someone else, not the project's character (R4-F2). Said in
 *  plain names (no @, so the relay never looks for a picture of it). */
function someoneElseLine(person: string, others: readonly string[]): string {
  const who = others.map((k) => k.charAt(0).toUpperCase() + k.slice(1)).join(' or ')
  return `Cast: the ${person.toLowerCase()} here is someone else${who ? `, not ${who}` : ''}; draw a different person.`
}

/** A shot's offered character pictures with an unnamed person: they go, so no character is drawn as someone else, and
 *  the keys they were of. The candidates as they are otherwise (features/pt-claude-picks.clan: JobInput.offered). */
export function withoutOfferedCast<T extends JobInputRef>(d: ProductionDocument, shot: Shot, offered: readonly T[]): { offered: T[]; person?: string; dropped: string[] } {
  const person = unnamedPerson(d, shot)
  if (!person) return { offered: [...offered], dropped: [] }
  const gone = offered.filter((r) => r.role === 'character')
  return { offered: offered.filter((r) => !gone.includes(r)), person, dropped: [...new Set(gone.map((r) => (r.name ?? '').split('_')[0]).filter(Boolean))] }
}

/** The shot as a job sends it, told when its person is someone else: the offered characters' names in a Cast line
 *  of its direction (R4-F2: "Dex is told the person is someone else, not @maya"). As it is otherwise. */
export function castShot(d: ProductionDocument, shot: Shot, js: JobShot, offered: readonly JobInputRef[]): JobShot {
  const person = unnamedPerson(d, shot)
  if (!person) return js
  const others = [...new Set(offered.filter((r) => r.role === 'character').map((r) => (r.name ?? '').split('_')[0]).filter(Boolean))]
  if (!others.length) return js
  return { ...js, direction: [js.direction, someoneElseLine(person, others)].filter(Boolean).join('\n').slice(0, 4000) }
}

/** What the Director agent reads about a shot that shows no one (UAT round 5, R5-F3: the kettle insert drew Maya, who
 *  came in through @previous). The relay says it in the frame's prompt too (director.py NO_PEOPLE). */
const NO_ONE_LINE = 'Cast: no one is seen in this shot; draw no people.'

/** Whether a frame of `shot` goes without the frame before (R5-F3): it shows no one, and the shot before shows someone,
 *  who would come in through @previous. frames.ts sends no @previous then, and stale.ts frameDrift does not miss it. */
export function skipsPrevious(d: ProductionDocument, shot: Shot, before: Shot | undefined): boolean {
  return !!before && !namesPerson(d, shot) && showsPerson(d, before)
}

/** Whether a shot's picture shows someone: a character it names, or a person in its words. A line alone does not (a
 *  voice may be off screen). */
function showsPerson(d: ProductionDocument, shot: Shot): boolean {
  return namedCharacters(d, shot).size > 0 || PERSON_WORDS.test(plainWords(shot).replace(/@[a-z0-9_-]+/gi, ' '))
}

/** A frame's shot as it goes when it shows no one: the no-one line in its direction (R5-F3). As it is otherwise. `staging`
 *  (flags.storyboardContinuity): a staging that brings people in ("the bar is packed with fans") is someone seen. */
export function noOneShot(d: ProductionDocument, shot: Shot, js: JobShot, staging?: string): JobShot {
  if (namesPerson(d, shot) || PERSON_VERBS.test(plainWords(shot).replace(/@[a-z0-9_-]+/gi, ' '))) return js
  if (staging && stagingShowsPeople(d, staging)) return js
  return { ...js, direction: [js.direction, NO_ONE_LINE].filter(Boolean).join('\n').slice(0, 4000) }
}

/**
 * The character pictures a frame sends (R3-F1, R4-F2): a character only when the shot names it (an @mention, its name,
 * a speaker who is it). A shot that names a character in plain words ("Maya pours") asks for that character's front from
 * the candidates (its other views stay offered: features/pt-claude-picks.clan). A shot that brings in an unnamed person
 * ("a flatmate") is offered no character picture: that person is someone else. A shot that speaks of a person only by
 * pronoun or body part ("her hand") carries on with the one character the storyboard offers (its front asked for), else,
 * for a later frame, the person kept from frame 1. A shot with no person keeps its pictures as they are (offered pictures
 * stay Claude's to leave out). Never frame 1 as an unnamed person.
 */
export async function castRefs(relay: Relay, d: ProductionDocument, storyboardId: Id | undefined, index: number, shot: Shot, refs: readonly JobInputRef[], offered: readonly JobOfferRef[], follows = false): Promise<{ refs: JobInputRef[]; offered: JobOfferRef[] }> {
  const chars = offered.filter((r) => r.role === 'character')
  const keyOf = (r: JobInputRef) => (r.name ?? '').split('_')[0].toLowerCase()
  const asIs = { refs: [...refs], offered: [...offered] }
  // A key's front (its first picture when no front is offered) moves from offered to asked.
  const ask = (keys: Set<string>) => {
    const fronts = [...keys].map((k) => chars.find((r) => keyOf(r) === k && (r.name ?? '').endsWith('_front')) ?? chars.find((r) => keyOf(r) === k)).filter((r): r is JobOfferRef => !!r)
    return { refs: [...refs, ...fronts.map(({ from: _f, ...r }) => r)], offered: offered.filter((r) => !fronts.includes(r)) }
  }
  const named = namedCharacters(d, shot, follows)
  const namedOffered = new Set(chars.map(keyOf).filter((k) => named.has(k) && !refs.some((r) => keyOf(r) === k && r.role === 'character')))
  if (namedOffered.size) return ask(namedOffered)
  if (named.size && refs.some((r) => r.role === 'character')) return asIs
  if (!namesPerson(d, shot)) return asIs
  if (unnamedPerson(d, shot)) return { refs: [...refs], offered: withoutOfferedCast(d, shot, offered).offered }
  if (refs.some((r) => r.role === 'character')) return asIs
  const keys = new Set(chars.map(keyOf))
  if (chars.length && keys.size === 1) return ask(keys)
  if (index <= 0) return asIs
  const kept = keptFromFirst(d, storyboardId)
  if (!kept || refs.some((r) => r.id === kept.id)) return asIs
  return { refs: [await namedInput(relay, d, kept), ...refs], offered: offered.filter((r) => r.id !== kept.id) }
}

/** A name to offer for the person in frame 1: the first capitalised word of the shot's action that is not a stop word. */
export function suggestKey(action: string | undefined): string {
  const stop = new Set(['A', 'An', 'The', 'In', 'On', 'At', 'Close', 'Wide', 'Shot', 'Int', 'Ext', 'We', 'She', 'He', 'They', 'It'])
  const word = (action ?? '').match(/\b[A-Z][a-z]{1,23}\b/g)?.find((w) => !stop.has(w))
  return word ? cleanKey(word) : ''
}

/** Name frame 1's picture as `<key>_front`, a character. A name in use elsewhere is refused, in words. */
export async function keepCharacter(store: DocumentStore, asset: Sha256, typed: string): Promise<string> {
  const key = cleanKey(typed)
  const problem = nameProblem(key, 'front')
  if (problem) throw new Error(problem)
  const d = store.get()
  const name = `${key}_front`
  const taken = refsList(d).find((r) => nameOf(r) === name)
  if (taken && taken.asset !== asset) throw new Error(`@${name} is another picture. Pick another name.`)
  const k = keyNamed(d, key)
  if (k && k.role !== 'character') throw new Error(`@${key} is a ${k.role}, not a character. Pick another name.`)
  await updateDoc(store, (x) => {
    if (!keyNamed(x, key)) {
      const id = newId('key')
      x.keys[id] = { id, v: 1, field_v: {}, key, role: 'character' }
    }
    if (refsList(x).some((r) => nameOf(r) === name)) return
    const id = newId('ref')
    x.refs[id] = { id, v: 1, field_v: {}, key, variant: 'front', role: 'character', asset, named_at: new Date().toISOString() }
  }, `name ${name}`)
  return name
}
