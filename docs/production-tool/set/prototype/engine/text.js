// Text that came from people, briefs and files (sign names, ids, camera names) is drawn and quoted, never obeyed.
// One cleaner for every place it shows up: on a sign, in an issue's message, in the words sent to the video model.
//   - control characters go; line and paragraph separators (U+2028, U+2029, U+0085) and newlines become spaces;
//   - invisible format characters go: zero-width spaces and joiners, bidi marks and overrides, soft hyphens, and the
//     tag characters (U+E0000–E007F) that can spell out a hidden instruction. The one kept is the zero-width joiner
//     between two emoji (a family is one emoji, not three);
//   - runs of space collapse.

const CTRL = /[\u0000-\u001F\u007F-\u009F]/g
const SEP = /[\u2028\u2029]/g
// a joiner stays only between pictographs (an emoji's own skin tone or variation selector may sit before it)
const ZWJ_KEEP = /(\p{Extended_Pictographic}[\u{1F3FB}-\u{1F3FF}\uFE0F]?)\u200D(?=\p{Extended_Pictographic})/gu
const FORMAT = /\p{Cf}/gu

export function clean(s) {
  let t = String(s ?? '')
  t = t.replace(/[\n\r\t\u000B\u000C\u0085]/g, ' ').replace(SEP, ' ').replace(CTRL, '')
  t = t.replace(ZWJ_KEEP, '$1\u0001').replace(FORMAT, '').replace(/\u0001/g, '\u200D')
  return t.replace(/ +/g, ' ').trim()
}

/** For an issue's words: cleaned, and no longer than max characters. */
export function cleanText(s, max = 600) {
  const t = clean(s)
  return t.length > max ? t.slice(0, max - 1) + '…' : t
}
