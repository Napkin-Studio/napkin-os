// Names for images: key_variant (maya_laughing). The key is one character or
// object and has no underscore; the variant is free text. The relay turns names
// into the short tags providers need (relay/names.py), so here a name only has
// to be valid and unique in the document.

import { KEY_RE, VARIANT_RE, type Id, type Key, type NamedRef, type ProductionDocument, type RefName, type RefRole, type Sha256, type Variant } from '../contracts/types'
import { keyNamed, keysList, refsList } from '../model/selectors'
import { newId } from './ulid'

/** `@maya_laughing` or a bare `@maya` in someone's words (not inside a word or an address). */
export const MENTION = /(?<![\w@])@([a-z][a-z0-9]{1,23}(?:_[a-z0-9][a-z0-9-]{0,31})?)/g

/** The views a whole character sends after its front, in this order; then its other variants as named. */
const VIEW_ORDER = ['three-quarter', 'side', 'back']
/** A whole character is its front plus up to 3 more pictures. */
export const KEY_EXTRAS = 3

/** Thrown for a bare key with no front: @goremon needs goremon_front (the owner's choice, 2026-10-07). */
export class NoFrontError extends Error {
  readonly key: string
  constructor(key: string) {
    super(`Set a front for ${key} first: @${key} stands for the whole character, led by its front.`)
    this.key = key
  }
}

/** The roles a bare @key stands for the whole of, led by its front: a character and a product. A logo, a location, a
 *  palette… is its pictures as they are, and needs no front (UAT round 4 F32: "@logo" in the script stopped Plan shots
 *  with "Set a front for @logo first"). */
const LED_BY_FRONT = new Set(['character', 'product'])

/** Whether a bare @key needs a front: its key's role (else its pictures') is a character or a product. */
export function needsFront(doc: ProductionDocument, key: Key): boolean {
  const role = Object.values(doc.keys ?? {}).find((k) => k.key === key)?.role ?? refsList(doc).find((r) => r.key === key)?.role
  return !role || LED_BY_FRONT.has(role)
}

/** The pictures a bare @key sends: its front, then three-quarter, side, back, then the rest as named. A key that needs no
 *  front (a logo…) leads with its first view. */
export function keyRefs(doc: ProductionDocument, key: Key): NamedRef[] {
  const mine = refsList(doc).filter((r) => r.key === key)
  const front = mine.find((r) => r.variant === 'front') ?? (needsFront(doc, key) ? undefined : keyViews(doc, key).views[0])
  if (!front) throw new NoFrontError(key)
  const rank = (r: NamedRef) => (VIEW_ORDER.includes(r.variant) ? VIEW_ORDER.indexOf(r.variant) : VIEW_ORDER.length + mine.indexOf(r))
  return [front, ...mine.filter((r) => r !== front).sort((a, b) => rank(a) - rank(b)).slice(0, KEY_EXTRAS)]
}

/**
 * A key's views, as one character or thing (owner 2026-10-15: pictures that share a key are one,
 * auto-grouped under it): every named ref with the key, the front first, then three-quarter, side,
 * back, then the rest by name. `sent` is what one job takes of them when the whole key is linked:
 * those with a picture, at most the front and KEY_EXTRAS more (as a bare @key sends), so a key never
 * takes more than 4 of Runway's references (refs.maxCharacter 5 on the capability sheet). Never throws:
 * a key with no front leads with its first view.
 */
export function keyViews(doc: ProductionDocument, key: Key): { views: NamedRef[]; sent: NamedRef[] } {
  const mine = refsList(doc).filter((r) => r.key === key)
  const rank = (r: NamedRef) => (r.variant === 'front' ? -1 : VIEW_ORDER.includes(r.variant) ? VIEW_ORDER.indexOf(r.variant) : VIEW_ORDER.length)
  const views = [...mine].sort((a, b) => rank(a) - rank(b) || (a.variant < b.variant ? -1 : a.variant > b.variant ? 1 : 0))
  return { views, sent: views.filter((r) => r.asset).slice(0, 1 + KEY_EXTRAS) }
}

