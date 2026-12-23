// Everything linked to a set, as sources to read (features/producer-reads-all.clan; issues #549, #551): the whole brief and
// its attached files, Research, the chosen route, notes, documents, and every picture, the drawing under the plan first.
// Nothing is left out in silence: what cannot be read is a source too, `not_read`, with why. What each becomes is small
// enough for one call: a long text is parts, a drawing is the whole and its closer cuts.
//
// Privacy: these words go to the relay in a set_plan read and nowhere else. A brief's files are read from Napkin with the
// person's own session, and only for a brief linked to this set. What a person marked Internal only never comes.
import type { BriefNode, ProductionDocument, RefRole, RouteCopy, SetSitePlan, SetSourceKind, SetSourceRead } from '../../contracts/types'
import type { BriefSource, OsMaterial } from '../../brief/os'
import { researchCopy, researchWords } from '../../brief/research'
import { spineLines, withoutInternal } from '../../brief/spine'
import { brandClanWords } from '../../brandClan/model'
import { documentPath, type UpstreamPaths } from '../../brief/openPath'
import { scopeOf } from '../../model/scope'
import { sitePlanOf, underlayOf } from '../underlay'
import { linkedRefs, setRole } from '../refs'
import type { SetEntity } from '../model'
import { UNDER } from './check'

/** A picture to show: from this browser's store by its hash, or bytes in hand. */
export interface SourcePicture { name: string; role: RefRole; sha?: string; blob?: () => Promise<Blob>; ref?: string; sitePlan?: SetSitePlan }
export interface Source {
  name: string
  kind: SetSourceKind
  text?: string
  /** A PDF read as itself: its pages are drawings. */
  pdf?: { sha?: string; blob?: () => Promise<Blob> }
  pictures?: SourcePicture[]
  /** Known before it is read: only part of it can be, or none of it. */
  state?: SetSourceRead['state']
  why?: string
  size?: string
}

/** One text of a read (relay-api setPlan.reading.text takes 40,000): short enough that its findings come back in time. */
export const PART_CHARS = 22_000
/** Pictures of one read that are not drawings. */
export const PICTURES_A_READ = 4
/** A page of a PDF with fewer characters than this is a drawing or a scan: the page is looked at, not its words. */
const THIN_PAGE = 500
/** The most pages of a PDF read as pictures. */
const PDF_PAGES = 30

const count = (n: number, one: string) => `${n.toLocaleString('en')} ${one}${n === 1 ? '' : 's'}`
const cut = (s: string, n: number) => { const t = s.replace(/\s+/g, ' ').trim(); return t.length <= n ? t : `${t.slice(0, n - 1).trimEnd()}…` }

// ── the brief, whole ─────────────────────────────────────────────────────────────────────────────────
/** What of a brief's data is not the brief: how it looks, who may see it, what it was made from (its files are read on
 *  their own), and the machinery's own records. */
const NOT_WORDS = new Set(['brief_style', 'theme', 'field_styles', 'layout', 'logos', 'locked_fields', 'confidential_fields', 'internal_fields', 'locked', 'materials', 'capture', 'review', 'passages', 'projection', 'upstream', 'reference_assets'])

/** Every field of a Brief Maker brief in words, whole, but what a person marked Internal only. */
export function briefWords(data: unknown): string {
  const out: string[] = []
  const say = (v: unknown): string[] => {
    if (typeof v === 'string') return v.trim() ? [v.trim()] : []
    if (typeof v === 'number') return [String(v)]
    if (Array.isArray(v)) return v.flatMap(say)
    if (!v || typeof v !== 'object') return []
    const o = v as Record<string, unknown>
    if ('value' in o) return say(o.value)
    if ('text' in o) return say(o.text)
    return Object.entries(o).flatMap(([k, x]) => { const w = say(x); return w.length ? [`${label(k)}: ${w.join('; ')}`] : [] })
  }
  const label = (k: string) => k.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())
  const clean = withoutInternal(data)
  if (!clean || typeof clean !== 'object') return ''
  for (const [k, v] of Object.entries(clean)) {
    if (NOT_WORDS.has(k)) continue
    const w = say(v)
    if (w.length === 1) out.push(`${label(k)}: ${w[0]}`)
    else if (w.length) out.push(`${label(k)}:`, ...w.map((x) => `- ${x}`))
  }
  return out.join('\n')
}
const spineWords = (b: BriefNode) => spineLines(b.spine).map((l) => (l.items ? `${l.label}:\n${l.items.map((x) => `- ${x}`).join('\n')}` : `${l.label}: ${l.text}`)).join('\n')

