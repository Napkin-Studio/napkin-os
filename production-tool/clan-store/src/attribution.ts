// Who made what (contract 3): people are human:<personId>; the work is the
// crew's (dex, skye, wren, rhea, edie, ellis, jude), named the same way in
// every chain (contracts/collab.md §8).
//
// A job's result lands as one batch: one decision, agent the crew member,
// citing <doc>#jobs[<id>], whose rationale says what the director decided and
// what the provider made. A job that ends without a result (failed,
// cancelled) is one decision of its own (recordJobOutcome), written once.

/** The document's job entry (document.schema.json#/$defs/job), as far as attribution reads it. */
export interface JobEntry {
  id: string
  op: string
  state: string
  crew: string
  provider?: string
  model?: string
  outputs?: string[]
  text?: string
  director?: {
    model: string
    promptVersion: string
    rationale: string
    output: Record<string, unknown>
    latencyMs?: number
    /** What the director received, cut for the record (director.schema.json agentBlock.input; pt-canvas-r1). */
    input?: Record<string, unknown>
  }
  cost?: { estimate?: number; reserved?: number; confirmed?: number; currency: 'USD'; unknown: boolean }
  error?: { code: string; message: string; retryable?: boolean; providerCode?: string }
  created_at: string
  updated_at?: string
}

/** One character card the director was given (the relay's agent block `cards`). */
export interface DirectorCard {
  tag: string
  sha256: string
  kind: 'character' | 'object' | 'setting' | 'style' | 'other'
  card: string
}

/** A card as read back from a rationale. */
export interface SeenCard {
  tag: string
  kind: string
  lines: string[]
}

export const TERMINAL = new Set(['completed', 'failed', 'cancelled'])
export const CREW = ['dex', 'skye', 'wren', 'rhea', 'edie', 'ellis', 'jude', 'set'] as const

/** The collab.md verb a job's landing records, by op. */
export function opVerb(op: string): string {
  switch (op) {
    // The Set agent plans a set's layout (features/set-contracts.clan).
    case 'shot_list': case 'sound_plan': case 'set_plan': return 'plan'
    // Sound (features/audio-studio.clan): ways to say a line, and what was heard or thought of it.
    case 'readings': return 'write'
    case 'listen': case 'sound_review': return 'check'
    case 'write': return 'write'
    // Rhea splits a picture into layers (features/delayering.clan): a retouch, like a cut-out.
    case 'cutout': case 'upscale': case 'region_edit': case 'delayer': return 'retouch'
    case 'clip_patch': case 'stitch': case 'audio_mix': return 'edit'
    // Nell reads a document once and keeps its excerpt (features/claude-layer.clan).
    case 'read': case 'voices': return 'read'
    default: return 'render'
  }
}

/** Who works an op (ui-behaviour 5.1). Sound (features/audio-studio.clan): Dex plans it and how its lines
 *  are said, Wren makes it, Ellis listens to it, Edie mixes it, Jude reviews it. */
export function crewFor(op: string): (typeof CREW)[number] {
  switch (op) {
    case 'shot_list': case 'frame_edit': case 'sound_plan': case 'readings': return 'dex'
    case 'write': return 'skye'
    case 'cutout': case 'upscale': case 'region_edit': case 'delayer': return 'rhea'
    case 'clip_patch': case 'stitch': case 'cutdown': case 'audio_mix': return 'edie'
    case 'read': case 'listen': return 'ellis'
    case 'sound_review': return 'jude'
    // The Set agent, a new cast member (features/set-contracts.clan, owner O5).
    case 'set_plan': return 'set'
    default: return 'wren'
  }
}

const short = (sha: string) => sha.replace(/^sha256:/, '').slice(0, 10)

function clip(s: string, n: number): string {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > n ? `${t.slice(0, n - 1)}…` : t
}

