// Text that came from people, briefs and files (sign names, ids, camera names, field names) is drawn and quoted,
// never obeyed. One cleaner for every place it shows up: on a sign, in an issue's message, in the words sent to the
// video model. Ported from prototype/engine/text.js as is, with types.
//   clean(s):
//   - control characters go; line and paragraph separators and newlines become spaces; every other kind of space
//     (no-break, ideographic, em…) becomes a plain space;
//   - every invisible character goes: format characters (zero-width spaces and joiners, bidi marks and overrides,
//     soft hyphens, tag characters) and everything else Unicode says is invisible by default (variation selectors,
//     Hangul fillers…), and blank-looking ones that aren't on either list (the braille blank). Kept: a joiner
//     between two emoji (a family is one emoji) and the emoji-style selector right after an emoji;
//   - a letter carries at most 3 combining marks (enough for Vietnamese or Thai; a 50-mark tower is noise);
//   - runs of space collapse.
//   quote(s): plan text inside an issue's words: cleaned, cut, and put between " " with every quote-like character
//   inside turned into ' and every bracket into ( ), so the text can't end the quote or look like part of the
//   sentence around it. Every piece of plan text in a message goes through it.
//   promptText(s): for the video model, a stricter form: only letters, marks, digits, emoji, spaces and a short list
//   of ordinary punctuation survive; anything else becomes a space.

// eslint-disable-next-line no-control-regex
const CTRL = /[\u0000-\u001F\u007F-\u009F]/g
const SPACES = /[\p{Zs}\p{Zl}\p{Zp}\u0085]/gu
// eslint-disable-next-line no-misleading-character-class -- the class is deliberate (ported as is)
const KEEP_ZWJ = /(\p{Extended_Pictographic}[\u{1F3FB}-\u{1F3FF}\uFE0F]?)\u200D(?=\p{Extended_Pictographic})/gu
const KEEP_VS16 = /(\p{Extended_Pictographic}|[0-9#*](?=\uFE0F\u20E3))\uFE0F/gu   // after an emoji, or in a keycap (1️⃣)
// a joiner or non-joiner between two letters shapes the word (Persian می‌خواهم, Indic conjuncts): it stays
const KEEP_JOINERS = /([\p{L}\p{M}])([\u200C\u200D])(?=[\p{L}\p{M}])/gu
// a subdivision flag: only the three Unicode recommends (England gbeng, Scotland gbsct, Wales gbwls). Any other run
// of tag characters is invisible ASCII (it can spell words no one sees) and is dropped with the other invisibles
const TAG_FLAG = /\u{1F3F4}\u{E0067}\u{E0062}(?:\u{E0065}\u{E006E}\u{E0067}|\u{E0073}\u{E0063}\u{E0074}|\u{E0077}\u{E006C}\u{E0073})\u{E007F}/gu
const INVISIBLE = /[\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]/gu
const MARKS = /(\P{M})(\p{M}{4,})/gu

export function clean(s: unknown): string {
  let t = String(s ?? '')
  // eslint-disable-next-line no-control-regex
  t = t.replace(/[\n\r\t\u000B\u000C]/g, ' ').replace(CTRL, '').replace(SPACES, ' ')
  // what to keep is set aside first (as private placeholders), then every invisible character goes, then it's put back
  const flags: string[] = []
  // eslint-disable-next-line no-control-regex
  t = t.replace(/[\u0001-\u0004]/g, '').replace(TAG_FLAG, (m) => { flags.push(m); return '\u0004' })
  t = t.replace(KEEP_ZWJ, '$1\u0001').replace(KEEP_VS16, '$1\u0002').replace(KEEP_JOINERS, (_, a: string, j: string) => a + (j === '\u200C' ? '\u0003' : '\u0001'))
  // eslint-disable-next-line no-control-regex
  t = t.replace(INVISIBLE, '').replace(/\u0001/g, '\u200D').replace(/\u0002/g, '\uFE0F').replace(/\u0003/g, '\u200C')
  // eslint-disable-next-line no-control-regex
  let fi = 0; t = t.replace(/\u0004/g, () => flags[fi++] || '')
  t = t.replace(MARKS, (_, base: string, m: string) => base + [...m].slice(0, 3).join(''))
  return t.replace(/ +/g, ' ').trim()
}

/** Cut to at most n code points, at a grapheme boundary: never half an emoji (a family, a flag, a keycap), never a
 *  letter without its marks. */
const GSEG = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null
function cut(t: string, n: number): string {
  if ([...t].length <= n) return t
  if (!GSEG) return [...t].slice(0, n).join('')
  let out = '', len = 0
  for (const { segment } of GSEG.segment(t)) { const k = [...segment].length; if (len + k > n) break; out += segment; len += k }
  return out
}
/** For an issue's words: cleaned, and no longer than max characters. */
export function cleanText(s: unknown, max = 600): string {
  const t = clean(s)
  return [...t].length > max ? cut(t, max - 1) + '…' : t
}

// anything that reads as a quote mark, in any script
const QUOTE_LIKE = /[\p{Pi}\p{Pf}"'`´\u02B9-\u02BD\u02C8\u02CA\u02CB\u02DD\u02EE\u05F3\u05F4\u2018-\u201F\u2032-\u2037\u2039\u203A\u275B-\u2760\u2E42\u3003\u301D-\u301F\uFF02\uFF07\u{1F676}-\u{1F678}]/gu
// (with the small and fullwidth forms of < > and of the backslash, which read as the same marks)
// eslint-disable-next-line no-misleading-character-class -- the class is deliberate (ported as is)
const OPEN = /[\p{Ps}<\uFF1C\uFE64\u00AB]/gu, CLOSE = /[\p{Pe}>\uFF1E\uFE65\u00BB]/gu, BACKSLASH = /[\\\uFF3C\uFE68\u2216\u29F5\u29F9\u2572\u244A\u29F7\u29F8\u20E5\u{1F67D}]/gu
/** Plan text in a sentence: "text", with nothing inside that can close the quote (every quote-like mark inside is ').
 *  Plain ASCII double quotes: the delimiter every reader and every program recognises. */
export function quote(s: unknown, max = 80): string {
  let t = clean(s).replace(QUOTE_LIKE, "'").replace(OPEN, '(').replace(CLOSE, ')').replace(BACKSLASH, '/')
  if ([...t].length > max) t = cut(t, max - 1) + '…'
  return '"' + t + '"'
}
/** The words of a sign for the video model: letters, marks, digits, punctuation and symbols of every script (。！،؟
 *  – … ° × ₹ ฿), emoji with their parts (flags, keycaps, skin tones, joiners); after quote marks became ', brackets
 *  ( ), and \\ /. Nothing left can end the JSON string or look like a bracket of the list. The rest is a space. */
// eslint-disable-next-line no-misleading-character-class -- the class is deliberate (ported as is)
const PROMPT_OK = /[\p{L}\p{M}\p{N}\p{P}\p{S}\p{Extended_Pictographic}\p{Emoji_Component}\u200C\u200D ]/u
export function promptText(s: unknown, max = 80): string {
  const t = [...clean(s).replace(QUOTE_LIKE, "'").replace(OPEN, '(').replace(CLOSE, ')').replace(BACKSLASH, '/')].map((ch) => (PROMPT_OK.test(ch) ? ch : ' ')).join('').replace(/ +/g, ' ').trim()
  return cut(t, max)
}