/** Is this key a group of views (two or more named refs), so linking any of them links the key? */
export function isKeyGroup(doc: ProductionDocument, key: Key): boolean {
  let n = 0
  for (const r of refsList(doc)) if (r.key === key && ++n > 1) return true
  return false
}

/** Keys that can be named bare (they have a front). */
export function wholeKeys(doc: ProductionDocument): Key[] {
  const refs = refsList(doc)
  return keysList(doc).map((k) => k.key).filter((k) => refs.some((r) => r.key === k && r.variant === 'front'))
}

/** The pictures a subject (bare key or key_variant) sends; [] for a name nothing has. */
export function subjectRefs(doc: ProductionDocument, subject: string): NamedRef[] {
  if (!subject.includes('_')) return refsList(doc).some((r) => r.key === subject) ? keyRefs(doc, subject) : []
  const r = refByName(doc, subject)
  return r ? [r] : []
}

export const nameOf = (r: { key: Key; variant: Variant }): RefName => `${r.key}_${r.variant}`

export function parseName(name: string): { key: Key; variant: Variant } | null {
  const i = name.indexOf('_')
  if (i < 0) return null
  const key = name.slice(0, i)
  const variant = name.slice(i + 1)
  return KEY_RE.test(key) && VARIANT_RE.test(variant) ? { key, variant } : null
}

/** What someone typed ("Maya", "Red Coat!") as a key: lowercase letters and digits. */
export function cleanKey(typed: string): Key {
  return typed.toLowerCase().replace(/[^a-z0-9]/g, '').replace(/^[0-9]+/, '').slice(0, 24)
}

/** What someone typed as a variant: lowercase, words joined by hyphens. */
export function cleanVariant(typed: string): Variant {
  return typed.toLowerCase().replace(/[_\s]+/g, '-').replace(/[^a-z0-9-]/g, '').replace(/-+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32)
}

/** Why a name can't be used, or null when it can. */
export function nameProblem(key: string, variant: string): string | null {
  if (!KEY_RE.test(key)) return 'A name is 2 to 24 letters or digits, starting with a letter.'
  if (!VARIANT_RE.test(variant)) return 'Say what this one shows: front, side, laughing…'
  return null
}

/** The view a file's name starts on: a character's or a product's front leads it, a place is seen wide. */
const baseView = (role: RefRole): Variant => (VIEW_ROLES.has(role) ? 'front' : role === 'location' ? 'wide' : DEFAULT_VIEW)

const STOP = new Set(['a', 'an', 'the', 'of', 'in', 'on', 'at', 'with', 'and', 'for', 'to', 'by', 'from', 'our', 'my', 'some', 'two', 'one'])

/**
 * A free name for a picture made from words: the first telling word as the key, the role's view, numbered on a clash.
 * `freshKey` (a picture named as it is linked, features/pt-link-anything.clan): a key no other picture has, numbered
 * (lighthouse, lighthouse2), so two unnamed frames named from the same words never become one key's two views.
 */
export function suggestName(d: ProductionDocument, words: string, role: RefRole, opts: { freshKey?: boolean } = {}): { key: string; variant: string } {
  const word = (words.toLowerCase().match(/[a-z][a-z0-9]*/g) ?? []).find((w) => w.length > 1 && !STOP.has(w) && !w.startsWith('@')) ?? 'pic'
  let key = word.slice(0, 16).replace(/^[^a-z]+/, '') || 'pic'
  if (key.length < 2) key = `${key}x`
  const refs = refsList(d)
  if (opts.freshKey) {
    const used = (k: string) => !!keyNamed(d, k) || refs.some((r) => r.key === k)
    const stem = key
    for (let n = 2; used(key); n++) key = `${stem}${n}`
  }
  const base = role === 'character' ? 'front' : role === 'location' ? 'wide' : 'main'
  const taken = new Set(refs.map(nameOf))
  let variant = base
  for (let n = 2; taken.has(`${key}_${variant}`); n++) variant = `${base}${n}`
  return { key, variant }
}