function seconds(from: string, to?: string): string | null {
  if (!to) return null
  const ms = Date.parse(to) - Date.parse(from)
  if (!Number.isFinite(ms) || ms < 0) return null
  return ms < 60_000 ? `${Math.round(ms / 1000)} s` : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`
}

function money(n: number): string {
  return `$${n < 1 ? n.toFixed(3).replace(/0$/, '') : n.toFixed(2)}`
}

/** What the rationale puts before the cards the director was given (always its last part). */
export const SAW = ' · saw: '
const CARD_SEP = ' ¦ '
const LINE_SEP = ' / '

/** The cards as the last part of a rationale: ` · saw: @tag (kind): line / line ¦ @tag …`. */
export function sawPart(cards: DirectorCard[]): string {
  const clean = (t: string) => t.replace(/[·¦]/g, ',').split('\n').map((l) => l.replace(/ \/ /g, ', ').trim()).filter(Boolean).join(LINE_SEP)
  return SAW + cards.map((c) => `@${c.tag} (${c.kind}): ${clean(c.card)}`).join(CARD_SEP)
}

/** The cards a rationale carries (sawPart's inverse), and the rationale before them. */
export function cardsFromRationale(rationale: string): { rest: string; cards: SeenCard[] } {
  const at = rationale.lastIndexOf(SAW)
  if (at < 0) return { rest: rationale, cards: [] }
  const cards: SeenCard[] = []
  for (const part of rationale.slice(at + SAW.length).split(CARD_SEP)) {
    const m = /^@([a-z0-9_]+) \(([a-z]+)\): (.+)$/s.exec(part.trim())
    if (m) cards.push({ tag: m[1], kind: m[2], lines: m[3].split(LINE_SEP).filter(Boolean) })
  }
  return cards.length ? { rest: rationale.slice(0, at), cards } : { rest: rationale, cards: [] }
}

/** What the director decided and what the provider made, in one line: the
 * director's rationale, the refs it used for what, the prompt (abbreviated),
 * the model, cost and time, the outputs or the error, then the cards. */
export function jobRationale(job: JobEntry, cards?: DirectorCard[]): string {
  const parts: string[] = []
  const a = job.director
  if (a) {
    const out = (a.output ?? {}) as {
      providerJob?: { prompt?: string; refs?: { name: string; role: string; sha256: string }[]; firstFrame?: string }
      shots?: unknown[]
      question?: { text?: string } | null
      added?: { name: string; why: string }[]
    }
    if (a.rationale?.trim()) parts.push(clip(a.rationale, 300))
    const given = givenPart(a.input)
    if (given) parts.push(given)
    const pj = out.providerJob
    if (pj?.refs?.length) parts.push(`refs: ${pj.refs.map((r) => `${r.name} as ${r.role} (${short(r.sha256)})`).join(', ')}`)
    // What Dex sent beyond what the shot asked for, and why (owner 2026-10-15, features/canvas-nodes.clan), with the label
    // of what it was ("Film · First Light · shot 2"), and how many offered pictures it left out (features/pt-link-anything.clan).
    const inRefs = Array.isArray(a.input?.refs) ? (a.input!.refs as { tag?: string; name?: string; label?: string; optional?: boolean }[]) : []
    for (const x of out.added ?? []) {
      const label = inRefs.find((g) => g && (g.tag === x.name || g.name === x.name))?.label
      parts.push(`Added by Dex: @${x.name}${label ? ` (${clip(label, 60)})` : ''}, ${clip(x.why, 120)}`)
    }
    const offered = inRefs.filter((g) => g && typeof g === 'object' && g.optional).length
    const left = offered - (out.added?.length ?? 0)
    if (left > 0) parts.push(`left out ${left} of ${offered} offered ${offered === 1 ? 'picture' : 'pictures'}`)
    if (pj?.firstFrame) parts.push(`first frame ${short(pj.firstFrame)}`)
    if (pj?.prompt) parts.push(`prompt: "${clip(pj.prompt, 240)}"`)
    if (Array.isArray(out.shots)) parts.push(`${out.shots.length} shots`)
    if (out.question?.text) parts.push(`asked: ${clip(out.question.text, 160)}`)
    parts.push(`director ${a.model} · ${a.promptVersion}${typeof a.latencyMs === 'number' ? ` · ${(a.latencyMs / 1000).toFixed(1)} s` : ''}`)
  }
  if (job.provider || job.model) parts.push(`${job.model ?? 'unknown'} on ${job.provider ?? 'the relay'}`)
  const c = job.cost
  if (c?.confirmed !== undefined) parts.push(`cost ${money(c.confirmed)} confirmed`)
  else if (c?.estimate !== undefined) parts.push(`cost ${money(c.estimate)} estimated, not confirmed`)
  const t = seconds(job.created_at, job.updated_at)
  if (t) parts.push(t)
  for (const o of job.outputs ?? []) parts.push(`out ${o}`)
  if (job.error) parts.push(`${job.error.code}${job.error.providerCode ? ` (${job.error.providerCode})` : ''}: ${clip(job.error.message, 200)}`)
  // patch.schema.json caps a rationale at 2000 characters, and a longer one refuses the whole landing:
  // keep the cards whole (cardsFromRationale reads them back) and shorten what comes before them.
  const head = parts.join(' · ')
  const tail = cards?.length ? sawPart(cards) : ''
  if (head.length + tail.length <= RATIONALE_MAX) return head + tail
  const room = RATIONALE_MAX - tail.length
  return room >= 200 ? clip(head, room) + tail : clip(head + tail, RATIONALE_MAX)
}

/** What the director was given, in a few words (features/pt-canvas-r1.clan): its pictures by tag and role, its
 *  words, and the brief and context it read: `given: in_1 character, in_2 other; words "…"; brief; 2 context`. */
export function givenPart(input: Record<string, unknown> | undefined): string {
  if (!input) return ''
  const bits: string[] = []
  const refs = Array.isArray(input.refs) ? (input.refs as { tag?: string; name?: string; role?: string }[]) : []
  if (refs.length) bits.push(refs.slice(0, 8).map((r) => `${r.tag ?? r.name ?? '?'} ${r.role ?? ''}`.trim()).join(', ') + (refs.length > 8 ? ` +${refs.length - 8}` : ''))
  if (input.image) bits.push('a picture to change')
  if (typeof input.text === 'string' && input.text.trim()) bits.push(`words "${clip(input.text.trim(), 120)}"`)
  if (input.brief) bits.push('brief')
  const context = Array.isArray(input.context) ? input.context.length : 0
  if (context) bits.push(`${context} context`)
  return bits.length ? `given: ${bits.join('; ')}` : ''
}

/** patch.schema.json Why.rationale maxLength. */
const RATIONALE_MAX = 2000

/** What a store needs to write a job's own entry. */
export interface Recorder {
  record(entry: { action: string; rationale?: string; agent?: string; targets?: string[]; cites?: string[] }, opts?: { once?: boolean }): Promise<boolean>
  documentId(): string
}

/**
 * The decision of a job that ended without a result (failed or cancelled),
 * written once (a completed job's decision is its landing). Resolves whether
 * it was written.
 */
export async function recordJobOutcome(store: Recorder, job: JobEntry, cards?: DirectorCard[]): Promise<boolean> {
  if (job.state !== 'failed' && job.state !== 'cancelled') return false
  const docId = store.documentId()
  return store.record({
    agent: job.crew,
    action: `${opVerb(job.op)} ${job.state} ${job.op} ${job.id}`,
    rationale: jobRationale(job, cards),
    targets: [`${docId}#jobs[${job.id}]`],
  }, { once: true })
}