/** The chosen route or campaign, whole. */
export function routeWords(r: RouteCopy): string {
  return [`Route: ${r.name}`, r.thought && `The thought: ${r.thought}`, r.why && `Why: ${r.why}`, r.words?.length && `Its words: ${r.words.join('; ')}`, r.palette?.length && `Colours: ${r.palette.join(', ')}`,
    r.not?.length && `What it must not be: ${r.not.join('; ')}`, ...(r.pictures ?? []).map((p) => p.caption && `A picture of it: ${p.caption}`)].filter(Boolean).join('\n')
}

// ── drawings and pictures ────────────────────────────────────────────────────────────────────────────
/** A name that says the picture is a drawing to measure from, whatever role it was linked with. */
const DRAWN = /\b(?:site ?plan|floor ?plan|plans?|layouts?|drawings?|elevations?|sections?|master ?plan|map|scale|1 ?: ?\d{2,5}|ga)\b/i
const isDrawing = (role: string, name: string) => role === 'site_map' || role === 'layout' || role === 'site' || DRAWN.test(name.replace(/[_-]+/g, ' '))

/** An attached file of a brief, as a source: its words; or itself, when it is a picture or a PDF of drawings. */
function materialSource(m: OsMaterial, file: ((id: string) => Promise<Blob>) | undefined): Source {
  const name = cut(m.caption && m.caption !== m.name ? `${m.name} (${m.caption})` : m.name, 180)
  const blob = file && m.viewed ? () => file(m.id) : undefined
  if (m.media_type.startsWith('image/')) {
    if (!blob) return { name, kind: 'picture', state: 'not_read', why: 'This kind of picture cannot be opened here. Save it as a PNG or a JPEG.' }
    const drawing = isDrawing(m.role ?? '', `${m.name} ${m.caption ?? ''}`)
    return { name, kind: drawing ? 'drawing' : 'picture', pictures: [{ name, role: drawing ? 'site_map' : 'style', blob }] }
  }
  const pages = m.pages ? count(m.pages, 'page') : undefined
  if (m.media_type === 'application/pdf' && blob && (m.text?.length ?? 0) < THIN_PAGE * Math.max(1, m.pages ?? 1)) {
    if ((m.pages ?? 1) <= PDF_PAGES) return { name, kind: 'document', pdf: { blob }, ...(pages ? { size: pages } : {}) }
    if (!m.text) return { name, kind: 'document', state: 'not_read', size: pages, why: `It has ${pages} and no words that can be read. Save the pages that matter as a smaller PDF.` }
    return { name, kind: 'document', text: m.text, size: pages, state: 'part', why: `It has ${pages}, mostly pictures: only its words were read. Save the drawings that matter as a smaller PDF.` }
  }
  if (!m.text?.trim()) return { name, kind: 'document', state: 'not_read', why: 'No words could be read in this file. Attach it as a PDF, a Word file or a spreadsheet.' }
  return { name, kind: 'document', text: m.text, size: pages ?? count(m.text.length, 'character'), ...(m.truncated ? { state: 'part' as const, why: 'It is longer than can be read: only its first 150,000 characters were.' } : {}) }
}

export interface GatherDeps {
  /** Napkin's own documents (brief/os.ts), when this page runs inside it. */
  os?: BriefSource
  /** Where a document a spin-off carried is in Napkin (brief/openPath.ts): its node holds an id Napkin cannot open. */
  paths?: UpstreamPaths | null
  /** The linked pictures the person unticked in the send list (refPicks.ts): they stay out, and the list says so. */
  off?: readonly string[]
  /** A document's bytes in this browser. */
  blob(sha: string): Promise<Blob | undefined>
}

