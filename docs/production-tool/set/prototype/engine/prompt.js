// The words sent to Runway with the guide video. Built from the compiled plan, never from raw user strings: every
// piece of sign text goes through clean() (no control or bidi characters), angle brackets become ‹ ›, and the
// whole prompt is capped (Runway takes about 1,000 characters for gen-4; we cap at a setting, default 2,000).
import { clean } from './signs.js'
const safe = (s) => clean(s).replace(/</g, '‹').replace(/>/g, '›').replace(/[\u0000-\u001F\u007F-\u009F]/g, '')
export function buildPrompt(C, plan, { maxChars = 2000, style = 'photoreal, golden hour, handheld drone' } = {}) {
  const kinds = {}; for (const r of C.items.values()) if (r.foots?.length) { const k = r.kind.replace('_', ' '); kinds[k] = (kinds[k] || 0) + 1 }
  const signs = []; for (const r of C.items.values()) for (const a of Object.values(r.it?.art || {})) if (a?.text) signs.push(safe(a.text))
  const names = [...new Set([...(plan.items || []).flatMap((it) => it.names || []).map(safe), ...signs])].filter(Boolean)
  const parts = [
    `An outdoor event site, ${plan.site.w} × ${plan.site.d} m, seen in one continuous camera move. ${style}.`,
    `Structures: ${Object.entries(kinds).map(([k, n]) => `${n} ${k}${n > 1 ? 's' : ''}`).join(', ')}.`,
    `About ${C.spots.length.toLocaleString('en')} people.`,
    names.length ? `Signs read: ${names.map((n) => `"${n}"`).join(', ')}.` : '',
    'Keep every structure where the guide video puts it; keep sign text exactly as written.',
  ]
  let out = parts.filter(Boolean).join(' ')
  if (out.length > maxChars) out = out.slice(0, maxChars - 1).replace(/[,\s"][^,"]*$/, '') + '…'
  return out
}