/** Words a camera, a phone or a browser puts in a file's name: they say nothing of the picture. */
const FILE_WORDS = new Set(['img', 'image', 'images', 'pic', 'picture', 'photo', 'photograph', 'screenshot', 'screen', 'shot', 'capture', 'scan', 'dsc', 'dscn', 'dscf', 'pxl', 'mvimg',
  'whatsapp', 'untitled', 'unnamed', 'download', 'pasted', 'clipboard', 'file', 'copy', 'jpg', 'jpeg', 'png', 'webp', 'gif'])
/** A run of a hash or an id: letters and digits mixed, long, or hex alone. */
const isCode = (w: string) => /^[0-9a-f]{8,}$/.test(w) || (w.length > 9 && (w.match(/[0-9](?=[a-z])|[a-z](?=[0-9])/g) ?? []).length > 2)

/** A file name's telling words: "01_Site-Plan-2026 (1).png" is site, plan, 2026; none for "IMG_4521.jpg". */
export function fileWords(fileName: string): string[] {
  const stem = fileName.replace(/^.*[/\\]/, '').replace(/\.[a-z0-9]{1,5}$/i, '').replace(/\s*\(\d+\)$/, '')
  const words = (stem.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().match(/[a-z0-9]+/g) ?? [])
    .filter((w) => !STOP.has(w) && !FILE_WORDS.has(w) && !isCode(w))
  // A name starts with a letter: a number in front ("01") goes.
  while (words.length && !/^[a-z]/.test(words[0])) words.shift()
  return words.some((w) => /[a-z]{3}/.test(w)) ? words : []
}

/**
 * A picture's name from the file it came in (UAT 2026-12-21, #552: nine drawings came in as @picture_main to
 * @picture9_main): site-plan-2026.png is @siteplan2026_main, what does not fit the 24 letters goes into the view. Its key
 * is its own, numbered when taken, so two files never become two views of one thing. Null for a file name that says
 * nothing (IMG_4521.jpg, a pasted image.png). `roleFor`: its kind, from the words.
 */
export function nameFromFile(d: ProductionDocument, fileName: string, roleFor: (words: string) => RefRole): PictureName | null {
  const words = fileWords(fileName)
  if (!words.length) return null
  const role = roleFor(words.join(' '))
  let stem = words[0].slice(0, 24)
  let used = 1
  while (used < words.length && (stem + words[used]).length <= 24) stem += words[used++]
  const taken = (k: string) => !!keyNamed(d, k) || refsList(d).some((r) => r.key === k)
  let key = stem
  for (let n = 2; taken(key); n++) {
    // After a digit an x, so the second siteplan2026 never reads as 20262.
    const end = /\d$/.test(stem) ? `x${n}` : String(n)
    key = `${stem.slice(0, 24 - end.length)}${end}`
  }
  return { key, variant: (VIEW_ROLES.has(role) ? '' : cleanVariant(words.slice(used).join('-'))) || baseView(role), role }
}

/** A name as nameAsset and a link's naming take it. */
export interface PictureName { key: string; variant: string; role: RefRole; label?: string }

/**
 * Write a named reference for a picture into a draft document (Name this picture, and naming on a link): its key (made
 * with `role` when new; a ref has its key's role) and the ref, on canvas node `nodeId` when given. The caller checks
 * the name is free (nameAsset refuses a taken one; suggestName picks a free one).
 */
export function putNamedRef(x: ProductionDocument, id: Id, asset: Sha256, name: PictureName, nodeId?: string, now = new Date().toISOString()): void {
  let k = keyNamed(x, name.key)
  if (!k) {
    const kid = newId('key')
    k = x.keys[kid] = { id: kid, v: 1, field_v: {}, key: name.key, role: name.role }
  }
  x.refs[id] = {
    id, v: 1, field_v: {}, key: name.key, variant: name.variant, role: k.role, asset, named_at: now,
    ...(name.label?.trim() ? { label: name.label.trim().slice(0, 120) } : {}),
    ...(nodeId ? { node: nodeId } : {}),
  }
}

export function refByName(doc: ProductionDocument, name: RefName): NamedRef | undefined {
  return refsList(doc).find((r) => nameOf(r) === name)
}