/** Every source linked to the set, the drawing under the plan first. Never throws: what fails is a source not read. */
export async function gather(d: ProductionDocument, set: SetEntity, deps: GatherDeps): Promise<Source[]> {
  const out: Source[] = []
  const items = scopeOf(d, set.id).filter((it) => it.via !== 'mention')
  const under = underlayOf(d, set)

  // Pictures: linked straight in, on a linked board or key, or a frame. The drawing under the plan carries its scale.
  const pics = new Map<string, SourcePicture & { drawing: boolean }>(), left = new Set<string>()
  const put = (sha: string, name: string, role: string, ref: string) => {
    if (pics.has(sha) || left.has(sha)) return
    if (deps.off?.includes(ref) && under?.asset !== sha) { left.add(sha); out.push({ name: cut(name, 80), kind: 'picture', state: 'not_read', why: 'You unticked it in what is sent.' }); return }
    const drawn = under?.asset === sha
    pics.set(sha, { name: cut(name, 80), role: drawn ? 'site_map' : setRole(role), sha, ref, drawing: drawn || isDrawing(role, name), ...(drawn ? { sitePlan: sitePlanOf(under.u) } : {}) })
  }
  if (under) put(under.asset, under.name, 'site_map', under.u.ref)
  for (const r of linkedRefs(d, set.id)) {
    if (r.asset) put(r.asset, r.role === 'brand' ? `${r.name} logo` : r.label ?? r.name, r.role === 'brand' ? 'logo' : r.role, r.id)
    else if (r.role !== 'brand') out.push({ name: r.label ?? r.name, kind: 'picture', state: 'not_read', why: 'Its picture is no longer in the project.' })
  }
  for (const it of items) if (it.asset && it.kind !== 'render') put(it.asset, (it.kind === 'ref' && d.refs?.[it.id]?.label) || it.name || it.label, it.kind === 'ref' ? d.refs?.[it.id]?.role ?? 'style' : 'style', it.id)

  for (const p of pics.values()) if (p.drawing) { const { drawing: _d, ...pic } = p; out.push({ name: p.name, kind: 'drawing', pictures: [pic], size: p.sitePlan ? (p.sitePlan.calibrated ? `${UNDER}, to scale` : `${UNDER}, scale not set`) : 'no scale set' }) }

  // The brief, a route and Research: read as they are in Napkin now, else the copy the project holds.
  for (const it of items.filter((x) => x.kind === 'brief')) {
    const b = d.briefs?.[it.id]
    if (!b) continue
    const where = documentPath(b, deps.paths)
    const now = (where && await deps.os?.read(where).catch(() => null)) || null
    const newer = now && now.dataSha256 !== b.source.data_sha256 ? `It has changed in Napkin since it was linked: read as it is now (v${now.version}).` : undefined
    if (b.research) {
      const text = researchWords(now ? researchCopy(now.data, true) : b.research)
      out.push(text ? { name: `Research: ${b.title}`, kind: 'research', text, ...(now ? (newer ? { why: newer } : {}) : { state: 'part', why: 'Only the project’s own copy of it could be read, which leaves out the longest parts.' }) }
        : { name: `Research: ${b.title}`, kind: 'research', state: 'not_read', why: 'It has no findings yet.' })
    } else {
      if (b.route) out.push({ name: `${b.title}: ${b.route.name}`, kind: 'route', text: routeWords(b.route) })
      const whole = now && !b.route ? briefWords(now.data) : ''
      const spine = spineWords(b)
      if (whole) out.push({ name: b.title, kind: 'brief', text: whole, ...(newer ? { why: newer } : {}) })
      else if (spine) out.push({ name: b.route ? `The brief behind ${b.route.name}` : b.title, kind: 'brief', text: spine, state: 'part', why: b.route ? 'A route carries only the main parts of its brief. Link the brief too, so all of it is read.' : 'Napkin could not be reached, so only the main parts the project keeps were read.' })
      else if (!b.route) out.push({ name: b.title, kind: 'brief', state: 'not_read', why: 'It is empty, or could not be opened.' })
    }
    if (b.route) continue
    if (!deps.os?.materials || !now || !where) { out.push({ name: `Files attached to ${b.title}`, kind: 'document', state: 'not_read', why: 'Napkin could not be reached, so it is not known what is attached.' }); continue }
    try {
      const { asked, materials } = await deps.os.materials(where)
      if (asked.length) out.push({ name: `What was asked for in ${b.title}`, kind: 'brief', text: asked.join('\n\n') })
      const file = deps.os.materialFile ? (id: string) => deps.os!.materialFile!(where, id) : undefined
      for (const m of materials) out.push(materialSource(m, file))
    } catch { out.push({ name: `Files attached to ${b.title}`, kind: 'document', state: 'not_read', why: 'The list of its files could not be opened. Try again.' }) }
  }

  for (const it of items) {
    if (it.kind === 'text' && it.words?.trim()) out.push({ name: `Note: ${cut(it.words, 60)}`, kind: 'note', text: it.words.trim() })
    else if (it.kind === 'document') {
      const x = d.documents?.[it.id]
      if (!x) continue
      const name = cut(x.file_name, 180), pages = x.pages ? count(x.pages, 'page') : undefined
      const bytes = await deps.blob(x.asset).catch(() => undefined)
      const pdf = d.assets?.[x.asset]?.mime === 'application/pdf' || /\.pdf$/i.test(x.file_name)
      if (bytes && pdf && x.pages <= PDF_PAGES) out.push({ name, kind: 'document', pdf: { sha: x.asset, blob: async () => bytes }, ...(pages ? { size: pages } : {}) })
      else if (bytes && !pdf) { const text = await bytes.text().catch(() => ''); out.push(text.trim() ? { name, kind: 'document', text } : { name, kind: 'document', state: 'not_read', why: 'It has no words.' }) }
      else if (x.excerpt?.trim()) out.push({ name, kind: 'document', text: x.excerpt, size: pages, state: 'part', why: bytes ? `It has ${pages}: only the summary made when it was added was read. Attach it to the brief, or save the pages that matter as a smaller PDF.` : 'The file is not in this browser: only the summary made when it was added was read.' })
      else out.push({ name, kind: 'document', state: 'not_read', why: 'The file is not in this browser. Add it again.' })
    } else if (it.kind === 'brand_clan') {
      const b = d.brand_clans?.[it.id]
      const text = b ? brandClanWords(b).map((w) => w.text).join('\n') : ''
      if (b && text) out.push({ name: `Brand: ${b.title}`, kind: 'document', text })
    } else if (it.kind === 'media') out.push({ name: d.media?.[it.id]?.file_name ?? it.label, kind: 'document', state: 'not_read', why: 'A video or a sound file is not read for a set.' })
    else if ((it.kind === 'note' || it.kind === 'ink' || it.kind === 'sketch') && !it.asset) out.push({ name: it.label, kind: 'note', state: 'not_read', why: 'Ink on the canvas is not read. Write it as a text and link that.' })
    else if ((it.kind === 'board' || it.kind === 'group') && !it.count) out.push({ name: it.label, kind: 'picture', state: 'not_read', why: 'No named picture was found on it. Link its pictures to the set.' })
  }

  // The pictures that are not drawings go together, a few to a read.
  const looks = [...pics.values()].filter((p) => !p.drawing).map(({ drawing: _d, ...p }) => p)
  const loose = out.filter((s) => s.kind === 'picture' && s.pictures)
  const rest = out.filter((s) => !loose.includes(s))
  for (const p of [...looks, ...loose.flatMap((s) => s.pictures!)]) rest.push({ name: p.name, kind: 'picture', pictures: [p] })
  return rest
}

/** A long text in parts, cut between lines: "part 2 of 5". */
export function textParts(text: string, most = PART_CHARS): string[] {
  const out: string[] = []
  let now = ''
  for (const whole of text.split('\n')) {
    // (one line longer than a part is cut between words: a PDF may have no line ends)
    for (let line = whole; ;) {
      const room = most - now.length - 1
      if (line.length <= room) { now += (now ? '\n' : '') + line; break }
      if (now) { out.push(now); now = ''; continue }
      const at = line.lastIndexOf(' ', most)
      const end = at > most * 0.6 ? at : most
      out.push(line.slice(0, end))
      line = line.slice(end).trimStart()
    }
  }
  if (now.trim()) out.push(now)
  return out
}