/**
 * The named refs someone's words mention, in order, once each (a bare @key brings its front and
 * up to 3 other pictures), and the names that match nothing. A bare key with no front throws.
 */
export function mentions(doc: ProductionDocument, text: string): { found: NamedRef[]; unknown: string[] } {
  const found: NamedRef[] = []
  const unknown: string[] = []
  const add = (r: NamedRef) => { if (!found.includes(r)) found.push(r) }
  for (const m of text.matchAll(MENTION)) {
    if (!m[1].includes('_')) {
      if (refsList(doc).some((r) => r.key === m[1])) keyRefs(doc, m[1]).forEach(add)
      else unknown.push(m[1])
      continue
    }
    let name = m[1]
    // "@maya_front-on" may be @maya_front followed by "-on": take the longest known name.
    while (!refByName(doc, name) && name.includes('-')) name = name.slice(0, name.lastIndexOf('-'))
    const r = refByName(doc, name)
    if (!r) unknown.push(m[1])
    else add(r)
  }
  return { found, unknown }
}

/**
 * The bare @keys in someone's words that cannot be sent: the key is known (it has, or had, pictures) but
 * no live picture of it is its front. A bare @key stands for the whole character, led by its front
 * (owner 2026-10-07), and the relay's director refuses a plan that names one without it, so this is
 * checked before anything is sent. `live` is the document as the canvas has it alive (model/live.ts);
 * `stored` the document as stored, so a key whose pictures were all deleted is still named.
 */
export function keysWithoutFront(live: ProductionDocument, stored: ProductionDocument, words: string): Key[] {
  const out: Key[] = []
  for (const m of words.matchAll(MENTION)) {
    const k = m[1]
    if (k.includes('_') || out.includes(k)) continue
    const known = Object.values(stored.keys ?? {}).some((x) => x.key === k) || Object.values(stored.refs ?? {}).some((r) => r.key === k)
    if (!known || !needsFront(stored, k)) continue
    if (!refsList(live).some((r) => r.key === k && r.variant === 'front' && r.asset)) out.push(k)
  }
  return out
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/** Thrown before a send whose words name bare keys with no front: "Set a front for @kapi first: …". */
export class FrontsMissingError extends Error {
  readonly keys: Key[]
  constructor(keys: Key[]) {
    const named = keys.map((k) => `@${k}`)
    const list = named.length === 1 ? named[0] : `${named.slice(0, -1).join(', ')} and ${named.at(-1)}`
    super(keys.length === 1
      ? `Set a front for ${list} first: ${list} stands for the whole character, led by its front.`
      : `Set a front for ${list} first: each stands for the whole character, led by its front.`)
    this.name = 'FrontsMissingError'
    this.keys = keys
  }
}

/** "Kapi's front": the words on the button that chooses a key's front. */
export const frontButton = (key: Key) => `Choose ${cap(key)}'s front`

/** Throws FrontsMissingError when the words name a bare @key with no live front. */
export function checkFronts(live: ProductionDocument, stored: ProductionDocument, words: string) {
  const keys = keysWithoutFront(live, stored, words)
  if (keys.length) throw new FrontsMissingError(keys)
}

/** The keys a FrontsMissingError's message names (where only its words reached the place that shows them). */
export function frontKeysIn(message: string | null | undefined): Key[] {
  const m = /^Set a front for (.+?) first: /.exec(message ?? '')
  return m ? [...m[1].matchAll(/@([a-z][a-z0-9]{1,23})\b/g)].map((x) => x[1]) : []
}

/** The roles whose pictures are views of one thing, led by its front: their view is named. */
export const VIEW_ROLES: ReadonlySet<string> = new Set(['character', 'product'])
/** A picture of anything else named with no view word is its main one: @logo_main. */
export const DEFAULT_VIEW = 'main'

/** The view a picture is named with: what was typed (cleaned), else "main" where a view is not needed (UAT round 4 A20:
 *  a logo could not be saved without "front, laughing…"); empty where it is needed and missing. */
export function viewFor(role: string, typed: string): string {
  return cleanVariant(typed) || (VIEW_ROLES.has(role) ? '' : DEFAULT_VIEW)
}
