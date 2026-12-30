// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The Deck Maker template: what its screens decide (the pure block, run alone), and
// that its page keeps to the host's rules and the house look.

import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { test } from 'node:test'
import vm from 'node:vm'
import { parseYaml } from './deckMakerYaml'
import { validate as validateSchema, type Schema } from './schemaCheck'

let root = new URL('.', import.meta.url)
while (!existsSync(new URL('package.json', root))) root = new URL('..', root)
const html = readFileSync(new URL('templates/deck-maker/index.html', root), 'utf8')

const logicSrc = /<script id="deck-logic">([\s\S]*?)<\/script>/.exec(html)?.[1]
assert.ok(logicSrc, 'the template has its pure block')
// The one agent engine the page inlines at its agent-sphere marker (make_deck_maker.rs): the pure block draws every
// circle with it (NapkinRoles.tag), so it runs first. scene.js is the page's WebGL and is left out: the circles stay
// their still frames, as on a page without WebGL.
const sphereDir = new URL('templates/shared/agent-sphere/', root)
const engine = `(function (window) {\n${['finish.js', 'agent-view.js', 'extra.js', 'roles.js'].map(f => readFileSync(new URL(f, sphereDir), 'utf8')).join('\n')}\n})(globalThis);\n`
const logicRun = engine + logicSrc
type Stage = { id: string; name: string; sub: string; status: string }
type Run = { state: string; stage: string; cost_usd: number; stages: Stage[]; gate: { id: string } | null; approvals: Record<string, unknown> }
type Check = { ok: boolean; text: string }
type Evidence = { ref: string; kind: string }
const L = vm.runInNewContext(`${logicRun}; DeckLogic`) as {
  isPlaceholder(b: unknown): boolean
  startingRun(run: unknown): unknown
  notesMoved(slide: unknown): { words: number; sections: { heading: string; lines: string[] }[]; off: number[] } | null
  notesChip(slide: unknown): string
  coverLook(deck: unknown): { bg: string; fg: string; kick: string } | null
  coverLogoFromHtml(html: string): string
  tableRows(b: unknown): string[][] | null
  evidenceFor(slide: unknown, evidence: unknown): Evidence[]
  statusOf(slide: unknown): string
  checksFor(id: string, slide: unknown, validation: unknown): Check[]
  approveGate(run: unknown, gate: string | null | undefined, by: string, at: string, choice?: unknown): (Run & { gate: null }) | null
  humanApproval(run: unknown, gate: string | null | undefined, by: string, at: string, choice?: unknown): { approvals: unknown; decisions: unknown } | null
  gateRequest(run: unknown, gate: string, kind: string, by: string, at: string): { decisions: unknown[]; gate_requests: unknown[] } | null
  GATES: Record<string, { body: string; title: string }>
  gateView(run: unknown, pick?: unknown): GateView | null
  gateHolds(run: unknown): boolean
  summaryOf(inputs: unknown, deck: unknown): { title: string; note: string }
  agencyShown(inputs: unknown): string
  footLabel(agency: unknown, client: unknown): string
  footBand(slide: unknown, n: unknown): string
  titleHtml(t: unknown): string
  nextKick(slide: unknown): string
  backupLine(count: unknown): string
  panelSlots(slide: unknown): string[]
  unlabelPanels(html: unknown, slots: unknown): string
  blockLines(b: unknown): string[]
  plainError(message: unknown, retry: boolean): string
  plainNotes(notes: unknown): string
  productionSummary(doc: unknown): { name: string; finals: number; to_supply: number; brief: unknown } | null
  startDefaults(data: unknown, manifest?: unknown): { client: string; project: string; text?: string }
  readLine(text: unknown): { client: string; project: string; how: string }
  promptChips(o: unknown): { client: { value: string; from: string }; project: { value: string; from: string }; read: string }
  stopAllOf(data: unknown): { on: boolean; chosen: boolean }
  stopAllPatch(on: boolean): unknown
  historyRows(run: unknown): { gate: string; by: string; text: string; line: string; when: string }[]
  upstreamSummary(data: unknown): { brief: { name: string; fields_filled: number; fields_total: number; mandatories: number } | null; research: { name: string; findings: number | null; rejected: number | null } | null; production: { name: string; finals: number; to_supply: number; brief: unknown } | null; any: boolean }
  territoriesSummary(doc: unknown): { name: string; sent: number; held_back: number; not_chosen: number; by: string; names: string[] } | null
  documentsOf(data: unknown): { name: string; text?: string }[]
  DOC_TEXT_MAX: number
  isTextDoc(name: unknown, type: unknown): boolean
  docEntry(name: string, text: unknown): { name: string; text?: string; production?: boolean }
  zipHoldsClan(buf: ArrayBuffer | Uint8Array): boolean
  removeDocPatch(data: unknown, name: string): Record<string, any> | null // eslint-disable-line @typescript-eslint/no-explicit-any
  docRead(x: unknown): boolean
  canReadDoc(name: unknown): boolean
  docStatus(data: unknown, name: string): { name: string; read: boolean; why?: string; note?: string } | null
  builtFrom(inputs: unknown, upstream: unknown, documents: unknown, type?: string | null, projection?: unknown): { tier: string; documents: string[]; brief: boolean; research: boolean }
  describeBuiltFrom(bf: unknown, hasPrompt?: boolean): { line: string; missing: string[] }
  canBuild(inputs: unknown, upstream: unknown, documents: unknown, projection?: unknown): { ok: boolean; message: string; line: string }
  gapView(intake: unknown): { brief_fields: unknown[]; slide_types: unknown[]; questions: { id: string; state: string; options: { id: string }[] }[]; hasGaps: boolean }
  answerPatch(qid: string, answer: unknown, at: string): unknown
  researchRequest(at: string): unknown
  upstreamChanged(res: unknown): { title: string }[]
  productionNotices(res: unknown): { document_id: string; text: string }[]
  exportName(meta: unknown): string
  deckTitleOf(meta: unknown): string
  retitle(current: unknown, want: string, lastSet: string): boolean
  kitNotices(res: unknown, data: unknown): { kind: string; document_id: string; published: boolean; canUpdate: boolean; text: string }[]
  lookPanel(data: unknown): { agency: { use: boolean; shown: boolean }; kits: { shown: boolean; pack: { name: string; version: number } | null; brand: { name: string; version: number } | null } }
  agencyPatch(use: boolean, by: string | null, at: string): unknown
  agencyLookNotice(data: unknown): { text: string; canUpdate: boolean; requested: boolean } | null
  brandLook(data: unknown, targets: unknown): { held: { id: string; name: string; version: number; swatches: string[] } | null; newer: number | null; client: string
    options: { id: string; name: string; version: number; default: boolean; swatches: string[] }[] }
  agencyUpdatePatch(at: string): unknown
  DECK_TYPES: { id: string; label: string; one_line: string; kind: string; looks: string; article: string }[]
  DECK_TYPE_CARDS: TypeCard[]
  cardOf(id: string): TypeCard | null
  typeCaption(card: unknown, format?: string, on?: boolean): string
  defaultSize(card: unknown, format?: string, on?: boolean): string
  recipesOn(data: unknown): boolean
  pickPatch(type: string | null, at: string, confirmed?: string[] | null): unknown
  offeredCards(data: unknown): { id: string; recipe_only: boolean }[]
  builtTypeOf(data: unknown): string | null
  recordedStages(data: unknown): string[]
  changeSheet(data: unknown, type: string): { free: boolean; needs: string[]; line: string; from: string | null; to: string } | null
  deckTypeOf(data: unknown): { id: string; kind: string; source: string; quote: string; skipped: boolean; hasQuestion: boolean }
  typeHints(type: string, data?: unknown): { type: string; items: string[]; line: string }
  kindOfType(type: string): string
  typePatch(data: unknown, type: string | null, at: string): unknown
  supplyCards(data: unknown): { id: string; fills: string; state: string; lines: string[] }[]
  toSupply(data: unknown): { count: number; covered: number; ids: string[] }
  confirmList(data: unknown): { items: { ref: string; kind: string; text: string; verified: { by: string; at: string } | null }[]; total: number; verified: number; open: number }
  verifyPatch(ref: string, at: string): unknown
  sourcedCounts(data: unknown): { toSupply: number; verified: number; total: number; open: number; supplied: number; sourced: number }
  AGENTS: Record<string, { n: number; name: string; mat: string; role: string; arcs: number[][]; circs: number[][] }>
  ACTIVITY_WORD: Record<string, string>
  circleSvg(opts: unknown): string
  agentState(run: unknown): { agent: string | null; activity: string; word: string; role: string; step_index: number | null; step_total: number | null; handoff: boolean; to: string | null }
  circleSizeFor(state: unknown): number
  circleCentreSize(w: unknown, h: unknown): number
  circleSays(who: unknown): string[]
  arcPath(cx: number, cy: number, rho: number, a0: number, sweep: number): string
  blend(from: unknown, to: unknown, p?: unknown): string
  runView(run: unknown, deck: unknown): RunView
  appendixOf(deck: unknown): { ids: string[]; count: number; selectable: boolean }
  deckApproval(data: unknown): DeckApproval | null
  approveDeck(run: unknown, by: string, at: string, opts?: { built_at?: string; again?: boolean }): Record<string, unknown> | null
  exportRows(exports: unknown, opts?: { hostPdf?: boolean; deck?: unknown; data?: unknown }): { why?: string; key: string; x: string; name: string; action: string; ready: boolean; file: string; note: string; scope?: string; copy?: string; copyNote?: string }[]
  clientCopyOf(exports: unknown, data?: unknown): { on: boolean; ready: boolean; held: number; withheld: string; line: string }
  makesNoPictures(data: unknown): boolean
  needsGroups(data: unknown): { total: number; groups: { key: string; label: string; say: string; count: number; shut: boolean; items: { text: string; ref: string; where: string }[] }[] } | null
  NEEDS_TOP: number
  needRank(item: unknown): number
  needsTop(data: unknown, n?: number): { total: number; shown: number; more: number; line: string; top: { key: string; label: string; say: string; count: number; shut: boolean; items: { text: string; ref: string; where: string }[] }[]; rest: { key: string; label: string; say: string; count: number; shut: boolean; items: { text: string; ref: string; where: string }[] }[] } | null
  keptOut(data: unknown): boolean
  coverageFile(data: unknown): string
  workingNotes(data: unknown): string
  workingNotesPage(md: string, title?: string): string
  printPresentedOnly(html: unknown): string
  noPictures(data: unknown): { slots: number; line: string } | null
  pictureLimit(data: unknown): { state: string; line: string; from?: number; to?: number; usd?: number; button?: string } | null
  pictureLimitPatch(data: unknown, by: string, at: string): { run: { picture_cap_raise: Record<string, unknown> } } | null
  makeSlides(data: unknown): { limit: number; presented: number; full: boolean; line: string; short: string; button: string; items: Record<string, { state: string; line: string }>; added: string[] } | null
  makeSlidePatch(data: unknown, id: string, by: string, at: string): { run: { add_slides: Record<string, unknown>[] } } | null
  lineupOf(data: unknown): { type: string; label: string; count: number; changed: boolean; items: { key: string; type: string; label: string; on: boolean; fixed: boolean; alt: boolean }[] } | null
  lineupPatch(data: unknown, key: string, on: boolean, by: string, at: string): { run: { lineup_choice: Record<string, unknown> | null } } | null
  moreSlides(data: unknown): { items: { id: string; type: string; title: string; state: string; line: string }[]; add: { type: string; label: string; state: string; line: string }[]; full: boolean; line: string } | null
  moreAddPatch(data: unknown, id: string, by: string, at: string): { run: Record<string, unknown> } | null
  movableId(data: unknown, sid: string): string
  moveOutPatch(data: unknown, sid: string, by: string, at: string): { run: Record<string, unknown> } | null
  writeSlidePatch(data: unknown, type: string, by: string, at: string): { run: { write_slides: Record<string, unknown>[] } } | null
  reportLine(data: unknown): { known: boolean; errors: number | null; line: string }
  thumbsFromHtml(html: unknown): { w: number; h: number; css: string; fonts: string[]; ids: string[]; slides: Record<string, string> } | null
  railThumb(sid: string, thumbs: unknown, pngs: unknown): { kind: string; src: string }
  miniLook(deck: unknown): { ink: string; paper: string; accent: string; muted: string; tint: string; on: string }
  miniForm(slide: unknown): { form: string; dark: boolean; pic: boolean; title: number; lines: number[] }
  miniSlide(slide: unknown, look?: unknown): string
  miniDark(slide: unknown, look: unknown): boolean
  changedSinceBuilt(changes: unknown): Record<string, boolean>
}
type TypeCard = {
  id: string; label: string; one_line: string; kind: string; flag: string; default_format: string; target: number | null; cap: number | null; max: number
  size: string; pictures: string; stages: string[]; spine: { type: string; section: string; purpose: string }[]; more: number
}
type DeckApproval = {
  state: string; agent: string; name: string; role: string; activity: string; word: string; by: string; at: string
  step_index: number | null; step_total: number | null; to_supply: number; verified: number; total: number; open: number; clear: boolean
}
type GateView = {
  id: string; body: string; title: string; lede: string; approve: string; edit_key: string; edit_label: string; hold: string; next: string
  dex: string; dex_proposed: boolean; known: boolean; first_pick: string | null; picked: string | null; asked: string[]
  territories: { id: string; n: string; name: string; thought: string; why: string }[]
  idea: { line: string; basis: string; basis_tone: string; territory: string; executions: { n: string; channel: string; summary: string; tag: string; tone: string }[]; rests_on: { label: string; tone: string }[] } | null
}
type RunRow = { n: string; title: string; sub: string; status: string; pill: string }
type RunView = { kind: string; title: string; lede: string; head: string; grid: boolean; items: RunRow[]; tail: string[]; stage: string; retryable: boolean }
// Results come from another realm, so their arrays are not this realm's Arrays: compare as plain JSON.
const plain = (v: unknown) => JSON.parse(JSON.stringify(v))

const stage = (id: string, status: string) => ({ id, name: id, sub: '', status })
const run = (): Run => ({
  state: 'gate', stage: 'storyline', cost_usd: 1,
  stages: [stage('inputs', 'done'), stage('storyline', 'now'), stage('territories', 'next'), stage('copy', 'next')],
  gate: { id: 'storyline', n: 1, of: 3, beats: [], checks: [] }, approvals: {},
})

test('an open gate holds: nothing after it is running', () => {
  assert.equal(L.gateHolds(run()), true)
  const bad = run()
  bad.stages[2].status = 'now'
  assert.equal(L.gateHolds(bad), false)
})

test('approving the open gate finishes it, starts the next stage and records who', () => {
  const next = L.approveGate(run(), 'storyline', 'Sai', '2026-10-15T10:00:00Z')!
  assert.equal(next.gate, null)
  assert.deepEqual(plain(next.stages.map((s: Stage) => s.status)), ['done', 'done', 'now', 'next'])
  assert.deepEqual(plain(next.approvals.storyline), { by: 'Sai', at: '2026-10-15T10:00:00Z', decision: 'approve' })
  assert.equal(next.stage, 'territories')
  assert.deepEqual(plain((next as unknown as { decisions: unknown }).decisions), [{ gate: 'storyline', kind: 'approve', by: 'Sai', at: '2026-10-15T10:00:00Z' }])
})

test('only the open gate can be approved, and the old run is not changed', () => {
  const r = run()
  assert.equal(L.approveGate(r, 'territories', 'Sai', 'x'), null)
  assert.equal(L.approveGate({ ...r, gate: null }, 'storyline', 'Sai', 'x'), null)
  L.approveGate(r, 'storyline', 'Sai', 'x')
  assert.equal(r.stages[1].status, 'now')
})

test('a placeholder is text only the user can supply', () => {
  assert.equal(L.isPlaceholder({ kind: 'text', text: '[Presenter name and role]' }), true)
  assert.equal(L.isPlaceholder({ kind: 'text', text: 'Anything', human: true }), true)
  assert.equal(L.isPlaceholder({ kind: 'text', text: 'A real line [1]' }), false)
})

test('evidence lists each cited ref once, and a ref the run lacks is shown as missing', () => {
  const slide = {
    blocks: [{ refs: ['f_12', 'brief:channels'] }, { refs: ['f_12'] }],
    claims: [{ refs: ['f_99'] }, { refs: [] }],
  }
  const got = L.evidenceFor(slide, { f_12: { kind: 'research finding', text: 'x' }, 'brief:channels': { kind: 'brief', text: 'y' } })
  assert.deepEqual(plain(got.map((e: Evidence) => e.ref)), ['f_12', 'brief:channels', 'f_99'])
  assert.equal(got[2].kind, 'not found')
})

test('slide status follows the engine: needs_human is needs-you', () => {
  assert.equal(L.statusOf({ status: 'needs_human' }), 'need')
  assert.equal(L.statusOf({ status: 'drafted' }), 'draft')
  assert.equal(L.statusOf({ status: 'from_source' }), 'src')
})

test('an unsourced line is labelled, not flagged as a missing source', () => {
  const slide = { blocks: [], claims: [{ text: 'a', refs: [], basis: 'opinion' }] }
  const checks = L.checksFor('s04', slide, { findings: {} })
  assert.ok(checks.every((c: Check) => c.ok))
  assert.ok(checks.some((c: Check) => /opinion/.test(c.text)))
})

test('no agency named shows nothing, never the placeholder', () => {
  assert.equal(L.agencyShown({ prompt: { agency: '' } }), '')
  assert.equal(L.agencyShown({ prompt: { agency: '[Agency]' } }), '')
  assert.equal(L.agencyShown({ prompt: { agency: ' Acme ' } }), 'Acme')
  // the foot of a slide in the review and present views (UAT 2026-11-23: "[Agency]" sat in every footer)
  assert.equal(L.footLabel('', 'Tidewell'), 'Tidewell')
  assert.equal(L.footLabel('[Agency]', 'Tidewell'), 'Tidewell')
  assert.equal(L.footLabel('Acme', 'Tidewell'), 'Acme · Tidewell')
  assert.equal(L.footLabel('', undefined), '')
})

test('the Start summary never says [Client], and a carried project starts a prompt too', () => {
  assert.equal(L.summaryOf({ prompt: {}, kind: 'agency', format: 'pitch' }, { order: [], slides: {} }).title, 'An agency pitch')
  const up = { p: { app: 'production-tool', project: { title: 'Tidewell Tides In launch' } }, b: { client: 'Tidewell Sparkling Water, a brand' } }
  const d = plain(L.startDefaults({ upstream: up })) as { text: string }
  assert.equal(d.text, 'A pitch deck for Tidewell Sparkling Water: Tidewell Tides In launch.')
  assert.equal((plain(L.startDefaults({})) as { text: string }).text, '')
})

test('a film that names itself (its own title still "Untitled project") starts the deck with the name it goes by, and the client it belongs to (pc live walk 2026-11-25)', () => {
  const scene = { id: 'scene_1', rank: 'a0', text: '', heading: 'INT. KITCHEN' }
  const shot = { id: 'shot_1', scene_id: 'scene_1', rank: 'a0', action: '  Warm sunlight   spills across a quiet kitchen counter.\nA hand reaches in.' }
  const film = { app: 'production-tool', project: { title: 'Untitled project' }, scenes: { scene_1: scene }, shots: { shot_1: shot }, briefs: {} }
  const m = { client: { id: 'cli_1', name: 'Copperell (pc test)' } }
  assert.deepEqual(plain(L.startDefaults({ upstream: { p: film } }, m)), {
    client: 'Copperell (pc test)', project: 'Warm sunlight spills across a quiet kitchen counter.',
    text: 'A pitch deck for Copperell (pc test): Warm sunlight spills across a quiet kitchen counter.',
  })
  // Its linked brief's title before the script, as the film names itself in Production (summary.ts autoName).
  const briefed = { ...film, briefs: { brief_1: { title: 'Copperell refill oil' } } }
  assert.equal((plain(L.startDefaults({ upstream: { p: briefed } }, m)) as { project: string }).project, 'Copperell refill oil')
  // A brief's client still wins over the document's own client; a name the person gave the film wins over all.
  const named = { ...film, project: { title: 'Kitchen light' } }
  assert.deepEqual(plain(L.startDefaults({ upstream: { p: named, b: { client: 'Copperell Home Ltd, a brand' } } }, m)), { client: 'Copperell Home Ltd', project: 'Kitchen light', text: 'A pitch deck for Copperell Home Ltd: Kitchen light.' })
  // Nothing to go by: no project, never "Untitled project".
  const blank = { app: 'production-tool', project: { title: 'Untitled project' } }
  assert.deepEqual(plain(L.startDefaults({ upstream: { p: blank } })), { client: '', project: '', text: '' })
  assert.equal(L.productionSummary(film)!.name, 'Warm sunlight spills across a quiet kitchen counter.')
  assert.equal(L.productionSummary(blank)!.name, 'Production project')
})

test('Built from names the Production project, and an empty block draws no bullet', () => {
  const prod = { p: { app: 'production-tool', project: { title: 'P' }, assets: {}, finals: {}, sizes: {} }, b: briefDoc, r: researchDoc }
  const bf = L.builtFrom({}, { d1: briefDoc, d2: researchDoc, p: prod.p }, [])
  assert.equal(L.describeBuiltFrom(bf, false).line, 'Built from: the brief, the research, the Production project')
  assert.equal(L.describeBuiltFrom({ tier: 'brief+research', documents: [], brief: true, research: true, production: true }, false).line, 'Built from: the brief, the research, the Production project')
  assert.deepEqual(plain(L.blockLines({ kind: 'bullets', items: [{ text: 'a' }, { text: ' ' }, 'b'] })), ['a', 'b'])
  assert.deepEqual(plain(L.blockLines({ kind: 'sketch', text: '' })), [])
  assert.deepEqual(plain(L.blockLines({ kind: 'kv', items: [['Why it fits', 'x'], ['Mood', '']] })), ['Why it fits: x', 'Mood'])
})

test('the notes a person reads carry no evidence block and no id', () => {
  assert.equal(L.plainNotes('Say it slowly (brief:audience, req:r6).\n\nEvidence:\n[brief:audience] brief field: x\n[f_ab12cdef] y'), 'Say it slowly.')
  assert.equal(L.plainNotes('Evidence:'), '')
  assert.equal(L.plainNotes(undefined), '')
})

test('a program error is never shown to a person as the reason a step failed', () => {
  const raw = 'TypeError: can only concatenate str (not "float") to str'
  assert.doesNotMatch(L.plainError(raw, true), /TypeError|concatenate/)
  assert.match(L.plainError(raw, true), /Try again picks up at the step that failed/)
  assert.doesNotMatch(L.plainError(raw, true), /by itself/)
  assert.match(L.plainError(raw, false), /Try it again/)
  assert.equal(L.plainError('The cost cap for this deck is reached.', false), 'The cost cap for this deck is reached.')
  assert.match(L.plainError('', true), /did not finish/)
})

test('the summary comes from the inputs, never fixed numbers', () => {
  const pitch = L.summaryOf({ prompt: { client: 'Lumen' }, kind: 'agency', format: 'pitch' }, { order: [], slides: {} })
  assert.match(pitch.title, /agency pitch for Lumen/i)
  const full = L.summaryOf({ prompt: { client: 'Lumen' }, kind: 'investor', format: 'full' }, { order: [], slides: {} })
  assert.match(full.title, /investor deck/i)
  assert.match(full.note, /story order/)
  // the length is the type's own (its recipe, through the generated card), never a fixed 18
  assert.match(pitch.note, /^About 10 slides, usually at most 12, then a hidden appendix\./)
  const inv = L.summaryOf({ prompt: {}, kind: 'investor', format: 'pitch' }, { order: [], slides: {} })
  assert.match(inv.note, /^About 12 slides, usually at most 15/)
  const tender = L.summaryOf({ prompt: {}, kind: 'agency', format: 'pitch', type: 'tender_response' }, { order: [], slides: {} })
  assert.match(tender.note, /^At most 18 slides, then a hidden appendix/)
  const cred = L.summaryOf({ prompt: {}, kind: 'agency', format: 'pitch', type: 'credentials' }, { order: [], slides: {} })
  assert.match(cred.note, /^About 10 slides, usually at most 14/)
})

// ── the page ──────────────────────────────────────────────────────────────
test('the host injects its bridge at the last </body>: the page has exactly one', () => {
  assert.equal(html.match(/<\/body>/gi)?.length, 1)
})

test('colours are tokens: no raw hex outside the token blocks and the studio mark', () => {
  const css = /<style>([\s\S]*?)<\/style>/.exec(html)![1]
  // The tokens live in :root rules; everything after the last token rule must use var(--…).
  const afterTokens = css.slice(css.indexOf('*,*::before'))
  const stripped = afterTokens.replace(/rgba?\([^)]*\)/g, '')
  assert.deepEqual(stripped.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [], [])
})

test('the screens say their styles through the shared classes: at most 25 inline style attributes, each a computed value or a one-off', () => {
  const inline = [...html.matchAll(/ style="([^"]*)"/g)].map(m => m[1])
  assert.ok(inline.length <= 25, `${inline.length} inline style attributes`)
  // what stays inline is worked out per render (a width, a size, a colour) or an empty state's own layout
  for (const v of inline) assert.ok(/' \+ /.test(v) || ['display:block;max-width:640px', 'white-space:pre-line'].includes(v), `inline style left: ${v}`)
  const css = /<style>([\s\S]*?)<\/style>/.exec(html)![1]
  const shared = [...css.matchAll(/^\.(u-[\w-]+)\{/gm)].map(m => m[1])
  assert.ok(shared.length >= 6 && shared.length <= 8, `shared classes: ${shared.join(', ')}`)
  for (const c of shared) assert.ok(html.split(`${c}`).length > 3, `.${c} is used`)
})

test('the agency\'s colours from clan:me land on :root as the shared tokens, as Brief and Research take them', async () => {
  const fakeRoot = () => {
    const props: Record<string, string> = {}, attrs: Record<string, string> = {}
    return { props, attrs, root: { style: { setProperty: (k: string, v: string) => { props[k] = v }, removeProperty: (k: string) => { delete props[k] } },
      setAttribute: (k: string, v: string) => { attrs[k] = v }, removeAttribute: (k: string) => { delete attrs[k] } } }
  }
  const a = fakeRoot()
  const m = mount({ inputs: { prompt: {} } }, undefined, {}, { me: { agency: { base: '#0B5E8A', accent: '#F2C14E' } }, root: a.root })
  assert.deepEqual(a.props, {}, 'asked only once the page has loaded, when the bridge is there')
  m.fire('load', {})
  await new Promise(r => setTimeout(r, 0))
  assert.deepEqual(a.props, { '--ag-base': '#0B5E8A', '--ag-acc': '#F2C14E', '--ag-base-ink': '#FFFFFF', '--ag-acc-ink': '#141413' })
  assert.equal(a.attrs['data-agency-accent'], undefined)
  // an accent used as a line (never a fill) keeps the base as the action, outlined
  const b = fakeRoot()
  mount({ inputs: { prompt: {} } }, undefined, {}, { me: { agency: { base: '#7A1E2C', accent: '#D7263D', accentUse: 'line' } }, root: b.root }).fire('load', {})
  await new Promise(r => setTimeout(r, 0))
  assert.equal(b.attrs['data-agency-accent'], 'line')
  assert.equal(b.props['--ag-act-line'], '#D7263D')
  // anything but two well-formed colours is left alone
  for (const me of [null, {}, { agency: { base: 'red', accent: '#F2C14E' } }, { agency: { base: '#0B5E8A' } }]) {
    const c = fakeRoot()
    mount({ inputs: { prompt: {} } }, undefined, {}, { me, root: c.root }).fire('load', {})
    await new Promise(r => setTimeout(r, 0))
    assert.deepEqual(c.props, {}, JSON.stringify(me))
  }
  // the primary button and the desk read those tokens
  assert.match(html, /\.btn\.go\{[^}]*var\(--ag-act-line,var\(--create\)\)/)
  assert.match(html, /--nd-desk:color-mix\(in srgb,var\(--ag-base\) 6%,#F6F1E7\)/)
})

test('the one action colour is --create and the tool identity is --tool, both on the agency\'s colours', () => {
  assert.match(html, /--create:var\(--ag-act\)/)
  assert.match(html, /--tool:var\(--ag-base\)/)
  assert.match(html, /--ag-base:#515BFF/)
  assert.match(html, /\.btn\.go\{[^}]*var\(--create\)/)
})

test('light and dark both define the surface tokens', () => {
  for (const tok of ['--nd-paper', '--nd-ink', '--nd-line', '--nd-paper-2', '--tool-ink']) {
    assert.ok((html.match(new RegExp(`${tok}:`, 'g')) ?? []).length >= 3, `${tok} in light, dark and OS-dark`)
  }
  // Deck's old names stay, as aliases of the shared tokens (as Brief keeps its build's names)
  for (const [old, nd] of [['--paper', '--nd-paper'], ['--ink', '--nd-ink'], ['--line', '--nd-line'], ['--soft', '--nd-paper-2'], ['--canvas', '--nd-desk']]) {
    assert.match(html, new RegExp(`${old}:var\\(${nd}\\)`), `${old} is an alias of ${nd}`)
  }
})

// ── the token layer, as a browser resolves it ──
// Top-level :root rules only (the @media OS-dark copy is checked to match the explicit dark rule), in cascade order:
// specificity first (:root, then :root[data-color-scheme…]), then source order. A selector naming any other attribute
// (data-agency-accent, data-theme) is a state the default page is not in.
function cssTokens(page: string, scheme: 'light' | 'dark'): Record<string, string> {
  const src = [...page.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(m => m[1]).join('\n').replace(/\/\*[\s\S]*?\*\//g, '')
  const rules: { spec: number; at: number; body: string }[] = []
  let depth = 0, sel = 0, inMedia = false, mediaDepth = -1
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]
    if (ch === '{') {
      const head = src.slice(sel, i).trim()
      if (head.startsWith('@')) { if (!inMedia) { inMedia = true; mediaDepth = depth } }
      else if (!inMedia) {
        const close = src.indexOf('}', i)
        const sels = head.split(',').map(x => x.trim())
        const ok = sels.filter(x => x === ':root' || x === ':root[data-color-scheme]' || x === `:root[data-color-scheme="${scheme}"]`)
        if (ok.length) rules.push({ spec: Math.max(...ok.map(x => 1 + (x.match(/\[/g) || []).length)), at: i, body: src.slice(i + 1, close) })
      }
      depth++; sel = i + 1
    } else if (ch === '}') { depth--; if (inMedia && depth === mediaDepth) inMedia = false; sel = i + 1 }
    else if (ch === ';' && depth === 0) sel = i + 1
  }
  rules.sort((a, b) => a.spec - b.spec || a.at - b.at)
  const out: Record<string, string> = {}
  for (const r of rules) for (const m of r.body.matchAll(/--([\w-]+)\s*:\s*([^;]+)/g)) out[m[1]] = m[2].trim()
  return out
}
function resolveToken(t: Record<string, string>, name: string, keep: string[] = [], seen: string[] = []): string {
  if (keep.includes(name)) return `var(--${name})`
  assert.ok(!seen.includes(name), `--${name} refers to itself`)
  const v = t[name]
  assert.ok(v !== undefined, `--${name} is defined`)
  return v.replace(/var\(--([\w-]+)(?:,([^()]*(?:\([^()]*\))?[^()]*))?\)/g, (_m, n: string, fb?: string) =>
    t[n] !== undefined || keep.includes(n) ? resolveToken(t, n, keep, [...seen, name]) : (fb ?? '').trim())
}
function colourHex(v: string): string | null {
  v = v.trim()
  if (/^#[0-9a-f]{6}$/i.test(v)) return v.toUpperCase()
  if (v === 'white') return '#FFFFFF'
  const m = /^color-mix\(in srgb,\s*(.+?)\s+([\d.]+)%,\s*(.+)\)$/.exec(v)
  if (!m) return null
  const a = colourHex(m[1]), b = colourHex(m[3]), p = Number(m[2]) / 100
  if (!a || !b) return null
  const ch = (x: string, i: number) => parseInt(x.slice(i, i + 2), 16)
  return '#' + [1, 3, 5].map(i => Math.round(ch(a, i) * p + ch(b, i) * (1 - p)).toString(16).padStart(2, '0')).join('').toUpperCase()
}
function hexLum(hex: string) {
  const c = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
}

test('Deck wears the same paper as Brief and Research: its resolved surface, ink, line and radius tokens equal theirs, light and dark', () => {
  const brief = readFileSync(new URL('templates/brief-maker/index.html', root), 'utf8')
  const research = readFileSync(new URL('templates/campaign-research/index.html', root), 'utf8')
  for (const scheme of ['light', 'dark'] as const) {
    const d = cssTokens(html, scheme), b = cssTokens(brief, scheme), r = cssTokens(research, scheme)
    // Brief: the panel-v3 tokens and the old names on them, fully resolved (Deck's default agency tint is Brief's)
    for (const t of ['nd-desk', 'nd-paper', 'nd-paper-2', 'nd-card', 'nd-ink', 'nd-ink-soft', 'nd-muted', 'nd-faint', 'nd-line', 'nd-line-strong',
      'nd-warn', 'nd-warn-soft', 'nd-ok', 'nd-ok-soft', 'ag-base', 'ag-acc', 'ag-act', 'ag-act-ink']) {
      assert.equal(resolveToken(d, t), resolveToken(b, t), `${scheme}: --${t} is Brief's`)
    }
    // Brief's old names sit on the panel-v3 tokens in light; in dark its older paper-desk rule outranks them (a more specific
    // selector), so there Deck's old names follow the panel-v3 dark that Brief's new parts and Research both wear
    // --ink3 is Brief's own faint words (#71675A in light, #9A9082 on dark): the panel-v3 faint read 3.1:1 (Review D, item 6)
    assert.equal(resolveToken(d, 'ink3'), scheme === 'light' ? '#71675A' : '#9A9082')
    for (const t of ['paper', 'card', 'soft', 'ink', 'ink2', 'line', 'line-soft']) {
      assert.equal(resolveToken(d, t), resolveToken(d, ({ paper: 'nd-paper', card: 'nd-card', soft: 'nd-paper-2', ink: 'nd-ink', ink2: 'nd-muted', ink3: 'nd-faint', line: 'nd-line', 'line-soft': 'nd-line' } as Record<string, string>)[t]), `--${t} is an alias`)
      if (scheme === 'light') assert.equal(resolveToken(d, t), resolveToken(b, t), `light: --${t} is Brief's`)
    }
    assert.equal(resolveToken(d, 'canvas'), resolveToken(b, 'nd-desk'), `${scheme}: Deck's desk is Brief's`)
    // Research names the same tokens without the nd- prefix and has its own default tint, so compare with the tint left open
    const keep = ['ag-base']
    for (const [mine, theirs] of [['nd-desk', 'desk'], ['nd-paper', 'paper'], ['nd-card', 'card'], ['nd-ink', 'ink'], ['nd-line', 'line'], ['nd-muted', 'muted'], ['nd-faint', 'faint']]) {
      assert.equal(resolveToken(d, mine, keep), resolveToken(r, theirs, keep), `${scheme}: --${mine} is Research's --${theirs}`)
    }
    // the radii: Research's scale (Brief has no radius tokens), and the shadows
    for (const t of ['r-sm', 'r-md', 'r-lg', 'shadow-card', 'shadow-paper']) assert.equal(resolveToken(d, t), resolveToken(r, t), `${scheme}: --${t} is Research's`)
  }
  assert.deepEqual(['r-sm', 'r-md', 'r-lg'].map(t => resolveToken(cssTokens(html, 'light'), t)), ['4px', '8px', '14px'])
})

test('Geist and Geist Mono are the type', () => {
  assert.match(html, /family=Geist:[^"]*family=Geist\+Mono/)
  assert.match(html, /--font-ui:"Geist"/)
  assert.match(html, /--font-mono:"Geist Mono"/)
  assert.match(html, /--f-display:var\(--font-ui\)/)
  assert.match(html, /--f-mono:var\(--font-mono\)/)
})

test('the app draws no brand of its own: the OS bar above it already carries the studio mark and name', () => {
  assert.ok(!html.includes('class="brand"'))
  assert.ok(!html.includes('rotate(-45 16 16)'))
})

test('the only inputs are the client and project chips, the agency field, the open prompt, the file picker, the gate-1 beat and the gate fields being written', () => {
  // package 39 (owner decision 2026-12-05): client and project are chips read from the line, no longer fields of their own up front
  // deck-simple-page: the agency field sits under Change, drawn once with its id (no field() helper any more)
  assert.equal([...html.matchAll(/field\('(\w+)'/g)].length, 0)
  assert.equal(html.match(/<input class="inp" id="agency"/g)?.length, 1)
  assert.deepEqual([...html.matchAll(/chip\('(\w+)', '/g)].map(m => m[1]), ['client', 'project'])
  assert.equal(html.match(/<input class="pchip-in"/g)?.length, 1, 'one chip input, drawn for each of the two chips')
  assert.equal(html.match(/<textarea/gi)?.length, 3) // the open prompt, the free-text box of a supply card, and the note for Write it again (package 65)
  assert.ok(html.includes('<textarea id="rwNote" rows="2" maxlength="600"'), 'package 65: the note for Write it again is a plain note, as Brief’s')
  // deck-beat-editor (owner approved 2026-11-25): the storyline beat being edited at gate 1 is written in place; deck-gate-edits (Sai,
  // 2026-11-29) writes the proposition, a route's words, the idea's words and a retry's note the same way, through one helper (inedField)
  assert.deepEqual(html.match(/contenteditable="[^"]*"/gi), ['contenteditable="plaintext-only"', 'contenteditable="plaintext-only"'])
  assert.match(html, /<div class="ined" id="beatEd" role="textbox"[^>]*contenteditable="plaintext-only"/)
  assert.match(html, /function inedField\(id, label, text, ph\) \{\n\s+return '<div class="ined" id="' \+ id \+ '" role="textbox"[^\n]*contenteditable="plaintext-only"/)
  const ids = [...html.matchAll(/inedField\('(\w+)'/g)].map(m => m[1])
  // package 67: the slide view's note for Make this slide again and its speaker notes are written in place the same way
  assert.deepEqual([...new Set(ids)].sort(), ['ideaEd_', 'propEd', 'retryNote', 'slAgainNote', 'slNotesEd', 'terrEd_name', 'terrEd_thought', 'terrEd_why'])
})

test('deck-simple-page: Start has no team-library card, no You will get panel, no export bullets and no Check panel', () => {
  const h = mount(intakeData).app.innerHTML
  for (const gone of ['From the team library', 'You will get', '<b class="u-strong">Web deck</b>', 'id="check"', 'class="lib']) assert.equal(h.includes(gone), false, gone)
  assert.ok(h.includes('<main class="start simple">'))
})

// ── intake, upstream and the page, driven through a stub DOM ───────────────
const briefDoc = {
  title: 'First Light brief', objectives: 'Be first', background: 'x', insight: '', mandatories: ['a', 'b'],
}
const researchDoc = { title: 'Lumen research', projection: { findings: { f1: { status: 'verified' }, f2: { status: 'rejected' } } } }

test('upstreamSummary: none, brief only, brief and research, research only', () => {
  assert.deepEqual(plain(L.upstreamSummary({})), { brief: null, research: null, production: null, territories: null, any: false })
  assert.equal(L.upstreamSummary({ upstream: 'junk' }).any, false)
  const b = L.upstreamSummary({ upstream: { d1: briefDoc } })
  assert.equal(b.brief?.name, 'First Light brief')
  assert.equal(b.brief?.fields_filled, 3)
  assert.equal(b.brief?.mandatories, 2)
  assert.equal(b.research, null)
  const both = L.upstreamSummary({ upstream: { d1: briefDoc, d2: researchDoc } })
  assert.ok(both.brief && both.research)
  assert.deepEqual(plain(both.research), { name: 'Lumen research', findings: 2, rejected: 1 })
  const r = L.upstreamSummary({ upstream: { d2: researchDoc } })
  assert.equal(r.brief, null)
  assert.equal(r.research?.rejected, 1)
})

const A = (n: string) => `sha256:${n.repeat(64).slice(0, 64)}`
const prodDoc = (over: Record<string, unknown> = {}) => ({
  app: 'production-tool', contract_version: '3', project: { id: 'proj_x', title: 'Lumen Water launch' },
  assets: {
    [A('a')]: { kind: 'image', origin: 'generated' },
    [A('b')]: { kind: 'image', origin: 'uploaded', rights: 'unknown' },
    [A('c')]: { kind: 'image', origin: 'uploaded', rights: 'licensed' },
    [A('d')]: { kind: 'image', origin: 'mock', rights: 'generated' },
    [A('e')]: { kind: 'video', origin: 'generated' },
    [A('f')]: { kind: 'image', origin: 'uploaded' },
  },
  finals: {
    final_1: { of: { kind: 'picture', id: 'pic_1' }, asset: A('a') },
    final_2: { of: { kind: 'picture', id: 'pic_2' }, asset: A('b') },
    final_3: { of: { kind: 'picture', id: 'pic_3' }, asset: A('c') },
    final_4: { of: { kind: 'picture', id: 'pic_4' }, asset: A('d') },
    final_5: { of: { kind: 'picture', id: 'pic_5' }, asset: A('e') },
    final_6: { of: { kind: 'picture', id: 'pic_6' }, asset: A('f') },
  },
  briefs: { brief_1: { title: 'Lumen awareness', spine: { insight: 'Nobody sees the tap', proposition: 'Every drop has a story.', mandatories: ['logo'] } } },
  ...over,
})

test('upstreamSummary: a Production project is its own card, never the brief or the research', () => {
  const p = L.upstreamSummary({ upstream: { 'doc-prod': prodDoc() } })
  assert.equal(p.research, null)
  // finals brought in: images that are not mock; to supply: stated unknown and an upload with nothing stated
  assert.deepEqual(plain(p.production), { name: 'Lumen Water launch', finals: 4, to_supply: 2, brief: { name: 'Lumen awareness', fields_filled: 3, mandatories: 1 } })
  assert.equal(p.any, true)
  assert.equal(L.upstreamSummary({ upstream: { 'doc-prod': prodDoc({ finals: {}, briefs: {} }) } }).production?.finals, 0)
})

test('UAT round 4 F26: a deck made from a Production project counts the brief and research the project carries, as the engine does', () => {
  const carried = prodDoc({ upstream: { 'doc-brief': { ...briefDoc, title: 'Copperell Refill', upstream: { 'doc-res': researchDoc } } } })
  const u = L.upstreamSummary({ upstream: { 'doc-prod': carried } })
  assert.equal(u.research?.name, 'Lumen research')   // round 4: "No research brought in" while the engine said brief+research
  assert.equal(u.brief?.name, 'Copperell Refill')
  assert.equal(u.production?.name, 'Lumen Water launch')
  const bf = L.builtFrom({}, { 'doc-prod': carried }, [])
  assert.equal(bf.tier, 'brief+research')
  assert.equal(bf.production, true)
  const d = L.describeBuiltFrom(bf, false)
  assert.equal(d.line, 'Built from: the brief, the research, the Production project')
  assert.ok(!d.missing.includes('No research brought in'))
  // the deck's own brief still wins over the one the project carries
  assert.equal(L.upstreamSummary({ upstream: { 'doc-prod': carried, d1: briefDoc } }).brief?.name, 'First Light brief')
  // research the brief holds as its own findings counts too
  const own = prodDoc({ upstream: { b: { ...briefDoc, findings: { f1: { status: 'verified' } } } } })
  assert.ok(L.upstreamSummary({ upstream: { p: own } }).research)
})

test('UAT round 4 F26: a Production project changed since the deck offers Update, and never changes the deck on its own', () => {
  const res = { upstream: [
    { app_id: 'ie.napkin.production', document_id: 'doc-prod', title: 'Copperell Refill', status: 'changed' },
    { app_id: 'ie.napkin.brief-maker', document_id: 'doc-brief', title: 'the brief', status: 'changed' },
    { app_id: 'ie.napkin.production', document_id: 'doc-p2', title: 'Other', status: 'current' },
  ] }
  const n = L.productionNotices(res)
  assert.equal(n.length, 1)
  assert.equal(n[0].document_id, 'doc-prod')
  assert.match(n[0].text, /Copperell Refill.*changed since this deck.*slides change only when you build again/)
  assert.deepEqual(plain(L.upstreamChanged(res)), [{ title: 'the brief' }], 'the project has its own notice, not the generic one')
  assert.deepEqual(plain(L.productionNotices(null)), [])
})

// features/portals-update-feedback.clan: what changed upstream is said in the OS's Portals only; the deck still reads it again on coming back.
test('UAT 5-tool run: a Final marked in Production after the deck opened is read again when the person comes back; Portals says so, not the page', async () => {
  let changed = false
  const asked: string[] = []
  const fetchImpl = (url: string, init?: { method?: string }) => {
    asked.push(`${init?.method ?? 'GET'} ${url}`)
    if (url.endsWith('/upstream')) {
      const status = changed ? 'changed' : 'current'
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ upstream: [{ app_id: 'ie.napkin.production', document_id: 'doc-prod', title: 'Brúach Switch', status, how: 'made_from', direct: true }] }) })
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve({}) })
  }
  const m = mount({ upstream: { 'doc-prod': prodDoc() } }, fetchImpl)
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(m.app.innerHTML.includes('data-prod-notice'), false, 'nothing changed yet')
  changed = true   // the person marks a Final in Production and comes back to the deck
  m.fire('focus', {})
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(asked.filter((a) => a.endsWith('/upstream')).length, 2, 'asked again on coming back')
  assert.equal(m.app.innerHTML.includes('data-prod-notice'), false)
  assert.equal(m.app.innerHTML.includes('Update from Production'), false)
})

test('UAT 5-tool run: an export keeps the letters of its name ("Brúach Switch", not "Br-ach-Switch")', () => {
  assert.equal(L.exportName({ project: 'Brúach Switch', client: 'Brúach Kombucha' }), 'Brúach-Kombucha-Brúach-Switch', 'whose and which')
  assert.equal(L.exportName({ project: 'Lumen Water refill launch', client: 'Lumen Water' }), 'Lumen-Water-refill-launch', 'the client once')
  assert.equal(L.exportName({ project: 'Refill', client: 'Lumen Water Refill Co' }), 'Lumen-Water-Refill-Co')
  assert.equal(L.exportName({ client: 'Lumen Water' }), 'Lumen-Water')
  assert.equal(L.exportName({ project: 'Lúnasa: Seán’s €5 cup' }), 'Lúnasa-Seán-s-5-cup')
  assert.equal(L.exportName({ project: '[Project]', client: 'Café Ölmüller' }), 'Café-Ölmüller', 'never a placeholder')
  assert.equal(L.exportName({ project: '../../etc/passwd' }), 'etc-passwd', 'no path in a file name')
  assert.equal(L.exportName({}), 'deck')
  assert.equal(L.exportName(null), 'deck')
})

test('Update from Production refused by the host says why in its words', async () => {
  const fetchImpl = (url: string) => url.endsWith('/attach/update')
    ? Promise.resolve({ ok: false, status: 409, json: () => Promise.resolve({ error: 'the document was locked by Shrey' }) })
    : Promise.resolve({ ok: true, json: () => Promise.resolve({ upstream: [{ app_id: 'ie.napkin.production', document_id: 'doc-prod', title: 'P', status: 'changed' }] }) })
  const m = mount({ upstream: { 'doc-prod': prodDoc() } }, fetchImpl)
  await new Promise((r) => setTimeout(r, 10))
  m.click({ prodUpdate: 'doc-prod' })
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(m.toastEl.textContent, 'Could not update: the document was locked by Shrey')
})

test('upstreamSummary: the Brief card shows the one a Production project froze only when the deck has none of its own', () => {
  const none = L.upstreamSummary({ upstream: { p: prodDoc() } })
  assert.equal(none.brief?.name, 'Lumen awareness')
  assert.equal(none.brief?.fields_filled, 3)
  const own = L.upstreamSummary({ upstream: { p: prodDoc(), d1: briefDoc } })
  assert.equal(own.brief?.name, 'First Light brief')
  assert.equal(L.upstreamSummary({ upstream: { p: prodDoc({ briefs: {} }) } }).brief, null)
  assert.equal(L.builtFrom({}, { p: prodDoc() }, []).brief, true)
})

test('the finals count reads rights as the engine does: stated is trusted, an edit follows its frame chain, and a size follows its source', () => {
  const gen = A('1'), edit = A('2'), orig = A('3'), made = A('4')
  const doc = prodDoc({
    assets: { [gen]: { kind: 'image', origin: 'generated' }, [edit]: { kind: 'image', origin: 'edited' }, [orig]: { kind: 'image', origin: 'uploaded' }, [made]: { kind: 'image', origin: 'generated' } },
    frames: {
      frame_g: { id: 'frame_g', kind: 'generated', asset: gen }, frame_e: { id: 'frame_e', kind: 'edited', parent_id: 'frame_g', asset: edit },
      frame_o: { id: 'frame_o', kind: 'original', asset: orig },
    },
    sizes: { size_1: { id: 'size_1', asset: made, from_asset: orig } },
    finals: { final_1: { of: { kind: 'frame', id: 'frame_e' }, asset: edit }, final_2: { of: { kind: 'size', id: 'size_1' }, asset: made } },
  })
  const p = L.productionSummary(doc)
  assert.equal(p?.finals, 2)
  assert.equal(p?.to_supply, 1) // the edit of a generated frame is placed; the size made from an uncleared upload waits
  assert.equal(L.productionSummary({ app: 'brief-maker' }), null)
})

test('a carried Territories document is the routes sent, never the brief or the research (territories-spinoff-out-deck)', () => {
  const terr = (over: Record<string, unknown> = {}) => ({
    title: 'Linea: territories', crew: [], projection: { findings: { f1: { status: 'verified' } } },
    territories: [{ id: 't_a', name: 'Already Started', rank: 1, status: 'live' }, { id: 't_b', name: 'Passenger Seat', rank: 2, status: 'live' }, { id: 't_c', name: 'Sunday', rank: 3, status: 'live' },
      { id: 't_k', name: 'Gone', rank: 4, status: 'killed' }],
    greenlit: [{ territory_id: 't_a', by: 'Shrey' }, { territory_id: 't_b', by: 'Shrey' }, { territory_id: 't_c', by: 'Shrey' }],
    sends: [{ id: 'snd_deck', to: 'deck-maker', territory_ids: ['t_b', 't_a', 't_k'], not_chosen: ['t_c'], by: 'Shrey', at: 'x', status: 'sent' }], ...over,
  })
  const t = L.territoriesSummary(terr())
  assert.deepEqual(plain(t), { name: 'Linea: territories', sent: 2, held_back: 0, not_chosen: 1, by: 'Shrey', names: ['Already Started', 'Passenger Seat'] })   // ranked, the killed one never travels
  assert.deepEqual(L.territoriesSummary(terr({ sends: [] }))?.names, ['Already Started', 'Passenger Seat', 'Sunday'])   // no send: the greenlit routes go
  assert.equal(L.territoriesSummary({ app: 'production-tool' }), null)
  // its projection (findings the host built) must not make it the research, and the brief beside it is still the brief
  const u = L.upstreamSummary({ upstream: { d_t: terr(), d_b: briefDoc } })
  assert.equal(u.research, null)
  assert.equal(u.brief?.name, 'First Light brief')
  assert.equal(u.territories?.sent, 2)
  assert.equal(L.upstreamSummary({ upstream: { d_t: terr() } }).any, true)   // a deck of routes alone can be built
  assert.equal(L.builtFrom({}, { d_t: terr() }, []).research, false)
})

test('builtFrom gives each tier of the shared contract', () => {
  const docs = [{ name: 'notes.txt' }]
  assert.deepEqual(plain(L.builtFrom({}, {}, [])), { tier: 'prompt', documents: [], brief: false, research: false })
  assert.deepEqual(plain(L.builtFrom({}, {}, docs)), { tier: 'prompt+documents', documents: ['notes.txt'], brief: false, research: false })
  assert.equal(L.builtFrom({}, { d2: researchDoc }, []).tier, 'research')
  assert.equal(L.builtFrom({}, { d1: briefDoc }, docs).tier, 'brief')
  const both = L.builtFrom({}, { d1: briefDoc, d2: researchDoc }, [])
  assert.deepEqual(plain(both), { tier: 'brief+research', documents: [], brief: true, research: true })
})

test('the Built from line says what is missing', () => {
  const none = L.describeBuiltFrom(L.builtFrom({}, {}, []), true)
  assert.match(none.line, /^Built from: your prompt/)
  assert.ok(none.missing.some(m => /numbers stay placeholders/.test(m)))
  const full = L.describeBuiltFrom(L.builtFrom({}, { d1: briefDoc, d2: researchDoc }, [{ name: 'a' }]), false)
  assert.equal(full.line, 'Built from: 1 document (a), the brief, the research')   // package 58: the line names the document
  assert.deepEqual(plain(full.missing), [])
})

test('the Build guard refuses only when there is no text, no document and no upstream', () => {
  assert.equal(L.canBuild({ prompt: { text: '  ' } }, {}, []).ok, false)
  assert.match(L.canBuild({ prompt: {} }, {}, []).message, /something to build from/)
  assert.equal(L.canBuild({ prompt: { text: 'a line' } }, {}, []).ok, true)
  assert.equal(L.canBuild({ prompt: {} }, {}, [{ name: 'a', text: 'words' }]).ok, true)   // package 60: a document the deck can read
  assert.equal(L.canBuild({ prompt: {} }, {}, [{ name: 'a' }]).ok, false, 'a file whose words are not kept gives nothing to build from')
  assert.equal(L.canBuild({ prompt: {} }, { d1: briefDoc }, []).ok, true)
})

test('answers and skips are patches at intake.answers.<qid>; unsafe or empty ones are refused', () => {
  assert.deepEqual(plain(L.answerPatch('q_a', { option_id: 'x' }, 't')), { intake: { answers: { q_a: { option_id: 'x', skipped: null, text: null, at: 't' } } } })
  assert.deepEqual(plain(L.answerPatch('q_a', { text: ' hi ' }, 't')), { intake: { answers: { q_a: { text: 'hi', skipped: null, option_id: null, at: 't' } } } })
  assert.deepEqual(plain(L.answerPatch('q_a', { skipped: true }, 't')), { intake: { answers: { q_a: { skipped: true, option_id: null, text: null, at: 't' } } } })
  assert.equal(L.answerPatch('q_a', { text: ' ' }, 't'), null)
  assert.equal(L.answerPatch('__proto__', { text: 'x' }, 't'), null)
})

test('gapView caps questions at 5 and a skipped question is not open', () => {
  const qs = Array.from({ length: 8 }, (_, i) => ({ id: 'q' + i, text: 'Q' + i, options: [] }))
  const g = L.gapView({ gaps: { brief_fields: [{ field: 'f', why: 'w' }] }, questions: qs, answers: { q0: { skipped: true }, q1: { text: 'a' } } })
  assert.equal(g.questions.length, 5)
  assert.deepEqual(plain(g.questions.slice(0, 3).map(q => q.state)), ['skipped', 'answered', 'open'])
  assert.equal(g.hasGaps, true)
  assert.equal(L.gapView(undefined).hasGaps, false)
})

test('RT1 16/113: the Check fold says its gaps in words, lists only the types this deck shows, and asks a supply card once', () => {
  const g = L.gapView({
    gaps: { brief_fields: [{ field: 'objectives', why: 'empty' }, { field: 'competitor_context', why: 'w' }, { field: 'smp', why: 'w' }, { field: 'channel_roles', why: 'w' }],
      slide_types: [{ type: 'measurement', why: 'w' }, { type: 'chart', why: 'w' }, { type: 'team', why: 'w' }] },
    questions: [{ id: 'q_supply_team', kind: 'supply', fills: 'team', text: 'Who would work on this, and in what role?' },
      { id: 'q_supply_credentials', kind: 'supply', fills: 'credentials', text: 'Which past cases would you show?' },
      { id: 'q_team', text: 'Who would do the work? Please give each person\'s name and role.' },
      { id: 'q_show', text: 'Has the client asked to see anything?', address: 'brief.mandatories' }],
  }, ['title', 'team', 'credentials', 'questions'])
  assert.deepEqual(plain(g.brief_fields), [{ name: 'Objectives', why: 'nothing you gave says it yet' }, { name: 'Competitors', why: 'w' },
    { name: 'Single-minded proposition', why: 'w' }, { name: 'What each channel does', why: 'w' }])
  assert.deepEqual(plain(g.slide_types), [{ name: 'The team', why: 'w' }])
  assert.deepEqual(plain(g.questions.map(q => q.id)), ['q_supply_team', 'q_supply_credentials', 'q_show'])
  assert.equal((g.questions[2] as unknown as { address: string }).address, 'For the brief’s must-haves')
})

test('upstreamChanged lists only changed sources and survives junk', () => {
  assert.deepEqual(plain(L.upstreamChanged({ upstream: [{ status: 'changed', title: 'T' }, { status: 'same' }] })), [{ title: 'T' }])
  assert.deepEqual(plain(L.upstreamChanged(null)), [])
  assert.deepEqual(plain(L.upstreamChanged({ upstream: 5 })), [])
})

const PACK_FROZEN = { pack: { name: 'Demo pack' }, kit: { version: 3, stewards: ['human:demo'] }, look: ['natural light'] }
const BRAND_FROZEN = { brand: { name: 'Demo brand' }, kit: { version: 5 }, visual: { colours: [] } }

test('an attached Style Pack or Brand Clan is never read as the brief or the research', () => {
  const u = L.upstreamSummary({ upstream: { 'pack-1': PACK_FROZEN, 'brand-1': BRAND_FROZEN, 'res-1': { findings: [{ id: 'fi_1', status: 'verified' }] } } })
  assert.equal(u.research?.name, 'Research')
  assert.equal(L.upstreamSummary({ upstream: { 'pack-1': PACK_FROZEN, 'brand-1': BRAND_FROZEN } }).any, false)
})

test('a changed Style Pack: a published version offers Update, unpublished changes only say so', () => {
  const data = { upstream: { 'pack-1': PACK_FROZEN } }
  const [pub] = L.kitNotices({ upstream: [{ status: 'changed', app_id: 'ie.napkin.style-pack', title: 'Demo pack', document_id: 'pack-1', version: 4, published: true, changelog: [{ version: 4, summary: 'Warmer light.' }] }] }, data)
  assert.equal(pub.text, 'The Style Pack "Demo pack" has v4 (this deck uses v3). What changed: Warmer light. Update to use it: the words stay the same; pictures made with the old one stay until you choose to remake them.')
  assert.equal(pub.canUpdate, true)
  const [draft] = L.kitNotices({ upstream: [{ status: 'changed', app_id: 'ie.napkin.style-pack', title: 'Demo pack', document_id: 'pack-1', version: 4, published: false }] }, data)
  assert.equal(draft.text, 'The Style Pack "Demo pack" has changes since v3 that are not published yet.')
  assert.equal(draft.canUpdate, false)
})

test('Update is offered only when the published version is above the frozen one, so unpublished edits are never pulled', () => {
  const data = { upstream: { 'pack-1': PACK_FROZEN } }
  const entry = (over: object) => ({ status: 'changed', app_id: 'ie.napkin.style-pack', title: 'Demo pack', document_id: 'pack-1', ...over })
  assert.equal(L.kitNotices({ upstream: [entry({ version: 3, published: true })] }, data)[0].canUpdate, false) // same version as the deck uses
  assert.equal(L.kitNotices({ upstream: [entry({ version: 2, published: true })] }, data)[0].canUpdate, false) // never back
  assert.equal(L.kitNotices({ upstream: [entry({ version: 4, published: false })] }, data)[0].canUpdate, false) // unpublished edits
  assert.equal(L.kitNotices({ upstream: [entry({ published: true })] }, data)[0].canUpdate, false) // version unknown: cannot tell
  assert.equal(L.kitNotices({ upstream: [entry({ version: 4, published: true })] }, data)[0].canUpdate, true)
})

test('the agency look notice offers update to current look and never re-dresses on its own', () => {
  const built = { deck: { meta: { theme: { agency: { id: 'a', rev: 1 } } } } }
  assert.equal(L.agencyLookNotice(built), null) // the runner has reported no current look
  assert.equal(L.agencyLookNotice({ ...built, run: { agency_look: { id: 'a', rev: 1 } } }), null) // nothing moved
  const moved = L.agencyLookNotice({ ...built, run: { agency_look: { id: 'a', rev: 2 } } })
  assert.match(moved?.text ?? '', /keeps the look it has/)
  assert.equal(moved?.canUpdate, true)
  assert.equal(moved?.requested, false)
  assert.equal(L.agencyLookNotice({ ...built, run: { agency_look: { id: 'a', rev: 2 } }, look: { agency_look: { use: false } } })?.canUpdate, false)
  assert.equal(L.agencyLookNotice({ ...built, run: { agency_look: { id: 'a', rev: 2 } }, look: { agency_look: { update_requested: 't' } } })?.requested, true)
  assert.equal(L.agencyLookNotice({ run: { agency_look: { id: 'a', rev: 2 } } }), null) // a deck with no stamped look has nothing to update
  assert.deepEqual(plain(L.agencyUpdatePatch('t')), { look: { agency_look: { update_requested: 't', via: 'review' } } })
  // Portals carries it (features/portals-update-feedback.clan): the deck's own row through its bar, its Update a bar action.
  assert.doesNotMatch(html, /data-agency-update|data-agency-look-notice/)
  assert.match(html, /kind: 'portal', id: 'agency-look', label: 'Agency look'/)
  assert.match(html, /m\.type === 'clan:bar-action' && m\.id === 'agency-look'\) askAgencyLook\(\)/)
})

test('a changed Brand Clan says it changes colours, type and logos only', () => {
  const [n] = L.kitNotices({ upstream: [{ status: 'changed', app_id: 'ie.napkin.brand', title: 'Demo brand', document_id: 'brand-1', version: 6, version: 6, published: { revision: 'sha256:x' } }] }, { upstream: { 'brand-1': BRAND_FROZEN } })
  assert.equal(n.text, 'The brand kit "Demo brand" has v6 (this deck uses v5). Update changes colours, type and logos only.')
  assert.equal(n.kind, 'brand')
  assert.equal(n.canUpdate, true)
})

test('kit notices ignore current kits and other sources, and survive junk; upstreamChanged leaves kits to them', () => {
  assert.deepEqual(plain(L.kitNotices({ upstream: [{ status: 'current', app_id: 'ie.napkin.style-pack' }, { status: 'changed', app_id: 'ie.napkin.campaign-research', title: 'R' }] }, {})), [])
  assert.deepEqual(plain(L.kitNotices(null, null)), [])
  assert.deepEqual(plain(L.upstreamChanged({ upstream: [{ status: 'changed', app_id: 'ie.napkin.style-pack', title: 'P' }, { status: 'changed', app_id: 'ie.napkin.campaign-research', title: 'R' }] })), [{ title: 'R' }])
})

test('the Start look panel: the agency opt-out shows once the deck has met an agency look, the kits only with the library on', () => {
  const base = { upstream: { 'pack-1': PACK_FROZEN, 'brand-1': BRAND_FROZEN } }
  const off = L.lookPanel(base)
  assert.equal(off.agency.use, true)
  assert.equal(off.agency.shown, false)
  assert.equal(L.lookPanel({ deck: { meta: { theme: { agency: { id: 'a', rev: 1 } } } } }).agency.shown, true)
  assert.equal(L.lookPanel({ run: { agency_look: { id: 'a' } } }).agency.shown, true)
  assert.equal(off.kits.shown, false)
  assert.equal(off.kits.pack, null)
  const on = L.lookPanel({ ...base, inputs: { library: { enabled: true } }, look: { agency_look: { use: false } } })
  assert.equal(on.agency.use, false)
  assert.equal(on.agency.shown, true)
  // Brand Clan phase 2 (approved 2026-11-23): a Brand Clan is the Look card's own row (brandLook), shown with the library on or off, so
  // it is no longer also a library "Brand kit" line here.
  assert.deepEqual(plain(on.kits), { shown: true, pack: { name: 'Demo pack', version: 3 }, brand: null })
  assert.equal(L.lookPanel(null).agency.use, true)
})

test('the agency opt-out writes only look.agency_look, as appearance', () => {
  assert.deepEqual(plain(L.agencyPatch(false, null, 't')), { look: { agency_look: { use: false, via: 'start' } } })
  assert.deepEqual(plain(L.agencyPatch(true, 'human:demo', 't')), { look: { agency_look: { use: true, via: 'start', by: 'human:demo', at: 't' } } })
  assert.match(html, /id="agencyLook"/)
  assert.doesNotMatch(html, /data-kit-update|data-kit-notice/, 'a changed kit is a linked document: Portals offers its Update (features/portals-update-feedback.clan)')
})

test('the researchRequest patch is only { status: asked, at }', () => {
  assert.deepEqual(plain(L.researchRequest('t')), { research_request: { status: 'asked', at: 't' } })
})

test('nothing in the app writes inputs.brief or inputs.research', () => {
  assert.equal(/inputs\.(brief|research)\b/.test(html), false)
  assert.equal(/put\(\{\s*inputs:\s*inputs/.test(html), false)
  assert.equal(/Needed/.test(html), false)
})

// A stub DOM: enough to run the page script, render, and click.
type Writes = { obj: Record<string, unknown>; action: string }[]
type MountOpts = { apiProxy?: (kind: string, payload: { task: string; input: Record<string, unknown> }) => Promise<unknown>; timers?: boolean
  exportDoc?: (kind: string, name: string, html: string) => Promise<unknown>
  /** The document's manifest (window.__CLAN__.manifest) and the tab's session storage, for the job-ownership tests. */
  manifest?: Record<string, unknown>; session?: Map<string, string>
  /** Browser globals the stub leaves out (deck-thumbnails: Element, IntersectionObserver, CSSStyleSheet). */
  globals?: Record<string, unknown>
  /** What the shell answers to clan:me, and the page's :root (its style and attributes), for the agency-colour test. */
  me?: unknown; root?: Record<string, unknown> }
function mount(data: Record<string, unknown>, fetchImpl?: unknown, extraEls: Record<string, unknown> = {}, opts: MountOpts = {}) {
  const writes: Writes = []
  const handlers: Record<string, ((e: unknown) => void)[]> = {}
  const app = { innerHTML: '' }
  const toastEl = { textContent: '', classList: { add() {}, remove() {} }, _t: 0 }
  const els: Record<string, unknown> = { app, toast: toastEl, ...extraEls }
  const doc: Record<string, unknown> = {
    getElementById: (id: string) => els[id] ?? null,
    addEventListener: (t: string, f: (e: unknown) => void) => { (handlers[t] ||= []).push(f) },
    // booth-agent: the shared job block (NapkinRoles.side) puts its one style sheet in the head when it first draws
    createElement: () => ({ id: '', textContent: '' }), head: { appendChild() {} },
    title: '',
    ...(opts.root ? { documentElement: opts.root } : {}),
  }
  const win: Record<string, unknown> = {
    __CLAN__: { data, ...(opts.manifest ? { manifest: opts.manifest } : {}) },
    clan: { patchData: (obj: Record<string, unknown>, o: { action: string }) => { writes.push({ obj, action: o.action }); return Promise.resolve() },
            ...(opts.apiProxy ? { apiProxy: opts.apiProxy } : {}), ...(opts.exportDoc ? { exportDoc: opts.exportDoc } : {}),
            ...(opts.me !== undefined ? { me: () => Promise.resolve(opts.me) } : {}) },
    addEventListener: (t: string, f: (e: unknown) => void) => { (handlers['win:' + t] ||= []).push(f) },
  }
  const timers: { fn: () => void; ms: number }[] = []   // with opts.timers the page's timeouts wait here until a test runs them
  const fakeTimeout = (fn: () => void, ms: number) => { if (ms >= 3000 && ms !== 4000 && ms !== 6000) return 0; timers.push({ fn, ms }); return timers.length }   // the toast's own timer is not a poll
  const src = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).pop()!
  const ss = opts.session
  const sessionStorage = ss ? { getItem: (k: string) => ss.get(k) ?? null, setItem: (k: string, v: string) => { ss.set(k, String(v)) }, removeItem: (k: string) => { ss.delete(k) } } : undefined
  const ctx = vm.createContext({ window: win, document: doc, navigator: { userAgent: 'Mac' }, fetch: fetchImpl, Promise, ...(sessionStorage ? { sessionStorage } : {}), atob, btoa, TextDecoder, Uint8Array, setTimeout: opts.timers ? fakeTimeout : setTimeout, clearTimeout: opts.timers ? () => {} : clearTimeout, Date, ...(opts.globals || {}) })
  vm.runInContext(logicRun, ctx)
  vm.runInContext(src, ctx)
  const click = (attrs: Record<string, string>, id = '') =>
    handlers.click.forEach(h => h({ target: { closest: () => ({ dataset: attrs, id }) } }))
  const fire = (t: string, e: Record<string, unknown>) => (handlers['win:' + t] || []).forEach(h => h(e))
  const change = (dataset: Record<string, string>, id = '') => (handlers.change || []).forEach(h => h({ target: { dataset, id } }))
  // one event for every listener, as a browser dispatches it: a key one listener handled (preventDefault) is defaultPrevented for the next
  const key = (k: string, target: Record<string, unknown> = {}, mods: Record<string, unknown> = {}) => {
    const ev: Record<string, unknown> = { key: k, target, preventDefault() { ev.defaultPrevented = true }, ...mods }
    ;(handlers.keydown || []).forEach(h => h(ev))
  }
  const docFire = (t: string, e: Record<string, unknown> = {}) => (handlers[t] || []).forEach(h => h(e))   // present-hero: fullscreenchange
  const input = (target: Record<string, unknown>) => (handlers.input || []).forEach(h => h({ target }))   // package 39: a keystroke in a Start field
  return { app, writes, click, toastEl, doc, timers, fire, win, change, key, input, docFire }
}

// package 59: the step the deck is at, as the three-step line (Ask, Agents, Deck) marks it: the screen's id, or '' when none is marked
const stepOn = (h: string) => /<span class="fl-st on" data-flow="(\w+)" aria-current="step">/.exec(h)?.[1] ?? ''
const hostile = '<img src=x onerror=alert(1)>'
const intakeData = {
  inputs: { prompt: { client: 'Lumen', project: 'P', text: '' }, documents: [{ name: hostile }], kind: 'agency', format: 'pitch' },
  upstream: { d1: { ...briefDoc, title: hostile } },
  intake: {
    gaps: { brief_fields: [{ field: hostile, why: 'w' }], slide_types: [{ type: 'team', why: 'none' }] },
    questions: [{ id: 'q_a', text: hostile, options: [{ id: 'o1', label: hostile }], allow_text: true }],
  },
}

test('markup in a brief name, a document name, a gap or a question is escaped', () => {
  const m = mount(intakeData)
  assert.ok(m.app.innerHTML.includes('Using what is already here'))
  assert.equal(m.app.innerHTML.includes('<img'), false)
  assert.ok(m.app.innerHTML.includes('&lt;img'))
})

test('the screens speak agency language: no engine, gate, replay, middleware or upstream in the words people read', () => {
  const dir = new URL('templates/deck-maker/example/states/', root)
  const names = readdirSync(dir).filter(f => f.endsWith('.yaml')).map(f => f.replace(/\.yaml$/, ''))
  assert.ok(names.length > 10)
  const internal = /\b(engines?|gates?|replays?|middleware|upstream|segments?|json|payload|schema)\b/i
  for (const n of names) {
    const raw = readFileSync(new URL(`${n}.yaml`, dir), 'utf8')
    const screens = [mount(fixture(n)).app.innerHTML, downloads(n).app.innerHTML, present(n).app.innerHTML]   // package 59: Review with its Downloads, and Full screen
    for (const h of screens) {
      // the words on screen: text between tags; what the run itself wrote (the fixture's own text) is the run's, not ours
      for (const m of h.replace(/<script[\s\S]*?<\/script>/g, '').matchAll(/>([^<]+)</g)) {
        const text = m[1].trim()
        if (!text || !internal.test(text)) continue
        const said = text.replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"')
        assert.ok(raw.includes(said) || said.split(/[.:;] /).some(part => part.length > 12 && raw.includes(part)), `${n}: "${text}"`)
      }
    }
  }
})

test('deck-simple-page: Start is one heading, one box, four small menus, the Using row, a folded Change and one Build deck', () => {
  const h = mount(intakeData).app.innerHTML
  const start = /<main class="start simple">([\s\S]*?)<\/main>/.exec(h)?.[1] ?? ''
  assert.equal((start.match(/<h2 class="isec">/g) || []).length, 1, 'one heading')
  assert.equal((start.match(/<textarea/g) || []).length, 1, 'one box')
  assert.deepEqual([...start.matchAll(/data-pick-menu="(\w+)"/g)].map(m => m[1]), ['type', 'use', 'look', 'signoffs'])
  assert.ok(start.indexOf('data-picks') < start.indexOf('data-using') && start.indexOf('data-using') < start.indexOf('data-change') && start.indexOf('data-change') < start.indexOf('id="build"'))
  assert.match(start, /<details class="chg" data-change><summary>Change: /, 'Change is folded')
  assert.equal((start.match(/id="build"/g) || []).length, 1)
  assert.equal(/<span class="mono eyebrow">\d{2}<\/span>/.test(start), false, 'no numbered sections')
  assert.match(start, /data-estimate>About [\d.]+ min · 1 sign-off <span class="pill plain">estimate<\/span>/, 'the estimate says it is one, with no price')
})

test('Start with nothing brought in says so and still offers Build', () => {
  const m = mount({ inputs: { prompt: { text: 'a line' } } })
  assert.ok(m.app.innerHTML.includes('Nothing brought in yet. The deck builds from your line and any files you add.'))
  assert.ok(m.app.innerHTML.includes('data-src-toggle="production" data-src-kind="production" disabled>'), 'Production: none yet, not tickable')
  assert.doesNotMatch(m.app.innerHTML, /id="build"[^>]*disabled/)
})

test('Build with nothing to build from is refused and writes nothing', () => {
  const m = mount({ inputs: { prompt: {} } })
  m.click({}, 'build')
  assert.equal(m.writes.length, 0)
  assert.match(m.toastEl.textContent, /something to build from/)
})

test('Build writes the person\'s inputs and never the brief or research', () => {
  const m = mount({ inputs: { prompt: { text: 'a line' } }, upstream: { d1: briefDoc } })
  m.click({}, 'build')
  assert.equal(m.writes.length, 1)
  const inputs = (m.writes[0].obj as { inputs: Record<string, unknown> }).inputs
  assert.deepEqual(Object.keys(inputs).sort(), ['format', 'kind', 'prompt'])
})

test('the strengthen click writes research_request only', () => {
  const m = mount(intakeData)
  m.click({}, 'strengthen')
  assert.equal(m.writes.length, 1)
  assert.deepEqual(Object.keys(m.writes[0].obj), ['research_request'])
  assert.equal((m.writes[0].obj.research_request as { status: string }).status, 'asked')
  assert.match(m.toastEl.textContent, /needs the server/)
})

test('answering and skipping write at intake.answers and nothing else', () => {
  const m = mount(intakeData)
  m.click({ qopt: 'o1', q: 'q_a' })
  m.click({ qskip: 'q_a' })
  assert.equal(m.writes.length, 2)
  for (const w of m.writes) assert.deepEqual(Object.keys((w.obj as { intake: { answers: object } }).intake.answers), ['q_a'])
})

test('a changed source draws no notice on the page (Portals says so), and nothing when the call fails', async () => {
  const ok = mount(intakeData, () => Promise.resolve({ ok: true, json: () => Promise.resolve({ upstream: [{ status: 'changed', title: hostile }] }) }), {}, { timers: true })
  await new Promise(r => setTimeout(r, 10))
  assert.equal(ok.app.innerHTML.includes('data-up-changed'), false)
  assert.equal(ok.app.innerHTML.includes('<img'), false)
  const bad = mount(intakeData, () => Promise.reject(new Error('no host')), {}, { timers: true })   // the engine check retries: its timers wait here
  await new Promise(r => setTimeout(r, 10))
  assert.equal(bad.app.innerHTML.includes('data-up-changed'), false)
  const absent = mount(intakeData)
  assert.equal(absent.app.innerHTML.includes('data-up-changed'), false)
})

// ── fixes from review ──────────────────────────────────────────────────────
const spunOff = { title: 'R', campaign: { name: 'X' }, report: { headline: 'h' }, selection: {}, materials: {} }

test('a spun-off research document (no projection) shows no invented finding counts', () => {
  const r = L.upstreamSummary({ upstream: { d2: spunOff } }).research
  assert.deepEqual(plain(r), { name: 'R', findings: null, rejected: null })
  const m = mount({ inputs: { prompt: {} }, upstream: { d2: spunOff } })
  assert.equal(/0 findings|0 rejected/.test(m.app.innerHTML), false)
  assert.ok(m.app.innerHTML.includes('Research <span class="usub">report</span>'), 'deck-simple-page: the Using chip says report, no count')
})

test('empty or all-rejected material is not a source', () => {
  const rejected = { title: 'R', projection: { findings: { f1: { status: 'rejected' } } } }
  assert.equal(L.canBuild({ prompt: {} }, { d2: rejected }, []).ok, false)
  assert.deepEqual(plain(L.builtFrom({}, { d2: rejected }, [])), { tier: 'prompt', documents: [], brief: false, research: false })
  assert.equal(L.canBuild({ prompt: { text: '' } }, { a: { background: '', objectives: '' } }, []).ok, false)
  assert.equal(L.builtFrom({}, { a: { background: '' } }, []).brief, false)
  assert.equal(L.canBuild({ prompt: { text: '' } }, { r: { report: {} } }, []).ok, false)
  assert.equal(L.canBuild({ prompt: { text: '' } }, { r: { campaign: { name: 'X' }, report: { headline: ' ' } } }, []).ok, false)
  assert.equal(L.canBuild({ prompt: {} }, { d2: spunOff }, []).ok, true)
  assert.equal(L.builtFrom({}, { d2: spunOff }, []).tier, 'research')
})

test('gapView drops unanswerable question ids, duplicate ids and options with no id', () => {
  const g = L.gapView({ questions: [
    { id: 'a b', text: 't' }, { id: 'a/b', text: 't' }, { id: 'q1', text: 'one', options: [{}, { id: 'o', label: 'O' }] }, { id: 'q1', text: 'dup' },
  ] })
  assert.deepEqual(plain(g.questions.map(q => q.id)), ['q1'])
  assert.deepEqual(plain(g.questions[0].options.map(o => o.id)), ['o'])
})

test('a typed free-text answer survives a re-render caused by something else', () => {
  const data = { inputs: { prompt: {} }, intake: { questions: [{ id: 'q1', text: 'One' }, { id: 'q2', text: 'Two' }] } }
  const handlers: Record<string, ((e: unknown) => void)[]> = {}
  const els: Record<string, { value: string }> = { qt_q2: { value: 'half typed' } }
  const app: { innerHTML: string } = { innerHTML: '' }
  const doc = {
    getElementById: (id: string) => (id === 'app' ? app : id in els ? els[id] : null),
    addEventListener: (t: string, f: (e: unknown) => void) => { (handlers[t] ||= []).push(f) },
    title: '',
  }
  const win = { __CLAN__: { data }, clan: { patchData: () => Promise.resolve() }, addEventListener() {} }
  const src = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).pop()!
  const ctx = vm.createContext({ window: win, document: doc, navigator: { userAgent: 'Mac' }, Promise, setTimeout, clearTimeout, Date })
  vm.runInContext(logicRun, ctx)
  vm.runInContext(src, ctx)
  // The re-render redraws the inputs empty; the typed text must be put back.
  Object.defineProperty(app, 'innerHTML', { set() { els.qt_q2 = { value: '' } }, get: () => '' })
  handlers.click.forEach(h => h({ target: { closest: () => ({ dataset: { act: 'notes' }, id: '' }) } }))   // any press that draws the page again
  assert.equal(els.qt_q2.value, 'half typed')
})

test('Attach keeps the files that went in when another fails, and names the one that failed', async () => {
  const writes: Record<string, unknown>[] = []
  const handlers: Record<string, ((e: unknown) => void)[]> = {}
  const toastEl = { textContent: '', classList: { add() {}, remove() {} }, _t: 0 }
  const els: Record<string, unknown> = { app: { innerHTML: '' }, toast: toastEl }
  const doc = {
    getElementById: (id: string) => els[id] ?? null,
    addEventListener: (t: string, f: (e: unknown) => void) => { (handlers[t] ||= []).push(f) },
    title: '',
  }
  const win = {
    __CLAN__: { data: { inputs: { prompt: {} } } },
    clan: {
      patchData: (obj: Record<string, unknown>) => { writes.push(obj); return Promise.resolve() },
      uploadAsset: (name: string) => (name === 'bad.pdf' ? Promise.resolve({ ok: false }) : Promise.resolve({ ok: true })),
    },
    addEventListener() {},
  }
  const src = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).pop()!
  const ctx = vm.createContext({ window: win, document: doc, navigator: { userAgent: 'Mac' }, Promise, setTimeout, clearTimeout, Date })
  vm.runInContext(logicRun, ctx)
  vm.runInContext(src, ctx)
  const f = (name: string) => ({ name, arrayBuffer: () => Promise.resolve(new ArrayBuffer(1)) })
  const input = { id: 'attach', files: [f('a.pdf'), f('bad.pdf'), f('c.pdf')], value: 'x' }
  handlers.change.forEach(h => h({ target: input }))
  await new Promise(r => setTimeout(r, 20))
  assert.equal(writes.length, 1)
  const docs = (writes[0] as { inputs: { documents: { name: string }[] } }).inputs.documents
  assert.deepEqual(plain(docs.map(x => x.name)), ['a.pdf', 'c.pdf'])
  assert.match(toastEl.textContent, /bad\.pdf/)
  assert.equal(input.value, '')
})

// Package 58: the host never hands an attached file's bytes to the build, so a plain-text file's words are kept with its entry and the
// engine reads them as a source. Before, the entry was a bare name and the deck said 'Built from: your prompt'.
test('Attach keeps a plain-text file\'s words with its entry, lists a PDF without them, and keeps earlier words on the next attach', async () => {
  const brief = 'Zestcrate (FICTIONAL) client brief\r\nZestcrate delivers 14,000 citrus boxes a month.\r\n'
  const writes: Record<string, unknown>[] = []
  const handlers: Record<string, ((e: unknown) => void)[]> = {}
  const els: Record<string, unknown> = { app: { innerHTML: '' }, toast: { textContent: '', classList: { add() {}, remove() {} }, _t: 0 } }
  const doc = { getElementById: (id: string) => els[id] ?? null, addEventListener: (t: string, f: (e: unknown) => void) => { (handlers[t] ||= []).push(f) }, title: '' }
  const data = { inputs: { prompt: {}, documents: [{ name: 'earlier-notes.md', text: '# Earlier notes\nStores: 9.' }] } }
  const win = {
    __CLAN__: { data },
    clan: { patchData: (obj: Record<string, unknown>) => { writes.push(obj); return Promise.resolve() }, uploadAsset: () => Promise.resolve({ ok: true }) },
    addEventListener() {},
  }
  const src = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).pop()!
  const ctx = vm.createContext({ window: win, document: doc, navigator: { userAgent: 'Mac' }, Promise, setTimeout, clearTimeout, Date, TextDecoder })
  vm.runInContext(logicRun, ctx)
  vm.runInContext(src, ctx)
  const f = (name: string, text: string, type = '') => ({ name, type, arrayBuffer: () => Promise.resolve(new TextEncoder().encode(text).buffer) })
  handlers.change.forEach(h => h({ target: { id: 'attach', files: [f('zestcrate-brief.txt', brief, 'text/plain'), f('rate-card.pdf', '%PDF-1.7 binary')], value: 'x' } }))
  await new Promise(r => setTimeout(r, 20))
  assert.equal(writes.length, 1)
  const docs = (writes[0] as { inputs: { documents: { name: string; text?: string }[] } }).inputs.documents
  assert.deepEqual(plain(docs.map(x => x.name)), ['earlier-notes.md', 'zestcrate-brief.txt', 'rate-card.pdf'])
  assert.equal(docs[0].text, '# Earlier notes\nStores: 9.', 'the earlier file keeps its words')
  assert.equal(docs[1].text, 'Zestcrate (FICTIONAL) client brief\nZestcrate delivers 14,000 citrus boxes a month.\n', 'the words, line ends made plain')
  assert.equal('text' in docs[2], false, 'a PDF is listed, not read here')
})

// UAT G1 11: a zip's central directory, as the page reads it (names only; no local headers are needed for the check)
function zipOf(names: string[]): Uint8Array {
  const parts: number[] = []
  const u16 = (v: number) => [v & 255, (v >> 8) & 255], u32 = (v: number) => [...u16(v & 0xffff), ...u16(v >>> 16)]
  for (const n of names) {
    const nb = [...new TextEncoder().encode(n)]
    parts.push(...u32(0x02014b50), ...new Array(24).fill(0), ...u16(nb.length), ...u16(0), ...u16(0), ...new Array(12).fill(0), ...nb)
  }
  const cd = parts.length
  return new Uint8Array([...parts, ...u32(0x06054b50), 0, 0, 0, 0, ...u16(names.length), ...u16(names.length), ...u32(cd), ...u32(0), 0, 0])
}

test('UAT G1 11: only a zip holding one <project>.clan at its top level is read as a Production export', () => {
  assert.equal(L.zipHoldsClan(zipOf(['lumen.clan', 'assets/' + 'a'.repeat(64) + '.png'])), true)
  assert.equal(L.zipHoldsClan(zipOf(['notes.txt', 'photo.jpg'])), false, 'a junk zip')
  assert.equal(L.zipHoldsClan(zipOf(['a.clan', 'b.clan'])), false, 'an export holds one')
  assert.equal(L.zipHoldsClan(zipOf(['inner/lumen.clan'])), false, 'not at the top level')
  assert.equal(L.zipHoldsClan(zipOf(['document.json'])), false, 'the legacy export')
  assert.equal(L.zipHoldsClan(new TextEncoder().encode('not a zip at all')), false)
})

test('UAT G1 11: an attached zip is marked a Production export only when it is one; a junk zip is not offered for pictures', async () => {
  const writes: Record<string, unknown>[] = []
  const handlers: Record<string, ((e: unknown) => void)[]> = {}
  const els: Record<string, unknown> = { app: { innerHTML: '' }, toast: { textContent: '', classList: { add() {}, remove() {} }, _t: 0 } }
  const doc = { getElementById: (id: string) => els[id] ?? null, addEventListener: (t: string, f: (e: unknown) => void) => { (handlers[t] ||= []).push(f) }, title: '' }
  const win = {
    __CLAN__: { data: { inputs: { prompt: {}, documents: [] } } },
    clan: { patchData: (obj: Record<string, unknown>) => { writes.push(obj); return Promise.resolve() }, uploadAsset: () => Promise.resolve({ ok: true }) },
    addEventListener() {},
  }
  const src = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).pop()!
  const ctx = vm.createContext({ window: win, document: doc, navigator: { userAgent: 'Mac' }, Promise, setTimeout, clearTimeout, Date, TextDecoder })
  vm.runInContext(logicRun, ctx)
  vm.runInContext(src, ctx)
  const f = (name: string, bytes: Uint8Array) => ({ name, type: 'application/zip', arrayBuffer: () => Promise.resolve(bytes.buffer) })
  handlers.change.forEach(h => h({ target: { id: 'attach', files: [f('napkin-lumen-production.zip', zipOf(['lumen.clan'])), f('junk.zip', zipOf(['a.txt']))], value: 'x' } }))
  await new Promise(r => setTimeout(r, 20))
  const docs = (writes[0] as { inputs: { documents: { name: string; production?: boolean }[] } }).inputs.documents
  assert.deepEqual(plain(docs), [{ name: 'napkin-lumen-production.zip', production: true }, { name: 'junk.zip' }])
  const h = mount({ inputs: { prompt: { text: 'A pitch' }, documents: docs } }).app.innerHTML
  assert.ok(h.includes('data-prod-use="napkin-lumen-production.zip"'))
  assert.equal(h.includes('data-prod-use="junk.zip"'), false, 'the junk zip is not offered as a Production file')
})

test('UAT G1 11: an attached file can be removed; the Production file in use goes with its swaps', () => {
  const data = { inputs: { prompt: { text: 'A pitch' }, documents: [{ name: 'brief.txt', text: 'Words' }, { name: 'notes.pdf', pages: 3 }, { name: 'p.zip', production: true }],
    production: { name: 'p.zip', sha256: 'ab'.repeat(32), fetch: false, look: false } } }
  const m = mount(data)
  assert.ok(m.app.innerHTML.includes('<button type="button" class="btn sm" data-doc-remove="notes.pdf" aria-label="Remove notes.pdf">Remove</button>'))
  m.click({ docRemove: 'notes.pdf' })
  assert.deepEqual(m.writes.map(w => w.action), ['remove document notes.pdf'])
  assert.deepEqual(plain(m.writes[0].obj), { inputs: { documents: [{ name: 'brief.txt', text: 'Words' }, { name: 'p.zip', production: true }] } })
  assert.deepEqual(plain(L.removeDocPatch(data, 'p.zip')), { inputs: { documents: [{ name: 'brief.txt', text: 'Words' }, { name: 'notes.pdf', pages: 3 }], production: null }, review: { production: null } })
  assert.equal(L.removeDocPatch(data, 'gone.pdf'), null)
  m.click({ docRemove: 'gone.pdf' })
  assert.equal(m.writes.length, 1, 'a file not attached writes nothing')
})

test('docEntry keeps words only for a text file within the cap; isTextDoc reads the name or the type', () => {
  assert.equal(L.isTextDoc('brief.TXT', ''), true); assert.equal(L.isTextDoc('notes.md', ''), true); assert.equal(L.isTextDoc('x', 'text/markdown'), true)
  assert.equal(L.isTextDoc('deck.pptx', 'application/vnd.ms-powerpoint'), false); assert.equal(L.isTextDoc('scan.pdf', 'application/pdf'), false)
  assert.deepEqual(plain(L.docEntry('a.txt', '﻿Hello')), { name: 'a.txt', text: 'Hello' })
  assert.deepEqual(plain(L.docEntry('a.txt', '   ')), { name: 'a.txt' })
  assert.deepEqual(plain(L.docEntry('a.txt', 'x'.repeat(L.DOC_TEXT_MAX + 1))), { name: 'a.txt' })
  assert.deepEqual(plain(L.documentsOf({ inputs: { documents: [{ name: 'a.txt', text: 'words' }, { name: 'b.pdf' }] } }).map(x => x.text ?? null)), ['words', null])
})

test('Start says which attached files the deck cannot read, and the Built from line names the documents', () => {
  // package 61: the host sends a PDF, Word or PowerPoint file's bytes with the build, so only a kind the deck cannot open is marked before a build
  const h = mount({ inputs: { prompt: { text: 'Pitch for Zestcrate' }, documents: [{ name: 'zestcrate-brief.txt', text: 'Brief words' }, { name: 'rate-card.pdf' },
    { name: 'brief.docx' }, { name: 'board.pptx' }, { name: 'pitch.key' }] } }).app.innerHTML
  assert.equal((h.match(/data-doc-unread/g) || []).length, 1, 'only the Keynote file is marked')
  assert.match(h, /pitch\.key<\/b> <span class="note" data-doc-unread>The deck cannot read this kind of file\. Save it as PDF, Word \(\.docx\) or PowerPoint \(\.pptx\)/)
  assert.doesNotMatch(h, /rate-card\.pdf<\/b> <span class="note"/, 'a PDF is no longer called unreadable')
  assert.equal((h.match(/<div class="dline">/g) || []).length, 5, 'deck-simple-page: each file a line under the box')
  // after a build: what the engine read, and why not for a file it could not (run.documents)
  const after = mount({ inputs: { prompt: { text: 'Pitch' }, documents: [{ name: 'rate-card.pdf' }, { name: 'locked.pdf' }, { name: 'board.pptx' }] },
    run: { documents: [{ name: 'rate-card.pdf', read: true }, { name: 'locked.pdf', read: false, why: 'it is password-protected: save a copy without the password' },
      { name: 'board.pptx', read: true, note: 'it is over 10 MB, so only its words are read' }] } }).app.innerHTML
  assert.match(after, /rate-card\.pdf<\/b> <span class="note" data-doc-read>Read\.<\/span>/)
  assert.match(after, /locked\.pdf<\/b> <span class="note" data-doc-unread>Could not read locked\.pdf: it is password-protected: save a copy without the password\.<\/span>/)
  assert.match(after, /board\.pptx<\/b> <span class="note" data-doc-read>Read: it is over 10 MB, so only its words are read\.<\/span>/)
  assert.equal(L.canReadDoc('Brief.DOCX'), true); assert.equal(L.canReadDoc('rates.xlsx'), true); assert.equal(L.canReadDoc('old.doc'), false)
  assert.equal(L.docStatus({ run: { documents: [{ name: 'a.pdf', read: false, why: 'x' }] } }, 'a.pdf')?.why, 'x')
  assert.equal(L.docStatus({}, 'a.pdf'), null)
  assert.equal(L.describeBuiltFrom({ tier: 'prompt+documents', documents: ['zestcrate-brief.txt'], brief: false, research: false }, true).line,
    'Built from: your prompt, 1 document (zestcrate-brief.txt)')
  assert.equal(L.describeBuiltFrom({ tier: 'prompt+documents', documents: ['a', 'b', 'c', 'd'], brief: false, research: false }, true).line,
    'Built from: your prompt, 4 documents', 'past three the line counts them')
})

// Package 60 (owner decision): no prompt but a readable document builds a polished deck of the document; a PDF or Word file alone
// cannot be read yet, and Build stays off with that reason.
const ZC_DOC = { name: 'zestcrate-brief.txt', text: 'Client: Zestcrate\nProject: Citrus at work 2027\nZestcrate delivers 14,000 citrus boxes a month.\n' }

test('canBuild: a readable document alone builds and says so; a PDF alone or nothing at all says why not', () => {
  const one = L.canBuild({ prompt: { text: ' ' } }, {}, [ZC_DOC, { name: 'rate-card.pdf' }])
  assert.equal(one.ok, true)
  assert.equal(one.line, 'No prompt given: building a polished deck from zestcrate-brief.txt.')
  assert.equal(L.canBuild({ prompt: {} }, {}, [ZC_DOC, { name: 'b.md', text: 'x' }]).line, 'No prompt given: building a polished deck from zestcrate-brief.txt and b.md.')
  assert.equal(L.canBuild({ prompt: { text: 'Pitch for Zestcrate' } }, {}, [ZC_DOC]).line, '', 'a given line leads: no document-only line')
  const pdf = L.canBuild({ prompt: {} }, {}, [{ name: 'rate-card.pdf' }])
  assert.equal(pdf.ok, false)
  assert.equal(pdf.message, 'The deck cannot read rate-card.pdf yet: PDF and Word files are not read here. Write a line about what you are pitching, or attach the words as a .txt or .md file.')
  assert.doesNotMatch(L.canBuild({ prompt: {} }, {}, [{ name: 'notes.txt' }]).message, /PDF/, 'a text file whose copy was lost is not called a PDF')
  assert.match(L.canBuild({ prompt: {} }, {}, []).message, /something to build from/)
})

test('Start with no prompt and a readable document: Build is on, the line says what it builds, and the chips read the document', () => {
  const h = mount({ inputs: { prompt: {}, documents: [ZC_DOC] } }).app.innerHTML
  assert.doesNotMatch(h, /id="build"[^>]*disabled/)
  assert.match(h, /data-doc-only>No prompt given: building a polished deck from zestcrate-brief\.txt\.<\/p>/)
  assert.match(h, /id="client" value="Zestcrate"/)
  assert.match(h, /id="project" value="Citrus at work 2027"/)
  assert.match(h, /id="client_from">Read from the document</)
  const chips = L.promptChips({ stored: {}, text: 'Pitch for Tessaly Health, Calmora Night launch', doc: ZC_DOC.text })
  assert.deepEqual([chips.client.value, chips.client.from], ['Tessaly Health', 'line'], 'a line, when given, leads the chips')
})

test('Start with only a PDF, or with nothing, keeps Build off and says why', () => {
  const pdf = mount({ inputs: { prompt: {}, documents: [{ name: 'rate-card.pdf' }] } }).app.innerHTML
  assert.match(pdf, /id="build"[^>]*disabled[^>]*>Build deck/)
  assert.match(pdf, /data-build-gate>The deck cannot read rate-card\.pdf yet: PDF and Word files are not read here\./)
  const none = mount({ inputs: { prompt: {} } }).app.innerHTML
  assert.match(none, /id="build"[^>]*disabled[^>]*>Build deck/)
  assert.match(none, /data-build-gate>Give the deck something to build from/)
  assert.doesNotMatch(mount(startData()).app.innerHTML, /data-build-gate>[^<]/, 'with a line there is nothing to say under Build')
})

test('Build with a document alone writes an empty line and the names the document gave', () => {
  const m = mount({ inputs: { prompt: {}, documents: [ZC_DOC] } })
  m.click({}, 'build')
  assert.deepEqual(m.writes.map(w => w.action), ['start deck'])
  const prompt = (m.writes[0].obj as { inputs: { prompt: Record<string, string> } }).inputs.prompt
  assert.deepEqual(plain(prompt), { client: 'Zestcrate', project: 'Citrus at work 2027', agency: '', text: '' })
})

test('typing a line turns Build on without drawing the page again', () => {
  const build = { disabled: true, attrs: {} as Record<string, string>, setAttribute(k: string, v: string) { this.attrs[k] = v } }
  const gate = { textContent: 'Give the deck something to build from' }
  const ptext = { id: 'ptext', value: '' }
  const m = mount({ inputs: { prompt: {} } }, undefined, { build, build_gate: gate, ptext })
  ptext.value = 'Pitch for Zestcrate'
  m.input(ptext)
  assert.equal(build.disabled, false); assert.equal(build.attrs['aria-disabled'], 'false')
  assert.equal(gate.textContent, '')
  ptext.value = ''
  m.input(ptext)
  assert.equal(build.disabled, true)
  assert.match(gate.textContent, /something to build from/)
})

test('UAT G1: the line typed on Start is saved as it is typed (debounced), and a reload shows it again', async () => {
  const ptext = { id: 'ptext', value: '' }
  const m = mount({ inputs: { prompt: {} } }, undefined, { ptext }, { timers: true })
  ptext.value = 'Pitch for Zest'; m.input(ptext)
  ptext.value = 'Pitch for Zestcrate, citrus at work'; m.input(ptext)
  assert.equal(m.writes.length, 0, 'nothing is written while the person types')
  const drafts = m.timers.filter(t => t.ms === 800)
  assert.equal(drafts.length, 2)
  drafts[1].fn(); drafts[1].fn()   // the last keystroke's timer (a browser cleared the first); the same line is written once
  assert.deepEqual(m.writes.map(w => w.action), ['draft prompt'])
  assert.deepEqual(plain(m.writes[0].obj), { inputs: { prompt: { text: 'Pitch for Zestcrate, citrus at work' } } })
  // the reload: the box holds the saved line, not the default
  const again = mount({ inputs: { prompt: { text: 'Pitch for Zestcrate, citrus at work' } } })
  assert.ok(again.app.innerHTML.includes('>Pitch for Zestcrate, citrus at work</textarea>'))
  // once a deck is built, typing on Start writes nothing by itself: the built deck's prompt stays what it was built from
  const built = { id: 'ptext', value: '' }
  const b = mount({ inputs: { prompt: { text: 'Old line' } }, run: { state: 'done', stages: [{ id: 'inputs', name: 'Inputs', status: 'done' }], gate: null, approvals: {} } }, undefined, { ptext: built }, { timers: true })
  built.value = 'New line'; b.input(built)
  b.timers.filter(t => t.ms === 800).forEach(t => t.fn())
  assert.deepEqual(b.writes.map(w => w.action), [])
})

// ── deck types ────────────────────────────────────────────────────────────────
const typeQ = (extra: Record<string, unknown> = {}) => ({
  id: 'q_deck_type', text: 'What kind of deck is this?', allow_text: false,
  options: [
    { id: 'agency_pitch', label: 'Agency pitch', value: 'agency_pitch', origin: 'asked' },
    { id: 'tender_response', label: 'Tender response', value: 'tender_response', origin: 'proposed', source: 'Response to ITT 4417 with scoring criteria' },
    { id: 'investor_seed', label: 'Investor seed deck', value: 'investor_seed', origin: 'asked' },
    { id: 'credentials', label: 'Credentials', value: 'credentials', origin: 'asked' },
  ],
  ...extra,
})

test('DECK_TYPES is derived from the generated cards: the five ids, their labels and one lines, and the words around them', () => {
  assert.deepEqual(plain(L.DECK_TYPES.map(t => t.id)), ['agency_pitch', 'tender_response', 'investor_seed', 'credentials', 'creative_work'])
  for (const t of L.DECK_TYPES) {
    const c = L.cardOf(t.id)!
    assert.equal(t.label, c.label); assert.equal(t.one_line, c.one_line); assert.equal(t.kind, c.kind)
  }
  assert.equal(L.DECK_TYPES[1].looks, 'a tender response'); assert.equal(L.DECK_TYPES[0].article, 'An agency pitch')
  assert.equal(L.DECK_TYPES[4].looks, 'a creative work session'); assert.equal(L.DECK_TYPES[4].article, 'A creative work session')
})

test('deckTypeOf: answered wins, else the inferred option, else the default and says which', () => {
  const answered = L.deckTypeOf({ intake: { questions: [typeQ()], answers: { q_deck_type: { option_id: 'credentials', at: 't' } } } })
  assert.equal(answered.id, 'credentials'); assert.equal(answered.source, 'answered')
  const inferred = L.deckTypeOf({ intake: { questions: [typeQ()] } })
  assert.equal(inferred.id, 'tender_response'); assert.equal(inferred.source, 'inferred')
  assert.equal(inferred.quote, 'Response to ITT 4417 with scoring criteria')
  const none = L.deckTypeOf({})
  assert.equal(none.id, 'agency_pitch'); assert.equal(none.source, 'default'); assert.equal(none.hasQuestion, false)
  const skipped = L.deckTypeOf({ intake: { questions: [typeQ()], answers: { q_deck_type: { skipped: true, at: 't' } } } })
  assert.equal(skipped.id, 'agency_pitch'); assert.equal(skipped.source, 'default'); assert.equal(skipped.skipped, true)
  assert.equal(L.deckTypeOf({ intake: { answers: { q_deck_type: { option_id: 'nonsense' } } } }).source, 'default')
})

test('deckTypeOf: after a Not sure build, the type the engine inferred (built_from.profile) reads as suggested', () => {
  const deck = { meta: { built_from: { type: 'creative_work', profile: { id: 'creative_work', label: 'Creative work session', source: 'inferred', note: 'n', evidence: ['tissue session', 'routes'] } } } }
  const t = L.deckTypeOf({ deck })
  assert.equal(t.id, 'creative_work'); assert.equal(t.source, 'inferred'); assert.equal(t.quote, 'tissue session')
  // the person's pick, and a skipped question, still win; a default profile stays the default
  assert.equal(L.deckTypeOf({ deck, inputs: { deck_type: { id: 'credentials' } } }).source, 'picked')
  assert.equal(L.deckTypeOf({ deck, intake: { answers: { q_deck_type: { skipped: true } } } }).source, 'default')
  assert.equal(L.deckTypeOf({ deck: { meta: { built_from: { profile: { id: 'creative_work', source: 'default' } } } } }).source, 'default')
})

test('typeHints names what to bring for each of the five types', () => {
  assert.match(L.typeHints('creative_work').line, /routes you want to show.*what the client should react to/)
  assert.match(L.typeHints('tender_response').line, /scoring criteria.*page limit/)
  assert.match(L.typeHints('investor_seed').line, /traction figures.*the ask/)
  assert.match(L.typeHints('credentials').line, /team.*two examples/)
  assert.match(L.typeHints('agency_pitch').line, /brief.*budget/)
  assert.ok(L.typeHints('agency_pitch').line.startsWith('To make this one stronger, bring: '))
  assert.equal(L.typeHints('bogus').type, 'agency_pitch')
})

test('kind is derived from the type: investor_seed is investor, the others agency', () => {
  assert.equal(L.kindOfType('investor_seed'), 'investor')
  for (const t of ['agency_pitch', 'tender_response', 'credentials', 'creative_work']) assert.equal(L.kindOfType(t), 'agency')
  assert.equal(L.kindOfType('bogus'), 'agency')
})

test('builtFrom shows the type when given one, and describeBuiltFrom names it', () => {
  const bf = L.builtFrom({}, {}, [], 'tender_response')
  assert.equal((bf as { type?: string }).type, 'tender_response')
  assert.equal(L.describeBuiltFrom(bf).type, 'Tender response')
  assert.equal('type' in L.builtFrom({}, {}, []), false)
})

test('Start shows the inferred type in the Type menu and says the words it read, escaped', () => {
  const m = mount({ inputs: { prompt: {} }, intake: { questions: [typeQ()] } })
  assert.ok(m.app.innerHTML.includes('<small>Type</small> <span data-menu-value>Tender response (suggested)</span>'))
  assert.ok(m.app.innerHTML.includes('Looks like a tender response: you wrote &quot;Response to ITT 4417 with scoring criteria&quot;. <button type="button" class="lnk" data-menu="type">Change</button>'))
  m.click({ menu: 'type' })
  const h = m.app.innerHTML
  assert.ok(h.includes('To make this one stronger, bring: the buyer'))
  assert.ok(/aria-checked="true" data-dpick="tender_response"><b>Tender response<\/b>/.test(h))
  assert.ok(h.includes('aria-checked="false" data-dpick="none"'))
  const bad = mount({ inputs: { prompt: {} }, intake: { questions: [typeQ({ options: [{ id: 'tender_response', label: 'T', value: 'tender_response', origin: 'proposed', source: hostile }] })] } })
  assert.equal(bad.app.innerHTML.includes('<img'), false)
  assert.ok(bad.app.innerHTML.includes('&lt;img'))
})

test('with no type question Start defaults to agency pitch', () => {
  const m = mount({ inputs: { prompt: {} } })
  assert.ok(m.app.innerHTML.includes('<span data-menu-value>Agency pitch (default)</span>'))
})

test('choosing a type writes only intake.answers.q_deck_type', () => {
  const m = mount({ inputs: { prompt: { text: 'x' } }, intake: { questions: [typeQ()] } })
  m.click({ dtype: 'investor_seed' })
  assert.equal(m.writes.length, 1)
  assert.deepEqual(Object.keys(m.writes[0].obj), ['intake'])
  const answers = (m.writes[0].obj as { intake: { answers: Record<string, { option_id: string; at: string }> } }).intake.answers
  assert.deepEqual(Object.keys(answers), ['q_deck_type'])
  assert.equal(answers.q_deck_type.option_id, 'investor_seed')
  assert.ok(answers.q_deck_type.at)
  assert.equal(JSON.stringify(m.writes[0].obj).includes('"inputs"'), false)
})

test('skipping the type question is allowed and writes a skip', () => {
  const m = mount({ inputs: { prompt: {} }, intake: { questions: [typeQ()] } })
  m.click({ dtskip: '1' })
  const answers = (m.writes[0].obj as { intake: { answers: Record<string, { skipped: boolean }> } }).intake.answers
  assert.equal(answers.q_deck_type.skipped, true)
})

test('Build derives inputs.kind from the chosen type and writes nothing else', () => {
  const data = (id: string) => ({ inputs: { prompt: { text: 'a line' }, kind: 'agency' }, upstream: { d1: briefDoc }, intake: { questions: [typeQ()], answers: { q_deck_type: { option_id: id, at: 't' } } } })
  const inv = mount(data('investor_seed')); inv.click({}, 'build')
  const i1 = (inv.writes[0].obj as { inputs: Record<string, unknown> }).inputs
  assert.equal(i1.kind, 'investor')
  assert.deepEqual(Object.keys(i1).sort(), ['format', 'kind', 'prompt'])
  const ten = mount(data('tender_response')); ten.click({}, 'build')
  assert.equal((ten.writes[0].obj as { inputs: { kind: string } }).inputs.kind, 'agency')
  for (const w of [inv.writes[0], ten.writes[0]]) {
    assert.deepEqual(Object.keys(w.obj), ['inputs'])
    const j = JSON.stringify(w.obj)
    assert.equal(j.includes('"brief"'), false); assert.equal(j.includes('"research"'), false)
  }
})

test('the type question is not repeated in the Check panel', () => {
  const g = L.gapView({ questions: [typeQ(), { id: 'q_b', text: 'Budget?', options: [] }] })
  assert.deepEqual(plain(g.questions.map(q => q.id)), ['q_b'])
})

// RFC 7396 merge, as the store applies a put().
type Rec = Record<string, unknown>
const isRec = (v: unknown): v is Rec => v !== null && typeof v === 'object' && !Array.isArray(v)
function merge(t: unknown, p: unknown): unknown {
  if (!isRec(p)) return p
  const o: Rec = isRec(t) ? { ...t } : {}
  for (const k of Object.keys(p)) { if (p[k] === null) delete o[k]; else o[k] = merge(o[k], p[k]) }
  return o
}
// The shape the two tests below read back out of a merged document.
type Doc = { intake: { answers: Record<string, { skipped?: boolean; option_id?: string }> } }

test('skip then choose leaves one coherent answer, and so does choose then skip', () => {
  const skip = plain(L.typePatch({ intake: { questions: [typeQ()] } }, null, 't1'))
  const pick = plain(L.typePatch({ intake: { questions: [typeQ()] } }, 'tender_response', 't2'))
  const a = merge(merge({ intake: { questions: [typeQ()] } }, skip), pick) as Doc
  assert.equal(a.intake.answers.q_deck_type.skipped, undefined)
  assert.equal(L.deckTypeOf(a).id, 'tender_response'); assert.equal(L.deckTypeOf(a).source, 'answered')
  const b = merge(a, skip) as Doc
  assert.equal(b.intake.answers.q_deck_type.option_id, undefined)
  assert.equal(L.deckTypeOf(b).source, 'default'); assert.equal(L.deckTypeOf(b).skipped, true)
})

test('deckTypeOf checks skipped first, as the engine does', () => {
  const t = L.deckTypeOf({ intake: { questions: [typeQ()], answers: { q_deck_type: { skipped: true, option_id: 'tender_response' } } } })
  assert.equal(t.id, 'agency_pitch'); assert.equal(t.source, 'default')
})

test('Build does not turn an inferred or unanswered type into inputs.kind', () => {
  const base = (answers?: object) => ({ inputs: { prompt: { text: 'a line' }, kind: 'investor' }, upstream: { d1: briefDoc }, intake: { questions: [typeQ()], ...(answers ? { answers } : {}) } })
  for (const d of [base(), base({ q_deck_type: { skipped: true, at: 't' } })]) {
    const m = mount(d); m.click({}, 'build')
    assert.equal((m.writes[0].obj as { inputs: Record<string, unknown> }).inputs.kind, 'investor')
  }
})

test('gapView keeps questions whose ids are Object.prototype names', () => {
  const ids = L.gapView({ questions: [{ id: 'constructor', text: 't' }, { id: 'toString', text: 't' }, { id: 'ok', text: 't' }, { id: 'ok', text: 'dup' }] }).questions.map((q: { id: string }) => q.id)
  assert.deepEqual(plain(ids), ['constructor', 'toString', 'ok'])
})

// ── supply cards and the confirm list (the engine never invents what only the person knows) ──
const supplyQs = [
  { id: 'q_deck_type', text: 'What kind of deck is this?', options: [] },
  { id: 'q_supply_team', text: 'Who would work on this?', kind: 'supply', fills: 'team', allow_text: true, options: [] },
  { id: 'q_supply_credentials', text: 'Which past cases?', kind: 'supply', fills: 'credentials', allow_text: true, options: [] },
  { id: 'q_supply_decision_date', text: 'When will they decide?', kind: 'supply', fills: 'next_step', allow_text: true, options: [] },
]
const ph = (text: string) => ({ kind: 'bullets', items: [{ text, human: true }, { text: text + ' 2', human: true }] })
const slideOf = (type: string, status: string, blocks: unknown[] = []) => ({ type, section: type, title: type + ' title', status, blocks, claims: [], requirements: [] })
const deckWith = (extra: Record<string, unknown> = {}) => ({
  meta: { client: 'Lumen', confirm: [
    { ref: 'slide:team', kind: 'slide', text: 'The team you would work with', why: 'still needs a person', slide: 's02', verified: null },
    { ref: 'prompt:2', kind: 'figure', text: 'We have 12,000 members', why: 'only your own statement supports this figure', slide: 's01', verified: null },
    { ref: 'brief:insight', kind: 'proposal', text: hostile, why: hostile, slide: null, verified: null },
  ], ...extra },
  order: ['s01', 's02', 's03'],
  slides: { s01: slideOf('insight', 'drafted'), s02: slideOf('team', 'needs_human', [ph('Proposed: a person')]), s03: slideOf('next_step', 'needs_human', [ph('Proposed: a date')]) },
})
const runData = (answers: Record<string, unknown> = {}, verified: Record<string, unknown> = {}, deck: unknown = deckWith()) => ({
  inputs: { prompt: { client: 'Lumen', project: 'P', text: 'x' } }, run: { state: 'done', stages: [], gate: null, approvals: {} },
  deck, validation: { errors: 0, to_supply: 4 }, intake: { questions: supplyQs, answers, verified },
})

test('supplyCards are the engine\'s supply questions with the person\'s answer as lines, bullets taken off', () => {
  const cards = L.supplyCards(runData({ q_supply_team: { text: '- Aoife Byrne, Strategy\n2) Cian Doyle, Creative\n\n', at: 't' }, q_supply_credentials: { skipped: true, at: 't' } }))
  assert.deepEqual(plain(cards.map(c => [c.id, c.fills, c.state])), [['q_supply_team', 'team', 'answered'], ['q_supply_credentials', 'credentials', 'skipped'], ['q_supply_decision_date', 'next_step', 'open']])
  assert.deepEqual(plain(cards[0].lines), ['Aoife Byrne, Strategy', 'Cian Doyle, Creative'])
  assert.deepEqual(plain(L.supplyCards({})), [])
})

test('the To supply count falls as supply cards are answered and a skip leaves it', () => {
  assert.equal(L.toSupply(runData()).count, 4)
  const team = { q_supply_team: { text: 'A, B', at: 't' } }
  assert.equal(L.toSupply(runData(team)).count, 4) // the pitch merges credentials into the team slide: both answers fill it
  const both = L.toSupply(runData({ ...team, q_supply_credentials: { text: 'Case', at: 't' } }))
  assert.deepEqual(plain([both.count, both.covered, both.ids]), [2, 2, ['s03']])
  const all = L.toSupply(runData({ ...team, q_supply_credentials: { text: 'Case', at: 't' }, q_supply_decision_date: { text: '12 March', at: 't' } }))
  assert.equal(all.count, 0)
  assert.equal(L.toSupply(runData({ q_supply_decision_date: { skipped: true, at: 't' } })).count, 4)
  const rebuilt = deckWith(); rebuilt.slides.s02.status = 'from_source'
  assert.equal(L.toSupply(runData({}, {}, rebuilt)).ids.length, 1) // a rebuilt deck is read as the engine wrote it
  assert.equal(L.toSupply({}).count, 0)
})

test('the confirm list shows the engine\'s items with the person\'s verify decisions laid over them', () => {
  const c = L.confirmList(runData({}, { 'slide:team': { by: 'human', at: 't1' } }))
  assert.deepEqual(plain([c.total, c.verified, c.open]), [3, 1, 2])
  assert.deepEqual(plain(c.items.map(i => [i.ref, i.kind, i.verified])), [['slide:team', 'slide', { by: 'human', at: 't1' }], ['prompt:2', 'figure', null], ['brief:insight', 'proposal', null]])
  assert.equal(L.confirmList({}).total, 0)
  assert.equal(L.confirmList({ deck: { meta: { confirm: [{ ref: '__proto__', text: 'x' }, { text: 'no ref' }, 'junk', { ref: 'a' }, { ref: 'a' }] } } }).total, 1)
  const old = deckWith(); delete (old.meta as Record<string, unknown>).confirm
  assert.equal(L.confirmList(runData({}, {}, old)).total, 0) // an old deck has no list: nothing is added to it
})

test('a verify decision is { by: human, at } at intake.verified.<ref>, and nothing else', () => {
  assert.deepEqual(plain(L.verifyPatch('doc:agency#p2', 't')), { intake: { verified: { 'doc:agency#p2': { by: 'human', at: 't' } } } })
  assert.equal(L.verifyPatch('', 't'), null)
  assert.equal(L.verifyPatch('__proto__', 't'), null)
  assert.equal(L.verifyPatch('a\nb', 't'), null)
})

test('only verified or supplied items count as sourced', () => {
  const c = L.sourcedCounts(runData({ q_supply_team: { text: 'A', at: 't' } }, { 'prompt:2': { by: 'human', at: 't' } }))
  assert.deepEqual(plain(c), { toSupply: 4, verified: 1, total: 3, open: 2, supplied: 1, sourced: 2 })
  assert.equal(L.sourcedCounts(runData()).sourced, 0)
})

// package 42: the supply cards and the confirm list are short folds of the Booth's whole view (To supply, To verify), under its one
// Needs you block; there is no view switch to open first. Their counts are the one list's (L.needsYou).
const needsYou = (m: { app: { innerHTML: string } }) => m.app.innerHTML
test('Review shows the supply cards and the confirm list, escaped, and Verify writes only intake.verified', () => {
  const m = mount(runData())
  assert.equal(m.app.innerHTML.includes('data-tab='), false, 'no view switch')
  // three open lines to confirm, and s03 to supply: s02 is the team line already, so it is not listed twice
  assert.ok(boothBody(m.app.innerHTML).includes('<div class="bneeds-h">Needs you · 4</div>'))
  needsYou(m)
  assert.ok(m.app.innerHTML.includes('<details class="bfold" data-supply-fold open><summary>To supply<small>2 to supply</small></summary>'), 'open while something is to supply; the team line and s03')
  assert.ok(m.app.innerHTML.includes('<details class="bfold" data-confirm-fold><summary>To verify<small>0 of 3 verified</small></summary>'))
  assert.equal(m.app.innerHTML.includes('<img'), false)
  assert.ok(m.app.innerHTML.includes('&lt;img'))
  assert.equal((m.app.innerHTML.match(/data-supply="/g) || []).length, 3)
  m.click({ verify: 'prompt:2' })
  assert.equal(m.writes.length, 1)
  const w = m.writes[0].obj as { intake: { verified: Record<string, { by: string; at: string }> } }
  assert.deepEqual(Object.keys(w), ['intake'])
  assert.deepEqual(Object.keys(w.intake), ['verified'])
  assert.deepEqual(Object.keys(w.intake.verified), ['prompt:2'])
  assert.equal(w.intake.verified['prompt:2'].by, 'human')
  assert.equal(m.writes[0].action, 'verify prompt:2')
})

test('Review draws no brief-changed notice (Portals says so) and writes nothing', async () => {
  const changed = () => Promise.resolve({ ok: true, json: () => Promise.resolve({ upstream: [{ status: 'changed', direct: true, title: hostile }] }) })
  const m = mount({ ...runData(), upstream: { d1: briefDoc } }, changed)
  await new Promise(r => setTimeout(r, 10))
  assert.ok(needsYou(m).includes('data-supply-fold'), 'this is the Review screen')
  assert.equal(m.app.innerHTML.includes('data-up-changed'), false)
  assert.equal(m.app.innerHTML.includes('changed since this deck'), false)
  assert.equal(m.app.innerHTML.includes('<img'), false)
  assert.equal(m.writes.length, 0, 'a changed brief never refreshes the deck by itself')
  const current = mount({ ...runData(), upstream: { d1: briefDoc } }, () => Promise.resolve({ ok: true, json: () => Promise.resolve({ upstream: [{ status: 'current', title: 'B' }] }) }))
  await new Promise(r => setTimeout(r, 10))
  assert.equal(current.app.innerHTML.includes('data-up-changed'), false)
})

test('a verified item shows as verified with no button, and the count follows', () => {
  const m = mount(runData({}, { 'slide:team': { by: 'human', at: 't' } }))
  needsYou(m)
  assert.ok(m.app.innerHTML.includes('1 of 3 verified'))
  assert.equal(m.app.innerHTML.includes('data-verify="slide:team"'), false)
  assert.ok(m.app.innerHTML.includes('data-verify="prompt:2"'))
})

test('saving or skipping a supply card writes at intake.answers.<qid> only, and an empty box writes nothing', () => {
  const box = { value: 'Aoife Byrne, Strategy Director\nCian Doyle, Creative Lead' }
  const m = mount(runData(), undefined, { qt_q_supply_team: box })
  assert.ok(needsYou(m).includes('id="qt_q_supply_team"'), 'the card is in the Booth’s To supply fold')
  m.click({ qtext: 'q_supply_team' })
  m.click({ qskip: 'q_supply_credentials' })
  assert.equal(m.writes.length, 2)
  const a = (m.writes[0].obj as { intake: { answers: Record<string, { text: string }> } }).intake
  assert.deepEqual(Object.keys(a), ['answers'])
  assert.equal(a.answers.q_supply_team.text, 'Aoife Byrne, Strategy Director\nCian Doyle, Creative Lead')
  assert.equal(m.writes[0].action, 'supply question q_supply_team')
  assert.equal((m.writes[1].obj as { intake: { answers: Record<string, { skipped: boolean }> } }).intake.answers.q_supply_credentials.skipped, true)
  const empty = mount(runData())
  empty.click({ qtext: 'q_supply_team' })
  assert.equal(empty.writes.length, 0)
})

test('an answered supply card shows the person\'s lines, escaped', () => {
  const m = mount(runData({ q_supply_team: { text: hostile + '\nSecond', at: 't' } }))
  needsYou(m)
  assert.ok(m.app.innerHTML.includes('Supplied by you'))
  assert.equal(m.app.innerHTML.includes('<img'), false)
  assert.ok(m.app.innerHTML.includes('&lt;img src=x'))
})

test('an old deck with no supply cards and no confirm list shows neither panel', () => {
  const old = deckWith(); delete (old.meta as Record<string, unknown>).confirm
  const m = mount({ ...runData({}, {}, old), intake: {} })
  needsYou(m)
  assert.equal(m.app.innerHTML.includes('data-confirm-fold') || m.app.innerHTML.includes('data-confirm-list'), false)
  assert.equal(m.app.innerHTML.includes('data-supply'), false)
  // no list to confirm: Needs you is the two slides still to supply, one line each, and the bar says the same count
  const b = boothBody(m.app.innerHTML)
  assert.ok(b.includes('<div class="bneeds-h">Needs you · 2</div>'))
  assert.equal((b.match(/<small>To supply<\/small>/g) || []).length, 2)
  assert.ok(m.app.innerHTML.includes('2 need you'))
})

// package 59: Present is gone; Review's Booth holds the confirm items (To verify) and its Downloads fold says what counts as sourced
test('Review lists the confirm items in the Booth and its Downloads say what counts as sourced', () => {
  const m = mount(runData({ q_supply_team: { text: 'A', at: 't' } }))
  m.click({ go: 'review' })
  const h = m.app.innerHTML
  const b = boothBody(h)
  assert.ok(b.includes('data-confirm-fold') && b.includes('<div id="confirm" data-confirm-list>') && b.includes('data-verify='), 'the confirm items, each with Verify, in the Booth')
  const ex = /aria-label="Downloads" hidden>([\s\S]*?)<\/section><aside/.exec(h)?.[1] ?? ''
  assert.ok(ex.includes('data-sourced') && ex.includes('counted as sourced'))
})

// ── the agent circle (features/deck-maker-circle-ui.clan, phase 1) ──────────────
const css = /<style>([\s\S]*?)<\/style>/.exec(html)![1]
const used = { brief: 1, research: 2, strategy: 3, idea: 7, copy: 9, deck: 21, review: 23, approval: 24 }

// The engine as the page has it: its geometry table (NapkinAgents.AG) and its roles (NapkinRoles).
const eng = vm.runInNewContext(`${engine}; ({ AG: NapkinAgents.AG, ROLES: NapkinRoles.ROLES })`) as { AG: Record<string, { n: number; arcs: number[][]; circs: number[][] }>; ROLES: Record<string, { name: string; job: string }> }

test('the eight agents this app shows are the engine\'s, each with its geometry, named and described by role', () => {
  assert.deepEqual(plain(Object.keys(L.AGENTS).sort()), Object.keys(used).sort())
  for (const [k, n] of Object.entries(used)) {
    const g = eng.AG[k]
    assert.ok(g, `the engine draws ${k}`)
    assert.equal(g.n, n, k)
    assert.ok(g.arcs.length && g.circs.length, k)
    assert.equal(L.AGENTS[k].name, `${eng.ROLES[k].name} agent`, k)
    assert.equal(L.AGENTS[k].role.toLowerCase(), eng.ROLES[k].job, k)
  }
  assert.deepEqual(plain(['idea', 'copy', 'approval'].map(k => L.AGENTS[k].role)), ['Opens directions', 'Crafts words', 'Asks for sign-off'])
  // no geometry, material or drawing of its own: the template keeps no agents table
  assert.equal(/arcs:\s*\[\[|circs:\s*\[\[|MATS\s*=|function (emblemOf|ringOf|blend)\(/.test(html), false)
})

test('circleSvg: the engine\'s sphere placeholder, with role img, the name and state word, the size, the engine state and data-activity', () => {
  const s = L.circleSvg({ agent: 'strategy', activity: 'human', size: 60 })
  assert.match(s, /^<span data-activity="human" class="nk-ag cir s60" data-nk-agent="strategy" data-nk-state="needs" data-nk-size="60" style="[^"]*width:60px;height:60px" role="img" aria-label="Strategy agent, Needs you"><svg class="nk-still"/)
  const small = L.circleSvg({ agent: 'idea', activity: 'think', size: 32 })
  assert.match(small, /class="nk-ag cir s32" data-nk-agent="idea" data-nk-state="working" data-nk-size="32"/)
  assert.match(small, /aria-label="Idea agent, Thinking"/)
  const want: Record<string, string> = { work: 'working', write: 'working', think: 'working', read: 'working', check: 'working', human: 'needs', error: 'needs', complete: 'done', waiting: 'idle', handoff: 'handoff' }
  assert.deepEqual(plain(L.ACTIVITY_WORD && Object.keys(L.ACTIVITY_WORD).sort()), Object.keys(want).sort())
  for (const [act, word] of Object.entries(L.ACTIVITY_WORD)) {
    const x = L.circleSvg({ agent: 'copy', activity: act, size: 60 })
    assert.ok(x.includes(`aria-label="Copy agent, ${word}"`), act)
    assert.ok(x.includes(`data-activity="${act}"`), act)
    assert.ok(x.includes(`data-nk-state="${want[act]}"`), act)
  }
  assert.match(L.circleSvg({ agent: 'deck', activity: 'work', size: 60, label: 'The director' }), /aria-label="The director, Working"/)
  assert.equal(L.circleSvg({ agent: 'deck', activity: 'work', label: hostile }).includes('<img'), false)
  // the steps done go to the engine's ring; 'fill' leaves the size to the page's box
  assert.match(L.circleSvg({ agent: 'copy', activity: 'write', progress: 0.25 }), /data-nk-progress="0\.25"/)
  assert.equal(/data-nk-progress/.test(L.circleSvg({ agent: 'copy', activity: 'write', progress: 7 })), false)
  const fill = L.circleSvg({ agent: 'copy', activity: 'write', size: 'fill' })
  assert.equal(/data-nk-size|width:\d/.test(fill), false)
  assert.match(fill, /<svg class="nk-still" viewBox="[^"]+" width="100%" height="100%"/)
})

test('circleSvg: an unknown agent or activity is a waiting sphere named Agent, and junk never throws', () => {
  for (const o of [{ agent: 'nobody', activity: 'work' }, { agent: '__proto__' }, { agent: 'constructor', activity: 'human' }, null, undefined, 5, 'x', { activity: 'toString', agent: 'deck', size: -3 }]) {
    const s = L.circleSvg(o)
    assert.match(s, /^<span data-activity="waiting" class="nk-ag cir/)
    assert.match(s, /data-nk-state="idle"/)
    assert.match(s, /role="img"/)
  }
  assert.match(L.circleSvg({ agent: 'nobody' }), /data-nk-agent="orchestrator"[^>]*>/)
  assert.match(L.circleSvg({ agent: 'nobody' }), /aria-label="Agent, Waiting"/)
  assert.match(L.circleSvg({}), /data-nk-size="60"/)
})

test('arcPath draws a partial arc with the right flags and a full turn as two halves', () => {
  assert.equal(L.arcPath(0, 0, 1, 0, Math.PI / 2), 'M1 0A1 1 0 0 1 0 1')
  assert.match(L.arcPath(0, 0, 1, 0, 4), /A1 1 0 1 1 /)
  assert.equal((L.arcPath(0, 0, 1, 0, 2 * Math.PI).match(/A/g) || []).length, 2)
})

const stg = (pairs: [string, string][]) => pairs.map(([id, status]) => ({ id, name: id, sub: '', status }))
const all = ['inputs', 'scans', 'storyline', 'territories', 'idea', 'copy', 'check', 'review']
const withNow = (id: string) => stg(all.map(x => [x, all.indexOf(x) < all.indexOf(id) ? 'done' : x === id ? 'now' : 'next'] as [string, string]))

test('agentState: every row of the table', () => {
  const pick = (r: unknown) => { const s = L.agentState(r); return [s.agent, s.activity, s.word] }
  // an open gate always needs a person: the gate's agent, else Strategy for gates 1 and 2, Idea for 3
  assert.deepEqual(plain(pick({ state: 'gate', stages: withNow('storyline'), gate: { id: 'storyline' } })), ['strategy', 'human', 'Needs you'])
  assert.deepEqual(plain(pick({ state: 'gate', stages: withNow('idea'), gate: { id: 'idea' } })), ['idea', 'human', 'Needs you'])
  assert.deepEqual(plain(pick({ state: 'gate', stages: [], gate: { id: 'storyline', agent: 'review' } })), ['review', 'human', 'Needs you'])
  assert.deepEqual(plain(pick({ state: 'gate', stages: [], gate: { id: 'x' }, agent: { key: 'copy', activity: 'write' } })), ['copy', 'human', 'Needs you'])
  // failed is an error, on the failed stage's agent
  assert.deepEqual(plain(pick({ state: 'building', stages: stg([['inputs', 'done'], ['copy', 'failed']]) })), ['copy', 'error', 'Failed'])
  assert.deepEqual(plain(pick({ state: 'failed', stages: [] })), ['deck', 'error', 'Failed'])
  // done is complete
  assert.deepEqual(plain(pick({ state: 'done', stages: [] })), ['deck', 'complete', 'Done'])
  // nothing running (no live feed): the stage's agent, waiting
  assert.deepEqual(plain(pick({ state: 'building', stages: withNow('territories'), gate: null })), ['idea', 'waiting', 'Waiting'])
  assert.deepEqual(plain(pick({ state: 'building', stages: withNow('check') })), ['review', 'waiting', 'Waiting'])
  assert.deepEqual(plain(pick({ state: 'draft', stages: [] })), ['brief', 'waiting', 'Waiting'])
  // the server's run.agent names who works and how
  for (const [act, word] of [['work', 'Working'], ['write', 'Writing'], ['think', 'Thinking'], ['read', 'Reading'], ['check', 'Checking']]) {
    assert.deepEqual(plain(pick({ state: 'building', stages: withNow('copy'), agent: { key: 'copy', activity: act } })), ['copy', act, word])
  }
  assert.deepEqual(plain(pick({ state: 'building', stages: [], agent: { key: 'copy' } })), ['copy', 'work', 'Working'])
  const slow = L.agentState({ state: 'building', stages: [], agent: { key: 'idea', activity: 'think', slow: true, step_index: 2, step_total: 4 } })
  assert.equal(slow.word, 'Thinking · taking longer than usual')
  assert.deepEqual(plain([slow.step_index, slow.step_total, slow.role]), [2, 4, 'Opens directions'])
  const ho = L.agentState({ state: 'building', stages: [], agent: { key: 'strategy', activity: 'write', to: 'idea' } })
  assert.deepEqual(plain([ho.agent, ho.activity, ho.word, ho.handoff]), ['strategy', 'handoff', 'Handing off', true])
  // a feed key this app does not know (dex is the voice, not a circle) counts as no feed: the other rows still decide
  assert.deepEqual(plain(pick({ state: 'building', stages: withNow('copy'), agent: { key: 'dex', activity: 'work' } })), ['copy', 'waiting', 'Waiting'])
  assert.deepEqual(plain(pick({ state: 'building', stages: [], agent: { key: '__proto__' } })), ['brief', 'waiting', 'Waiting'])
  assert.deepEqual(plain(pick({ state: 'gate', stages: withNow('storyline'), gate: { id: 'storyline' }, agent: { key: 'dex', activity: 'write' } })), ['strategy', 'human', 'Needs you'])
  assert.deepEqual(plain(pick({ state: 'failed', stages: stg([['inputs', 'done'], ['check', 'failed']]), agent: { key: 'dex' } })), ['review', 'error', 'Failed'])
  assert.deepEqual(plain(pick({ state: 'done', stages: [], agent: { key: 'dex', activity: 'complete' } })), ['deck', 'complete', 'Done'])
  const dex = L.agentState({ state: 'building', stages: withNow('copy'), agent: { key: 'dex', activity: 'write', step_index: 2, step_total: 7, to: 'deck' } })
  assert.deepEqual(plain([dex.step_index, dex.handoff, dex.to]), [null, false, null], 'nothing is read from a feed the app does not know')
})

test('agentState never throws on junk', () => {
  for (const r of [null, undefined, 1, 'x', [], { stages: 'x' }, { stages: [null, 1] }, { gate: 5 }, { agent: [] }, { agent: { key: 'idea', step_index: 9, step_total: 2 } }]) {
    const s = L.agentState(r)
    assert.ok(s && typeof s.word === 'string' && s.word.length)
  }
  assert.equal(L.agentState({ agent: { key: 'idea', step_index: 9, step_total: 2 } }).step_index, null)
})

const gateRun = () => ({
  state: 'gate', stage: 'storyline', cost_usd: 1.14, stages: withNow('storyline'), approvals: {},
  gate: {
    id: 'storyline', n: 1, of: 3, dex: 'I put the answer to the brief first.', more_beats: 4,
    beats: [{ n: '01', title: 'First beat', src: 'Brief · objective', basis: 'brief' }],
    checks: [{ ok: true, text: 'Every number traces to a source' }, { ok: false, text: '2 beats need details only you have' }],
  },
})
const buildData = (r: unknown) => ({ inputs: { prompt: { client: 'Lumen', project: 'P', text: 'x' } }, run: r })
// The run's stage in the middle column: the agent's sphere (its box), and under it what it asks or why it waits.
const stageOf = (h: string) => /<section>(?:<div class="dkpwrap"><div class="dkptop">[\s\S]*?<\/div><\/div>)?(<div class="dkstage[^"]*" data-nk-stage[\s\S]*?)<\/section>/.exec(h)?.[1] ?? ''
// The right column is the Booth (deck-booth), one panel (one-booth): its head, the working agent's block (role=status), then one body.
const BOOTH_OPEN = '<aside class="side booth" id="booth" data-tour="booth" aria-label="Booth: what you picked and where it came from"><div class="booth-hd">'
// No agent working: Brief's own empty, hidden block (brief-maker/index.html draws exactly this)
const SIDE_IDLE = '<div class="side-agent" id="sideAgent" role="status" aria-live="polite" hidden></div>'
// The shared engine's job block (NapkinRoles.side, what ROLES.sideSet draws in Brief and Research), inside Deck's block
const R = vm.runInNewContext(`${engine}; NapkinRoles`) as { side(r: string, o: object): string; caption(r: string): string; sideSet(el: unknown, job: unknown): void }
const jobHtml = (role: string, o: { doing: string; title: string; status: string; progress?: number }) =>
  '<div class="side-agent" id="sideAgent" role="status" aria-live="polite">' + R.side(role, { ...o, go: true }) + '</div>'
// the still sphere numbers its gradient per drawing (nkg1, nkg2 ...): markup is compared with the number set aside
const nkg = (h: string) => h.replace(/nkg\d+/g, 'nkg')
// package 42: the step as Build lists it: the stage under way, counted in the run's own stages (not the engine's feed count of 7)
const stepIn = (run: Fx): [number, number] => [run.stages.findIndex((x: Fx) => x.status === 'now') + 1, run.stages.length]
const boothBody = (h: string) => /<section class="bbody" aria-label="[^"]*">([\s\S]*?)<\/section><\/aside><\/main>/.exec(h)?.[1] ?? ''

test('gate 1 is the agent asking: its sphere rises in the stage with the gate under it, and the Deck agent\'s note has its sphere', () => {
  const h = mount(buildData(gateRun())).app.innerHTML
  const st = stageOf(h)
  assert.match(st, /^<div class="dkstage nk-asking" data-nk-stage style="--dk-sph:184px"><div class="aglbox"><button type="button" class="orbb" data-orb aria-label="Strategy agent, Needs you\. Press to ask what is happening\."><span data-activity="human" class="nk-ag cir" data-nk-agent="strategy" data-nk-state="needs"[^>]*aria-hidden="true">/)
  // the gate card is under the sphere, in the same stage, and the first render plays no entrance
  assert.match(st, /<div class="dkask">[\s\S]*Approve the storyline[\s\S]*<div class="card gcard"[\s\S]*<div class="gbody">[\s\S]*id="approve"/)
  assert.match(st, /<div class="dex"><span data-activity="waiting" class="nk-ag cir s32" data-nk-agent="deck" data-nk-state="idle" data-nk-size="32"[^>]*aria-hidden="true">[\s\S]*?<\/span><span class="mono u-small">Deck agent<\/span>/)
  // deck-simple-page: a sign-off is one stage too, as Brief's: no Booth and no list of steps beside it, no agent card
  assert.equal(h.includes(BOOTH_OPEN), false, 'no Booth at a sign-off')
  assert.equal(h.includes('<aside class="frost u-pad">'), false, 'no list of steps beside it: the steps are the pills')
  assert.match(h, /^[\s\S]*<main class="build stage-only"><section><div class="dkpwrap"><div class="dkptop">/)
  assert.equal(/Waiting for you\b|data-status=/.test(h), false, 'no agent card says it waits')
  assert.equal(h.includes('class="av"'), false)
  assert.equal(/class="spin"|qspin/.test(h), false)
  // the gate keeps its controls
  for (const want of ['id="approve"', 'data-edit="beats"', 'data-retry="storyline"', 'Approve the storyline', 'Sign-off 1 of 1', '+ 4 more beats']) assert.ok(h.includes(want), want)
})

test('with no gate the stage shows the waiting sphere, down, and still says it waits for the engine', () => {
  const m = mount(buildData(gateRun()))
  m.click({}, 'approve')
  const next = (m.writes[0].obj as { run: unknown }).run
  const st = stageOf(mount(buildData(next)).app.innerHTML)
  // nothing is running: the sphere is in the middle, larger, and is a button that says who and what once
  assert.match(st, /^<div class="dkstage" data-nk-stage style="--dk-sph:184px"><div class="aglbox"><button type="button" class="orbb" data-orb aria-label="Idea agent, Waiting\. Press to ask what is happening\."><span data-activity="waiting" class="nk-ag cir" data-nk-agent="idea" data-nk-state="idle"[^>]*aria-hidden="true">/)
  assert.ok(st.includes('>Waiting for the deck builder<') && st.includes('>Not connected to this document yet<'))
  const h = mount(buildData(next)).app.innerHTML
  assert.equal(h.includes('class="dex"'), false)
  assert.equal(h.includes(BOOTH_OPEN), false, 'step 2 has no Booth and no list of steps while the agents work or wait: Brief\'s run screen')
  assert.ok(h.includes('<div class="dkpills" role="list"'), 'the steps are the pills along the top')
})

test('the build screens show no percentage and no time range', () => {
  const m = mount(buildData(gateRun()))
  m.click({}, 'approve')
  const runs = [gateRun(), (m.writes[0].obj as { run: unknown }).run, { state: 'building', stages: stg([['inputs', 'done'], ['copy', 'failed']]), gate: null, approvals: {} },
    { state: 'building', stages: withNow('copy'), gate: null, approvals: {}, agent: { key: 'copy', activity: 'write', slow: true } }]
  for (const r of runs) {
    const h = mount(buildData(r)).app.innerHTML
    // the stage's sphere at a sign-off or while nothing runs, the Booth's job block while an agent works; a failed run has no agent at work
    assert.ok(/class="nk-ag (cir( s60)?|nk-side)" data-nk-agent=/.test(h), 'deck-simple-page: a stopped run keeps the circle in the middle too')
    const text = h.replace(/<[^>]*>/g, ' ') // what the screen says, not its markup (a sphere's frame fills its box at 100%)
    assert.equal(/\d\s?%/.test(text), false)
    assert.equal(/\d+\s?(min|sec|hours?)\b/.test(text), false)
  }
})

test('the row mark turns only when motion is allowed, and the spinner is gone', () => {
  assert.equal(/MARK_SPIN|qspin|\.spin\{/.test(html), false)
  assert.match(css, /@media \(prefers-reduced-motion:reduce\)\{\*,\*::before,\*::after\{animation:none!important;transition:none!important/)
  const anims = [...css.matchAll(/animation:cir-turn/g)].map(m => m.index!)
  const block = /@media \(prefers-reduced-motion:no-preference\)\{[\s\S]*?\n\}/.exec(css)!
  assert.ok(anims.length > 0)
  for (const i of anims) assert.ok(i > block.index && i < block.index + block[0].length, 'every turn is inside the no-preference block')
})

test('the sphere\'s colours are the engine\'s: the template has no ring tokens of its own', () => {
  assert.equal(/--ring-/.test(html), false)
})

// ── the running Build screen (phase 2): driven by the state fixtures in example/states/ ──────────
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Fx = Record<string, any>
const fixture = (name: string) => parseYaml(readFileSync(new URL(`templates/deck-maker/example/states/${name}.yaml`, root), 'utf8')) as Fx
const RUNNING = ['reading', 'handoff', 'storyline', 'territories', 'slow', 'idea', 'copy', 'deck', 'check']
const rightAside = (h: string) => /<\/section><aside class="side booth" id="booth"[^>]*><div class="booth-hd">[^]*?<\/div>([\s\S]*)<\/aside><\/main>/.exec(h)?.[1] ?? ''
const box = (h: string) => /<div class="card cbox[^"]*" data-run="(\w+)">([\s\S]*?)<\/section>/.exec(h)

test('runView: each fixture is the view its name says, and junk never throws', () => {
  for (const n of RUNNING) assert.equal(L.runView(fixture(n).run, fixture(n).deck).kind, 'running', n)
  for (const n of ['gate1', 'gate2', 'gate3']) assert.equal(L.runView(fixture(n).run, fixture(n).deck).kind, 'gate', n)
  assert.equal(L.runView(fixture('failed').run, fixture('failed').deck).kind, 'failed')
  assert.equal(L.runView(fixture('done').run, fixture('done').deck).kind, 'done')
  // with no live feed and no items, nothing reports progress: the engine is not connected
  assert.equal(L.runView({ state: 'building', stages: withNow('copy'), gate: null }, null).kind, 'waiting')
  for (const j of [null, undefined, 5, 'x', [], { stages: 'x' }, { stages: [null, { status: 'now', items: 'x' }] }, { state: 'failed' }, { state: 'done', done: 3 }]) {
    const v = L.runView(j, j)
    assert.ok(v && typeof v.kind === 'string' && Array.isArray(v.items))
  }
})

test('runView: a skipped optional step shows Skipped and its reason in the copy row, not as waiting', () => {
  const run = { state: 'building', stage: 'copy', gate: null, agent: { key: 'copy', activity: 'write', step_index: 4, step_total: 6 }, stages: [
    { id: 'copy', name: 'Slide copy', sub: 'Writing', status: 'now', items: [
      { text: 'Fit judge \u00b7 Skipped: The check that each headline holds got no answer after retrying', status: 'skipped' },
      { text: 'Copy \u00b7 tighten long slides', status: 'now' }, { text: 'Red team \u00b7 a skeptical buyer reads the deck', status: 'pending' }] }] }
  const r = L.runView(run, null)
  assert.deepEqual(plain(r.items.map(x => [x.title, x.sub, x.status, x.pill])), [
    ['Fit judge', 'Skipped: The check that each headline holds got no answer after retrying', 'done', 'Skipped'],
    ['Copy', 'tighten long slides', 'now', 'Writing now'], ['Red team', 'a skeptical buyer reads the deck', 'pending', 'Waiting']])
})

test('runView: the running stage\'s items are the content box rows, split at " · ", in the stage\'s words', () => {
  const r = L.runView(fixture('reading').run, null)
  assert.deepEqual(plain([r.title, r.head]), ['Reading your inputs', 'What it is reading'])
  assert.deepEqual(plain(r.items.map(x => [x.title, x.status, x.pill])), [
    ['Ballymaloe brief', 'done', 'Read'], ['Ballymaloe research', 'done', 'Read'], ['Image-only pages', 'now', 'Reading now']])
  assert.equal(r.items[2].sub, 'Scanned pages with no text layer')
  const st = L.runView(fixture('storyline').run, null)
  assert.deepEqual(plain(st.items.map(x => x.n)), ['01', '02', '03', '04', '05', '06'])
  assert.deepEqual(plain(st.items.slice(3).map(x => x.pill)), ['Writing now', 'Not yet written', 'Not yet written'])
  assert.equal(L.runView(fixture('check').run, null).items[0].pill, 'Checked')
})

test('runView: the Deck agent builds a grid of slides by their titles, and the appendix line goes under it', () => {
  const f = fixture('deck'), v = L.runView(f.run, f.deck)
  assert.equal(v.grid, true)
  assert.equal(v.title, 'Building the slides')
  assert.equal(v.items.length, 7)
  assert.equal(v.items[4].title, f.deck.slides[f.deck.order[4]].title)
  assert.deepEqual(plain([v.items[4].n, v.items[4].status, v.items[4].pill]), ['05', 'now', 'Building now'])
  assert.deepEqual(plain(v.tail), ['Appendix: 5 slides to follow'])
})

test('runView: slow says nothing is wrong, with no time; a hand-off names who takes over', () => {
  const slow = L.runView(fixture('slow').run, null)
  assert.match(slow.lede, /longer than usual\. Nothing is wrong/)
  const ho = L.runView(fixture('handoff').run, null)
  assert.deepEqual(plain([ho.title, ho.head]), ['Passing the work on', 'Handed over to the Strategy agent'])
  assert.match(ho.lede, /^The Brief agent hands the work to the Strategy agent/)
  assert.equal(ho.items.at(-1)!.pill, 'Passing on')
})

test('a deck waiting for a slot on the engine says so in plain words and that it starts by itself (UAT 2026-11-26)', () => {
  const w = L.agentState({ state: 'building', stages: [], agent: { key: 'brief', activity: 'read', waiting: true, step_index: 1, step_total: 6 } })
  assert.equal(w.word, 'Waiting for another deck to finish')
  const v = L.runView({ state: 'building', stages: [{ id: 'inputs', name: 'Read the inputs', status: 'now', sub: 'Waiting for another deck to finish · starts automatically' }],
    agent: { key: 'brief', activity: 'read', waiting: true } }, null)
  assert.match(v.lede, /^Waiting for another deck to finish\. It starts automatically: nothing needs you\.$/)
})

test('runView: a failure shows the failed stage\'s items, the one running marked failed, and whether it retries', () => {
  const f = fixture('failed'), v = L.runView(f.run, f.deck)
  assert.deepEqual(plain([v.title, v.stage, v.retryable, v.lede]), ['Something failed', 'check', true, f.run.error.message])
  assert.deepEqual(plain(v.items.map(x => x.status)), ['done', 'done', 'failed', 'pending', 'pending'])
  assert.equal(v.items[2].pill, 'Failed')
  const hard = { ...f.run, error: { stage: 'check', message: 'x', retryable: false } }
  assert.equal(L.runView(hard, f.deck).items[2].pill, 'Failed')
  assert.equal(L.agentState(hard).word, 'Failed') // never "retrying" when it will not
  assert.equal(L.agentState(f.run).word, 'Failed')
})

test('runView: done lists the pitch and appendix slides, then each fact to supply by its slide', () => {
  const f = fixture('done'), v = L.runView(f.run, f.deck)
  assert.deepEqual(plain([v.title, v.lede]), ['The deck is ready for you', 'Seven slides and five appendix slides. Two facts are still to supply.'])
  assert.deepEqual(plain(v.items.map(x => [x.title, x.pill])), [
    ['7 pitch slides', 'Ready'], ['5 appendix slides', 'Ready'], ['Presenter name and role', 'To supply'], ['Split between TV and social', 'To supply']])
  assert.equal(v.items[2].sub, 'Slide 06 · needs a person')
  assert.match(v.items[1].sub, /^Audience \(to confirm\), Competitors/)
  // an old deck with only appendix_count still counts its appendix
  const old = { ...f.deck, appendix_ids: undefined, slides: { ...f.deck.slides } }
  for (const k of Object.keys(old.slides)) if (old.slides[k].appendix) delete old.slides[k]
  assert.equal(L.runView({ state: 'done', stages: [] }, old).items[1].title, '5 appendix slides')
})

test('agentState names who takes over at a hand-off, and only then', () => {
  const ho = L.agentState(fixture('handoff').run)
  assert.deepEqual(plain([ho.agent, ho.to, ho.activity, ho.handoff, ho.word]), ['brief', 'strategy', 'handoff', true, 'Handing off'])
  assert.equal(L.agentState(fixture('storyline').run).to, null)
  assert.equal(L.agentState({ state: 'done', stages: [], agent: { key: 'copy', activity: 'complete', to: 'deck' } }).handoff, false)
})

test('the hand-off sphere names both agents and carries who takes over', () => {
  const a = L.circleSvg({ agent: 'brief', to: 'strategy', activity: 'handoff', size: 60 })
  assert.match(a, /aria-label="Brief agent to Strategy agent, Handing off"/)
  assert.match(a, /^<span data-activity="handoff" data-to="strategy" class="nk-ag cir s60" data-nk-agent="brief" data-nk-state="handoff"/)
  // no "to", or the same agent, or not handing off: no one takes over
  assert.equal(/data-to=/.test(L.circleSvg({ agent: 'brief', activity: 'handoff' })), false)
  assert.equal(/data-to=/.test(L.circleSvg({ agent: 'brief', to: 'brief', activity: 'handoff' })), false)
  assert.equal(/data-to=/.test(L.circleSvg({ agent: 'brief', to: 'strategy', activity: 'work' })), false)
})

for (const n of RUNNING) {
  test(`Build, ${n}: the working agent is the sphere in the middle, as Brief's and Research's runs draw it, not in the Booth; its work is the boxes either side`, () => {
    const f = fixture(n), h = mount(f).app.innerHTML, who = L.agentState(f.run), rv = L.runView(f.run, f.deck)
    const [i, of] = stepIn(f.run)
    assert.ok(i > 0 && of === 8, 'the step and the count are Build’s own list (package 42)')
    // the middle: the run's stage, one pressable sphere that names the agent, the line under it, then the title and the content box
    assert.ok(h.includes('<div class="dkstage dkrun" data-nk-stage'), 'the run\'s stage is drawn, not asking')
    assert.equal((h.match(/data-orb/g) || []).length, 1, 'one sphere to press, in the middle')
    assert.ok(h.includes(`aria-label="${L.AGENTS[who.agent].name}`), 'the sphere names the working agent')
    assert.ok(h.includes('<p class="say" data-say aria-live="polite">Press the circle to ask what is happening.</p>'))
    assert.ok(h.indexOf('data-orb') < h.indexOf('<h1 class="sm u-mb">'), 'the sphere comes before the title')
    // Brief's run screen: no Booth and no list of steps beside it (the agent's block there is for work in place on a finished sheet: Review)
    assert.equal(h.includes(BOOTH_OPEN), false, 'no Booth on step 2 while the agents work')
    assert.equal(h.includes('<aside class="frost u-pad">'), false, 'no list of steps beside the stage: the steps are pills along the top')
    assert.equal((h.match(/<span class="dkpill/g) || []).length, f.run.stages.length, 'one pill a step')
    assert.equal((h.match(/aria-current="step"/g) || []).filter(() => true).length >= 1, true, 'the step at work is marked')
    assert.equal(/side-agent status|class="sword/.test(h), false, 'no old agent card')
    // the boxes either side of the sphere (Brief's rails): what is done on the left, what is under way and next on the right, at most four of each
    assert.equal(h.includes('class="card cbox'), false, 'no content box under a running build: its items are the boxes')
    const rows = rv.items as Fx[], done = rows.filter(x => x.status === 'done').length, rest = rows.filter(x => x.status !== 'done').length
    const reused = new Set((L.partsView(f) as Fx[]).filter(p => !p.fresh).map(p => p.from)).size
    assert.equal((h.match(/<div class="wcard" data-status="/g) || []).length, Math.min(4, reused) + Math.min(4, done) + Math.min(4, rest), 'the boxes, four a section at most')
    assert.ok(h.includes('<div class="wsec"><div class="wsec-h">Reused from your sources</div>'), 'deck-simple-page: the left rail opens with what is reused')
    assert.ok(h.includes('<div class="wsec-h">Writing'), 'and the right says what is being written')
    assert.equal((h.match(/<div class="rail" data-rail="(done|next)">/g) || []).length, 2, 'a rail either side of the sphere')
    assert.ok(h.indexOf('data-rail="done"') < h.indexOf('data-orb') && h.indexOf('data-orb') < h.indexOf('data-rail="next"'), 'left rail, sphere, right rail')
    assert.equal((h.match(/<div class="wcard" data-status="now"/g) || []).length, Math.min(4, rows.filter(x => x.status === 'now').length), 'what is under way is on the right, first')
    assert.equal(/\d\s?%/.test(h.replace(/<[^>]*>/g, ' ')), false)
    assert.equal(/\d+\s?(min|sec|hours?)\b/i.test(h), false)
    assert.equal(h.includes('Waiting for the deck builder'), false)
    assert.equal(h.includes('class="dex"'), false)
  })
}

// ── the status circle grows in place while an agent works or the run waits (phase 6) ──
test('circleSizeFor: 130 while it works or waits, 60 when a person is needed, on a failure and when done', () => {
  for (const a of ['work', 'write', 'think', 'read', 'check', 'handoff', 'waiting']) assert.equal(L.circleSizeFor(a), 130, a)
  for (const a of ['human', 'error', 'complete']) assert.equal(L.circleSizeFor(a), 60, a)
  // it takes agentState's answer too, and junk is the waiting size without a throw
  assert.equal(L.circleSizeFor({ activity: 'human' }), 60)
  assert.equal(L.circleSizeFor({ activity: 'write' }), 130)
  for (const j of [null, undefined, 7, {}, [], 'nope', { activity: 4 }]) assert.equal(L.circleSizeFor(j), 130)
  // every fixture: the size follows the state the run is in
  for (const n of [...RUNNING, 'failed', 'done', 'gate1', 'gate2', 'gate3']) {
    const f = fixture(n), who = L.agentState(f.run), calm = ['human', 'error', 'complete'].includes(who.activity)
    assert.equal(L.circleSizeFor(who), calm ? 60 : 130, n)
  }
})

// booth-agent (package 31): the Booth shows the working agent the way Brief and Research do, and only while one works.
test('the Booth\'s agent block: step 2 has no Booth while the agents work, wait, stop or finish; at a sign-off the Booth is there with its agent block empty', () => {
  for (const n of [...RUNNING, 'failed', 'done']) {
    const m = mount(fixture(n))
    if (n === 'done') m.click({ go: 'build' }) // a finished run opens on Review
    const h = m.app.innerHTML
    assert.equal(h.includes(BOOTH_OPEN), false, `${n}: Brief's run screen has no Booth`)
    assert.equal(h.includes('<span class="nk-ag nk-side"'), false, `${n}: no agent block anywhere but Review's Booth`)
    if (RUNNING.includes(n)) assert.ok(h.includes('data-orb'), `${n}: the sphere is in the middle`)
  }
  for (const n of ['gate1', 'gate2', 'gate3']) {
    const h = mount(fixture(n)).app.innerHTML
    assert.equal(h.includes(BOOTH_OPEN), false, `${n}: deck-simple-page: no Booth at a sign-off either`)
    assert.equal(h.includes('<span class="nk-ag nk-side"'), false, n)
  }
  // waiting for the deck builder (nothing reports progress): nothing runs, so no Booth either
  assert.equal(mount(buildData({ state: 'building', stages: stg([['inputs', 'done'], ['storyline', 'now']]), gate: null, approvals: {} })).app.innerHTML.includes(BOOTH_OPEN), false)
})

test('the agent block is Brief\'s: the same element, the same classes and CSS, drawn by ROLES.sideSet, nothing styled of its own', () => {
  const brief = readFileSync(new URL('templates/brief-maker/index.html', root), 'utf8')
  assert.ok(brief.includes(SIDE_IDLE), 'Brief\'s empty block is exactly the one Deck draws when no agent works')
  // the page draws it with the engine's side() and hands it to sideSet once the page is drawn, as Brief's sideAgent does
  const fn = (name: string) => new RegExp(`function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n {2}\\}\\n`).exec(html)?.[0] ?? ''
  assert.match(fn('sideHtml'), /Roles\.side\(job\.role, \{ doing: job\.doing, title: job\.title, status: job\.status, progress: job\.progress, go: !!job\.onGo \}\)/)
  assert.match(fn('sideAgent'), /Roles\.sideSet\(el, sideJob\)/)
  assert.match(fn('render'), /var kept = [^\n]*getElementById\('sideAgent'\)[\s\S]*app\.innerHTML = [\s\S]*sideAgent\(kept\);/, 'the block drawn last is kept and given the new job')
  // the CSS: edge to edge at Brief's and Research's 18px bleed, its sphere let through; the block's own parts are the engine's
  assert.match(css, /\.booth>\.side-agent\{--side-bleed:18px;margin-top:-16px\}/)
  assert.match(css, /\.booth>\.side-agent \.nk-ag\{display:inline-block!important\}/)
  assert.doesNotMatch(css, /\.nk-job-(well|go|t|role|do|st)\b[^{]*\{/, 'Deck styles none of the block\'s own parts')
  assert.doesNotMatch(css, /\.side-agent \.nk-ag\{[^}]*(width|height)/, 'Deck never sizes the sphere')
  // the engine stacks the block below a 320px panel (NARROW): the Booth is 340px on Build as on Review, so it keeps Brief's row
  assert.match(css, /\.build\{[^}]*grid-template-columns:300px minmax\(0,1fr\) 340px;/)
  assert.match(css, /\.review\{[^}]*grid-template-columns:208px minmax\(0,1fr\) 340px;/)
  // the old agent card and its enlarged, growing circle are gone, so there is one agent line, never two
  for (const gone of ['function statusCard', 'function approvalLine', 'function approvalWaits', 'function growCard', 'side-agent status', '.status.hero', 'GROW_MS']) assert.equal(html.includes(gone), false, gone)
})

test('the agent block in a live page: render() hands the job to ROLES.sideSet, and it folds away when the agent stops', () => {
  // a stand-in element for #sideAgent (no classList: sideSet draws at once, as in Brief's and Research's tests)
  const el: { hidden: boolean; innerHTML: string; parentNode: null } = { hidden: true, innerHTML: '', parentNode: null }
  const f = fixture('copy')
  mount(f, undefined, { sideAgent: el })
  assert.equal(el.hidden, true, 'not in the Booth on Build: the sphere in the middle is the working agent')
  // on Review, with a build under way (work in place on a finished sheet), the Booth shows it as Brief's side block does
  const rev = mount({ ...fixture('review-ready'), run: f.run }, undefined, { sideAgent: el })
  rev.click({ go: 'review' })
  const who = L.agentState(f.run), [i, of] = stepIn(f.run)
  assert.equal(el.hidden, false, 'shown on Review while the Copy agent writes')
  assert.equal(nkg(el.innerHTML), nkg(R.side('copy', { doing: 'writing the slide copy', title: `${L.AGENTS.copy.name} · ${L.AGENTS.copy.role}`, status: `step ${i} of ${of}`, progress: Math.round((i - 1) / of * 1000) / 1000, go: true })))
  assert.ok(el.innerHTML.includes('>COPY AGENT<') && el.innerHTML.includes('>Writing the slide copy<') && el.innerHTML.includes(`>step ${i} of ${of}<`), `${who.agent}: role, what it does, the step`)
  // the same element, a sign-off now open: sideSet is told there is no job, and the block goes
  mount(fixture('gate2'), undefined, { sideAgent: el })
  assert.equal(el.hidden, true, 'hidden at a sign-off')
  assert.equal(el.innerHTML, '')
})

test('the agent block says the agent in words once; its sphere says nothing; the waiting screen keeps its circle and prompt', () => {
  const rm = mount({ ...fixture('review-ready'), run: fixture('copy').run })
  rm.click({ go: 'review' })
  const line = reviewAgent(rm.app.innerHTML)
  assert.equal(/aria-label=|role="img"/.test(line), false, 'the words name the agent; nothing says it twice')
  assert.match(line, /<span class="nk-ag nk-side" data-nk-agent="copy"[^>]*aria-hidden="true">/)
  assert.ok(line.includes('<span class="nk-job-role">COPY AGENT</span><span class="nk-job-do">Writing the slide copy</span>'))
  assert.match(line, /role="status" aria-live="polite"/, 'a change of agent or step is said once, politely')
  // Waiting for the deck builder: the stage's circle, a short prompt, no percentage and no time at all
  const w = mount(buildData({ state: 'building', stages: stg([['inputs', 'done'], ['storyline', 'now']]), gate: null, approvals: {} })).app.innerHTML
  assert.ok(w.includes('Waiting for the deck builder') && w.includes('Press the circle to ask what is happening.'))
  assert.equal(/\d\s?%|\d+\s?(min|sec|hours?)\b/i.test(w.replace(/<[^>]*>/g, ' ')), false)
})

test('circleSays: who it is, what it is doing or why nothing runs, and that it grows and shrinks; honest, no figures', () => {
  const waiting = L.circleSays(L.agentState({ state: 'building', stages: stg([['inputs', 'done'], ['storyline', 'now']]), gate: null, approvals: {} }))
  assert.ok(waiting.length >= 3)
  assert.match(waiting[0], /^I am the Strategy agent, the one that plans the work\.$/)
  assert.match(waiting[1], /Nothing is running: the deck builder is not connected to this document yet/)
  assert.match(waiting[2], /grow .* shrink back/)
  const writing = L.circleSays(L.agentState(fixture('copy').run))
  assert.match(writing[1], /I am writing right now\. I can not tell you how far along/)
  assert.match(L.circleSays(L.agentState(fixture('handoff').run))[1], /^The Brief agent is handing the work to the Strategy agent\.$/)
  for (const w of [waiting, writing]) for (const l of w) assert.equal(/\d/.test(l), false, l)
  assert.ok(L.circleSays(null).length >= 3)
})

test('the stage\'s circle is still a real button, and the Booth\'s old enlarged circle went with the agent card', () => {
  assert.ok(html.includes("window.matchMedia('(prefers-reduced-motion: reduce)')"))
  // the press: keyboard and pointer both arrive as a click on the stage's button
  assert.ok(html.includes('if (a.orb !== undefined) return pressOrb();'))
  assert.match(css, /\.dkstage \.orbb\{appearance:none;[^}]*border-radius:999px/)
  assert.equal(/\.status \.(orbb|slot|srow|say)\b/.test(css), false, 'no styles left for the Booth\'s old status circle')
  // the sphere's still frame scales: at 130 it is drawn at 130
  assert.match(L.circleSvg({ agent: 'copy', activity: 'write', size: 130 }), /width:130px;height:130px[^>]*><svg class="nk-still" viewBox="-1\.25 -1\.25 2\.5 2\.5" width="130" height="130"/)
})

test('pressing the circle shows one honest line after another, and a flurry gets the shrug', () => {
  const lines: string[] = []
  const say = { textContent: '', classList: { add() {} } }
  const card = { querySelector: (q: string) => (q === '[data-say]' ? say : q === '.nk-ag' ? sphere : null), offsetHeight: 200 }
  const sphere = { getAttribute: () => '130', closest: () => null }
  const m = mount(fixture('copy'), undefined, {})
  ;(m.doc as Record<string, unknown>).getElementById = (id: string) => (id === 'app' ? { innerHTML: '', querySelector: () => card } : null)
  for (let i = 0; i < 3; i++) { m.click({ orb: '' }); lines.push(say.textContent) }
  assert.match(lines[0], /^I am the Copy agent, the one that crafts words\.$/)
  assert.match(lines[1], /I am writing right now/)
  assert.match(lines[2], /grow while work goes on/)
  m.click({ orb: '' })
  assert.equal(say.textContent, "Pressing faster won't start it sooner. Sorry.")
})

test('Build, hand-off: the sphere in the middle names who hands the work to whom; the Booth block (on Review) names both agents and their jobs in its title', () => {
  const h = mount(fixture('handoff')).app.innerHTML
  assert.ok(h.includes('aria-label="Brief agent → Strategy agent, '), 'the middle sphere names both agents')
  const hm = mount({ ...fixture('review-ready'), run: fixture('handoff').run })
  hm.click({ go: 'review' })
  const line = reviewAgent(hm.app.innerHTML)
  assert.ok(line.includes('<span class="nk-job-role">BRIEF AGENT</span><span class="nk-job-do">Handing the work to the Strategy agent</span>'))
  assert.ok(line.includes('title="Brief agent → Strategy agent · Writes the brief → Plans the work"'))
  assert.match(line, /<span class="nk-ag nk-side" data-nk-agent="brief" data-nk-state="working"[^>]*aria-hidden="true"/)
  assert.ok(h.includes('<h1 class="sm u-mb">Passing the work on</h1>'))
})

test('Build, slow: the state word says it takes longer, the line says nothing is wrong', () => {
  const f = fixture('slow'), h = mount(f).app.innerHTML, [i, of] = stepIn(f.run)
  assert.ok(h.includes('Nothing is wrong'))
  const sm = mount({ ...fixture('review-ready'), run: f.run })
  sm.click({ go: 'review' })
  assert.ok(reviewAgent(sm.app.innerHTML).includes(`<span class="nk-job-st">step ${i} of ${of} · taking longer than usual</span>`), 'on Review the Booth block says it too')
})

test('Build, deck: a grid of slides with the one being built marked, and the appendix line under it', () => {
  const h = mount(fixture('deck')).app.innerHTML
  // the seven slides are the boxes either side of the sphere (the built on the left, the one being built and the rest on the right): four a rail at most
  const seven = L.runView(fixture('deck').run, fixture('deck').deck).items as Fx[]
  assert.equal(seven.length, 7)
  const reused = new Set((L.partsView(fixture('deck')) as Fx[]).filter(p => !p.fresh).map(p => p.from)).size
  assert.equal((h.match(/<div class="wcard" data-status="/g) || []).length, Math.min(4, reused) + Math.min(4, seven.filter(x => x.status === 'done').length) + Math.min(4, seven.filter(x => x.status !== 'done').length))
  assert.ok(h.includes('<div class="wcard" data-status="now"') && h.includes('Building now'))
  assert.ok(h.includes('<div class="dkruntail"><div class="ctail">Appendix: 5 slides to follow</div></div>'))
})

test('Build, failed: a failed run opens on Build with the failure, the circle in the middle and one way on: Continue where it stopped', () => {
  const f = fixture('failed'), m = mount(f), h = m.app.innerHTML
  assert.equal(stepOn(h), 'build', 'failed routes to Build, not Start')
  assert.ok(h.includes('<main class="build stage-only">'))
  assert.ok(h.includes('>Something failed</h1>') && h.includes(f.run.error.message))
  assert.equal(h.includes(BOOTH_OPEN), false)
  assert.ok(h.includes('data-orb'), 'the circle stays in the middle')
  assert.ok(h.includes('<div class="u-row u-mt dkacts" data-continue-row><button type="button" class="btn tall go" data-continue="1">Continue where it stopped</button><button type="button" class="btn tall" data-go="start">Back to the ask</button></div>'),
    'RT1 40: no build named (run.error.segment): nothing to write again, so no Write the rest fresh')
  const seg = { ...f, run: { ...f.run, error: { ...(f.run.error as object), segment: 'abcdef1234' } } }
  assert.ok(mount(seg).app.innerHTML.includes('<div class="u-row u-mt dkacts" data-continue-row><button type="button" class="btn tall go" data-continue="1">Continue where it stopped</button><button type="button" class="btn tall" data-fresh-rest="1">Write the rest fresh</button><button type="button" class="btn tall" data-go="start">Back to the ask</button></div>'))
  assert.equal((h.match(/class="btn tall go"/g) || []).length, 1, 'one primary button')
  assert.ok(h.includes('<span class="dkpill fail" role="listitem">! '), 'the pills mark the failed step')
  m.click({ continue: '1' })
  assert.equal(m.writes.length, 0, 'Continue writes nothing: it asks the deck builder to pick up (here there is none)')
  assert.match(m.toastEl.textContent, /needs the deck builder/)
})

test('Build, done: the deck is ready, what to supply is listed, and Open the deck goes to Review', () => {
  const m = mount(fixture('done'))
  assert.equal(stepOn(m.app.innerHTML), 'review', 'done still opens on Review')
  assert.ok(m.app.innerHTML.includes('<main class="review'))
  m.click({ go: 'build' })
  const h = m.app.innerHTML
  assert.ok(h.includes('>The deck is ready for you</h1>'))
  assert.equal(h.includes(BOOTH_OPEN), false, 'the agents are done: no Booth on step 2')
  const b = box(h)!
  assert.equal(b[1], 'done')
  assert.equal((b[2].match(/class="crow supply"/g) || []).length, 2)
  assert.match(h, /<button class="btn go big" data-go="review">Open the deck<\/button>/)
  m.click({ go: 'review' })
  assert.ok(m.app.innerHTML.includes('<main class="review">'))
})

test('the running views keep every button a big target and every word escaped', () => {
  for (const n of [...RUNNING, 'failed']) {
    const h = mount(fixture(n)).app.innerHTML
    for (const btn of h.match(/<button class="[^"]*"[^>]*data-(retry|go)="(check|review)"/g) || []) assert.match(btn, /btn[^"]*\b(big|tall)\b/)
  assert.match(css, /\.btn\.big\{height:46px;/)
  assert.match(css, /\.btn\.tall\{height:44px;/)
  }
  const f = fixture('reading')
  f.run.stages[1].items[2].text = hostile + ' · ' + hostile
  const h = mount(f).app.innerHTML
  assert.equal(h.includes('<img'), false)
  assert.ok(h.includes('&lt;img'))
})

test('the gate 1 fixture keeps the gate view, with no content box', () => {
  const h = mount(fixture('gate1')).app.innerHTML
  assert.equal(box(h), null)
  assert.ok(h.includes('id="approve"') && h.includes('Approve the storyline'))
  assert.equal(h.includes(BOOTH_OPEN), false, 'deck-simple-page: no Booth at a sign-off')
})

// ── gates 2 and 3 (phase 3): the gate registry, the territory pick, the idea, and what the person decided ──────────
type Write = { run: Fx }
const at = '2026-11-03T11:00:00Z'

test('gateView: with Storyline only the storyline is sign-off 1 of 1, with every step 1 of 3 (G4 UAT)', () => {
  const run = fixture('gate1').run
  const v = (every?: boolean) => { const g = (L.gateView as (r: unknown, p?: unknown, e?: boolean) => { n: unknown; of: unknown })(run, undefined, every)!; return [String(g.n), String(g.of)] }
  assert.deepEqual(v(false), ['1', '1'])
  assert.deepEqual(v(true), ['1', '3'])
  assert.deepEqual(v(), ['1', '3'], 'not told: the engine\'s count')
  const h = mount(fixture('gate1')).app.innerHTML
  assert.ok(h.includes('Sign-off 1 of 1') && !h.includes('of 3</span>'), 'the gate1 fixture never set Stop at every step')
})

test('gateView: the registry gives each gate its words and body, and never assumes beats', () => {
  assert.deepEqual(plain(Object.keys(L.GATES)), ['storyline', 'territories', 'idea'])
  const g1 = L.gateView(fixture('gate1').run)!, g2 = L.gateView(fixture('gate2').run)!, g3 = L.gateView(fixture('gate3').run)!
  assert.deepEqual(plain([g1.body, g1.title, g1.approve, g1.edit_key, g1.dex_proposed]), ['beats', 'Approve the storyline', 'Approve and continue', 'beats', false])
  assert.deepEqual(plain([g2.body, g2.title, g2.approve, g2.edit_key, g2.hold, g2.dex_proposed]), ['territories', 'Pick a territory', 'Pick this territory', 'territories', 'Nothing runs until you pick', true])
  assert.deepEqual(plain([g3.body, g3.title, g3.approve, g3.edit_key, g3.edit_label, g3.dex_proposed]), ['idea', 'Approve the idea', 'Approve and continue', 'idea', 'Edit the idea', true])
  assert.equal(L.gateView({ gate: null }), null)
  // a gate this app has no words for: generic words, and the body its data carries
  const other = L.gateView({ gate: { id: 'budget', n: 4, of: 4 } })!
  assert.deepEqual(plain([other.known, other.body, other.title]), [false, 'none', 'A step needs you'])
  assert.equal(L.gateView({ gate: { id: 'budget', beats: [] } })!.body, 'beats')
  for (const j of [{ gate: 5 }, { gate: [] }, { gate: { id: 5 } }, { gate: { id: 'territories', territories: 'x' } }, { gate: { id: 'idea', idea: [] } }, { gate: { id: 'idea', idea: { executions: [null, 3], rests_on: 'x' } } }]) {
    const v = L.gateView(j)
    assert.ok(v === null || typeof v.title === 'string')
  }
})

test('gateView, gate 2: three territories, the judge\'s first pick marked and picked until the person picks another', () => {
  const r = fixture('gate2').run, v = L.gateView(r)!
  assert.deepEqual(plain(v.territories.map(t => [t.id, t.n, t.name])), [['t1', '01', 'The one small thing'], ['t2', '02', 'Tried, not fussed'], ['t3', '03', 'Not your mum\'s cupboard']])
  assert.deepEqual(plain([v.first_pick, v.picked]), ['t1', 't1'])
  assert.equal(L.gateView(r, 't3')!.picked, 't3')
  assert.equal(L.gateView(r, 'nope')!.picked, 't1', 'a pick that is not one of them does not count')
  assert.equal(L.gateView({ gate: { ...r.gate, picked: 't2' } }, null)!.picked, 't2')
  assert.equal(L.gateView({ gate: { ...r.gate, first_pick: 'zz' } })!.picked, null, 'no judge pick, nothing picked')
  assert.match(v.lede, /^Three territories are written\. A second model judged them/)
  assert.equal(L.gateView({ gate: { id: 'territories', territories: [{ id: 'a', name: 'A' }] } })!.lede.startsWith('One territory is written.'), true)
  // an entry without an id or a name, or a repeated id, is left out
  const junk = L.gateView({ gate: { id: 'territories', territories: [{ id: 'a', name: 'A' }, { id: 'a', name: 'B' }, { name: 'C' }, { id: 'b' }, null] } })!
  assert.deepEqual(plain(junk.territories.map(t => t.id)), ['a'])
})

test('gateView, gate 3: the idea line, its work for each channel, what it rests on, from the territory picked', () => {
  const v = L.gateView(fixture('gate3').run)!
  const x = v.idea!
  assert.deepEqual(plain([x.line, x.basis, x.basis_tone]), ['Tuesday\'s tea, but you tried.', 'Our proposal', 'warn'])
  assert.deepEqual(plain(x.executions.map(e => [e.n, e.channel, e.tag, e.tone])), [['01', '30s TV', 'Our proposal', 'warn'], ['02', 'Social', 'Our proposal', 'warn'], ['03', 'To confirm', 'To confirm', 'warn']])
  assert.deepEqual(plain(x.rests_on.map(r => r.tone)), ['ok', 'warn', 'warn'])
  assert.equal(v.lede, 'Approve the idea (our proposal). One idea and the work that carries it, from the territory you picked: The one small thing.')
  const withList = { gate: { ...fixture('gate3').run.gate, territories: fixture('gate2').run.gate.territories } }
  assert.match(L.gateView(withList)!.lede, /from territory 1, The one small thing\.$/)
  const bare = { gate: { id: 'idea', idea: { line: 'L', basis: 'brief', executions: [{ channel: 'TV', summary: 's', tag: 'From brief' }] } } }
  const b = L.gateView(bare)!
  assert.equal(b.lede, 'Approve the idea. One idea and the work that carries it, from the territory you picked.')
  assert.deepEqual(plain([b.idea!.basis_tone, b.idea!.executions[0].tone, b.idea!.executions[0].n]), ['ok', 'ok', '01'])
})

test('approveGate at gate 2 records the pick and the decision; a pick that is not offered is refused', () => {
  const r = fixture('gate2').run
  const next = L.approveGate(r, 'territories', 'Sai', at, { picked: 't2' }) as unknown as Fx
  assert.deepEqual(plain(next.approvals.territories), { by: 'Sai', at, decision: 'approve', picked: 't2' })
  assert.deepEqual(plain(next.approvals.storyline), plain(r.approvals.storyline), 'earlier approvals are kept')
  assert.deepEqual(plain(next.decisions.map((d: Fx) => [d.gate, d.kind])), [['storyline', 'approve'], ['territories', 'approve']])
  assert.deepEqual(plain([next.gate, next.stage, next.agent]), [null, 'idea', null])
  assert.equal(next.stages.find((s: Fx) => s.id === 'idea').status, 'now')
  assert.equal(L.approveGate(r, 'territories', 'Sai', at, { picked: 'zz' }), null)
  assert.equal((L.approveGate(r, 'territories', 'Sai', at) as unknown as Fx).approvals.territories.picked, 't1', 'no choice: the judge\'s first pick')
  assert.equal(L.approveGate(r, 'idea', 'Sai', at), null, 'only the open gate')
  assert.equal(r.decisions.length, 1, 'the old run is not changed')
  const n3 = L.approveGate(fixture('gate3').run, 'idea', 'Sai', at, { note: ' keep the tone ' }) as unknown as Fx
  assert.deepEqual(plain(n3.approvals.idea), { by: 'Sai', at, decision: 'approve', note: 'keep the tone' })
  assert.deepEqual(plain([n3.stage, n3.decisions.length]), ['copy', 3])
})

test('gateRequest: an edit or a retry at the open gate is recorded, waiting, and launches nothing', () => {
  const r = fixture('gate2').run
  const q = L.gateRequest(r, 'territories', 'edit', 'Sai', at)!
  assert.deepEqual(plain(q.gate_requests), [{ gate: 'territories', kind: 'edit', at, status: 'waiting' }])
  assert.deepEqual(plain(q.decisions.at(-1)), { gate: 'territories', kind: 'edit', by: 'Sai', at })
  assert.equal(q.decisions.length, 2)
  assert.deepEqual(plain(Object.keys(q).sort()), ['decisions', 'gate_requests'], 'nothing else in the run is written')
  assert.equal(L.gateRequest(r, 'idea', 'retry', 'Sai', at), null)
  assert.equal(L.gateRequest(r, 'territories', 'approve', 'Sai', at), null)
  assert.equal(L.gateRequest(null, 'territories', 'edit', 'Sai', at), null)
  assert.equal(L.gateView({ ...r, gate_requests: q.gate_requests })!.asked[0], 'edit')
})

test('Build, gate 2: three territory buttons, the first pick marked and pressed, Pick / Edit / Ask the Deck agent', () => {
  const h = mount(fixture('gate2')).app.innerHTML
  assert.equal(box(h), null, 'a gate, not a content box')
  assert.ok(h.includes('<h1 class="sm u-mb">Pick a territory</h1>') && h.includes('Sign-off 2 of 3'))
  assert.equal((h.match(/<button class="beat terr" data-territory="t\d"/g) || []).length, 3)
  assert.equal((h.match(/aria-pressed="true"/g) || []).length, 1)
  assert.ok(h.includes('data-territory="t1" aria-pressed="true"'))
  assert.equal((h.match(/Blind judge’s first pick/g) || []).length, 1)
  assert.ok(h.includes('<b>Why it fits:</b> it is the brief'))
  assert.match(h, /<button class="btn go big" id="approve">Pick this territory<\/button>/)
  assert.ok(h.includes('data-edit="territories">Edit a territory<') && h.includes('data-retry="territories">Ask the Deck agent to try again<'))
  // the Deck agent's note sits beside its sphere and is marked as proposed; the Strategy agent asks above the card
  assert.match(h, /<div class="dex"><span data-activity="waiting" class="nk-ag cir s32" data-nk-agent="deck"[^>]*aria-hidden="true">[\s\S]*?<span class="mono u-small">Deck agent<\/span>[\s\S]*?<span class="pill plain dexp" title="The Deck agent's note here is our proposed wording, not yet agreed">Proposed<\/span><\/div>/)
  assert.match(h, /<div class="dkstage nk-asking" data-nk-stage[^>]*><div class="aglbox"><button type="button" class="orbb" data-orb aria-label="Strategy agent, Needs you\./)
  assert.equal(h.includes(BOOTH_OPEN), false, 'deck-simple-page: no Booth at a sign-off')
  assert.ok(stageOf(h).includes('Checked so far') && stageOf(h).includes('All 3 mandatories are still to confirm'), 'the checks under the sign-off')
  assert.equal(/\d\s?%/.test(h.replace(/<[^>]*>/g, ' ')), false)
  assert.equal(/\d+\s?(min|sec|hours?)\b/i.test(h), false)
})

test('Build, gate 2: picking is view state; Pick this territory writes the pick, the approval and the decision', () => {
  const m = mount(fixture('gate2'))
  m.click({ territory: 't3' })
  assert.equal(m.writes.length, 0, 'picking writes nothing')
  assert.ok(m.app.innerHTML.includes('data-territory="t3" aria-pressed="true"'))
  assert.ok(m.app.innerHTML.includes('data-territory="t1" aria-pressed="false"'))
  m.click({}, 'approve')
  assert.equal(m.writes.length, 1)
  assert.equal(m.writes[0].action, 'approve territories')
  const w = (m.writes[0].obj as Write).run
  assert.deepEqual(plain(w.approvals.territories), { by: 'You', at: w.approvals.territories.at, decision: 'approve', picked: 't3' })
  assert.deepEqual(plain(w.decisions.at(-1).kind), 'approve')
  assert.equal(w.gate, null)
  // the next screen, from what was written: the idea stage is next, waiting for the engine
  const h = mount({ ...fixture('gate2'), run: { ...fixture('gate2').run, ...w } }).app.innerHTML
  assert.match(h, /aria-current="step">\d\. One idea and its work<\/span>/, 'the pills mark the idea step as the one at work')
})

test('Build, gate 2: with no pick Pick this territory is off and says so', () => {
  const f = fixture('gate2')
  f.run.gate.first_pick = undefined
  const m = mount(f)
  assert.match(m.app.innerHTML, /<button class="btn go big" id="approve" disabled>Pick this territory<\/button>/)
  assert.ok(m.app.innerHTML.includes('Pick a territory first.'))
  m.click({}, 'approve')
  assert.equal(m.writes.length, 0)
  m.click({ territory: 't2' })
  assert.match(m.app.innerHTML, /id="approve">Pick this territory</)
  m.click({}, 'approve')
  assert.equal((m.writes[0].obj as Write).run.approvals.territories.picked, 't2')
})

test('Build, gate 3: the idea line, three executions, what it rests on, Approve / Edit the idea / Ask the Deck agent', () => {
  const m = mount(fixture('gate3')), h = m.app.innerHTML
  assert.ok(h.includes('<h1 class="sm u-mb">Approve the idea</h1>') && h.includes('Sign-off 3 of 3'))
  assert.ok(h.includes('from the territory you picked: The one small thing.'))
  assert.ok(h.includes('<div class="il">Tuesday&#39;s tea, but you tried.</div></div><span class="pill warn">Our proposal</span>'))
  assert.equal((h.match(/<div class="ex">/g) || []).length, 3)
  assert.ok(h.includes('<span class="pill warn">To confirm</span>'))
  assert.ok(h.includes('<div class="rests"><div class="eyebrow">What the idea rests on</div>'))
  assert.equal((h.match(/<span class="chip (ok|warn)">/g) || []).length, 3)
  assert.ok(h.includes('data-edit="idea">Edit the idea<') && h.includes('data-retry="idea">Ask the Deck agent to try again<'))
  assert.ok(h.includes('Every approve, edit or retry is recorded with who did it.'))
  assert.match(h, /data-orb aria-label="Idea agent, Needs you\. Press to ask what is happening\."><span data-activity="human" class="nk-ag cir" data-nk-agent="idea" data-nk-state="needs"/)
  assert.match(h, /<div class="dex"><span data-activity="waiting" class="nk-ag cir s32" data-nk-agent="deck"/)
  assert.equal(h.includes(BOOTH_OPEN), false)
  m.click({}, 'approve')
  const w = (m.writes[0].obj as Write).run
  assert.equal(m.writes[0].action, 'approve idea')
  assert.deepEqual(plain([w.approvals.idea.decision, 'picked' in w.approvals.idea, w.stage, w.decisions.length]), ['approve', false, 'copy', 3])
})

test('Edit and Ask the Deck agent at any gate record a request and say it waits; the gate then shows it', () => {
  for (const [name, edit, gate] of [['gate1', 'beats', 'storyline'], ['gate2', 'territories', 'territories'], ['gate3', 'idea', 'idea']]) {
    const m = mount(fixture(name))
    m.click({ edit })
    m.click({ retry: gate })
    assert.deepEqual(plain(m.writes.map(w => w.action)), [`edit ${gate}`, `retry ${gate}`], name)
    const w = (m.writes[0].obj as Write).run
    assert.deepEqual(plain(Object.keys(w).sort()), ['decisions', 'gate_requests'])
    assert.equal(w.gate_requests.at(-1).status, 'waiting')
    assert.match(m.toastEl.textContent, /^Queued\. Your edit or retry applies the next time the deck is built/)
    const f = fixture(name)
    f.run.gate_requests = [{ gate, kind: 'edit', at, status: 'waiting' }]
    assert.ok(mount(f).app.innerHTML.includes('data-asked>You asked for an edit. Queued: it applies the next time the deck is built'))
  }
})

test('every gate fixture renders, and a gate with no body data does not throw', () => {
  for (const n of ['gate1', 'gate2', 'gate3']) assert.ok(mount(fixture(n)).app.innerHTML.includes('id="approve"'), n)
  for (const gate of [{ id: 'storyline', n: 1, of: 3 }, { id: 'territories', n: 2, of: 3 }, { id: 'idea', n: 3, of: 3, idea: 'x' }, { id: 'budget', n: 4, of: 4, checks: [null, 5] }]) {
    const f = fixture('gate1')
    f.run.gate = gate
    const h = mount(f).app.innerHTML
    assert.ok(h.includes('id="approve"'), gate.id)
  }
  const f = fixture('gate1')
  f.run.gate = { id: 'budget', n: 4, of: 4 }
  assert.ok(mount(f).app.innerHTML.includes('Nothing to show for this sign-off yet.'))
})

test('gates 2 and 3 escape every word the runner wrote', () => {
  const f2 = fixture('gate2'), f3 = fixture('gate3')
  Object.assign(f2.run.gate.territories[0], { name: hostile, thought: hostile, why: hostile })
  f2.run.gate.dex = hostile
  Object.assign(f3.run.gate.idea, { line: hostile, territory_name: hostile })
  Object.assign(f3.run.gate.idea.executions[0], { channel: hostile, summary: hostile, tag: hostile })
  f3.run.gate.idea.rests_on[0].label = hostile
  for (const f of [f2, f3]) {
    const h = mount(f).app.innerHTML
    assert.equal(h.includes('<img'), false)
    assert.ok(h.includes('&lt;img'))
  }
})

test('a territory button is a big target and its pick shows in tokens only', () => {
  assert.match(css, /\.terr\{[^}]*min-height:44px/)
  assert.match(css, /\.terr\[aria-pressed="true"\]\{background:var\(--tool-soft\)/)
})

// ── gate 1 stays byte-identical (phase 3 adds gates 2 and 3 beside it) ──────────────────────
// The golden is the markup gate 1 rendered before the gate registry. Regenerate it only for an intended change to
// gate 1: DM_WRITE_GOLDEN=1 npm test, then review the diff of deckMakerGate1.golden.html.
test('gate 1 renders byte-identical markup: the sample, the gate1 fixture and a bare gate', () => {
  const golden = new URL('tests/deckMakerGate1.golden.html', root)
  const sample = parseYaml(readFileSync(new URL('templates/deck-maker/example/data.yaml', root), 'utf8')) as Fx
  const got = [
    '<!-- example/data.yaml -->', mount(sample).app.innerHTML,
    '<!-- example/states/gate1.yaml -->', mount(fixture('gate1')).app.innerHTML,
    '<!-- a bare gate 1 (gateRun) -->', mount(buildData(gateRun())).app.innerHTML, '',
  ].join('\n')
  if (process.env.DM_WRITE_GOLDEN) writeFileSync(golden, got)
  assert.equal(got, readFileSync(golden, 'utf8'))
})

// ── every screen before Review stays byte-identical (phase 4 changes only Review and Present) ──────────────
// The golden is Start and every Build state as phases 0 to 3 left them. Regenerate it only for an intended change
// to those screens: DM_WRITE_GOLDEN=1 npm test, then review the diff of deckMakerEarlier.golden.html.
test('Start and every Build state render byte-identical markup', () => {
  const golden = new URL('tests/deckMakerEarlier.golden.html', root)
  const sample = parseYaml(readFileSync(new URL('templates/deck-maker/example/data.yaml', root), 'utf8')) as Fx
  const start = mount(sample)
  start.click({ go: 'start' })
  const done = mount(fixture('done'))
  done.click({ go: 'build' })
  const got = ['<!-- example/data.yaml, Start -->', start.app.innerHTML]
  for (const n of ['reading', 'handoff', 'storyline', 'territories', 'slow', 'gate2', 'idea', 'gate3', 'copy', 'deck', 'check', 'failed']) {
    got.push(`<!-- example/states/${n}.yaml -->`, mount(fixture(n)).app.innerHTML)
  }
  got.push('<!-- example/states/done.yaml, Build -->', done.app.innerHTML, '')
  if (process.env.DM_WRITE_GOLDEN) writeFileSync(golden, got.join('\n'))
  assert.equal(got.join('\n'), readFileSync(golden, 'utf8'))
})

// ── Review and Present (phase 4): Approve the deck, the appendix, the export rows and the report line ──────────
const review = (n: string | Fx) => mount(typeof n === 'string' ? fixture(n) : n)

// ── costs are for the Napkin team only, never in the product (Sai, 19 Nov 2026) ──────────────
test('deck-simple-page: the run\'s cost so far shows under the circle while it builds or has stopped; never on Start, Review, a bar chip, or from the report', () => {
  const states = ['reading', 'handoff', 'storyline', 'territories', 'slow', 'gate1', 'gate2', 'idea', 'gate3', 'copy', 'deck', 'check', 'failed',
    'done', 'review-ready', 'export-ready', 'export-none']
  for (const n of states) {
    const d = fixture(n)
    const old: Fx = { ...d, run: { ...d.run, cost_usd: 7.31 }, report: { ...(d.report ?? {}), cost_usd: 8.42, engine_usd_total: 8.42 } }
    const m = mount(old)
    const h = m.app.innerHTML
    assert.ok(!h.includes('8.42'), `${n}: the report's cost reaches no screen`)
    assert.ok(!h.includes('chip cost') && !h.includes('Cost to build'), `${n}: no cost chip`)
    const shown = h.includes('$7.31 so far')
    const where = RUNNING.includes(n) || n === 'failed'
    assert.equal(shown, where, `${n}: the cost so far ${where ? 'shows' : 'does not show'}`)
    if (where) assert.ok(/data-run-meta>[^<]*\$7\.31 so far/.test(h), `${n}: under the circle, in the run's line`)
  }
  assert.equal(L.costSoFar({ cost_usd: 0.3 }), '$0.30 so far')
  for (const j of [null, {}, { cost_usd: 'x' }, { cost_usd: -1 }, { cost_usd: NaN }]) assert.equal(L.costSoFar(j), '')
})
// deck-big-slide: the slide column is a section of its own (class stagecol); its toolbar ends where the thin About this deck line starts
// one-booth: the left column is the slide rail only; the Booth's agent block is right under its head, as Brief's (package 42: no view
// switch between them; booth-agent: shown only while an agent works)
const leftCol = (h: string) => /<main class="review[^"]*">([\s\S]*?)<section class="stagecol"/.exec(h)?.[1] ?? ''
const reviewAgent = (h: string) => /<aside class="side booth" id="booth"[^>]*><div class="booth-hd">[\s\S]*?<\/svg><\/button><\/div>(<div class="side-agent"[^>]*>[\s\S]*?<\/div>)<section class="bbody"/.exec(h)?.[1] ?? ''
const head = (h: string) => /<section class="stagecol"[^>]*><div class="u-row rhead">([\s\S]*?)<\/div><div class="about" data-about>/.exec(h)?.[1].replace(/<div class="rtools"[\s\S]*$/, '') ?? ''
// present-hero (package 46), package 59: the Export card sits in the Downloads fold, the last thing in Review's slide column (Present
// is no longer a screen); the Booth follows it
const exportCard = (h: string) => /<div class="pfold-body" id="pfold-files" role="region" aria-label="Downloads" hidden><div class="frost u-pad">(<div class="u-row"><span class="u-strong">Export[\s\S]*?)<\/div><\/div><\/div><\/div><\/section><aside class="side booth"/.exec(h)?.[1] ?? ''
// package 59: Full screen's controls bar, from the progress to the notes (what Present's Next column held)
const middle = (h: string) => /<div class="controls">([\s\S]*?)<div class="card u-pad"><div class="eyebrow u-mb">Notes for this slide/.exec(h)?.[1] ?? ''
/** package 59: presenting is Full screen on Review. Review shows the first presented slide, then Full screen opens on it. */
const present = (n: string | Fx) => { const f = typeof n === 'string' ? fixture(n) : n, m = review(f); m.click({ slide: L.presented(f.deck)[0] }); m.click({ act: 'fullscreen' }); return m }
/** package 59: the Downloads fold Present held is on Review now. */
const downloads = (n: string | Fx) => { const m = review(n); m.click({ go: 'review' }); return m }
/** package 59: from any screen, Full screen on the deck's first presented slide (Review shows it, then Full screen opens on it). */
const fullFirst = (m: ReturnType<typeof mount>, f: Fx) => { m.click({ go: 'review' }); m.click({ slide: L.presented(f.deck)[0] }); m.click({ act: 'fullscreen' }) }

test('appendixOf: the named appendix slides, else the marked ones, else only a count; junk never throws', () => {
  const deck = { order: ['s1'], slides: { s1: {}, a1: { appendix: true }, a2: {}, a3: {} }, appendix_ids: ['a2', 'gone', 's1', 'a2', '__proto__', 'a3'], appendix_count: 9 }
  assert.deepEqual(plain(L.appendixOf(deck)), { ids: ['a2', 'a3'], count: 2, selectable: true })
  assert.deepEqual(plain(L.appendixOf({ ...deck, appendix_ids: undefined })), { ids: ['a1'], count: 1, selectable: true })
  assert.deepEqual(plain(L.appendixOf({ order: [], slides: {}, appendix_count: 5 })), { ids: [], count: 5, selectable: false })
  for (const junk of [undefined, null, 5, { slides: 'x' }, { slides: {}, appendix_ids: 'a', appendix_count: -2 }]) assert.equal(L.appendixOf(junk).count, 0)
  assert.deepEqual(plain(L.appendixOf(fixture('review-ready').deck).ids), ['a01', 'a02', 'a03', 'a04', 'a05'])
})

test('deckApproval: nothing before the run is done, open once it is, approved once run.approvals.deck is written', () => {
  for (const n of ['storyline', 'gate3', 'check', 'failed']) assert.equal(L.deckApproval(fixture(n)), null, n)
  assert.equal(L.deckApproval({ run: { state: 'done' }, deck: { order: [], slides: {} } }), null, 'no deck, nothing to approve')
  const ready = L.deckApproval(fixture('review-ready'))!
  assert.deepEqual(plain([ready.state, ready.agent, ready.activity, ready.word, ready.step_index, ready.step_total]), ['open', 'approval', 'human', 'Needs you', 7, 7])
  assert.deepEqual(plain([ready.to_supply, ready.verified, ready.total, ready.open, ready.clear]), [0, 9, 9, 0, true])
  const done = L.deckApproval(fixture('done'))!
  assert.deepEqual(plain([done.state, done.to_supply, done.verified, done.open, done.clear, done.step_index]), ['open', 2, 0, 9, false, null])
  const ok = L.deckApproval(fixture('export-ready'))!
  assert.deepEqual(plain([ok.state, ok.activity, ok.word, ok.by]), ['approved', 'complete', 'Approved', 'Sai'])
  for (const junk of [undefined, null, 'x', { run: 5, deck: [] }]) assert.equal(L.deckApproval(junk), null)
})

test('approveDeck records the approval like a gate: approvals.deck, a decision, the review stage done, the feed cleared', () => {
  const r = fixture('review-ready').run
  const before = JSON.stringify(r)
  const next = plain(L.approveDeck(r, 'Sai', at))
  assert.deepEqual(Object.keys(next).sort(), ['agent', 'approvals', 'decisions', 'stages'])
  assert.deepEqual(next.approvals.deck, { by: 'Sai', at, decision: 'approve' })
  assert.deepEqual(next.approvals.territories, r.approvals.territories, 'earlier approvals are kept')
  assert.deepEqual(next.decisions.at(-1), { gate: 'deck', kind: 'approve', by: 'Sai', at })
  assert.equal(next.decisions.length, r.decisions.length + 1)
  assert.equal(next.agent, null)
  assert.deepEqual(next.stages.map((s: Fx) => s.status), r.stages.map((s: Fx) => (s.id === 'review' ? 'done' : s.status)))
  assert.equal(JSON.stringify(r), before, 'the run passed in is not changed')
  assert.equal(L.approveDeck(fixture('export-ready').run, 'Sai', at), null, 'approved once')
  assert.equal(L.approveDeck(fixture('gate2').run, 'Sai', at), null, 'a gate is open')
  assert.equal(L.approveDeck(fixture('check').run, 'Sai', at), null, 'still building')
  assert.equal(L.approveDeck(null, 'Sai', at), null)
})

test('G3: an approval is of the build it saw; a later build opens the deck again as approved an earlier version', () => {
  const fx = fixture('review-ready')
  fx.deck.meta = { ...(fx.deck.meta || {}), built_at: '2026-12-10T23:00:00' }
  const nd = plain(L.approveDeck(fx.run, 'Sai', '2026-12-10T23:05:00.000Z', { built_at: '2026-12-10T23:00:00' }))
  assert.equal(nd.approvals.deck.built_at, '2026-12-10T23:00:00')
  const approved = { ...fx, run: { ...fx.run, ...nd } }
  assert.equal(L.deckApproval(approved)!.state, 'approved')
  const rebuilt = { ...approved, deck: { ...approved.deck, meta: { ...approved.deck.meta, built_at: '2026-12-11T00:20:00' } } }
  const ds = L.deckApproval(rebuilt) as Fx
  assert.equal(ds.state, 'open')
  assert.equal(ds.word, 'Approved an earlier version')
  assert.equal(ds.earlier.by, 'Sai')
  assert.equal(L.approveDeck(rebuilt.run, 'Sai', at), null, 'not over an approval without saying so')
  assert.ok(L.approveDeck(rebuilt.run, 'Sai', at, { again: true, built_at: '2026-12-11T00:20:00' }), 'approved again, this version')
  // an older approval with no built_at: a build after its time is a later version
  const old = { ...rebuilt, run: { ...rebuilt.run, approvals: { ...rebuilt.run.approvals, deck: { by: 'Sai', at: '2026-12-10T23:05:00.000Z', decision: 'approve' } } } }
  assert.equal(L.deckApproval(old)!.state, 'open')
  const html = readFileSync(new URL('templates/deck-maker/index.html', root), 'utf8')
  assert.ok(html.includes('not in them yet: Update the files, then approve it again'), 'approving with changes not in the files says so')
})

test('exportRows: absent is Not built yet, `true` is ready, an object or a string names its file; the animated deck reads the same', () => {
  const none = L.exportRows(undefined)
  assert.deepEqual(plain(none.map(r => [r.key, r.ready, r.note, r.action])), [
    ['web', false, 'Not built yet', 'Open'], ['pptx', false, 'Not built yet', 'Download'], ['anim', false, 'Not available yet', 'Get project'], ['pdf', false, 'Not built yet', 'Download']])
  const old = L.exportRows({ web: true, pptx: true, anim: true, pdf: true })
  assert.deepEqual(plain(old.map(r => [r.ready, r.file, r.note])), [[true, '', 'Ready to open'], [true, '', 'Notes kept, appendix hidden'], [true, '', 'Project ready'], [true, '', 'Presented slides only']])
  // the older file-name string: ready, by its last path part
  const str = L.exportRows({ web: 'out/index.html', pptx: 'better-with-ballymaloe.pptx', anim: { file: '/x/deck.hf.json' }, pdf: '  ' })
  assert.deepEqual(plain(str.map(r => [r.ready, r.file, r.note])), [[true, 'index.html', 'Ready to open'], [true, 'better-with-ballymaloe.pptx', 'better-with-ballymaloe.pptx'], [true, 'deck.hf.json', 'deck.hf.json'], [false, '', 'Not built yet']])
  const ex = L.exportRows(fixture('export-ready').exports)
  assert.deepEqual(plain(ex.map(r => [r.ready, r.file, r.note])), [[true, 'index.html', 'Ready to open'], [true, 'better-with-ballymaloe.pptx', 'better-with-ballymaloe.pptx'], [false, '', 'Not available yet'], [true, 'better-with-ballymaloe.pdf', 'better-with-ballymaloe.pdf']])
  assert.equal(L.exportRows({ pptx: { file: '/tmp/out/deck.pptx' } })[1].file, 'deck.pptx', 'only the file name, never a path')
  assert.equal(L.exportRows({ pptx: { file: 'x'.repeat(300) } })[1].file.length, 120)
  assert.equal(L.exportRows({ pptx: { file: '  ' } })[1].ready, false)
  assert.equal(L.exportRows({ pdf: 5, pptx: false, web: { url: 'u' } }).filter(r => r.ready).length, 0)
})

test('exportRows with hostPdf: the PDF is ready when the web deck is, because the host prints it (deck-cloud)', () => {
  const web = { web: { file: 'deck.html' }, pptx: { file: 'deck.pptx' } }
  assert.equal(L.exportRows(web)[3].ready, false, 'without the option the engine must write the pdf')
  const rows = L.exportRows(web, { hostPdf: true })
  assert.deepEqual(plain(rows.map(r => [r.key, r.ready])), [['web', true], ['pptx', true], ['anim', false], ['pdf', true]])
  assert.equal(rows[3].note, 'Printed from the web deck')
  assert.equal(L.exportRows({}, { hostPdf: true })[3].ready, false, 'no web deck, no PDF')
  assert.equal(L.exportRows({ web: { file: 'deck.html' }, pdf: { file: 'a.pdf' } }, { hostPdf: true })[3].file, 'a.pdf', 'a pdf the engine wrote still names itself')
})

test('reportLine: errors from the checker, every number traced only at 0 errors, then placeholders', () => {
  assert.equal(L.reportLine(fixture('export-ready')).line, '0 errors, every number traced, placeholders none')
  assert.equal(L.reportLine(fixture('done')).line, '0 errors, every number traced, placeholders 2 to supply')
  assert.equal(L.reportLine({ validation: { errors: 1, to_supply: 0 } }).line, '1 error to fix, see Checks on Review, placeholders none')
  assert.equal(L.reportLine({ validation: { errors: 3 } }).errors, 3)
  assert.deepEqual(plain(L.reportLine({})), { known: false, errors: null, line: 'No check report yet, placeholders none' })
  assert.equal(L.reportLine({ validation: { errors: '0' } }).known, false)
})

test('Review, ready: the Approval circle and Approve the deck in the head, its line in the Booth, the slide’s checks under it and Checked so far in the Booth', () => {
  const h = review('review-ready').app.innerHTML
  const hd = head(h)
  assert.match(hd, /<span class="dstat" data-deck="open"><span data-activity="human" class="nk-ag cir s32" data-nk-agent="approval" data-nk-state="needs" data-nk-size="32"[^>]*role="img" aria-label="Approval agent"/)
  assert.ok(hd.includes('<span class="dword">Needs you</span>'), 'the state is a word, not colour alone')
  assert.ok(hd.includes('<button class="btn go tall" id="approve-deck" data-approve="deck">Approve the deck</button>'))
  assert.ok(hd.indexOf('data-act="appendix"') < hd.indexOf('data-act="why"') && hd.indexOf('data-act="why"') < hd.indexOf('Approve the deck'))
  assert.equal(h.includes('data-still-open'), false, 'nothing is open, so the thin line says nothing is')
  const m = review('review-ready'); m.click({ act: 'about' })   // deck-big-slide: the note sits in About this deck
  assert.ok(m.app.innerHTML.includes('id="about-deck"'), 'About this deck is open')
  assert.equal(m.app.innerHTML.includes('data-approve-note'), false, 'nothing is open, so nothing to say')
  const lc = leftCol(h)
  assert.ok(lc.startsWith('<nav class="frost rail" aria-label="Slides">') && lc.endsWith('</nav>'), 'the left column is the slide rail, nothing else')
  assert.equal(lc.includes('Checked so far') || lc.includes('data-deck='), false)
  // booth-agent: the deck waits for your sign-off and no agent is at work, so the Booth's agent block is hidden (Brief's pattern): no
  // static Approval agent card. The Approval agent asks in the head (above); what waits is the Booth's Needs you, with its count.
  assert.equal(reviewAgent(h), SIDE_IDLE)
  assert.equal(/Asks for sign-off|data-status=/.test(rightAside(h)), false, 'no agent card in the Booth')
  assert.ok(boothBody(h).includes('<span class="bst-chip ok">Built</span>'), 'built, as the bar says it (package 42)')
  // package 42: the slide's own checks are a thin line under the big slide; what the run checked stays the Booth's fold
  const ck = review('review-ready'); ck.click({ act: 'checks' })
  const sc = /<div class="notes sstrip open" data-strip="checks">([\s\S]*?)<\/div><\/div><\/div>/.exec(ck.app.innerHTML)?.[1] ?? ''
  assert.ok(sc.includes('data-slide-checks') && sc.includes('data-sel="check:'), 'the slide’s checks open under it, each opening in the Booth')
  const cb = boothBody(ck.app.innerHTML), so = cb.indexOf('Checked so far')
  assert.ok(so > 0 && !cb.includes('data-slide-checks'), 'Checked so far is in the Booth, the slide’s checks are not')
  assert.equal((cb.slice(so, cb.indexOf('</details>', so)).match(/class="tick ok"/g) || []).length, 3)
  // every fact supplied: the supply card answered, 0 to supply, every confirm item verified
  const ny = review('review-ready'), nh = needsYou(ny)
  assert.ok(nh.includes('<details class="bfold" data-supply-fold><summary>To supply<small>0 to supply</small></summary>') && nh.includes('Supplied by you'), 'nothing to supply: the fold stays shut')
  assert.ok(nh.includes('9 of 9 verified') && !nh.includes('data-verify='))
  assert.ok(!boothBody(nh).includes('class="bneeds"'), 'nothing waits: no Needs you block')
  assert.ok(h.includes('Nothing needs you'))
})

test('Review, done with facts open: Approve the deck is offered and says what stays open', () => {
  const m = review('done'), shut = m.app.innerHTML
  assert.ok(head(shut).includes('id="approve-deck"'))
  // deck-big-slide: shut, the thin line says what is open; About this deck says the whole sentence
  // package 42: the count the Booth's Needs you and the bar say (nine lines to confirm; the slides to supply are among them), not a second one
  assert.match(shut, /<span class="pill warn" data-still-open>9 need you<\/span>/, 'the counts alone, as the bar says them')
  assert.ok(boothBody(shut).includes('<div class="bneeds-h">Needs you · 9</div>') && shut.includes('9 need you'))
  m.click({ act: 'about' })
  const h = m.app.innerHTML
  assert.match(h, /<p class="note u-mb" data-approve-note[^>]*>Still open: 9 need you\. You can approve the deck now; what is open stays marked on its slide\.<\/p>/)
  assert.equal(reviewAgent(h), SIDE_IDLE, 'the review agent finished; no agent is shown at work and no step is claimed')
  assert.ok(boothBody(h).includes('data-approve="deck">Approve the deck</button><p class="bwhy" data-booth-why>You can approve now: what is still open stays marked on its slide.</p>'), 'the Booth says the deck waits for you')
})

test('Approve the deck writes the approval and the decision under run only, and the deck then reads Approved', () => {
  const f = fixture('review-ready'), m = review(f)
  m.click({ approve: 'deck' })
  assert.equal(m.writes.length, 1)
  const w = m.writes[0]
  assert.deepEqual(Object.keys(w.obj), ['run'])
  assert.equal(w.action, 'approve deck')
  const r = (w.obj as Write).run
  assert.deepEqual(plain(r.approvals.deck), { by: 'You', at: r.approvals.deck.at, decision: 'approve' })
  assert.deepEqual(plain(r.decisions.at(-1)), { gate: 'deck', kind: 'approve', by: 'You', at: r.approvals.deck.at })
  assert.match(m.toastEl.textContent, /Deck approved/)
  const after = merge(f, w.obj) as Fx
  assert.equal(after.run.agent, undefined, 'the feed is cleared, as at a gate')
  const a = review(after)
  const h = a.app.innerHTML
  assert.match(head(h), /<span class="dstat" data-deck="approved"><span data-activity="complete" class="nk-ag cir s32" data-nk-agent="approval" data-nk-state="done"[^>]*aria-label="Approval agent"[\s\S]*<span class="dword ok">Approved<\/span><\/span>$/)
  assert.equal(h.includes('id="approve-deck"'), false, 'approved once, no button')
  assert.equal(reviewAgent(h), SIDE_IDLE, 'approved: no agent at work')
  assert.ok(boothBody(h).includes('data-booth-why>Approved by You. Its files are in Downloads, under the slide.</p>'), 'who approved, in the Booth')
  assert.ok(/<details class="bfold" data-history><summary>History<small>\d+<\/small><\/summary>[\s\S]*You approved the deck/.test(boothBody(h)), 'the approval is in the Booth’s History')
  a.click({ approve: 'deck' })
  assert.equal(a.writes.length, 0, 'a second approval writes nothing')
  assert.deepEqual(L.deckApproval(after)?.state, 'approved')
})

test('Review: the appendix opens in the rail, its slides are selectable, and closing it goes back to the pitch', () => {
  const m = review('review-ready')
  let h = m.app.innerHTML
  assert.ok(h.includes('<button class="appx" data-appendix="show" aria-expanded="false" aria-label="Show the 5 appendix slides">+ 5 appendix</button>'))
  assert.equal(h.includes('data-slide="a01"'), false)
  m.click({ appendix: 'show' })
  h = m.app.innerHTML
  assert.ok(h.includes('data-appendix="hide" aria-expanded="true"'))
  assert.equal((h.match(/data-slide="a0\d"/g) || []).length, 5)
  assert.ok(h.includes('<div class="eyebrow rail-div">Appendix</div>') && h.includes('<span class="n">A3</span>'))
  assert.ok(h.includes('<span class="n">A3</span><span class="t">Tone and world</span></span>'), 'an appendix slide goes by its title, not the shared section')
  m.click({ slide: 'a03' })
  h = m.app.innerHTML
  assert.ok(h.includes('data-slide="a03" aria-current="true"'))
  assert.ok(head(h).startsWith('<span class="mono u-small">Appendix 03</span>'))
  assert.equal(head(h).includes('Move to appendix'), false, 'an appendix slide is not moved to the appendix')
  // package 51: the sketch's foot says the section and the number, as the engine's foot does (the appendix numbers its slides A1, A2…)
  assert.ok(h.includes('<h2>Tone and world</h2>'))
  assert.match(h, /<div class="foot"><span data-foot-band>[^<]+ · A3<\/span><\/div><\/div>/)
  assert.ok(head(h).includes('Approve the deck'), 'the deck can be approved from any slide')
  m.click({ appendix: 'hide' })
  h = m.app.innerHTML
  assert.equal(h.includes('data-slide="a01"'), false)
  assert.ok(h.includes('data-slide="s04" aria-current="true"'), 'back to the pitch')
  assert.equal(m.writes.length, 0, 'opening the appendix is view state only')
})

test('Review with only an appendix count keeps the count as text, and an unfinished run shows no approval', () => {
  const sample = parseYaml(readFileSync(new URL('templates/deck-maker/example/data.yaml', root), 'utf8')) as Fx
  const m = mount(sample)
  m.click({ go: 'review' })
  const h = m.app.innerHTML
  assert.ok(h.includes('<span class="mono eyebrow u-plain">+ ' + (sample.deck.appendix_count ?? 0) + ' appendix</span>'))
  assert.equal(h.includes('data-appendix='), false)
  assert.equal(h.includes('class="lcol"') || h.includes('approve-deck') || h.includes('class="dstat"'), false)
})

test('Downloads on Review, exported: Approved in the Export head, the file rows, the report line; the confirm list and the deck\'s state in the Booth', () => {
  const h = downloads('export-ready').app.innerHTML
  const ex = exportCard(h)
  // package 59: the deck's state in words; the head's sphere is the page's one Approval agent (no second one in Downloads)
  assert.match(ex, /^<div class="u-row"><span[^>]*>Export<\/span><div class="spacer"><\/div><span class="dstat" data-deck="approved"><span class="dword ok">Approved<\/span><\/span><\/div>/)
  assert.equal(ex.includes('class="chip') || ex.includes('data-nk-agent'), false)
  // G4 UAT: each row names the file it saves (<Client>-<Project>), never the engine's own name
  assert.ok(ex.includes('<div class="note u-small">Ready to open</div></div><button class="btn sm u-strong" data-export="web" aria-label="Open Ballymaloe-Relish-Better-With-Ballymaloe.html">Open</button>'))
  assert.ok(ex.includes('>Ballymaloe-Relish-Better-With-Ballymaloe.pptx</div></div><button class="btn sm u-strong" data-export="pptx" aria-label="Download Ballymaloe-Relish-Better-With-Ballymaloe.pptx">Download</button>'))
  assert.equal(ex.includes('better-with-ballymaloe.pptx'), false)
  assert.ok(ex.includes('>Not available yet</div></div><button class="btn sm u-strong" data-export="anim" disabled>Get project</button>'), 'the engine does not build it yet: never Not built yet on a built deck (Review D, item 8)')
  assert.ok(ex.includes('data-export="pdf" aria-label="Download Ballymaloe-Relish-Better-With-Ballymaloe.pdf"'))
  assert.ok(ex.includes('<p class="note rep" data-report><span class="mono eyebrow">Report</span>0 errors, every number traced, placeholders none</p>'))
  assert.ok(ex.includes('9 of 9 to confirm verified · 1 supplied by you · 10 counted as sourced'))
  assert.equal(ex.includes('data-approve-hint') || ex.includes('class="callout"'), false)
  // package 59: what Present's Before you present fold held is the Booth's on the same page: the deck's state with who approved it,
  // Checked so far and the confirm list (To verify), each once
  const b = boothBody(h)
  assert.ok(b.includes('data-booth-why>Approved by Sai. Its files are in Downloads, under the slide.</p>'), 'the deck\'s state and who approved it')
  assert.ok(b.includes('data-checked') && b.includes('Checked so far'))
  assert.ok(b.includes('data-confirm-fold') && b.includes('9 of 9 verified') && b.includes('data-confirm-list'), 'the confirm list kept')
  assert.equal((h.match(/id="confirm"/g) || []).length, 1, 'one confirm list on the page')
  assert.equal(h.includes('data-pfold="before"'), false, 'no second copy of the Booth under the slide')
  // the appendix line Present's Next column held is Full screen's, after its controls
  assert.ok(middle(present('export-ready').app.innerHTML).includes('5 backup slides are hidden'))
})

test('Downloads on Review: with no files every row is Not built yet, and an unapproved deck offers Approve the deck there', () => {
  const none = exportCard(downloads('export-none').app.innerHTML)
  assert.equal((none.match(/>Not built yet: build the deck first</g) || []).length, 3, 'each says why, in words')
  assert.equal((none.match(/>Not available yet</g) || []).length, 1, 'the animated deck: not available yet')
  assert.equal(none.includes('data-deck="approved"') || !none.includes('>Checked<'), true, 'no Checked badge beside Not built yet')
  assert.equal((none.match(/data-export="\w+" disabled/g) || []).length, 4)
  assert.ok(none.includes('data-deck="approved"'))
  const m = downloads('review-ready'), ex = exportCard(m.app.innerHTML)
  assert.match(ex, /<span class="dstat" data-deck="open"><span class="dword">Needs you<\/span><\/span>/)
  assert.equal((m.app.innerHTML.match(/data-nk-agent="approval"/g) || []).length, 1, 'one Approval agent on the page: the head\'s')
  assert.ok(ex.includes('The deck is not approved yet.') && ex.includes('<button class="btn tall" data-approve="deck">Approve the deck</button>'))
  assert.ok(m.app.innerHTML.includes('id="approve-deck" data-approve="deck"'), 'the same action as the head\'s Approve the deck')
  m.click({ approve: 'deck' })
  assert.equal(m.writes.length, 1)
  assert.ok((m.writes[0].obj as Write).run.approvals.deck, 'it approves the deck')
})

// ── present-hero (package 46), package 59: Full screen on Review is the slide alone; what Present carried with it stays in its markup ──
test('present-hero: Full screen is one column, the slide first and nothing beside it; controls with Next, the appendix in one line, notes; Downloads stay on Review, shut', () => {
  const h = present('export-ready').app.innerHTML
  const main = /<main class="present full"[^>]*>[\s\S]*<\/main>/.exec(h)![0]
  assert.equal(h.startsWith('<main class="present full"'), true, 'nothing else is drawn: no bar, no rail, no Booth')
  assert.equal(main.includes('<aside'), false, 'no side column takes the slide\'s width')
  assert.match(main, /^<main class="present full" aria-label="Full screen\. Arrow keys or Space move, Esc leaves\."><section class="pstage" data-pstage><div class="pslide/, 'the slide comes first')
  const at = (needle: string) => { const i = main.indexOf(needle); assert.ok(i > -1, needle); return i }
  const order = ['<div class="pslide', '<div class="controls">', 'data-next>', 'data-act="fullexit"', 'data-appendix-line>', 'Notes for this slide']
  order.reduce((prev, n) => { const i = at(n); assert.ok(i > prev, `${n} comes after what is before it`); return i }, -1)
  assert.equal(main.includes('data-pfold') || main.includes('>Export<'), false, 'the downloads are Review\'s, not the full-screen slide\'s')
  // the Next strip sits inside the controls bar, after the progress, before the way out
  const controls = /<div class="controls">([\s\S]*?)<\/div><p class="note pappx"/.exec(main)![1]
  assert.match(controls, /<div class="prog"><span style="width:\d+%"><\/span><\/div><div class="pnext" data-next><span class="eyebrow">Next<\/span><span class="k">[^<]+<\/span><span class="t">[^<]+<\/span><\/div><button type="button" class="btn sm pfull" data-act="fullexit"[^>]*>Leave full screen<\/button>$/)
  assert.match(main, /<p class="note pappx" data-appendix-line><span class="mono eyebrow">Appendix<\/span>5 backup slides are hidden\. They keep their sources\.<\/p>/)
  // on Review the Downloads fold is shut: its button says so and its body is hidden; its line says the gist
  const rv = downloads('export-ready').app.innerHTML
  assert.match(rv, /data-pfold="files" aria-expanded="false" aria-controls="pfold-files">[\s\S]*?<span>Downloads<\/span><span class="pfold-sum">3 of 4 ready<\/span><\/button><div class="pfold-body" id="pfold-files" role="region" aria-label="Downloads" hidden><div class="frost u-pad">/)
  assert.ok(rv.indexOf('data-pfold="files"') > rv.indexOf('<section class="stagecol"') && rv.indexOf('data-pfold="files"') < rv.indexOf('<aside class="side booth"'), 'under the slide, in its column')
  // the last slide says so in the strip; a deck with no backup slides has no appendix line
  const m = present('export-ready')
  for (let i = 0; i < 20; i++) m.click({ pres: '1' })
  assert.match(m.app.innerHTML, /<div class="pnext" data-next><span class="eyebrow">Next<\/span><span class="t">That is the last presented slide\.<\/span><\/div>/)
  const f = fixture('export-ready'); f.deck.appendix_ids = []; f.deck.appendix_count = 0
  for (const id of Object.keys(f.deck.slides)) delete f.deck.slides[id].appendix
  assert.equal(L.appendixOf(f.deck).count, 0)
  assert.equal(present(f).app.innerHTML.includes('data-appendix-line'), false)
})

test('present-hero: the Downloads fold opens and shuts on its button, keeps its state through a slide step, and keeps the keyboard', () => {
  const m = downloads('export-ready'), ids = L.presented(fixture('export-ready').deck)
  m.click({ act: 'pfold', pfold: 'files' })
  let h = m.app.innerHTML
  assert.ok(h.includes('data-pfold="files" aria-expanded="true"') && h.includes('aria-label="Downloads">') && !h.includes('aria-label="Downloads" hidden'))
  m.click({ slide: ids[1] })
  h = m.app.innerHTML
  assert.ok(h.includes('data-pfold="files" aria-expanded="true"'), 'still open on the next slide')
  m.click({ act: 'pfold', pfold: 'before' })
  assert.equal(m.app.innerHTML.includes('data-pfold="before"'), false, 'Before you present is the Booth\'s now: no fold opens for it')
  assert.ok(m.app.innerHTML.includes('data-pfold="files" aria-expanded="true"'))
  m.click({ act: 'pfold', pfold: 'files' })
  assert.ok(m.app.innerHTML.includes('aria-label="Downloads" hidden'))
  m.click({ act: 'pfold', pfold: '__proto__' })
  assert.ok(m.app.innerHTML.includes('aria-label="Downloads" hidden'), 'an unknown fold changes nothing')
  assert.match(html, /if \(ac === 'pfold' && pf != null\) return '\[data-pfold="' \+ cssEsc\(pf\) \+ '"\]'/)
})

test('present-hero: in Full screen → ← Space Shift+Space Page Down and Page Up step through the presented slides, kept to the ends; not while a person writes', () => {
  const m = present('export-ready'), n = L.presented(fixture('export-ready').deck).length
  const at = () => Number(/<span class="mono">(\d+) \/ \d+<\/span>/.exec(m.app.innerHTML)![1])
  assert.equal(at(), 1)
  m.key('ArrowRight'); assert.equal(at(), 2)
  m.key(' '); assert.equal(at(), 3)
  m.key('PageDown'); assert.equal(at(), 4)
  m.key(' ', {}, { shiftKey: true }); assert.equal(at(), 3)
  m.key('PageUp'); assert.equal(at(), 2)
  m.key('ArrowLeft'); m.key('ArrowLeft'); m.key('ArrowLeft'); assert.equal(at(), 1)
  m.key('ArrowRight'); assert.equal(at(), 2, 'presses before the first slide never pile up')
  for (let i = 0; i < n + 5; i++) m.key('ArrowRight')
  assert.equal(at(), n)
  m.key('ArrowLeft'); assert.equal(at(), n - 1, 'nor past the last')
  m.click({ pres: '1' }); m.click({ pres: '1' }); m.click({ pres: '-1' }); assert.equal(at(), n - 1, 'the arrow buttons keep to the ends too')
  m.key(' ', { tagName: 'BUTTON' }); assert.equal(at(), n, 'only the slide shows, so Space always moves')
  m.key('ArrowLeft', { tagName: 'INPUT' }); m.key('ArrowLeft', { tagName: 'TEXTAREA' }); m.key('ArrowLeft', { isContentEditable: true })
  assert.equal(at(), n, 'not while a person writes')
  m.key('ArrowLeft', {}, { metaKey: true }); assert.equal(at(), n, 'a shortcut is the browser\'s')
  // outside Full screen Space and Page Down are the page's own: Review's slide stays where it is
  const r = review('export-ready'), slideNo = () => /<span class="mono u-small">Slide (\d+)<\/span>/.exec(r.app.innerHTML)![1]
  const was = slideNo()
  r.key(' '); r.key('PageDown')
  assert.equal(slideNo(), was)
  assert.equal(r.app.innerHTML.includes('class="present'), false)
})

test('present-hero: Full screen on Review shows only the slide (the browser\'s full screen when allowed, else the window), opens on Review\'s slide, arrows move it, Esc comes back to Review as it was', async () => {
  // the shell's frame does not allow full screen: the slide fills the window and says how to leave
  const ids = L.presented(fixture('export-ready').deck)
  const m = review('export-ready')
  m.click({ slide: ids[3] })
  const before = m.app.innerHTML
  assert.match(before, /<button type="button" class="btn sm go pfull" data-act="fullscreen" aria-label="Full screen: only the slide\. Arrow keys or Space move, Esc leaves\.">Full screen<\/button>/, 'Full screen sits on Review\'s slide toolbar')
  m.click({ act: 'fullscreen' })
  assert.match(m.app.innerHTML, /^<main class="present full" aria-label="Full screen\. Arrow keys or Space move, Esc leaves\."><section class="pstage"/)
  assert.match(m.app.innerHTML, /<span class="mono">4 \/ /, 'it opens on the slide Review shows')
  assert.match(m.toastEl.textContent, /fills the window\. Press Esc to leave/)
  m.key(' ', { tagName: 'BUTTON' }); assert.match(m.app.innerHTML, /<span class="mono">5 \/ /, 'in Full screen Space always moves')
  m.key('ArrowLeft'); m.key('ArrowLeft'); assert.match(m.app.innerHTML, /<span class="mono">3 \/ /)
  m.key('Escape')
  const sameIds = (h: string) => h.replace(/nkg\d+/g, 'nkg')   // a sphere's gradient id counts up with each drawing
  assert.equal(sameIds(m.app.innerHTML), sameIds(before), 'Esc comes back to Review exactly as it was: the same slide, the Booth\'s pick, the same page')
  m.key('Escape'); assert.ok(m.app.innerHTML.includes('<main class="review'), 'Esc outside Full screen never presents')
  // allowed: the browser's full screen on the whole page; the browser leaving it (its own Esc) leaves Full screen
  const asked: string[] = []
  const root = { requestFullscreen: () => { asked.push('in'); return Promise.resolve() }, style: { setProperty() {} }, setAttribute() {}, getAttribute: () => null }
  const r = mount(fixture('export-ready'), undefined, {}, { root })
  ;(r.doc as Record<string, unknown>).fullscreenEnabled = true
  r.click({ go: 'review' })
  r.toastEl.textContent = ''
  r.click({ act: 'fullscreen' })
  await new Promise(res => setTimeout(res, 5))
  assert.deepEqual(asked, ['in'])
  assert.ok(r.app.innerHTML.includes('<main class="present full"'))
  assert.equal(r.toastEl.textContent, '', 'the browser says how to leave its own full screen')
  ;(r.doc as Record<string, unknown>).fullscreenElement = root
  r.docFire('fullscreenchange'); assert.ok(r.app.innerHTML.includes('<main class="present full"'), 'going in changes nothing')
  ;(r.doc as Record<string, unknown>).fullscreenElement = null
  r.docFire('fullscreenchange'); assert.ok(r.app.innerHTML.includes('<main class="review') && !r.app.innerHTML.includes('class="present'))
  // refused by the browser: the window instead
  const no = mount(fixture('export-ready'), undefined, {}, { root: { ...root, requestFullscreen: () => Promise.reject(new Error('denied')) } })
  ;(no.doc as Record<string, unknown>).fullscreenEnabled = true
  no.click({ go: 'review' }); no.click({ act: 'fullscreen' })
  await new Promise(res => setTimeout(res, 5))
  assert.ok(no.app.innerHTML.includes('<main class="present full"') && /Press Esc to leave/.test(no.toastEl.textContent))
  // leaving Review leaves Full screen; coming back is Review, not the full-screen slide
  no.click({ go: 'start' })
  assert.ok(no.app.innerHTML.includes('<main class="start simple"') && !no.app.innerHTML.includes('class="present'))
  no.click({ go: 'review' })
  assert.ok(no.app.innerHTML.includes('<main class="review') && !no.app.innerHTML.includes('class="present'))
  // an older control or OS message that named Present still presents: Full screen on Review
  no.click({ go: 'present' })
  assert.ok(no.app.innerHTML.includes('<main class="present full"'))
  no.click({ act: 'fullexit' })
  assert.ok(no.app.innerHTML.includes('<main class="review'))
})

test('present-hero: the slide takes the page\'s width at its shape, capped by the window\'s height; its words scale with it; Full screen hides all but the slide', () => {
  // the last rule for a selector: the one that wins
  const rule = (sel: string) => [...css.matchAll(new RegExp(`(?:^|[\\n}])${sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\{([^}]*)\\}`, 'g'))].pop()?.[1] ?? ''
  const pres = rule('.present')
  assert.ok(pres, '.present has its rule')
  assert.doesNotMatch(pres, /grid-template-columns|max-width/, 'no columns beside the slide and no cap on the page')
  assert.match(css, /\.pstage\{--ar:1\.7778;--stage-w:min\(100%,max\(480px,calc\(\(100vh - var\(--barh\) - 168px\) \* var\(--ar\)\)\)\);/)
  assert.match(rule('.pstage>*'), /^width:var\(--stage-w\);max-width:100%;margin-left:auto;margin-right:auto$/)
  assert.match(rule('.pslide'), /aspect-ratio:var\(--ar\);container-type:inline-size;/)
  assert.match(rule('.pslide h2'), /font-size:clamp\(20px,calc\(7\.4cqw \* var\(--fit,1\)\),150px\)/)
  assert.match(rule('.pslide li'), /font-size:clamp\(11px,calc\(2\.4cqw \* var\(--fit,1\)\),46px\)/, 'a long slide steps its words down together (fitPresentText)')
  assert.match(html, /if \(full\) fitPresentText\(\);/)
  assert.ok(css.lastIndexOf('.pslide li{') > css.indexOf('.pslide li{'), 'the scaled words come after the older fixed ones, so they win')
  assert.match(rule('.present.full'), /position:fixed;inset:0;/)
  assert.match(rule('.present.full .pstage'), /--stage-w:min\(100vw,calc\(100vh \* var\(--ar\)\)\)/)
  assert.equal(rule('.present.full .pstage>:not(.pslide):not(.rstage)'), 'display:none', 'Full screen keeps the slide, sketched or the engine\'s render (package 51)')
  assert.equal(rule('.present.full .pslide,.present.full .rstage'), 'border:0;border-radius:0;box-shadow:none')
  for (const sel of ['.circ', '.pfull', '.pfold-t']) assert.match(rule(sel), /(?:min-height|height):44px/, sel)
  assert.equal(/\.mini\{/.test(css), false, 'the Next column\'s thumbnail is gone')
})

test('Present: a deck whose files the engine no longer holds says Build deck on Start, never a dead end (UAT 2026-11-26)', async () => {
  const gone = { ok: false, status: 404, error: { type: 'no_file', message: 'the deck engine holds no deck.pptx for this document yet' } }
  const p = proxy(gone)
  const m = mount(fixture('export-ready'), undefined, {}, { apiProxy: p.apiProxy, exportDoc: () => Promise.resolve({ ok: true }) })
  m.click({ export: 'pptx' })
  await new Promise(r => setTimeout(r, 20))
  assert.match(m.toastEl.textContent, /Export failed/)
  assert.match(m.toastEl.textContent, /Build deck on Start/)
  assert.match(m.toastEl.textContent, /the finished steps are kept, so only the files are made again/)
})

test('Present: an export click fetches the file from the engine, the web deck and the PDF go to the host export; a run not yet done keeps the old Checked chip', async () => {
  const deckHtml = '<!doctype html><html><body><section class="slide">Fernley</section></body></html>'
  const file = { ok: true, status: 200, data: { api: 'napkin.middleware/1', task: 'fetch_deck_file', job: { id: 'j', state: 'done' }, change: null,
    result: { name: 'deck.html', media_type: 'text/html', data_b64: Buffer.from(deckHtml).toString('base64') } } }
  const p = proxy(file)
  const sent: { kind: string; name: string; html: string }[] = []
  const m = mount(fixture('export-ready'), undefined, {}, { apiProxy: p.apiProxy, exportDoc: (kind, name, html) => { sent.push({ kind, name, html }); return Promise.resolve({ ok: true }) } })
  m.click({ export: 'pdf' })
  await new Promise(r => setTimeout(r, 20))
  // G3: the fixture lists the engine's PDF, so it is asked for first; what came back is not a PDF, so the web deck is printed instead
  assert.deepEqual(plain(p.calls), [{ kind: 'middleware', task: 'fetch_deck_file', input: { name: 'deck.pdf' } }, { kind: 'middleware', task: 'fetch_deck_file', input: { name: 'deck.html' } }])
  assert.equal(sent.length, 1)
  assert.equal(sent[0].kind, 'pdf')
  assert.equal(sent[0].html, deckHtml)
  assert.match(sent[0].name, /^[\w.-]+$/)
  m.click({ export: 'web' })
  await new Promise(r => setTimeout(r, 20))
  assert.equal(sent[1].kind, 'html')
  // the OS bar's Export is claimed once a deck is built, and prints the deck
  let prevented = false
  m.fire('clan:export', { detail: { kind: 'pdf' }, preventDefault: () => { prevented = true } })
  await new Promise(r => setTimeout(r, 20))
  assert.equal(prevented, true)
  assert.equal(sent[2].kind, 'pdf')
  // nothing built: the shell keeps its own export
  const empty = mount(runData(), undefined, {}, { apiProxy: p.apiProxy, exportDoc: () => Promise.resolve({ ok: true }) })
  let kept = true
  empty.fire('clan:export', { detail: { kind: 'pdf' }, preventDefault: () => { kept = false } })
  assert.equal(kept, true)
  assert.equal(m.writes.length, 0)
  const old = downloads({ ...runData(), run: { state: 'building', stages: [], gate: null, approvals: {} }, exports: { web: true, pptx: true, pdf: true } })
  const ex = exportCard(old.app.innerHTML)
  assert.ok(ex.includes('<span class="chip ok">Checked</span>') && !ex.includes('class="dstat"'))
  assert.equal((ex.match(/data-export="\w+"(?! disabled)/g) || []).length, 3, 'the older `true` shape still opens')
  assert.ok(ex.includes('>Notes kept, appendix hidden<'))
})

test('Review and Present escape what the run wrote, and show no percentage and no time', () => {
  const f = fixture('export-ready')
  f.exports.pptx.file = hostile + '.pptx'
  f.run.approvals.deck.by = hostile
  f.run.checks[0].text = hostile
  f.deck.slides[L.presented(f.deck)[0]].notes = hostile   // package 59: Full screen carries the slide and its notes, not the files
  for (const h of [review(f).app.innerHTML, downloads(f).app.innerHTML, present(f).app.innerHTML]) {
    assert.equal(h.includes('<img'), false)
    assert.ok(h.includes('&lt;img'))
  }
  for (const n of ['done', 'review-ready', 'export-ready', 'export-none']) {
    for (const h of [review(n).app.innerHTML, downloads(n).app.innerHTML, present(n).app.innerHTML]) {
      assert.equal(/\d\s?%/.test(h.replace(/width:\d+%/g, '')), false, n)
      assert.equal(/\d+\s?(min|sec|hours?)\b/i.test(h), false, n)
    }
  }
})

test('Approve the deck is a 44px target, and the new styles use tokens', () => {
  assert.match(css, /\.btn\.tall\{height:44px;/)
  assert.match(css, /\.dword\{[^}]*color:var\(--warn-fg\)\}/)
  assert.match(css, /\.dword\.ok\{color:var\(--ok-fg\)\}/)
  assert.match(css, /\.rail,\.side\{position:static;max-height:none\}/)
})

// ── the final review's fixes ───────────────────────────────────────────────────────────────────────
test('approveGate copies each stage whole, so what the runner wrote (items) survives Pick and Approve', () => {
  const r = fixture('gate2').run
  r.stages[0].items = [{ text: 'Brief · read', status: 'done' }]
  r.stages[1].note = 'kept'
  const before = JSON.stringify(r)
  const next = plain(L.approveGate(r, 'territories', 'Sai', at, { picked: r.gate.territories[1].id }))
  assert.deepEqual(next.stages[0].items, r.stages[0].items)
  assert.equal(next.stages[1].note, 'kept')
  assert.deepEqual(next.stages.map((s: Fx) => Object.keys(s)), r.stages.map((s: Fx) => Object.keys(s)))
  assert.deepEqual(next.stages.map((s: Fx) => s.status), r.stages.map((s: Fx) => (s.id === 'territories' ? 'done' : s.id === 'idea' ? 'now' : s.status)))
  assert.equal(JSON.stringify(r), before, 'the run passed in is not changed')
  // the page writes the same: Pick this territory keeps the items
  const m = mount({ ...fixture('gate2'), run: JSON.parse(before) })
  m.click({}, 'approve')
  assert.deepEqual(plain((m.writes[0].obj as Write).run.stages[0].items), r.stages[0].items)
})

test('Build at a gate: Checked so far shows the gate\'s own checks, else run.checks', () => {
  const runLevel = [{ ok: true, text: 'Run-level check' }]
  const noGateChecks = gateRun() as Fx
  delete noGateChecks.gate.checks
  noGateChecks.checks = runLevel
  const h = mount(buildData(noGateChecks)).app.innerHTML
  assert.ok(h.includes('Checked so far') && h.includes('Run-level check'))
  const both = gateRun() as Fx
  both.checks = runLevel
  const h2 = mount(buildData(both)).app.innerHTML
  assert.ok(h2.includes('Every number traces to a source') && !h2.includes('Run-level check'), 'the gate\'s own checks win')
  const none = gateRun() as Fx
  delete none.gate.checks
  assert.equal(mount(buildData(none)).app.innerHTML.includes('Checked so far'), false)
})

test('gate 1 with junk beats draws the good ones and never throws', () => {
  const r = gateRun() as Fx
  r.gate = { id: 'storyline', beats: [null] }
  assert.ok(mount(buildData(r)).app.innerHTML.includes('Approve the storyline'))
  r.gate = { id: 'storyline', n: 1, of: 3, beats: [null, 5, 'x', [], { n: '01', title: 'Kept', basis: 'constructor' }, { n: '02', title: 'Two', basis: 'research' }] }
  const h = mount(buildData(r)).app.innerHTML
  assert.equal((h.match(/<div class="beat">/g) || []).length, 2)
  assert.ok(h.includes('Kept</div>') && h.includes('<span class="pill ok">From brief</span>'), 'an unknown basis reads as the brief')
  assert.ok(h.includes('<span class="pill ok">From research</span>'))
  assert.equal(/class="pill undefined"|>undefined</.test(h), false)
})

test('the export rows take the older file-name string and the animated deck on Present', () => {
  const f = fixture('export-ready')
  f.exports = { web: 'index.html', pptx: 'out/deck.pptx', anim: { file: 'deck.hf.json' } }
  const ex = exportCard(downloads(f).app.innerHTML)
  assert.ok(ex.includes('>Ballymaloe-Relish-Better-With-Ballymaloe.pptx</div></div><button class="btn sm u-strong" data-export="pptx" aria-label="Download Ballymaloe-Relish-Better-With-Ballymaloe.pptx">Download</button>'))
  assert.ok(ex.includes('>deck.hf.json</div></div><button class="btn sm u-strong" data-export="anim" aria-label="Get project deck.hf.json">Get project</button>'))
  assert.ok(ex.includes('data-export="pdf" aria-label="Download Ballymaloe-Relish-Better-With-Ballymaloe.pdf">Download</button>'), 'the host prints the PDF from the web deck, so it is ready with it')
  assert.ok(ex.includes('>Printed from the web deck<'))
})

test('a territory, the appendix toggle, Approve the deck and the Needs you folds keep the keyboard after they re-render', () => {
  const focusOn = (m: ReturnType<typeof mount>, attrs: Record<string, string>, id = '') => {
    const asked: string[] = []
    let focused = 0
    m.doc.activeElement = { id, getAttribute: (k: string) => (k in attrs ? attrs[k] : null) }
    m.doc.querySelector = (sel: string) => { asked.push(sel); return { focus() { focused++ } } }
    return { asked, focused: () => focused }
  }
  const g = mount(fixture('gate2')), tid = fixture('gate2').run.gate.territories[2].id
  const t = focusOn(g, { 'data-territory': tid })
  g.click({ territory: tid })
  assert.deepEqual(t.asked, [`[data-territory="${tid}"]`])
  assert.equal(t.focused(), 1)
  const q = focusOn(g, { 'data-territory': 'a"b' })
  g.click({ territory: 'a"b' })
  assert.deepEqual(q.asked, ['[data-territory="a\\"b"]'], 'the id is escaped in the selector')
  const m = review('review-ready')
  const a = focusOn(m, { 'data-appendix': 'show' })
  m.click({ appendix: 'show' })
  assert.deepEqual(a.asked, ['[data-appendix]'], 'the toggle is found again though its value flips')
  assert.equal(a.focused(), 1)
  const d = focusOn(m, {}, 'approve-deck')
  m.click({ act: 'checks' })
  assert.deepEqual(d.asked, ['#approve-deck'])
  const strip = focusOn(m, { 'data-act': 'notes' })
  m.click({ act: 'notes' })
  assert.deepEqual(strip.asked, ['[data-act="notes"]'], 'the slide’s Notes line keeps the keyboard (package 65: the Evidence line is gone, Built from is the Booth’s)')
  // UAT G1 119: Enter on a Needs you group (Slides held back) and on its More fold keeps the keyboard on the toggle
  const held = focusOn(m, { 'data-need-fold': 'held' })
  m.click({ needFold: 'held' })
  assert.deepEqual(held.asked, ['[data-need-fold="held"]'])
  assert.equal(held.focused(), 1)
  const more = focusOn(m, { 'data-need-more': 'toggle' })
  m.click({ needMore: 'toggle' })
  assert.deepEqual(more.asked, ['[data-need-more]'])
  const other = focusOn(m, { 'data-something-else': 'x' })
  m.click({ act: 'about' })
  assert.deepEqual(other.asked, [], 'other controls are left as before')
})

test('the circle says the name only, or nothing, where the screen writes the rest beside it', () => {
  assert.match(L.circleSvg({ agent: 'approval', activity: 'human', aria: 'name' }), /data-nk-agent="approval"[^>]*role="img" aria-label="Approval agent">/)
  const hid = L.circleSvg({ agent: 'copy', activity: 'write', aria: 'hidden' })
  assert.match(hid, /data-nk-agent="copy"[^>]*aria-hidden="true">/)
  assert.equal(/role=|aria-label=/.test(hid), false)
  assert.match(L.circleSvg({ agent: 'copy', activity: 'write', aria: 'junk' }), /role="img" aria-label="Copy agent, Writing"/)
  // the Review head: the sphere names the Approval agent, the word beside it says Needs you; it is the only Approval sphere on the page
  const h = review('review-ready').app.innerHTML
  assert.match(h, /<span class="dstat" data-deck="open"><span data-activity="human" class="nk-ag cir s32"[^>]*role="img" aria-label="Approval agent">[\s\S]*?<\/svg><\/span><span class="dword">Needs you<\/span>/)
  assert.equal((h.match(/data-nk-agent="approval"/g) || []).length, 1, 'booth-agent: no second Approval agent in the Booth')
})

test('the new targets are 44px, and the waiting words and pending rows meet 4.5:1 in every theme', () => {
  assert.match(css, /\.appx\{[^}]*min-height:44px\}/)
  // the state words and the pending rows use tokens that pass on every surface they sit on
  assert.match(css, /\.pill\.wait\{color:var\(--ink2\);/)
  assert.match(css, /\.crow\.pending \.t\{color:var\(--ink2\);/)
  assert.match(css, /\.cslide\.pending\{[^}]*color:var\(--ink2\)\}/)
  assert.match(css, /\.status \.sword\{[^}]*color:var\(--warn-fg\)\}/)
  const ratio = (a: string, b: string) => { const [x, y] = [hexLum(a), hexLum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05) }
  // the tokens as the browser resolves them (var() and color-mix in srgb), with the default agency tint
  const themes: Record<string, Record<string, string>> = { light: cssTokens(html, 'light'), dark: cssTokens(html, 'dark') }
  // the OS-dark rule says the same as the explicit dark one
  const osDark = /@media \(prefers-color-scheme:dark\)\{\s*:root:not\(\[data-color-scheme="light"\]\)\{([^}]*)\}/.exec(css)![1]
  const darkRule = /\n:root\[data-color-scheme="dark"\]\{([^}]*)\}/.exec(css)![1]
  assert.equal(osDark.replace(/\s+/g, ''), darkRule.replace(/\s+/g, ''), 'OS dark and data-color-scheme dark are the same tokens')
  for (const [name, t] of Object.entries(themes)) {
    for (const fg of ['ink2', 'ink3', 'warn-fg', 'ok-fg']) {
      for (const bg of ['card', 'canvas', 'soft']) {
        const f = colourHex(resolveToken(t, fg)), b = colourHex(resolveToken(t, bg))
        assert.ok(f && b, `${name}: --${fg} and --${bg} resolve to colours`)
        assert.ok(ratio(f, b) >= 4.5, `${name}: --${fg} on --${bg} is ${ratio(f, b).toFixed(2)}:1`)
      }
    }
  }
  // Review D, item 6: --ink3 (the small print, eyebrows, the rail's notes) meets 4.5:1 too, in every theme, on every surface above
})


// ── one agent engine: every circle is its sphere, and the template draws none of its own ──
const uiSrc = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).pop()!

test('the template has no sphere of its own: the engine is inlined at its marker, in the body, before the app scripts', () => {
  for (const word of ['Orbs', 'WebGL', 'getContext', 'FRAG', 'gl_FragColor', 'uTrack', 'cir3d', 'emblemOf', 'ringOf']) assert.equal(html.includes(word), false, word)
  assert.equal(html.split('<!-- @napkin:agent-sphere -->').length, 2, 'one marker')
  const at = html.indexOf('<!-- @napkin:agent-sphere -->')
  assert.ok(at > html.indexOf('<body>') && at < html.indexOf('<script id="deck-logic">'), 'in the body, before the pure block and the page script')
  const packer = readFileSync(new URL('../crates/clan-sdk/examples/make_deck_maker.rs', root), 'utf8')
  assert.match(packer, /#\[path = "shared\/app_ui\.rs"\]\s*mod app_ui;/)
  assert.match(packer, /app_ui::inline_sphere\(/)
  // the page hydrates every placeholder once, live where WebGL runs; without it the still frame stays
  assert.equal((uiSrc.match(/Roles\.auto\(\)/g) ?? []).length, 1)
  assert.match(L.circleSvg({ agent: 'deck', activity: 'work' }), /<svg class="nk-still"/)
})

test('an open gate is the agent asking on one screen: the sphere eases up and shrinks, the card under it; reduced motion has no transition', () => {
  assert.match(css, /\.dkstage \.aglbox\{height:var\(--dk-sph,184px\);[^}]*transition:height \.6s/)
  assert.match(css, /\.dkstage\.nk-asking \.aglbox\{height:calc\(var\(--dk-sph,184px\) \* \.45\)\}/)
  assert.match(css, /\.dkstage\.nk-asking \.gbody\{max-height:[^}]*overflow:auto\}/, 'the gate body scrolls in its card, not the page')
  assert.match(css, /@media \(prefers-reduced-motion:reduce\)\{\*,\*::before,\*::after\{animation:none!important;transition:none!important\}\}/)
  assert.match(uiSrc, /Roles\.ask\(stage, askWant\)/)
})

test('the stage asks on a change only: drawn as it was, then eased; a render that changes nothing replays nothing', () => {
  const seen: { drawn: boolean; final: boolean; read: boolean; enter: boolean }[] = []
  const app: { innerHTML: string; querySelector: (q: string) => unknown } = {
    innerHTML: '',
    querySelector: (q: string) => {
      if (q !== '[data-nk-stage]' || !app.innerHTML.includes('data-nk-stage')) return null
      const drawn = /class="dkstage nk-asking"/.test(app.innerHTML), rec = { drawn, final: drawn, read: false, enter: app.innerHTML.includes('class="dkask enter"') }
      seen.push(rec)
      return {
        get offsetHeight() { rec.read = true; return 1 },
        classList: { contains: (c: string) => c === 'nk-asking' && rec.final, toggle: (c: string, on: boolean) => { if (c === 'nk-asking') rec.final = on } },
      }
    },
  }
  const f = fixture('gate1'), m = mount(f, undefined, { app })
  m.click({ go: 'build' }) // drawn again, nothing changed
  m.click({}, 'approve')
  f.run = (m.writes[0].obj as { run: Fx }).run // the host writes it and says so
  m.click({ go: 'build' })
  m.click({ go: 'build' })
  assert.deepEqual(seen.map(r => [r.drawn, r.final, r.read, r.enter]), [
    [true, true, false, false], // first sight of the gate: already up, no transition
    [true, true, false, false], // the same gate drawn again: nothing replays
    [true, false, true, true], // approved: drawn up, laid out, then eased down; the words come in
    [false, false, false, false], // and it stays down
  ])
})

// ── the OS bar (features/app-bar-actions.clan) ────────────────────────────────
type Posted = { type: string; v?: number; items?: { kind: string; id?: string; label: string; current?: boolean; tone?: string | null }[] }
function pageIn(shell: boolean, data: unknown = { inputs: { prompt: {} } }) {
  const handlers: Record<string, ((e: unknown) => void)[]> = {}
  const docHandlers: Record<string, ((e: unknown) => void)[]> = {}
  const app = { innerHTML: '' }
  const classes: string[] = []
  const doc = {
    getElementById: (id: string) => (id === 'app' ? app : null),
    addEventListener: (t: string, f: (e: unknown) => void) => { (docHandlers[t] ||= []).push(f) },
    documentElement: { classList: { add: (c: string) => classes.push(c) } },
    createElement: () => ({ id: '', textContent: '' }), head: { appendChild() {} },   // the shared engine's job block adds its styles once
    title: '',
  }
  const posted: Posted[] = []
  // A copy, so the page's arrays (from the page's own realm) compare as plain ones.
  const parent = { postMessage: (m: Posted) => posted.push(JSON.parse(JSON.stringify(m))) }
  const win: Record<string, unknown> = {
    __CLAN__: { data },
    clan: { patchData: () => Promise.resolve() },
    addEventListener: (t: string, f: (e: unknown) => void) => { (handlers[t] ||= []).push(f) },
  }
  win.parent = shell ? parent : win
  const src = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).pop()!
  const ctx = vm.createContext({ window: win, document: doc, navigator: { userAgent: 'Mac' }, Promise, setTimeout, clearTimeout, Date })
  vm.runInContext(logicRun, ctx)
  vm.runInContext(src, ctx)
  const tell = (data: unknown, source: unknown = parent) => (handlers.message ?? []).forEach(h => h({ data, source }))
  const click = (attrs: Record<string, string>) => (docHandlers.click ?? []).forEach(h => h({ target: { closest: () => ({ dataset: attrs, id: '' }) } }))
  return { app, classes, posted, tell, parent, click }
}

test('in the OS, Deck Maker draws no second bar, keeps its steps in its page, and asks the OS bar for its chips and its run only', () => {
  const p = pageIn(true)
  assert.ok(!p.app.innerHTML.includes('class="bar"'), 'no second bar')
  assert.deepEqual(p.classes, ['in-shell'])
  // package 59: the steps are the page's own three-step line (Ask, Agents, Deck), as Brief and Research draw theirs; not tabs.
  // package 62: they sit where theirs do, on the right of the tool's own head at the top of the page (no bar of steps above it)
  const top = /^<div class="ahead-wrap" data-at="start"><header class="ahead" id="appHead">[\s\S]*?<div class="ahead-right">([\s\S]*?)<\/div><\/header><\/div><main class="start simple">/.exec(p.app.innerHTML)?.[1] ?? ''
  assert.match(top, /^<ol class="flow" aria-label="Steps"><li><span class="fl-st on" data-flow="start" aria-current="step"><i>1<\/i><span>Ask<\/span><\/span><\/li><li><span class="fl-st" data-flow="build"><i>2<\/i><span>Agents<\/span><\/span><\/li><li><span class="fl-st" data-flow="review"><i>3<\/i><span>Deck<\/span><\/span><\/li><\/ol>$/)
  assert.equal(/<nav class="steps"|data-go="(start|build|review|present)"/.test(p.app.innerHTML), false, 'no tab strip, and nowhere to go before there is a build')
  assert.equal(p.posted.length, 1)
  const m = p.posted[0]
  assert.equal(m.type, 'clan:bar')
  assert.equal(m.v, 1)
  assert.deepEqual((m.items ?? []).filter(i => i.kind !== 'chip' && i.kind !== 'run' && i.kind !== 'status'), [], 'chips, the run and the state only: no tabs')
  assert.deepEqual((m.items ?? []).filter(i => i.kind === 'status'), [{ kind: 'status', label: 'Draft', tone: null, locked: false }], 'its own state, so the host’s “Ready to lock” is never shown')
  assert.deepEqual((m.items ?? []).filter(i => i.kind === 'run'), [{ kind: 'run', working: false }], 'nothing runs on Start')
})

// package 42 (real-browser check 2026-12-06): the bar said 'Working · step 3/6' while Build listed 8 steps and waited at a sign-off, and
// '2 to supply' beside a Booth that said 4. Its words now come from the steps Build lists (L.deckStatus) and the one needs-you list.
test('package 42: the OS bar says the deck’s state and step from Build’s own steps, and the Booth’s count', () => {
  const items = (d: unknown) => { const p = pageIn(true, d); p.click({ go: 'build' }); return p.posted.at(-1)!.items ?? [] }
  const sample = parseYaml(readFileSync(new URL('templates/deck-maker/example/data.yaml', root), 'utf8')) as Fx
  const at = sample.run.stages.findIndex((x: Fx) => x.id === sample.run.gate.id) + 1
  assert.ok(at > 0 && sample.run.stages.length === 8, 'the sample waits at a sign-off, in a list of eight steps')
  // at a sign-off: no agent runs (so the host's last-heard 'Working · step 3/6' is not shown), the state in words with its step
  const DRAFT = { kind: 'status', label: 'Draft', tone: null, locked: false }
  assert.deepEqual(plain(items(sample)), [{ kind: 'run', working: false }, DRAFT, { kind: 'chip', label: 'Waiting for your sign-off', tone: 'warn', title: `Step ${at} of 8` }])
  // building: the step is the bar's working line, counted in the same list
  const copy = fixture('copy'), [i, of] = stepIn(copy.run)
  const b = plain(items(copy))
  assert.deepEqual(b.slice(0, 3), [{ kind: 'run', working: true }, DRAFT, { kind: 'mode', mode: 'working', label: `Building · step ${i}/${of}` }])
  assert.equal(b.some((x: Fx) => x.kind === 'chip' && /Building/.test(x.label)), false, 'the step is said once')
  // built: no agent runs; the errors and the one count the Booth says
  const done = pageIn(true, boothDoc()), d = plain(done.posted.at(-1)!.items ?? [])
  // UX review item 6: never a 'Ready' pill beside open needs: the page's own state says Not ready, in Approve's words, never 'lock'
  assert.deepEqual(d, [{ kind: 'run', working: false }, { kind: 'status', label: 'Not ready', tone: 'warn', locked: false }, { kind: 'chip', label: 'Built', tone: 'ok' },
    { kind: 'chip', label: '2 need you', tone: 'warn', title: 'Not ready to approve: 2 need you' }])
  assert.equal(d.some((x: Fx) => /lock/i.test(String(x.label))), false, 'Approve’s words, not Brief’s lock')
  assert.ok(boothBody(done.app.innerHTML).includes('<div class="bneeds-h">Needs you · 2</div>'))
  for (const x of [...items(sample), ...b, ...d]) if ('label' in x) assert.ok(String(x.label).length <= 28, `${x.label}: the bar takes 28 characters`)
})

test('UX review 6 and 8: the bar says Not ready beside errors or needs, Ready to approve when clear; what is open reads as counts', () => {
  const st = (d: unknown) => (pageIn(true, d).posted.at(-1)!.items ?? []).filter((i: Fx) => i.kind === 'status')
  assert.deepEqual(plain(st(fixture('review-ready'))), [{ kind: 'status', label: 'Ready to approve', tone: 'ok', locked: false }], 'nothing open: ready, in Approve’s words')
  assert.deepEqual(plain(st(boothDoc())), [{ kind: 'status', label: 'Not ready', tone: 'warn', locked: false }])
  // on its own (no OS bar), the page's bar says the whole of it in one chip
  const own = mount(boothDoc())
  assert.ok(own.app.innerHTML.includes('<span class="chip warn" title="Not ready to approve: 2 need you">Not ready: 2 need you</span>'))
  // what is still open: '14 need you · 0 of 3 facts checked', never 'Still open: …, 0 of 3 to confirm verified' in the pill
  assert.match(html, /parts\.push\(\(ds\.total - ds\.open\) \+ ' of ' \+ ds\.total \+ ' facts checked'\)/)
  assert.match(html, /return parts\.join\(' · '\);/)
  assert.doesNotMatch(html, /to confirm verified'\);/)
})

test('the OS asking again gets the same list again, and an unchanged screen does not repeat it by itself', () => {
  const p = pageIn(true)
  p.tell({ type: 'clan:bar?' })
  assert.equal(p.posted.length, 2)
  assert.deepEqual(p.posted[1], p.posted[0])
  p.tell({ type: 'clan:bar-action', id: 'build' }, { postMessage() {} }) // another window
  assert.equal(stepOn(p.app.innerHTML), 'start', 'only the OS may press')
  p.tell({ type: 'clan:bar-action', id: 'build' })   // the OS itself: an older bar's step still lands on its screen
  assert.equal(stepOn(p.app.innerHTML), 'build')
})

test('on its own, Deck Maker keeps its bar and sends nothing', () => {
  const p = pageIn(false)
  assert.ok(p.app.innerHTML.includes('class="bar"'))
  assert.deepEqual(p.classes, [])
  assert.equal(p.posted.length, 0)
})

// ── package 59 (owner, 2026-12-06): one page, as Brief and Research: a three-step line, not tabs; Review on done; Edit inputs back ──
test('package 59: the steps are a three-step line (Ask, Agents, Deck) that is not a control, in the bar too; no tab strip and no Present tab anywhere', () => {
  const flow = (h: string) => /<ol class="flow" aria-label="Steps">[\s\S]*?<\/ol>/.exec(h)?.[0] ?? ''
  for (const [n, at] of [['storyline', 'build'], ['failed', 'build'], ['done', 'review'], ['export-ready', 'review']] as const) {
    const h = mount(fixture(n)).app.innerHTML
    // package 62: on its own the bar keeps the client, the project and the chips; the line is in the head under it, as in the OS
    const bar = /^<header class="bar">[\s\S]*?<\/header>/.exec(h)?.[0] ?? ''
    assert.ok(bar && !bar.includes('class="flow"'), `${n}: the bar holds no steps`)
    const head = new RegExp(`^<div class="ahead-wrap" data-at="${at}"><header class="ahead compact" id="appHead">[\\s\\S]*?</header></div><main class="${at}`).exec(h.slice(bar.length))?.[0] ?? ''
    assert.ok(head.includes(flow(h)) && flow(h), `${n}: the line sits in the head, right under the bar and over the page`)
    assert.equal(stepOn(h), at, `${n}: the step it is at`)
    assert.equal(flow(h).includes('<button') || flow(h).includes('data-go'), false, `${n}: the steps are not buttons`)
    assert.equal(/<nav class="steps"|data-go="present"|>Present</.test(h), false, `${n}: no tab strip, no Present tab`)
    // the steps before it are done, the ones after it are not
    const k = ['start', 'build', 'review'].indexOf(at)
    ;['start', 'build', 'review'].forEach((id, i) => assert.match(flow(h), new RegExp(`<span class="fl-st${i < k ? ' done' : i === k ? ' on' : ''}" data-flow="${id}"`), `${n}: ${id}`))
  }
  assert.match(mount(fixture('done')).app.innerHTML, /<li><span class="fl-st on" data-flow="review" aria-current="step"><i>3<\/i><span>Deck<\/span><\/span><\/li><\/ol>/)
  assert.match(css, /\.flow \.fl-st\.on i\{background:var\(--ag-act\);/, 'the step it is at in the agency\'s colour, as Brief\'s')
  assert.equal(/(?:^|[\n}])\.steps(?: button)?\{/.test(css), false, 'the tab strip\'s styles went with it')
  assert.equal(/function stepsNav|var STEPS =/.test(html), false)
})

test('package 59: a finished deck shows Review on the same page; Back to the ask goes back to the prompt, changing nothing, and the deck is one press away again', () => {
  const m = mount(fixture('export-ready'))
  let h = m.app.innerHTML
  assert.ok(h.includes('<main class="review">'), 'Review, straight away')
  // package 62: in Brief's and Research's words and look (a .side-link), on the right of Review's head, before the steps
  assert.ok(h.includes('<div class="ahead-right"><button type="button" class="side-link flow-go" data-go="start">← Back to the ask</button><ol class="flow"'))
  m.click({ go: 'start' })
  h = m.app.innerHTML
  assert.ok(h.includes('<main class="start simple">') && h.includes('id="ptext"') && h.includes('>Build deck</button>'), 'the inputs, with Build deck to build again')
  assert.equal(stepOn(h), 'start')
  assert.equal(m.writes.length, 0, 'going back writes nothing: the deck and its state stay')
  // package 62: over the question, as Research's 'Back to where it stopped →'
  assert.ok(h.includes('<main class="start simple"><div><p class="unback"><button type="button" class="side-link flow-go" data-go="review">Back to the deck →</button></p><h2 class="isec">What are we pitching?</h2>'))
  m.click({ go: 'review' })
  assert.ok(m.app.innerHTML.includes('<main class="review">'))
  // a build under way or waiting at a sign-off: the inputs offer the build; nothing yet: no button at all
  const g = mount(fixture('storyline'))
  // package 62: on Build, in the run bar under the working agents, on its left, where Brief's and Research's is
  assert.match(g.app.innerHTML, /<div class="runbar"><button type="button" class="side-link flow-go" data-go="start">← Back to the ask<\/button><span class="sp"><\/span><span class="note" data-parts-line>Parts: \d reused · \d written<\/span><\/div>(<details class="chk u-mt" data-check-fold>[\s\S]*?<\/details>)?<\/section>/, 'Build offers the inputs too, and says what is reused')
  g.click({ go: 'start' })
  assert.ok(g.app.innerHTML.includes('<p class="unback"><button type="button" class="side-link flow-go" data-go="build">See the build →</button></p>'))
  assert.equal(mount({ inputs: { prompt: { text: 'x' } } }).app.innerHTML.includes('flow-go'), false)
})

// ── package 62 (owner, 2026-12-06: 'place it how the other tools place it - consistent UI throughout the system') ──
// The steps stood in a bar of their own (.shell-steps) centred under the OS bar; Brief and Research draw theirs on the right of the tool's own
// head, at the top of the page and inside its width. Deck now draws Brief's head (.ahead) with the same rules.
test('package 62: the steps live in the tool’s own head at the top of the page, as Brief’s and Research’s, on every screen; no bar of steps', () => {
  assert.equal(/shell-steps/.test(html), false, 'the bar of steps and its spacing are gone')
  const brief = readFileSync(new URL('templates/brief-maker/index.html', root), 'utf8')
  const headOf = (h: string) => /^<div class="ahead-wrap" data-at="(\w+)"><header class="ahead( compact)?" id="appHead"><div class="ahead-text"><div class="ahead-eye">([^<]*)<\/div><h1 class="ahead-title">Deck Maker<span class="pdot" aria-hidden="true"><\/span><\/h1>(<p class="ahead-sub">[^<]+<\/p>)?<\/div><div class="ahead-right">([\s\S]*?)<\/div><\/header><\/div><main class="(\w+)/.exec(h)
  const p = pageIn(true, { inputs: { prompt: { client: 'Lumen Water', project: 'First Light', text: 'x' } }, run: { state: 'done' }, deck: fixture('done').deck })
  p.click({ go: 'start' })
  let m = headOf(p.app.innerHTML)
  assert.ok(m, 'in the OS the page opens on the head: nothing of ours above it')
  assert.deepEqual([m![1], !!m![2], m![3], !!m![4], m![6]], ['start', false, 'Lumen Water · First Light', true, 'start'], 'Ask: the full head, as Brief’s over its sheet')
  assert.match(m![5], /^<ol class="flow" aria-label="Steps"><li><span class="fl-st on" data-flow="start" aria-current="step">/)
  for (const [go, at] of [['build', 'build'], ['review', 'review']]) {
    p.click({ go })
    m = headOf(p.app.innerHTML)
    assert.ok(m, `${at}: the head is first in the page`)
    assert.deepEqual([m![1], !!m![2], !!m![4], m![6]], [at, true, false, at], `${at}: the compact head, as Brief’s and Research’s while the agents work`)
    assert.ok(m![5].endsWith('</ol>') && new RegExp(`<span class="fl-st on" data-flow="${at}" aria-current="step">`).test(m![5]), `${at}: the steps on its right`)
  }
  assert.equal(headOf(mount({ inputs: { prompt: {} } }).app.innerHTML.replace(/^<header class="bar">[\s\S]*?<\/header>/, ''))![3], 'New deck', 'nothing named yet: a new deck, as Brief says New brief')
  // the same rules as Brief's, value for value (its head, its steps, its run bar and link), on tokens Deck has in light and dark
  const rule = (src: string, sel: string) => new RegExp(`(?:^|\\n)\\s*${sel.replace(/[.*+?^${}()|[\]\\>]/g, '\\$&')}\\{([^}]*)\\}`).exec(src)?.[1] ?? null
  for (const sel of ['.ahead', '.ahead-eye', '.ahead-sub', '.ahead-right', '.ahead.compact', '.ahead.compact .ahead-title', '.ahead.compact .ahead-eye',
    '.flow', '.flow > li', '.flow > li + li::before', '.runbar', '.runbar .sp', '.side-link', '.booth-hd .booth-nm', '.booth-edge .booth-lb', '.booth-edge svg']) {
    assert.ok(rule(brief, sel), `Brief has ${sel}`)
    assert.equal(rule(css, sel), rule(brief, sel), sel)
  }
  for (const t of (css.match(/var\(--nd-[\w-]+\)/g) ?? [])) {
    const name = t.slice(4, -1)
    assert.ok(cssTokens(html, 'light')[name.slice(2)] !== undefined && cssTokens(html, 'dark')[name.slice(2)] !== undefined, `${name} in light and dark`)
  }
  // Brief's start width and padding (.app.p-start), its 34px step rings, and the Booth's head 48px tall as theirs (2 + 44 + 2, 9 + 30 + 9)
  assert.match(rule(brief, '.app.p-start')!, /max-width:1180px;padding:0 24px/)
  assert.match(rule(css, '.ahead-wrap')!, /^max-width:1180px;margin:0 auto;padding:0 24px$/)
  assert.match(rule(css, '.start')!, /^max-width:1180px;margin:0 auto;padding:28px 24px 48px;/)
  assert.match(rule(css, '.flow i')!, /width:34px;height:34px;/)
  assert.match(css, /(?:^|\n)\.booth>\.booth-hd\{margin:0 -18px;padding:2px 10px 2px 18px\}/)
  assert.match(rule(css, '.booth-edge')!, /border-radius:9px 0 0 9px;[\s\S]*box-shadow:-1px 0 0 color-mix\(in srgb,var\(--ag-base\) 18%,transparent\)/)
  assert.match(rule(css, '.booth-hide::before')!, /inset:7px 0;[^}]*border-radius:999px/, 'Hide is Brief’s 30px pill, drawn inside its 44px target')
  assert.match(css, /:root\.in-shell\{--barh:0px\}/, 'in the OS nothing of ours is sticky at the top, so the rail and the Booth stick from the top')
})

test('package 62, deck-simple-page: Build deck sits at the foot of the box, on the right, with the + and the estimate on its left', () => {
  const h = mount(startData()).app.innerHTML
  const ask = /<section class="card sec ask" data-ask>([\s\S]*?)<\/section><\/div><\/main>/.exec(h)?.[1] ?? ''
  assert.match(ask, /<div class="sfoot" data-build-foot><div class="sfoot-l"><label class="plus" for="attach" data-tour="deck.attach" title="Add files" aria-label="Add files">\+<\/label><input type="file" id="attach" multiple aria-label="Attach documents" \/><p class="est" data-estimate>[^<]+<span class="pill plain">estimate<\/span><\/p><\/div><button class="btn go big" id="build"[^>]* aria-describedby="build_gate">Build deck<\/button><\/div><p class="note" id="build_gate" data-build-gate><\/p>(<p class="mono note" data-mw-line>[^<]*<\/p>)?$/, 'last in the box: +, the estimate, Build deck, then why not (empty), then whether the deck builder is there')
  assert.match(css, /#build\{[^}]*height:44px;[^}]*padding:0 24px;border-radius:var\(--r-sm\);font-size:15px\}/, 'Brief’s .paperc .go: 44px, 4px corners, 15px')
  assert.match(css, /#build_gate:empty\{display:none\}/, 'nothing to say: no space')
})

test('the centred circle fills the window but stays between 184 and 720, and is 184 when the window is unknown', () => {
  assert.equal(L.circleCentreSize(undefined, undefined), 184)
  assert.equal(L.circleCentreSize(0, 800), 184)
  assert.equal(L.circleCentreSize(1460, 812), 562) // the height leaves 250 for the words: 812 - 250
  assert.equal(L.circleCentreSize(800, 2000), 496) // narrow: 62% of the width
  assert.equal(L.circleCentreSize(4000, 4000), 720)
  assert.equal(L.circleCentreSize(300, 300), 184)
})

// ── the engine, through the middleware (features/deck-maker-server.clan, middleware-api.md section 12) ──
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setImmediate(r)) }
/** A host that says whether this workspace has a middleware (clan://middleware), and nothing else. */
const middleware = (configured: boolean) => (url: string) =>
  Promise.resolve(String(url).endsWith('/middleware') ? { ok: true, json: () => Promise.resolve({ configured }) } : { ok: false, json: () => Promise.resolve(null) })
type Call = { kind: string; task: string; input: Record<string, unknown> }
/** A fake host api-proxy: records each call and answers with the replies given in turn (the last repeats). */
function proxy(...replies: unknown[]) {
  const calls: Call[] = []
  const apiProxy = (kind: string, p: { task: string; input: Record<string, unknown> }) => {
    calls.push(JSON.parse(JSON.stringify({ kind, task: p.task, input: p.input })))   // a plain copy: the page's objects come from another realm
    return Promise.resolve(replies[Math.min(calls.length - 1, replies.length - 1)])
  }
  return { calls, apiProxy }
}
const reply = (state: string, extra: Record<string, unknown> = {}) =>
  ({ ok: true, status: 200, data: { api: 'napkin.middleware/1', task: 'build_deck', job: { id: 'job_1', state, ...extra }, change: null } })
const sentToEngine = (m: ReturnType<typeof mount>) => Object.keys(m.writes.reduce((a, w) => ({ ...a, ...w.obj }), {}))

test('with a middleware, Build deck saves the inputs and then asks for build_deck, and writes no run', async () => {
  const p = proxy(reply('queued'))
  const form = { client: { value: 'C' }, project: { value: 'P' }, agency: { value: '' }, ptext: { value: 'A deck for Fernley.' } }   // what the person typed on Start
  const m = mount({ inputs: { prompt: { client: 'C', project: 'P', text: 'A deck for Fernley.' }, kind: 'agency', format: 'pitch' } }, middleware(true), form, { apiProxy: p.apiProxy, timers: true })
  await settle()
  m.click({}, 'build')
  await settle()
  assert.deepEqual(m.writes.map(w => w.action), ['start deck'])
  assert.deepEqual(sentToEngine(m), ['inputs'], 'only the inputs: the engine writes the run')
  assert.deepEqual(p.calls, [{ kind: 'middleware', task: 'build_deck', input: {} }])
  assert.match(m.toastEl.textContent, /deck is starting/)
})

test('with a middleware, Approve writes only the person\'s decision, then asks for the next segment', async () => {
  const p = proxy(reply('queued'))
  const m = mount(buildData(gateRun()), middleware(true), {}, { apiProxy: p.apiProxy, timers: true })
  await settle()
  m.click({}, 'approve')
  await settle()
  assert.equal(m.writes.length, 1)
  const run = m.writes[0].obj.run as Record<string, unknown>
  assert.deepEqual(Object.keys(run).sort(), ['approvals', 'decisions'], 'no state, stages, gate or agent: those are the engine\'s')
  const a = (run.approvals as Record<string, { by: string; decision: string }>).storyline
  assert.equal(a.by, 'You'); assert.equal(a.decision, 'approve')
  assert.equal((run.decisions as { gate: string; kind: string }[]).at(-1)?.kind, 'approve')
  assert.deepEqual(p.calls.map(c => c.task), ['build_deck'], 'asked after the decision was written')
})

test('without a middleware, Approve keeps its old behaviour and asks for nothing', async () => {
  const p = proxy(reply('queued'))
  const m = mount(buildData(gateRun()), middleware(false), {}, { apiProxy: p.apiProxy, timers: true })
  await settle()
  m.click({}, 'approve')
  await settle()
  assert.equal((m.writes[0].obj.run as { state: string }).state, 'building', 'the app still moves the sample along itself')
  assert.equal(p.calls.length, 0)
})

test('a job that is running is polled by its id until it is done, and a second start while it runs does nothing', async () => {
  const p = proxy(reply('queued'), reply('running'), reply('done'))
  const m = mount(buildData(gateRun()), middleware(true), {}, { apiProxy: p.apiProxy, timers: true })
  await settle()
  m.click({}, 'approve')
  await settle()
  assert.equal(m.timers.length, 1, 'a poll is waiting')
  m.click({}, 'approve')   // the same gate again while the job runs
  await settle()
  assert.equal(p.calls.filter(c => c.task === 'build_deck').length, 1)
  m.timers.shift()!.fn(); await settle()
  assert.deepEqual(p.calls.at(-1), { kind: 'middleware', task: 'job_status', input: { job_id: 'job_1' } })
  assert.equal(m.timers.length, 1, 'running: polled again, a little later')
  assert.ok(m.timers[0].ms > 900)
  m.timers.shift()!.fn(); await settle()
  assert.equal(m.timers.length, 0, 'done: no more polling')
})

test('a host that refuses (no engine, a run already going) is said plainly and nothing keeps polling', async () => {
  const refusal = { ok: false, status: 503, error: { type: 'engine_unavailable', message: 'no deck engine is configured for this middleware (NAPKIN_DECK_ENGINE_URL)' } }
  const p = proxy(refusal)
  const m = mount(buildData(gateRun()), middleware(true), {}, { apiProxy: p.apiProxy, timers: true })
  await settle()
  m.click({}, 'approve')
  await settle()
  assert.equal(m.toastEl.textContent, 'This workspace is not connected to the deck builder, so it cannot build yet.', 'plain words: no setting name, no status (Review D, major 3)')
  assert.equal(m.timers.length, 0)
})

test('a deck the host refuses to land is said on the Build screen, not left as "No deck yet"', async () => {
  const refused = { ok: true, status: 200, data: { api: 'napkin.middleware/1', task: 'job_status', job: { id: 'job_1', state: 'done' }, change: { applied: false, reason: 'rows has 15 items, at most 8' } } }
  const p = proxy(reply('queued'), refused)
  const m = mount(buildData(gateRun()), middleware(true), {}, { apiProxy: p.apiProxy, timers: true })
  await settle()
  m.click({}, 'approve'); await settle()
  m.timers.shift()!.fn(); await settle()
  assert.match(m.toastEl.textContent, /did not take what it wrote, so the slides did not change/)
  assert.ok(m.app.innerHTML.includes('did not take what it wrote'), 'the screen says so')
  assert.equal(m.app.innerHTML.includes('rows has 15 items'), false, 'never the schema’s words (Review D, major 3)')
  assert.equal(m.timers.length, 0, 'no more polling')
})

test('a job that fails says the engine\'s message', async () => {
  const p = proxy(reply('queued'), reply('failed', { error: { type: 'engine', message: 'the model said no' } }))
  const m = mount(buildData(gateRun()), middleware(true), {}, { apiProxy: p.apiProxy, timers: true })
  await settle()
  m.click({}, 'approve'); await settle()
  m.timers.shift()!.fn(); await settle()
  assert.match(m.toastEl.textContent, /The deck builder stopped: the model said no/)
  assert.equal(m.timers.length, 0)
})

/** A host api-proxy that answers each call in turn with a reply, or loses it (a rejected call) when the step is 'lost'. */
function flaky(...steps: (unknown | 'lost')[]) {
  const calls: string[] = []
  const apiProxy = (_k: string, p: { task: string }) => {
    calls.push(p.task)
    const st = steps[Math.min(calls.length - 1, steps.length - 1)]
    return st === 'lost' ? Promise.reject(new Error('socket closed')) : Promise.resolve(st)
  }
  return { calls, apiProxy }
}

test('a lost poll is asked again after 2, 4 and 6 s, and a later answer clears it: the build is not marked failed', async () => {
  const p = flaky(reply('queued'), 'lost', 'lost', reply('running'))
  const m = mount(buildData(gateRun()), middleware(true), {}, { apiProxy: p.apiProxy, timers: true })
  await settle()
  m.click({}, 'approve'); await settle()
  m.timers.shift()!.fn(); await settle()          // poll 1 is lost
  assert.deepEqual(m.timers.map(t => t.ms), [2000], 'asks again after 2 s')
  assert.match(m.toastEl.textContent, /Lost touch with the deck builder for a moment/)
  m.timers.shift()!.fn(); await settle()          // poll 2 is lost
  assert.deepEqual(m.timers.map(t => t.ms), [4000], 'then after 4 s')
  m.timers.shift()!.fn(); await settle()          // poll 3 answers: running
  assert.equal(m.timers.length, 1, 'polling goes on at the normal pace')
  assert.ok(m.timers[0].ms < 3000)
  assert.doesNotMatch(m.app.innerHTML, /lost touch with the engine, so it cannot say/)
  assert.doesNotMatch(m.toastEl.textContent, /reload the page/)
})

test('a poll lost four times in a row marks the build failed, says the deck may still be building, and keeps the job to resume', async () => {
  const p = flaky(reply('queued'), 'lost')
  const sess = new Map<string, string>()
  const m = mount(buildData(gateRun()), middleware(true), {}, { apiProxy: p.apiProxy, timers: true, manifest: { document_id: 'doc-lost' }, session: sess })
  await settle()
  m.click({}, 'approve'); await settle()
  m.timers.shift()!.fn(); await settle()
  const waits: number[] = []
  while (m.timers.length) { waits.push(m.timers[0].ms); m.timers.shift()!.fn(); await settle() }
  assert.deepEqual(waits, [2000, 4000, 6000], 'three more asks, no more')
  assert.equal(p.calls.filter(t => t === 'job_status').length, 4)
  assert.match(m.toastEl.textContent, /may still be building: reload the page to pick it up again/)
  assert.ok([...sess.values()].some(v => v.includes('job_1')), 'the job id stays stored so a reload resumes it')
})

test('Build, failed and retryable: it says the run stopped, keeps what was finished, and never claims it is trying again', () => {
  const f = fixture('failed'), h = mount(f).app.innerHTML
  assert.doesNotMatch(h, /trying again|retrying|by itself/i)
  assert.match(h, /data-run-meta>Everything finished is kept\./)
  assert.match(h, />Continue where it stopped<\/button>/)
  assert.equal(L.agentState(f.run).word, 'Failed')
  assert.match(L.plainError('', true), /run stopped[\s\S]*Nothing you wrote is lost[\s\S]*Try again picks up at the step that failed/)
})

test('Build, spend limit: the cap is off for now, so a cap stop shows Continue like any other stop, and no Ask for more spend', () => {
  const f = fixture('failed')
  f.run.error = { stage: 'check', message: 'The run stopped at its cost cap of 5.00 USD (spent 5.02). Raise NAPKIN_DECK_MAX_USD to go on; what was written stays.', retryable: false }
  const h = mount(f).app.innerHTML
  assert.ok(h.includes('>The deck reached its spend limit</h1>'))
  assert.ok(h.includes('data-continue="1">Continue where it stopped</button>'))
  assert.equal(/Ask for more spend|data-spend-ask/.test(h), false)
  assert.match(h, /a spending limit, which is off for now: Continue goes on\./)
  assert.doesNotMatch(h, /NAPKIN_DECK_MAX_USD|USD/)
  const v = L.runView(f.run, f.deck)
  assert.deepEqual(plain([v.kind, v.retryable, v.costCap]), ['failed', false, true])
  const typed = { ...f.run, error: { stage: 'check', message: 'stopped', retryable: false, type: 'cost_cap' } }
  assert.equal(L.runView(typed, f.deck).costCap, true)
  assert.equal(L.runView(fixture('failed').run, f.deck).costCap, false)
})

test('Build, waiting for the engine: says what happens next and where to go, not a blank end', () => {
  const m = mount({ inputs: { prompt: { client: 'C', project: 'P', text: 'A deck.' } }, run: { state: 'building', stages: [{ id: 'inputs', name: 'Reading', status: 'now' }] } })
  m.click({ go: 'build' })
  const h = m.app.innerHTML
  assert.match(h, /Waiting for the deck builder/)
  assert.match(h, /keeps checking by itself; nothing needs you|go back to Start or reload the page/)
})

test('Build, a running step with no items says why and what to do instead of "Nothing to show yet"', () => {
  const run = { state: 'building', stages: [{ id: 'inputs', name: 'Reading', status: 'now' }], agent: { key: 'brief', activity: 'read' } }
  const h = mount(buildData(run)).app.innerHTML
  assert.doesNotMatch(h, /Nothing to show yet/)
  assert.match(h, /data-empty-run="running">The agent has started this step but has not listed its work yet\. This page updates by itself/)
})

test('Review with no deck gives a way on: the build and Start', () => {
  const m = mount({ inputs: { prompt: { client: 'C', project: 'P', text: 'x' } } })
  m.click({ go: 'review' })
  const h = m.app.innerHTML
  assert.match(h, />No deck yet</)
  assert.match(h, /data-go="build">See the build</)
  assert.match(h, /data-go="start">Back to Start</)
  assert.doesNotMatch(h, /Build a deck first/)
})

test('the Start screen says when live building needs the deck builder, and nothing more once it is there', async () => {
  const data = { inputs: { prompt: { client: 'C', project: 'P', text: 'A deck.' }, kind: 'agency', format: 'pitch' } }
  const on = mount(data, middleware(true), {}, { apiProxy: proxy().apiProxy })
  await settle()
  assert.doesNotMatch(on.app.innerHTML, /data-mw-line/)
  const off = mount(data, middleware(false), {}, { apiProxy: proxy().apiProxy })
  await settle()
  assert.match(off.app.innerHTML, /data-mw-line>Live building needs the deck builder/)
})

test('humanApproval is the person\'s half of approveGate and is refused where approveGate is', () => {
  const run = gateRun()
  const full = L.approveGate(run, 'storyline', 'You', 't') as { approvals: unknown; decisions: unknown }
  assert.equal(JSON.stringify(L.humanApproval(run, 'storyline', 'You', 't')), JSON.stringify({ approvals: full.approvals, decisions: full.decisions }))
  assert.equal(L.humanApproval(run, 'territories', 'You', 't'), null, 'not the open gate')
  assert.equal(L.humanApproval({ state: 'draft', stages: [], gate: null }, 'storyline', 'You', 't'), null)
})

// ── the type picker (deck-types slice 7): the generated cards, the pick, its precedence and the Change sheet ──────────
const schema = JSON.parse(readFileSync(new URL('templates/deck-maker/schema.json', root), 'utf8'))
const PURPOSES = ['title', 'statement', 'list', 'compare', 'data', 'timeline', 'image', 'people']
// deck-simple-page: the type picker is the Type menu under the box (its body while open), and size, pictures and the rest sit under Change
const typeMenuOf = (h: string) => /<div class="pkm-m" role="menu" aria-label="Type">([\s\S]*?)<\/div><\/div><div class="pkm/.exec(h)?.[1] ?? ''
const changeOf = (h: string) => /<details class="chg" data-change[^>]*>([\s\S]*?)<\/details>/.exec(h)?.[1] ?? ''
const pickerOf = (h: string) => changeOf(h)
const typeItems = (m: ReturnType<typeof mount>) => { m.click({ menu: 'type' }); return typeMenuOf(m.app.innerHTML) }

test('DECK_TYPE_CARDS: five cards, agency_pitch first, ids equal the schema enums, every spine purpose one of the eight', () => {
  const ids = L.DECK_TYPE_CARDS.map(c => c.id)
  assert.equal(ids.length, 5)
  assert.equal(ids[0], 'agency_pitch')
  assert.deepEqual(plain(ids), schema.properties.inputs.properties.deck_type.properties.id.enum)
  assert.deepEqual([...plain(ids)].sort(), [...schema.properties.deck.properties.meta.properties.built_from.properties.type.enum].sort())
  for (const c of L.DECK_TYPE_CARDS) {
    assert.ok(c.label && c.one_line, c.id)
    assert.ok(['agency', 'investor'].includes(c.kind), c.id)
    assert.ok(c.spine.length > 0 && c.spine.length <= 12, c.id)
    for (const x of c.spine) assert.ok(PURPOSES.includes(x.purpose), `${c.id}: ${x.type} ${x.purpose}`)
  }
})

test('typeCaption: about N slides, size and pictures; a type with no target says up to its max', () => {
  assert.equal(L.typeCaption(L.cardOf('agency_pitch')), 'about 10 slides · 16:9 · pictures: many')
  assert.equal(L.typeCaption(L.cardOf('tender_response')), 'up to 18 slides · A4 · pictures: none generated')
  assert.equal(L.typeCaption(L.cardOf('agency_pitch'), 'full'), 'about 10 slides · A4 · pictures: many')
  assert.equal(L.typeCaption(null), '')
})

test('deckTypeOf precedence: a pick beats an answer beats an inference beats the default; Not sure falls back to inference', () => {
  const answered = { q_deck_type: { option_id: 'credentials', at: 't' } }
  const pick = { id: 'creative_work', by: 'person', at: 't' }
  const all = L.deckTypeOf({ inputs: { deck_type: pick }, intake: { questions: [typeQ()], answers: answered } })
  assert.deepEqual([all.id, all.source, all.kind], ['creative_work', 'picked', 'agency'])
  assert.equal(L.deckTypeOf({ inputs: { deck_type: { id: 'investor_seed' } } }).kind, 'investor')
  const ans = L.deckTypeOf({ inputs: { deck_type: null }, intake: { questions: [typeQ()], answers: answered } })
  assert.deepEqual([ans.id, ans.source], ['credentials', 'answered'])
  const unsure = L.deckTypeOf({ inputs: { deck_type: null }, intake: { questions: [typeQ()] } })
  assert.deepEqual([unsure.id, unsure.source, unsure.quote], ['tender_response', 'inferred', 'Response to ITT 4417 with scoring criteria'])
  const none = L.deckTypeOf({ inputs: { deck_type: null } })
  assert.deepEqual([none.id, none.source], ['agency_pitch', 'default'])
  // an unknown or malformed pick is no pick
  for (const bad of [{ id: 'nonsense' }, 'investor_seed', { id: 5 }, []]) assert.equal(L.deckTypeOf({ inputs: { deck_type: bad }, intake: { questions: [typeQ()] } }).source, 'inferred')
})

test('pickPatch writes inputs.deck_type {id, by, at} for a type, null for Not sure, nothing for an unknown id', () => {
  assert.deepEqual(plain(L.pickPatch('tender_response', '2026-11-18T10:00:00Z')), { inputs: { deck_type: { id: 'tender_response', by: 'person', at: '2026-11-18T10:00:00Z' } } })
  assert.deepEqual(plain(L.pickPatch(null, 't')), { inputs: { deck_type: null } })
  assert.equal(L.pickPatch('bogus', 't'), null)
  // the person's yes on the Change sheet to new writing travels with the pick (only model stage ids)
  assert.deepEqual(plain(L.pickPatch('agency_pitch', 't', ['c', 'd', 'zz'])), { inputs: { deck_type: { id: 'agency_pitch', by: 'person', at: 't', confirmed_stages: ['c', 'd'] } } })
  assert.deepEqual(plain(L.pickPatch('agency_pitch', 't', [])), { inputs: { deck_type: { id: 'agency_pitch', by: 'person', at: 't' } } })
  // merged as the store merges it, the pick is what deckTypeOf reads, and Not sure takes it away again
  const doc = merge({ intake: { questions: [typeQ()] } }, plain(L.pickPatch('investor_seed', 't')))
  assert.equal(L.deckTypeOf(doc).source, 'picked')
  assert.equal(L.deckTypeOf(merge(doc, plain(L.pickPatch(null, 't')))).source, 'inferred')
})

/** The engine's word that it offers every type (run.types, written through the middleware): the recipes are on. */
const ALL_TYPES = { recipes: true, offered: ['agency_pitch', 'tender_response', 'investor_seed', 'credentials', 'creative_work'] }

test('a type that needs the deck recipes is hidden only when the engine says it does not offer it', () => {
  // UAT 2026-12-10: a new deck (no run.types yet) offers every type, Creative work session too; an engine with the recipes off refuses the pick
  assert.deepEqual(plain(L.offeredCards({}).map(c => c.id)), ALL_TYPES.offered)
  assert.deepEqual(plain(L.offeredCards({ run: { types: { recipes: false, offered: ['agency_pitch', 'tender_response', 'investor_seed', 'credentials'] } } }).map(c => c.id)),
    ['agency_pitch', 'tender_response', 'investor_seed', 'credentials'])
  assert.deepEqual(plain(L.offeredCards({ run: { types: ALL_TYPES } }).map(c => c.id)), ALL_TYPES.offered)
  assert.deepEqual(plain(L.DECK_TYPE_CARDS.filter((c: { recipe_only: boolean }) => c.recipe_only).map((c: { id: string }) => c.id)), ['creative_work'])
  const h = typeItems(mount({ inputs: { prompt: {} } }))
  assert.equal(h.includes('data-dpick="creative_work"'), true)
  assert.equal((h.match(/role="menuitemradio"/g) || []).length, 6)
  const off = typeItems(mount({ inputs: { prompt: {} }, run: { state: 'draft', stages: [], gate: null, types: { recipes: false, offered: ['agency_pitch', 'tender_response', 'investor_seed', 'credentials'] } } }))
  assert.equal(off.includes('data-dpick="creative_work"'), false)
  assert.equal((off.match(/role="menuitemradio"/g) || []).length, 5)
})

test('the Type menu lists every offered type and Not sure, the pick checked, each with its line and caption', () => {
  const m = mount({ inputs: { prompt: {}, deck_type: { id: 'investor_seed', by: 'person', at: 't' } }, run: { state: 'draft', stages: [], gate: null, types: ALL_TYPES } })
  assert.ok(m.app.innerHTML.includes('<span data-menu-value>Investor deck</span>'))
  const h = typeItems(m)
  assert.equal((h.match(/role="menuitemradio"/g) || []).length, 6)
  assert.equal((h.match(/aria-checked="true"/g) || []).length, 1)
  assert.ok(h.includes('aria-checked="true" data-dpick="investor_seed"'))
  assert.deepEqual([...h.matchAll(/data-dpick="([^"]+)"/g)].map(x => x[1]), ['agency_pitch', 'tender_response', 'investor_seed', 'credentials', 'creative_work', 'none'])
  L.DECK_TYPE_CARDS.forEach(c => assert.ok(h.includes(L.typeCaption(c)), c.id))
})

test('with nothing picked and nothing inferred, Not sure is the checked item', () => {
  const h = typeItems(mount({ inputs: { prompt: {} } }))
  assert.equal((h.match(/aria-checked="true"/g) || []).length, 1)
  assert.ok(h.includes('aria-checked="true" data-dpick="none"'))
})

test('the Use menu has both formats, the pick writes through Build, and says what Sent to read is', () => {
  const m = mount({ inputs: { prompt: { text: 'a line' }, format: 'pitch' }, upstream: { d1: briefDoc } })
  assert.ok(m.app.innerHTML.includes('<small>Use</small> <span data-menu-value>Presented</span>'))
  m.click({ menu: 'use' })
  const h = m.app.innerHTML
  assert.ok(h.includes('aria-checked="true" data-format="pitch"><b>Presented</b>'))
  assert.ok(h.includes('aria-checked="false" data-format="full"><b>Sent to read</b><em>A leave-behind, read without you.</em>'))
  assert.equal((h.match(/data-format=/g) || []).length, 2, 'no second format picker on Start')
  assert.equal(h.includes('data-kind='), false, 'the kind comes from the type')
  m.click({ format: 'full' })
  assert.ok(m.app.innerHTML.includes('<small>Use</small> <span data-menu-value>Sent to read</span>'))
  m.click({}, 'build')
  assert.equal((m.writes[0].obj as { inputs: { format: string } }).inputs.format, 'full')
})

const sizeOn = (h: string) => [...h.matchAll(/data-size="([^"]+)" aria-pressed="true"/g)].map(x => x[1])
const sizeStart = (inputs: Record<string, unknown>, look?: unknown, types: unknown = ALL_TYPES) => mount({ inputs: { prompt: { text: 'a line' }, ...inputs }, ...(look ? { look } : {}), run: { state: 'draft', stages: [], gate: null, types }, upstream: { d1: briefDoc } })

test('the slide size group renders three options under Change, the default marked', () => {
  const m = sizeStart({ format: 'pitch' })
  const h = pickerOf(m.app.innerHTML)
  assert.ok(h.includes('Slide size'))
  assert.equal((h.match(/data-size="/g) || []).length, 3)
  for (const x of ['Widescreen 16:9', 'Standard 4:3', 'A4 landscape']) assert.ok(h.includes('<b>' + x + '</b>'), x)
  assert.equal((h.match(/\(default\)/g) || []).length, 1)
})

test('the size default follows type and format: tender A4, agency pitch presented 16:9, any type sent to be read A4', () => {
  const tender = { deck_type: { id: 'tender_response', by: 'person', at: 't' } }
  assert.deepEqual(sizeOn(sizeStart({ format: 'pitch', ...tender }).app.innerHTML), ['a4'])
  assert.deepEqual(sizeOn(sizeStart({ format: 'pitch', deck_type: { id: 'agency_pitch', by: 'person', at: 't' } }).app.innerHTML), ['16:9'])
  for (const id of L.DECK_TYPE_CARDS.map(c => c.id)) assert.deepEqual(sizeOn(sizeStart({ format: 'full', deck_type: { id, by: 'person', at: 't' } }).app.innerHTML), ['a4'], id)
  assert.deepEqual(sizeOn(sizeStart({ format: 'pitch' }).app.innerHTML), ['16:9'])
  assert.deepEqual(sizeOn(sizeStart({ format: 'full' }).app.innerHTML), ['a4'])
})

test('picking a size writes look.size with by person, via start, even when it equals the default', () => {
  const m = sizeStart({ format: 'pitch' })
  m.click({ size: '4:3' })
  const w = m.writes[0].obj as { look: { size: { canvas: string; by: string; at: string; via: string } } }
  assert.deepEqual(Object.keys(w), ['look'])
  assert.deepEqual([w.look.size.canvas, w.look.size.by, w.look.size.via], ['4:3', 'person', 'start'])
  assert.ok(!Number.isNaN(Date.parse(w.look.size.at)))
  m.click({ size: '16:9' })
  assert.equal(m.writes.length, 2)
  assert.equal((m.writes[1].obj as { look: { size: { canvas: string } } }).look.size.canvas, '16:9')
  m.click({ size: 'a5' })
  assert.equal(m.writes.length, 2, 'an unknown canvas writes nothing')
})

test('an explicit look.size wins over the default; an invalid stored canvas is ignored', () => {
  const set = sizeStart({ format: 'full' }, { size: { canvas: '4:3', by: 'person', at: 't', via: 'start' } })
  assert.deepEqual(sizeOn(set.app.innerHTML), ['4:3'])
  assert.ok(pickerOf(set.app.innerHTML).includes('A4 landscape</b><span>To print as a leave-behind (default)'))
  assert.deepEqual(sizeOn(sizeStart({ format: 'pitch' }, { size: { canvas: 'a5' } }).app.innerHTML), ['16:9'])
})

test('the type caption shows A4 for a tender, and follows the format', () => {
  assert.ok(typeItems(sizeStart({ format: 'pitch' })).includes('up to 18 slides · A4 · pictures: none generated'))
  assert.ok(typeItems(sizeStart({ format: 'pitch' })).includes('about 10 slides · 16:9 · pictures: many'))
  assert.ok(typeItems(sizeStart({ format: 'full' })).includes('about 10 slides · A4 · pictures: many'))
})

test('with the recipes off no A4 is offered as the default: the engine would build 16:9', () => {
  const off = { recipes: false, offered: ['agency_pitch', 'tender_response', 'investor_seed', 'credentials'] }
  for (const types of [off]) {
    const t = sizeStart({ format: 'full', deck_type: { id: 'tender_response', by: 'person', at: 't' } }, undefined, types)
    assert.deepEqual(sizeOn(t.app.innerHTML), ['16:9'])
    const h = pickerOf(t.app.innerHTML) + typeItems(t)
    assert.ok(h.includes('Widescreen 16:9</b><span>For presenting on a screen (default)'))
    assert.equal(h.includes('To print as a leave-behind (default)'), false)
    assert.equal(h.includes('· A4 ·'), false)
  }
  assert.equal(L.defaultSize(L.cardOf('tender_response'), 'pitch', false), '16:9')
  assert.equal(L.typeCaption(L.cardOf('tender_response'), 'pitch', false), 'up to 18 slides · 16:9 · pictures: none generated')
})

test('before the engine has said anything, Start marks the type\'s own size the default: a tender and Sent to read are A4 (UAT G6 8)', () => {
  const t = sizeStart({ format: 'pitch', deck_type: { id: 'tender_response', by: 'person', at: 't' } }, undefined, null)
  assert.deepEqual(sizeOn(t.app.innerHTML), ['a4'])
  assert.ok(pickerOf(t.app.innerHTML).includes('To print as a leave-behind (default)'))
  const r = sizeStart({ format: 'full', deck_type: { id: 'investor_seed', by: 'person', at: 't' } }, undefined, null)
  assert.deepEqual(sizeOn(r.app.innerHTML), ['a4'])
  const p = sizeStart({ format: 'pitch', deck_type: { id: 'agency_pitch', by: 'person', at: 't' } }, undefined, null)
  assert.deepEqual(sizeOn(p.app.innerHTML), ['16:9'])
  assert.equal(L.recipesOn({}), true)
  assert.equal(L.recipesOn({ run: { types: { recipes: false } } }), false)
})

test('schema: look.size refuses a canvas other than 16:9, 4:3 or a4', () => {
  const sz = schema.properties.look.properties.size
  assert.deepEqual(plain(sz.properties.canvas.enum), ['16:9', '4:3', 'a4'])
  assert.equal(sz.additionalProperties, false)
  assert.ok(!sz.properties.canvas.enum.includes('a5') && !sz.properties.canvas.enum.includes('16x9'))
  assert.ok(new RegExp(sz.properties.by.pattern).test('person'))
})

test('picking a type writes inputs.deck_type only; Not sure writes null and clears an answer to q_deck_type', () => {
  const m = mount({ inputs: { prompt: { text: 'x' } }, intake: { questions: [typeQ()] } })
  m.click({ dpick: 'creative_work' })
  assert.equal(m.writes.length, 1)
  const w = m.writes[0].obj as { inputs: { deck_type: { id: string; by: string; at: string } } }
  assert.deepEqual(Object.keys(w), ['inputs']); assert.deepEqual(Object.keys(w.inputs), ['deck_type'])
  assert.deepEqual([w.inputs.deck_type.id, w.inputs.deck_type.by], ['creative_work', 'person'])
  assert.ok(!Number.isNaN(Date.parse(w.inputs.deck_type.at)))
  m.click({ dpick: 'none' })
  assert.deepEqual(plain(m.writes[1].obj), { inputs: { deck_type: null } })
  const a = mount({ inputs: { prompt: {} }, intake: { questions: [typeQ()], answers: { q_deck_type: { option_id: 'credentials', at: 't' } } } })
  a.click({ dpick: 'none' })
  assert.deepEqual(plain(a.writes[0].obj), { inputs: { deck_type: null }, intake: { answers: { q_deck_type: null } } })
})

test('Build sets inputs.kind from the picked card', () => {
  const m = mount({ inputs: { prompt: { text: 'a line' }, kind: 'agency', deck_type: { id: 'investor_seed', by: 'person', at: 't' } }, upstream: { d1: briefDoc } })
  m.click({}, 'build')
  assert.equal((m.writes[0].obj as { inputs: { kind: string } }).inputs.kind, 'investor')
  const c = mount({ inputs: { prompt: { text: 'a line' }, kind: 'investor', deck_type: { id: 'creative_work', by: 'person', at: 't' } }, upstream: { d1: briefDoc } })
  c.click({}, 'build')
  assert.equal((c.writes[0].obj as { inputs: { kind: string } }).inputs.kind, 'agency')
})

test('changeSheet: free when every stage the new type needs is recorded, else names the new writing; pictures always kept', () => {
  const done = fixture('done')   // built as agency_pitch: inputs, storyline, territories and idea are done
  assert.deepEqual(plain(L.recordedStages(done)), ['a', 'b', 'c', 'd'])
  assert.equal(L.builtTypeOf(done), 'agency_pitch')
  const cred = L.changeSheet(done, 'credentials')!
  assert.equal(cred.free, true)
  assert.match(cred.line, /^Re-arranges \d+ slides as a credentials deck\. No new writing\. Pictures kept\.$/)
  const inv = L.changeSheet(done, 'investor_seed')!
  assert.deepEqual([inv.free, plain(inv.needs), inv.line], [false, ['i'], 'Needs new writing: the investor story. Pictures kept.'])
  // a run stopped after the storyline: the routes and the idea still need writing
  const early = { ...done, run: { ...done.run, stages: done.run.stages.map((x: { id: string; status: string }) => ({ ...x, status: ['inputs', 'storyline'].includes(x.id) ? 'done' : 'next' })) } }
  assert.equal(L.changeSheet(early, 'creative_work')!.line, 'Needs new writing: the routes, the idea and executions. Pictures kept.')
  assert.equal(L.changeSheet(early, 'credentials')!.free, true)
  // an investor run's storyline row is stage i
  const invRun = { ...early, deck: { ...done.deck, meta: { ...done.deck.meta, built_from: { ...done.deck.meta.built_from, type: 'investor_seed' } } } }
  assert.deepEqual(plain(L.recordedStages(invRun)), ['a', 'i'])
  assert.equal(L.changeSheet(invRun, 'agency_pitch')!.line, 'Needs new writing: the storyline, the routes, the idea and executions. Pictures kept.')
  assert.equal(L.changeSheet({}, 'credentials')!.line, 'Needs new writing: the requirements, the storyline. Pictures kept.')
  assert.equal(L.changeSheet(done, 'bogus'), null)
})

test('with a deck built, a different type shows the Change sheet first and writes only when confirmed', () => {
  const m = mount(fixture('done'))
  m.click({ go: 'start' })
  m.click({ dpick: 'investor_seed' })
  assert.equal(m.writes.length, 0)
  const sheet = /<div class="sheet" data-change-sheet[\s\S]*?<\/div><\/div>/.exec(m.app.innerHTML)?.[0] ?? ''
  assert.ok(sheet.includes('Change to Investor deck?'))
  assert.ok(sheet.includes('Needs new writing: the investor story. Pictures kept.'))
  assert.ok(sheet.includes('data-dconfirm="investor_seed"'))
  assert.ok(sheet.includes('Keep agency pitch'))
  m.click({ dcancel: '1' })
  assert.equal(m.app.innerHTML.includes('data-change-sheet'), false)
  m.click({ dpick: 'investor_seed' })
  assert.ok(m.app.innerHTML.includes('data-dconfirm="investor_seed">Yes, write it: change to investor deck</button>'))
  m.click({ dconfirm: 'investor_seed' })
  assert.equal(m.writes.length, 1)
  const dt = (m.writes[0].obj as { inputs: { deck_type: { id: string; confirmed_stages?: string[] } } }).inputs.deck_type
  assert.equal(dt.id, 'investor_seed')
  assert.deepEqual(plain(dt.confirmed_stages), ['i'], 'the yes to the new writing goes with the pick: the engine refuses the change without it')
  // the type it was built as is picked straight away: nothing changes
  const same = mount(fixture('done')); same.click({ go: 'start' }); same.click({ dpick: 'agency_pitch' })
  assert.equal(same.writes.length, 1)
})

test('Review shows the deck type as a chip with Change, which goes back to Start\'s picker', () => {
  const m = mount(fixture('done'))
  assert.match(m.app.innerHTML, /<span class="about-sum">Agency pitch · Built from: /, 'shut, the thin line names the type')
  m.click({ act: 'about' })   // deck-big-slide: the chip and Change sit in About this deck
  const chip = /<span class="tchip" data-type-chip>[\s\S]*?<\/button><\/span>/.exec(m.app.innerHTML)?.[0] ?? ''
  assert.ok(chip.includes('<span class="chip">Agency pitch</span>'))
  assert.ok(chip.includes('data-dchange="1">Change</button>'))
  m.click({ dchange: '1' })
  assert.ok(m.app.innerHTML.includes('<main class="start simple">'))
  assert.ok(m.app.innerHTML.includes('<div class="pkm open" data-pick-menu="type">'), 'Change opens the Type menu')
  // a type read from the brief says so, with the words it was read from
  const inf = fixture('done')
  inf.deck.meta.built_from.type = 'tender_response'
  inf.intake = { ...(inf.intake || {}), questions: [typeQ({ options: [{ id: 'tender_response', label: 'T', value: 'tender_response', origin: 'proposed', source: 'invitation to tender' }] })], answers: {} }
  const im = mount(inf); im.click({ act: 'about' })
  assert.ok(im.app.innerHTML.includes('Read as a tender response because: &quot;invitation to tender&quot;.'))
})


// ── UAT 2026-11-22 (deck leg): the gates, the changes and the pictures ──
test('after Edit or Retry at a gate, the next Approve still works, with the engine connected', async () => {
  for (const [name, edit, gate] of [['gate1', 'beats', 'storyline'], ['gate2', 'territories', 'territories']]) {
    const jobs: string[] = []
    const apiProxy = (_k: string, p: { task: string }) => { jobs.push(p.task); return Promise.resolve({ ok: true }) }
    const m = mount(fixture(name), () => Promise.resolve({ ok: true, json: () => Promise.resolve({ configured: true }) }), {}, { apiProxy })
    await new Promise(r => setTimeout(r, 0))
    m.click({ edit })
    const data = (m.win.__CLAN__ as { data: unknown })
    data.data = merge(data.data, m.writes[0].obj)   // what the store does with the put
    m.fire('clan:dataupdated', {})
    m.click({ retry: gate })   // deck-gate-edits (#264): with the engine connected, Ask opens the note, and Try again sends it with an id
    assert.ok(m.app.innerHTML.includes('data-retry-panel'), `${name}: the retry asks for a note first`)
    m.click({ retrySend: '1' })
    const ask = (m.writes[1].obj as { run: { gate_requests: { kind: string; id?: string }[] } }).run.gate_requests.at(-1)!
    assert.equal(ask.kind, 'retry')
    assert.match(String(ask.id), /^gr_/)
    data.data = merge(data.data, m.writes[1].obj)
    m.fire('clan:dataupdated', {})
    await new Promise(r => setTimeout(r, 0))
    assert.ok(jobs.includes('build_deck'), `${name}: the retry starts the next step`)
    if (name === 'gate2') m.click({ territory: (fixture(name).run.gate.territories[1] as { id: string }).id })
    const before = m.writes.length
    m.click({}, 'approve')
    assert.equal(m.writes.length, before + 1, `${name}: Approve writes the approval after an Edit and a Retry`)
    assert.match(m.writes[before].action, /^approve /)
  }
})

test('a run a write left bare (no stages) still draws, and Approve then says why instead of doing nothing', () => {
  const f = fixture('gate1')
  const m = mount(f)
  m.click({ edit: 'beats' })
  // a store that replaced run with just the request (what the UAT page behaved as): the screens must not throw
  const bare = { ...f, run: { ...(m.writes[0].obj as { run: Record<string, unknown> }).run, state: 'gate', gate: f.run.gate } }
  ;(m.win.__CLAN__ as { data: unknown }).data = bare
  assert.doesNotThrow(() => m.fire('clan:dataupdated', {}))
  assert.ok(m.app.innerHTML.includes('id="approve"'), 'the gate is still drawn')
  const before = m.writes.length
  m.click({}, 'approve')
  assert.ok(m.writes.length === before + 1 || m.toastEl.textContent.length > 0, 'Approve writes, or says why it cannot')
})

test('Shorter, Say it another way and Add the figure say plainly that they are not built yet, queue nothing, and an old ask is not called queued', () => {
  // package 64: nothing in the engine ever read change_requests, so "Queued for the next build" was false; package 65 writes review.edits
  const f = { ...fixture('done'), change_requests: [] as unknown[] }
  const m = mount(f)
  m.click({ go: 'review' })
  const slide = f.deck.order[3]
  m.click({ slide })
  assert.ok(m.app.innerHTML.includes('data-change="shorter"'), 'Ask for a change is under the slide picked')
  assert.doesNotMatch(m.app.innerHTML, /These apply the next time the deck is built/, 'no promise the engine does not keep')
  const before = m.writes.length
  for (const c of ['shorter', 'add_figure', 'rephrase']) {
    m.click({ change: c })
    assert.match(m.toastEl.textContent, /^Asking for a change is not built yet: nothing was queued and the slide stays as it is\./)
    assert.doesNotMatch(m.toastEl.textContent, /Queued|next time the deck is built/)
  }
  assert.equal(m.writes.length, before, 'nothing is written: no ask the engine would never read')
  const after = mount({ ...fixture('done'), change_requests: [{ slide, change: 'shorter', at: 't', status: 'waiting' }] })
  after.click({ go: 'review' })
  after.click({ slide })   // booth-plain: Ask for a change and what an earlier version recorded sit under the slide picked
  assert.match(after.app.innerHTML, /data-queued[^>]*>Asked for earlier, not made: Shorter\./)
  assert.doesNotMatch(after.app.innerHTML, /Queued for the next build/)
})

const PNG = 'data:image/png;base64,iVBORw0KGgo='
const deckHtml = `<html><body><section class="slide t-cover" id="s01"><figure class="pic" data-slot="picture" style="x"><img src="${PNG}" alt="a"></figure></section>
<section class="slide" id="s02"><figure class="pic" data-slot="picture"><img src="https://evil.example/x.png"></figure></section></body></html>`

test('the pictures a built deck.html carries are read by slide and slot; only inline images count', () => {
  assert.deepEqual(plain(L.picturesFromHtml(deckHtml)), { s01: { picture: PNG } })
  assert.deepEqual(plain(L.picturesFromHtml(null)), {})
  assert.deepEqual(plain(L.picturesFromHtml('<section id="s01"><figure data-slot="Bad Slot"><img src="data:image/png;base64,AAAA"></figure>')), {})
})

test('Review draws the slide\'s pictures and the picker shows thumbnails, once the engine hands over deck.html', async () => {
  const f = fixture('done') as Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
  const first = f.deck.order[0] as string
  const html = deckHtml.replace(/s01/g, first)
  f.production = { card: 'Production: 1 picked', source: { kind: 'upstream', name: 'production:x' }, fetch: { on: false, allow_list_empty: true }, look: { on: false },
    picks: [{ slot: `${first}.picture`, key: 'fset_01KB0000000000000000000002#master', label: 'Key visual', role: 'key_visual', from: 'relay', by: 'final', rights: 'generated', status: 'ready',
      eligible: [{ key: 'fset_01KB0000000000000000000002#master', label: 'Key visual', role: 'key_visual', reach: 'relay', rights: 'generated', status: 'ready' }] }] }
  const apiProxy = (_k: string, p: { task: string; input: { name?: string } }) =>
    Promise.resolve({ ok: true, data: { api: 'napkin.middleware/1', result: { name: p.input.name, media_type: 'text/html', data_b64: Buffer.from(html).toString('base64') } } })
  const m = mount(f, () => Promise.resolve({ ok: true, json: () => Promise.resolve({ configured: true }) }), {}, { apiProxy })
  await new Promise(r => setTimeout(r, 0))
  m.click({ go: 'review' })
  m.click({ slide: first })
  await new Promise(r => setTimeout(r, 10))
  // deck-picture-controls: on Review each picture is a button that opens its panel
  assert.match(m.app.innerHTML, /data-pics><button type="button" class="picbtn" data-picopen="s\d+\.picture" aria-expanded="false" aria-label="Change, replace or remove this picture"><img src="data:image\/png;base64,iVBORw0KGgo="/)
  assert.match(m.app.innerHTML, /data-prod-thumb/)
  assert.doesNotMatch(m.app.innerHTML, /evil\.example/)
})

test('the Start form names the client and the project from what the deck carries', () => {
  const up = {
    p: { app: 'production-tool', project: { title: "Hollow Oak 'Still'" } },
    b: { client: 'Hollow Oak Cider, a 140-year-old, orchard-grown brand' },   // no project name: the Production project's title is the project
    k: { client: 'A Kit Name', kit: { version: 1 } },
  }
  assert.deepEqual(plain(L.startDefaults({ upstream: up })), { client: 'Hollow Oak Cider', project: "Hollow Oak 'Still'", text: "A pitch deck for Hollow Oak Cider: Hollow Oak 'Still'." })
  assert.deepEqual(plain(L.startDefaults({})), { client: '', project: '', text: '' })
  assert.deepEqual(plain(L.startDefaults({ upstream: 'junk' })), { client: '', project: '', text: '' })
})

test('a deck made from Territories names the project too: the brief\'s short name, else the Territories title (live test T9)', () => {
  const brief = { client: 'Copperell Home Ltd, a household brand', project_name: 'Copperell Refill' }
  const terr = { title: 'Copperell Refill: routes', territories: [{ id: 't1' }], greenlit: [{ territory_id: 't1' }], crew: [{ id: 'cr_core' }] }
  assert.deepEqual(plain(L.startDefaults({ upstream: { t: terr, b: brief } })), { client: 'Copperell Home Ltd', project: 'Copperell Refill', text: 'A pitch deck for Copperell Home Ltd: Copperell Refill.' })
  assert.equal((plain(L.startDefaults({ upstream: { t: terr } })) as { project: string }).project, 'Copperell Refill: routes')
  // research only, the Territories document still under its app's name: the research's own name (campaign.name), never "Territories"
  const plainTerr = { ...terr, title: 'Territories' }, research = { campaign: { name: { value: 'Lúnasa 0.0 launch' } }, report: {} }
  assert.equal((plain(L.startDefaults({ upstream: { t: plainTerr, r: research } })) as { project: string }).project, 'Lúnasa 0.0 launch')
})

test('G3: the engine\'s own PDF is saved as it is (never printed again); without one the web deck is printed and a slow print is said plainly', async () => {
  const pdf = Buffer.from('%PDF-1.7 the deck')
  const file = { ok: true, status: 200, data: { api: 'napkin.middleware/1', task: 'fetch_deck_file', job: { id: 'j', state: 'done' }, change: null,
    result: { name: 'deck.pdf', media_type: 'application/pdf', data_b64: pdf.toString('base64') } } }
  const p = proxy(file)
  const sent: { kind: string; html: string; opts: unknown }[] = []
  const fx = fixture('export-ready')
  fx.exports = { ...fx.exports, pdf: { file: 'deck.pdf', bytes: 17 } }
  const m = mount(fx, undefined, {}, { apiProxy: p.apiProxy, exportDoc: ((kind: string, _n: string, html: string, opts?: unknown) => { sent.push({ kind, html, opts }); return Promise.resolve({ ok: true }) }) as never })
  m.click({ export: 'pdf' })
  await new Promise(r => setTimeout(r, 20))
  assert.deepEqual(plain(p.calls), [{ kind: 'middleware', task: 'fetch_deck_file', input: { name: 'deck.pdf' } }])
  assert.equal(sent.length, 1)
  assert.equal(sent[0].kind, 'pdf')
  assert.equal(sent[0].html, pdf.toString('base64'))
  assert.deepEqual(plain(sent[0].opts), { file: true })
  assert.equal(L.enginePdf({ pdf: { file: 'deck.pdf' } }, false), 'deck.pdf')
  assert.equal(L.enginePdf({ web: { file: 'deck.html' } }, false), '')
  assert.equal(L.enginePdf({ client_pdf: { file: 'client_deck.pdf' } }, true), 'client_deck.pdf')
  assert.ok(/PDF_SLOW_MS = 75000/.test(html) && /printing this deck took too long and was stopped/.test(html), 'a print past the host\'s deadline is said in plain words')
})

test('RT3: every download row hands the host a file it saves as it is (working and client PowerPoint and PDF, web deck, notes, coverage)', async () => {
  const pptx = Buffer.from('PK\u0003\u0004 a deck'), pdf = Buffer.from('%PDF-1.7 a deck'), web = Buffer.from('<!doctype html><section class="slide">S</section>')
  const files: Record<string, Buffer> = { 'deck.pptx': pptx, 'client_deck.pptx': pptx, 'deck.pdf': pdf, 'client_deck.pdf': pdf, 'deck.html': web,
    'client_deck.html': web, 'working_notes.md': Buffer.from('# Working notes\n\nOpen points.'), 'coverage.json': Buffer.from('{"rows":[]}') }
  const apiProxy = (_k: string, p: { task: string; input: Record<string, unknown> }) => {
    const name = String(p.input.name), f = files[name]
    return Promise.resolve(f ? { ok: true, status: 200, data: { api: 'napkin.middleware/1', task: 'fetch_deck_file', job: { id: 'j', state: 'done' }, change: null,
      result: { name, media_type: 'application/octet-stream', data_b64: f.toString('base64') } } } : { ok: false, status: 404, error: { type: 'no_file', message: 'no ' + name } })
  }
  const sent: { kind: string; name: string; body: string; opts: unknown }[] = []
  const fx = fixture('export-ready')
  fx.exports = { ...fx.exports, pdf: { file: 'deck.pdf' }, client_web: { file: 'client_deck.html' }, client_pptx: { file: 'client_deck.pptx' },
    client_pdf: { file: 'client_deck.pdf' }, notes: { file: 'working_notes.md' }, coverage: { file: 'coverage.json' } }
  const m = mount(fx, undefined, {}, { apiProxy, exportDoc: ((kind: string, name: string, body: string, opts?: unknown) => { sent.push({ kind, name, body, opts }); return Promise.resolve({ ok: true }) }) as never })
  // what the host's /export takes and saves without printing: pptx and a whole PDF (file: true) as base64 bytes, html and json as text
  const saved = (x: { kind: string; body: string; opts: unknown }) =>
    x.kind === 'pptx' || (x.kind === 'pdf' && (x.opts as { file?: boolean } | undefined)?.file) ? Buffer.from(x.body, 'base64') : Buffer.from(x.body)
  for (const key of ['pptx', 'client_pptx', 'pdf', 'client_pdf', 'web', 'client_web', 'notes', 'coverage']) {
    const before = sent.length
    m.click({ export: key })
    await new Promise(r => setTimeout(r, 20))
    assert.equal(sent.length, before + 1, key + ': one file goes to the host')
    const x = sent[before]
    assert.ok(['pptx', 'pdf', 'html', 'json'].includes(x.kind), key + ': a kind the host saves')
    assert.match(x.name, /^[\w.-]+$/, key + ': a plain file name')
    const out = saved(x)
    if (/pptx/.test(key)) assert.deepEqual([...out], [...pptx], key + ': the PowerPoint\'s own bytes')
    else if (/pdf/.test(key)) assert.deepEqual([...out], [...pdf], key + ': the engine\'s own PDF, never printed again')
    else assert.ok(out.length > 0, key + ': a file with something in it')
  }
  assert.ok(!/Export failed/.test(m.toastEl.textContent), 'no row failed')
})

test('the PowerPoint leaves the app frame through the host export, not a blob link the sandbox would not save', () => {
  assert.ok(!/a\.download\s*=\s*base\s*\+\s*'\.pptx'/.test(html), 'no blob download of the pptx in the frame')
  assert.ok(/exportDoc\('pptx', base, b64\(f\.bytes\)\)/.test(html), 'the pptx goes to clan.exportDoc')
})

// ── UAT round 3 (Harrowgate): the real deck's 19 pitch slides, as the engine wrote them ──────────────────────────────
// The fixture is the downloaded Deck document's presented slides and the evidence they cite (a fictional client).
const harrowgate = () => {
  const real = JSON.parse(readFileSync(new URL('../engine/deck/tests/fixtures/harrowgate/deck_pitch.json', root), 'utf8')) as Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
  const f = fixture('done') as Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
  return { ...f, deck: { ...f.deck, slides: real.slides, order: real.order, appendix_ids: [], appendix_count: 0, meta: { ...f.deck.meta, ...real.meta } }, evidence: real.evidence }
}
const ID = /\b(?:f|fi)_[A-Za-z0-9]{6,}|\b(?:brief|req):[A-Za-z0-9_.]+/

test('Review: every one of the 19 pitch slides is named by its own title in the rail; the repeated section is a small line, not the name', () => {
  const f = harrowgate()
  const m = mount(f)
  m.click({ go: 'review' })
  // one-booth: the number and the title on one line, then one small line: the status, then the section.
  // deck-rail-previews (package 32): no deck.html here, so each item leads with its sketch (shapes only, no words), then the same lines.
  const rail = [...m.app.innerHTML.matchAll(/<button class="thumb has-pv" data-slide="(s\d+)"[^>]*><span class="pv drawn" data-drawn="\1" data-form="\w+" data-tone="(?:dark|light)" title="[^"]*"><svg [^>]*>(?:<(?:rect|circle|path)\b[^>]*\/>)+<\/svg><\/span><span class="th-l"><span class="n">[^<]*<\/span><span class="t">([^<]*)<\/span><\/span><span class="th-s"><span class="st \w+">[^<]*<\/span>(?:<span class="sec">([^<]*)<\/span>)?<\/span><\/button>/g)]
  assert.equal(rail.length, 19)
  const names = rail.map(r => r[2].replace(/&#39;/g, "'"))
  assert.equal(new Set(names).size, 19, 'a name appears twice: ' + names.join(' | ')) // was: The real question x2, Insight x2, The work x4, How it runs x2, Timeline and investment x2
  assert.ok(rail.every(r => f.deck.slides[r[1]].title === r[2].replace(/&#39;/g, "'")), 'the name is the slide title')
  assert.equal(rail.filter(r => r[3]).length, 19)
  assert.ok(rail.some(r => r[3] === 'The work'), 'the section stays as the small line')
})

test('Full screen and Review show no evidence id: the sources are plain words', () => {
  const f = harrowgate()
  const m = mount(f)
  for (const id of f.deck.order as string[]) {
    m.click({ go: 'review' })
    m.click({ slide: id })
    m.click({ act: 'why' })
    const rv = m.app.innerHTML.replace(/<[^>]*>/g, ' ') // the words a person reads, not the attributes
    assert.ok(!ID.test(rv), `${id}: an id on Review: ${rv.slice(Math.max(0, rv.search(ID) - 150), rv.search(ID) + 60)}`)
    m.click({ act: 'fullscreen' })
    const pr = m.app.innerHTML.replace(/<[^>]*>/g, ' ')
    assert.ok(m.app.innerHTML.startsWith('<main class="present full"'), `${id}: Full screen`)
    assert.ok(!ID.test(pr), `${id}: an id in Full screen: ${ID.exec(pr)?.[0]}`)
  }
  m.click({ go: 'review' })
  m.click({ slide: 's05' })
  m.click({ act: 'why' })
  assert.match(m.app.innerHTML, /<div class="nsrc nsrc-research dsrc" data-src-card="f_[^"]+" data-src-tool="research">/, 'package 68: a research source, a card in Research’s identity')
  assert.match(m.app.innerHTML, /<div class="nsrc nsrc-brief dsrc" data-src-card="brief:[a-z_.]+" data-src-tool="brief"><span class="nsrc-tab" aria-hidden="true">[\s\S]*?Brief<\/span><button type="button" class="nsrc-main" data-src-open="brief:[a-z_.]+" title="Where this came from"><span class="nsrc-t">[A-Z][a-z ]+<\/span>/, 'a brief field, the brief’s manila tab, its name in words')
  m.click({ act: 'fullscreen' })   // package 59: Full screen opens on the slide Review shows, slide 5
  assert.match(m.app.innerHTML, /<span class="mono">5 \/ /)
  assert.match(m.app.innerHTML, /data-source>The (?:brief|research)/)
  const e = L.plainEvidence('f_X', { kind: 'research', text: 'positioning.claim.better_for_you.all_our_snacks_are_better_for_yo_33803a = All our snacks are better for you (as of 2026-11-23, confidence low)' })
  assert.deepEqual(plain(e), { where: 'The research', text: 'All our snacks are better for you' })
})

test('Review: a slide with more than four pictures lays them out in a grid so six storyboard frames all show', async () => {
  const f = harrowgate()
  const first = f.deck.order[0] as string
  const figs = [1, 2, 3, 4, 5, 6].map(i => `<figure class="pic" data-slot="shot_${i}"><img src="${PNG}" alt="a"></figure>`).join('')
  const html6 = `<html><body><section class="slide" id="${first}">${figs}</section></body></html>`
  const apiProxy = (_k: string, p: { task: string; input: { name?: string } }) =>
    Promise.resolve({ ok: true, data: { api: 'napkin.middleware/1', result: { name: p.input.name, media_type: 'text/html', data_b64: Buffer.from(html6).toString('base64') } } })
  const m = mount(f, () => Promise.resolve({ ok: true, json: () => Promise.resolve({ configured: true }) }), {}, { apiProxy })
  await new Promise(r => setTimeout(r, 0))
  m.click({ go: 'review' })
  m.click({ slide: first })
  await new Promise(r => setTimeout(r, 10))
  assert.match(m.app.innerHTML, /<div class="pimgs many" data-pics>/)
  assert.equal((m.app.innerHTML.match(/data-pic="shot_\d"/g) ?? []).length, 6)
  assert.match(html, /\.pimgs\.many\{display:grid/)
  assert.match(html, /function fitSlideText\(\)/) // the words step down until they sit above the foot of the slide (slides 11 and 12 ran off it)
})

// Brand Clan phase 2, lane C3 (mocks e1, e2): the Look card shows the Brand Clan the deck wears, says when it has a newer version, and
// re-themes only when a person presses Update look (attach update, or attach of another Brand Clan). The words stay the same.
const zeroFrozen = { name: 'Zero', kit: { version: 1 }, visual: { colours: [{ id: 'silver', hex: '#9AA7B1', role: 'other' }, { id: 'mint', hex: '#8FE0C8', role: 'accent' }, { id: 'ink', hex: '#1C2630', role: 'ink' }] } }
const bcTargets = [
  { app_id: 'ie.napkin.brand', document_id: 'bc-orig', title: 'Tidewell · Original', version: 3, held_version: null, attached: false, default: true, locked: false, swatches: ['#0B5E8A', '#EAF2F6', '#0F2433'], client: { id: 'c1', name: 'Tidewell' } },
  { app_id: 'ie.napkin.brand', document_id: 'bc-zero', title: 'Tidewell · Zero', version: 2, held_version: 1, attached: true, default: false, locked: false, swatches: ['#9AA7B1', '#7FD6BD', '#1C2630'], client: { id: 'c1', name: 'Tidewell' } },
  { app_id: 'ie.napkin.brief-maker', document_id: 'b1', title: 'A brief', version: null, attached: false, default: false, locked: false, swatches: [], client: null },
]

test('brandLook: the Brand Clan held, its newer version and the client\'s Brand Clans by name', () => {
  const b = L.brandLook({ upstream: { 'bc-zero': zeroFrozen } }, bcTargets)
  assert.deepEqual(plain(b.held), { id: 'bc-zero', name: 'Zero', version: 1, swatches: ['#9AA7B1', '#8FE0C8', '#1C2630'] })
  assert.equal(b.newer, 2)
  assert.equal(b.client, 'Tidewell')
  assert.deepEqual(plain(b.options.map(o => [o.name, o.version, o.default])), [['Original', 3, true], ['Zero', 2, false]])
  assert.equal(L.brandLook({ upstream: { 'bc-zero': { ...zeroFrozen, kit: { version: 2 } } } }, bcTargets).newer, null, 'held at the current version')
  assert.equal(L.brandLook({}, []).held, null)
  // just after an attach, before the page's data holds the frozen copy, the host's attached record says what is held
  const justAttached = L.brandLook({}, bcTargets)
  assert.deepEqual(plain(justAttached.held), { id: 'bc-zero', name: 'Zero', version: 1, swatches: ['#9AA7B1', '#7FD6BD', '#1C2630'] })
  assert.equal(justAttached.newer, 2)
  // a Brand Clan is the look row, never a library "Brand kit" line as well
  assert.equal(L.lookPanel({ upstream: { 'bc-zero': zeroFrozen }, inputs: { library: { enabled: true } } }).kits.brand, null)
})

const lookData = { inputs: { prompt: { client: 'Tidewell', project: 'Summer Zero pitch', text: 'A pitch.' }, kind: 'agency', format: 'pitch' }, upstream: { 'bc-zero': zeroFrozen } }
function bcFetch(posts: { url: string; body: string }[]) {
  return (url: string, init?: { method?: string; body?: string }) => {
    if (init?.method === 'POST') { posts.push({ url, body: init.body ?? '' }); return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true }) }) }
    if (String(url).endsWith('/attach-targets')) return Promise.resolve({ ok: true, json: () => Promise.resolve(bcTargets) })
    return Promise.resolve({ ok: false, json: () => Promise.resolve(null) })
  }
}
const tick = () => new Promise(r => setTimeout(r, 15))

test('the Look card: the Brand Clan the deck wears, the newer version notice, and the client\'s look winning (e1)', async () => {
  const posts: { url: string; body: string }[] = []
  const m = mount(lookData, bcFetch(posts))
  await tick()
  m.click({ menu: 'look' })   // deck-simple-page: the Look card is the Look menu
  const h = m.app.innerHTML
  assert.match(h, /data-brand-look/)
  assert.match(h, /Tidewell · Zero<\/div>/)
  assert.match(h, /Brand Clan · built with v1 <span class="sw"><i style="background:#9AA7B1"><\/i>/)
  assert.match(h, /<b>Zero has a newer version, v2\.<\/b> This deck keeps its look until you press Update look\. The words stay the same\./)
  assert.match(h, /Tidewell’s look wins over your agency’s\. A look never changes what a slide says\./)
  assert.equal(posts.length, 0, 'nothing changes until a person presses')
})

test('UAT G5: the Look menu asks again when the host refused its first ask, and says a look never changes the words once', async () => {
  let asked = 0
  const fetchImpl = (url: string) => {
    if (String(url).endsWith('/attach-targets')) { asked++; return Promise.resolve(asked === 1 ? { ok: false, json: () => Promise.resolve(null) } : { ok: true, json: () => Promise.resolve(bcTargets) }) }
    return Promise.resolve({ ok: false, json: () => Promise.resolve(null) })
  }
  const m = mount({ inputs: lookData.inputs }, fetchImpl)
  await new Promise(r => setTimeout(r, 800))
  m.click({ menu: 'look' })
  const h = m.app.innerHTML
  assert.ok(asked >= 2, 'a refused ask is asked again')
  assert.match(h, /Tidewell · Zero<\/div>/)
  assert.doesNotMatch(h, /No look to choose yet/)
  assert.equal((h.match(/A look never changes what a slide says\./g) || []).length, 1)
  // an empty first answer (the new deck's desk not known yet) is asked again as well
  let n2 = 0
  const late = mount({ inputs: lookData.inputs }, (url: string) => String(url).endsWith('/attach-targets')
    ? (n2++, Promise.resolve({ ok: true, json: () => Promise.resolve(n2 === 1 ? [] : bcTargets) })) : Promise.resolve({ ok: false, json: () => Promise.resolve(null) }))
  await new Promise(r => setTimeout(r, 800))
  late.click({ menu: 'look' })
  assert.match(late.app.innerHTML, /Tidewell · Zero<\/div>/)
  // while the host has not answered yet, the menu says it is reading, not that there is no look
  const slow = mount({ inputs: lookData.inputs }, (url: string) => String(url).endsWith('/attach-targets') ? new Promise(() => {}) : Promise.resolve({ ok: false, json: () => Promise.resolve(null) }))
  await tick()
  slow.click({ menu: 'look' })
  assert.match(slow.app.innerHTML, /data-look-reading/)
  assert.doesNotMatch(slow.app.innerHTML, /No look to choose yet/)
})

test('Update look (e2): the menu lists each look with its swatches; the newer version is an attach update, another look an attach', async () => {
  const posts: { url: string; body: string }[] = []
  const m = mount(lookData, bcFetch(posts))
  await tick()
  m.click({ menu: 'look' })
  m.click({ bclook: 'open' })
  const h = m.app.innerHTML
  assert.match(h, /Re-theme this deck with/)
  assert.match(h, /Original <small>· default v3<\/small><\/span><span class="sw"><i style="background:#0B5E8A">/)
  assert.match(h, /data-bcpick="bc-zero" checked/)
  assert.match(h, /Same words, new colours, type and logo\./)
  m.click({ bclook: 'apply' })
  await tick()
  assert.equal(posts.length, 1)
  assert.match(posts[0].url, /\/attach\/update$/)
  assert.deepEqual(JSON.parse(posts[0].body), { document_id: 'bc-zero' })
  assert.match(m.toastEl.textContent, /Look updated to Zero v2\. The next build wears it; the words stay the same\./)
  await tick()
  // another look: attach replaces the one held
  m.click({ bclook: 'open' })
  m.change({ bcpick: 'bc-orig' })
  assert.match(m.app.innerHTML, /data-bcpick="bc-orig" checked/)
  m.click({ bclook: 'apply' })
  await tick()
  assert.equal(posts.length, 2)
  assert.match(posts[1].url, /\/attach$/)
  assert.deepEqual(JSON.parse(posts[1].body), { document_id: 'bc-orig' })
})

test('Cancel leaves the deck as it is; the same Brand Clan at its current version is not re-attached', async () => {
  const posts: { url: string; body: string }[] = []
  const m = mount({ ...lookData, upstream: { 'bc-zero': { ...zeroFrozen, kit: { version: 2 } } } }, bcFetch(posts))
  await tick()
  assert.doesNotMatch(m.app.innerHTML, /has a newer version/)
  m.click({ bclook: 'open' })
  m.click({ bclook: 'cancel' })
  assert.doesNotMatch(m.app.innerHTML, /Re-theme this deck with/)
  m.click({ bclook: 'open' })
  m.click({ bclook: 'apply' })
  await tick()
  assert.equal(posts.length, 0)
  assert.match(m.toastEl.textContent, /already wears Zero v2/)
  // never a dead end: the person is told how to put it on the slides (UAT 2026-11-26)
  assert.match(m.toastEl.textContent, /Build deck on Start/)
})

test('a new deck starts on the client\'s default Brand Clan; a deck with words in it is never re-linked', async () => {
  const none = bcTargets.map(t => ({ ...t, attached: false, held_version: null }))
  const fetchWith = (posts: { url: string; body: string }[]) => (url: string, init?: { method?: string; body?: string }) => {
    if (init?.method === 'POST') { posts.push({ url, body: init.body ?? '' }); return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true }) }) }
    if (String(url).endsWith('/attach-targets')) return Promise.resolve({ ok: true, json: () => Promise.resolve(none) })
    return Promise.resolve({ ok: false, json: () => Promise.resolve(null) })
  }
  const posts: { url: string; body: string }[] = []
  mount({ inputs: { prompt: { client: 'Tidewell', project: 'P', text: '' }, kind: 'agency', format: 'pitch' } }, fetchWith(posts))
  await tick(); await tick()
  assert.deepEqual(posts.map(p => [p.url.replace(/^clan:\/\/localhost/, ''), JSON.parse(p.body).document_id]), [['/attach', 'bc-orig']])
  const begun: { url: string; body: string }[] = []
  mount({ inputs: { prompt: { client: 'Tidewell', project: 'P', text: 'A summer pitch for Zero.' }, kind: 'agency', format: 'pitch' } }, fetchWith(begun))
  await tick(); await tick()
  assert.equal(begun.length, 0)
})

// ── UAT round 4 (a01c5e33): the engine check answering late, failing, or a Build pressed before it answered ──
/** A host whose clan://middleware answers only when the test says (resolve) or fails (reject); each call is a new pending answer. */
function lateMiddleware() {
  const pending: { resolve: (v: unknown) => void; reject: (e: unknown) => void }[] = []
  const fetchImpl = (url: string) => String(url).endsWith('/middleware')
    ? new Promise((resolve, reject) => pending.push({ resolve, reject }))
    : Promise.resolve({ ok: false, json: () => Promise.resolve(null) })
  const answer = (configured: boolean) => pending.shift()!.resolve({ ok: true, json: () => Promise.resolve({ configured }) })
  const fail = () => pending.shift()!.reject(new Error('host not ready'))
  return { fetchImpl, answer, fail, pending }
}
const startData = () => ({ inputs: { prompt: { client: 'C', project: 'P', text: 'A deck for Copperell.' }, kind: 'agency', format: 'pitch' } })
const startForm = { client: { value: 'C' }, project: { value: 'P' }, agency: { value: '' }, ptext: { value: 'A deck for Copperell.' } }

test('while the engine has not answered, Build deck is disabled and says it is connecting', async () => {
  const h = lateMiddleware()
  const m = mount(startData(), h.fetchImpl, startForm, { timers: true })
  await settle()
  assert.match(m.app.innerHTML, /id="build"[^>]*disabled[^>]*>Build deck/)
  assert.match(m.app.innerHTML, /Connecting to the deck builder…/)
  assert.doesNotMatch(m.app.innerHTML, /Live building needs the deck builder/)
  h.answer(true); await settle()   // applied the moment it comes (round 4: the footer kept 'needs the deck builder' ~12 s)
  assert.doesNotMatch(m.app.innerHTML, /id="build"[^>]*disabled/)
  assert.doesNotMatch(m.app.innerHTML, /data-mw-line/, 'connected: the foot says nothing more than its estimate')
})

test('a Build pressed before the engine answered starts the moment it is on, never skipped', async () => {
  const h = lateMiddleware()
  const p = proxy(reply('queued'))
  const m = mount(startData(), h.fetchImpl, startForm, { apiProxy: p.apiProxy, timers: true })
  await settle()
  m.click({}, 'build')
  await settle()
  assert.deepEqual(m.writes.map(w => w.action), ['start deck'])
  assert.equal(p.calls.length, 0)
  assert.match(m.toastEl.textContent, /build starts as soon as it answers/)
  assert.match(m.app.innerHTML, /Connecting to the deck builder…/)   // round 4: "Not connected to this document yet", for 26 minutes
  h.answer(true); await settle()
  assert.deepEqual(p.calls.map(c => c.task), ['build_deck'])
})

test('a failed engine check is tried again with backoff, and the page says so', async () => {
  const h = lateMiddleware()
  const m = mount(startData(), h.fetchImpl, startForm, { timers: true })
  await settle()
  h.fail(); await settle()
  assert.match(m.app.innerHTML, /Cannot reach the deck builder yet\. Trying again in 1 s\./)
  const retry = m.timers.find(t => t.ms === 1000)
  assert.ok(retry, 'a retry is waiting')
  retry!.fn(); await settle()
  assert.equal(h.pending.length, 1, 'asked again')
  h.answer(true); await settle()
  assert.doesNotMatch(m.app.innerHTML, /data-mw-line|Cannot reach/)
})

test('UAT round 4 F37: Approve before the engine answered keeps the decision and starts the next step once it is on', async () => {
  const h = lateMiddleware()
  const p = proxy(reply('queued'))
  const m = mount(buildData(gateRun()), h.fetchImpl, {}, { apiProxy: p.apiProxy, timers: true })
  await settle()
  m.click({}, 'approve')
  await settle()
  assert.equal(m.writes.length, 1)
  assert.deepEqual(Object.keys(m.writes[0].obj.run as object).sort(), ['approvals', 'decisions'], 'only the decision: the engine writes the rest')
  assert.equal(p.calls.length, 0)
  assert.match(m.toastEl.textContent, /next step starts as soon as it answers/)
  h.answer(true); await settle()
  assert.deepEqual(p.calls.map(c => c.task), ['build_deck'])
})

test('UAT round 4 F37: after a reload, a gate approved but never picked up starts once the engine is on', async () => {
  const first = mount(buildData(gateRun()), middleware(true), {}, { apiProxy: () => new Promise(() => {}), timers: true })   // approved; the engine never answers
  await settle()
  first.click({}, 'approve')
  await settle()
  const approved = gateRun() as Record<string, unknown>
  Object.assign(approved, first.writes[0].obj.run as object)   // the document as the reload reads it: the gate still open, its approval kept
  const h = lateMiddleware()
  const p = proxy(reply('queued'))
  mount(buildData(approved), h.fetchImpl, {}, { apiProxy: p.apiProxy, timers: true })
  await settle()
  assert.equal(p.calls.length, 0)
  h.answer(true); await settle()
  assert.deepEqual(p.calls.map(c => c.task), ['build_deck'], 'round 4: "Waiting for the deck builder · Not connected", across reloads')
  const q = proxy(reply('queued'))
  mount(buildData(gateRun()), middleware(true), {}, { apiProxy: q.apiProxy, timers: true })   // a gate not yet approved: nothing starts
  await settle()
  assert.equal(q.calls.length, 0)
})

test('with no host to ask, the page keeps its honest "needs the deck builder"', () => {
  const m = mount(startData())
  assert.match(m.app.innerHTML, /Live building needs the deck builder/)
  assert.doesNotMatch(m.app.innerHTML, /id="build"[^>]*disabled/)
})

// ── UAT round 4 F26 (again): research the BRIEF had linked reaches the deck as the deck's own members, in data.projection ──
// Real-shaped from the UAT documents (Copperell, fictional): doc-ie-napkin-deck-maker-77976b58 (a brief-only deck) and the deck made from
// the Production project. Each carries the brief upstream with no research of its own, and the research as projection.pins (221 and 96).
const uatBrief = { project_name: 'Copperell Refill', client: 'Copperell Home Ltd', objectives: 'Sell the starter bottle', audience: 'Renters 22 to 35',
  single_minded_proposition: 'Watch one tablet fizz.', mandatories: ["Include 'Keep out of reach of children. Read the label before use.'"], insight: 'She suspects she pays for the scent.' }
const uatProjection = { built_from: { built_at: '2026-11-24 11:30:04+00:00' }, findings: {},
  pins: { f_00A9B1FB70AB47229F2E1658: { as_of: '2026-08-11', confidence: 'low', entity: 'brand/smol', key: 'positioning.claim' },
          f_0889402DA05DC7323D6461A9: { as_of: '2026-03-03', confidence: 'medium', entity: 'category/household.laundry_cleaning', key: 'regulation.restriction' } } }

test('UAT round 4 F26: a brief-only deck counts the research the brief linked (the deck\'s projection), as the engine does', () => {
  const data = { upstream: { 'f45380aa': uatBrief }, projection: uatProjection }
  const u = L.upstreamSummary(data)
  assert.ok(u.research, 'round 4: "No research brought in" while CHECKED said brief+research')
  const bf = L.builtFrom({}, data.upstream, [], null, data.projection)
  assert.equal(bf.tier, 'brief+research')
  const d = L.describeBuiltFrom(bf, false)
  assert.equal(d.line, 'Built from: the brief, the research')
  assert.ok(!d.missing.includes('No research brought in'))
  const m = mount({ inputs: { prompt: { client: 'Copperell', project: 'Copperell Refill', text: '' } }, ...data })
  assert.match(m.app.innerHTML, /data-src-toggle="research" data-src-kind="research"><span class="ubox" aria-hidden="true">✓<\/span>Research/, 'deck-simple-page: the Using row has the research the brief linked')
})

test('UAT round 4 F26: a deck made from a Production project counts it too, with every place saying the same', () => {
  const data = { upstream: { 'doc-prod': prodDoc({ upstream: { 'doc-brief': uatBrief } }) }, projection: uatProjection }
  const bf = L.builtFrom({}, data.upstream, [], null, data.projection)
  assert.equal(bf.tier, 'brief+research')
  assert.equal(L.describeBuiltFrom(bf, false).line, 'Built from: the brief, the research, the Production project')
  const m = mount({ inputs: { prompt: { client: 'Copperell', project: 'Copperell Refill', text: '' } }, ...data })
  assert.doesNotMatch(m.app.innerHTML, /No research brought in/)
})

test('a projection with no pins and no usable findings is not research', () => {
  assert.equal(L.upstreamSummary({ upstream: { b: uatBrief }, projection: { findings: {}, pins: {} } }).research, null)
  assert.equal(L.upstreamSummary({ upstream: { b: uatBrief }, projection: { findings: { f1: { status: 'rejected' } }, pins: {} } }).research, null)
})

test('the Look card picks up a Brand Clan published while the deck is open, without a reload (A33)', async () => {
  let current = bcTargets.map(t => (t.document_id === 'bc-zero' ? { ...t, version: 1 } : t))
  const fetchImpl = (url: string) => String(url).endsWith('/attach-targets')
    ? Promise.resolve({ ok: true, json: () => Promise.resolve(current) })
    : Promise.resolve({ ok: false, json: () => Promise.resolve(null) })
  const m = mount(lookData, fetchImpl)
  await tick()
  m.click({ menu: 'look' })
  assert.doesNotMatch(m.app.innerHTML, /has a newer version/)
  const poll = m.win.__deckBrandPoll as () => Promise<boolean>
  assert.equal(await poll(), false, 'nothing new: the page is not re-rendered')
  current = bcTargets
  assert.equal(await poll(), true)
  assert.match(m.app.innerHTML, /<b>Zero has a newer version, v2\.<\/b>/)
})

// ── UAT round 4 blocker 2: a brief-only deck named no project, so the cover read "Copperell Home Ltd:" and the exports "Project.pptx" ──
test('Start takes the project name from the brief a deck was spun off from, before a Production project\'s title (acceptance A62)', () => {
  const brief = { client: 'Copperell Home Ltd, launching Copperell Refill.', project_name: 'Copperell Refill', objectives: 'Sell the starter bottle' }
  const research = { campaign: { name: 'Copperell research' }, report: {}, selection: {} }
  const d = plain(L.startDefaults({ upstream: { r: research, b: brief } })) as { client: string; project: string; text: string }
  assert.equal(d.client, 'Copperell Home Ltd')
  assert.equal(d.project, 'Copperell Refill')
  assert.equal(d.text, 'A pitch deck for Copperell Home Ltd: Copperell Refill.')
  assert.equal((plain(L.startDefaults({ upstream: { b: brief, p: prodDoc() } })) as { project: string }).project, 'Copperell Refill')
})

test('an export never takes its file name from a placeholder project', async () => {
  const deckHtml = '<!doctype html><html><body><section class="slide">Copperell</section></body></html>'
  const file = { ok: true, status: 200, data: { api: 'napkin.middleware/1', task: 'fetch_deck_file', job: { id: 'j', state: 'done' }, change: null,
    result: { name: 'deck.html', media_type: 'text/html', data_b64: Buffer.from(deckHtml).toString('base64') } } }
  const p = proxy(file)
  const sent: { kind: string; name: string }[] = []
  const fx = fixture('export-ready') as Record<string, Record<string, Record<string, unknown>>>
  fx.deck.meta = { ...fx.deck.meta, project: '[Project]', client: 'Copperell Home Ltd' }
  const m = mount(fx, undefined, {}, { apiProxy: p.apiProxy, exportDoc: (kind, name) => { sent.push({ kind, name }); return Promise.resolve({ ok: true }) } })
  m.click({ export: 'pdf' })
  await new Promise(r => setTimeout(r, 20))
  assert.equal(sent[0].name, 'Copperell-Home-Ltd')   // round 4: "Project.pdf"
})

// ── acceptance A30 and A32 ──
test('A30: the stronger-with line leaves out what the deck already brings', () => {
  const brief = { objectives: 'Sell the starter bottle', budget_and_scope: '£200k excluding VAT, media included', mandatories: ['Logo top right'] }
  assert.equal(L.typeHints('agency_pitch', { upstream: { b: brief } }).line, '')   // brief and budget brought in: nothing to ask for
  const noBudget = { ...brief, budget_and_scope: '' }
  assert.equal(L.typeHints('agency_pitch', { upstream: { b: noBudget } }).line, 'To make this one stronger, bring: the budget')
  assert.equal(L.typeHints('agency_pitch', { upstream: {} }).line, 'To make this one stronger, bring: the brief and the budget')
  const prodCarried = { upstream: { p: prodDoc({ upstream: { b: brief } }) } }
  assert.equal(L.typeHints('agency_pitch', prodCarried).line, '')   // a Production project carries the brief whole
  const m = mount({ inputs: { prompt: { client: 'Copperell', project: 'Copperell Refill', text: 'x' } }, upstream: { b: brief } })
  assert.doesNotMatch(m.app.innerHTML, /To make this one stronger/)
})

// ── acceptance A32 and A62: the deck from the Production project ──
test('A32: a brief whose client field is a sentence still names the client', () => {
  assert.equal(L.clientName('Copperell Home Ltd is launching Copperell Refill: a ribbed amber glass spray bottle with a copper cap, made to keep for life.'), 'Copperell Home Ltd')
  assert.equal(L.clientName('To confirm: Lumen Water (the utility), Dublin'), 'Lumen Water')
  assert.equal(L.clientName('x'.repeat(90)), '')
  const brief = { client: 'Copperell Home Ltd is launching Copperell Refill: a ribbed amber glass spray bottle.', objectives: 'o', project_name: 'Copperell Refill' }
  assert.equal(L.startDefaults({ upstream: { b: brief } }).client, 'Copperell Home Ltd')
})

test('A62: the brief\'s project name comes before a Production project\'s working title, which never keeps "· Territories N"', () => {
  const prod = { app: 'production-tool', project: { title: 'Copperell Refill · Territories 3' } }
  assert.equal(L.startDefaults({ upstream: { p: prod, b: { objectives: 'o', project_name: 'Copperell Refill' } } }).project, 'Copperell Refill')
  assert.equal(L.startDefaults({ upstream: { p: prod } }).project, 'Copperell Refill')
  assert.equal(L.startDefaults({ upstream: { p: { ...prod, project: { title: 'Lumen Water launch' } } } }).project, 'Lumen Water launch')
})

// ── deck-beat-editor: the person edits the storyline's beats at gate 1 (owner approved the mock, 2026-11-25) ──
const BASE = 'a'.repeat(64)
const storyRun = (extra: Record<string, unknown> = {}) => {
  const r = gateRun() as Record<string, unknown> & { gate: Record<string, unknown> }
  return { ...r, gate: { ...r.gate, more_beats: undefined, editable: true, base: BASE, beats: [
    { n: '01', key: 'reframe', title: 'Refill wins by being wanted.', src: 'Cites research · 9 refs', basis: 'research', words: 'agents' },
    { n: '02', key: 'barrier', title: 'Doubt holds refill back.', src: 'Cites research, requirements · 7 refs', basis: 'research', words: 'agents',
      carries: [{ id: 'r3', text: 'No germ-kill claim until the lab report', to: 'the guardrails slide' }] },
    { n: '03', key: 'proposition', title: 'One tablet, a shake.', src: 'No source: our proposal', basis: 'proposal', words: 'agents' },
  ] }, ...extra }
}
type StoryWrite = { run: { storyline_edit: { base: string; beats: { key: string | null; title: string; words: string }[] } | null } & Record<string, unknown> }
const storyOfWrite = (w: { obj: Record<string, unknown> }) => (w.obj as StoryWrite).run.storyline_edit

test('beat editor: a gate the engine marks editable is the storyline to edit; any other gate 1 is drawn as before', () => {
  assert.equal(L.storyView(gateRun()), null)   // no editable flag, no base: the read-only beats (the gate-1 golden holds them)
  assert.equal(L.storyView({ ...storyRun(), gate: { ...storyRun().gate, base: 'nope' } }), null)
  const v = L.storyView(storyRun())
  assert.deepEqual(plain(v.beats.map((b: { key: string }) => b.key)), ['reframe', 'barrier', 'proposition'])
  assert.deepEqual(plain([v.changed, v.stale, v.mine]), [false, false, 0])
  assert.equal(v.beats[1].carries[0].to, 'the guardrails slide')
})

test('beat editor: the saved storyline is shown when it was made against this storyline, never when against another', () => {
  const saved = { base: BASE, beats: [{ key: 'barrier', title: 'Doubt holds refill back.' }, { key: null, title: 'My own point.' }, { key: 'reframe', title: 'Refill is seen working.' }] }
  const v = L.storyView(storyRun({ storyline_edit: saved }))
  assert.deepEqual(plain(v.beats.map((b: { key: string | null; words: string }) => [b.key, b.words])), [['barrier', 'agents'], [null, 'yours'], ['reframe', 'yours']])
  assert.deepEqual(plain([v.changed, v.mine, v.stale]), [true, 1, false])
  assert.equal(L.beatSource(v.beats[2]), 'Your words · evidence kept: research · 9 refs')   // owner: a reworded beat keeps its evidence
  assert.equal(L.beatSource(v.beats[1]), 'Your words · no source yet')
  const stale = L.storyView(storyRun({ storyline_edit: { ...saved, base: 'b'.repeat(64) } }))
  assert.deepEqual(plain([stale.changed, stale.stale]), [true, true])   // UAT #66: carried onto the new storyline, never dropped
  const none = L.storyView(storyRun({ storyline_edit: { base: 'b'.repeat(64), beats: [{ key: 'reframe', title: 'Refill wins by being wanted.', words: 'agents' }] } }))
  assert.deepEqual(plain([none.changed, none.stale]), [false, true])   // nothing of theirs to carry: the new storyline as it is
})

test('UAT #66: a file attached at the storyline sign-off rewrites the storyline; the person\'s words are carried onto it, with a warning', () => {
  const old = { base: 'b'.repeat(64), proposition: 'Refill, made to keep.', beats: [
    { key: 'proposition', title: 'One tablet, one shake, no plastic.', words: 'yours' },
    { key: 'gone', title: 'A beat the new storyline lacks.', words: 'agents' },
    { key: 'kept_mine', title: 'My words on a section that is gone.', words: 'yours' },
    { key: null, title: 'My own point.', words: 'yours' },
    { key: 'reframe', title: 'Old agents words.', words: 'agents' }] }
  const v = L.storyView(storyRun({ storyline_edit: old }))
  assert.equal(v.stale, true)
  assert.deepEqual(plain(v.beats.map((b: { key: string | null; title: string; words: string }) => [b.key, b.title, b.words])), [
    ['proposition', 'One tablet, one shake, no plastic.', 'yours'],
    [null, 'My words on a section that is gone.', 'yours'],
    [null, 'My own point.', 'yours'],
    ['reframe', 'Refill wins by being wanted.', 'agents'],   // the new storyline's words where the person kept the agents'
    ['barrier', 'Doubt holds refill back.', 'agents']])   // what the new storyline adds is shown
  assert.equal(v.prop, 'Refill, made to keep.')
  assert.equal(v.changed, true)
  const saved = L.storyPatch(v, 'You', 't').storyline_edit
  assert.equal(saved.base, BASE, 'Approve saves the carried edit against the storyline shown')
  const page = html.slice(html.indexOf('function storyNow('), html.indexOf('function copyBeat('))
  assert.match(page, /Your words are carried onto it: check them, then approve/)
})

test('RT1 40: Write the rest fresh is offered only with the build the engine names, and pressing it without one writes nothing', () => {
  const row = html.slice(html.indexOf('function continueRow('), html.indexOf('function stopCaption('))
  assert.match(row, /\(seg \? '<button type="button" class="btn tall" data-fresh-rest="1">Write the rest fresh<\/button>' : ''\)/)
  const go = html.slice(html.indexOf('if (a.freshRest)'), html.indexOf('if (a.retry && !s.run.gate)'))
  assert.ok(go.indexOf("Nothing to write again") < go.indexOf("put(fp"), 'no segment: nothing is written or built')
})

test('RT1 22: a beat of the person\'s own the engine kept (key null) stays in the storyline shown and in the next approve', () => {
  const r = storyRun()
  const beats = [...(r.gate.beats as Record<string, unknown>[]), { n: '04', key: null, title: 'Who would pick up the phone on day one.', src: 'Your words · no source yet', basis: 'yours', words: 'yours' }]
  const v = L.storyView({ ...r, gate: { ...r.gate, beats } })
  assert.deepEqual(plain(v.beats.map((b: { key: string | null; words: string }) => [b.key, b.words])), [['reframe', 'agents'], ['barrier', 'agents'], ['proposition', 'agents'], [null, 'yours']])
  assert.deepEqual(plain([v.changed, v.stale]), [false, false])   // what the engine holds is not a change of the person's to save
  const moved = { ...v, beats: [v.beats[3], v.beats[0], v.beats[1], v.beats[2]] }
  assert.deepEqual(plain(L.storyPatch(moved, 'You', 't').storyline_edit.beats[0]), { key: null, title: 'Who would pick up the phone on day one.', words: 'yours' })
})

test('RT1 22: asking the agents to rewrite around the edits spends the saved edit, and Approve meanwhile says why it waits', () => {
  const ask = html.slice(html.indexOf('function sendAsk('), html.indexOf('function lineupBody('))
  assert.match(ask, /kind === 'edit' && gid === 'storyline'\) req\.storyline_edit = null/)
  assert.match(html, /The agents are still rewriting the storyline around your edits\. Approve once the new storyline is here/)
})

test('beat editor: the patch is the person\'s beats with whose words they are, null once it is the agents\' again, refused when empty', () => {
  const v = L.storyView(storyRun())
  assert.deepEqual(plain(L.storyPatch(v, 'You', 't')), { storyline_edit: null })
  const moved = { ...v, beats: [v.beats[2], { ...v.beats[0], title: 'Refill is  seen working. ' }] }
  assert.deepEqual(plain(L.storyPatch(moved, 'You', 't')), { storyline_edit: { base: BASE, by: 'You', at: 't', beats: [
    { key: 'proposition', title: 'One tablet, a shake.', words: 'agents' }, { key: 'reframe', title: 'Refill is seen working.', words: 'yours' }] } })
  assert.equal(L.storyPatch({ ...v, beats: [] }, 'You', 't'), null)
  assert.equal(L.storyPatch({ ...v, beats: [{ ...v.beats[0], title: '  ' }] }, 'You', 't'), null)
  assert.equal(L.storyPatch({ ...v, beats: [{ ...v.beats[0], title: 'x'.repeat(L.BEAT_MAX + 1) }] }, 'You', 't'), null)
})

test('beat editor: reword in place; Approve is off with its reason while writing; each change writes only run.storyline_edit', async () => {
  const ed = { textContent: '' }
  const m = mount(buildData(storyRun()), undefined, { beatEd: ed })
  let h = m.app.innerHTML
  assert.ok(h.includes('data-beat-edit="0"') && h.includes('data-beat-add="1"') && h.includes('Your storyline has <b>3 beats</b>'))
  assert.ok(h.includes('This deck aims at 10 slides. Beats you add stay in the story: they are never moved to the appendix, even at 11 or 12 slides'))   // owner answer 2; G3 12: the type's target, not its 12-slide cap
  assert.ok(!h.includes('12-slide cap'))
  assert.match(h, /id="approve">Approve and continue</)
  assert.match(h, /data-beat-reset="1" disabled>/)
  assert.match(h, /data-edit="beats" disabled>Ask the agents to rewrite around my edits</)
  m.click({ beatEdit: '0' })
  h = m.app.innerHTML
  assert.match(h, /<div class="ined" id="beatEd" role="textbox" aria-label="Write beat 1"/)
  assert.match(h, /id="approve" disabled>/)
  assert.ok(h.includes('Finish the beat you are writing (⌘↵) before you approve.'))
  m.click({}, 'approve')
  assert.equal(m.writes.length, 0, 'nothing is approved while a beat is being written')
  ed.textContent = '   '
  m.click({ beatDone: '0' })
  assert.ok(m.app.innerHTML.includes('A beat needs words. Esc puts back what was there.'))
  assert.equal(m.writes.length, 0)
  ed.textContent = 'Refill wins by being seen   working.'
  m.click({ beatDone: '0' })
  assert.equal(m.writes.length, 1)
  assert.equal(m.writes[0].action, 'edit storyline: beat 1 reworded')
  assert.deepEqual(Object.keys(m.writes[0].obj), ['run'])
  assert.deepEqual(Object.keys((m.writes[0].obj as StoryWrite).run), ['storyline_edit'])   // the gate is never in the patch (A31: it survives)
  assert.deepEqual(plain(storyOfWrite(m.writes[0])!.beats[0]), { key: 'reframe', title: 'Refill wins by being seen working.', words: 'yours' })
  assert.ok(m.app.innerHTML.includes('Saving…'))
  await new Promise(r => setTimeout(r, 5))
  h = m.app.innerHTML
  assert.ok(h.includes('Saved: beat 1 reworded. Your storyline is in the document; Approve builds from it.'))
  assert.ok(h.includes('Your words · evidence kept: research · 9 refs'))
  assert.match(h, /id="approve">Approve my storyline and continue</)
})

test('beat editor: move, take out (a mandatory warns and says where it moves), add, undo and reset', () => {
  const ed = { textContent: '' }
  const m = mount(buildData(storyRun()), undefined, { beatEd: ed })
  m.click({ beatDown: '0' })
  assert.deepEqual(plain(storyOfWrite(m.writes[0])!.beats.map(b => b.key)), ['barrier', 'reframe', 'proposition'])
  m.click({ beatDel: '0' })
  assert.equal(m.writes.length, 1, 'a beat that states a mandatory asks first')
  assert.ok(m.app.innerHTML.includes('This beat states a mandatory: “No germ-kill claim until the lab report”. Taking it out moves it to the guardrails slide.'))
  m.click({ beatDelno: '0' })
  assert.equal(m.app.innerHTML.includes('This beat states a mandatory'), false)
  m.click({ beatDel: '0' })
  m.click({ beatDelok: '0' })
  assert.deepEqual(plain(storyOfWrite(m.writes[1])!.beats.map(b => b.key)), ['reframe', 'proposition'])
  assert.match(m.toastEl.textContent, /moves to the guardrails slide/)
  m.click({ beatAdd: '1' })
  assert.match(m.app.innerHTML, /aria-label="Write beat 3"/)
  m.click({ beatCancel: '2' })
  assert.equal(m.writes.length, 2, 'an added beat cancelled empty is gone, and nothing is written')
  assert.ok(m.app.innerHTML.includes('Your storyline has <b>2 beats</b>'))
  m.click({ beatAdd: '1' })
  ed.textContent = 'People keep the bottle on show.'
  m.click({ beatDone: '2' })
  assert.equal(m.writes[2].action, 'edit storyline: your beat added as beat 3')
  assert.deepEqual(plain(storyOfWrite(m.writes[2])!.beats[2]), { key: null, title: 'People keep the bottle on show.', words: 'yours' })
  assert.ok(m.app.innerHTML.includes('Your storyline has <b>3 beats</b>, 1 of them yours.'))
  m.click({ beatUndo: '1' })
  assert.deepEqual(plain(storyOfWrite(m.writes[3])!.beats.map(b => b.key)), ['reframe', 'proposition'])
  m.click({ beatReset: '1' })
  assert.ok(m.app.innerHTML.includes('Reset to the agents’ version?'))
  assert.equal(m.writes.length, 4, 'Reset asks first')
  m.click({ beatResetok: '1' })
  assert.equal(storyOfWrite(m.writes[4]), null)   // the agents' version: the person's edit is cleared
  assert.equal(m.writes[4].action, 'edit storyline: reset to the agents’ version')
})

test('beat editor: Approve carries the person\'s storyline with the approval; Ask the agents queues it with the edit request', () => {
  const m = mount(buildData(storyRun()))
  m.click({ beatUp: '2' })
  m.click({}, 'approve')
  const w = (m.writes.at(-1)!.obj as StoryWrite).run as Record<string, unknown> & StoryWrite['run']
  assert.equal(m.writes.at(-1)!.action, 'approve storyline')
  assert.equal((w.approvals as Record<string, { decision: string }>).storyline.decision, 'approve')
  assert.deepEqual(plain(w.storyline_edit!.beats.map(b => b.key)), ['reframe', 'proposition', 'barrier'])
  const a = mount(buildData(storyRun()))
  a.click({ beatDown: '0' })
  a.click({ edit: 'beats' })
  const q = (a.writes.at(-1)!.obj as StoryWrite).run as Record<string, unknown> & StoryWrite['run']
  assert.deepEqual(plain((q.gate_requests as { kind: string }[]).map(x => x.kind)), ['edit'])
  assert.deepEqual(plain(q.storyline_edit!.beats.map(b => b.key)), ['barrier', 'reframe', 'proposition'])
  assert.match(a.toastEl.textContent, /rewrite the storyline around your edits the next time the deck is built\. Nothing has changed yet\./)
})

// ── deck-gate-edits: gates 2 and 3 edit the way gate 1 does, with #264's edit, retry and own (Sai for Shrey, 2026-11-29) ──
type Fxr = { run: { gate: Record<string, unknown> } & Record<string, unknown> } & Record<string, unknown>
const BASE2 = 'c'.repeat(64), BASE3 = 'd'.repeat(64)
const editable = (name: string, base: string, extra: Record<string, unknown> = {}, gextra: Record<string, unknown> = {}) => {
  const f = fixture(name) as unknown as Fxr
  return { ...f, run: { ...f.run, ...extra, gate: { ...f.run.gate, editable: true, base, ...gextra } } }
}
const gate3 = (extra: Record<string, unknown> = {}) => {
  const f = fixture('gate3') as unknown as Fxr
  return editable('gate3', BASE3, extra, { idea: { ...(f.run.gate.idea as Record<string, unknown>), sentence: 'One jar on the counter says you tried.' } })
}
const connected = async (data: Record<string, unknown>, extraEls: Record<string, unknown> = {}) => {
  const jobs: string[] = []
  const apiProxy = (_k: string, p: { task: string }) => { jobs.push(p.task); return Promise.resolve({ ok: true }) }
  const m = mount(data, () => Promise.resolve({ ok: true, json: () => Promise.resolve({ configured: true }) }), extraEls, { apiProxy })
  await new Promise(r => setTimeout(r, 0))
  return { ...m, jobs }
}
type RunW = { run: Record<string, unknown> }
const runOf = (w: { obj: Record<string, unknown> }) => (w.obj as RunW).run

test('UAT G1 22: Ask the agents to rewrite around my edits sends the person\'s beats to the engine, which acts on it; off on a replay', async () => {
  assert.equal(L.gateRequest(storyRun(), 'storyline', 'edit', 'You', 't', { id: 'r1', beats: [] }), null, 'the rewrite needs the beats')
  const q = plain((L.gateRequest(storyRun(), 'storyline', 'edit', 'You', 't', { id: 'r1', beats: [{ key: 'reframe', title: ' Mine  now. ', words: 'yours' }, { key: null, title: 'Added.' }], proposition: 'P.' }) as { gate_requests: unknown[] }).gate_requests.at(-1))
  assert.deepEqual(q, { id: 'r1', gate: 'storyline', kind: 'edit', by: 'You', at: 't', status: 'waiting', proposition: 'P.',
    beats: [{ key: 'reframe', title: 'Mine now.', words: 'yours' }, { key: null, title: 'Added.', words: 'yours' }] })
  const m = await connected(buildData(storyRun()))
  m.click({ beatDown: '0' })
  m.click({ edit: 'beats' })
  const ask = (runOf(m.writes.at(-1)!).gate_requests as Record<string, unknown>[]).at(-1)!
  assert.deepEqual(plain([ask.kind, /^gr_/.test(String(ask.id)), (ask.beats as { key: string }[]).map(b => b.key)]), ['edit', true, ['barrier', 'reframe', 'proposition']])
  await new Promise(r => setTimeout(r, 0))
  assert.ok(m.jobs.includes('build_deck'), 'the ask goes to the engine now, not at some later build')
  const r = mount(buildData(storyRun({ mode: 'replay' })))
  r.click({ beatDown: '0' })
  assert.match(r.app.innerHTML, /data-edit="beats" disabled title="Rewriting the storyline around your edits needs the deck builder/)
})

test('gate edits: the proposition is gate 1\'s too; the patch carries it only once it is the person\'s', () => {
  const r = { ...storyRun(), gate: { ...storyRun().gate, proposition: { line: 'Refill is the easy yes.', words: 'agents' } } }
  const v = L.storyView(r)
  assert.deepEqual(plain([v.prop, v.propOrig, v.changed]), ['Refill is the easy yes.', 'Refill is the easy yes.', false])
  assert.deepEqual(plain(L.storyPatch({ ...v, prop: 'Refill,  the easy yes.' }, 'You', 't')).storyline_edit.proposition, 'Refill, the easy yes.')
  assert.equal(L.storyPatch({ ...v, prop: '' }, 'You', 't'), null, 'an emptied proposition is not saved')
  const saved = L.storyView({ ...r, storyline_edit: { base: BASE, beats: [{ key: 'reframe', title: 'Refill wins by being wanted.' }], proposition: 'Mine.' } })
  assert.deepEqual(plain([saved.prop, saved.changed]), ['Mine.', true])
})

test('gate edits: the proposition is written in place at gate 1 and saved as run.storyline_edit.proposition', () => {
  const ed = { textContent: '' }
  const r = { ...storyRun(), gate: { ...storyRun().gate, proposition: { line: 'Refill is the easy yes.', words: 'agents' } } }
  const m = mount(buildData(r), undefined, { propEd: ed })
  assert.ok(m.app.innerHTML.includes('data-prop-edit="1"') && m.app.innerHTML.includes('The single-minded proposition'))
  m.click({ propEdit: '1' })
  assert.match(m.app.innerHTML, /<div class="ined" id="propEd" role="textbox" aria-label="Write the proposition"/)
  assert.match(m.app.innerHTML, /id="approve" disabled>/)
  ed.textContent = ' '
  m.click({ propDone: '1' })
  assert.ok(m.app.innerHTML.includes('The proposition needs words.'))
  ed.textContent = 'Refill is the obvious yes.'
  m.click({ propDone: '1' })
  assert.equal(m.writes[0].action, 'edit storyline: the proposition reworded')
  assert.deepEqual(Object.keys(runOf(m.writes[0])), ['storyline_edit'])
  assert.equal((runOf(m.writes[0]).storyline_edit as { proposition: string }).proposition, 'Refill is the obvious yes.')
  assert.ok(m.app.innerHTML.includes('Your words · the proposition slide says them'))
  m.click({ beatUndo: '1' })
  assert.equal(runOf(m.writes[1]).storyline_edit, null, 'Undo puts the agents\' proposition back')
})

test('gate edits: terrView is the routes to edit; the saved routes are shown against the same file only; the patch', () => {
  assert.equal(L.terrView((fixture('gate2') as unknown as Fxr).run), null, 'a gate the engine does not mark editable is drawn as before')
  const r = editable('gate2', BASE2).run
  const v = L.terrView(r)
  assert.deepEqual(plain([v.items.length, v.changed, v.own]), [3, false, 0])
  assert.deepEqual(plain(L.terrPatch(v, 'You', 't')), { territories_edit: null })
  const items = [{ ...v.items[0], name: 'The one  small thing, mine' }, v.items[1], v.items[2],
    { id: L.ownRouteId(v.items), name: 'Kettle Off', thought: 'Summer starts when the kettle goes off.', why: '', own: true, orig: null }]
  const p = plain(L.terrPatch({ ...v, items }, 'You', 't')).territories_edit
  assert.equal(p.base, BASE2)
  assert.deepEqual(p.territories[0], { id: 't1', name: 'The one small thing, mine', thought: v.items[0].thought, why: v.items[0].why })
  assert.deepEqual(p.territories[3], { id: 't_own_1', name: 'Kettle Off', thought: 'Summer starts when the kettle goes off.', why: '', own: true })
  assert.equal(L.terrPatch({ ...v, items: [{ ...items[3], thought: '' }] }, 'You', 't'), null, 'your own route needs its thought')
  const saved = L.terrView({ ...r, territories_edit: { base: BASE2, territories: p.territories } })
  assert.deepEqual(plain([saved.changed, saved.own, L.terrMine(saved.items[0])]), [true, 1, ['name']])
  const gv = L.gateView({ ...r, territories_edit: { base: BASE2, territories: p.territories } }, 't_own_1')
  assert.deepEqual(plain([gv.territories.length, gv.picked, gv.territories[3].own]), [4, 't_own_1', true])
  assert.ok(L.approveGate({ ...r, territories_edit: { base: BASE2, territories: p.territories } }, 'territories', 'You', 't', { picked: 't_own_1' }), 'your own route can be picked')
  const stale = L.terrView({ ...r, territories_edit: { base: 'e'.repeat(64), territories: p.territories } })
  assert.deepEqual(plain([stale.changed, stale.stale]), [false, true])
})

test('gate edits: at gate 2 a route is reworded in place, your own route is added and picked, and Pick carries the routes', () => {
  const els = { terrEd_name: { textContent: '' }, terrEd_thought: { textContent: '' }, terrEd_why: { textContent: '' } }
  const m = mount(editable('gate2', BASE2), undefined, els)
  let h = m.app.innerHTML
  assert.ok(h.includes('data-terr-edit="0"') && h.includes('＋ Bring your own route') && h.includes('data-g-reset="1" disabled'))
  m.click({ terrEdit: '0' })
  h = m.app.innerHTML
  assert.match(h, /<div class="ined" id="terrEd_name" role="textbox"/)
  assert.match(h, /id="approve" disabled>/)
  els.terrEd_name.textContent = ''
  m.click({ terrDone: '0' })
  assert.ok(m.app.innerHTML.includes('A route needs a name.'))
  els.terrEd_name.textContent = 'The one small thing, said our way'
  els.terrEd_thought.textContent = 'The jar is the small thing you did not skip.'
  els.terrEd_why.textContent = 'it is the insight, made visible.'
  m.click({ terrDone: '0' })
  assert.equal(m.writes[0].action, 'edit territories: route 1 reworded')
  assert.deepEqual(Object.keys(runOf(m.writes[0])), ['territories_edit'])   // the gate is never in the patch
  assert.ok(m.app.innerHTML.includes('Your words'))
  m.click({ terrAdd: '1' })
  els.terrEd_name.textContent = 'Kettle Off'
  els.terrEd_thought.textContent = ''
  els.terrEd_why.textContent = ''
  m.click({ terrDone: '3' })
  assert.ok(m.app.innerHTML.includes('Your route needs its thought'))
  els.terrEd_thought.textContent = 'Summer starts when the kettle goes off.'
  m.click({ terrDone: '3' })
  assert.equal(m.writes[1].action, 'edit territories: your route “Kettle Off” added and picked')
  assert.ok(m.app.innerHTML.includes('Your own route') && m.app.innerHTML.includes('data-territory="t_own_1" aria-pressed="true"'))
  m.click({}, 'approve')
  const w = runOf(m.writes.at(-1)!)
  assert.equal(m.writes.at(-1)!.action, 'approve territories')
  assert.equal((w.approvals as Record<string, { picked: string }>).territories.picked, 't_own_1')
  assert.deepEqual(plain((w.territories_edit as { territories: { id: string }[] }).territories.map(t => t.id)), ['t1', 't2', 't3', 't_own_1'])
})

test('gate edits: at gate 2 your own route can be taken out, Undo and Reset (asked first) put the agents\' routes back', () => {
  const els = { terrEd_name: { textContent: 'Mine' }, terrEd_thought: { textContent: 'A thought.' }, terrEd_why: { textContent: '' } }
  const m = mount(editable('gate2', BASE2), undefined, els)
  m.click({ terrAdd: '1' })
  m.click({ terrDone: '3' })
  assert.ok(m.app.innerHTML.includes('data-terr-del="3"') && !m.app.innerHTML.includes('data-terr-del="0"'), 'only your own route can be taken out')
  m.click({ terrDel: '3' })
  assert.equal(runOf(m.writes[1]).territories_edit, null)
  m.click({ terrUndo: '1' })
  assert.equal((runOf(m.writes[2]).territories_edit as { territories: unknown[] }).territories.length, 4)
  m.click({ gReset: '1' })
  assert.ok(m.app.innerHTML.includes('Reset to the agents’ version?'))
  assert.equal(m.writes.length, 3, 'Reset asks first')
  m.click({ gResetok: '1' })
  assert.equal(runOf(m.writes[3]).territories_edit, null)
})

test('gate edits: ideaView and ideaPatch; at gate 3 the line and sentence are written in place and Approve carries them', () => {
  assert.equal(L.ideaView((fixture('gate3') as unknown as Fxr).run), null)
  const v = L.ideaView(gate3().run)
  assert.deepEqual(plain([v.line, v.idea, v.changed]), ["Tuesday's tea, but you tried.", 'One jar on the counter says you tried.', false])
  assert.deepEqual(plain(L.ideaPatch(v, 'You', 't')), { idea_edit: null })
  assert.equal(L.ideaPatch({ ...v, line: ' ' }, 'You', 't'), null)
  const els = { ideaEd_line: { textContent: '' }, ideaEd_idea: { textContent: '' } }
  const m = mount(gate3(), undefined, els)
  assert.ok(m.app.innerHTML.includes('data-idea-edit="line"') && m.app.innerHTML.includes('data-own-idea="1" disabled'))
  m.click({ ideaEdit: 'line' })
  assert.match(m.app.innerHTML, /<div class="ined" id="ideaEd_line" role="textbox"/)
  els.ideaEd_line.textContent = 'Tuesday tea, done properly.'
  m.click({ ideaDone: 'line' })
  assert.equal(m.writes[0].action, 'edit idea: the idea line reworded')
  assert.deepEqual(plain(runOf(m.writes[0])), { idea_edit: { base: BASE3, line: 'Tuesday tea, done properly.', idea: 'One jar on the counter says you tried.', by: 'You', at: (runOf(m.writes[0]).idea_edit as { at: string }).at } })
  assert.match(m.app.innerHTML, /id="approve">Approve my idea and continue</)
  m.click({}, 'approve')
  const w = runOf(m.writes.at(-1)!)
  assert.equal(m.writes.at(-1)!.action, 'approve idea')
  assert.equal((w.idea_edit as { line: string }).line, 'Tuesday tea, done properly.')
  const saved = L.ideaView(gate3({ idea_edit: { base: BASE3, line: 'Mine.', idea: '' } }).run)
  assert.deepEqual(plain([saved.line, saved.changed]), ['Mine.', true])
})

test('gate edits: retry and own idea are asks with an id when an engine is connected, records only without one', async () => {
  assert.equal(L.gateRequest(gate3().run, 'idea', 'retry', 'You', 't', { id: 'bad id' }), null)
  assert.equal(L.gateRequest(gate3().run, 'idea', 'own', 'You', 't', { id: 'r1', own: { line: 'x' } }), null, 'your own idea needs line and idea')
  assert.equal(L.gateRequest(editable('gate2', BASE2).run, 'territories', 'own', 'You', 't', { id: 'r1', own: { line: 'x', idea: 'y' } }), null, 'your own route goes in the routes editor')
  const q = plain(L.gateRequest(gate3().run, 'idea', 'retry', 'You', 't', { id: 'r1', note: '  braver ' })).gate_requests.at(-1)
  assert.deepEqual(q, { id: 'r1', gate: 'idea', kind: 'retry', by: 'You', at: 't', status: 'waiting', note: 'braver' })
  const els = { ideaEd_line: { textContent: 'My line.' }, retryNote: { textContent: 'Make it braver' } }
  const m = await connected(gate3(), els)
  m.click({ retry: 'idea' })
  assert.ok(m.app.innerHTML.includes('data-retry-panel') && m.app.innerHTML.includes('id="retryNote"'))
  m.click({ retrySend: '1' })
  const ask = (runOf(m.writes[0]).gate_requests as Record<string, unknown>[]).at(-1)!
  assert.deepEqual(plain([ask.kind, ask.note, /^gr_/.test(String(ask.id))]), ['retry', 'Make it braver', true])
  await new Promise(r => setTimeout(r, 0))
  assert.ok(m.jobs.includes('build_deck'), 'the ask goes to the engine with the next step')
  m.click({ ideaEdit: 'line' })
  m.click({ ideaDone: 'line' })
  m.click({ ownIdea: '1' })
  const own = (runOf(m.writes.at(-1)!).gate_requests as Record<string, unknown>[]).at(-1)!
  assert.deepEqual(plain([own.kind, own.own]), ['own', { line: 'My line.', idea: 'One jar on the counter says you tried.' }])
  const off = mount(gate3(), undefined, { ideaEd_line: { textContent: 'My line.' } })
  off.click({ retry: 'idea' })
  assert.equal((runOf(off.writes[0]).gate_requests as Record<string, unknown>[]).at(-1)!.id, undefined, 'without an engine a retry is a record only, as before')
})

test('gate edits: what the engine did with an ask is said under the gate, and a handled ask no longer waits', () => {
  const r = gate3({ gate_requests: [{ id: 'r1', gate: 'idea', kind: 'retry', by: 'You', at: 't', status: 'waiting' }],
    human: { requests: { r1: { gate: 'idea', kind: 'retry', status: 'refused', message: 'a replay cannot write a stage again: asking the Deck agent to try again needs a live run' } } } })
  const gv = L.gateView(r.run)
  assert.deepEqual(plain([gv.asked, gv.handled.map((h: { status: string }) => h.status)]), [[], ['refused']])
  const m = mount(r)
  assert.ok(m.app.innerHTML.includes('Not done: a replay cannot write a stage again: asking the Deck agent to try again needs a live run'))
  assert.equal(m.app.innerHTML.includes('<script'), false)
})

test('gate edits: on a replay, Build the work around my idea and Try again are off with "needs a live run" (owner, 2026-11-29)', async () => {
  const els = { ideaEd_line: { textContent: 'My line.' } }
  const m = await connected(gate3({ mode: 'replay' }), els)
  m.click({ ideaEdit: 'line' })
  m.click({ ideaDone: 'line' })
  const h = m.app.innerHTML
  assert.match(h, /data-own-idea="1" disabled title="Building the work around your idea needs the deck builder, and this deck is a saved example that does not change\.">/)
  assert.match(h, /data-retry="idea" disabled title="Asking the Deck agent to try again needs the deck builder, and this deck is a saved example that does not change\.">/)
  assert.ok(h.includes('Build the work around my idea and Try again need the deck builder, and this deck is a saved example that does not change.'))
  const before = m.writes.length
  m.click({ ownIdea: '1' })
  m.click({ retry: 'idea' })
  assert.equal(m.writes.length, before, 'nothing is asked on a replay')
  assert.equal(m.app.innerHTML.includes('data-retry-panel'), false)
  assert.match(m.toastEl.textContent, /needs the deck builder, and this deck is a saved example/)
  m.click({}, 'approve')
  assert.equal((runOf(m.writes.at(-1)!).idea_edit as { line: string }).line, 'My line.', 'the words still go in with Approve')
  for (const [name, base, gate] of [['gate2', BASE2, 'territories']] as const) {
    const g = mount(editable(name, base, { mode: 'replay' }))
    assert.match(g.app.innerHTML, new RegExp(`data-retry="${gate}" disabled title="Asking the Deck agent to try again needs the deck builder, and this deck is a saved example`))
  }
  const s1 = mount(buildData({ ...storyRun(), mode: 'replay' }))
  assert.match(s1.app.innerHTML, /data-retry="storyline" disabled title="Asking the Deck agent to try again needs the deck builder, and this deck is a saved example/)
  const live = await connected(gate3({ mode: 'live' }), els)
  assert.equal(/data-retry="idea" disabled/.test(live.app.innerHTML), false, 'a live run offers Try again')
})

// ── minors from the hand-off (2026-11-29) ──────────────────────────────────────────────────────────────
test('Update from Production: the Production card shows the new finals count at once, taken from the host reply', async () => {
  const more = prodDoc({ finals: { ...prodDoc().finals, final_x: { of: { kind: 'picture', id: 'pic_x' }, asset: A('f') } } })
  const fetchImpl = (url: string) => url.endsWith('/attach/update')
    ? Promise.resolve({ ok: true, json: () => Promise.resolve({ action: 'update_from_production', clan: { data: { upstream: { 'doc-prod': more } } } }) })
    : Promise.resolve({ ok: true, json: () => Promise.resolve({ upstream: [{ app_id: 'ie.napkin.production', document_id: 'doc-prod', title: 'P', status: 'changed', how: 'made_from', direct: true }] }) })
  const m = mount({ inputs: { prompt: {} }, upstream: { 'doc-prod': prodDoc() } }, fetchImpl)
  await new Promise((r) => setTimeout(r, 10))
  const before = L.productionSummary(prodDoc())!.finals
  assert.ok(m.app.innerHTML.includes(`Production <span class="usub">${before} finals</span>`))
  m.click({ prodUpdate: 'doc-prod' })
  await new Promise((r) => setTimeout(r, 10))
  assert.ok(m.app.innerHTML.includes(`Production <span class="usub">${before + 1} finals</span>`), 'no reload needed')
})

test('a refused type change leads to a Change deck type control that opens the Change sheet', () => {
  const f = fixture('failed') as Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
  f.run.error = { ...f.run.error, message: 'changing this deck to an investor deck needs new writing: the pitch. Confirm it on the type picker (Change); pictures are kept' }
  f.deck = { ...(f.deck || {}), meta: { ...((f.deck || {}).meta || {}), built_from: { ...(((f.deck || {}).meta || {}).built_from || {}), tier: 'prompt', type: 'agency_pitch' } } }
  f.inputs = { ...(f.inputs || {}), deck_type: { id: 'investor_seed', by: 'person', at: '2026-11-29T10:00:00Z' } }
  const m = mount(f)
  assert.ok(m.app.innerHTML.includes('data-dask="1">Change deck type</button>'))
  m.click({ dask: '1' })
  assert.ok(m.app.innerHTML.includes('<div class="pkm open" data-pick-menu="type">'))
  assert.ok(m.app.innerHTML.includes('data-change-sheet'), 'the sheet where the yes is given is open')
  // an ordinary failure has no such control
  assert.equal(mount(fixture('failed')).app.innerHTML.includes('data-dask'), false)
})

test('Update from Production takes only the upstream from the host reply: an edit saved while it was in flight is kept', async () => {
  let release: () => void = () => {}
  const gate = new Promise<void>((r) => { release = r })
  const more = prodDoc({ finals: { ...prodDoc().finals, final_x: { of: { kind: 'picture', id: 'pic_x' }, asset: A('f') } } })
  const fetchImpl = (url: string) => url.endsWith('/attach/update')
    ? gate.then(() => ({ ok: true, json: () => Promise.resolve({ clan: { data: { inputs: { prompt: { client: 'OLD' } }, upstream: { 'doc-prod': more } } } }) }))
    : Promise.resolve({ ok: true, json: () => Promise.resolve({ upstream: [] }) })
  const m = mount({ inputs: { prompt: { client: 'OLD' } }, upstream: { 'doc-prod': prodDoc() } }, fetchImpl)
  await new Promise((r) => setTimeout(r, 10))
  m.click({ prodUpdate: 'doc-prod' })
  ;(m.win.__CLAN__ as { data: { inputs: { prompt: { client: string } } } }).data.inputs.prompt.client = 'NEW'   // the person's save lands meanwhile
  release()
  await new Promise((r) => setTimeout(r, 10))
  const d = (m.win.__CLAN__ as { data: { inputs: { prompt: { client: string } }; upstream: Record<string, unknown> } }).data
  assert.equal(d.inputs.prompt.client, 'NEW', 'the newer local edit survives')
  assert.equal(Object.keys((d.upstream['doc-prod'] as { finals: object }).finals).length, Object.keys(more.finals).length, 'the upstream is the reply\'s')
})

// ── UAT golden run 2026-11-29 (Lúnasa Cold Brew, an invented brand): what the real run showed that the tests did not ──
test('golden run: the moment Approve is accepted the Build screen shows the next step under way, not the gate it closed', async () => {
  const f = fixture('gate3') as unknown as Fxr
  const r = L.startingRun(f.run) as unknown as { state: string; gate: unknown; stages: { id: string; status: string; sub: string }[]; agent: { key: string; step_index: number } }
  assert.equal(r.state, 'building'); assert.equal(r.gate, null)
  const at = (id: string) => r.stages.find(s => s.id === id)!
  assert.deepEqual(plain([at('idea').status, at('idea').sub, at('copy').status, at('copy').sub]), ['done', 'Approved', 'now', 'Starting'])
  assert.deepEqual(plain([r.agent.key, r.agent.step_index]), ['copy', 4])
  assert.equal(L.runView(r, f.deck).kind, 'running', 'drawn as running, never as the engine waiting')
  assert.equal(L.startingRun({ ...f.run, gate: null }), null)
  const p = proxy(reply('running'))
  const m = mount(buildData(gateRun()), middleware(true), {}, { apiProxy: p.apiProxy, timers: true })
  await settle()
  m.click({}, 'approve')
  let h = m.app.innerHTML
  assert.ok(!h.includes('id="approve"'), 'no Approve to press twice')
  assert.match(h, /starting/i)
  await settle()
  h = m.app.innerHTML
  assert.ok(!h.includes('id="approve"') && /starting/i.test(h), 'still under way while the job runs and the engine has not reported')
})

test('golden run: a job that fails after Approve shows the gate again', async () => {
  const p = proxy(reply('failed', { error: { type: 'engine', message: 'the deck engine stopped' } }))
  const m = mount(buildData(gateRun()), middleware(true), {}, { apiProxy: p.apiProxy, timers: true })
  await settle()
  m.click({}, 'approve')
  await settle()
  assert.ok(m.app.innerHTML.includes('id="approve"'), 'the gate is back: nothing ran')
})

test('golden run: gate 3 says "Your words" once under the person\'s idea line', () => {
  const m = mount(gate3({ idea_edit: { base: BASE3, line: 'Lúnasa: the night shift handed you three o\'clock.', idea: 'One jar on the counter says you tried.' } }))
  assert.equal((m.app.innerHTML.match(/>Your words</g) || []).length, 1)
})

test('golden run: Review shows the "N words in the notes" chip and the notes under their headings, and draws the slide without what moved', () => {
  const f = fixture('done') as unknown as { deck: { order: string[]; slides: Record<string, { blocks: { text?: string }[] } & Record<string, unknown>> } } & Record<string, unknown>
  const sid = f.deck.order[Math.min(3, f.deck.order.length - 1)]
  const sl = f.deck.slides[sid]
  const blocks = [...(sl.blocks || []), { kind: 'text', text: 'Coffee ads shout deals, so explain the long steep.', aside: 'why' }]
  const nm = { words: 9, sections: [['Why it works', ['Coffee ads shout deals, so explain the long steep.']]], off: [blocks.length - 1] }
  const data = { ...f, deck: { ...f.deck, slides: { ...f.deck.slides, [sid]: { ...sl, blocks, notes_moved: nm } } } }
  assert.equal(L.notesChip(data.deck.slides[sid]), '9 words in the notes')
  assert.equal(L.notesChip(sl), '', 'nothing moved: no chip')
  assert.equal(L.notesMoved({ notes_moved: { words: 0 } }), null)
  const nmv = mount(data)
  assert.match(nmv.app.innerHTML, /data-notes-chip[^>]*>9 words in the notes</)
  nmv.click({ act: 'notes' })   // deck-big-slide: the notes strip is shut until asked
  const h = nmv.app.innerHTML
  assert.match(h, /data-notes-chip[^>]*>9 words in the notes</)
  assert.match(h, /data-notes-heading[\s\S]*Why it works:[\s\S]*Coffee ads shout deals/)
  const slide = /<div id="rslide"[\s\S]*?<div class="foot">/.exec(h)![0]
  assert.ok(!slide.includes('Coffee ads shout deals'), 'what moved to the notes is not drawn on the slide')
})

test('golden run: the Review cover wears the deck\'s colours and the logo the built deck.html carries', () => {
  assert.deepEqual(plain(L.coverLook({ meta: { theme: { colors: { ink: '1B2A41', on_dark: 'FAF7F1', accent_on_dark: 'E8A93A' } } } })), { bg: '#1B2A41', fg: '#FAF7F1', kick: '#E8A93A' })
  assert.equal(L.coverLook({ meta: { theme: { colors: { ink: 'red' } } } }), null)
  const png = 'data:image/png;base64,iVBORw0KGgo='
  assert.equal(L.coverLogoFromHtml(`<section id="s01"><div class="rv brand-logo" data-d="0"><img alt="Lúnasa logo" style="height:110px" src="${png}"></div>`), png)
  assert.equal(L.coverLogoFromHtml('<section id="s01"><div class="kicker">NOVEMBER</div>'), '')
  const f = fixture('done') as unknown as { deck: { order: string[]; slides: Record<string, Record<string, unknown>>; meta: Record<string, unknown> } } & Record<string, unknown>
  const cover = f.deck.order.find(id => f.deck.slides[id].type === 'title')
  if (!cover) return
  const data = { ...f, deck: { ...f.deck, meta: { ...f.deck.meta, theme: { colors: { ink: '1B2A41', on_dark: 'FAF7F1', accent: 'E8A93A' } } } } }
  const m = mount(data)
  m.click({ slide: cover })
  assert.match(m.app.innerHTML, /<div id="rslide" data-tour="deck.slide" class="slide[^"]*" data-cover-look style="background:#1B2A41;color:#FAF7F1/)
})

// ── UAT re-test 2026-11-30 (round 2): the Present cover and the routes table ──
test('re-test: the Present cover wears the same colours as the Review cover', () => {
  const f = fixture('done') as unknown as { deck: { order: string[]; slides: Record<string, Record<string, unknown>>; meta: Record<string, unknown> } } & Record<string, unknown>
  const cover = f.deck.order.indexOf(f.deck.order.find(id => f.deck.slides[id].type === 'title')!)
  assert.ok(cover >= 0, 'the done fixture has a cover')
  const data = { ...f, deck: { ...f.deck, meta: { ...f.deck.meta, theme: { colors: { ink: '1B2A41', on_dark: 'FAF7F1', accent: 'E8A93A' } } } } }
  const m = mount(data)
  fullFirst(m, data as Fx)
  for (let i = 0; i < cover; i++) m.click({ pres: '1' })
  assert.match(m.app.innerHTML, /<div class="pslide[^"]*" data-cover-look style="background:#1B2A41;color:#FAF7F1/)
  m.click({ pres: '1' })
  assert.ok(!/<div class="pslide[^"]*" data-cover-look/.test(m.app.innerHTML), 'only the cover wears it')
})

test('re-test: the preview draws a table block as a table, its header as the header row', () => {
  const rows = [['Route'], ['The Night Shift Brew (our recommendation)'], ['Someone Sat Up For You']]
  assert.deepEqual(plain(L.tableRows({ kind: 'table', rows })), rows)
  assert.equal(L.tableRows({ kind: 'bullets', items: ['a'] }), null)
  assert.equal(L.tableRows({ kind: 'table', rows: [[''], []] }), null)
  const f = fixture('done') as unknown as { deck: { order: string[]; slides: Record<string, { blocks: unknown[] } & Record<string, unknown>> } } & Record<string, unknown>
  const sid = f.deck.order[Math.min(3, f.deck.order.length - 1)]
  const data = { ...f, deck: { ...f.deck, slides: { ...f.deck.slides, [sid]: { ...f.deck.slides[sid], blocks: [{ kind: 'table', rows: [['Route', 'In one line'], ['Slow Made, Quickly Had', 'Two clocks.']] }] } } } }
  const h = mount(data).app.innerHTML
  const slide = /<div id="rslide"[\s\S]*?<div class="foot">/.exec(h)![0]
  assert.match(slide, /<table class="stbl" data-table><tr><th>Route<\/th><th>In one line<\/th><\/tr><tr><td>Slow Made, Quickly Had<\/td><td>Two clocks.<\/td><\/tr><\/table>/)
  assert.ok(!slide.includes('<span>Route · In one line</span>') && !/<li>[^<]*<span class="dot"><\/span><span>Route/.test(slide), 'never a bullet')
})

test('re-test: Present\'s notes carry the words the slide moved there, under their headings', () => {
  const f = fixture('done') as unknown as { deck: { order: string[]; slides: Record<string, Record<string, unknown>> } } & Record<string, unknown>
  const sid = f.deck.order[0]
  const nm = { words: 9, sections: [['Why it works', ['Coffee ads shout deals, so explain the long steep.']]], off: [] }
  const data = { ...f, deck: { ...f.deck, slides: { ...f.deck.slides, [sid]: { ...f.deck.slides[sid], notes_moved: nm } } } }
  const m = mount(data)
  fullFirst(m, data as Fx)
  assert.match(m.app.innerHTML, /Notes for this slide<\/div><div style="font-size:18px[^"]*"><div data-notes-heading[\s\S]*Why it works:[\s\S]*Coffee ads shout deals/)
})

// ── UAT re-test round 3 (2026-11-30): Present drew only the title ──
test('re-test 3: Present draws the slide\'s blocks as Review does, a table as a table', () => {
  const f = fixture('done') as unknown as { deck: { order: string[]; slides: Record<string, { blocks: unknown[] } & Record<string, unknown>> } } & Record<string, unknown>
  const sid = f.deck.order[0]
  const blocks = [{ kind: 'table', rows: [['Route'], ['The Night Shift Brew (our recommendation)'], ['Slow Made, Quickly Had']] },
    { kind: 'text', text: 'We recommend The Night Shift Brew.' }, { kind: 'small', text: 'Moved to the notes.', aside: 'also' }]
  const nm = { words: 4, sections: [['Also', ['Moved to the notes.']]], off: [2] }
  const data = { ...f, deck: { ...f.deck, slides: { ...f.deck.slides, [sid]: { ...f.deck.slides[sid], blocks, notes_moved: nm } } } }
  const m = mount(data)
  fullFirst(m, data as Fx)
  const slide = /<div class="pslide[\s\S]*?<div class="foot">/.exec(m.app.innerHTML)![0]
  assert.match(slide, /<table class="stbl" data-table><tr><th>Route<\/th><\/tr><tr><td>The Night Shift Brew \(our recommendation\)<\/td><\/tr>/)
  assert.ok(slide.includes('<span>We recommend The Night Shift Brew.</span>'), 'a text block is drawn too')
  assert.ok(!slide.includes('Moved to the notes.'), 'what moved to the notes stays off the slide, as in Review')
})


// ── deck-picture-controls (2026-12-01): the gap-fill switch on Start, Review's picture panel (Production's ShotBooth words, no price) ──
test('pictures: the switch is on until a person turns it off, and its patch is look.make_pictures', () => {
  const Lp = L as unknown as Record<string, (...a: unknown[]) => unknown>
  assert.deepEqual(plain(Lp.makePicturesOf({})), { on: true, chosen: false })
  assert.deepEqual(plain(Lp.makePicturesOf({ look: { make_pictures: { on: false } } })), { on: false, chosen: true })
  assert.deepEqual(plain(Lp.makePicturesPatch(false, 't')), { look: { make_pictures: { on: false, by: 'person', at: 't', via: 'start' } } })
  const m = mount({ inputs: { prompt: { text: 'a line' } } })
  assert.match(m.app.innerHTML, /data-mkpics="0" role="switch" aria-checked="true">Make pictures when the deck is short: On</)
  m.click({ mkpics: '0' })
  assert.deepEqual(plain(m.writes[0].obj), { look: { make_pictures: { on: false, by: 'person', at: (m.writes[0].obj as any).look.make_pictures.at, via: 'start' } } }) // eslint-disable-line @typescript-eslint/no-explicit-any
})

test('pictures: an action is one slot\'s whole row in review.pictures; a bad one writes nothing', () => {
  const Lp = L as unknown as Record<string, (...a: unknown[]) => unknown>
  assert.deepEqual(plain(Lp.pictureActionPatch('s05.picture', 'change', { words: '  Make the light   warmer ', mode: 'redraw' }, 'human:ann', 't')),
    { review: { pictures: { 's05.picture': { action: 'change', by: 'human:ann', at: 't', version: null, words: 'Make the light warmer', mode: 'redraw', source: null, key: null } } } })
  assert.deepEqual(plain(Lp.pictureActionPatch('s05.picture', 'apply', { version: '2' }, 'human:ann', 't')),
    { review: { pictures: { 's05.picture': { action: 'apply', by: 'human:ann', at: 't', version: 2, words: null, mode: null, source: null, key: null } } } })
  assert.equal(Lp.pictureActionPatch('s05.picture', 'change', { words: ' ' }, 'human:ann', 't'), null)
  assert.equal(Lp.pictureActionPatch('s05.picture', 'pick', {}, 'human:ann', 't'), null)
  assert.equal(Lp.pictureActionPatch('cover', 'remove', {}, 'human:ann', 't'), null)
  assert.equal(Lp.pictureActionPatch('s05.picture', 'paint', {}, 'human:ann', 't'), null)
  assert.equal(Lp.pictureActionPatch('s05.picture', 'replace', { source: 'production' }, 'human:ann', 't'), null)
})

const PICVIEW = {
  version: 1, line: 'Pictures: 4 places, 2 from Production, 2 made (drafts, $0.65 of $2.00)', spent_usd: 0.65, cap_usd: 2, auto: true, on: true, stopped: null, refs: 2,
  models: { try_again: 'Gemini 3 Pro on Runway', change: 'Gemini 3 Pro on Runway', final: 'Magnific Precision Upscaler v2 on Runway' },
  slots: { 'SID.picture': { slide: 'SID', slot: 'picture', type: 'audience', holds: true, removed: false, current: 1, proposal: 2, message: 'v2 is ready: Apply, Keep both or Discard.', label: 'Illustrative',
    can: { try_again: true, change: true, final: true, replace: true, remove: true },
    versions: [{ version: 1, kind: 'generated', label: 'v1 · Made', current: true, proposal: false, can_delete: false, words: null, thumb: 'data:image/jpeg;base64,AAAA' },
      { version: 2, kind: 'edited', label: 'v2 · Changed', current: false, proposal: true, can_delete: false, words: 'Make the light warmer', thumb: 'data:image/jpeg;base64,BBBB' }] } },
  library: [{ source: 'production', key: 'img_4038500d6db6', label: 'Production', on: 's98.picture', thumb: 'data:image/jpeg;base64,CCCC' },
    { source: 'generated', key: 'img_8fe013b98c54', label: 'Made here', on: 'SID.picture', thumb: 'data:image/jpeg;base64,DDDD' }],
}

test('pictures: the panel view lists the versions, the proposal and the other pictures, and the tray names what goes and the model, never a price', () => {
  const Lp = L as unknown as Record<string, (...a: unknown[]) => any> // eslint-disable-line @typescript-eslint/no-explicit-any
  const v = JSON.parse(JSON.stringify(PICVIEW).replace(/SID/g, 's05'))
  const p = Lp.picturePanel(v, 's05.picture')
  assert.equal(p.current, 1)
  assert.deepEqual(plain(p.versions.map((x: { label: string }) => x.label)), ['v1 · Made'])
  assert.equal(p.proposal.version, 2)
  assert.deepEqual(plain(p.library.map((x: { key: string }) => x.key)), ['img_4038500d6db6'], 'never the slot\'s own picture')
  assert.equal(Lp.picturePanel(v, 's09.picture'), null)
  const t = Lp.pictureTray(p, 'change', 'Make the light warmer', 'parts')
  assert.equal(t.model, 'The picture tool', 'what it goes to, in agency words: no vendor or model name (Review D)')
  assert.deepEqual(plain(t.items.map((x: { what: string }) => x.what)), ['This picture (v1)', 'Your words', '2 reference frames'])
  assert.equal(Lp.pictureTray(p, 'final').model, 'The picture tool, at twice the size')
  assert.doesNotMatch(JSON.stringify([t, Lp.pictureTray(p, 'try_again'), Lp.pictureTray(p, 'final')]), /\$|credit|USD/i)
})

test('pictures: only Try again, Change and Make final say the picture tool is working; Apply and Discard say what happened', () => {
  const Lp = L as unknown as Record<string, (a: string) => string>
  for (const a of ['try_again', 'change', 'final']) assert.match(Lp.pictureSentLine(a), /picture tool is working/)
  for (const a of ['apply', 'keep_both', 'discard', 'pick', 'delete', 'replace', 'remove']) assert.doesNotMatch(Lp.pictureSentLine(a), /picture tool/)
  assert.match(Lp.pictureSentLine('apply'), /^Applied/)
  assert.match(Lp.pictureSentLine('discard'), /^Discarded/)
})

test('pictures: Review opens the panel on a picture click, Apply writes the action and asks for a build; Present stays plain', async () => {
  const f = fixture('done') as Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
  const sid = f.deck.order[0] as string
  const html = deckHtml.replace(/s01/g, sid)
  const view = JSON.stringify(PICVIEW).replace(/SID/g, sid)
  const asked: string[] = []
  const apiProxy = (_k: string, p: { task: string; input: { name?: string } }) => {
    asked.push(p.task + (p.input && p.input.name ? ':' + p.input.name : ''))
    if (p.task === 'fetch_deck_file') {
      const body = p.input.name === 'pictures.json' ? view : html
      return Promise.resolve({ ok: true, data: { api: 'napkin.middleware/1', result: { name: p.input.name, media_type: 'text/html', data_b64: Buffer.from(body).toString('base64') } } })
    }
    return Promise.resolve({ ok: true, data: { api: 'napkin.middleware/1', job: { id: 'job_1', state: 'queued' } } })
  }
  const m = mount(f, () => Promise.resolve({ ok: true, json: () => Promise.resolve({ configured: true }) }), {}, { apiProxy, timers: true })
  await new Promise(r => setTimeout(r, 0))
  m.click({ go: 'review' })
  m.click({ slide: sid })
  await new Promise(r => setTimeout(r, 10))
  assert.match(m.app.innerHTML, /data-pic-line[^>]*>Pictures: 4 places, 2 from Production, 2 made \(drafts\)</)   // UAT 2026-12-10: never its price
  m.click({ picopen: `${sid}.picture` })
  const panel = /<div class="card u-pad"[^>]*data-pic-panel=[\s\S]*?<\/aside>/.exec(m.app.innerHTML)![0]
  for (const w of ['Versions', 'v1 · Made', 'Apply', 'Keep both', 'Discard', 'Change this picture', 'Change parts', 'Redraw picture', 'Describe the change', 'Try again', 'Replace', 'Remove', 'Make final'])
    assert.ok(panel.includes(w), w)
  assert.doesNotMatch(panel.replace(/data:image[^"]+/g, ''), /\$\d/, 'no price on any button (owner, 2026-10-13)')
  m.click({ pictray: 'final' })
  assert.match(m.app.innerHTML, /data-pic-tray[\s\S]*The picture tool, at twice the size[\s\S]*Cancel/)
  m.click({ pictraycancel: '1' })
  assert.doesNotMatch(m.app.innerHTML, /data-pic-tray/)
  m.click({ picact: 'apply', picver: '2' })
  const w = m.writes.find(x => x.action.startsWith('picture apply'))!
  assert.deepEqual(plain((w.obj as any).review.pictures[`${sid}.picture`]).version, 2) // eslint-disable-line @typescript-eslint/no-explicit-any
  assert.equal((w.obj as any).review.pictures[`${sid}.picture`].by, 'human:you', 'no signed-in person: still a person, never a bare word') // eslint-disable-line @typescript-eslint/no-explicit-any
  for (let i = 0; i < 6; i++) await Promise.resolve()   // once the host has the action (a refused one starts nothing)
  assert.ok(asked.includes('build_deck'), 'the build is asked for at once')
  m.click({ act: 'fullscreen' })
  assert.ok(m.app.innerHTML.startsWith('<main class="present full"'))
  assert.doesNotMatch(m.app.innerHTML, /data-picopen|data-pic-panel/, 'Full screen has no picture controls')
})

// ── package 66: a clicked picture is the Booth's view (crumb, the picture's controls, Approve in place, the one spend line) ──
const crumbOf = (h: string) => /<div class="pcrumb">([\s\S]*?)<\/div>/.exec(h)?.[1].replace(/<[^>]+>/g, '|').replace(/\|+/g, '|') ?? ''
test('package 66: a picture opens the Booth\'s picture view with the controls and ONE spend line; an action writes the same patch; Back returns to the whole deck', async () => {
  const f = fixture('done') as Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
  const sid = f.deck.order[0] as string
  const html = deckHtml.replace(/s01/g, sid)
  const view = JSON.stringify(PICVIEW).replace(/SID/g, sid)
  const apiProxy = (_k: string, p: { task: string; input: { name?: string } }) => {
    if (p.task === 'fetch_deck_file') {
      const body = p.input.name === 'pictures.json' ? view : html
      return Promise.resolve({ ok: true, data: { api: 'napkin.middleware/1', result: { name: p.input.name, media_type: 'text/html', data_b64: Buffer.from(body).toString('base64') } } })
    }
    return Promise.resolve({ ok: true, data: { api: 'napkin.middleware/1', job: { id: 'job_1', state: 'queued' } } })
  }
  const m = mount(f, () => Promise.resolve({ ok: true, json: () => Promise.resolve({ configured: true }) }), {}, { apiProxy, timers: true })
  await new Promise(r => setTimeout(r, 0))
  m.click({ go: 'review' })
  m.click({ slide: sid })
  await new Promise(r => setTimeout(r, 10))
  assert.equal(boothViewOf(m.app.innerHTML)?.[1] ?? 'whole', 'slide', 'the slide\'s view before a picture is pressed')
  m.click({ picopen: `${sid}.picture` })
  const h = m.app.innerHTML, b = boothCol(h)
  assert.equal(boothViewOf(h)?.[1], 'picture')
  assert.match(crumbOf(b), /^\|← Deck\|›\|Slide 01\|›\|Picture\|$/, crumbOf(b))
  for (const w of ['Versions', 'Apply', 'Keep both', 'Discard', 'Change parts', 'Redraw picture', 'Try again', 'Replace', 'Remove', 'Make final']) assert.ok(b.includes(w), w)
  assert.equal((b.match(/data-pic-line/g) || []).length, 1, 'one picture line')
  assert.match(b, /data-pic-line[^>]*>Pictures: 4 places[^<]*made \(drafts\)</, 'what was made, never its price (UAT 2026-12-10)')
  assert.doesNotMatch(b.replace(/data:image[^"]+/g, ''), /\$\d/, 'no price anywhere in the Booth')
  assert.equal(b.includes('Pictures on this slide'), false, 'the slide\'s own block is not under the picture view')
  m.click({ picact: 'apply', picver: '2' })
  const w = m.writes.find(x => x.action.startsWith('picture apply'))!
  const row = (w.obj as any).review.pictures[`${sid}.picture`] // eslint-disable-line @typescript-eslint/no-explicit-any
  assert.equal(row.action, 'apply'); assert.equal(row.version, 2); assert.equal(row.by, 'human:you')
  // the way back: ← Deck, then again by Esc
  m.click({ picback: '1' })
  assert.notEqual(boothViewOf(m.app.innerHTML)?.[1], 'picture')
  assert.equal(boothCol(m.app.innerHTML).includes('data-pic-panel'), false)
  m.click({ picopen: `${sid}.picture` })
  assert.equal(boothViewOf(m.app.innerHTML)?.[1], 'picture')
  m.key('Escape')
  assert.notEqual(boothViewOf(m.app.innerHTML)?.[1], 'picture', 'Esc goes back to the whole-deck Booth')
})

test('package 66: pressing a picture on the big slide opens its view; the empty slide, a press outside, or Esc go back', async () => {
  const { f, ids } = thumbDone()
  const cur = curOf(f), deck = builtDeck(ids), at = deck.indexOf(`id="${cur}"`)
  const withPic = deck.slice(0, at) + deck.slice(at).replace('<div class="body">', `<div class="body"><figure class="pic" data-slot="picture"><img src="${PNG}" alt="p"></figure>`)
  const p = thumbPage(f, withPic, { stage: 960 })
  await settle()
  p.m.click({ go: 'review' })
  await new Promise(r => setTimeout(r, 10))
  const host = p.stage.kids.at(-1)!
  const figure = { tagName: 'FIGURE', getAttribute: (k: string) => (k === 'data-slot' ? 'picture' : null) }
  const press = (path: unknown[], target: unknown) => p.m.docFire('click', { target, composedPath: () => path })
  assert.notEqual(boothViewOf(p.m.app.innerHTML)?.[1], 'picture')
  press([{ tagName: 'IMG', getAttribute: () => null }, figure, { tagName: 'DIV' }, host], host)
  assert.equal(boothViewOf(p.m.app.innerHTML)?.[1], 'picture', 'a press on the picture opens its Booth view')
  assert.ok(p.m.app.innerHTML.includes(`data-pic-part="${cur}.picture"`))
  assert.match(crumbOf(boothCol(p.m.app.innerHTML)), /← Deck\|›\|Slide \d+\|›\|Picture/)
  press([{ tagName: 'DIV' }, host], host)   // the slide's empty area
  assert.notEqual(boothViewOf(p.m.app.innerHTML)?.[1], 'picture', 'a press on the slide, off the picture, goes back')
  press([figure, host], host)
  assert.equal(boothViewOf(p.m.app.innerHTML)?.[1], 'picture')
  p.m.docFire('click', { target: { closest: () => null }, composedPath: () => [] })   // outside the slide and the Booth
  assert.notEqual(boothViewOf(p.m.app.innerHTML)?.[1], 'picture', 'a press outside the slide goes back')
  press([figure, host], host)
  p.m.key('Escape')
  assert.notEqual(boothViewOf(p.m.app.innerHTML)?.[1], 'picture', 'Esc goes back')
  assert.match(html, /\.rstage>div\[data-pickable\]\{pointer-events:auto\}/, 'the stage host takes presses; the rail\'s thumbnails stay inert')
  assert.match(html, /figure\[data-slot\]\{pointer-events:auto!important/, 'only the pictures take presses inside the slide')
})

test('pictures: a paid action from the panel is the signed-in person\'s (human:<id>), so the engine runs it', async () => {
  const f = fixture('done') as Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
  const sid = f.deck.order[0] as string
  const html = deckHtml.replace(/s01/g, sid)
  const view = JSON.stringify(PICVIEW).replace(/SID/g, sid)
  const apiProxy = (_k: string, p: { task: string; input: { name?: string } }) => {
    if (p.task === 'fetch_deck_file') {
      const body = p.input.name === 'pictures.json' ? view : html
      return Promise.resolve({ ok: true, data: { api: 'napkin.middleware/1', result: { name: p.input.name, media_type: 'text/html', data_b64: Buffer.from(body).toString('base64') } } })
    }
    return Promise.resolve({ ok: true, data: { api: 'napkin.middleware/1', job: { id: 'job_1', state: 'queued' } } })
  }
  const m = mount(f, () => Promise.resolve({ ok: true, json: () => Promise.resolve({ configured: true }) }), {}, { apiProxy, timers: true, me: { id: 'human:ann.lee' } })
  await new Promise(r => setTimeout(r, 0))
  m.click({ go: 'review' })
  m.click({ slide: sid })
  await new Promise(r => setTimeout(r, 10))
  m.click({ picopen: `${sid}.picture` })
  m.click({ picact: 'final' })
  await new Promise(r => setTimeout(r, 10))
  const w = m.writes.find(x => x.action.startsWith('picture final'))!
  const row = (w.obj as any).review.pictures[`${sid}.picture`] // eslint-disable-line @typescript-eslint/no-explicit-any
  assert.equal(row.action, 'final')
  assert.equal(row.by, 'human:ann.lee')
})

// ── UAT 2026-12-01: two clients' decks open at once; Try again now acts only on this document's own job ──
test('with a middleware, Try again now on a failed run starts the run again for this document and writes nothing', async () => {
  const p = proxy(reply('queued'))
  const m = mount(fixture('failed'), middleware(true), {}, { apiProxy: p.apiProxy, timers: true, manifest: { document_id: 'doc-tidewell' }, session: new Map() })
  await settle()
  m.click({ retry: 'check' })
  await settle()
  assert.deepEqual(p.calls, [{ kind: 'middleware', task: 'build_deck', input: {} }], 'the build is this page\'s own, through its own document')
  assert.equal(m.writes.length, 0)
  assert.match(m.toastEl.textContent, /starts again from this step/)
})

test('a job kept for another document is never resumed or polled; this document\'s own is', async () => {
  const other = new Map([['clan.deck.job.doc-tidewell', JSON.stringify({ doc: 'doc-halden', id: 'job_halden' })]])
  const p = proxy(reply('running'))
  mount(buildData(gateRun()), middleware(true), {}, { apiProxy: p.apiProxy, timers: true, manifest: { document_id: 'doc-tidewell' }, session: other })
  await settle()
  assert.equal(p.calls.some(c => c.input.job_id === 'job_halden'), false, 'another document\'s job is not touched')
  const legacy = new Map([['clan.deck.job.doc-tidewell', 'job_halden']])   // the old bare id names no document: not trusted
  const q = proxy(reply('running'))
  mount(buildData(gateRun()), middleware(true), {}, { apiProxy: q.apiProxy, timers: true, manifest: { document_id: 'doc-tidewell' }, session: legacy })
  await settle()
  assert.equal(q.calls.length, 0)
  const own = new Map([['clan.deck.job.doc-tidewell', JSON.stringify({ doc: 'doc-tidewell', id: 'job_own' })]])
  const r = proxy(reply('running'))
  mount(buildData(gateRun()), middleware(true), {}, { apiProxy: r.apiProxy, timers: true, manifest: { document_id: 'doc-tidewell' }, session: own })
  await settle()
  assert.deepEqual(r.calls, [{ kind: 'middleware', task: 'job_status', input: { job_id: 'job_own' } }])
})

test('a job this page starts is kept under its own document id', async () => {
  const ss = new Map<string, string>()
  const p = proxy(reply('queued'))
  const m = mount(buildData(gateRun()), middleware(true), {}, { apiProxy: p.apiProxy, timers: true, manifest: { document_id: 'doc-tidewell' }, session: ss })
  await settle()
  m.click({}, 'approve')
  await settle()
  assert.deepEqual(JSON.parse(ss.get('clan.deck.job.doc-tidewell')!), { doc: 'doc-tidewell', id: 'job_1' })
})

// ── package 05: quick step cuts (the mandatory path is five clicks; no rule changes) ──────────────────────

test('step cuts: Go with this route picks and approves in one click, as one decision shaped exactly like Pick this territory', () => {
  const two = mount(fixture('gate2'))
  two.click({ territory: 't3' })
  two.click({}, 'approve')
  const one = mount(fixture('gate2'))
  assert.ok(one.app.innerHTML.includes('data-territory-go="t3">Go with this route<'), 'every route offers its own action')
  assert.equal((one.app.innerHTML.match(/data-territory-go="t\d"/g) || []).length, 3)
  one.click({ territoryGo: 't3' })
  assert.equal(one.writes.length, 1, 'one click, one write')
  assert.equal(one.writes[0].action, 'approve territories')
  const norm = (m: ReturnType<typeof mount>) => JSON.parse(JSON.stringify(m.writes[0].obj, (k, v) => (k === 'at' ? 'T' : v)))
  assert.deepEqual(norm(one), norm(two), 'the same decision the two steps wrote')
  const w = (one.writes[0].obj as Write).run
  assert.deepEqual(plain(w.approvals.territories), { by: 'You', at: w.approvals.territories.at, decision: 'approve', picked: 't3' })
  assert.equal(w.decisions.at(-1).kind, 'approve')
  assert.equal(w.gate, null)
})

test('step cuts: Go with this route never fires outside gate 2 or while a route is being written', () => {
  const g1 = mount(fixture('gate1'))
  g1.click({ territoryGo: 't2' })
  assert.equal(g1.writes.length, 0, 'at gate 1 it does nothing')
  const g3 = mount(fixture('gate3'))
  g3.click({ territoryGo: 't2' })
  assert.equal(g3.writes.length, 0, 'at gate 3 it does nothing')
})

test('step cuts: Review carries Full screen and Export together; Export opens its files in place; no Present tab', () => {
  const m = mount(fixture('export-ready'))
  m.click({ go: 'review' })
  const h = m.app.innerHTML
  assert.match(h, /<div class="rtools" role="group" aria-label="Present and export"><button type="button" class="btn sm go pfull" data-act="fullscreen" aria-label="Full screen: only the slide\. Arrow keys or Space move, Esc leaves\.">Full screen<\/button><span class="expw" data-tour="deck.export">/)
  assert.ok(h.includes('data-act="exportmenu"'))
  assert.equal(h.includes('data-export-menu'), false, 'closed until asked')
  m.click({ act: 'exportmenu' })
  const o = m.app.innerHTML
  assert.ok(o.includes('data-export-menu'))
  for (const k of ['web', 'pptx', 'anim', 'pdf']) assert.ok(o.includes(`data-export="${k}"`), k)
  m.click({ act: 'fullscreen' })
  assert.ok(m.app.innerHTML.startsWith('<main class="present full"'), 'Full screen opens from the toolbar')
  m.key('Escape')
  assert.equal(stepOn(m.app.innerHTML), 'review', 'package 59: no Present tab; the three-step line marks the deck')
  assert.equal(/data-go="present"|<nav class="steps"/.test(m.app.innerHTML), false)
  m.click({ go: 'review' })
  assert.ok(m.app.innerHTML.includes('<main class="review">'))
})

test('step cuts: Review opens by itself when the build finishes, once, and Build\'s summary is still there', () => {
  const m = mount(fixture('check'))
  m.click({ go: 'build' })
  assert.equal(stepOn(m.app.innerHTML), 'build')
  const d = (m.win.__CLAN__ as { data: Fx }).data
  d.run = fixture('done').run
  d.deck = fixture('done').deck
  m.click({ go: 'build' })   // any redraw: the run is now done, so the person is taken to Review
  assert.ok(m.app.innerHTML.includes('<main class="review">'), 'opened Review')
  m.click({ go: 'build' })
  assert.ok(m.app.innerHTML.includes('>The deck is ready for you</h1>'), 'the done summary is still there')
  assert.match(m.app.innerHTML, /data-go="review">Open the deck</)
})

test('step cuts: Start says the defaults on its four menus, and a person who never opens one builds with the same values', () => {
  const m = mount({ inputs: { prompt: { client: 'C', project: 'P', text: 'A deck.' }, kind: 'agency', format: 'pitch' } })
  const h = m.app.innerHTML
  assert.deepEqual([...h.matchAll(/<span data-menu-value>([^<]*)<\/span>/g)].map(x => x[1]), ['Agency pitch (default)', 'Presented', 'Standard look', 'Storyline only'])
  for (const c of ['data-size=', 'data-mkpics=']) assert.ok(h.includes(c), c + ' still drawn under Change, so each control keeps its behaviour')
  assert.equal(h.includes('data-dpick'), false, 'a closed menu draws no choices')
  m.click({ menu: 'type' })
  assert.ok(m.app.innerHTML.includes('data-dpick'))
  m.click({ menu: 'type' })
  assert.equal(m.app.innerHTML.includes('data-dpick'), false, 'pressed again, it closes')
  const w = mount({ inputs: { prompt: { client: 'C', project: 'P', text: 'A deck.' }, kind: 'agency', format: 'pitch' } })
  w.click({ mkpics: '0' })
  assert.deepEqual(plain(w.writes.map(x => x.action)).length, 1)
  assert.equal(((w.writes[0].obj as Fx).look as Fx).make_pictures.on, false, 'the value written is unchanged: look.make_pictures')
})

test('step cuts: the scripted default path is five clicks, and each gate still needs its own approval', async () => {
  // Build deck (the Start values are untouched), Approve storyline, Go with this route, Approve idea, Present.
  const clicks: string[] = []
  const form = { client: { value: 'C' }, project: { value: 'P' }, agency: { value: '' }, ptext: { value: 'A deck for Fernley.' } }
  const s = mount({ inputs: { prompt: { client: 'C', project: 'P', text: 'A deck for Fernley.' }, kind: 'agency', format: 'pitch' } }, middleware(true), form, { apiProxy: proxy(reply('queued')).apiProxy, timers: true })
  await settle()
  s.click({}, 'build'); clicks.push('Build deck'); await settle()
  assert.deepEqual(plain(s.writes.map(w => w.action)), ['start deck'])
  assert.deepEqual(plain(Object.keys((s.writes[0].obj as Fx).inputs).sort()), ['format', 'kind', 'prompt'], 'the Start values written are the same as before')
  const g1 = mount(fixture('gate1')); g1.click({}, 'approve'); clicks.push('Approve storyline')
  assert.equal(g1.writes[0].action, 'approve storyline')
  const g2 = mount(fixture('gate2')); g2.click({ territoryGo: 't1' }); clicks.push('Go with this route')
  assert.equal(g2.writes[0].action, 'approve territories')
  const g3 = mount(fixture('gate3')); g3.click({}, 'approve'); clicks.push('Approve idea')
  assert.equal(g3.writes[0].action, 'approve idea')
  const r = mount(fixture('export-ready')); r.click({ go: 'review' })
  assert.ok(r.app.innerHTML.includes('data-export="pptx"') && r.app.innerHTML.includes('data-act="fullscreen"'), 'Export sits on the same screen as Full screen')
  r.click({ act: 'fullscreen' }); clicks.push('Present')
  assert.ok(r.app.innerHTML.startsWith('<main class="present full"'))
  assert.equal(clicks.length, 5)
})

// ── deck-thumbnails: the Review rail draws the engine's own slides (render_web's deck.html), small ─────────────────────────
// A deck.html as render_web writes it: one <style> in the head (the theme on :root, the fonts as @font-face, the page-level html,body rule),
// then one <section class="slide ..." id="sNN"> per slide on the stage, then the deck's own script.
const FACE_SRC = 'data:font/ttf;base64,AAEAAA=='
const builtDeck = (ids: string[], o: { stage?: string } = {}) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Fernley: Refill</title><link rel="icon" href="data:,">
<style>
:root{--ink:#14161B;--paper:#FFFFFF;--accent:#C2410C;--body:'Source Sans 3', Arial, sans-serif}
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:var(--body);-webkit-font-smoothing:antialiased}
.slide{position:absolute;inset:0;display:flex;flex-direction:column;padding:72px 112px 0;background:var(--paper);color:var(--ink);--s:1}
.slide .body{display:flex}
html,body{height:100%;background:#0e1319;overflow:hidden}
.slide{opacity:0;visibility:hidden;pointer-events:none}
.rv,.w{opacity:0}
@import url(https://evil.example/x.css);
@font-face{font-family:'Archivo';font-weight:100 900;src:local('Archivo'),url(${FACE_SRC}) format('truetype')}
@font-face{font-family:'Source Sans 3';font-weight:200 900;src:local('Source Sans 3'),url(${FACE_SRC}) format('truetype')}${o.stage || ''}
</style></head>
<body><div id="app"><div id="view"><div id="bar"></div><div id="stage">
${ids.map((id, i) => `<section class="slide t-${i ? 'content' : 'title'}${i % 2 ? ' dark' : ''}" id="${id}" data-steps="2" aria-label="Slide ${i + 1}: Slide ${i + 1}"><header><h1 class="rv">Slide ${i + 1} of the deck</h1></header>` +
  `<div class="body"><p class="w">Words</p><img src="${PNG}" alt="a"><img src="https://evil.example/${i}.png" onerror="alert(1)" alt="b"><a href="javascript:alert(1)">x</a></div>` +
  `<script>alert(${i})</script><iframe src="https://evil.example/f"></iframe></section>`).join('\n')}
</div><div id="ov"></div></div></div>
<script type="application/json" id="deck-meta">[]</script>
<script>document.title='x'</script></body></html>
`

test('deck-thumbnails: the built deck.html is cut into one still, safe slide per section, its fonts apart and its stylesheet shadow-ready', () => {
  const ids = Array.from({ length: 12 }, (_, i) => 's' + String(i + 1).padStart(2, '0'))
  const t = L.thumbsFromHtml(builtDeck(ids))!
  assert.ok(t, 'a deck with slides parses')
  assert.deepEqual(plain(t.ids), ids, 'one entry per section, in deck order')
  assert.equal(Object.keys(t.slides).length, 12)
  assert.deepEqual([t.w, t.h], [1920, 1080], 'the stage a 16:9 deck is drawn on')
  for (const id of ids) {
    const s = t.slides[id]
    assert.ok(s.startsWith('<section class="slide cur still t-') && s.endsWith('</section>'), 'drawn still, as the deck\'s own overview draws its thumbnails')
    assert.ok(s.includes(`id="${id}"`) && s.includes('Slide ') && s.includes(`<img src="${PNG}" alt="a">`), 'the slide and its inline picture stay')
    assert.doesNotMatch(s, /<script|<iframe|onerror|evil\.example|javascript:/, 'nothing that runs or fetches is left')
  }
  assert.equal(t.fonts.length, 2)
  assert.ok(t.fonts.every(f => f.startsWith('@font-face{') && f.includes(FACE_SRC)), 'the faces go to the page, where Chrome honours them')
  assert.doesNotMatch(t.css, /@font-face|@import|:root|html,body|evil\.example/)
  assert.match(t.css, /:host\{--ink:#14161B/, 'the theme reaches the shadow root')
  assert.match(t.css, /:host\{font-family:var\(--body\)/, 'the body font too')
  assert.ok(t.css.indexOf(':host{all:initial') >= 0 && t.css.indexOf(':host{all:initial') < t.css.indexOf(':host{font-family:var(--body)'), 'the reset comes before the deck\'s own font rule, or `all:initial` wipes the body font to Times')
  assert.ok(t.css.includes('.slide .body{display:flex}'), 'a class named body is left alone')
  assert.match(t.css, /\.slide\{opacity:1!important;visibility:visible!important/, 'the deck hides slides that are not on; a thumbnail shows its own')
  // a 4:3 deck says its stage (render_web.size_css), and the thumbnail takes that size
  const four = L.thumbsFromHtml(builtDeck(['s01'], { stage: '\n#stage{width:1440px;height:1080px}' }))!
  assert.deepEqual([four.w, four.h], [1440, 1080])
  // no slide, nothing at all, or junk: null, and the rail keeps its text cards
  assert.equal(L.thumbsFromHtml('<html><body><p>no deck</p></body></html>'), null)
  assert.equal(L.thumbsFromHtml(null), null)
  assert.equal(L.thumbsFromHtml('<section class="slide" id="s01">never closed'), null)
})

test('deck-thumbnails: the rail draws the real slide first, then its picture, then the text card; a waiting change is changed since built', () => {
  const t = L.thumbsFromHtml(builtDeck(['s01', 's02']))
  assert.deepEqual(plain(L.railThumb('s01', t, { s01: PNG })), { kind: 'real', src: '' })
  assert.deepEqual(plain(L.railThumb('s03', t, { s03: PNG })), { kind: 'png', src: PNG }, 'not in deck.html: its picture')
  assert.deepEqual(plain(L.railThumb('s03', null, { s03: PNG })), { kind: 'png', src: PNG })
  assert.deepEqual(plain(L.railThumb('s03', t, { s03: 'https://evil.example/x.png' })), { kind: 'text', src: '' }, 'a picture is only ever a data: URL')
  assert.deepEqual(plain(L.railThumb('s03', t, {})), { kind: 'text', src: '' })
  assert.deepEqual(plain(L.railThumb('s01', null, null)), { kind: 'text', src: '' })
  assert.deepEqual(plain(L.changedSinceBuilt([{ slide: 's02', change: 'shorter', status: 'waiting' }, { slide: 's03', change: 'shorter', status: 'applied' }, null, { slide: 4, status: 'waiting' }])), { s02: true })
  assert.deepEqual(plain(L.changedSinceBuilt(undefined)), {})
})

/** A page with the browser pieces the thumbnails use: shadow roots, a shared stylesheet, an observer the test drives, and boxes read from the markup. */
function thumbPage(f: Record<string, unknown>, deck: string | null, o: { shadow?: boolean; stage?: number; hold?: boolean } = {}) {
  const ios: { cb: (es: { target: unknown; isIntersecting: boolean }[]) => void; seen: Box[]; off: boolean }[] = []
  class IO { cb: (es: { target: unknown; isIntersecting: boolean }[]) => void; seen: Box[] = []; off = false
    constructor(cb: (es: { target: unknown; isIntersecting: boolean }[]) => void) { this.cb = cb; ios.push(this) }
    observe(b: Box) { this.seen.push(b) }
    disconnect() { this.off = true } }
  class Sheet { text = ''; replaceSync(t: string) { this.text = t } }
  type Host = { style: Record<string, string>; parentNode: Box | null; shadowRoot: { innerHTML: string; adoptedStyleSheets: unknown[] } | null; attachShadow(): unknown }
  type Box = { dataset: { pv: string }; clientWidth: number; kids: Host[]; appendChild(n: Host): void; removeChild(n: Host): void }
  const made: Host[] = [], head: { id: string; textContent: string }[] = []
  let boxes: Box[] = [], seenHtml = ''
  // deck-rail-previews: every file the page asks for (a failure is not asked for in a loop); with o.hold, deck.html answers on release()
  const asked: string[] = []
  let release = () => {}
  const held = o.hold ? new Promise<void>(r => { release = r }) : Promise.resolve()
  const apiProxy = (_k: string, p: { task: string; input: { name?: string } }) => (asked.push(String(p.input.name)), deck === null || p.input.name !== 'deck.html')
    ? Promise.resolve({ ok: false, error: 'no_file' })
    : held.then(() => ({ ok: true, data: { api: 'napkin.middleware/1', result: { name: p.input.name, media_type: 'text/html', data_b64: Buffer.from(deck).toString('base64') } } }))
  const globals = o.shadow === false ? {} : { Element: Object.assign(function Element() {}, { prototype: { attachShadow() {} } }), IntersectionObserver: IO, CSSStyleSheet: Sheet }
  const m = mount(f, middleware(true), {}, { apiProxy, globals })
  Object.assign(m.doc, {
    head: { appendChild: (n: { id: string; textContent: string }) => { head.push(n) } },
    createElement: (tag: string) => {
      const h: Host = { style: {}, parentNode: null, shadowRoot: null, attachShadow() { this.shadowRoot = { innerHTML: '', adoptedStyleSheets: [] }; return this.shadowRoot } }
      if (tag === 'div') made.push(h)
      return h
    },
    querySelector: () => null,
    querySelectorAll: (sel: string) => {
      if (sel !== '.pv[data-pv]') return []
      if (m.app.innerHTML !== seenHtml) {   // the page drew again: new boxes, as innerHTML makes new elements
        seenHtml = m.app.innerHTML
        boxes = [...seenHtml.matchAll(/<span class="pv" data-pv="([^"]+)"/g)].map(x => ({ dataset: { pv: x[1] }, clientWidth: 192, kids: [] as Host[],
          appendChild(n: Host) { if (n.parentNode) n.parentNode.removeChild(n); n.parentNode = this; this.kids.push(n) },
          removeChild(n: Host) { this.kids = this.kids.filter(k => k !== n); n.parentNode = null } }))
      }
      return boxes
    },
  })
  // deck-big-slide: with o.stage, the page's #rstage box (o.stage px wide) while the markup has one; it reads its slide from the markup
  type Stage = { clientWidth: number; kids: Host[]; getAttribute(k: string): string | null; appendChild(n: Host): void; removeChild(n: Host): void }
  const stage: Stage = { clientWidth: o.stage || 0, kids: [],
    getAttribute: (k: string) => (k === 'data-stage' ? /<div id="rstage" class="rstage"(?: data-tour="deck.slide")? data-stage="([^"]+)"/.exec(m.app.innerHTML)?.[1] ?? null
      : k === 'data-parts' ? (/<div id="rstage"[^>]* data-parts[ >]/.test(m.app.innerHTML) ? '' : null) : null),   // package 65: Review's stage takes clicks
    appendChild(n: Host) { if (n.parentNode) (n.parentNode as unknown as Stage).removeChild(n); n.parentNode = this as unknown as Box; this.kids.push(n) },
    removeChild(n: Host) { this.kids = this.kids.filter(k => k !== n); n.parentNode = null } }
  const byId = m.doc.getElementById as (id: string) => unknown
  if (o.stage) m.doc.getElementById = (id: string) => (id === 'rstage' ? (m.app.innerHTML.includes('<div id="rstage"') ? stage : null) : byId(id))
  const io = () => ios.filter(x => !x.off).at(-1)!
  return { m, io, made, head, boxes: () => boxes, stage, asked, release: () => release() }
}
const thumbDone = () => { const f = fixture('done') as Fx; return { f, ids: (f.deck.order as string[]).filter(id => f.deck.slides[id]) } }

test('deck-thumbnails: Review mounts only the thumbnails the rail shows, keeps what it built, and drops one that scrolls away', async () => {
  const { f, ids } = thumbDone()
  assert.ok(ids.length >= 5, 'enough slides to have a window')
  const p = thumbPage(f, builtDeck(ids))
  await settle()
  p.m.click({ go: 'review' })
  await new Promise(r => setTimeout(r, 10))
  const h = p.m.app.innerHTML
  for (const id of ids) assert.ok(h.includes(`<button class="thumb has-pv" data-slide="${id}"`), 'every slide in deck.html has its preview box')
  // one-booth: the preview on top, then the number and the title on one line, then the status line
  assert.match(h, /<button class="thumb has-pv" data-slide="[^"]+"[^>]*><span class="pv" data-pv="[^"]+"><\/span><span class="th-l"><span class="n">01<\/span><span class="t">[^<]+<\/span><\/span><span class="th-s"><span class="st \w+">[^<]+<\/span>/, 'the preview first, then the number and title, then the status')
  const io = p.io()
  assert.equal(io.seen.length, ids.length, 'every box is watched')
  assert.equal(p.made.length, 0, 'nothing is built before it is in view')
  assert.ok(p.head.some(s => s.id === 'deck-thumb-fonts' && (s.textContent.match(/@font-face/g) || []).length === 2), 'the deck\'s fonts are hoisted to the page')
  // the rail shows the first three
  io.cb(io.seen.map((b, i) => ({ target: b, isIntersecting: i < 3 })))
  const mounted = p.boxes().filter(b => b.kids.length)
  assert.deepEqual(mounted.map(b => b.dataset.pv), ids.slice(0, 3), 'only the visible window is mounted')
  assert.equal(p.made.length, 3)
  const first = mounted[0].kids[0]
  assert.ok(first.shadowRoot!.innerHTML.startsWith(`<section class="slide cur still t-title" id="${ids[0]}"`), 'the engine\'s own slide, in its shadow root')
  assert.equal(first.shadowRoot!.adoptedStyleSheets.length, 1)
  assert.ok(mounted.every(b => b.kids[0].shadowRoot!.adoptedStyleSheets[0] === first.shadowRoot!.adoptedStyleSheets[0]), 'one stylesheet shared by every thumbnail')
  assert.equal(first.style.transform, 'scale(0.1)', 'scaled to the box: 192 / 1920')
  assert.deepEqual([first.style.width, first.style.height], ['1920px', '1080px'])
  // the first scrolls away: unmounted; the next comes in
  io.cb([{ target: io.seen[0], isIntersecting: false }, { target: io.seen[3], isIntersecting: true }])
  assert.deepEqual(p.boxes().filter(b => b.kids.length).map(b => b.dataset.pv), ids.slice(1, 4))
  // drawn again (another slide picked): the built thumbnail moves into the new box, it is not built again
  p.m.click({ slide: ids[2] })
  const again = p.io()
  assert.notEqual(again, io, 'a fresh observer for the fresh boxes')
  again.cb([{ target: again.seen[1], isIntersecting: true }])
  assert.equal(p.made.length, 4, 'no rebuild for a slide already built')
  assert.equal(p.boxes()[1].kids.length, 1)
  assert.ok(p.m.app.innerHTML.includes(`data-slide="${ids[2]}" aria-current="true"`), 'selection is as before')
})

test('deck-thumbnails: with no shadow roots, no deck.html, or a deck.html with no slides, the rail draws no real slide: each item is its sketch over the same lines', async () => {
  // deck-rail-previews (package 32): this was "the rail is the text cards it was"; the owner wants a picture per slide, never a text list.
  // The same three cases: no real slide box and nothing built (as before), and now the sketch, then the unchanged number, title and status.
  const { f, ids } = thumbDone()
  const text = (h: string) => [...h.matchAll(/<button class="thumb has-pv" data-slide="(\w+)"[^>]*><span class="pv drawn" data-drawn="\1"[^>]*><svg [^>]*>[\s\S]*?<\/svg><\/span><span class="th-l"><span class="n">[^<]*<\/span><span class="t">[^<]*<\/span><\/span><span class="th-s">/g)].map(x => x[1])
  for (const [deck, shadow] of [[builtDeck(ids), false], [null, true], ['<html><body>no slides</body></html>', true]] as [string | null, boolean][]) {
    const p = thumbPage(f, deck, { shadow })
    await settle()
    p.m.click({ go: 'review' })
    await new Promise(r => setTimeout(r, 10))
    const h = p.m.app.innerHTML
    assert.equal(h.includes('data-pv=') || h.includes('class="pv"'), false, 'no real slide box')
    assert.deepEqual(text(h), ids, 'the sketch, then the number, title and status for every slide')
    assert.equal(p.made.length, 0)
    assert.equal((h.match(/data-rail-note/g) || []).length, 1, 'and the rail says, once, that these are sketches')
  }
})

test('deck-thumbnails: a slide with a change waiting for the next build says so on its thumbnail, and only that slide', async () => {
  const { f, ids } = thumbDone()
  const p = thumbPage({ ...f, change_requests: [{ slide: ids[1], change: 'shorter', at: 't', status: 'waiting' }] }, builtDeck(ids))
  await settle()
  p.m.click({ go: 'review' })
  await new Promise(r => setTimeout(r, 10))
  const h = p.m.app.innerHTML
  assert.equal((h.match(/data-changed-since-built/g) || []).length, 1)
  assert.match(h, new RegExp(`data-slide="${ids[1]}"><span class="pv" data-pv="${ids[1]}"><span class="pv-chg" data-changed-since-built title="The slide shows your change. The downloads get it when you update the files.">Not in the files yet</span></span><span class="th-l">`))
})

// ── deck-rail-previews (package 32): the rail shows every slide small, as PowerPoint, Keynote, Canva and Pitch do, even with no render ──
// Owner, 2026-12-06: "the left label should show the slides in small like other tools, not text". In a workspace with no render service
// the rail was number + title + status only, because the previews come from deck.html and the failed fetch was swallowed.
// Corrib Oat Co. and Fernley are invented clients.
const railItems = (h: string) => [...h.matchAll(/<button class="thumb[^"]*" data-slide="(\w+)"[^>]*>([\s\S]*?)<\/button>/g)].map(x => ({ id: x[1], body: x[2] }))
const textOf = (h: string) => h.replace(/<svg[\s\S]*?<\/svg>/g, '').replace(/<[^>]+>/g, '|').split('|').filter(t => t.trim())

test('deck-rail-previews: each slide is sketched from its own data: its layout, a deciding block or its type picks the shape; the dark slides are dark', () => {
  const f = (s: unknown) => plain(L.miniForm(s))
  assert.deepEqual(f({ type: 'title', title: 'Morning Run', blocks: [{ kind: 'text', text: 'A response to the brief.' }] }), { form: 'cover', dark: true, pic: false, title: 11, lines: [24] })
  assert.equal(f({ type: 'idea', title: 'Run on oats' }).form, 'statement')
  assert.equal(f({ type: 'idea' }).dark, true)
  for (const t of ['title', 'idea', 'next_step', 'appendix', 'close']) assert.equal(f({ type: t }).dark, true, t + ' is drawn dark, as render_web dark_types')
  for (const t of ['insight', 'real_question', 'team', 'chart', 'brief_restated']) assert.equal(f({ type: t }).dark, false, t + ' is on paper')
  assert.deepEqual(f({ type: 'insight', title: 'Runners reach for oat', blocks: [{ kind: 'bullets', text: '3 in 5 club runners' }, { kind: 'bullets', items: ['one', 'three'] }] }).lines, [19, 3, 5])
  assert.equal(f({ type: 'insight', blocks: [{ kind: 'bullets', text: 'x' }] }).form, 'list')
  assert.equal(f({ type: 'insight', blocks: [{ kind: 'table', rows: [['a', 'b']] }] }).form, 'table', 'a table block decides')
  assert.equal(f({ type: 'insight', blocks: [{ kind: 'stats', items: [] }] }).form, 'stats')
  assert.equal(f({ type: 'team' }).form, 'people')
  assert.equal(f({ type: 'timeline' }).form, 'timeline')
  assert.equal(f({ type: 'competition' }).form, 'compare')
  assert.equal(f({ type: 'traction' }).form, 'chart')
  assert.equal(f({ type: 'insight', layout: { id: 'kpi_row', chosen_by: 'rule' }, blocks: [{ kind: 'table', rows: [] }] }).form, 'stats', 'the layout the engine chose comes first')
  assert.equal(f({ type: 'title', layout: { id: 'big_statement', chosen_by: 'rule' } }).form, 'cover', 'the cover stays a cover')
  assert.equal(f({ type: 'execution', layout: { id: 'image_left', chosen_by: 'rule' } }).pic, true, 'a picture layout has a picture box')
  assert.equal(f({ type: 'insight', slots: { picture: { kind: 'image', image: { kind: 'photo' } } } }).pic, true, 'so does a picture slot')
  assert.equal(f({ type: 'insight', slots: { body: { kind: 'text', text: 'x' } } }).pic, false)
  assert.equal(f({ type: 'insight', blocks: Array.from({ length: 9 }, () => ({ kind: 'bullets', text: 'line' })) }).lines.length, 5, 'five lines at most')
  for (const junk of [null, undefined, 5, 'x', [], { type: 7, blocks: 'x', layout: 'x', slots: 3 }]) assert.deepEqual(f(junk), { form: 'list', dark: false, pic: false, title: 0, lines: [] }, String(junk))
})

test('deck-rail-previews: the sketch is one 16:9 svg of shapes in the deck’s colours: no words, its tone from the slide, its shape from the form', () => {
  const look = L.miniLook({ meta: { theme: { colors: { ink: '0B2545', accent: 'F2A541', on_dark: 'FAFAF7', paper: 'not a colour' } } } })
  assert.deepEqual(plain(look), { ink: '#0B2545', paper: '#FFFFFF', accent: '#F2A541', muted: '#5B6773', tint: '#EEF1F4', on: '#FAFAF7', cover: true }, 'the deck’s theme, junk ignored')
  assert.deepEqual(plain(L.miniLook(null)), { ink: '#1B2430', paper: '#FFFFFF', accent: '#E8A33D', muted: '#5B6773', tint: '#EEF1F4', on: '#F5F3EE', cover: false }, 'else render_pptx’s THEME')
  const words = 'Corrib Oat Co. reaches club runners at 7am'
  const slides: Record<string, unknown> = {
    cover: { type: 'title', title: words, blocks: [{ kind: 'text', text: words }] },
    list: { type: 'insight', title: words, blocks: [{ kind: 'bullets', text: words }, { kind: 'bullets', text: 'short' }] },
    table: { type: 'insight', title: words, blocks: [{ kind: 'table', rows: [['Week', 'Reach'], ['1', '40%']] }] },
    chart: { type: 'traction', title: words },
    stats: { type: 'measurement', title: words },
    people: { type: 'team', title: words },
    timeline: { type: 'timeline', title: words },
    pic: { type: 'execution', title: words, layout: { id: 'image_left', chosen_by: 'rule' }, blocks: [{ kind: 'bullets', text: words }] },
  }
  const seen = new Set<string>()
  for (const [name, s] of Object.entries(slides)) {
    const svg = L.miniSlide(s, look)
    assert.match(svg, /^<svg viewBox="0 0 160 90" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">(?:<(?:rect|circle|path)\b[^<>]*\/>)+<\/svg>$/, name + ': shapes only, hidden from screen readers')
    assert.equal(textOf(svg.replace(/^<svg/, '<x').replace(/<\/svg>$/, '</x>')).length, 0, name + ': no text node')
    assert.equal(svg.includes('Corrib') || svg.includes('runners'), false, name + ': never the slide’s words')
    assert.ok(svg.includes('fill="#F2A541"'), name + ': the accent bar')
    seen.add(svg.replace(/="[\d.]+"/g, '=""'))   // the shapes, not the sizes
  }
  assert.equal(seen.size, Object.keys(slides).length, 'each form draws its own shape')
  assert.ok(L.miniSlide(slides.cover, look).startsWith('<svg viewBox="0 0 160 90" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false"><rect width="160" height="90" fill="#0B2545"/>'), 'a dark slide is on the ink')
  assert.ok(L.miniSlide(slides.list, look).includes('<rect width="160" height="90" fill="#FFFFFF"/>'), 'a light slide is on paper')
  assert.ok(L.miniSlide(slides.cover, look).includes('fill="#FAFAF7"'), 'its title block in the words’ colour on dark')
  assert.ok(L.miniSlide(slides.list, look).includes('fill="#0B2545"'), 'and in ink on paper')
  const longT = (n: number) => (L.miniSlide({ type: 'insight', title: 'x'.repeat(n) }).match(/<rect /g) || []).length
  assert.equal(longT(60) - longT(10), 1, 'a long title takes two lines')
  for (const junk of [null, 5, 'x', { type: 'title' }]) assert.match(L.miniSlide(junk), /^<svg viewBox="0 0 160 90"/, 'never throws')
})

test('deck-rail-previews: with no render here, every rail item has one sketch in the real thumbnail’s box, no words beyond its lines, and one quiet line says so', () => {
  const f = fixture('done') as Fx, ids = (f.deck.order as string[]).filter(id => f.deck.slides[id])
  const m = mount(f)   // no deck builder in this workspace: nothing to cut
  m.click({ go: 'review' })
  const h = m.app.innerHTML, items = railItems(h)
  assert.deepEqual(items.map(x => x.id), ids)
  for (const { id, body } of items) {
    const x = f.deck.slides[id] as { title: string; section: string }
    assert.equal((body.match(/<span class="pv\b/g) || []).length, 1, id + ': one preview')
    assert.ok(body.startsWith(`<span class="pv drawn" data-drawn="${id}"`), id + ': the preview first')
    const pv = /^<span class="pv drawn"[^>]*>([\s\S]*?)<\/span><span class="th-l">/.exec(body)![1]
    assert.match(pv, /^<svg viewBox="0 0 160 90"[^>]*>[\s\S]*<\/svg>$/, id + ': the sketch, nothing else in the box')
    // the button's words: the number and the one-line title, then the status line (status, section): nothing from the sketch
    const st = (L as unknown as { STATUS: Record<string, { label: string }> }).STATUS[L.statusOf(x)].label
    const want = [String(ids.indexOf(id) + 1).padStart(2, '0'), x.title || x.section, st].concat(x.title && x.section !== x.title ? [x.section] : [])
    assert.deepEqual(textOf(body).map(t => t.replace(/&amp;/g, '&').replace(/&#39;/g, "'")), want, id)
    assert.match(body, new RegExp(`^<span class="pv drawn" data-drawn="${id}" data-form="\\w+" data-tone="\\w+" title="[^"]+">`), id + ': its title only as a tooltip')
  }
  assert.ok(h.includes('<button class="thumb has-pv" data-slide="s01"'), 'the preview layout: 128px, the title on one line')
  // the box is the real thumbnail's: .pv (16:9) in the 128px column; the svg fills it
  assert.match(css, /\.thumb\.has-pv>span\{width:100%\}/, 'the sketch fills the rail’s width')
  assert.match(css, /(?:^|\n)\.pv\{position:relative;display:block;width:100%;aspect-ratio:16\/9;/)
  assert.match(css, /\.pv\.drawn svg\{display:block;width:100%;height:100%\}/)
  // light for every slide here: dark is the cover of a deck that records its colours (the sketch test above), as the big slide
  const tone = (id: string) => new RegExp(`data-drawn="${id}" data-form="\\w+" data-tone="(\\w+)"`).exec(h)![1]
  assert.deepEqual(['s01', 's02', 's03', 's04', 's05', 's06', 's07'].map(tone), ['light', 'light', 'light', 'light', 'light', 'light', 'light'], 'package 43: this deck records no colours, so its cover is white on the big slide and in the rail')
  assert.ok(items[0].body.includes('<rect width="160" height="90" fill="#FFFFFF"/>') && items[2].body.includes('<rect width="160" height="90" fill="#FFFFFF"/>'))
  assert.equal(new RegExp('data-drawn="s06" data-form="(\\w+)"').exec(h)![1], 'people', 'the team slide is its people')
  // the quiet line, once, at the top of the rail, in plain words
  const nav = /<nav class="frost rail" aria-label="Slides">([\s\S]*?)<\/nav>/.exec(h)![1]
  assert.match(nav, /^<div class="u-row u-mb">[\s\S]*?<\/div><p class="rail-note" data-rail-note>Sketched previews: the finished slides can’t be shown here\.<\/p><button class="thumb/)
  assert.equal((h.match(/data-rail-note/g) || []).length, 1)
  assert.doesNotMatch(nav, /TBC|To confirm|render|deck\.html|middleware|fetch/i, 'no jargon')
  assert.match(css, /\.rail-note\{margin:0 4px 4px;font-size:10px;line-height:1\.25;color:var\(--ink3\)\}/)
  // the appendix is sketched too
  m.click({ appendix: 'show' })
  const ax = railItems(m.app.innerHTML).filter(x => /^a\d/.test(x.id))
  assert.ok(ax.length > 0 && ax.every(x => x.body.includes('class="pv drawn"') && x.body.includes('data-tone="light"')))
})

test('deck-rail-previews: the real render replaces each sketch in the same box; the quiet line shows on failure only, never while it asks, and a failure is not asked for in a loop', async () => {
  const { f, ids } = thumbDone()
  // the render comes: before it, sketches and no line (no flash); after it, the real boxes, the same button, and still no line
  const ok = thumbPage(f, builtDeck(ids), { hold: true })
  assert.equal(ok.m.app.innerHTML.includes('data-rail-note'), false, 'no line before the page knows whether a deck builder is here')
  await settle()
  ok.m.click({ go: 'review' })
  await settle()
  const before = ok.m.app.innerHTML
  assert.ok(ok.asked.includes('deck.html'), 'it asked')
  assert.equal(railItems(before).filter(x => x.body.startsWith(`<span class="pv drawn" data-drawn="${x.id}"`)).length, ids.length, 'a sketch while the render is on its way')
  assert.equal(before.includes('data-rail-note'), false, 'no line while it asks')
  ok.release()
  await new Promise(r => setTimeout(r, 10))
  const after = ok.m.app.innerHTML
  assert.equal(after.includes('class="pv drawn"'), false, 'every sketch gave way')
  assert.deepEqual(railItems(after).map(x => /^<span class="pv" data-pv="(\w+)"><\/span><span class="th-l">/.exec(x.body)?.[1]), ids, 'the real slide box in its place')
  assert.deepEqual([...after.matchAll(/<button class="([^"]+)" data-slide=/g)].map(x => x[1]), [...before.matchAll(/<button class="([^"]+)" data-slide=/g)].map(x => x[1]), 'the same button and box: nothing moves')
  assert.equal(after.includes('data-rail-note'), false, 'no line on success')
  assert.ok(ok.io().seen.length === ids.length, 'and the real ones mount as before')
  // the render fails: the line, once; asked for again once by the page drawing it, then no more until something changes
  const bad = thumbPage(f, null)
  await settle()
  bad.m.click({ go: 'review' })
  await new Promise(r => setTimeout(r, 10))
  assert.equal((bad.m.app.innerHTML.match(/data-rail-note/g) || []).length, 1, 'the line, once the fetch failed')
  // each draw the person causes may ask once more (the engine may have the file by now), as before; drawing the line itself asks once
  // more and then stops: with nobody doing anything, the count stands still
  const n = bad.asked.filter(a => a === 'deck.html').length
  assert.ok(n >= 1)
  await new Promise(r => setTimeout(r, 30))
  assert.equal(bad.asked.filter(a => a === 'deck.html').length, n, 'no loop of asks')
  bad.m.click({ slide: ids[1] })   // drawn again later: it may ask again (the engine may have the file by now); the line stays meanwhile
  assert.equal((bad.m.app.innerHTML.match(/data-rail-note/g) || []).length, 1, 'the line does not flicker while it asks again')
})

// ── deck-booth (package 08): the same Booth as Brief and Research, its view following what is picked ──────────────
// Owner decision 2026-12-05: Deck gets the Booth, adaptive: a slide, a beat, a route, a check, a line of the confirm list
// and a held-back slide each open their own view; nothing picked is its own state. Corrib Oat Co. is an invented client.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type BoothModel = Record<string, any>
const DB = vm.runInNewContext(`${logicRun}; typeof DeckBooth === 'undefined' ? null : DeckBooth`) as {
  parseRef(r: unknown): { kind: string; id: string; at: number } | null
  refFor(screen: string, r: unknown): { kind: string; id: string; at: number } | null
  canHide(w: unknown): boolean
  step(s: unknown, ev: unknown, w?: unknown): { open: boolean }
  model(data: unknown, p: unknown, ctx?: unknown): BoothModel | null
  waiting(data: unknown): number
  MIN: number
}
const boothDoc = (): Fx => ({
  inputs: { prompt: { client: 'Corrib Oat Co.', project: 'Morning Run', text: 'An oat drink for runners' } },
  run: { state: 'done', stages: [], gate: null, approvals: {} },
  evidence: {
    'brief:objectives': { kind: 'brief', text: 'Grow oat drink sales in Connacht by a fifth.' },
    f_ab12cd: { kind: 'research finding', text: 'finding: 3 in 5 club runners drink an oat drink after a run.' },
  },
  validation: { errors: 0, findings: { s02: [{ level: 'warn', message: 'headline partly supported: The 3 in 5 figure rests on one source', check: 'claim_fit' }] } },
  intake: { questions: [{ id: 'q_supply_team', text: 'Who presents, and who else is in the room?', kind: 'supply', fills: 'team' }] },
  deck: {
    order: ['s01', 's02', 's03'],
    requirements: { R1: { id: 'R1', kind: 'objective', text: 'Grow oat drink sales in Connacht', ref: 'brief:objectives' } },
    meta: { client: 'Corrib Oat Co.', confirm: [
      { ref: 'slide:team', kind: 'slide', text: 'Who presents.', why: 'still needs a person', slide: 's03', verified: null },
      { ref: 'brief:objectives', kind: 'figure', text: 'A fifth more sales.', why: 'the brief marks it to confirm', slide: 's02', verified: null },
    ] },
    slides: {
      s01: { type: 'title', section: 'Opening', title: 'Morning Run', status: 'from_source', blocks: [{ kind: 'text', text: 'A response to the brief.', refs: ['brief:objectives'] }], notes: 'Open warm.' },
      s02: { type: 'insight', section: 'Insight', title: 'Runners reach for oat', status: 'from_source', requirements: ['R1'],
        blocks: [{ kind: 'bullets', text: '3 in 5 club runners drink an oat drink after a run.', refs: ['f_ab12cd'], basis: 'sourced' }, { kind: 'bullets', text: 'Morning is the moment.', basis: 'opinion' }],
        claims: [{ text: '3 in 5 club runners drink an oat drink after a run.', refs: ['f_ab12cd'], basis: 'sourced' }, { text: 'Morning is the moment.', refs: [], basis: 'opinion' },
          { text: 'Sales up 20% in a year.', refs: [], basis: 'sourced' }],
        notes: 'Say it plainly.\nEvidence:\nf_ab12cd' },
      s03: { type: 'team', section: 'Team', title: 'Who presents', status: 'needs_human', blocks: [{ kind: 'text', text: '[Presenter name]', human: true }] },
    },
    reserve: [{ id: 'rv-proof-1a2b3c4d', type: 'proof', title: 'Why oat, why now', held: 'over_cap', why: 'Ask for it and it is built into the deck.', refs: ['f_ab12cd', 'f_gone99'], requirements: ['R1'],
      slide: { type: 'proof', title: 'Why oat, why now', blocks: [{ kind: 'bullets', text: 'Oat is the club runner’s pick.', refs: ['f_ab12cd'] }] } }],
  },
})
const boothCol = (h: string) => /<aside class="side booth" id="booth"[^>]*>([\s\S]*?)<\/aside><\/main>/.exec(h)?.[1] ?? ''
const boothViewOf = (h: string) => /<section class="bview" data-booth-view="(\w+)"[^>]*>([\s\S]*?)<\/section>/.exec(boothCol(h))
const BOOTH_HEAD = '<div class="booth-hd"><span class="booth-nm">Booth</span><span class="booth-sp"></span><button type="button" class="booth-hide" data-booth="hide" aria-label="Hide the Booth" aria-expanded="true" aria-controls="booth" aria-keyshortcuts="]">Hide<svg'

test('booth: a ref names what is picked and its kind picks the view; each screen shows only its own kinds', () => {
  assert.deepEqual(plain(DB.parseRef('slide:s04')), { kind: 'slide', id: 's04', at: 0 })
  assert.deepEqual(plain(DB.parseRef('check:s04:2')), { kind: 'check', id: 's04', at: 2 })
  assert.deepEqual(plain(DB.parseRef('confirm:brief:objectives')), { kind: 'confirm', id: 'brief:objectives', at: 0 })
  assert.deepEqual(plain(DB.parseRef('beat:3')), { kind: 'beat', id: '3', at: 3 })
  for (const bad of ['', 'slide:', 'beat:x', 'check:s04', 'gate:storyline', 'slide:a\nb', null, 7, {}]) assert.equal(DB.parseRef(bad), null, String(bad))
  assert.equal(DB.refFor('review', 'beat:1'), null, 'a beat is Build’s')
  assert.equal(DB.refFor('build', 'slide:s01'), null, 'a slide is Review’s')
  assert.equal(DB.refFor('start', 'slide:s01'), null, 'Start has no Booth')
  assert.equal(DB.refFor('build', 'route:t_2')?.kind, 'route')
})

test('booth: hidden or shown follows Brief’s rules; at 1100px and below it never hides', () => {
  const open = { open: true }, shut = { open: false }
  assert.equal(DB.step(open, { t: 'hide' }, 1400).open, false)
  assert.equal(DB.step(open, { t: 'toggle' }, 1400).open, false)
  assert.equal(DB.step(shut, { t: 'toggle' }, 1400).open, true)
  assert.equal(DB.step(shut, { t: 'pick' }, 1400).open, true, 'a pick brings it back')
  assert.equal(DB.step(open, { t: 'shell', open: false }, 1400).open, false, 'the shell’s stored choice')
  assert.equal(DB.step(open, { t: 'hide' }, DB.MIN - 1).open, true, 'too narrow to hide')
  assert.equal(DB.step(open, { t: 'hide' }, null).open, false, 'an unknown width may hide')
  assert.equal(DB.step(open, null).open, true)
})

test('booth: a slide view says what it says, its sources, the requirement it answers, its notes and what is still to confirm', () => {
  const m = DB.model(boothDoc(), DB.parseRef('slide:s02'))!
  assert.equal(m.kind, 'slide')
  assert.equal(m.eyebrow, 'Slide 02 · Insight')
  assert.deepEqual(plain(m.says.map((x: BoothModel) => x.text)), ['3 in 5 club runners drink an oat drink after a run.', 'Morning is the moment.'])
  assert.deepEqual(plain(m.sources), [{ where: 'A research finding', text: '3 in 5 club runners drink an oat drink after a run.' }])
  assert.deepEqual(plain(m.requirements), ['Grow oat drink sales in Connacht'])
  assert.equal(m.notes, 'Say it plainly.', 'the build’s evidence block is not notes')
  assert.deepEqual(plain(m.open), [{ ref: 'brief:objectives', text: 'A fifth more sales.', kind: 'A figure to check' }])
  const ph = DB.model(boothDoc(), DB.parseRef('slide:s03'))!
  assert.deepEqual(plain(ph.says), [{ text: 'Presenter name', ph: true }])
  assert.equal(DB.model(boothDoc(), DB.parseRef('slide:s99')), null, 'a slide that is gone')
})

test('booth: a check shows each figure and claim on its slide with what it traces to, or that it has no source', () => {
  const m = DB.model(boothDoc(), DB.parseRef('check:s02:0'))!
  assert.equal(m.kind, 'check')
  assert.equal(m.title, 'The evidence on the slide only partly supports the headline: The 3 in 5 figure rests on one source.')
  assert.equal(m.ok, false)
  const figs = plain(m.figures)
  assert.deepEqual(figs.map((f: BoothModel) => [f.text, f.number, f.traced]), [
    ['3 in 5 club runners drink an oat drink after a run.', true, true],
    ['Sales up 20% in a year.', true, false],
    ['Morning is the moment.', false, false],
  ], 'figures first, each once')
  assert.equal(figs[0].sources[0].where, 'A research finding')
  assert.equal(DB.model(boothDoc(), DB.parseRef('check:s02:9')), null)
})

test('booth: a line of the confirm list says what only a person can give, with its supply card; a figure says what it rests on', () => {
  const m = DB.model(boothDoc(), DB.parseRef('confirm:slide:team'))!
  assert.equal(m.kind, 'confirm')
  assert.equal(m.word, 'Needs you')
  assert.deepEqual(plain(m.needs), ['Presenter name'])
  assert.deepEqual(plain(m.supply), ['q_supply_team'])
  assert.match(m.ask, /never invents it/)
  assert.equal(m.slide.id, 's03')
  const f = DB.model(boothDoc(), DB.parseRef('confirm:brief:objectives'))!
  assert.deepEqual(plain(f.source), { where: 'The brief, objectives', text: 'Grow oat drink sales in Connacht by a fifth.' })
  assert.equal(f.why, 'The brief marks it to confirm')
  const noCard = boothDoc(); noCard.intake = {}
  assert.match(DB.model(noCard, DB.parseRef('confirm:slide:team'))!.ask, /exports as marked text/, 'no card: no card is promised')
})

test('booth: a held-back slide says why in our words, what it says, its sources and the ones it names but the deck does not spell out', () => {
  const m = DB.model(boothDoc(), DB.parseRef('reserve:rv-proof-1a2b3c4d'))!
  assert.equal(m.kind, 'reserve')
  assert.equal(m.eyebrow, 'Held back · Held back for length')
  assert.match(m.why, /keeps its sources/)
  assert.deepEqual(plain(m.says.map((x: BoothModel) => x.text)), ['Oat is the club runner’s pick.'])
  assert.equal(m.sources.length, 1)
  assert.equal(m.missing, 1)
  assert.deepEqual(plain(m.requirements), ['Grow oat drink sales in Connacht'])
  const e = DB.model(boothDoc(), null)!
  assert.equal(e.kind, 'empty')
  assert.deepEqual(plain(e.reserve), [{ ref: 'reserve:rv-proof-1a2b3c4d', label: 'Why oat, why now', note: 'Held back for length' }])
  // package 42: two lines to confirm; the slide to supply (s03) is the 'Who presents' line already, so it is one thing, not a second
  assert.equal(DB.waiting(boothDoc()), 2, 'two lines to confirm; the slide they ask for is not counted again')
  assert.equal(DB.waiting(boothDoc()), L.needsYou(boothDoc()).total, 'the edge tab reads the one list')
})

test('booth: a beat and a route from Build’s working copies; junk never throws', () => {
  const st = L.storyView(storyRun())!
  const b = DB.model({}, DB.parseRef('beat:1'), { beats: (st as { beats: unknown[] }).beats, editable: true, busy: false })!
  assert.equal(b.eyebrow, 'Storyline · Beat 2 of 3')
  assert.deepEqual(plain(b.tag), { label: 'From research', tone: 'ok' })
  assert.equal(b.from, 'Cites research, requirements · 7 refs')
  assert.deepEqual(plain(b.carries), [{ text: 'No germ-kill claim until the lab report', to: 'the guardrails slide' }])
  assert.equal(b.editable, true)
  const r = DB.model({}, DB.parseRef('route:t2'), { routes: [{ id: 't1', name: 'One' }, { id: 't2', name: 'Two', thought: 'A thought', why: 'It fits' }], picked: 't2', firstPick: 't2' })!
  assert.equal(r.eyebrow, 'Routes · Route 2 of 2')
  assert.equal(r.picked, true)
  assert.deepEqual(plain(r.tags.map((t: BoothModel) => t.label)), ['Blind judge’s first pick'])
  for (const junk of [null, 5, { deck: 5 }, { deck: { slides: 5, reserve: [null, 5] } }]) {
    assert.doesNotThrow(() => DB.model(junk, DB.parseRef('slide:s01')))
    assert.doesNotThrow(() => DB.model(junk, DB.parseRef('reserve:x')))
    assert.doesNotThrow(() => DB.model(junk, null))
  }
  assert.equal(DB.model({}, DB.parseRef('beat:7'), { beats: [] }), null)
})

// one-booth (package 27): the Booth is ONE panel, as Research's inspector. package 42 (owner, 2026-12-06): laid out as Brief's, with no view
// switch: the head, the agent's line, one body. Needs you and History are sections of the body; the slide's evidence and checks are thin
// lines under the big slide.

test('booth on Review: one panel, head, the agent line, one body, no view switch; nothing picked is the whole deck with Needs you and History', () => {
  const m = mount(boothDoc())
  let h = m.app.innerHTML, col = boothCol(h)
  assert.ok(col.startsWith(BOOTH_HEAD), 'the head Brief and Research have')
  assert.ok(col.includes('</svg></button></div>' + SIDE_IDLE + '<section class="bbody" aria-label="The whole deck">'), 'head, then the agent block (hidden: no agent is at work), then the one body')
  assert.equal(/booth-sw|data-tab=|data-sw/.test(h), false, 'no view switch, anywhere')
  assert.equal(/\.booth-sw/.test(css), false, 'and none of its rules')
  assert.equal((col.match(/<section class="bbody"/g) || []).length, 1, 'one body')
  assert.equal(/class="(?:card|frost|bview)\b/.test(col.slice(0, col.indexOf('<section class="bbody"'))), false, 'nothing is a card of its own beside the body')
  assert.match(css, /\.bbody>\.card,\.bbody>\.frost,\.bbody>\.bview\{padding:0;border:0;border-radius:0;background:none;box-shadow:none\}/, 'drawn flat, split by a hairline')
  assert.match(css, /\.bbody>\*\+\*\{border-top:1px solid var\(--line-soft\);padding-top:14px\}/)
  // nothing picked (booth-plain): the whole deck, plain: its state, Needs you, Approve, short folds, History, the quiet line at the foot
  assert.equal(boothViewOf(h), null, 'no view for nothing')
  const b = boothBody(h)
  assert.ok(b.startsWith('<div class="bplain" data-booth-whole><div class="bst"><b>Deck<span class="bst-chip ok">Built</span></b><span class="bst-t">3 slides</span></div>'))
  assert.ok(b.endsWith('<p class="bhint" data-booth-hint>Pick a slide in the rail, a check under the slide, or a line that needs you. What it says, where it came from and what it needs from you show here.</p></div>'))
  const order = ['class="bneeds"', 'class="bmain"', 'data-supply-fold', 'data-confirm-fold', 'data-held', 'data-history', 'data-booth-hint'].map(x => b.indexOf(x))
  assert.ok(order.every((x, i) => x > 0 && (i === 0 || x > order[i - 1])), 'Needs you, Approve, To supply, To verify, Held back, History, the hint: ' + order.join(','))
  assert.ok(col.includes('<details class="bfold" data-held><summary>Held back<small>1</small></summary>') && col.includes('data-sel="reserve:rv-proof-1a2b3c4d"'), 'a held-back slide to pick')
  assert.ok(b.includes('<details class="bfold" data-history><summary>History</summary><div class="bfold-b"><div data-history-list><p class="note">What a person did to this deck, from its record.</p><p class="note">Nothing has been signed off in this document yet.</p></div></div></details>'), 'History, a short fold')
  assert.equal(col.includes('Ask for a change') || col.includes('data-change='), false, 'no half-empty card: the slide’s tools wait for a slide')
  assert.equal(/data-slide-evidence|data-slide-checks/.test(col), false, 'the slide’s evidence and checks are not the Booth’s')
  m.click({ slide: 's02' })
  h = m.app.innerHTML; col = boothCol(h)
  const v = boothViewOf(h)!
  assert.equal(v[1], 'slide')
  assert.ok(col.includes('<section class="bbody" aria-label="What you picked"><section class="bview" data-booth-view="slide"'), 'the slide’s view opens the body')
  assert.ok(v[2].includes('<h3>Runners reach for oat</h3>') && v[2].includes('Grow oat drink sales in Connacht') && v[2].includes('Say it plainly.'))
  assert.ok(v[2].includes('data-sel="confirm:brief:objectives"'), 'what is still to confirm opens in its turn')
  assert.ok(col.includes('Ask for a change') && col.indexOf('Ask for a change') > col.indexOf('data-booth-view="slide"'), 'a slide keeps its tools under it')
  // package 67: the slide view's crumb, as Brief's part view: ← Deck › Slide 02
  assert.ok(v[2].startsWith('<div class="pcrumb"><button type="button" class="pback" data-booth="whole" title="Back to the whole deck. Esc goes back one step.">← Deck</button><span aria-hidden="true">›</span><span class="pname">Slide 02</span></div>'))
  assert.equal(col.includes('data-held') || col.includes('data-needs') || col.includes('data-history'), false, 'one thing at a time: the whole deck’s sections wait behind ← Deck')
})

// package 42: the slide's own panel under the big slide, each a thin line shut by default. Package 65: the Evidence line is gone; what the slide
// rests on is the Booth's Built from, which Why this slide opens.
test('package 65: no Evidence line under the big slide; Why this slide opens Built from in the Booth; Checks stays a thin line; a check opens in the Booth', () => {
  const m = mount(boothDoc())
  m.click({ slide: 's02' })
  let h = m.app.innerHTML
  const col = /<section class="stagecol"[^>]*>([\s\S]*?)<\/section><aside class="side booth"/.exec(h)![1]
  const strips = [...col.matchAll(/<div class="notes[^"]*" data-(notes|strip="(\w+)")/g)].map(x => x[2] || 'notes')
  assert.deepEqual(strips, ['notes', 'checks'], 'under the slide, in this order: no Evidence line')
  assert.equal(/data-act="evidence"|data-slide-evidence|id="revidence"/.test(h), false, 'the evidence strip is gone from the page')
  assert.equal(/function evidenceStrip|evOpen/.test(html), false, 'and from the page script')
  assert.ok(col.includes('<button type="button" class="notes-t" data-act="checks" aria-expanded="false">') && /<span class="notes-sum">\d+ of \d+ passed<\/span>/.test(col))
  // packages 65 and 67: Why this slide opens the slide view in the Booth (a Booth view, not an Evidence line under the slide), the keyboard on
  // Why this slide, with what it answers and Built from just above it
  const asked: string[] = []
  m.doc.querySelector = (q: string) => { asked.push(q); return { focus() {} } }
  m.click({ booth: 'whole' })
  assert.equal(boothViewOf(m.app.innerHTML), null)
  m.click({ act: 'why' })
  h = m.app.innerHTML
  assert.equal(boothViewOf(h)?.[1], 'slide', 'the Booth shows the slide view')
  assert.ok(boothViewOf(h)![2].includes('<div id="svWhy" tabindex="-1" data-why><h4>Why this slide</h4><ul class="bv-list"><li><span class="dot"></span><span>Grow oat drink sales in Connacht</span></li></ul>'), 'what in the brief it answers')
  assert.match(boothViewOf(h)![2], /<div id="svBuilt" tabindex="-1" data-built-from data-tour="deck.built-from"><h4>Built from<\/h4><div class="nsrc-list dsrc-list"><div class="nsrc nsrc-research dsrc" data-src-card="f_ab12cd" data-src-tool="research">/, 'package 68: its source a card in Research’s identity')
  assert.ok(boothViewOf(h)![2].includes('Click a statement or figure on the slide for what that line rests on.'), 'each line’s own sources open with the line')
  assert.ok(asked.includes('#svWhy'))
  // Checks: each check a button that opens it in the Booth
  m.click({ act: 'checks' })
  h = m.app.innerHTML
  assert.ok(h.includes('<div class="stack" data-slide-checks><button type="button" class="check" data-sel="check:s02:0">'))
  m.click({ sel: 'check:s02:0' })
  h = m.app.innerHTML
  assert.equal(boothViewOf(h)?.[1], 'check')
  assert.ok(h.includes('data-slide-checks'), 'the checks stay open under the slide, to pick the next')
  // a slide that cites nothing says so, in its Built from (package 67's slide view)
  m.click({ slide: 's03' })
  assert.ok(boothViewOf(m.app.innerHTML)![2].includes('<div id="svBuilt" tabindex="-1" data-built-from data-tour="deck.built-from"><h4>Built from</h4><p class="note">No source is attached to this slide’s lines yet. Click a statement or figure on the slide to attach one.</p></div>'))
  assert.match(css, /\.notes-t\{[^}]*min-height:44px/, 'each line opens on a 44px target')
})

test('booth on Review: a check under the slide, a Needs you line and a held-back slide each open their own view; back is the whole deck', () => {
  const m = mount(boothDoc())
  m.click({ slide: 's02' })
  m.click({ act: 'checks' })
  assert.ok(m.app.innerHTML.includes('<button type="button" class="check" data-sel="check:s02:0">'), 'each check is a button')
  m.click({ sel: 'check:s02:0' })
  let h = m.app.innerHTML, v = boothViewOf(h)!
  assert.equal(v[1], 'check')
  assert.ok(v[2].includes('<div class="eyebrow dark">A figure</div><p class="bv-p">Sales up 20% in a year.</p><p class="note">No source named: check it before the deck goes out.</p>'))
  assert.ok(v[2].includes('Our own line (opinion), no source needed.'))
  assert.ok(v[2].includes('<div class="id">A research finding</div>'))
  assert.equal(boothCol(h).includes('Ask for a change'), false, 'a check is its own view')
  m.click({ booth: 'whole' })
  h = m.app.innerHTML
  assert.equal(boothViewOf(h), null)
  // the whole deck's Needs you: each line once, a button that opens it in the Booth
  assert.ok(boothBody(h).includes('<div class="bneeds" data-needs data-tour="deck.needs"><div class="bneeds-h">Needs you · 2</div><ul><li><button type="button" class="bn-it" data-sel="confirm:slide:team"><span>Who presents.</span><small>Slide</small></button></li>' +
    '<li><button type="button" class="bn-it" data-sel="confirm:brief:objectives"><span>A fifth more sales.</span><small>Figure</small></button></li></ul></div>'), 'the slide to supply is the Who presents line, listed once')
  m.click({ sel: 'confirm:slide:team' })
  h = m.app.innerHTML; v = boothViewOf(h)!
  assert.equal(v[1], 'confirm')
  assert.ok(v[2].includes('Presenter name') && v[2].includes('data-verify="slide:team"') && v[2].includes('data-sel="slide:s03"'))
  assert.equal((boothCol(h).match(/data-supply="q_supply_team"/g) || []).length, 1, 'the supply card is in the view, to fill there, and only there')
  assert.equal(boothCol(h).includes('data-needs'), false, 'one thing at a time: the list is the whole deck’s, one press back')
  m.click({ sel: 'slide:s03' })
  assert.equal(boothViewOf(m.app.innerHTML)?.[1], 'slide')
  assert.ok(m.app.innerHTML.includes('data-slide="s03" aria-current="true"'), 'and the slide is the one on screen')
  m.click({ sel: 'reserve:rv-proof-1a2b3c4d' })
  v = boothViewOf(m.app.innerHTML)!
  assert.equal(v[1], 'reserve')
  assert.ok(v[2].includes('1 source is named here but not spelled out in this deck.'))
  assert.equal(v[2].includes('Ask for it'), false, 'no promise the screen cannot keep')
  assert.equal(boothCol(m.app.innerHTML).includes('Ask for a change'), false, 'the slide on screen’s tools are not offered for a held-back slide')
  m.key('Escape')
  assert.equal(boothViewOf(m.app.innerHTML), null, 'Esc lets go')
  assert.ok(m.app.innerHTML.includes('data-booth-hint'))
  // package 59: Full screen is the slide alone, with no Booth; Esc brings Review back with the Booth's Who presents line where it was
  m.click({ act: 'fullscreen' })
  assert.equal(m.app.innerHTML.includes('id="booth"') || m.app.innerHTML.includes('Who presents.'), false)
  m.key('Escape')
  assert.ok(boothBody(m.app.innerHTML).includes('<button type="button" class="bn-it" data-sel="confirm:slide:team"><span>Who presents.</span>'))
})

test('booth on Review: a picture goes back to the slide’s tools; a Needs you line keeps the keyboard; an unknown view word changes nothing', () => {
  const m = mount(boothDoc())
  m.click({ sel: 'check:s02:0' })
  assert.equal(boothViewOf(m.app.innerHTML)?.[1], 'check')
  m.click({ sel: 'reserve:rv-proof-1a2b3c4d' })
  m.click({ picopen: 's03.hero' })
  const h = m.app.innerHTML
  assert.equal(boothViewOf(h)?.[1], 'picture', 'package 66: a picture is the Booth\'s own view, with the panel in it')
  assert.ok(boothCol(h).includes('data-pic-panel'))
  const before = m.app.innerHTML
  m.click({ tab: 'evidence' })
  assert.equal(m.app.innerHTML, before, 'an old view switch press changes nothing: there is no switch')
  // a Needs you line keeps the keyboard after the page is drawn again (it is a data-sel button)
  const asked: string[] = []
  m.click({ booth: 'whole' })
  m.doc.querySelector = (q: string) => { asked.push(q); return { focus() {} } }
  m.doc.activeElement = { id: '', getAttribute: (k: string) => (k === 'data-sel' ? 'confirm:brief:objectives' : null) }
  m.click({ sel: 'confirm:brief:objectives' })
  assert.equal(asked[0], '[data-sel="confirm:brief:objectives"]')
})

test('booth: Hide closes the column and leaves a tab on the right edge with what waits; ] toggles; a rail slide leaves it hidden', () => {
  const m = mount(boothDoc())
  m.click({ booth: 'hide' })
  let h = m.app.innerHTML
  assert.match(h, /<main class="review booth-off">/)
  assert.match(h, /<button type="button" class="booth-edge has" id="boothEdge" data-booth="show" aria-controls="booth" aria-expanded="false" aria-label="Open the Booth, 2 waiting for you" aria-keyshortcuts="\]">/)
  m.click({ slide: 's01' })
  assert.match(m.app.innerHTML, /<main class="review booth-off">/, 'a hidden Booth is a big slide: moving through the rail keeps it hidden')
  m.click({ sel: 'confirm:slide:team' })
  assert.match(m.app.innerHTML, /<main class="review">/, 'a pick in the Booth brings it back')
  assert.equal(m.app.innerHTML.includes('id="boothEdge"'), false)
  m.key(']')
  assert.match(m.app.innerHTML, /<main class="review booth-off">/)
  m.key(']', { closest: () => ({}), getAttribute: () => null })   // typing in a field: ] is a letter
  assert.match(m.app.innerHTML, /<main class="review booth-off">/)
  m.click({ booth: 'show' })
  h = m.app.innerHTML
  assert.match(h, /<main class="review">/)
  assert.equal(h.includes('id="boothEdge"'), false)
  // packages 65 and 67: Built from and Why this slide are in the Booth's slide view, so Why this slide brings a hidden Booth back, on the slide on screen
  m.click({ booth: 'hide' })
  assert.match(m.app.innerHTML, /<main class="review booth-off">/)
  m.click({ act: 'why' })
  assert.match(m.app.innerHTML, /<main class="review">/)
  assert.equal(boothViewOf(m.app.innerHTML)?.[1], 'slide')
  assert.ok(boothViewOf(m.app.innerHTML)![2].includes('<span class="pname">Slide 01</span>'))
  assert.ok(boothViewOf(m.app.innerHTML)![2].includes('data-built-from data-tour="deck.built-from">'))
})

// booth-agent (package 31): a sign-off waiting for you is said the way Brief says an agent waiting (boothWaiting, boothAsk): the count
// on the edge tab of a hidden Booth, and a hidden Booth comes in when something new waits. Never a static 'Waiting' agent card.
test('booth-agent: DeckBooth.step counts what waits and brings a hidden Booth in on more, as Brief\'s boothStep', () => {
  const shut = { open: false, ask: 0 }, open = { open: true, ask: 0 }
  assert.deepEqual(plain(DB.step(shut, { t: 'ask', n: 2 }, 1400)), { open: false, ask: 2, later: DB.ASK_MS })
  assert.equal(DB.ASK_MS, 1000, 'Brief\'s BOOTH_ASK_MS')
  assert.deepEqual(plain(DB.step(open, { t: 'ask', n: 2 }, 1400)), { open: true, ask: 2, later: 0 }, 'shown: only the count')
  assert.equal(DB.step({ open: false, ask: 2 }, { t: 'ask', n: 1 }, 1400).later, 0, 'less waiting: it stays hidden')
  assert.equal(DB.step(shut, { t: 'ask', n: 2 }, DB.MIN - 1).later, 0, 'too narrow to hide: nothing to bring in')
  assert.equal(DB.step({ open: false, ask: 1 }, { t: 'arrive' }, 1400).open, true)
  assert.equal(DB.step(shut, { t: 'arrive' }, 1400).open, false, 'nothing waits: it stays as the person left it')
  assert.equal(DB.step({ open: true, ask: 1 }, { t: 'shell', open: false }, 1400).later, DB.ASK_MS, 'hidden on load with something waiting: it comes in')
  assert.equal(DB.step({ open: true, ask: 0 }, { t: 'shell', open: false }, 1400).later, 0)
  assert.equal(DB.step({ open: false, ask: 1 }, null).ask, 1)
})

test('booth-agent: Build has no Booth at all now (deck-simple-page); on Review a hidden Booth shows what waits on its edge and stays hidden', () => {
  const ask = (m: { timers: { ms: number }[] }) => m.timers.filter(t => t.ms === DB.ASK_MS).length
  const g = mount(buildData(gateRun()), undefined, {}, { timers: true })
  assert.match(g.app.innerHTML, /<main class="build stage-only">/)
  assert.equal(g.app.innerHTML.includes('id="boothEdge"'), false, 'no Booth, so no edge tab')
  const m = mount(fixture('copy'), undefined, {}, { timers: true })
  ;(m.win.__CLAN__ as { data: unknown }).data = fixture('gate2')
  m.fire('clan:dataupdated', {})
  assert.match(m.app.innerHTML, /<main class="build stage-only">/, 'a new sign-off opens in the same stage')
  const r = mount(boothDoc(), undefined, {}, { timers: true })
  r.click({ booth: 'hide' })
  r.fire('clan:dataupdated', {})
  assert.match(r.app.innerHTML, /<main class="review booth-off">/)
  assert.equal(ask(r), 0)
})

test('booth-agent: on Review the block shows an agent at work on the deck (a build under way), and pressing it opens Build', () => {
  const f = fixture('review-ready'), run = fixture('copy').run
  const el: { hidden: boolean; innerHTML: string; parentNode: null; _nkGo?: () => void } = { hidden: true, innerHTML: '', parentNode: null }
  const m = mount({ ...f, run }, undefined, { sideAgent: el })
  m.click({ go: 'review' })
  const h = m.app.innerHTML, [i, of] = stepIn(run)
  assert.ok(h.includes('<main class="review'), 'on Review')
  assert.equal(nkg(reviewAgent(h)), nkg(jobHtml('copy', { doing: 'writing the slide copy', title: `${L.AGENTS.copy.name} · ${L.AGENTS.copy.role}`, status: `step ${i} of ${of}`, progress: Math.round((i - 1) / of * 1000) / 1000 })))
  assert.ok(boothBody(h).includes('<span class="bst-chip plain">Building</span>'), 'a rebuild under way: the Booth says Building, as the bar does')
  assert.equal((rightAside(h).match(/class="nk-ag /g) || []).length, 1, 'one agent in the Booth')
  assert.equal(el.hidden, false)
  assert.equal(typeof el._nkGo, 'function', 'the block goes to the work, as Brief\'s goes to its field')
  el._nkGo!()
  assert.ok(m.app.innerHTML.includes('<main class="build'), 'pressing it opens Build, where the work is shown')
})

test('deck-simple-page: Build has no Booth column; a beat is changed in place and a route is picked in the sign-off’s card', () => {
  const g1 = mount(buildData(storyRun()))
  const h = g1.app.innerHTML
  assert.equal(h.includes(BOOTH_OPEN), false)
  assert.equal(h.includes('data-sel="beat:'), false, 'no button that opens a beat in a Booth that is not there')
  g1.click({ beatEdit: '2' })
  assert.ok(g1.app.innerHTML.includes('id="beatEd"'), 'the beat is written in place')
  const g2 = mount(editable('gate2', BASE2)), tid = fixture('gate2').run.gate.territories[1].id
  g2.click({ territory: tid })
  assert.ok(g2.app.innerHTML.includes(`data-territory="${tid}" aria-pressed="true"`) || g2.app.innerHTML.includes(`data-territory-go="${tid}"`))
})

test('booth in the OS: the shell’s stored choice is heard on load and never echoed; the person’s change is said once', () => {
  const p = pageIn(true, boothDoc())
  const said = () => p.posted.filter(m => m.type === 'clan:booth')
  p.tell({ type: 'clan:booth', open: false })
  assert.match(p.app.innerHTML, /<main class="review booth-off">/)
  assert.deepEqual(said(), [], 'what the shell said is not said back')
  p.tell({ type: 'clan:booth', open: 'no' })
  assert.match(p.app.innerHTML, /<main class="review booth-off">/, 'only a yes or no is heard')
  p.tell({ type: 'clan:booth', open: true }, {})
  assert.match(p.app.innerHTML, /<main class="review booth-off">/, 'only the frame’s parent may say it')
  p.click({ booth: 'show' })
  assert.deepEqual(plain(said()), [{ type: 'clan:booth', open: true }])
  p.click({ booth: 'hide' })
  p.click({ booth: 'hide' })
  assert.deepEqual(plain(said()), [{ type: 'clan:booth', open: true }, { type: 'clan:booth', open: false }], 'said on a change only')
})

test('booth: its words are agency language, its controls are 44px buttons, and the keyboard stays on what was pressed', () => {
  const internal = /\b(engines?|gates?|replays?|middleware|upstream|segments?|json|payload|schema|reserve|TBC|to confirm|lorem)\b/i
  const views: string[] = []
  const m = mount(boothDoc())
  views.push(boothCol(m.app.innerHTML))
  for (const sel of ['slide:s02', 'slide:s03', 'check:s02:0', 'confirm:slide:team', 'confirm:brief:objectives', 'reserve:rv-proof-1a2b3c4d']) { m.click({ sel }); views.push(boothViewOf(m.app.innerHTML)![0]) }
  const raw = (JSON.stringify(boothDoc()) + JSON.stringify(storyRun())).toLowerCase()
  for (const v of views) {
    for (const t of v.matchAll(/>([^<]+)</g)) {
      const said = t[1].trim()
      if (!said || raw.includes(said.toLowerCase().replace(/^“|”$/g, ''))) continue   // the document’s own words
      assert.equal(internal.test(said), false, `"${said}"`)
    }
  }
  for (const rule of ['booth-hide', 'booth-edge', 'booth-back', 'bpick', 'check', 'what']) assert.match(css, new RegExp(`(?:^|[\\n}])(?:button\\.)?\\.?${rule}\\{[^}]*min-height:44px`), rule)
  assert.match(css, /\.booth-edge\{[^}]*width:44px/)
  assert.match(css, /@media \(max-width:1100px\)\{ \.booth-edge,\.booth-hide\{display:none\} \}/, 'too narrow to hide: no Hide, no tab')
  // every control the Booth draws is a button, and pressing one keeps the keyboard on it after the page is drawn again
  for (const v of views) assert.equal(/data-(?:sel|booth)="[^"]*"/.test(v.replace(/<button[^>]*>/g, '')), false)
  const asked: string[] = []
  m.doc.activeElement = { id: '', getAttribute: (k: string) => (k === 'data-sel' ? 'check:s02:0' : null) }
  m.doc.querySelector = (q: string) => { asked.push(q); return { focus() {} } }
  m.click({ sel: 'check:s02:0' })
  assert.equal(asked[0], '[data-sel="check:s02:0"]')
})

// ── booth-plain (package 28): the Booth's body is Brief's side tab and Research's inspector, plain ──────────────────────
// Owner, 2026-12-05: the side columns look the same as Brief and Research. With nothing picked the body is a title row (Deck,
// a state chip, what it holds), ONE Needs you block edged in the warn colour, ONE main button with its reason under it, quiet
// folds, one hint line; no tinted box and no card. Layout cannot be measured offline: these hold the markup and the rules.
const plainOf = (h: string) => /<div class="bplain" data-booth-whole>([\s\S]*)<\/div><\/section><\/aside>/.exec(h)?.[1] ?? ''

test('booth-plain: with nothing picked the body is one plain column: the title row, one Needs you block, one main button with why, folds, one hint', () => {
  const done = review('done')
  const shots = { review: mount(boothDoc()).app.innerHTML, done: done.app.innerHTML }   // Build has no Booth (deck-simple-page: at a sign-off too)
  for (const [n, h] of Object.entries(shots)) {
    const p = plainOf(h)
    assert.ok(p.startsWith('<div class="bst"><b>Deck<span class="bst-chip'), `${n}: the title row first`)
    assert.equal((p.match(/class="bneeds"/g) || []).length, 1, `${n}: one Needs you block`)
    assert.equal((p.match(/class="bmain"/g) || []).length, 1, `${n}: one main button`)
    assert.match(p, /<button type="button" class="bmain"[^>]*>[^<]+<\/button><p class="bwhy" data-booth-why>[^<]+<\/p>/, `${n}: its reason right under it`)
    assert.equal(/class="(?:card|frost|hint|note hint|upnote|callout|bsec)["\s]/.test(p), false, `${n}: no card, no tinted box`)   // a class word, not hint-line (a supply card's small grey line)
    assert.ok((p.match(/<p class="bhint" data-booth-hint>/g) || []).length <= 1, `${n}: one hint line at most`)
    assert.ok(p.indexOf('class="bneeds"') < p.indexOf('class="bmain"'), `${n}: what needs you, then the button`)
    const lastFold = p.lastIndexOf('</details>'), hint = p.indexOf('class="bhint"')
    if (hint >= 0) assert.ok(hint > lastFold, `${n}: the hint is the foot`)
    // what it was built from sits only inside a fold, drawn flat
    for (const bf of p.matchAll(/class="bf"/g)) assert.ok(p.lastIndexOf('<details class="bfold"', bf.index!) > p.lastIndexOf('</details>', bf.index!), `${n}: built from is folded`)
  }
  assert.match(css, /\.bfold \.bf\{padding:0;border-radius:0;background:none\}/, 'built from is not a beige box')
  assert.match(css, /\.bneeds\{[^}]*border-left:2px solid var\(--nd-warn\)/, 'the Needs you block is edged in the warn colour, as Brief’s')
  for (const rule of ['bmain', 'bfirst', 'bn-it']) assert.match(css, new RegExp(`(?:^|[\\n}])\\.${rule}\\{[^}]*min-height:44px`), rule)
  assert.match(css, /\.bfold>summary\{[^}]*min-height:44px/, 'a fold opens on a 44px line')
  assert.match(css, /\.bmain:disabled\{opacity:\.5\}/, 'greyed when it cannot be pressed yet')
  // a picked thing is its own view, never beside the whole one (Brief: one thing at a time)
  done.click({ slide: fixture('done').deck.order[0] })
  assert.equal(done.app.innerHTML.includes('data-booth-whole'), false)
})

test('booth-plain on Review: Needs you lists what waits and each line opens in the Booth; Go to the first one; Approve the deck is the main button', () => {
  const m = review('done'), p = plainOf(m.app.innerHTML)
  // package 42: one count everywhere: the Booth's Needs you, the bar's chip and the edge tab (nine lines to confirm, each once)
  assert.ok(p.includes('<div class="bneeds-h">Needs you · 9</div>'), 'the count the bar and the edge tab say')
  assert.ok(m.app.innerHTML.includes('9 need you'))
  assert.equal(DB.waiting(fixture('done')), 9)
  // package 41 for every deck: the first eight, then the rest under More (n), shut until opened
  assert.equal((p.match(/class="bn-it" data-sel=/g) || []).length, 8, 'the first eight, the rest under More')
  assert.ok(p.includes('<button type="button" class="bn-it" data-sel="confirm:slide:team"><span>Here is who presents and what €150k covers.</span><small>Slide</small></button>'))
  assert.ok(p.includes('<div class="nmore" data-needs-more><p class="note u-small" data-needs-shown>8 shown, 1 more</p><button type="button" class="ng-h" data-need-more="toggle" aria-expanded="false" aria-controls="need-more"><b>More (1)</b></button></div>'))
  assert.ok(p.includes('<button type="button" class="bmain" data-booth-main data-approve="deck">Approve the deck</button><p class="bwhy" data-booth-why>You can approve now: what is still open stays marked on its slide.</p>' +
    '<button type="button" class="bfirst" data-sel="confirm:slide:team">Go to the first one</button>'))
  assert.ok(p.includes('<span class="bst-chip ok">Built</span></b><span class="bst-t">7 slides</span>'))
  m.click({ sel: 'confirm:slide:team' })
  assert.equal(boothViewOf(m.app.innerHTML)?.[1], 'confirm', 'Go to the first one opens it in the Booth')
  m.click({ booth: 'whole' })
  m.click({ needMore: 'toggle' })
  const o = plainOf(m.app.innerHTML)
  assert.equal((o.match(/class="bn-it" data-sel=/g) || []).length, 9, 'More opens the rest in place')
  assert.ok(o.includes('data-need-more="toggle" aria-expanded="true" aria-controls="need-more"><b>More (1)</b></button><ul id="need-more">'))
  // nothing waits: no Needs you block, no Go to the first one; Approve the deck from the Booth, then Present
  const r = review('review-ready'), rp = plainOf(r.app.innerHTML)
  assert.equal(rp.includes('class="bneeds"') || rp.includes('class="bfirst"'), false)
  assert.ok(rp.includes('<button type="button" class="bmain" data-booth-main data-approve="deck">Approve the deck</button><p class="bwhy" data-booth-why>Everything is supplied and verified.</p>'))
  r.click({ approve: 'deck' })
  assert.equal(r.writes.length, 1)
  const after = plainOf(review(merge(fixture('review-ready'), r.writes[0].obj) as Fx).app.innerHTML)
  assert.ok(after.includes('<span class="bst-chip ok">Approved</span>'), 'approved, as the bar says it')
  assert.ok(after.includes('<button type="button" class="bmain" data-booth-main data-act="fullscreen">Present the deck</button><p class="bwhy" data-booth-why>Approved by You. Its files are in Downloads, under the slide.</p>'))
})

test('booth-plain on Review: the Approval agent’s line is at the top of the body before the deck is finished too, and Approve waits greyed', () => {
  const sample = parseYaml(readFileSync(new URL('templates/deck-maker/example/data.yaml', root), 'utf8')) as Fx
  const m = mount(sample)
  m.click({ go: 'review' })
  const h = m.app.innerHTML
  // booth-agent: the run waits at a sign-off, so no agent is at work: the agent block is Brief's, hidden; no static 'Waiting' Approval card
  assert.equal(reviewAgent(h), SIDE_IDLE)
  assert.equal(/Once the deck is built|data-nk-agent="approval"/.test(h), false)
  // package 42: the sample waits at a sign-off; the Booth said 'Building'. It now says what the bar says, from Build's own steps
  assert.ok(plainOf(h).includes('<span class="bst-chip">Waiting for your sign-off</span>'))
  assert.equal(plainOf(h).includes('Building'), false)
  assert.ok(plainOf(h).includes('<button type="button" class="bmain" data-booth-main disabled>Approve the deck</button><p class="bwhy" data-booth-why>The deck can be approved once it is built and checked. First, the sign-off on Build waits for you.</p>'))
  assert.equal(h.includes('class="dstat"') || h.includes('approve-deck'), false, 'the head still offers no approval')
  // the block is a strip of its own, edge to edge (Brief's 18px bleed): flush under the head on Build and on Review alike (package 42: no switch between)
  assert.match(css, /\.booth>\.side-agent\{--side-bleed:18px;margin-top:-16px\}/)
  assert.equal(css.includes('.booth-sw+.side-agent'), false)
})

test('deck-simple-page: Build has no Booth: done, stopped and failed draw the stage with their own way on', () => {
  const d = mount(fixture('done')); d.click({ go: 'build' })
  assert.equal(d.app.innerHTML.includes(BOOTH_OPEN), false)
  assert.ok(d.app.innerHTML.includes('data-go="review">Open the deck</button>'))
  assert.equal(mount(fixture('failed')).app.innerHTML.includes(BOOTH_OPEN), false)
  assert.equal(mount(buildData(gateRun())).app.innerHTML.includes(BOOTH_OPEN), false)
})

test('booth-plain: no view switch on any screen, as Brief has none (package 42); the Booth stays 340px', () => {
  const shots = [mount(boothDoc()).app.innerHTML, review('done').app.innerHTML, mount(buildData(gateRun())).app.innerHTML, mount(fixture('copy')).app.innerHTML]
  for (const h of shots) assert.equal(/booth-sw|data-sw|data-tab=|sw-ct/.test(h), false)
  assert.equal(/\.booth-sw|\.sw-ct/.test(css), false, 'its rules are gone with it')
  for (const gone of ['REVIEW_TABS', 'TAB_OF', 'view.tab', 'data-tab-body']) assert.equal(html.includes(gone), false, gone)
  assert.match(css, /\.review\{display:grid;grid-template-columns:208px minmax\(0,1fr\) 340px;/, 'the Booth stays 340px')
})

test('booth-plain: the rail’s status line sits right under the title: Start’s .sec padding does not reach it, and nothing spaces them', () => {
  assert.match(css, /(?:^|\n)\.sec\{padding:20px 22px\}/, 'Start’s section padding: what made the gap')
  assert.match(css, /\.thumb \.sec\{min-width:0;padding:0;/)
  assert.match(css, /\.thumb\{[^}]*gap:0;padding:2px 4px;/)
  assert.match(css, /\.thumb \.th-l\{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;/, 'the title clamps as one block')
  assert.equal(/\.thumb \.th-l,\.thumb \.th-s\{display:flex/.test(css), false, 'the title is not a flex row around a clamped box')
  assert.match(css, /\.thumb\.has-pv \.th-l\{display:block;white-space:nowrap;text-overflow:ellipsis\}/, 'with its preview, the title is one line')
})

// ── deck-big-slide (packages 10 and 11): Review's slide is always big, and it is the engine's own ─────────────────────
// Owner request 2026-12-05 (problem D): like PowerPoint, Slides and Keynote, the slide in the middle of Review is big; the rail shows
// the real slides (package 09) and the centre draws the picked one the same way; the notes and the deck's facts fold into thin lines.
// Fernley and Corrib Oat Co. are invented clients.
const curOf = (f: Fx) => /data-slide="(\w+)" aria-current="true"/.exec(mount(f).app.innerHTML)![1]
const textSlide = (h: string) => /<div id="rslide"[\s\S]*?<div class="foot">[\s\S]*?<\/div><\/div>/.exec(h)?.[0] ?? ''

test('deck-big-slide: the stage is the engine’s slide when deck.html holds it, else the text slide; ← and → step in order; the shut notes say one line', () => {
  const t = L.thumbsFromHtml(builtDeck(['s01', 's02']))
  assert.deepEqual(plain(L.stageView('s01', t)), { kind: 'real', w: 1920, h: 1080, ar: 1.7778 })
  assert.deepEqual(plain(L.stageView('s03', t)), { kind: 'text' }, 'no section for that slide: the text slide')
  assert.deepEqual(plain(L.stageView('s01', null)), { kind: 'text' })
  const four = L.thumbsFromHtml(builtDeck(['s01'], { stage: '\n#stage{width:1440px;height:1080px}' }))
  assert.deepEqual(plain(L.stageView('s01', four)), { kind: 'real', w: 1440, h: 1080, ar: 1.3333 }, 'a 4:3 deck keeps its shape')
  assert.deepEqual(plain(L.stageView('s01', { slides: { s01: 'x' }, w: -1, h: 'a' })), { kind: 'real', w: 1920, h: 1080, ar: 1.7778 })
  for (const junk of [undefined, 5, 'x', { slides: 'x' }, { slides: { __proto__: null } }]) assert.deepEqual(plain(L.stageView('s01', junk)), { kind: 'text' })
  const order = ['s01', 's02', 's03']
  assert.equal(L.slideStep(order, 's02', 1), 's03')
  assert.equal(L.slideStep(order, 's02', -1), 's01')
  assert.equal(L.slideStep(order, 's03', 1), null, 'no wrap past the last')
  assert.equal(L.slideStep(order, 's01', -1), null, 'nor before the first')
  assert.equal(L.slideStep(order, 'a01', 1), null)
  assert.equal(L.slideStep(null, 's01', 1), null)
  assert.equal(L.notesPreview({ notes: 'Open warm.\nThen the numbers.' }), 'Open warm.')
  assert.equal(L.notesPreview({ notes: 'Say it plainly (f_ab12cd).\nEvidence:\nf_ab12cd' }), 'Say it plainly.', 'no source ids, no Evidence block')
  assert.equal(L.notesPreview({ notes: 'Open warm.', notes_moved: { words: 9, sections: [['Why it works', ['Coffee ads shout deals.']]] } }), 'Why it works: Coffee ads shout deals.', 'what moved there first, as the notes list it')
  assert.equal(L.notesPreview({}), '')
  const long = L.notesPreview({ notes: 'steep '.repeat(60) })
  assert.ok(long.length <= 160 && long.endsWith('steep…'), 'cut at a word')
  for (const junk of [null, 5, { notes: 7 }, { notes_moved: 'x' }]) assert.doesNotThrow(() => L.notesPreview(junk))
})

test('deck-big-slide: Review draws the picked slide as the engine draws it, in a shadow root with the rail’s one stylesheet, scaled to the stage', async () => {
  const { f, ids } = thumbDone()
  const p = thumbPage(f, builtDeck(ids), { stage: 960 })
  await settle()
  p.m.click({ go: 'review' })
  await new Promise(r => setTimeout(r, 10))
  const h = p.m.app.innerHTML, cur = /data-slide="(\w+)" aria-current="true"/.exec(h)![1], n = String(ids.indexOf(cur) + 1).padStart(2, '0')
  assert.ok(h.includes('<section class="stagecol" style="--ar:1.7778"><div class="u-row rhead">'), 'the deck’s shape goes to the slide column')
  assert.match(h, new RegExp(`<div id="rstage" class="rstage" data-tour="deck.slide" data-stage="${cur}" data-parts role="group" aria-label="Slide ${n}: [^"]+"></div>`), 'the stage names the slide it shows; its parts take clicks (package 65) and are buttons inside a group, not hidden in an img')
  assert.equal(h.includes('id="rslide"'), false, 'not the text slide')
  const host = p.stage.kids.at(-1)!
  assert.ok(host.shadowRoot!.innerHTML.startsWith('<section class="slide cur still t-') && host.shadowRoot!.innerHTML.includes(`id="${cur}"`), 'the engine’s own slide, in its shadow root')
  assert.deepEqual([host.style.width, host.style.height, host.style.transform], ['1920px', '1080px', 'scale(0.5)'], 'the deck’s stage, scaled to the stage box: 960 / 1920')
  assert.ok(p.head.some(s => s.id === 'deck-thumb-fonts'), 'the deck’s fonts are on the page')
  const io = p.io()
  io.cb(io.seen.map((b, i) => ({ target: b, isIntersecting: i < 2 })))
  const thumb = p.boxes().find(b => b.kids.length)!.kids[0]
  assert.equal(host.shadowRoot!.adoptedStyleSheets.length, 1)
  assert.equal(host.shadowRoot!.adoptedStyleSheets[0], thumb.shadowRoot!.adoptedStyleSheets[0], 'one stylesheet for the rail and the big slide')
  // drawn again on the same slide: the same box, not rebuilt
  const made = p.made.length
  p.m.click({ act: 'notes' })
  assert.equal(p.made.length, made)
  assert.equal(p.stage.kids.at(-1), host)
  // another slide: its own box, the last one taken off the stage
  p.m.click({ slide: ids[0] })
  const next = p.stage.kids.at(-1)!
  assert.notEqual(next, host)
  assert.equal(host.parentNode, null)
  assert.ok(next.shadowRoot!.innerHTML.includes(`id="${ids[0]}"`))
  assert.ok(p.m.app.innerHTML.includes(`data-stage="${ids[0]}"`) && p.m.app.innerHTML.includes(`data-slide="${ids[0]}" aria-current="true"`))
  // a 4:3 deck: its own shape and stage size
  const q = thumbPage(f, builtDeck(ids, { stage: '\n#stage{width:1440px;height:1080px}' }), { stage: 960 })
  await settle()
  q.m.click({ go: 'review' })
  await new Promise(r => setTimeout(r, 10))
  assert.ok(q.m.app.innerHTML.includes('<section class="stagecol" style="--ar:1.3333">'))
  const qh = q.stage.kids.at(-1)!
  assert.deepEqual([qh.style.width, qh.style.height, qh.style.transform], ['1440px', '1080px', `scale(${960 / 1440})`])
})

test('deck-big-slide: with no shadow roots, no deck.html, or no section for the slide, the stage is the text slide exactly as before', async () => {
  const { f, ids } = thumbDone()
  const cur = curOf(f), before = textSlide(mount(f).app.innerHTML)
  assert.ok(before.length > 100, 'the text slide as Review drew it')
  for (const [deck, shadow] of [[builtDeck(ids), false], [null, true], [builtDeck(ids.filter(x => x !== cur)), true]] as [string | null, boolean][]) {
    const p = thumbPage(f, deck, { shadow, stage: 960 })
    await settle()
    p.m.click({ go: 'review' })
    await new Promise(r => setTimeout(r, 10))
    const h = p.m.app.innerHTML
    assert.equal(textSlide(h), before, 'the same text slide, word for word')
    assert.equal(h.includes('id="rstage"'), false)
    assert.ok(h.includes('<section class="stagecol"><div class="u-row rhead">'), 'a text slide is 16:9: no shape of its own')
    assert.equal(p.stage.kids.length, 0)
  }
  // the next slide is in deck.html: it draws as the engine's
  const p = thumbPage(f, builtDeck(ids.filter(x => x !== cur)), { stage: 960 })
  await settle()
  p.m.click({ go: 'review' })
  await new Promise(r => setTimeout(r, 10))
  const other = ids.find(x => x !== cur)!
  p.m.click({ slide: other })
  assert.ok(p.m.app.innerHTML.includes(`data-stage="${other}"`) && !p.m.app.innerHTML.includes('id="rslide"'))
})

test('deck-big-slide: on the engine’s slide its pictures stay one press away, and a waiting change says so on the stage', async () => {
  const { f, ids } = thumbDone()
  const cur = curOf(f), deck = builtDeck(ids), at = deck.indexOf(`id="${cur}"`)
  const withPic = deck.slice(0, at) + deck.slice(at).replace('<div class="body">', `<div class="body"><figure class="pic" data-slot="picture"><img src="${PNG}" alt="p"></figure>`)
  const p = thumbPage({ ...f, change_requests: [{ slide: cur, change: 'shorter', at: 't', status: 'waiting' }] }, withPic, { stage: 960 })
  await settle()
  p.m.click({ go: 'review' })
  await new Promise(r => setTimeout(r, 10))
  const h = p.m.app.innerHTML
  assert.ok(h.includes(`data-stage="${cur}"`))
  assert.match(h, /<div id="rstage"[^>]*><span class="pv-chg" data-changed-since-built title="The slide shows your change\. The downloads get it when you update the files\.">Not in the files yet<\/span><\/div>/)
  assert.match(h, new RegExp(`<div class="spics" role="group" aria-label="Pictures on this slide" data-pics><button type="button" class="picbtn" data-picopen="${cur}\\.picture" aria-expanded="false"`))
  assert.ok(p.stage.kids.at(-1)!.shadowRoot!.innerHTML.includes(`<img src="${PNG}" alt="p">`), 'the picture is on the drawn slide too')
  p.m.click({ picopen: `${cur}.picture` })
  assert.ok(p.m.app.innerHTML.includes('data-pic-panel'), 'the picture panel opens as it did from the text slide')
})

test('deck-big-slide: the notes are one shut line under the slide, About this deck one shut line over it; each opens in place and stays as left', () => {
  const m = mount(boothDoc())
  m.click({ slide: 's02' })
  let h = m.app.innerHTML
  const col = /<section class="stagecol"[^>]*>([\s\S]*?)<\/section><aside/.exec(h)![1]
  const at = (k: string) => col.indexOf(k)
  assert.ok(at('<div class="u-row rhead">') === 0 && at('data-about') > 0 && at('data-about') < at('id="rslide"') && at('id="rslide"') < at('data-notes'), 'toolbar, the thin line, the slide, the notes strip')
  const over = col.slice(at('data-about'), at('id="rslide"'))
  for (const tall of ['data-built-from', 'data-type-chip', 'data-approve-note', 'class="card']) assert.equal(over.includes(tall), false, `${tall} folds into About this deck`)
  assert.ok(over.includes('<button type="button" class="about-t" data-act="about" aria-expanded="false"><svg class="chev"') && over.includes('About this deck</button>'))
  assert.equal(h.includes('<div class="eyebrow u-mb">Speaker notes</div>'), false, 'no tall notes box under the slide')
  assert.ok(col.includes('<button type="button" class="notes-t" data-act="notes" aria-expanded="false"><svg class="chev"'))
  assert.ok(col.includes('Notes</button><span class="notes-sum">Say it plainly.</span>'), 'shut, its first line')
  assert.equal(h.includes('id="rnotes"'), false)
  // Notes opens in place, keeps open from slide to slide, and shuts again
  m.click({ act: 'notes' })
  h = m.app.innerHTML
  assert.ok(h.includes('data-act="notes" aria-expanded="true" aria-controls="rnotes"'))
  assert.match(h, /<div class="notes-body" id="rnotes" role="region" aria-label="Speaker notes"><div [^>]*>[\s\S]*Say it plainly\.[\s\S]*<\/div><\/div><\/div><div class="notes sstrip" data-strip="checks">/, 'the notes, then the slide’s Checks line (package 65: no Evidence line)')
  m.click({ slide: 's01' })
  assert.match(m.app.innerHTML, /id="rnotes"[^>]*><div [^>]*><div[^>]*>Open warm\.<\/div>/, 'still open on the next slide')
  m.click({ slide: 's03' })
  assert.ok(m.app.innerHTML.includes('id="rnotes"') && m.app.innerHTML.includes('No notes for this slide.'))
  m.click({ act: 'notes' })
  assert.ok(m.app.innerHTML.includes('<span class="notes-sum">No notes for this slide.</span>') && !m.app.innerHTML.includes('id="rnotes"'))
  // About this deck opens what it was built from and its type, with Change
  m.click({ act: 'about' })
  h = m.app.innerHTML
  assert.match(h, /data-act="about" aria-expanded="true" aria-controls="about-deck"[\s\S]*<div class="about-body" id="about-deck" role="region" aria-label="About this deck">[\s\S]*data-built-from[\s\S]*data-type-chip[\s\S]*<\/div><div id="rslide"/)
  m.click({ slide: 's02' })
  assert.ok(m.app.innerHTML.includes('id="about-deck"'), 'still open on the next slide')
  m.click({ act: 'about' })
  assert.equal(m.app.innerHTML.includes('id="about-deck"'), false)
  assert.equal(m.writes.length, 0, 'opening and shutting is view state only')
  // the keyboard stays on the toggle pressed
  const asked: string[] = []
  m.doc.activeElement = { id: '', getAttribute: (k: string) => (k === 'data-act' ? 'notes' : null) }
  m.doc.querySelector = (q: string) => { asked.push(q); return { focus() {} } }
  m.click({ act: 'notes' })
  assert.equal(asked[0], '[data-act="notes"]')
})

test('deck-big-slide: ← and → step through the slides in the rail’s order, the Booth following; never past an end, never while typing', () => {
  const m = mount(boothDoc())
  const on = () => /data-slide="(\w+)" aria-current="true"/.exec(m.app.innerHTML)![1]
  m.click({ slide: 's01' })
  m.key('ArrowRight')
  assert.equal(on(), 's02')
  assert.equal(boothViewOf(m.app.innerHTML)?.[1], 'slide')
  assert.ok(boothViewOf(m.app.innerHTML)![2].includes('<h3>Runners reach for oat</h3>'), 'the Booth shows the slide on screen')
  // package 42: the slide's Checks line, opened, stays open as the arrows step the slide, as Notes does; the Booth follows the slide
  m.click({ act: 'checks' })
  m.key('ArrowLeft')
  assert.equal(on(), 's01')
  assert.ok(m.app.innerHTML.includes('data-act="checks" aria-expanded="true"'), 'the arrows step the slide, Checks stays open')
  assert.equal(boothViewOf(m.app.innerHTML)?.[1], 'slide')
  m.click({ slide: 's02' })
  assert.ok(boothViewOf(m.app.innerHTML)![2].includes('<h3>Runners reach for oat</h3>'))
  m.key('ArrowRight')
  assert.equal(on(), 's03')
  m.key('ArrowRight')
  assert.equal(on(), 's03', 'the last stays the last')
  m.key('ArrowLeft')
  assert.equal(on(), 's02')
  m.key('ArrowLeft', { closest: () => ({}), getAttribute: () => null })   // typing in a field: the arrow moves the caret
  assert.equal(on(), 's02')
  m.click({ booth: 'hide' })
  m.key('ArrowRight')
  assert.equal(on(), 's03')
  assert.match(m.app.innerHTML, /<main class="review booth-off">/, 'a hidden Booth stays hidden: the slide stays big')
  assert.equal(m.writes.length, 0)
  // the appendix steps in once it is open in the rail
  const r = review('review-ready')
  const pitch = [...r.app.innerHTML.matchAll(/data-slide="(s\w+)"/g)].map(x => x[1])
  r.click({ slide: pitch.at(-1)! })
  r.key('ArrowRight')
  assert.ok(r.app.innerHTML.includes(`data-slide="${pitch.at(-1)}" aria-current="true"`), 'the appendix is shut: the last pitch slide is the end')
  r.click({ appendix: 'show' })
  r.key('ArrowRight')
  assert.ok(r.app.innerHTML.includes('data-slide="a01" aria-current="true"'))
  // Full screen keeps its own arrows (package 59: it is Review's), and Review's slide is as it was after it
  r.click({ act: 'fullscreen' })
  assert.match(r.app.innerHTML, /<span class="mono">1 \/ /, 'an appendix slide on Review: Full screen opens on the first presented slide')
  r.key('ArrowRight')
  assert.ok(r.app.innerHTML.startsWith('<main class="present full"') && /<span class="mono">2 \/ /.test(r.app.innerHTML))
  r.key('Escape')
  assert.ok(r.app.innerHTML.includes('data-slide="a01" aria-current="true"'), 'Review\'s slide did not move')
})

test('deck-big-slide: Review is rail | big slide | Booth; the slide takes the column, capped by the window’s height; every control is 44px', () => {
  assert.match(css, /\.review\{display:grid;grid-template-columns:208px minmax\(0,1fr\) 340px;/, 'one-booth: 340px holds the five views of the Booth\'s switch')
  assert.doesNotMatch(/\.review\{[^}]*\}/.exec(css)![0], /max-width/, 'no cap on the page: the window’s height caps the slide')
  assert.match(css, /\.review\.booth-off\{grid-template-columns:208px minmax\(0,1fr\)\}/, 'the Booth hidden, the slide takes its room')
  assert.match(css, /\.stagecol\{--ar:1\.7778;--stage-w:min\(100%,max\(420px,calc\(\(100vh - var\(--barh\) - var\(--dk-head,0px\) - 184px\) \* var\(--ar\)\)\)\);/)
  assert.match(css, /(?:^|\n)main\.review\{--dk-head:84px\}/, 'package 62: the compact head over Review is taken off the window\'s height too')
  assert.match(css, /\.stagecol>\*\{width:var\(--stage-w\);margin-left:auto;margin-right:auto\}/, 'the toolbar, the lines and the slide line up')
  assert.ok(css.indexOf('.stagecol>*{') > css.indexOf('.slide{aspect-ratio:16/9;width:100%'), 'after the text slide’s own width, so it wins')
  assert.match(css, /\.rstage\{[^}]*aspect-ratio:var\(--ar\)/)
  assert.match(css, /\.rstage>div\{position:absolute;left:0;top:0;transform-origin:0 0;pointer-events:none\}/)
  for (const r of ['\\.rhead \\.btn', '\\.about-t,\\.notes-t', '\\.notes-row', '\\.spics \\.picbtn']) assert.match(css, new RegExp(`(?:^|[\\n}])${r}\\{[^}]*(?:min-height|height):44px`), r)
  assert.match(css, /\.notes-body\{[^}]*max-height:32vh;overflow:auto\}/, 'opened, the notes scroll in a short strip')
})

// ── package 34: the needs-you list and the working files the engine keeps out of the client's file ─────────────────────────────
// The engine writes deck.meta.needs_you (one item per thing a person settles) and, beside the deck, coverage.json and working_notes.md.
const keptDeck = (over: Record<string, unknown> = {}) => {
  const dk = deckWith({ project: 'Spring loyalty', present: { presented: 3, target: 10 }, needs_you: [
    { kind: 'cover', text: 'Cover: who presents, and the date', slide: 's01' },
    { kind: 'requirement', text: 'Not answered on a presented slide: Show the loyalty uplift', req: 'R1' },
    { kind: 'requirement', text: 'Not answered on a presented slide: Name the media partner', req: 'R2' },
    { kind: 'figure_check', text: 'Figure to check: 12,000 members (to confirm)', slide: 's02' },
    { kind: 'held', text: 'Team: held back until it is filled; then ask for it to be built in', reserve: 'rv-team-1' },
    'junk', null, { kind: 'cover' },
    { kind: 'slide_long', text: 'Slide 3 is too long: say it in fewer words' },
    { kind: 'criterion', text: 'Criterion “Value for money” has no answer yet: no presented slide answers it' },
  ], requirement_coverage: { table_id: 'rv-requirement_trace-1a2b3c4d', table: false, rows: [
    { id: 'R1', kind: 'mandatory', text: 'Show the loyalty uplift', status: 'held', slides: [], held_in: [{ id: 'rv-team-1', title: 'Team' }] },
    { id: 'R2', kind: '', text: 'Name the media partner', status: 'unanswered', slides: [] },
    { id: 'R3', kind: 'mandatory', text: 'Answer the brief', status: 'answered', slides: [2] },
  ] }, ...over }) as Fx
  dk.reserve = [{ id: 'rv-team-1', type: 'team', title: 'Team', held: 'to_supply', why: 'w', refs: [], requirements: ['R1'], slide: slideOf('team', 'needs_human') }]
  return dk
}
const keptData = (extra: Record<string, unknown> = {}, over: Record<string, unknown> = {}) => ({ ...runData({}, {}, keptDeck(over)), ...extra })

test('needsGroups: the engine\'s list grouped by kind in a fixed order, counted, the group\'s words off each line, a slide or held-back slide to open', () => {
  const g = L.needsGroups(keptData())!
  assert.equal(g.total, 7, 'junk and empty items are left out')
  assert.deepEqual(plain(g.groups.map(x => [x.key, x.label, x.count, x.shut])), [
    ['criteria', 'Criteria with no answer yet', 1, false], ['cover', 'Cover', 1, false], ['figures', 'Figures to check', 1, false],
    ['held', 'Slides held back', 1, false], ['checks', 'Checks to look at', 1, false], ['requirements', 'Requirements without a slide', 2, true]],
    'an unanswered criterion first though the engine wrote it last; an unknown kind reads as a check; the requirements start shut')
  const by = Object.fromEntries(g.groups.map(x => [x.key, x.items]))
  assert.deepEqual(plain(by.cover), [{ text: 'Cover: who presents, and the date', ref: 'slide:s01', where: 'Slide 01' }])
  assert.deepEqual(plain(by.figures), [{ text: '12,000 members', ref: 'slide:s02', where: 'Slide 02' }], 'no “Figure to check:” twice, no placeholder words')
  assert.deepEqual(plain(by.held), [{ text: 'Team: held back until it is filled; then ask for it to be built in', ref: 'reserve:rv-team-1', where: 'Held back' }])
  assert.deepEqual(plain(by.requirements), [{ text: 'Show the loyalty uplift', ref: 'reserve:rv-team-1', where: 'Held back' }, { text: 'Name the media partner', ref: '', where: '' }],
    'a requirement only a held-back slide answers opens that slide; one nothing answers has nowhere to go')
  for (const x of g.groups) assert.ok(x.say.length > 20 && !/TBC|To confirm/i.test(x.say + x.label), x.key)
  assert.equal(L.needsGroups(runData()), null, 'an older deck has no list')
  assert.equal(L.needsGroups({}), null)
  assert.deepEqual(plain(L.needsGroups(keptData({}, { needs_you: [] }))), { total: 0, groups: [] })
  const ghost = L.needsGroups(keptData({}, { needs_you: [{ kind: 'slide', text: 'Gone: write it', slide: 's99' }, { kind: 'held', text: 'x', reserve: 'rv-gone' }] }))!
  assert.deepEqual(plain(ghost.groups.flatMap(x => x.items.map(i => i.ref))), ['', ''], 'a slide or reserve item the deck no longer holds opens nothing')
})

test('Review: the Booth\'s Needs you holds the engine\'s list itself, grouped, with the one count; an older deck keeps its lines, each once', () => {
  const m = mount(keptData())
  const h = m.app.innerHTML, b = boothBody(h)
  // package 42: no view switch to open first: the groups are in the Booth's one Needs you block, under its count
  assert.ok(b.includes('<div class="bneeds" data-needs data-needs-groups data-tour="deck.needs"><div class="bneeds-h">Needs you · 6</div><div class="needs" data-needs-list>'), b)
  const order = ['figures', 'criteria', 'cover', 'requirements', 'held', 'checks'].map(k => b.indexOf('data-need-group="' + k + '"'))
  assert.ok(order.every((x, i) => x > 0 && (i === 0 || x > order[i - 1])), 'package 41: rank order, a figure first, an unknown kind (a check) last')
  assert.equal(h.includes('data-need-more'), false, 'six actionable items: no More fold, no shown line')
  assert.ok(h.includes('6 need you') && DB.waiting(keptData()) === 6, 'the bar and the edge tab say the same count')
  assert.ok(h.includes('<button type="button" class="bfirst" data-sel="slide:s02">Go to the first one</button>'), 'the first item: the top-ranked one, the figure to check')
  assert.equal(/TBC|To confirm/.test(b), false)
  // an older deck: the confirm list's open lines and the slides to supply, line by line; s02 is the team line already, so it is listed once
  const old = boothBody(mount(runData()).app.innerHTML)
  assert.ok(old.includes('<div class="bneeds" data-needs data-tour="deck.needs"><div class="bneeds-h">Needs you · 4</div>') && !old.includes('data-needs-groups'))
  assert.deepEqual([...old.matchAll(/class="bn-it" data-sel="([^"]+)"/g)].map(x => x[1]), ['confirm:slide:team', 'confirm:prompt:2', 'confirm:brief:insight', 'slide:s03'])
})

test('package 42: needsYou is the one list every count reads: an open line and the slide it asks for are one, identical lines are one', () => {
  // an older deck: the confirm list's team line names s02, so s02 to supply is that line; s03 is a second thing
  const ny = L.needsYou(runData())
  assert.deepEqual(plain([ny.total, ny.supply, ny.top]), [4, 2, null])
  assert.deepEqual(plain(ny.rows!.map((r: Fx) => [r.ref, r.tag])), [['confirm:slide:team', 'Slide'], ['confirm:prompt:2', 'Figure'], ['confirm:brief:insight', 'Proposal'], ['slide:s03', 'To supply']])
  // the real-browser case: a slide line with no slide named, and a to-supply slide whose title is the same words: one line
  const dk = deckWith(); dk.meta.confirm = [{ ref: 'slide:team', kind: 'slide', text: 'Here is who presents and what it costs.', why: 'w', verified: null }]
  dk.slides.s02.title = 'Here is who presents and what it costs'; dk.slides.s03.status = 'drafted'
  const one = L.needsYou(runData({}, {}, dk))
  assert.deepEqual(plain([one.total, one.rows!.map((r: Fx) => r.ref)]), [1, ['confirm:slide:team']])
  // verified lines leave the list, and the slide they asked for comes back as a slide to supply
  assert.deepEqual(plain(L.needsYou(runData({}, { 'slide:team': { by: 'human', at: 't' } })).rows!.map((r: Fx) => r.ref)), ['confirm:prompt:2', 'confirm:brief:insight', 'slide:s02', 'slide:s03'])
  // the engine's list: an identical line (same group, words and slide) once; the same words on another slide are another thing
  const twice = keptData({}, { needs_you: [{ kind: 'figure_check', text: 'Figure to check: 12,000 members', slide: 's02' }, { kind: 'figure_check', text: 'Figure to check: 12,000 members.', slide: 's02' },
    { kind: 'figure_check', text: 'Figure to check: 12,000 members', slide: 's03' }, { kind: 'slide', text: 'Write the next step', slide: 's03' }] })
  const e = L.needsYou(twice)
  assert.deepEqual(plain([e.total, e.supply, e.rows]), [3, 1, null])
  assert.equal(L.needsGroups(twice)!.total, 3, 'the grouped list agrees')
  assert.equal(DB.waiting(twice), 3)
  for (const junk of [undefined, null, 5, { deck: 5 }, { deck: { meta: { needs_you: 'x' } } }]) assert.doesNotThrow(() => L.needsYou(junk))
  assert.deepEqual(plain(L.needsYou(null)), { total: 0, supply: 0, top: null, rows: [] })
  assert.deepEqual([L.needsWord(1), L.needsWord(0), L.needsWord(3)], ['1 needs you', '0 need you', '3 need you'])
})

test('package 42: deckStatus says the deck’s state and step from the steps Build lists', () => {
  const sample = parseYaml(readFileSync(new URL('templates/deck-maker/example/data.yaml', root), 'utf8')) as Fx
  const at = sample.run.stages.findIndex((x: Fx) => x.id === sample.run.gate.id) + 1
  assert.deepEqual(plain(L.deckStatus(sample.run)), { key: 'signoff', word: 'Waiting for your sign-off', tone: 'warn', step: at, of: 8, line: `Step ${at} of 8` }, 'not Building, not step 3/6')
  const copy = fixture('copy').run, [i, of] = stepIn(copy)
  assert.deepEqual(plain(L.deckStatus(copy)), { key: 'building', word: 'Building', tone: 'plain', step: i, of, line: `Step ${i} of ${of}` })
  assert.notEqual(of, copy.agent.step_total, 'the feed counts 7; Build lists the person’s review too')
  assert.equal(L.deckStatus(fixture('done').run).key, 'built')
  assert.deepEqual(plain([L.deckStatus(fixture('done').run).step, L.deckStatus(fixture('done').run).of]), [8, 8])
  assert.equal(L.deckStatus(fixture('export-ready').run).word, 'Approved')
  assert.equal(L.deckStatus(fixture('failed').run).word, 'Stopped')
  assert.equal(L.deckStatus({ state: 'building', stages: withNow('copy'), gate: null }).word, 'Waiting for the deck builder', 'a step is next but nothing reports on it')
  assert.deepEqual(plain(L.deckStatus({ state: 'done', stages: [] })), { key: 'built', word: 'Built', tone: 'ok', step: 0, of: 0, line: '' }, 'no steps: no step claimed')
  for (const junk of [undefined, null, 5, 'x', { stages: 'x', gate: 5 }]) assert.equal(L.deckStatus(junk).key, 'draft')
  for (const w of Object.values({ a: L.deckStatus(sample.run), b: L.deckStatus(copy) })) assert.ok(w.word.length <= 28)
})

test('Review\'s Needs you: groups in order with counts and one line each, the requirements shut until opened, the cards and the confirm list kept in short folds', () => {
  const m = mount(keptData())
  let h = needsYou(m)
  assert.ok(h.includes('data-needs-list') && h.includes('None of it is in the client’s file'))
  assert.equal(h.includes('data-needs-more'), false, 'seven items: no More fold')
  assert.ok(h.includes('<button type="button" class="ng-h" data-need-fold="criteria" aria-expanded="true" aria-controls="need-criteria"><b>Criteria with no answer yet</b><span class="ng-ct">1</span></button>'))
  assert.ok(h.includes('The buyer scores these and no presented slide answers them yet.'))
  assert.ok(h.includes('<button type="button" class="nit" data-sel="slide:s02"><span>12,000 members</span><small>Slide 02</small></button>'))
  // package 41: a requirement in the top eight is open (it matters most); the person shuts it, and opens it again (shut-until-opened lives in the More fold)
  assert.ok(h.includes('data-need-fold="requirements" aria-expanded="true"') && h.includes('<li><span>Name the media partner</span></li>'))
  // package 63: the requirement held back by design is not in the headline; it is its own shut 'Held back · 1' group, still listed
  assert.ok(h.includes('<b>Held back · 1</b></button>') && !h.includes('Show the loyalty uplift'), 'shut until opened')
  m.click({ needFold: 'heldreq' })
  assert.ok(m.app.innerHTML.includes('data-sel="reserve:rv-team-1"><span>Show the loyalty uplift</span><small>Held back</small>'), 'opened: nothing dropped')
  m.click({ needFold: 'heldreq' })
  m.click({ needFold: 'requirements' })
  h = m.app.innerHTML
  assert.ok(h.includes('<button type="button" class="ng-h" data-need-fold="requirements" aria-expanded="false" aria-controls="need-requirements"><b>Requirements without a slide</b><span class="ng-ct">1</span></button></section>'),
    'shut: its name and count, no items')
  assert.equal(h.includes('Name the media partner'), false)
  m.click({ needFold: 'requirements' })
  h = m.app.innerHTML
  assert.ok(h.includes('data-need-fold="requirements" aria-expanded="true"') && h.includes('<li><span>Name the media partner</span></li>'))
  m.click({ needFold: 'criteria' })
  assert.ok(m.app.innerHTML.includes('data-need-fold="criteria" aria-expanded="false"') && !m.app.innerHTML.includes('Value for money'))
  assert.ok(m.app.innerHTML.includes('data-confirm-fold') && m.app.innerHTML.includes('data-supply="'), 'the cards and the confirm list stay, in folds under the list')
  assert.equal(m.writes.length, 0, 'opening and shutting writes nothing')
  m.click({ needFold: 'constructor' })
  assert.ok(m.app.innerHTML.includes('data-need-fold="criteria" aria-expanded="false"'), 'an unknown group changes nothing')
  // nothing on the list: no Needs you block, as Brief shows none, and the bar says 0
  const none = mount(keptData({}, { needs_you: [] })).app.innerHTML
  assert.ok(!boothBody(none).includes('class="bneeds"') && none.includes('Nothing needs you'))
  // an older deck: its lines, the confirm list in its fold, no groups
  const old = needsYou(mount(runData()))
  assert.ok(old.includes('data-confirm-fold') && !old.includes('data-needs-list') && !old.includes('data-need-group'))
})

test('Review\'s Needs you: an item goes to the slide it belongs to, and a held-back one opens in the Booth', () => {
  const m = mount(keptData())
  m.click({ sel: 'slide:s02' })
  const h = m.app.innerHTML
  assert.match(head(h), /<span class="mono u-small">Slide 02<\/span>/, 'the stage shows that slide')
  assert.ok(h.includes('data-booth-view="slide"'))
  m.click({ booth: 'whole' })
  assert.ok(m.app.innerHTML.includes('data-sel="reserve:rv-team-1"'), 'back on the whole deck, the held line is there to press')
  m.click({ sel: 'reserve:rv-team-1' })
  assert.ok(m.app.innerHTML.includes('data-booth-view="reserve"'))
})

test('exportRows: a deck with working files lists Working notes and Coverage, honestly labelled; the PDF says presented slides and how many pages', () => {
  const dk = keptDeck()
  const rows = L.exportRows({ web: { file: 'deck.html' } }, { hostPdf: true, deck: dk })
  assert.deepEqual(plain(rows.map(r => [r.key, r.name, r.ready])), [['web', 'Web deck', true], ['pptx', 'PowerPoint', false], ['anim', 'Animated deck', false], ['pdf', 'PDF', true],
    ['notes', 'Working notes', true], ['coverage', 'Coverage', true]])
  assert.equal(rows[4].note, 'Open points, held slides, requirement coverage; not for the client')
  assert.equal(rows[5].note, 'Every requirement and the slide that answers it; not for the client')
  assert.equal(rows[5].x, 'LIST', 'UAT 2026-12-10: a plain badge, never the file format (JSON)')
  assert.ok(rows.every(r => !/JSON|MD\b/.test(r.x)))
  assert.equal(rows[3].scope, 'Presented slides only · 3 pages')
  assert.equal(rows[3].note, 'Printed from the web deck', 'the note is as it was')
  assert.equal(L.exportRows({ notes: { file: '/x/working_notes.md' } }, { deck: dk })[4].file, 'Lumen-Spring-loyalty-working-notes.html', 'the name it is saved under')
  assert.equal(L.exportRows({ notes: { file: '/x/working_notes.md' } }, { deck: dk })[5].file, 'Lumen-Spring-loyalty-coverage.json')
  assert.equal(L.exportRows({ pptx: { file: '/x/deck.pptx' } })[1].file, 'deck.pptx', 'without the deck there is no name to save under: the engine\'s')
  assert.equal(L.exportRows({}, { hostPdf: true, deck: dk })[3].scope, undefined, 'no PDF yet, no page count')
  const old = L.exportRows({ web: { file: 'deck.html' } }, { hostPdf: true, deck: deckWith() })
  assert.deepEqual(plain(old.map(r => r.key)), ['web', 'pptx', 'anim', 'pdf'], 'a deck without them lists the four')
  assert.equal(old[3].scope, 'Presented slides only · 3 pages')
  // in Review's Downloads and in its Export menu
  const p = mount(keptData({ exports: { web: { file: 'deck.html' } } }))
  p.click({ go: 'review' })
  const ex = exportCard(p.app.innerHTML)
  assert.ok(ex.includes('<div class="u-strong">Working notes</div><div class="note u-small">Open points, held slides, requirement coverage; not for the client</div></div><button class="btn sm u-strong" data-export="notes" aria-label="Download Lumen-Spring-loyalty-working-notes.html">Download</button>'))
  assert.ok(ex.includes('<div class="u-strong">Coverage</div>') && ex.includes('data-export="coverage" aria-label="Download Lumen-Spring-loyalty-coverage.json">Download</button>'))
  assert.ok(ex.includes('>Printed from the web deck</div><div class="note u-small" data-pdf-scope>Presented slides only · 3 pages</div></div><button class="btn sm u-strong" data-export="pdf" aria-label="Download Lumen-Spring-loyalty.pdf">Download</button>'))
  assert.ok(p.app.innerHTML.includes('The working notes and the coverage are for your team: the client’s files hold the presented slides only.'))
  const r = mount(keptData())
  r.click({ act: 'exportmenu' })
  assert.ok(r.app.innerHTML.includes('data-export="notes" aria-label="Download Lumen-Spring-loyalty-working-notes.html">Working notes · Download</button>') && r.app.innerHTML.includes('data-export="coverage" aria-label="Download Lumen-Spring-loyalty-coverage.json">Coverage · Download</button>'))
})

test('UAT 2026-12-10: the working notes name a slide still waiting for a person that no needs-you item names (an investor deck keeps none)', () => {
  const deck = { meta: { client: 'Fenwick Labs', present: {} }, order: ['s01', 's06'],
    slides: { s01: { status: 'drafted', title: 'Fenwick Labs' }, s06: { status: 'needs_human', title: 'Team: to be filled in by the founders' } } }
  const md = L.workingNotes({ deck }).split('\n')
  assert.ok(md.includes('## What needs you (1)') && md.includes('- Team: to be filled in by the founders: a person writes or supplies this slide'))
  const named = L.workingNotes({ deck: { ...deck, meta: { ...deck.meta, needs_you: [{ kind: 'slide', slide: 's06', text: 'Team: names and CVs' }] } } })
  assert.equal((named.match(/Team/g) || []).length, 1, 'never twice')
  assert.equal(L.workingNotes({}).includes('- Nothing.'), true)
})

test('the working files: written from the deck as the engine writes them, saved through the host; the engine\'s own when it lists them', async () => {
  const data = keptData()
  const notes = L.workingNotes(data).split('\n')
  assert.equal(notes[0], '# Working notes: Lumen · Spring loyalty')
  assert.ok(notes.includes('## Scored criteria with no answer yet (1)'))
  assert.ok(notes.includes('## What needs you (6)'), 'the requirements are listed below with the coverage, not twice; s03, waiting for a person and named by no item, is')
  assert.ok(notes.includes('## Requirements no presented slide answers (2)'))
  assert.ok(notes.includes('- R1 (mandatory): Show the loyalty uplift Held in the reserve: Team.') && notes.includes('- R2 (requirement): Name the media partner'))
  assert.ok(notes.includes('1 of 3 requirements are answered on a presented slide. Ask for the coverage table to build it.'), 'UAT G5 (113): no build id in the notes')
  const cov = JSON.parse(L.coverageFile(data))
  assert.deepEqual([cov.answered, cov.open, cov.rows.length, cov.table_id], [1, 2, 3, 'rv-requirement_trace-1a2b3c4d'])
  const page = L.workingNotesPage(L.workingNotes(keptData({}, { client: hostile })), 'Working notes')
  assert.ok(page.includes('<h1>Working notes: &lt;img') && page.includes('<h2>What needs you (6)</h2>') && page.includes('<li>Cover: who presents, and the date</li>'))
  assert.equal(page.includes('<img'), false)
  // the page writes them (the engine does not list them yet): no call to the engine
  const sent: { kind: string; name: string; html: string }[] = []
  const p = proxy({ ok: true, status: 200, data: { api: 'napkin.middleware/1', task: 'fetch_deck_file', job: { id: 'j', state: 'done' }, change: null, result: { name: 'working_notes.md', media_type: 'text/markdown', data_b64: Buffer.from('# Working notes: from the engine').toString('base64') } } })
  const m = mount(data, undefined, {}, { apiProxy: p.apiProxy, exportDoc: (kind, name, html) => { sent.push({ kind, name, html }); return Promise.resolve({ ok: true }) } })
  m.click({ export: 'notes' })
  await new Promise(r => setTimeout(r, 20))
  m.click({ export: 'coverage' })
  await new Promise(r => setTimeout(r, 20))
  assert.equal(p.calls.length, 0)
  assert.deepEqual(plain(sent.map(x => [x.kind, x.name])), [['html', 'Lumen-Spring-loyalty-working-notes'], ['json', 'Lumen-Spring-loyalty-coverage']])
  assert.ok(sent[0].html.includes('<h1>Working notes: Lumen · Spring loyalty</h1>'))
  assert.equal(JSON.parse(sent[1].html).open, 2)
  // the engine lists it: its own file, through fetch_deck_file
  const e = mount(keptData({ exports: { notes: { file: 'working_notes.md' } } }), undefined, {}, { apiProxy: p.apiProxy, exportDoc: (kind, name, html) => { sent.push({ kind, name, html }); return Promise.resolve({ ok: true }) } })
  e.click({ export: 'notes' })
  await new Promise(r => setTimeout(r, 20))
  assert.deepEqual(plain(p.calls), [{ kind: 'middleware', task: 'fetch_deck_file', input: { name: 'working_notes.md' } }])
  assert.ok(sent[2].html.includes('<h1>Working notes: from the engine</h1>'))
  assert.equal(m.writes.length + e.writes.length, 0)
})

test('the PDF the host prints holds the presented slides only: the slides from the cut on are left out of the print', async () => {
  const cut = '<!doctype html><html><head><title>t</title></head><body><div id="stage"><section class="slide" id="s01">A</section><section class="slide" id="s02" data-cut aria-label="x">B</section></div></body></html>'
  const out = L.printPresentedOnly(cut)
  assert.ok(out.includes('<style data-presented-only>@media print{.slide[data-cut],.slide[data-cut]~.slide{display:none!important}}</style></head>'))
  assert.equal(L.printPresentedOnly('<html><body><section class="slide">A</section></body></html>'), '<html><body><section class="slide">A</section></body></html>', 'nothing past the story: as it is')
  assert.equal(L.printPresentedOnly(null), '')
  const file = { ok: true, status: 200, data: { api: 'napkin.middleware/1', task: 'fetch_deck_file', job: { id: 'j', state: 'done' }, change: null, result: { name: 'deck.html', media_type: 'text/html', data_b64: Buffer.from(cut).toString('base64') } } }
  const p = proxy(file), sent: { kind: string; html: string }[] = []
  const m = mount(fixture('export-ready'), undefined, {}, { apiProxy: p.apiProxy, exportDoc: (kind, _n, html) => { sent.push({ kind, html }); return Promise.resolve({ ok: true }) } })
  m.click({ export: 'pdf' })
  await new Promise(r => setTimeout(r, 20))
  m.click({ export: 'web' })
  await new Promise(r => setTimeout(r, 20))
  assert.ok(sent[0].kind === 'pdf' && sent[0].html.includes('data-presented-only'))
  assert.ok(sent[1].kind === 'html' && sent[1].html === cut, 'the web deck keeps its questions part')
})

test('picture limit: stopped at $2.00 offers the one-time raise to $3.00; the raise is a recorded decision; after it a line records it', async () => {
  const stopped = { report: { pictures: { slots: 4, drawn: 2, made: 2, short: ['s03.picture'], spent_usd: 1.96, cap_usd: 2, raise_offer: { from_usd: 2, to_usd: 3 } } } }
  assert.deepEqual(plain(L.pictureLimit(stopped)), { state: 'offer', from: 2, to: 3, usd: 1, line: 'Pictures stopped at this deck’s limit.', button: 'Allow more pictures (one time)' }, 'no price anywhere people read (Review D, blocker 1)')
  // no offer from the engine, or one past the $3.00 ceiling or by more than $1.00: nothing to raise
  for (const o of [undefined, null, { from_usd: 2, to_usd: 3.5 }, { from_usd: 1, to_usd: 2.5 }, { from_usd: 2, to_usd: 2 }, { from_usd: 'x', to_usd: 3 }])
    assert.equal(L.pictureLimit({ report: { pictures: { raise_offer: o } } }), null, JSON.stringify(o))
  assert.equal(L.pictureLimit({}), null)
  assert.deepEqual(plain(L.pictureLimitPatch(stopped, 'human:ann', '2026-12-06T10:00:00Z')),
    { run: { picture_cap_raise: { by: 'human:ann', at: '2026-12-06T10:00:00Z', usd: 1, from_usd: 2, to_usd: 3 } } })
  assert.equal(L.pictureLimitPatch(stopped, 'You', 't'), null, 'the engine records a person: human:<id>')
  // raised: the control is gone. Before the next build records it, the person's raise is the line; after, the engine's
  const asked = { ...stopped, run: { state: 'done', stages: [], gate: null, approvals: {}, picture_cap_raise: { by: 'human:ann', at: 't', usd: 1, from_usd: 2, to_usd: 3 } } }
  assert.deepEqual(plain(L.pictureLimit(asked)), { state: 'raised', line: 'More pictures allowed, once. The deck builds again to make the pictures still missing.' })
  assert.equal(L.pictureLimitPatch(asked, 'human:ann', 't2'), null, 'one raise per deck')
  const recorded = { ...asked, report: { pictures: { cap_usd: 3, cap_raise: { by: 'human:ann', at: '2026-12-06T10:00:00Z', usd: 1, from_usd: 2, to_usd: 3 },
    cap_raise_line: 'Picture limit raised once, from $2.00 to $3.00, by ann on 2026-12-06' } } }
  assert.deepEqual(plain(L.pictureLimit(recorded)), { state: 'raised', line: 'Picture limit raised once, by ann on 2026-12-06.' }, 'the engine’s line, without its amounts')
  const refused = { ...asked, report: { pictures: { cap_raise: { usd: 0, refused: "Not raised: $2.50 plus $1.00 would pass this deck's ceiling of $3.00" } } } }
  assert.equal(L.pictureLimit(refused)!.state, 'refused')
  // the Booth on Review: the offer with its button, then the line and no button
  const m = mount(keptData(stopped), undefined, {}, { me: { actor: 'human:ann', id: 'ann', name: 'Ann' } })
  const h = boothBody(m.app.innerHTML)
  assert.ok(h.includes('<div class="callout" data-pic-limit><p class="note u-small">Pictures stopped at this deck’s limit.</p><button type="button" class="btn sm dark" data-pic-raise="1">Allow more pictures (one time)</button></div>'), h)
  m.click({ picRaise: '1' })
  await new Promise(r => setTimeout(r, 0))
  const w = m.writes.find(x => x.action === 'allow more pictures')
  assert.ok(w, 'the raise is written as the person\'s decision')
  const cr = (w!.obj as { run: { picture_cap_raise: Record<string, unknown> } }).run.picture_cap_raise
  assert.deepEqual(plain({ ...cr, at: 't' }), { by: 'human:ann', at: 't', usd: 1, from_usd: 2, to_usd: 3 })
  const after = boothBody(mount(keptData(recorded)).app.innerHTML)
  assert.equal(after.includes('data-pic-raise'), false)
  assert.ok(after.includes('<p class="note u-small" data-pic-limit-line>Picture limit raised once, by ann on 2026-12-06.</p>'))
  const pending = boothBody(mount(keptData(asked)).app.innerHTML)
  assert.equal(pending.includes('data-pic-raise'), false)
  assert.ok(pending.includes('data-pic-limit-line>More pictures allowed, once. The deck builds again'))
  assert.equal(boothBody(mount(keptData()).app.innerHTML).includes('data-pic-limit'), false)
})

// ── package 40 (owner decisions 7 and 15): ten presented by default, fifteen at most; a held-back slide is built on request ──
const CASE = 'rv-case_study-1a2b3c4d', TEAM = 'rv-team-0f0f0f0f'
const heldData = (present: Record<string, unknown>, run: Record<string, unknown> = {}, needs?: unknown[]) => {
  const d = keptData({}, { present, ...(needs ? { needs_you: needs } : {}) }) as Fx
  d.deck.reserve = [
    { id: CASE, type: 'case_study', title: 'Case study: Halden Rail', held: 'over_cap', why: 'w', refs: [], requirements: [], slide: slideOf('case_study', 'drafted') },
    { id: TEAM, type: 'team', title: 'Team', held: 'to_supply', why: 'w', refs: [], requirements: ['R1'], slide: slideOf('team', 'needs_human') },
  ]
  d.run = { ...d.run, ...run }
  return d
}

test('makeSlides: each held-back slide offers Make this slide; the ask is recorded with who and when; at the limit it is off', () => {
  const open = heldData({ presented: 10, target: 10, limit: 15 })
  const ms = L.makeSlides(open)!
  assert.deepEqual(plain([ms.limit, ms.presented, ms.full, ms.button, ms.items[CASE].state, ms.items[TEAM].state]), [15, 10, false, 'Make this slide', 'offer', 'offer'])
  assert.deepEqual(plain(L.makeSlidePatch(open, CASE, 'human:ann', '2026-12-06T10:00:00Z')),
    { run: { add_slides: [{ id: CASE, by: 'human:ann', at: '2026-12-06T10:00:00Z' }] } })
  assert.equal(L.makeSlidePatch(open, CASE, 'Ann', 't'), null, 'the engine records a person: human:<id>')
  assert.equal(L.makeSlidePatch(open, 'rv-gone-00000000', 'human:ann', 't'), null, 'only a slide the deck holds back')
  // asked: waiting for the build, and counted against the limit; a second ask keeps the first
  const asked = heldData({ presented: 14, target: 14, limit: 15 }, { add_slides: [{ id: CASE, by: 'human:ann', at: 't' }, 'junk'] })
  const a = L.makeSlides(asked)!
  assert.deepEqual(plain([a.full, a.items[CASE], a.items[TEAM].state, a.line]),
    [true, { state: 'asked', line: 'Asked for. The deck builds again with this slide in it.' }, 'limit', 'The presented deck keeps to 15 slides; the rest are in the appendix.'])
  assert.equal(L.makeSlidePatch(asked, TEAM, 'human:ann', 't2'), null, 'at 15 with the ask waiting: no more')
  assert.equal(L.makeSlidePatch(asked, CASE, 'human:ann', 't2'), null, 'asked once')
  assert.deepEqual(plain(L.makeSlidePatch(heldData({ presented: 12, limit: 15 }, { add_slides: [{ id: CASE, by: 'human:ann', at: 't' }] }), TEAM, 'human:bo', 't2')!.run.add_slides),
    [{ id: CASE, by: 'human:ann', at: 't' }, { id: TEAM, by: 'human:bo', at: 't2' }], 'the asks already there are kept: every build sends them')
  // the engine refused one: its reason, no button; a deck at 15 by itself; a lower stated limit; an older deck
  const refused = heldData({ presented: 15, limit: 15, refused: [{ id: CASE, by: 'human:ann', at: 't', why: 'The deck is at its 15-slide limit' }] }, { add_slides: [{ id: CASE, by: 'human:ann', at: 't' }] })
  assert.deepEqual(plain(L.makeSlides(refused)!.items[CASE]), { state: 'refused', line: 'The deck is at its 15-slide limit.' })
  assert.equal(L.makeSlides(heldData({ presented: 12, limit: 12 }))!.line, 'The deck is at its 12-slide limit.')
  assert.equal(L.makeSlides(heldData({ presented: 3, limit: 40 }))!.limit, 15, 'never past 15, whatever the document says')
  assert.equal(L.makeSlides(runData()), null)
  assert.equal(L.makeSlides({}), null)
  // UAT G6 34: fewer than the person asked for: the engine's line why, said over the held-back list; at the limit, the limit line instead
  const why = '12 slides were asked for; 8 are presented, because the inputs give material for 8. Held back: Team (waits for what only you can give).'
  assert.equal(L.makeSlides(heldData({ presented: 8, target: 12, limit: 15, short: why }))!.short, why)
  assert.equal(L.makeSlides(heldData({ presented: 12, limit: 12, short: why }))!.short, '')
  assert.equal(L.makeSlides(heldData({ presented: 10, target: 10, limit: 15 }))!.short, '')
  for (const x of [ms, a]) assert.equal(/TBC|To confirm|placeholder/i.test(JSON.stringify(x)), false)
})

test('Review: Make this slide on each held-back slide and each held line in Needs you; pressing it records the ask and builds; at 15 the button is off', async () => {
  const needs = [{ kind: 'held', text: 'Team: held back until it is filled; then ask for it to be built in', reserve: TEAM }]
  const m = mount(heldData({ presented: 10, target: 10, limit: 15 }, {}, needs), undefined, {}, { me: { actor: 'human:ann', id: 'ann', name: 'Ann' } })
  const h = boothBody(m.app.innerHTML)
  assert.ok(h.includes('<div class="bheld"><button type="button" class="bpick" data-sel="reserve:' + CASE + '"><b>Case study: Halden Rail</b><span>Held back for length</span></button>' +
    '<button type="button" class="btn sm" data-make-slide="' + CASE + '">Make this slide</button></div>'), h)
  assert.ok(h.includes('data-make-slide="' + TEAM + '"'))
  // the held-back slide in the Booth
  m.click({ sel: 'reserve:' + CASE })
  const one = boothBody(m.app.innerHTML)
  assert.ok(one.includes('<h4>Build it into the deck</h4><div class="bv-acts" data-make-slide-box><button type="button" class="btn go" data-make-slide="' + CASE + '">Make this slide</button></div>'), one)
  // the held line in Needs you, back on the whole deck (package 42: Needs you is the Booth's own section)
  m.click({ booth: 'whole' })
  const nv = boothBody(m.app.innerHTML)
  assert.ok(/data-sel="reserve:rv-team-0f0f0f0f"><span>Team: held back until it is filled; then ask for it to be built in<\/span><small>Held back<\/small><\/button><button type="button" class="btn sm" data-make-slide="rv-team-0f0f0f0f">Make this slide<\/button><\/li>/.test(nv), nv)
  // pressed: the person's ask, recorded
  m.click({ makeSlide: CASE })
  await new Promise(r => setTimeout(r, 0))
  const w = m.writes.find(x => x.action === 'make slide from held back')
  assert.ok(w, 'the ask is written as the person\'s decision')
  const asks = (w!.obj as { run: { add_slides: { id: string; by: string; at: string }[] } }).run.add_slides
  assert.deepEqual(plain(asks.map(q => [q.id, q.by, typeof q.at])), [[CASE, 'human:ann', 'string']])
  assert.ok(m.toastEl.textContent.startsWith('Asked for “Case study: Halden Rail”.'))
  // at the limit: said once, every button off; pressing anyway writes nothing
  const full = mount(heldData({ presented: 15, target: 15, limit: 15 }, {}, needs))
  const fh = boothBody(full.app.innerHTML)
  assert.ok(fh.includes('<p class="note u-small" data-make-slide-limit>The presented deck keeps to 15 slides; the rest are in the appendix.</p>'), fh)
  assert.ok(fh.includes('data-make-slide="' + CASE + '" disabled>Make this slide</button>') && fh.includes('data-make-slide="' + TEAM + '" disabled>'))
  full.click({ sel: 'reserve:' + CASE })
  assert.ok(boothBody(full.app.innerHTML).includes('disabled>Make this slide</button><p class="note u-small" data-make-slide-line="limit">The presented deck keeps to 15 slides; the rest are in the appendix.</p>'))
  full.click({ makeSlide: CASE })
  await new Promise(r => setTimeout(r, 0))
  assert.equal(full.writes.filter(x => x.action === 'make slide from held back').length, 0)
  assert.equal(full.toastEl.textContent, 'The presented deck keeps to 15 slides; the rest are in the appendix.')
  // asked and waiting: the line in place of the button
  const waiting = boothBody(mount(heldData({ presented: 10, limit: 15 }, { add_slides: [{ id: CASE, by: 'human:ann', at: 't' }] })).app.innerHTML)
  assert.ok(waiting.includes('<p class="note u-small" data-make-slide-line="asked">Asked for. The deck builds again with this slide in it.</p>') && !waiting.includes('data-make-slide="' + CASE + '"'))
  // an older deck (no ten-slide target): no button
  assert.equal(mount(runData()).app.innerHTML.includes('data-make-slide'), false)
})

test('Review: the slide built in from Held back is in the rail with its preview, and says it was added at your request', () => {
  const d = heldData({ presented: 4, target: 4, limit: 15, added: [{ id: CASE, type: 'case_study', title: 'Case study: Halden Rail', by: 'human:ann', at: 't' }] },
    { add_slides: [{ id: CASE, by: 'human:ann', at: 't' }] })
  d.deck.order = ['s01', 's02', 's04', 's03']
  d.deck.slides.s04 = { ...slideOf('case_study', 'drafted'), title: 'Case study: Halden Rail' }
  d.deck.reserve = d.deck.reserve.filter((x: { id: string }) => x.id !== CASE)
  const h = mount(d).app.innerHTML
  const rail = /<nav class="frost rail"[\s\S]*?<\/nav>/.exec(h)![0]
  assert.ok(rail.includes('data-slide="s04"') && rail.includes('<span class="t">Case study: Halden Rail</span>'), rail)
  assert.ok(/data-slide="s04"[\s\S]*?<span class="sec">Added at your request<\/span>/.test(rail))
  assert.ok(rail.indexOf('data-slide="s04"') < rail.indexOf('data-slide="s03"'), 'in its place in the story, before the close')
  assert.equal(boothBody(h).includes('data-make-slide="' + CASE + '"'), false, 'no longer held back')
})

// ── package 41 (owner decision 18): a finished deck's needs-you list shows the eight that matter most; the rest fold under More (n) ──
// The rank: a number without a source, a missing required part, a held slide or message, a check, a lean line, anything else; slide order within.
const rankedNeeds = [
  { kind: 'check', text: 'Close: 62 words on screen; a close slide carries 10-40 (advisory: the plan moves the rest to the notes)', slide: 's03', check: 'role_words' },
  { kind: 'check', text: 'Slide 3 is too long: a 40-word body', slide: 's03', check: 'lean_cap' },
  { kind: 'open_point', text: 'The launch date moves with the retailer' },
  { kind: 'figure_check', text: 'Figure to check: 40% uplift', slide: 's03' },
  { kind: 'figure_removed', text: 'Insight: a figure was taken off this slide', slide: 's01' },
  { kind: 'requirement', text: 'Not answered on a presented slide: Show the timeline', req: 'R2' },
  { kind: 'held', text: 'Team: held back until it is filled; then ask for it to be built in', reserve: TEAM },
  { kind: 'slide', text: 'Team: the people who would work on this', slide: 's02' },
  { kind: 'check', text: 'Insight: a number has no source', slide: 's01', check: 'numbers_trace' },
  { kind: 'criterion', text: 'Criterion “Credentials” has no answer yet' },
  { kind: 'message_unplaced', text: 'The brief asks for “Made for every season”' },
  { kind: 'cover', text: 'Cover: who presents, and the date', slide: 's01' },
  { kind: 'check', text: 'Insight: the headline is 14 words', slide: 's01', check: 'title_words' },
]
const textsOf = (gs: { key: string; items: { text: string }[] }[]) => gs.map(g => [g.key, g.items.map(x => x.text)])

test('needRank: a number without a source 1, a missing required part 2, held 3, a check 4, a lean line 5, anything else 6', () => {
  const r = (x: unknown) => L.needRank(x)
  for (const k of ['figure_removed', 'figure_check']) assert.equal(r({ kind: k }), 1, k)
  for (const c of ['numbers_trace', 'numbers_uncited', 'unverified_fig', 'copy_number']) assert.equal(r({ kind: 'check', check: c }), 1, c)
  for (const k of ['criterion', 'requirement', 'slide', 'cover']) assert.equal(r({ kind: k }), 2, k)
  for (const c of ['criteria_map', 'requirement_map', 'placeholder', 'empty_slot']) assert.equal(r({ kind: 'check', check: c }), 2, c)
  for (const k of ['held', 'message_unplaced']) assert.equal(r({ kind: k }), 3, k)
  assert.equal(r({ kind: 'check', check: 'message_carried' }), 3)
  for (const c of [undefined, 'role_words', 'banned_phrase', 'image_missing']) assert.equal(r({ kind: 'check', check: c }), 4, String(c))
  for (const c of ['lean_cap', 'lean_words', 'paragraph', 'title_words', 'word_budget', 'pitch_length']) assert.equal(r({ kind: 'check', check: c }), 5, c)
  for (const x of [{ kind: 'open_point' }, { kind: 'slide_long' }, { kind: 'figure_removed ' }, {}, null, 'junk']) assert.equal(r(x), 6, JSON.stringify(x))
  assert.equal(r({ kind: 'held', check: 'lean_cap' }), 3, 'a check name only ranks a check')
})

test('needsTop: the eight that matter most, in rank then slide order, grouped; the rest under More; nothing dropped and the count is the whole list', () => {
  const d = heldData({ presented: 3, target: 10, limit: 15 }, {}, rankedNeeds)
  const t = L.needsTop(d)!
  assert.deepEqual(plain([t.total, t.shown, t.more, t.line]), [13, 8, 5, '8 shown, 5 more'])
  assert.equal(L.NEEDS_TOP, 8)
  assert.deepEqual(plain(textsOf(t.top)), [
    ['figures', ['Insight: a figure was taken off this slide', '40% uplift']],   // rank 1, slide 01 before slide 03
    ['checks', ['Insight: a figure here has no source behind it yet: attach one, or vouch for it yourself.']],                             // rank 1 too: a number check
    ['criteria', ['Criterion “Credentials” has no answer yet']],                 // rank 2, in the groups' own order
    ['cover', ['Cover: who presents, and the date']],
    ['slides', ['Team: the people who would work on this']],
    ['requirements', ['Show the timeline']],
    ['held', ['Team: held back until it is filled; then ask for it to be built in']],   // rank 3
  ])
  assert.deepEqual(plain(textsOf(t.rest)), [
    ['messages', ['The brief asks for “Made for every season”']],                // rank 3, past the eight
    ['checks', ['Close: this slide has 62 words; a slide like this carries 10 to 40. The rest can go to the speaker notes.', 'Insight: the headline is longer than a headline should be.', 'Slide 3 is too long: a 40-word body']],   // a check, then the lean lines in slide order
    ['open', ['The launch date moves with the retailer']],                       // anything else last
  ])
  assert.equal(t.top.every(g => !g.shut), true, 'a group in the top eight is open, the requirements too')
  // nothing dropped: every item of needsGroups is in one part, once
  const all = L.needsGroups(d)!
  const flat = (gs: { items: { text: string }[] }[]) => gs.flatMap(g => g.items.map(x => x.text))
  assert.equal(all.total, 13)
  assert.deepEqual(plain(flat(t.top).concat(flat(t.rest)).sort()), plain(flat(all.groups).sort()))
  assert.deepEqual(plain(L.needsTop(d)), plain(t), 'deterministic')
  // the fold keeps a requirement shut until opened
  const rq = L.needsTop(d, 2)!
  assert.deepEqual(plain(rq.rest.filter(g => g.key === 'requirements').map(g => g.shut)), [true])
  assert.equal(rq.line, '2 shown, 11 more')
})

test('needsTop: a list of eight or fewer has no fold; an older deck has no list', () => {
  const t = L.needsTop(keptData())!
  assert.deepEqual(plain([t.total, t.shown, t.more, t.line, t.rest]), [6, 6, 0, '', []])
  assert.equal(L.needsTop(keptData())!.held, 1, 'the held-back requirement is counted apart, not in total')
  const eight = L.needsTop(heldData({ presented: 3, limit: 15 }, {}, rankedNeeds.slice(0, 8)))!
  assert.deepEqual(plain([eight.total, eight.shown, eight.more, eight.line]), [8, 8, 0, ''])
  assert.deepEqual(plain(L.needsTop(keptData({}, { needs_you: [] }))), { total: 0, shown: 0, more: 0, line: '', top: [], rest: [], held: 0, heldGroup: null })
  assert.equal(L.needsTop(runData()), null)
  assert.equal(L.needsTop({}), null)
})

test('Review: Needs you shows the top eight, the rest under More (n) shut until opened; the Booth says 8 shown, n more and the full count', () => {
  const m = mount(heldData({ presented: 3, target: 10, limit: 15 }, {}, rankedNeeds))
  const bh = m.app.innerHTML
  // package 42: the Booth's one Needs you block holds the list itself: the whole count, the top eight's groups, then More (n)
  assert.ok(boothBody(bh).includes('<div class="bneeds" data-needs data-needs-groups data-tour="deck.needs"><div class="bneeds-h">Needs you · 13</div><div class="needs" data-needs-list>'), 'the count is the whole list')
  assert.ok(bh.includes('13 need you') && DB.waiting(heldData({ presented: 3, target: 10, limit: 15 }, {}, rankedNeeds)) === 13, 'the bar and the edge tab say the whole list too')
  assert.ok(bh.includes('data-need-group="held"') && !bh.includes('data-need-group="messages"') && !bh.includes('data-need-group="open"'), 'the groups drawn are the top eight\'s')
  assert.ok(bh.includes('data-need-fold="checks" aria-expanded="true" aria-controls="need-checks"><b>Checks to look at</b><span class="ng-ct">1</span>'), 'counted within the top eight')
  let h = needsYou(m)
  assert.ok(h.includes('<div class="nmore" data-needs-more><p class="note u-small" data-needs-shown>8 shown, 5 more</p>' +
    '<button type="button" class="ng-h" data-need-more="toggle" aria-expanded="false" aria-controls="need-more"><b>More (5)</b></button></div>'), h)
  assert.equal(h.includes('The launch date moves with the retailer'), false, 'shut: the rest is not drawn')
  assert.ok(h.indexOf('data-need-group="figures"') < h.indexOf('data-need-group="criteria"') && h.indexOf('data-need-group="held"') < h.indexOf('data-needs-more'))
  m.click({ needMore: 'toggle' })
  h = m.app.innerHTML
  const fold = /<div id="need-more">([\s\S]*?)<\/div><\/div><\/div>/.exec(h)?.[1] ?? ''
  assert.ok(fold.includes('data-need-group="messages"') && fold.includes('data-need-fold="more:open"') && fold.includes('<li><span>The launch date moves with the retailer</span></li>'), fold)
  assert.ok(h.includes('data-need-more="toggle" aria-expanded="true"'))
  assert.ok(h.includes('aria-controls="need-more-checks"') && h.includes('aria-controls="need-checks"'), 'a group in both parts has its own id in each')
  // a group in the fold shuts and opens on its own: the top eight's checks stay open
  m.click({ needFold: 'more:checks' })
  h = m.app.innerHTML
  assert.ok(h.includes('data-need-fold="more:checks" aria-expanded="false"') && h.includes('data-need-fold="checks" aria-expanded="true"'))
  assert.equal(h.includes('Insight: the headline is longer than a headline should be.'), false)
  assert.ok(h.includes('Insight: a figure here has no source behind it yet: attach one, or vouch for it yourself.'))
  m.click({ needMore: 'toggle' })
  assert.equal(m.app.innerHTML.includes('The launch date moves with the retailer'), false, 'shut again')
  assert.equal(m.writes.length, 0, 'opening and shutting writes nothing')
  // More opens in the Booth itself (package 42: no separate view to open it in)
  const b = mount(heldData({ presented: 3, target: 10, limit: 15 }, {}, rankedNeeds))
  b.click({ needMore: 'toggle' })
  assert.ok(boothBody(b.app.innerHTML).includes('data-need-more="toggle" aria-expanded="true"') && boothBody(b.app.innerHTML).includes('The launch date moves with the retailer'))
  // eight or fewer: no fold, no line
  const few = mount(keptData())
  assert.equal(needsYou(few).includes('data-needs-more') || few.app.innerHTML.includes('data-need-more'), false)
})

test('Review: Make this slide works on a held line folded under More', async () => {
  const figs = Array.from({ length: 9 }, (_, i) => ({ kind: 'figure_check', text: `Figure to check: ${i + 2} stores in the north`, slide: ['s01', 's02', 's03'][i % 3] }))
  const needs = [{ kind: 'held', text: 'Team: held back until it is filled; then ask for it to be built in', reserve: TEAM }, ...figs]
  const m = mount(heldData({ presented: 10, target: 10, limit: 15 }, {}, needs), undefined, {}, { me: { actor: 'human:ann', id: 'ann', name: 'Ann' } })
  let h = needsYou(m)
  assert.ok(h.includes('<b>More (2)</b>'), 'nine figures outrank the held slide: it is folded')
  assert.equal(/<ul class="nlist">[\s\S]*data-make-slide="rv-team-0f0f0f0f"/.test(/<div class="needs" data-needs-list>[\s\S]*?<div class="nmore"/.exec(h)![0]), false, 'not in the top eight')
  m.click({ needMore: 'toggle' })
  h = m.app.innerHTML
  const fold = /<div id="need-more">[\s\S]*?<\/div><\/div><\/div>/.exec(h)![0]
  assert.ok(/data-sel="reserve:rv-team-0f0f0f0f"><span>Team: held back until it is filled; then ask for it to be built in<\/span><small>Held back<\/small><\/button><button type="button" class="btn sm" data-make-slide="rv-team-0f0f0f0f">Make this slide<\/button><\/li>/.test(fold), fold)
  m.click({ makeSlide: TEAM })
  await new Promise(r => setTimeout(r, 0))
  const w = m.writes.find(x => x.action === 'make slide from held back')
  assert.ok(w, 'pressed in the fold: the ask is written')
  assert.deepEqual(plain((w!.obj as { run: { add_slides: { id: string; by: string }[] } }).run.add_slides.map(q => [q.id, q.by])), [[TEAM, 'human:ann']])
  // at the limit, the folded button is off too
  const full = mount(heldData({ presented: 15, target: 15, limit: 15 }, {}, needs))
  needsYou(full)
  full.click({ needMore: 'toggle' })
  assert.ok(full.app.innerHTML.includes('data-make-slide="' + TEAM + '" disabled>Make this slide</button>'))
})

test('no pictures: said plainly when the deck has places for pictures and none was drawn, and only then', () => {
  assert.deepEqual(plain(L.noPictures({ report: { pictures: { slots: 4, drawn: 0, made: 0, short: 4, line: 'x' } } })), { slots: 4, line: 'No pictures in this deck: it has places for 4 and none was drawn.' })
  assert.equal(L.noPictures({ report: { pictures: { slots: 1 } } })!.line, 'No pictures in this deck: it has a place for one and none was drawn.')
  for (const p of [{ slots: 0, drawn: 0 }, { slots: 4, drawn: 2 }, { slots: 4, made: 1 }, { slots: 'many' }, null]) assert.equal(L.noPictures({ report: { pictures: p } }), null, JSON.stringify(p))
  assert.equal(L.noPictures({}), null)
  const none = { report: { pictures: { slots: 3, drawn: 0, made: 0 } } }
  const h = mount(keptData(none)).app.innerHTML
  assert.ok(boothBody(h).includes('<p class="note u-small" data-no-pics>No pictures in this deck: it has places for 3 and none was drawn.</p>'), 'on by default: no hint')
  const off = mount(keptData({ ...none, look: { make_pictures: { on: false, by: 'person', at: 't', via: 'start' } } })).app.innerHTML
  assert.ok(off.includes('none was drawn. Turn on ‘Make pictures when the deck is short’ on Start, then build again.</p>'))
  assert.equal(mount(keptData({ report: { pictures: { slots: 3, drawn: 3, made: 0 } } })).app.innerHTML.includes('data-no-pics'), false)
  assert.equal(mount(keptData()).app.innerHTML.includes('data-no-pics'), false)
  const p = mount(keptData(none)); p.click({ go: 'review' })
  assert.ok(exportCard(p.app.innerHTML).includes('data-no-pics'))
})

// ── package 39 (owner decisions 5 and 2, 2026-12-05): a deck starts from one line; the deck builder may pick the territory and the idea ──
const LINE = 'Pitch for Tessaly Health, Calmora Night launch'

test('readLine reads the client and project from one line, with no model, in the for / colon / dash shapes', () => {
  const r = (t: unknown) => plain(L.readLine(t))
  assert.deepEqual(r(LINE), { client: 'Tessaly Health', project: 'Calmora Night launch', how: 'for' })
  assert.deepEqual(r(LINE + '. They want people to sleep better in winter.'), { client: 'Tessaly Health', project: 'Calmora Night launch', how: 'for' })
  assert.deepEqual(r('A deck for Tessaly Health: Calmora Night launch'), { client: 'Tessaly Health', project: 'Calmora Night launch', how: 'for' })
  assert.deepEqual(r('Pitch for Tessaly Health - Calmora Night launch'), { client: 'Tessaly Health', project: 'Calmora Night launch', how: 'for' })
  assert.deepEqual(r('Tessaly Health: Calmora Night launch'), { client: 'Tessaly Health', project: 'Calmora Night launch', how: 'colon' })
  assert.deepEqual(r('Tessaly Health - Calmora Night launch'), { client: 'Tessaly Health', project: 'Calmora Night launch', how: 'dash' })
  assert.deepEqual(r('Tessaly Health – Calmora Night launch'), { client: 'Tessaly Health', project: 'Calmora Night launch', how: 'dash' })
  assert.deepEqual(r('A deck for Fernley.'), { client: 'Fernley', project: '', how: 'for' })
  assert.deepEqual(r('Some notes first\nClient: Tessaly Health\nProject: Calmora Night launch'), { client: 'Tessaly Health', project: 'Calmora Night launch', how: 'labels' })
  // startDefaults' own line reads back as the names it was made from
  assert.deepEqual(r('A pitch deck for Copperell Home Ltd: Refill.'), { client: 'Copperell Home Ltd', project: 'Refill', how: 'for' })
})

test('readLine: a tender line names its client and a short project, never the document kind or the whole sentence (UAT 2026-12-10)', () => {
  const r = (t: unknown) => plain(L.readLine(t))
  const itt = 'Invitation to tender: Harbour County Council seeks an agency for its recycling awareness campaign. Responses are scored.'
  assert.deepEqual(r(itt), { client: 'Harbour County Council', project: 'Recycling awareness campaign', how: 'seeks' })
  assert.deepEqual(r('RFP - Fenwick Labs needs a partner for a seed round story'), { client: 'Fenwick Labs', project: 'Seed round story', how: 'seeks' })
  // UAT G6: the files and the title name the organisation and the short project, never the document kind
  assert.equal(L.exportName(r(itt)), 'Harbour-County-Council-Recycling-awareness-campaign')
  assert.equal(L.exportName({ client: 'Invitation to tender', project: 'Recycling awareness campaign' }), 'Recycling-awareness-campaign')
  assert.equal(L.deckTitleOf({ client: 'Invitation to tender', project: 'Recycling awareness campaign' }), 'Recycling awareness campaign')
  // a project read from a line is at most six words: a longer one is left to the chip (and the engine's intake), never the sentence
  assert.equal(r('Tessaly Health: a long campaign about sleeping better in the winter months').project, '')
})

test('readLine never invents a client: a line with no name in it leaves both empty, to be asked in the chips', () => {
  const none = { client: '', project: '', how: '' }
  for (const t of ['we need a deck about sleep for the autumn', 'Notes: a sleep campaign', 'Pitch - a sleep campaign', 'Pitch: something warm',
    'A pitch deck for the client: Refill.', 'We need a deck: sleep', 'The client wants a sleep campaign', '', null, undefined, 42, {}]) {
    const got = plain(L.readLine(t)) as { client: string }
    assert.equal(got.client, '', JSON.stringify(t))
  }
  assert.deepEqual(plain(L.readLine('Ideas for the autumn launch')), none)
  // a name is only what the line holds, word for word
  const words = 'Pitch for Tessaly Health, Calmora Night launch'
  const got = L.readLine(words)
  assert.ok(words.includes(got.client) && words.includes(got.project))
})

test('promptChips: read from the line, corrected in a chip, emptied, saved earlier, brought in, or asked', () => {
  const c = (o: object) => plain(L.promptChips(o)) as { client: { value: string; from: string }; project: { value: string; from: string } }
  assert.deepEqual(c({ text: LINE }).client, { value: 'Tessaly Health', from: 'line' })
  assert.deepEqual(c({ text: LINE }).project, { value: 'Calmora Night launch', from: 'line' })
  assert.deepEqual(c({ text: LINE, edits: { client: 'Tessaly Health Ltd' } }).client, { value: 'Tessaly Health Ltd', from: 'you' }, 'a correction wins over the line')
  assert.deepEqual(c({ text: LINE, edits: { client: '' } }).client, { value: '', from: 'ask' }, 'an emptied chip is not filled again from the line')
  assert.deepEqual(c({ text: 'we need a sleep campaign' }).client, { value: '', from: 'ask' })
  assert.deepEqual(c({ stored: { client: 'Lumen Water', text: 'Morning is the moment.' }, text: 'Morning is the moment.' }).client, { value: 'Lumen Water', from: 'you' })
  // a client saved from the line follows the line when the line changes
  assert.deepEqual(c({ stored: { client: 'Tessaly Health', text: LINE }, text: 'Pitch for Halden Rail, Night trains' }).client, { value: 'Halden Rail', from: 'line' })
  assert.deepEqual(c({ stored: { client: 'Tessaly Health', text: LINE }, text: 'a sleep campaign' }).client, { value: '', from: 'ask' })
  // a brief or project brought in names them; a line the person wrote over it names its own
  const df = { client: 'Copperell Home Ltd', project: 'Refill', text: 'A pitch deck for Copperell Home Ltd: Refill.' }
  assert.deepEqual(c({ text: df.text, defaults: df }).client, { value: 'Copperell Home Ltd', from: 'brought' })
  assert.deepEqual(c({ text: 'more about the refill', defaults: df }).project, { value: 'Refill', from: 'brought' })
  assert.deepEqual(c({ text: LINE, defaults: df }).client, { value: 'Tessaly Health', from: 'line' })
  assert.doesNotThrow(() => L.promptChips(null))
})

test('Start: one line is enough; the client and project show as chips read from it, and Build writes them', () => {
  const m = mount({ inputs: { prompt: {} } }, undefined, { ptext: { value: LINE } })
  m.click({}, 'build')
  assert.equal(m.writes.length, 1)
  const p = (m.writes[0].obj as { inputs: { prompt: Record<string, string> } }).inputs.prompt
  assert.deepEqual(plain([p.client, p.project, p.text]), ['Tessaly Health', 'Calmora Night launch', LINE])
  const h = mount({ inputs: { prompt: { text: LINE } } }).app.innerHTML
  assert.match(h, /<label class="pchip" id="client_chip" data-chip="client" data-chip-from="line"><span class="pchip-k">Client<\/span><input class="pchip-in" id="client" value="Tessaly Health"/)
  assert.match(h, /id="project" value="Calmora Night launch"[^>]*\/><span class="pchip-from" id="project_from">Read from your line<\/span>/)
  assert.ok(h.includes('A name that is not in your line stays empty until you type it.'))
  assert.equal(/<input class="inp" id="(client|project)"/.test(h), false, 'no separate client or project field up front')
})

test('Start: a chip the person corrects or empties is what Build writes; a line with no client asks in the chip and invents none', () => {
  const fixed = mount({ inputs: { prompt: { text: LINE } } }, undefined, { ptext: { value: LINE }, client: { value: 'Tessaly Health Ltd' }, project: { value: 'Calmora Night launch' } })
  fixed.click({}, 'build')
  const p1 = (fixed.writes[0].obj as { inputs: { prompt: Record<string, string> } }).inputs.prompt
  assert.deepEqual(plain([p1.client, p1.project]), ['Tessaly Health Ltd', 'Calmora Night launch'])
  const emptied = mount({ inputs: { prompt: { text: LINE } } }, undefined, { ptext: { value: LINE }, client: { value: '' }, project: { value: 'Calmora Night launch' } })
  emptied.click({}, 'build')
  assert.equal((emptied.writes[0].obj as { inputs: { prompt: Record<string, string> } }).inputs.prompt.client, '')
  const plainLine = 'we need a sleep campaign for the autumn'
  const ask = mount({ inputs: { prompt: { text: plainLine } } }, undefined, { ptext: { value: plainLine } })
  assert.match(ask.app.innerHTML, /data-chip="client" data-chip-from="ask"><span class="pchip-k">Client<\/span><input class="pchip-in" id="client" value="" placeholder="Who is it for\?"/)
  assert.ok(ask.app.innerHTML.includes('Not in your line: type the client here'))
  ask.click({}, 'build')
  const p3 = (ask.writes[0].obj as { inputs: { prompt: Record<string, string> } }).inputs.prompt
  assert.deepEqual(plain([p3.client, p3.project]), ['', ''])
})

test('Start: typing the line moves the chips the person has not touched, without drawing the page again', () => {
  const box = () => ({ attrs: {} as Record<string, string>, setAttribute(k: string, v: string) { this.attrs[k] = v } })
  const els = { ptext: { id: 'ptext', value: '' }, client: { id: 'client', value: '' }, project: { id: 'project', value: '' },
    client_chip: box(), project_chip: box(), client_from: { textContent: '' }, project_from: { textContent: '' } }
  const m = mount({ inputs: { prompt: {} } }, undefined, els)
  const drawn = m.app.innerHTML
  els.project.value = 'Night trains'; m.input(els.project)   // the person names the project in its chip
  els.ptext.value = LINE; m.input(els.ptext)                 // then writes the line
  assert.equal(els.client.value, 'Tessaly Health', 'the untouched chip follows the line')
  assert.equal(els.client_chip.attrs['data-chip-from'], 'line')
  assert.equal(els.client_from.textContent, 'Read from your line')
  assert.equal(els.project.value, 'Night trains', 'the chip the person typed in keeps their words')
  assert.equal(els.project_from.textContent, 'Yours')
  assert.equal(m.app.innerHTML, drawn, 'the page was not drawn again (the caret stays where it is)')
  m.click({}, 'build')
  const p = (m.writes[0].obj as { inputs: { prompt: Record<string, string> } }).inputs.prompt
  assert.deepEqual(plain([p.client, p.project]), ['Tessaly Health', 'Night trains'])
})

test('Sign-offs: Storyline only by default, Every step written at inputs.stop_at_every_step only when picked', () => {
  const m = mount({ inputs: { prompt: { text: LINE } } })
  assert.ok(m.app.innerHTML.includes('<small>Sign-offs</small> <span data-menu-value>Storyline only</span>'))
  m.click({ menu: 'signoffs' })
  const h = m.app.innerHTML
  assert.ok(h.includes('aria-checked="true" data-stopall="0"><b>Storyline only</b>'))
  assert.ok(h.includes('aria-checked="false" data-stopall="1"><b>Every step</b><em>Stops at the storyline, the territory and the idea.</em>'))
  m.click({ stopall: '1' })
  assert.deepEqual(plain(m.writes[0]), { obj: { inputs: { stop_at_every_step: true } }, action: 'stop at every step: on' })
  const on = mount({ inputs: { prompt: { text: LINE }, stop_at_every_step: true } })
  assert.ok(on.app.innerHTML.includes('<span data-menu-value>Every step</span>'))
  assert.match(on.app.innerHTML, /data-estimate>About [\d.]+ min · 3 sign-offs /, 'the estimate counts the sign-offs')
  on.click({ stopall: '0' })
  assert.deepEqual(plain(on.writes[0].obj), { inputs: { stop_at_every_step: false } })
  // Build still writes only the prompt, kind and format: the switch is its own write
  const b = mount({ inputs: { prompt: { text: LINE }, stop_at_every_step: true } })
  b.click({}, 'build')
  assert.deepEqual(Object.keys((b.writes[0].obj as { inputs: object }).inputs).sort(), ['format', 'kind', 'prompt'])
  assert.deepEqual(plain(L.stopAllOf({})), { on: false, chosen: false })
  assert.deepEqual(plain(L.stopAllOf({ inputs: { stop_at_every_step: 'yes' } })), { on: false, chosen: false })
})

const AUTO = {
  skipped: ['territories', 'idea'],
  approvals: {
    territories: { by: 'engine', who: 'engine', at: 't1', decision: 'approve', picked: 't2', reason: 'Ranked first by the Territories judge', said: 'Chosen by the deck builder, because ranked first by the Territories judge.' },
    idea: { by: 'engine', who: 'engine', at: 't2', decision: 'approve', line: 'Sleep is the new night out.', reason: 'It moves rest into the evening plan', said: 'Chosen by the deck builder, because it moves rest into the evening plan.' },
  },
  decisions: [],
}

test('historyRows: a person\'s sign-off as before, and each gate the deck builder passed said as chosen by the deck builder, with why', () => {
  const rows = plain(L.historyRows({ approvals: { storyline: { by: 'You', at: 't0', decision: 'approve' } }, auto: AUTO }))
  assert.deepEqual(rows, [
    { gate: 'storyline', by: 'person', text: 'You approved the storyline', when: '' },
    { gate: 'territories', by: 'engine', text: 'The territory was chosen by the deck builder, because ranked first by the Territories judge.', line: '', when: '' },
    { gate: 'idea', by: 'engine', text: 'The idea was chosen by the deck builder, because it moves rest into the evening plan.', line: 'Sleep is the new night out.', when: '' },
  ])
  // a person's own approval at a gate wins over the engine's; an approval written by the engine reads as the deck builder's; no said: from the reason
  const mixed = plain(L.historyRows({ approvals: { territories: { by: 'You', picked: 't1' }, idea: { by: 'engine', reason: 'It answers the brief' } }, auto: AUTO })) as { text: string }[]
  assert.deepEqual(mixed.map(r => r.text), ['You approved the territories', 'The idea was chosen by the deck builder, because it answers the brief.'])
  assert.deepEqual(plain(L.historyRows(null)), [])
  assert.deepEqual(plain(L.historyRows({ approvals: { x: null }, auto: { approvals: 'junk' } })), [])
})

test('historyRows (UAT G1 27): approvals listed in the order they happened, each with its time', () => {
  const at = (iso: string) => { const d = new Date(iso); const p = (n: number) => String(n).padStart(2, '0'); return `${d.getDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()]}, ${p(d.getHours())}:${p(d.getMinutes())}` }
  // the store keeps keys in any order: the idea's key comes first here, as in the UAT document
  const rows = plain(L.historyRows({ approvals: {
    idea: { by: 'You', at: '2026-12-10T23:49:10Z' }, storyline: { by: 'You', at: '2026-12-10T23:45:02Z' }, territories: { by: 'You', at: '2026-12-10T23:47:30Z' },
  } })) as { gate: string; when: string }[]
  assert.deepEqual(rows.map(r => r.gate), ['storyline', 'territories', 'idea'])
  assert.deepEqual(rows.map(r => r.when), [at('2026-12-10T23:45:02Z'), at('2026-12-10T23:47:30Z'), at('2026-12-10T23:49:10Z')])
  assert.match(rows[0].when, /^\d{1,2} [A-Z][a-z]{2}, \d{2}:\d{2}$/)
  // an approval with no readable time goes after the timed ones, in the gates' order
  const mixed = plain(L.historyRows({ approvals: { idea: { by: 'You', at: 'junk' }, territories: { by: 'You' }, storyline: { by: 'You', at: '2026-12-10T23:45:02Z' } } })) as { gate: string; when: string }[]
  assert.deepEqual(mixed.map(r => [r.gate, r.when === '' ? '' : 't']), [['storyline', 't'], ['territories', ''], ['idea', '']])
})

test('Review, History: shows "chosen by the deck builder" where the deck builder picked the territory and the idea', () => {
  const f = fixture('done')
  f.run.approvals = { storyline: f.run.approvals.storyline }
  ;(f.run as Record<string, unknown>).auto = AUTO
  const m = mount(f)
  m.click({ go: 'review' })
  const h = /<details class="bfold" data-history>[\s\S]*?<\/details>/.exec(boothBody(m.app.innerHTML))?.[0] ?? ''   // package 42: History is a short fold of the Booth
  assert.ok(h.includes('What a person and the deck builder decided on this deck, from its record.'))
  assert.ok(h.includes('<div class="check" data-chosen-by="deck builder"><span class="tick ok" aria-hidden="true">✓</span><span>The territory was chosen by the deck builder, because ranked first by the Territories judge.</span></div>'))
  assert.ok(h.includes('The idea was chosen by the deck builder, because it moves rest into the evening plan. <span class="note">“Sleep is the new night out.”</span>'))
  assert.ok(h.includes('Sai approved the storyline'))
  // with no engine choice, History reads as it did
  const p = mount(fixture('done')); p.click({ go: 'review' })
  assert.ok(p.app.innerHTML.includes('What a person did to this deck, from its record.') && !p.app.innerHTML.includes('data-chosen-by'))
})

test('package 43: a format that is off says why from the real state; the sketch is dark only where the big slide is', () => {
  const rows = (data: unknown) => plain(L.exportRows({}, { hostPdf: true, data }).map(r => r.why))
  const anim = (why: string) => [why, why, 'Not available yet', why]   // the animated deck is not built by the engine yet (Review D, item 8)
  assert.deepEqual(rows(undefined), anim('Not built yet: build the deck first'))
  assert.deepEqual(rows({ validation: { errors: 2 } }), anim('Held: a number has no source'))
  const ex = exportCard(downloads('review-ready').app.innerHTML)   // finished, nothing built, not yet signed off
  assert.equal((ex.match(/>Waiting for your sign-off</g) || []).length, 3)
  assert.equal(ex.includes('>Checked<'), false, 'no Checked badge when nothing is built')
  assert.equal(L.exportRows({ web: true }, { data: undefined })[0].why, '', 'a ready one has no reason')
  const themed = L.miniLook({ meta: { theme: { colors: { ink: '0B2545' } } } }), plainLook = L.miniLook(null)
  assert.equal(L.miniDark({ type: 'title' }, themed), true)
  assert.equal(L.miniDark({ type: 'idea' }, themed), false, 'the idea is white on the big slide')
  assert.equal(L.miniDark({ type: 'close' }, themed), false)
  assert.equal(L.miniDark({ type: 'title' }, plainLook), false, 'no recorded colours: the cover is white too')
})

// ── package 51: from a real-browser look at a built deck (Tessaly-style): Present draws the engine's real render, the copy says it once,
// Evidence lists the sources once, a designed panel carries no Illustrative label, the Booth's head stays in view. Corrib Oat Co. and
// Fernley are invented clients.
test('package 51: Present draws the engine’s real render of the slide, scaled to the hero, the same slide Review’s stage draws', async () => {
  const { f } = thumbDone()
  const pres = L.presented(f.deck) as string[]
  const p = thumbPage(f, builtDeck(pres), { stage: 960 })
  await settle()
  p.m.click({ go: 'review' }); p.m.click({ slide: pres[0] }); p.m.click({ act: 'fullscreen' })
  await new Promise(r => setTimeout(r, 10))
  let h = p.m.app.innerHTML
  const title = String(f.deck.slides[pres[0]].title || f.deck.slides[pres[0]].section).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  assert.match(h, /<section class="pstage" data-pstage style="--ar:1\.7778"><div id="rstage" class="rstage" data-stage="/, 'the render is the hero, at the deck’s shape')
  assert.match(h, new RegExp(`<div id="rstage" class="rstage" data-stage="${pres[0]}" data-present role="img" aria-label="Slide 1 of ${pres.length}: ${title}"></div><div class="controls">`))
  assert.equal(h.includes('class="pslide'), false, 'not the page’s sketch')
  let host = p.stage.kids.at(-1)!
  assert.ok(host.shadowRoot!.innerHTML.startsWith('<section class="slide cur still') && host.shadowRoot!.innerHTML.includes(`id="${pres[0]}"`), 'the engine’s own slide')
  assert.deepEqual([host.style.width, host.style.height, host.style.transform], ['1920px', '1080px', 'scale(0.5)'], 'scaled to the box: 960 / 1920')
  // the next slide: its own render, the last taken off
  p.m.click({ pres: '1' })
  h = p.m.app.innerHTML
  assert.ok(h.includes(`data-stage="${pres[1]}" data-present`))
  const next = p.stage.kids.at(-1)!
  assert.notEqual(next, host)
  assert.equal(host.parentNode, null)
  assert.ok(next.shadowRoot!.innerHTML.includes(`id="${pres[1]}"`))
  // Full screen pressed again keeps the slide and its render (only the slide shows)
  p.m.click({ act: 'fullscreen' })
  assert.match(p.m.app.innerHTML, /<main class="present full"[^>]*><section class="pstage" data-pstage style="--ar:1\.7778"><div id="rstage"/)
  host = p.stage.kids.at(-1)!
  assert.ok(host.shadowRoot!.innerHTML.includes(`id="${pres[1]}"`))
})

test('package 51: with no render of the slide (no deck.html, no shadow roots, no section for it), Present draws the sketch as before', async () => {
  const { f } = thumbDone()
  const pres = L.presented(f.deck) as string[]
  for (const [deck, shadow] of [[null, true], [builtDeck(pres), false], [builtDeck(pres.slice(1)), true]] as [string | null, boolean][]) {
    const p = thumbPage(f, deck, { shadow, stage: 960 })
    await settle()
    p.m.click({ go: 'review' }); p.m.click({ slide: pres[0] })
    await new Promise(r => setTimeout(r, 10))
    const before = p.made.length
    p.m.click({ act: 'fullscreen' })
    const h = p.m.app.innerHTML
    assert.match(h, /<section class="pstage" data-pstage><div class="pslide/, 'the sketch, 16:9')
    assert.equal(h.includes('id="rstage"'), false)
    assert.equal(p.made.length, before, 'no slide box is built for Present')
  }
})

test('package 51: the copy says it once: Next never says Next twice, one backup slide is one, a hyphenated title keeps its word whole', () => {
  assert.equal(L.nextKick({ section: 'Next step' }), '')
  assert.equal(L.nextKick({ section: ' next steps ' }), '')
  assert.equal(L.nextKick({ section: 'The work' }), 'The work')
  assert.equal(L.nextKick({ section: 'Nextdoor' }), 'Nextdoor', 'a word that only starts with next is a section')
  for (const junk of [null, 5, {}, { section: 7 }]) assert.equal(typeof L.nextKick(junk), 'string')
  assert.equal(L.backupLine(1), '1 backup slide is hidden. It keeps its sources.')
  assert.equal(L.backupLine(5), '5 backup slides are hidden. They keep their sources.')
  assert.equal(L.titleHtml('Digital and social (age-gated)'), 'Digital and social <span class="nobr">(age-gated)</span>')
  assert.equal(L.titleHtml('<b>x-y</b> & z'), '<span class="nobr">&lt;b&gt;x-y&lt;/b&gt;</span> &amp; z', 'escaped')
  assert.equal(L.titleHtml('A few bad nights - say so'), 'A few bad nights - say so', 'a dash between words is not a hyphenated word')
  assert.equal(L.titleHtml(undefined), '')
  assert.match(css, /(?:^|[\n}])\.nobr\{white-space:nowrap\}/)
  // on Present: the next slide's section is Next step, so the strip says Next once, then its title
  const f = boothDoc()
  f.deck.slides.s03 = { ...f.deck.slides.s03, section: 'Next step', title: 'What we would like to agree today' }
  f.deck.slides.s02 = { ...f.deck.slides.s02, title: 'Digital and social (age-gated)' }
  f.deck.appendix_count = 1
  const m = mount(f)
  fullFirst(m, f); m.click({ pres: '1' })
  const h = m.app.innerHTML
  assert.ok(h.includes('<div class="pnext" data-next><span class="eyebrow">Next</span><span class="t">What we would like to agree today</span></div>'))
  assert.equal(/Next<\/span><span class="k">Next/i.test(h), false)
  assert.ok(h.includes('<h2>Digital and social <span class="nobr">(age-gated)</span></h2>'), 'the sketch keeps age-gated on one line')
  assert.ok(h.includes('<span class="mono eyebrow">Appendix</span>1 backup slide is hidden. It keeps its sources.</p>'))
  m.click({ pres: '-1' })
  assert.ok(m.app.innerHTML.includes('<div class="pnext" data-next><span class="eyebrow">Next</span><span class="k">Insight</span><span class="t">Digital and social (age-gated)</span></div>'), 'any other section is named')
})

test('package 51: the sketch’s foot band says the section and the number, as the engine’s render does', () => {
  assert.equal(L.footBand({ section: 'Opening' }, 1), 'Opening · 1')
  assert.equal(L.footBand({ section: ' ' }, 4), '4')
  assert.equal(L.footBand(null, 'A2'), 'A2')
  const bd = boothDoc(), m = mount(bd)
  fullFirst(m, bd)
  assert.match(m.app.innerHTML, /<div class="pslide[^"]*"[^>]*>[\s\S]*?<div class="foot"><span data-foot-band>Opening · 1<\/span><\/div><\/div><div class="controls">/)
  assert.equal(m.app.innerHTML.includes('Corrib Oat Co.</span><div class="spacer"></div><span>1 / 3</span>'), false, 'not the client and a count: the controls carry 1 / 3')
  m.click({ go: 'review' }); m.click({ slide: 's02' })
  assert.match(m.app.innerHTML, /<div id="rslide"[\s\S]*?<div class="foot"><span data-foot-band>Insight · 2<\/span><\/div><\/div>/, 'Review’s sketch says it the same way')
  assert.match(css, /\.slide \.foot,\.pslide \.foot\{text-transform:uppercase;letter-spacing:\.08em\}/)
})

test('packages 51/65/67: the slide view lists the whole slide’s sources once, in Built from, with its figures; no Evidence line under the slide', () => {
  const m = mount(boothDoc())
  m.click({ slide: 's02' })
  const h = m.app.innerHTML
  const v = boothViewOf(h)!
  assert.equal(v[1], 'slide')
  assert.equal((boothCol(h).match(/data-src-card="f_ab12cd"/g) || []).length, 1, 'each source once, in the Booth')
  assert.ok(v[2].includes('<div id="svBuilt" tabindex="-1" data-built-from data-tour="deck.built-from"><h4>Built from</h4><div class="nsrc-list dsrc-list"><div class="nsrc nsrc-research dsrc" data-src-card="f_ab12cd" data-src-tool="research">' +
    '<button type="button" class="nsrc-main" data-src-open="f_ab12cd" title="Where this came from"><span class="nsrc-band">') &&
    v[2].includes('Research</span><span class="nsrc-t">A finding</span><span class="dsrc-x">3 in 5 club runners drink an oat drink after a run.</span></button></div></div>' +
    '<p class="note" data-built-figures>2 figures on this slide; 1 with no source: “Sales up 20% in a year.”. Check it before the deck goes out.</p>' +
    '<p class="note">Click a statement or figure on the slide for what that line rests on.</p></div>'), v[2])
  assert.equal(/data-slide-evidence|id="revidence"/.test(h), false, 'nothing under the slide')
  assert.equal(/data-sources-under|listed under the slide in Evidence|Show the sources/.test(html), false, 'nothing points at an Evidence line any more')
  // a slide that cites nothing says so, plainly, in the Booth (and has no line to open for its sources)
  m.click({ slide: 's03' })
  assert.ok(boothViewOf(m.app.innerHTML)![2].includes('<h4>Built from</h4><p class="note">No source is attached to this slide’s lines yet. Click a statement or figure on the slide to attach one.</p></div>'))
  assert.equal(/\.sstrip\[data-strip="evidence"\]/.test(css), false, 'the Evidence line’s rules went with it')
  // elsewhere (Build) the Booth still lists the sources under Its sources
  assert.match(html, /bsec\('Its sources', bsources\(m\.sources, m\.missing, NO_CITE\)\)/)
})

test('package 51: a designed panel carries no Illustrative label on the engine’s slide; a picture keeps its label', async () => {
  const slide = { slots: { picture: { kind: 'image', image: { from: { kind: 'panel' }, asset: 'a1' } }, hero: { kind: 'image', image: { from: { kind: 'generated' } } }, x: 5, y: { image: 'z' } } }
  assert.deepEqual(plain(L.panelSlots(slide)), ['picture'])
  for (const junk of [null, 5, {}, { slots: 'x' }]) assert.deepEqual(plain(L.panelSlots(junk)), [])
  const two = '<section class="slide"><figure class="pic" data-slot="picture" style=""><img src="a" alt="A designed panel in the deck’s own colours"><figcaption class="plabel">Illustrative</figcaption></figure>' +
    '<figure class="pic" data-slot="hero"><img src="b" alt="p"><figcaption class="plabel">Illustrative</figcaption></figure></section>'
  const out = L.unlabelPanels(two, ['picture'])
  assert.ok(out.includes('alt="A designed panel in the deck’s own colours"></figure>'), 'the panel loses its label')
  assert.ok(out.includes('<img src="b" alt="p"><figcaption class="plabel">Illustrative</figcaption></figure>'), 'the picture keeps its own')
  assert.equal(L.unlabelPanels(two, []), two)
  assert.equal(L.unlabelPanels(two, null), two)
  // on the stage: the slide whose slot holds a panel draws without the label
  const { f, ids } = thumbDone()
  const cur = curOf(f), deck = builtDeck(ids), at = deck.indexOf(`id="${cur}"`)
  const withFig = (d: string) => d.slice(0, at) + d.slice(at).replace('<div class="body">', `<div class="body"><figure class="pic" data-slot="picture"><img src="${PNG}" alt="p"><figcaption class="plabel">Illustrative</figcaption></figure>`)
  const panelled = { ...f, deck: { ...f.deck, slides: { ...f.deck.slides, [cur]: { ...f.deck.slides[cur], slots: { picture: { kind: 'image', image: { kind: 'illustration', status: 'made', asset: 'a1', from: { kind: 'panel' } } } } } } } }
  const p = thumbPage(panelled, withFig(deck), { stage: 960 })
  await settle()
  p.m.click({ go: 'review' })
  await new Promise(r => setTimeout(r, 10))
  const shown = p.stage.kids.at(-1)!.shadowRoot!.innerHTML
  assert.ok(shown.includes(`<img src="${PNG}" alt="p"></figure>`) && !shown.includes('Illustrative'), 'no label on the panel')
  const q = thumbPage(f, withFig(deck), { stage: 960 })
  await settle()
  q.m.click({ go: 'review' })
  await new Promise(r => setTimeout(r, 10))
  assert.ok(q.stage.kids.at(-1)!.shadowRoot!.innerHTML.includes('<figcaption class="plabel">Illustrative</figcaption>'), 'a picture keeps its label')
})

test('package 51: the Booth’s head stays in view while its body scrolls', () => {
  assert.match(css, /(?:^|[\n}])\.booth>\.booth-hd\{position:sticky;top:0;z-index:3;background:var\(--nd-paper\)\}/)
  const h = mount(boothDoc()).app.innerHTML
  assert.match(boothCol(h), /^<div class="booth-hd"/, 'the head is the Booth’s first child, so it sticks to the top of the Booth')
})

// ── package 54 (owner, 2026-12-06): the downloads were the review render, drafts and all, while Review said the drafts were held back from
// the client file. The engine now writes a client copy (approved pictures only) beside them when a picture is held back; the page names the
// two sets apart, and shows one set when nothing is held back. ──
const CLIENT_EX = { web: { file: 'deck.html' }, pptx: { file: 'deck.pptx' }, client_web: { file: 'client_deck.html', bytes: 9 }, client_pptx: { file: 'client_deck.pptx', bytes: 9 } }
const HELD3 = { report: { pictures: { approval: { approved: 2, of: 5, held: 3, not_taken: {} }, client_copy: { same: false, held: 3 } } } }

test('package 54: with a client copy the files are named the working copy and the client copy follows, with what it holds back', () => {
  const rows = L.exportRows(CLIENT_EX, { hostPdf: true, data: HELD3 })
  assert.deepEqual(plain(rows.map(r => [r.key, r.name, r.ready])), [
    ['web', 'Web deck · working copy', true], ['pptx', 'PowerPoint · working copy', true], ['anim', 'Animated deck', false], ['pdf', 'PDF · working copy', true],
    ['client_web', 'Web deck · client copy', true], ['client_pptx', 'PowerPoint · client copy', true], ['client_pdf', 'PDF · client copy', true]])
  assert.equal(rows[0].copyNote, 'Draft pictures included: for your team, not the client')
  assert.equal(rows[4].note, 'Approved pictures only · 3 pictures held back')
  assert.equal(rows[6].note, 'Printed from the client web deck · approved pictures only')
  assert.equal(rows[5].file, 'client_deck.pptx')
  const cc = L.clientCopyOf(CLIENT_EX, HELD3)
  assert.deepEqual(plain(cc), { on: true, ready: true, held: 3, withheld: '',
    line: 'Two sets of files. The working copy shows every picture, drafts included, for your team. The client copy carries approved pictures only: 3 pictures are held back from it until approved.' })
  assert.equal(L.clientCopyOf(CLIENT_EX, { report: { pictures: { client_copy: { same: false, held: 1 } } } }).line.endsWith('1 picture is held back from it until approved.'), true)
  for (const w of [...rows.map(r => r.name + ' ' + r.note + ' ' + (r.copyNote || '')), cc.line]) assert.doesNotMatch(w, /\b(TBC|to confirm|draft_|client_|[A-Z]\))/i, w)
})

test('package 54: with nothing held back there is one set of files, named as before', () => {
  const one = L.exportRows({ web: { file: 'deck.html' }, pptx: { file: 'deck.pptx' } }, { hostPdf: true, data: { report: { pictures: { approval: { approved: 4, of: 4, held: 0, not_taken: {} }, client_copy: { same: true, held: 0 } } } } })
  assert.deepEqual(plain(one.map(r => r.name)), ['Web deck', 'PowerPoint', 'Animated deck', 'PDF'])
  assert.equal(one.some(r => r.copy), false)
  assert.equal(L.clientCopyOf({ web: { file: 'deck.html' } }, {}).on, false, 'an older build with no client copy: one set')
  for (const junk of [undefined, null, 5, { client_web: 'x' }, { client_web: { file: '  ' } }]) assert.equal(L.clientCopyOf(junk, HELD3).on, false)
})

test('package 54: a client copy held back by an unsourced number shows its rows off, saying why', () => {
  const data = { report: { pictures: { approval: { held: 2 }, client_copy: { same: false, held: 2, withheld: 'The client copy was not written: a number on a slide has no source. Fix it on Review, then build again.' } } } }
  const rows = L.exportRows({ web: { file: 'deck.html' }, pptx: { file: 'deck.pptx' } }, { hostPdf: true, data })
  assert.equal(rows[0].name, 'Web deck · working copy')
  const cl = rows.filter(r => r.copy === 'client')
  assert.equal(cl.length, 3)
  assert.ok(cl.every(r => !r.ready && r.why === 'The client copy is held back: a number on a slide has no source. See Needs you.' && r.note === r.why))
})

test('UAT deck 3d8c7c78: a rebuild that wrote no client copy never offers the client exports an earlier build listed', () => {
  const HELD = 'The client copy is held back: a number on a slide has no source. See Needs you.'
  const stale = { web: { file: 'deck.html' }, pptx: { file: 'deck.pptx' }, client_web: { file: 'client_deck.html' }, client_pptx: { file: 'client_deck.pptx' }, client_pdf: { file: 'client_deck.pdf' } }
  const withheld = { report: { pictures: { client_copy: { same: false, held: 2, withheld: 'The client copy was not written: a number on a slide has no source. Fix it on Review, then build again.' } } } }
  const cc = L.clientCopyOf(stale, withheld)
  assert.equal(cc.ready, false)
  assert.equal(cc.withheld, HELD)
  const cl = L.exportRows(stale, { hostPdf: true, data: withheld }).filter(r => r.copy === 'client')
  assert.equal(cl.length, 3)
  assert.ok(cl.every(r => !r.ready && !r.file && r.note === HELD && r.why === HELD), JSON.stringify(cl))
  // another reason is said in the engine's own words
  const pic = { report: { pictures: { client_copy: { same: false, held: 1, withheld: 'The client copy could not be written: an approved picture’s file is missing. Build again.' } } } }
  assert.equal(L.clientCopyOf(stale, pic).withheld, 'The client copy could not be written: an approved picture’s file is missing. Build again.')
  // nothing held back this build: one set of files, the stale client rows gone
  const same = { report: { pictures: { client_copy: { same: true, held: 0 } } } }
  assert.equal(L.clientCopyOf(stale, same).on, false)
  assert.equal(L.exportRows(stale, { hostPdf: true, data: same }).some(r => r.copy), false)
})

test('UAT deck 3d8c7c78: a download whose file is missing says so plainly', () => {
  for (const m of ['no_file', 'The deck builder no longer holds this deck’s files. Build deck on Start makes them again.', 'The deck builder did not hand over client_deck.pptx.']) {
    assert.match(L.exportFailed(m, true), /^Export failed: this build has no client copy file to download\./, m)
  }
  assert.match(L.exportFailed('The deck builder did not hand over deck.pptx.'), /^Export failed: the deck builder has no such file for this deck\./)
  assert.doesNotMatch(L.exportFailed('The deck builder did not hand over deck.pptx.'), /deck\.pptx|client_/)
})

test('package 54: Present’s Downloads lists both sets, says how many pictures the client copy holds back, and offers the client files', () => {
  const fx = fixture('export-ready') as Fx & Record<string, unknown>
  const doc = { ...fx, exports: { ...(fx.exports as object), client_web: { file: 'client_deck.html' }, client_pptx: { file: 'client_deck.pptx' } }, report: { ...((fx.report as object) || {}), ...HELD3.report } }
  const ex = exportCard(downloads(doc as Fx).app.innerHTML)
  assert.ok(ex.includes('data-client-copy>Two sets of files.'), ex.slice(0, 400))
  assert.ok(ex.includes('3 pictures are held back from it until approved.'))
  assert.ok(ex.includes('data-fmt="client_pptx" data-copy="client"') && ex.includes('data-export="client_pptx" aria-label="Download Ballymaloe-Relish-Better-With-Ballymaloe-client-copy.pptx"'))
  assert.ok(ex.includes('data-export="pptx" aria-label="Download Ballymaloe-Relish-Better-With-Ballymaloe-working-copy.pptx"'), 'the working copy, as saved')
  assert.ok(ex.includes('<div class="u-strong">PowerPoint · working copy</div>') && ex.includes('data-copy-note>Draft pictures included: for your team, not the client<'))
  assert.ok(ex.includes('data-export="client_pdf"') && !/data-export="client_pdf" disabled/.test(ex))
  const plainEx = exportCard(downloads('export-ready').app.innerHTML)
  assert.equal(plainEx.includes('client copy') || plainEx.includes('working copy') || plainEx.includes('data-client-copy'), false, 'one set when there is no client copy')
})

test('package 54: the client copy downloads its own files, named as the client copy; the OS bar’s export takes the client copy', async () => {
  const html = '<!doctype html><html><body><section class="slide">Client copy</section></body></html>'
  const file = { ok: true, status: 200, data: { api: 'napkin.middleware/1', task: 'fetch_deck_file', job: { id: 'j', state: 'done' }, change: null,
    result: { name: 'client_deck.html', media_type: 'text/html', data_b64: Buffer.from(html).toString('base64') } } }
  const p = proxy(file)
  const sent: { kind: string; name: string; html: string }[] = []
  const fx = fixture('export-ready') as Fx & Record<string, unknown>
  const doc = { ...fx, exports: { ...(fx.exports as object), ...CLIENT_EX }, report: { ...((fx.report as object) || {}), ...HELD3.report } }
  const m = mount(doc, undefined, {}, { apiProxy: p.apiProxy, exportDoc: (kind, name, h) => { sent.push({ kind, name, html: h }); return Promise.resolve({ ok: true }) } })
  for (const key of ['client_pptx', 'client_pdf', 'client_web', 'web']) {
    m.click({ export: key })
    await new Promise(r => setTimeout(r, 20))
  }
  assert.deepEqual(plain(p.calls.map((c: { input: { name: string } }) => c.input.name)), ['client_deck.pptx', 'client_deck.html', 'client_deck.html', 'deck.html'])
  const out = sent.map(x => [x.kind, x.name.replace(/^.*?-(client|working)-copy$/, '$1')])
  assert.deepEqual(out, [['pptx', 'client'], ['pdf', 'client'], ['html', 'client'], ['html', 'working']], 'each file says in its name which copy it is')
  assert.equal(sent[1].html.includes('Client copy'), true)
  m.fire('clan:export', { detail: { kind: 'pdf' }, preventDefault: () => {} })
  await new Promise(r => setTimeout(r, 20))
  assert.equal(p.calls[4].input.name, 'client_deck.html', 'a file saved from the bar is the client copy')
})

test('package 63: counts read 1 error / 2 errors, and the headline counts only what can be acted on', () => {
  assert.deepEqual(['error'].map(w => [L.plural(0, w), L.plural(1, w), L.plural(2, w)])[0], ['0 errors', '1 error', '2 errors'])
  assert.equal(L.plural(1, 'territory', 'territories'), '1 territory')
  assert.equal(L.plural(3, 'territory', 'territories'), '3 territories')
  const one = keptData({}, {})
  const bar = (d: unknown, n: number) => mount(Object.assign({}, d as Fx, { validation: { errors: n } })).app.innerHTML
  // UAT 2026-12-10: a check's error is a line of the one needs-you list, so the bar says the Booth's count in plain words, never 'N errors'
  assert.ok(bar(one, 1).includes('Not ready: 6 need you') && !/\d errors? ·/.test(bar(one, 2)), 'the Booth\'s one count, no second error count')
  assert.deepEqual([L.barCounts(2, 0), L.barCounts(1, 0), L.barCounts(0, 0), L.barCounts(15, 30)], ['2 checks to fix', '1 check to fix', 'Nothing needs you', '30 need you'])
  const t = L.needsTop(keptData())!
  assert.equal(t.total + t.held, L.needsGroups(keptData())!.total, 'nothing dropped: actionable plus held back is the whole list')
  assert.deepEqual(plain(t.heldGroup!.items.map(x => x.text)), ['Show the loyalty uplift'])
  assert.equal(t.top.concat(t.rest).some(g => g.items.some(x => x.text === 'Show the loyalty uplift' && g.key === 'requirements')), false)
})

// ── package 65 (editable slides): click a statement or figure on the big slide, the Booth shows that part's view; edit by hand; Write it again ──
// The part ids are render_web's data-part (package 64, built beside this one): 's04.title', 's04.b2', 's04.b2.i3', counted from 0. The slide's
// HTML is the test's own (thumbPage); the clicks carry a composed path as a browser gives one from inside the stage's shadow root.
// Owner rule (2026-12-06): no keep-lock and no ask-first: every change is logged in review.edits and done as told; History can undo.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const DB65 = vm.runInNewContext(`${logicRun}; DeckBooth`) as Record<string, (...a: any[]) => any>

// The same values and fingerprints are in engine/deck/tests/test_slide_edit.py (SHARED_VECTOR): base_sha is one rule, the engine's.
const SHARED_SHA: [unknown, string][] = [
  ["The Irish relish that makes Tuesday's tea taste like you tried.", '7aeaa66d2ea7f5cea3c34d1aa7989e8f9b890ba2986852a7be29c9ce42b2cbf7'],
  [{ text: 'Café crème — 3 in 5 “runners”\nsay so', heading: 'Écoute "oui"' }, 'bf2c898f02217feb13a4547407c1dbf6a10b9d6582ced3bc8c79026c9ff149fc'],
  [['Where', 'Every high street é \u{1F600}'], 'b807ee3594e99587e794ddcd55603520ce4ed9e693f947083bbbc0db5e75d541'],
]
test('editable slides: base_sha is the engine’s rule (canonical JSON, sha256) on a shared test vector, of the part as the page shows it', () => {
  for (const [v, want] of SHARED_SHA) assert.equal(DB65.fingerprint(v), want, JSON.stringify(v))
  assert.equal(DB65.canonJson(SHARED_SHA[1][0]), '{"heading":"Écoute \\"oui\\"","text":"Café crème — 3 in 5 “runners”\\nsay so"}')
  assert.equal(DB65.sha256Hex(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
  assert.equal(DB65.sha256Hex('a'.repeat(200) + 'é'.repeat(100)), '893e06872eb8ebc60206f060ca7e55cf08bda8cbb71771f785893768c5afd24a', 'more than one block')
  const f = fixture('done') as Fx
  assert.equal(DB65.partSha(f, 's04.b0'), '7aeaa66d2ea7', 'the built line')
  assert.equal(DB65.partSha(f, 's04.b9'), '', 'a part the deck lacks names no version')
  const mine = { ...f, review: { edits: [{ id: 'ed_1', part: 's04.b0', op: 'words', before: 'x', after: 'A relish for every Tuesday.', by: 'human:ana', at: 't' }] } }
  assert.equal(DB65.partSha(mine, 's04.b0'), 'e6cac1d4d21c', 'the person’s own words over the built line: what they see')
  // the document's schema takes what the three packages write: a source attached, a rewrite by the Deck agent, the notes, a slide made again, its undo
  const rv = { edits: [
    { id: 'ed_a', part: 's04.b0', op: 'words', before: 'x', after: 'x', refs: ['brief:objectives'], base_sha: '7aeaa66d2ea7', note: '', by: 'human:ana', at: 't' },
    { id: 'rw_b', part: 's04.b0', op: 'rewrite', before: 'x', after: 'y', refs: ['f_1'], base_sha: '7aeaa66d2ea7', note: 'warmer', by: 'agent:deck', asked_by: 'human:ana', at: 't' },
    { id: 'ed_c', part: 's04.notes', op: 'words', before: '', after: 'Say it.', base_sha: '', note: '', by: 'human:ana', at: 't' },
    { id: 'ed_20261206100000000_4', part: 's04', op: 'slide_again', before: 'T', after: '', base_sha: '', note: '', by: 'human:ana', at: 't' },
    { id: 'ed_20261206110000_5', part: 's04', op: 'undo', undoes: 'ed_20261206100000000_4', before: '', after: 'T', base_sha: '', note: '', by: 'human:ana', at: 't' }] }
  assert.deepEqual(validateSchema(rv, schema.properties.review as Schema), [])
  assert.notDeepEqual(validateSchema({ edits: [{ ...rv.edits[0], base_sha: '2026-12-06T09:00:00' }] }, schema.properties.review as Schema), [], 'a base_sha is hex or empty')
  assert.notDeepEqual(validateSchema({ edits: [{ ...rv.edits[0], refs: 'brief:objectives' }] }, schema.properties.review as Schema), [])
})
type Edit65 = { id: string; part: string; op: string; before: string; after: string; base_sha: string; note: string; by: string; at: string; undoes?: string; refs?: string[] }
const edits65 = (w: { obj: Record<string, unknown> }) => ((w.obj.review as { edits: Edit65[] }).edits)

test('package 65: a part ref parses with its slide; only text parts are parts; Review shows them, Build does not', () => {
  assert.deepEqual(plain(DB65.parseRef('part:s04.b2')), { kind: 'part', id: 's04.b2', at: 0, slide: 's04' })
  assert.deepEqual(plain(DB65.parseRef('part:s04.title')), { kind: 'part', id: 's04.title', at: 0, slide: 's04' })
  assert.deepEqual(plain(DB65.parseRef('part:s104.b12.i3')), { kind: 'part', id: 's104.b12.i3', at: 0, slide: 's104' })
  for (const bad of ['part:s04.picture', 'part:s04', 'part:s4.b1', 'part:s04.b1.x', 'part:s04.b1.i', 'part:', 'part:s04.title.i1', 'part:s04.b1\n'])
    assert.equal(DB65.parseRef(bad), null, bad)
  assert.deepEqual(plain(DB65.parsePart('s04.b2.i3')), { id: 's04.b2.i3', slide: 's04', kind: 'item', b: 2, i: 3 })
  assert.equal(DB65.refFor('review', 'part:s04.b2')?.kind, 'part')
  assert.equal(DB65.refFor('build', 'part:s04.b2'), null)
  assert.deepEqual(plain(DB65.parseRef('slide:s04')), { kind: 'slide', id: 's04', at: 0 }, 'the other kinds are as they were')
})

test('package 65: review.edits folds in order, latest wins; an undo puts back what its entry replaced; a figure the person typed has no source', () => {
  const f = fixture('done') as Fx
  const sl = f.deck.slides.s04 as { blocks: { text: string }[] }
  const built = sl.blocks[0].text
  assert.deepEqual(plain(DB65.builtPart(sl, 's04.b0')), { kind: 'block', label: 'Line', text: built, refs: ['brief:single_minded_proposition'], basis: 'sourced', chart: false })
  assert.equal(DB65.builtPart(sl, 's04.b9'), null, 'a part the deck does not hold')
  const one = DB65.editPatch(f, 's04.b0', 'words', { before: built, after: '  A relish  for every Tuesday. ' }, 'human:ana', 't1', 'ed_1')
  assert.deepEqual(plain(one), { review: { edits: [{ id: 'ed_1', part: 's04.b0', op: 'words', before: built, after: 'A relish for every Tuesday.', base_sha: '7aeaa66d2ea7', note: '', by: 'human:ana', at: 't1' }] } })
  assert.equal(one.review.edits[0].base_sha, SHARED_SHA[0][1].slice(0, 12), 'base_sha: the fingerprint of the words the person saw, one rule with the engine')
  assert.equal(DB65.editPatch(f, 's04.b0', 'words', { before: built, after: built }, 'human:ana', 't', 'ed_x'), null, 'unchanged words write nothing')
  assert.equal(DB65.editPatch(f, 's04.b0', 'words', { before: built, after: '  ' }, 'human:ana', 't', 'ed_x'), null, 'a line is never emptied')
  assert.equal(DB65.editPatch(f, 's04.picture', 'words', { after: 'x' }, 'human:ana', 't', 'ed_x'), null, 'a picture is not a text part')
  const f1 = { ...f, review: one.review, deck: { ...f.deck, meta: { ...(f.deck.meta as object), sha256: 'b'.repeat(64) } } }
  const two = DB65.editPatch(f1, 's04.b0', 'words', { before: 'A relish for every Tuesday.', after: 'Tuesday tea, up 23% in joy.' }, 'human:ana', 't2', 'ed_2')
  assert.equal(two.review.edits.length, 1, 'append only: the patch names only its new entry; the host adds it to the log (append_keys)')
  two.review.edits = [...one.review.edits, ...two.review.edits]   // the document's log, as the host leaves it
  assert.equal(two.review.edits[1].base_sha, 'e6cac1d4d21c', 'made against the words the person saw (their own, after ed_1), never a deck-wide hash')
  const f2 = { ...f1, review: two.review }
  assert.equal(DB65.partNow(f2, 's04.b0').text, 'Tuesday tea, up 23% in joy.', 'latest wins')
  let m = DB65.model(f2, DB65.parseRef('part:s04.b0'))!
  assert.equal(m.kind, 'part')
  assert.deepEqual(plain(m.unsourced), ['23'], 'a figure the person typed, with no source yet')
  assert.equal(m.changed, true)
  assert.deepEqual(plain(m.history.map((r: { did: string; undo: boolean }) => [r.did, r.undo])), [['Changed the words', true], ['Changed the words', false]], 'newest first; undo on the newest')
  assert.deepEqual(plain(DB65.editedSlides(f2)), { s04: true })
  const u = DB65.undoPatch(f2, 's04.b0', built, 'human:ana', 't3', 'ed_3')
  u.review.edits = [...two.review.edits, ...u.review.edits]
  assert.deepEqual(plain(u.review.edits[2]), { id: 'ed_3', part: 's04.b0', op: 'undo', before: 'Tuesday tea, up 23% in joy.', after: 'A relish for every Tuesday.', base_sha: '0500a5220ef0', note: '', by: 'human:ana', at: 't3', undoes: 'ed_2' })
  const f3 = { ...f1, review: u.review }
  assert.equal(DB65.partNow(f3, 's04.b0').text, 'A relish for every Tuesday.')
  const back = { ...f1, review: { edits: [...u.review.edits, ...DB65.undoPatch(f3, 's04.b0', built, 'h', 't4', 'ed_4').review.edits] } }
  assert.equal(DB65.partNow(back, 's04.b0').text, 'Tuesday tea, up 23% in joy.', 'an undo can itself be undone: it is an entry like any other')
  // vouched, or a source attached: no longer unsourced
  m = DB65.model({ ...f2, intake: { verified: { 's04.b0': { by: 'human', at: 't' } } } }, DB65.parseRef('part:s04.b0'))!
  assert.deepEqual(plain(m.unsourced), [])
  const src = DB65.editPatch(f2, 's04.b0', 'words', { before: 'Tuesday tea, up 23% in joy.', after: 'Tuesday tea, up 23% in joy.', refs: ['brief:objectives'] }, 'human:ana', 't5', 'ed_5')
  assert.deepEqual(plain(src.review.edits[0].refs), ['brief:objectives'], 'Attach a source writes refs on a words entry; the words stay')
  src.review.edits = [...two.review.edits, ...src.review.edits]
  m = DB65.model({ ...f2, review: src.review }, DB65.parseRef('part:s04.b0'))!
  assert.ok(m.sources.some((x: { where: string }) => x.where === 'The brief, objectives'), 'the attached source is in Built from')
  // package 68: a source that does not state 23 does not back it (the engine's numbers check reads what the source says): still Needs you
  assert.deepEqual(plain(m.unsourced), ['23'], 'the brief’s objectives never say 23')
  // the source that states it does: a line of a document the person attached (doc:<key>#l<n>, the engine's own key for it)
  const withDoc = { ...f2, inputs: { ...(f2.inputs as object), documents: [{ name: 'Tracker.txt', text: 'Wave 3 tracker\nTea-time joy up 23% in a year.' }] } }
  const src2 = DB65.editPatch(withDoc, 's04.b0', 'words', { before: 'Tuesday tea, up 23% in joy.', after: 'Tuesday tea, up 23% in joy.', refs: ['doc:tracker#l2'] }, 'human:ana', 't6', 'ed_6')
  m = DB65.model({ ...withDoc, review: { edits: [...two.review.edits, ...src2.review.edits] } }, DB65.parseRef('part:s04.b0'))!
  assert.deepEqual(plain(m.unsourced), [])
  assert.deepEqual(plain(m.numbers.map((r: { figure: string; state: string; cards: { ref: string }[] }) => [r.figure, r.state, r.cards.map(c => c.ref)])), [['23', 'cited', ['doc:tracker#l2']]], 'the figure, with the source that states it')
  for (const junk of [null, 5, { review: 'x' }, { review: { edits: [null, 4, { id: 1 }] } }]) assert.doesNotThrow(() => DB65.partNow(junk, 's04.b0'))
})

test('package 65: Write it again is one ask at a time per line, carries the line’s refs, and a done one becomes a rewrite entry once', () => {
  const f = fixture('done') as Fx
  const ask = DB65.rewritePatch(f, 's04.b0', '  fewer   words ', 'human:ana', 't1', 'rw_1')
  assert.deepEqual(plain(ask.review.rewrites), [{ id: 'rw_1', part: 's04.b0', before: "The Irish relish that makes Tuesday's tea taste like you tried.", refs: ['brief:single_minded_proposition'],
    slide: "Tuesday's tea, but you tried.", base_sha: '7aeaa66d2ea7', by: 'human:ana', at: 't1', note: 'fewer words' }])
  const f1 = { ...f, review: ask.review }
  assert.equal(DB65.rewriteOf(f1, 's04.b0').status, 'waiting')
  assert.equal(DB65.rewritePatch(f1, 's04.b0', '', 'h', 't', 'rw_2'), null, 'one at a time while it waits')
  assert.deepEqual(plain(DB65.rewritesToRecord(f1)), [])
  const done = { ...f1, run: { ...(f.run as object), human: { rewrites: { rw_1: { status: 'done', after: 'Tuesday tea that tastes like you tried.', part: 's04.b0' } } } } }
  assert.deepEqual(plain(DB65.rewritesToRecord(done)), [{ id: 'rw_1', part: 's04.b0', op: 'rewrite', before: "The Irish relish that makes Tuesday's tea taste like you tried.", after: 'Tuesday tea that tastes like you tried.', base_sha: '7aeaa66d2ea7', note: 'fewer words', by: 'agent:deck', at: 't1' }])
  assert.deepEqual(plain(DB65.rewritesToRecord({ ...done, review: { ...done.review, edits: DB65.rewritesToRecord(done) } })), [], 'recorded once')
  const refused = { ...f1, run: { human: { rewrites: { rw_1: { status: 'refused', message: 'the new words dropped 23, so the line stays as it is' } } } } }
  assert.deepEqual(plain(DB65.rewriteOf(refused, 's04.b0')), { id: 'rw_1', status: 'refused', message: 'the new words dropped 23, so the line stays as it is', note: 'fewer words' })
  assert.ok(DB65.rewritePatch(refused, 's04.b0', '', 'h', 't', 'rw_2'), 'a refused ask can be asked again')
})

/** Review with the engine's slide on the stage; a fake part of it, its element a test object, found by the stage's shadow root. */
async function partPage(o: { text?: string } = {}) {
  const { f, ids } = thumbDone()
  const p = thumbPage(f, builtDeck(ids), { stage: 960 })
  await settle()
  p.m.click({ go: 'review' })
  await new Promise(r => setTimeout(r, 10))
  const sid = /data-slide="(\w+)" aria-current="true"/.exec(p.m.app.innerHTML)![1]
  assert.equal(sid, 's04', 'Review opens on slide 4')
  const host = p.stage.kids.at(-1)!
  const attrs: Record<string, string> = { 'data-part': 's04.b0' }
  const built = o.text ?? (f.deck.slides.s04 as { blocks: { text: string }[] }).blocks[0].text
  const el = { textContent: built, innerHTML: built, children: [], isContentEditable: false, contentEditable: 'inherit', focused: 0,
    getAttribute: (k: string) => (k in attrs ? attrs[k] : null), setAttribute: (k: string, v: string) => { attrs[k] = String(v); if (k === 'contenteditable') el.isContentEditable = true },
    removeAttribute: (k: string) => { delete attrs[k]; if (k === 'contenteditable') el.isContentEditable = false },
    querySelector: () => null, addEventListener() {}, removeEventListener() {}, focus() { el.focused++ } }
  const section = { getAttribute: () => null }
  const root = host.shadowRoot as unknown as Record<string, unknown>
  root.querySelector = (q: string) => (q === '[data-part="s04.b0"]' ? el : null)
  root.querySelectorAll = (q: string) => (q === '[data-part]' ? [el] : [])
  root.appendChild = () => {}
  const clickPart = () => p.m.docFire('click', { composedPath: () => [el, section, host], target: host })
  const clickSlide = () => p.m.docFire('click', { composedPath: () => [section, host], target: host })
  return { p, f, host, el, attrs, built, clickPart, clickSlide, h: () => p.m.app.innerHTML }
}

test('package 65: a click on a statement of the big slide opens its view in the Booth; Esc, ← Deck and a click off the slide go back', async () => {
  const t = await partPage()
  assert.equal(boothViewOf(t.h()), null, 'Review opens on the whole deck')
  t.clickPart()
  const v = boothViewOf(t.h())!
  assert.equal(v[1], 'part', 'the part’s own view')
  assert.ok(v[2].startsWith('<div class="pcrumb"><button type="button" class="pback" data-booth="whole" title="Back to the whole deck. Esc goes back one step.">← Deck</button><span aria-hidden="true">›</span>' +
    '<button type="button" class="plink" data-sel="slide:s04" title="Tuesday&#39;s tea, but you tried.">Slide 04</button><span aria-hidden="true">›</span><span class="pname">Line</span></div>'), 'the crumb: ← Deck › Slide 04 › Line')
  assert.ok(v[2].includes('<p class="ptext" data-part-text>The Irish relish that makes Tuesday&#39;s tea taste like you tried.</p>'))
  assert.ok(v[2].includes('<button type="button" class="btn go" data-part-edit="s04.b0" title="Write it here, on the slide (or double-click it)">Edit</button>'), 'Edit is the one primary')
  assert.ok(v[2].includes('data-part-rw="s04.b0" aria-expanded="false">Write it again…</button>'))
  assert.ok(v[2].includes('<h4>Built from</h4><div data-part-built-from><div class="nsrc-list dsrc-list"><div class="nsrc nsrc-brief dsrc" data-src-card="brief:single_minded_proposition" data-src-tool="brief">'), 'Built from: the sources of this exact line, each a card in its tool’s identity (package 68)')
  assert.ok(v[2].includes('<span class="nsrc-t">Single minded proposition</span><span class="dsrc-x">The Irish relish that makes Tuesday&#39;s tea taste like you tried.</span>'), 'its field in words, what it says, no ids')
  assert.ok(v[2].includes('<summary>Why this says it</summary>') && v[2].includes('<summary>History</summary>'))
  assert.equal(/keep|lock|\$\d/i.test(v[2]), false, 'no keep-lock, no price on any button')
  assert.equal(t.attrs['data-psel'], '', 'the picked part is marked on the slide')
  assert.equal(t.host.inert, false, 'Review’s stage takes clicks')
  // Esc goes back one step: the part to its slide, the slide to the whole deck
  t.p.m.key('Escape', {})
  assert.equal(boothViewOf(t.h())?.[1], 'slide')
  assert.equal(t.attrs['data-psel'], undefined)
  t.p.m.key('Escape', {})
  assert.equal(boothViewOf(t.h()), null, 'the whole-deck Booth')
  // ← Deck goes to the whole deck; Slide 4 in the crumb to the slide
  t.clickPart()
  t.p.m.click({ booth: 'whole' })
  assert.equal(boothViewOf(t.h()), null)
  t.clickPart()
  t.p.m.click({ sel: 'slide:s04' })
  assert.equal(boothViewOf(t.h())?.[1], 'slide')
  // the slide around its parts opens the slide's view; a click off the slide goes back one step
  t.clickPart()
  t.clickSlide()
  assert.equal(boothViewOf(t.h())?.[1], 'slide')
  t.clickPart()
  t.p.m.docFire('click', { target: { closest: () => null } })
  assert.equal(boothViewOf(t.h())?.[1], 'slide', 'a click on nothing goes back to the slide')
  t.clickPart()
  t.p.m.docFire('click', { target: { closest: (q: string) => (q.includes('#booth') ? {} : null) } })
  assert.equal(boothViewOf(t.h())?.[1], 'part', 'a click in the Booth keeps the part')
  // a hidden Booth comes back on a part: its view is there
  t.p.m.click({ booth: 'hide' })
  assert.match(t.h(), /<main class="review booth-off">/)
  t.clickPart()
  assert.match(t.h(), /<main class="review">/)
  // Full screen's stage stays a picture: no clicks
  t.p.m.click({ act: 'fullscreen' })
  t.clickPart()
  assert.ok(t.h().startsWith('<main class="present full"'))
  assert.equal(t.host.inert, true, 'inert again in Full screen')
})

test('packages 65, 66, 67 together: one dispatcher for the big slide: a picture, a part, the slide, the title bar; outside or Esc goes back one level', async () => {
  const t = await partPage()
  const figure = { tagName: 'FIGURE', getAttribute: (k: string) => (k === 'data-slot' ? 'picture' : k === 'data-part' ? 's04.picture' : null) }
  const press = (path: unknown[]) => t.p.m.docFire('click', { target: t.host, composedPath: () => path })
  const off = (hit: string) => t.p.m.docFire('click', { target: { closest: (q: string) => (q === hit ? {} : null) } })
  // the innermost thing pressed wins: a picture inside a part is the picture's (its data-part is a slot, not a line)
  press([{ tagName: 'IMG', getAttribute: () => null }, figure, t.el, t.host])
  assert.equal(boothViewOf(t.h())?.[1], 'picture', 'a picture opens the picture view (66)')
  assert.match(crumbOf(boothCol(t.h())), /^\|← Deck\|›\|Slide 04\|›\|/, 'its crumb: ← Deck › Slide 04 › the picture')
  assert.ok(boothCol(t.h()).includes('<button type="button" class="plink" data-sel="slide:s04"'), 'the crumb’s slide is a way back to the slide')
  off('main.review')   // a press on nothing in particular: back one level, to the picture's slide
  assert.equal(boothViewOf(t.h())?.[1], 'slide', 'a picture goes back to its slide')
  press([figure, t.host])
  t.p.m.key('Escape', {})
  assert.equal(boothViewOf(t.h())?.[1], 'slide', 'Esc too: one level, to the slide')
  press([figure, t.host])
  t.p.m.click({ sel: 'slide:s04' })
  assert.equal(boothViewOf(t.h())?.[1], 'slide', 'the crumb’s slide')
  // a line (65), then the slide around it (67), then the title bar (67)
  t.clickPart()
  assert.equal(boothViewOf(t.h())?.[1], 'part')
  t.clickSlide()
  assert.equal(boothViewOf(t.h())?.[1], 'slide')
  press([figure, t.host])
  t.clickPart()
  assert.equal(boothViewOf(t.h())?.[1], 'part', 'a part after a picture: the picture view lets go')
  off('.rhead,#rslide,#rstage')
  assert.equal(boothViewOf(t.h())?.[1], 'slide', 'the title bar opens the slide view')
  off('main.review')
  assert.equal(boothViewOf(t.h()), null, 'from the slide, back one level is the whole deck')
  off('#booth,#boothEdge,nav.rail,.notes,.rtools,#toast,.toast,input,textarea,select,label,a,summary,[contenteditable],dialog,[role="dialog"],[role="menu"],[role="region"]')
  assert.equal(boothViewOf(t.h()), null)
  // one listener for the stage: the three packages' own were folded into it
  assert.equal((html.match(/function stageDispatch\(/g) || []).length, 1)
  assert.equal(/function picStageClick|function stageClick\(/.test(html), false, 'no second stage listener to fight it')
  assert.equal((html.match(/document\.addEventListener\('click'/g) || []).length, 1, 'one click listener on the page')
})

test('package 65: Edit writes on the slide; Done saves one words entry by the person; Undo appends an undo; Esc cancels; a click elsewhere saves', async () => {
  const t = await partPage()
  t.p.m.win.clan = { ...(t.p.m.win.clan as object), me: () => Promise.resolve({ id: 'ana' }) }
  t.clickPart()
  await settle()
  t.p.m.click({ partEdit: 's04.b0' })
  assert.equal(t.attrs.contenteditable, 'plaintext-only', 'written in place, plain text, as a beat is')
  assert.equal(t.attrs.role, 'textbox')
  assert.ok(t.el.focused > 0, 'the keyboard is in the line')
  let v = boothViewOf(t.h())!
  assert.ok(v[2].includes('<span class="pname">Line · editing</span>'))
  assert.ok(v[2].includes('<button type="button" class="btn go" data-part-done="1">Done</button><button type="button" class="btn" data-part-cancel="1">Cancel</button><span class="pkeys">↵ Done · Esc Cancel</span>'))
  // typing in the slide does not change slides: the arrow key's real target is the line inside the shadow root, not the host
  t.el.textContent = 'A relish for every Tuesday.'
  t.p.m.key('ArrowRight', { closest: () => null }, { composedPath: () => [t.el, t.host] })
  assert.match(t.h(), /data-slide="s04" aria-current="true"/, 'the arrow moved the caret, not the slide')
  t.p.m.key(']', { closest: () => null }, { composedPath: () => [t.el, t.host] })
  assert.match(t.h(), /<main class="review">/, '] is a letter while writing')
  const before = t.p.m.writes.length
  t.p.m.click({ partDone: '1' })
  assert.equal(t.p.m.writes.length, before + 1)
  const w = t.p.m.writes.at(-1)!
  assert.equal(w.action, 'edit s04.b0')
  const [e] = edits65(w)
  assert.match(e.id, /^ed_[a-z0-9]+_\d+$/)
  assert.deepEqual({ ...e, id: '', at: '' }, { id: '', part: 's04.b0', op: 'words', before: t.built, after: 'A relish for every Tuesday.', base_sha: '7aeaa66d2ea7', note: '', by: 'human:ana', at: '' }, 'by human:<id>')
  assert.equal(t.attrs.contenteditable, undefined, 'the line is a line again')
  // the person's words show at once: on the slide, in the Booth, with the Not in the files yet chip (neutral grey, not amber)
  v = boothViewOf(t.h())!
  assert.ok(v[2].includes('<div class="u-row"><span class="pill plain">Not in the files yet</span><span class="pill plain">Your words</span></div>') && v[2].includes('<p class="ptext" data-part-text>A relish for every Tuesday.</p>'), v[2])
  assert.match(t.h(), /<div id="rstage"[^>]*>(?:<span class="pv-draft"[^>]*>[^<]*<\/span>)?<span class="pv-chg" data-changed-since-built/, 'the big slide says it is not in the files yet')
  assert.match(t.h(), /data-slide="s04"[^>]*><span class="pv[^>]*>(?:<\/span>)?<span class="pv-chg" data-changed-since-built|data-slide="s04"[\s\S]{0,400}data-changed-since-built/, 'and so does its thumbnail')
  assert.equal(t.el.textContent, 'A relish for every Tuesday.')
  assert.equal(t.attrs['data-built'], t.built, 'the built words are kept to put back')
  assert.ok(v[2].includes('<b>You</b> · Changed the words<br>“A relish for every Tuesday.”<br><span class="note">Was “'), 'History lists it')
  // Undo appends an undo entry that puts back what the edit replaced
  t.p.m.click({ partUndo: 's04.b0' })
  const u = edits65(t.p.m.writes.at(-1)!)
  assert.equal(u.length, 1, 'append only: the write names only the undo; the host adds it to the log')
  assert.deepEqual({ ...u[0], id: '', at: '' }, { id: '', part: 's04.b0', op: 'undo', before: 'A relish for every Tuesday.', after: t.built, base_sha: 'e6cac1d4d21c', note: '', by: 'human:ana', at: '', undoes: e.id })
  assert.equal(t.el.textContent, t.built, 'the slide shows the built words again')
  assert.equal(boothViewOf(t.h())![2].includes('Not in the files yet'), false)
  // Esc puts back what was there and writes nothing
  t.p.m.click({ partEdit: 's04.b0' })
  t.el.textContent = 'scribble'
  const n = t.p.m.writes.length
  const browserKey = { composedPath: () => [t.el, t.host], stopPropagation() {} }
  t.p.m.key('Escape', t.host as unknown as Record<string, unknown>, browserKey)
  assert.equal(t.p.m.writes.length, n, 'nothing written')
  assert.equal(t.el.innerHTML, t.built)
  assert.equal(boothViewOf(t.h())?.[1], 'part', 'Esc while writing cancels the writing, the part stays picked')
  // Enter is Done
  t.p.m.click({ partEdit: 's04.b0' })
  t.el.textContent = 'Enter saves.'
  t.p.m.key('Enter', t.host as unknown as Record<string, unknown>, browserKey)
  assert.equal(edits65(t.p.m.writes.at(-1)!).at(-1)!.after, 'Enter saves.')
  // a click elsewhere saves first, then does what it does
  t.p.m.click({ partEdit: 's04.b0' })
  t.el.textContent = 'Saved by a click on the rail.'
  t.p.m.click({ slide: 's02' })
  assert.equal(edits65(t.p.m.writes.at(-1)!).at(-1)!.after, 'Saved by a click on the rail.')
  assert.match(t.h(), /data-slide="s02" aria-current="true"/)
})

test('package 65: a figure the person types with no source: Attach a source writes refs, I vouch for it records the person’s word', async () => {
  const t = await partPage()
  t.clickPart()
  t.p.m.click({ partEdit: 's04.b0' })
  t.el.textContent = 'Tuesday tea, 23% more joy.'
  t.p.m.click({ partDone: '1' })
  let v = boothViewOf(t.h())!
  assert.ok(v[2].includes('<div class="pfix" data-part-unsourced><p class="note"><b>23</b> was typed by hand and nothing in this deck’s sources says it, so it stays in Needs you.'), 'why it is in Needs you, in words')
  t.p.m.click({ partVouch: 's04.b0' })
  assert.deepEqual(plain(t.p.m.writes.at(-1)!.obj), { intake: { verified: { 's04.b0': { by: 'human', at: (t.p.m.writes.at(-1)!.obj as { intake: { verified: Record<string, { at: string }> } }).intake.verified['s04.b0'].at, sha: DB65.fingerprint('Tuesday tea, 23% more joy.').slice(0, 12) } } } }, 'reuses verify: intake.verified, tied to the words vouched for (sha, as the engine reads it)')
  t.p.m.click({ partSrc: 's04.b0' })
  v = boothViewOf(t.h())!
  assert.ok(v[2].includes('<div class="psrc" role="group" aria-label="The sources this deck holds" data-part-attach><div class="eyebrow dark">The brief</div><div class="bpick dsrc-pick dsrc-brief on" data-part-attached="brief:single_minded_proposition"><b><span aria-hidden="true">✓ </span>Single minded proposition</b><span>Attached to this line</span></div><button type="button" class="bpick dsrc-pick dsrc-brief" data-part-ref="brief:background"><b>Background</b>'), 'package 68: the document’s own sources (the one already on the line ticked first, as Brief’s picker) (the carried brief’s fields first), in plain words')
  t.p.m.click({ partRef: 'brief:objectives' })
  const last = edits65(t.p.m.writes.at(-1)!).at(-1)!
  assert.deepEqual(plain([last.op, last.before, last.after, last.refs]), ['words', 'Tuesday tea, 23% more joy.', 'Tuesday tea, 23% more joy.', ['brief:objectives']])
  v = boothViewOf(t.h())!
  assert.ok(v[2].includes('data-src-card="brief:objectives"'), 'and it is in Built from, as a card')
  assert.ok(v[2].includes('data-part-unsourced'), 'package 68: it still asks: the brief’s objectives never say 23, so they do not back it')
  // the person's word, once the document holds it: it no longer asks, and the figure says whose it is
  const doc68 = t.p.m.win.__CLAN__ as { data: Record<string, unknown> }
  doc68.data = { ...doc68.data, intake: { ...(doc68.data.intake as object), verified: { 's04.b0': { by: 'human', at: 't' } } } }
  t.p.m.fire('clan:dataupdated', {})
  v = boothViewOf(t.h())!
  assert.equal(v[2].includes('data-part-unsourced'), false, 'it no longer asks: the person vouched for the line')
  assert.ok(v[2].includes('<div class="bv-fig" data-part-figure="23"><p class="bv-p"><b>23</b> <span class="note">You vouch for it: it shows as yours, not as sourced.</span></p>'))
})

/** Package 68: the OS's fields as the page meets them (ClanFields, spliced in by the packer): what it was asked to open, and its panel host. */
function fields68(t: Awaited<ReturnType<typeof partPage>>) {
  const F = { opened: [] as string[], closed: [] as unknown[], host: null as null | ((ref: string | null, kind?: string) => unknown),
    kindOf: (r: string) => (/^fi_/.test(r) ? 'finding' : /^f_/.test(r) ? 'pin' : /^src_/.test(r) ? 'source' : null),
    open(r: string) { F.opened.push(r) }, closePanel(q: unknown) { F.closed.push(q) }, setPanelHost(fn: (ref: string | null, kind?: string) => unknown) { F.host = fn } }
  t.p.m.win.ClanFields = F
  const provEl = { getAttribute: (k: string) => (k === 'data-prov-root' ? /data-prov-root="([^"]*)"/.exec(t.h())?.[1] ?? null : null) }
  const byId = t.p.m.doc.getElementById as (id: string) => unknown
  t.p.m.doc.getElementById = (id: string) => (id === 'bProv' ? (t.h().includes('<div id="bProv"') ? provEl : null) : byId(id))
  return { F, provEl }
}

test('package 68: Built from shows the line’s sources as cards; a card opens where it came from, a fact or finding through the OS’s fields, in the Booth', async () => {
  const t = await partPage()
  const { F, provEl } = fields68(t)
  t.clickPart()
  let v = boothViewOf(t.h())!
  assert.ok(v[2].includes('<div data-part-built-from><div class="nsrc-list dsrc-list"><div class="nsrc nsrc-brief dsrc" data-src-card="brief:single_minded_proposition" data-src-tool="brief">'))
  // a brief field: the inspector frame (ClanFields' bar: ← back, the trail, ×) in the Booth, with where it is from; the fields are not asked
  t.p.m.click({ srcOpen: 'brief:single_minded_proposition' })
  v = boothViewOf(t.h())!
  assert.equal(v[1], 'part', 'it stays the part’s view, as Brief’s panel does')
  assert.ok(v[2].startsWith('<div id="bProv" class="bprov" data-prov-host="brief:single_minded_proposition" data-prov-root="Slide 04 · Line"><div class="clf-insp" role="region" aria-label="Where this came from"><div class="clf-ibar">'), v[2].slice(0, 300))
  assert.ok(v[2].includes('<nav class="clf-crumbs" aria-label="Trail"><button type="button" class="clf-root" data-prov-x="back" title="Slide 04 · Line">Slide 04 · Line</button><span aria-hidden="true">›</span><b>Brief field</b></nav>'))
  assert.ok(v[2].includes('<div class="nsrc nsrc-brief dsrc inert" data-src-card="brief:single_minded_proposition"') && v[2].includes('From the brief “Better With Ballymaloe brief”, as it came into this deck.'))
  assert.deepEqual(F.opened, [], 'a brief field is not the fields’ to show')
  assert.equal(typeof F.host, 'function', 'the page is the fields’ panel host, as Brief is')
  // Esc closes it first: back to the part, not the slide
  t.p.m.key('Escape', {})
  v = boothViewOf(t.h())!
  assert.equal(v[1], 'part')
  assert.ok(v[2].includes('data-part-built-from'))
  // Attach a source: the document's real sources, Research's findings with their state; the pick is written on the person's words entry
  t.p.m.click({ partSrc: 's04.b0' })
  v = boothViewOf(t.h())!
  assert.ok(v[2].includes('<div class="eyebrow dark">Research</div><button type="button" class="bpick dsrc-pick dsrc-research" data-part-ref="f_w1"><b>A finding · Needs a check</b>'), 'an unchecked finding says it needs a check')
  t.p.m.click({ partRef: 'f_w2' })
  const last = edits65(t.p.m.writes.at(-1)!).at(-1)!
  assert.deepEqual(plain([last.op, last.part, last.refs, last.before === last.after]), ['words', 's04.b0', ['f_w2'], true], 'Attach writes the ref on a words entry; the words stay')
  assert.match(t.p.m.toastEl.textContent, /The finding still needs a person’s check/)
  v = boothViewOf(t.h())!
  assert.ok(v[2].includes('<div class="nsrc nsrc-research dsrc" data-src-card="f_w2" data-src-tool="research">') && v[2].includes('<button type="button" class="nsrc-open" data-src-open="f_w2">Check it</button>'), 'the finding in Built from, still asking for its check')
  assert.ok(v[2].includes('A finding this line rests on is not checked by a person yet: open it to check it.'))
  // a finding: ClanFields opens it, its inspector mounted in the Booth by the page's panel host; × brings the part back
  t.p.m.click({ srcOpen: 'f_w2' })
  assert.deepEqual(F.opened, ['f_w2'], 'the provenance opener is the OS’s fields')
  assert.ok(boothViewOf(t.h())![2].startsWith('<div id="bProv" class="bprov" data-prov-host="f_w2" data-prov-root="Slide 04 · Line"></div>'), 'the host the fields draw into')
  assert.deepEqual(plain(F.host!('f_w2', 'pin')), { root: 'Slide 04 · Line', el: plain(provEl) })
  assert.equal(F.host!('f_w2', 'pin') && (F.host!('f_w2', 'pin') as { el: unknown }).el, provEl)
  F.host!(null)
  assert.ok(boothViewOf(t.h())![2].includes('data-part-built-from'), 'closed: the part’s view again')
  // a picked slide: its Built from as cards too, and a card opens in the slide's view
  t.p.m.click({ sel: 'slide:s04' })
  v = boothViewOf(t.h())!
  assert.equal(v[1], 'slide')
  const sv = /<div id="svBuilt" tabindex="-1" data-built-from data-tour="deck.built-from"><h4>Built from<\/h4><div class="nsrc-list dsrc-list many">([\s\S]*?)<p class="note"/.exec(v[2])?.[1] ?? ''
  assert.ok(sv.includes('<div class="nsrc nsrc-brief dsrc" data-src-card="brief:single_minded_proposition"'), v[2])
  assert.ok(sv.includes('<div class="nsrc nsrc-research dsrc" data-src-card="f_w2"'), 'and the source the person attached to one of its lines')
  t.p.m.click({ srcOpen: 'brief:single_minded_proposition' })
  assert.ok(boothViewOf(t.h())![2].includes('data-prov-root="Slide 04"'), 'the slide’s own trail')
  t.p.m.click({ provX: 'back' })
  assert.ok(boothViewOf(t.h())![2].includes('data-built-from'))
  assert.equal(/\$\d/.test(boothCol(t.h())), false, 'no price on any button')
})

test('package 68: a line with no source says so and offers Attach a source; a figure with no source shows the action, and why it is in Needs you', async () => {
  const t = await partPage()
  const doc68 = t.p.m.win.__CLAN__ as { data: Fx }
  const dk = JSON.parse(JSON.stringify(doc68.data.deck)) as Fx
  dk.slides.s04.blocks[0].refs = []
  dk.slides.s04.claims = []
  doc68.data = { ...doc68.data, deck: dk }
  t.p.m.fire('clan:dataupdated', {})
  t.clickPart()
  let v = boothViewOf(t.h())!
  assert.ok(v[2].includes('<div data-part-built-from><p class="note" data-part-no-source="slide">This line cites no source. The slide cites one source; attach one here?</p><div class="bv-acts"><button type="button" class="btn sm" data-part-src="s04.b0" aria-expanded="false">Attach a source</button></div>'), v[2])
  assert.equal(/cites nothing|labelled creative/.test(v[2]), false, 'never “it cites nothing” as if that were fine')
  // a figure typed by hand that no source states: listed with its action, and the part says why it waits in Needs you
  t.p.m.click({ partEdit: 's04.b0' })
  t.el.textContent = 'Tuesday tea, 7 nights a week.'
  t.p.m.click({ partDone: '1' })
  v = boothViewOf(t.h())!
  assert.ok(v[2].includes('<div class="u-mt" data-part-figures><div class="eyebrow dark">Figures on it</div><div class="bv-fig" data-part-figure="7"><p class="bv-p"><b>7</b></p><div class="bv-acts"><button type="button" class="btn sm" data-part-src="s04.b0" data-part-figure-add="7">No source: add one</button></div></div></div>'), v[2])
  assert.ok(v[2].includes('<b>7</b> was typed by hand and nothing in this deck’s sources says it, so it stays in Needs you. A figure goes to the client only with its source: attach the source that states it, or vouch for it yourself.'))
  assert.ok(v[2].includes('<button type="button" class="btn sm" data-part-vouch="s04.b0">I vouch for it</button>'), 'I vouch for it stays the person’s own record')
  // a figure a source states but the line does not cite: that source, offered to attach
  t.p.m.click({ partEdit: 's04.b0' })
  t.el.textContent = 'Tuesday tea for under-35s.'
  t.p.m.click({ partDone: '1' })
  v = boothViewOf(t.h())!
  assert.ok(v[2].includes('<div class="bv-fig" data-part-figure="35"><p class="bv-p"><b>35</b> <span class="note">Not cited on the line yet. A source this deck holds states it:</span></p>'), v[2])
  assert.equal(v[2].includes('data-part-unsourced'), false, 'stated in the deck’s own sources: not held in Needs you')
})

test('UX review 5 and 9: a line that cites nothing says what the slide cites, or that it is our own; the picker closes and ticks what is on the line', async () => {
  const t = await partPage()
  const doc68 = t.p.m.win.__CLAN__ as { data: Fx }
  const dk = JSON.parse(JSON.stringify(doc68.data.deck)) as Fx
  dk.slides.s04.blocks[0].refs = []
  dk.slides.s04.claims = []
  dk.slides.s04.footnotes = [1, 2]
  doc68.data = { ...doc68.data, deck: dk }
  t.p.m.fire('clan:dataupdated', {})
  t.clickPart()
  let v = boothViewOf(t.h())!
  assert.ok(v[2].includes('<p class="note" data-part-no-source="slide">This line cites no source. The slide cites [1] [2]; attach one here?</p>'), 'the slide footer’s own refs, not “no source is attached” beside Sources [1] [2]')
  // the engine labelled it our own: no source needed, said plainly (never “labelled creative, opinion or proposal”)
  dk.slides.s04.blocks[0].basis = 'creative'
  doc68.data = { ...doc68.data, deck: JSON.parse(JSON.stringify(dk)) }
  t.p.m.fire('clan:dataupdated', {})
  v = boothViewOf(t.h())!
  assert.ok(v[2].includes('<p class="note" data-part-no-source="own">Our own line (creative), no source needed.</p>'))
  assert.equal(/labelled creative|cites nothing/.test(t.h()), false)
  // Attach a source: the button says Close while the picker is open
  t.p.m.click({ partSrc: 's04.b0' })
  v = boothViewOf(t.h())!
  assert.ok(v[2].includes('data-part-src="s04.b0" aria-expanded="true">Close</button>'))
  t.p.m.click({ partRef: 'brief:objectives' })
  t.p.m.click({ partSrc: 's04.b0' })
  v = boothViewOf(t.h())!
  assert.ok(v[2].includes('<div class="bpick dsrc-pick dsrc-brief on" data-part-attached="brief:objectives"><b><span aria-hidden="true">✓ </span>Objectives</b><span>Attached to this line</span></div>'), 'what is on the line is ticked in the picker')
  assert.equal(v[2].includes('data-part-ref="brief:objectives"'), false, 'and not offered again')
  t.p.m.click({ partSrc: 's04.b0' })
  assert.ok(boothViewOf(t.h())![2].includes('aria-expanded="false">Attach a source</button>'))
})

test('UX review 9: one crumb style, the slide view’s cards at the line view’s size, prompt sentences by their first words', () => {
  assert.equal((html.match(/class="sv-crumb"/g) || []).length, 0, 'the slide view’s crumb is the part’s (.pcrumb)')
  assert.match(html, /\.dsrc-list\.many \.dsrc \.nsrc-t\{font-size:13\.5px\}/)
  const DS = vm.runInNewContext(`${logicRun}; DeckSources`) as Record<string, (...a: any[]) => any> // eslint-disable-line @typescript-eslint/no-explicit-any
  const d = { inputs: { prompt: { text: 'A deck for Larkfield Teas. Tuesday tea should feel like a small treat for the whole week ahead.' } } }
  const c = DS.cardOf(d, 'prompt:2')
  assert.equal(c.title, '“Tuesday tea should feel like a…”')
  assert.equal(DS.cardOf(d, 'prompt:1').title, '“A deck for Larkfield Teas”')
})

test('UX review 7 and 10: the whole-deck Booth says the slide’s parts can be picked; each part is a named keyboard stop that Enter opens and Esc returns to', async () => {
  const t = await partPage()
  // item 7: Brief's hint, at the foot of the whole-deck Booth, when the engine's own slide is on the stage (a double-click writes a line)
  assert.ok(boothBody(t.h()).endsWith('<p class="bhint" data-booth-hint>Click any line, figure or picture on the slide to work on it. Double-click a line to write.</p></div>'), boothBody(t.h()).slice(-300))
  assert.match(html, /document\.addEventListener\('dblclick', function \(e\) \{\n {4}var p = onStage\(e\), el = p && partsOn\(\) \? partIn\(p\) : null/, 'double-click to write is real: it starts writing the line in place')
  // the affordance is seen on hover, on keyboard focus, and (no hover on a touch screen) as a quiet outline
  assert.match(html, /\[data-part\]:focus-visible,figure\[data-slot\]:focus-visible\{outline:none;box-shadow:0 0 0 6px/)
  assert.match(html, /@media \(hover:none\)\{\[data-part\],figure\[data-slot\]\{box-shadow:0 0 0 2px/)
  // item 10: a keyboard stop with a role and a name, on Review only (the test's part joins the stage after its first drawing: draw again)
  t.p.m.fire('clan:dataupdated', {})
  assert.deepEqual([t.attrs.tabindex, t.attrs.role, t.attrs['aria-label']], ['0', 'button', 'Line: The Irish relish that makes Tuesday’s tea taste like you tried.'.replace('’', "'")])
  assert.match(t.h(), /<div id="rstage" class="rstage" data-tour="deck.slide" data-stage="s04" data-parts role="group" aria-label="Slide 04: /, 'a group of buttons, not an img that hides them')
  // Enter (or Space) on the part opens its view, through the same dispatcher as a click
  const onPart = { composedPath: () => [t.el, t.host] }
  t.p.m.key('Enter', t.host as unknown as Record<string, unknown>, onPart)
  assert.equal(boothViewOf(t.h())?.[1], 'part', 'Enter opens the part view')
  // Esc goes back one step and puts the keyboard back on the part
  const was = t.el.focused
  t.p.m.key('Escape', {})
  assert.equal(boothViewOf(t.h())?.[1], 'slide')
  assert.ok(t.el.focused > was, 'focus returns to the part')
  t.p.m.key(' ', t.host as unknown as Record<string, unknown>, onPart)
  assert.equal(boothViewOf(t.h())?.[1], 'part', 'Space too')
  // while a line is being written, Enter is Done, not a second open
  t.p.m.click({ partEdit: 's04.b0' })
  assert.equal(t.attrs.role, 'textbox')
  t.el.textContent = 'Written by keyboard.'
  t.p.m.key('Enter', t.host as unknown as Record<string, unknown>, { ...onPart, stopPropagation() {} })
  assert.equal(edits65(t.p.m.writes.at(-1)!).at(-1)!.after, 'Written by keyboard.')
  assert.equal(t.attrs.role, 'button', 'a button again once written')
  // Full screen: a picture, no stops
  t.p.m.click({ act: 'fullscreen' })
  assert.deepEqual([t.attrs.tabindex, t.attrs.role], [undefined, undefined])
})

test('UX review 8: the toast sits above the fold, opaque, never over the Downloads row under the slide', () => {
  assert.match(css, /\.toast\{position:fixed;left:50%;top:calc\(var\(--barh\) \+ 16px\);bottom:auto;z-index:60;[^}]*background:var\(--ink\);color:var\(--paper\)/)
  assert.doesNotMatch(css, /\.toast\{[^}]*bottom:24px/)
})

test('package 65: Write it again asks the Deck agent with a note; the answer lands as a rewrite entry once; a refusal is said in words', async () => {
  const t = await partPage()
  t.clickPart()
  t.p.m.click({ partRw: 's04.b0' })
  let v = boothViewOf(t.h())!
  assert.ok(v[2].includes('<div class="prw" data-part-rw-panel><label for="rwNote">Anything for the Deck agent? <span class="note">optional</span></label><textarea id="rwNote"'))
  assert.ok(v[2].includes('Only this line is written again. It keeps every figure and every source the line has.'))
  assert.equal(/\$/.test(v[2]), false, 'no price on any button')
  t.p.m.input({ id: 'rwNote', value: 'warmer, fewer words' })
  t.p.m.click({ partRwgo: 's04.b0' })
  const w = t.p.m.writes.at(-1)!
  assert.equal(w.action, 'write a line again: s04.b0')
  const [ask] = (w.obj.review as { rewrites: Record<string, unknown>[] }).rewrites
  assert.deepEqual({ ...ask, id: '', at: '' }, { id: '', part: 's04.b0', before: t.built, refs: ['brief:single_minded_proposition'], slide: "Tuesday's tea, but you tried.", base_sha: '7aeaa66d2ea7', by: 'human:you', at: '', note: 'warmer, fewer words' })
  assert.deepEqual(validateSchema({ rewrites: [ask] }, schema.properties.review as Schema), [], 'the ask is what the document’s schema takes (review.rewrites)')
  assert.notDeepEqual(validateSchema({ rewrites: [{ ...ask, part: 's04.picture' }] }, schema.properties.review as Schema), [], 'a picture is not a line to write again')
  v = boothViewOf(t.h())!
  assert.ok(v[2].includes('<p class="note" role="status" data-part-rw-status="waiting">Writing it again…</p>'))
  // the engine's answer arrives with the document: the line goes into review.edits once, as a rewrite entry, and shows at once
  const data = t.p.m.win.__CLAN__ as { data: Record<string, unknown> }
  data.data = { ...data.data, review: { rewrites: [ask] }, run: { ...(data.data.run as object), human: { rewrites: { [String(ask.id)]: { status: 'done', after: 'Tuesday tea that tastes like you tried.' } } } } }
  t.p.m.fire('clan:dataupdated', {})
  const rec = t.p.m.writes.at(-1)!
  assert.equal(rec.action, 'record line written again')
  assert.deepEqual(plain(edits65(rec).map(e => [e.id, e.op, e.after, e.by])), [[ask.id, 'rewrite', 'Tuesday tea that tastes like you tried.', 'agent:deck']])
  const n = t.p.m.writes.length
  t.p.m.fire('clan:dataupdated', {})
  assert.equal(t.p.m.writes.length, n, 'recorded once')
  v = boothViewOf(t.h())!
  assert.ok(v[2].includes('<p class="ptext" data-part-text>Tuesday tea that tastes like you tried.</p>') && v[2].includes('<span class="pill plain">Written again</span>'))
  assert.equal(t.el.textContent, 'Tuesday tea that tastes like you tried.', 'the slide shows it at once')
  // a refusal says why, in words
  data.data = { ...data.data, run: { ...(data.data.run as object), human: { rewrites: { [String(ask.id)]: { status: 'refused', message: 'the new words dropped 23, so the line stays as it is' } } } } }
  t.p.m.fire('clan:dataupdated', {})
  assert.ok(boothViewOf(t.h())![2].includes('data-part-rw-status="refused">Not written again: the new words dropped 23, so the line stays as it is.</p>'))
})

test('UX review 1-2: after Undo the line reads as built (no chips, no rewrite line, Back as built); Undo sits on the status line; History opens', async () => {
  const t = await partPage()
  t.clickPart()
  let v = boothViewOf(t.h())!
  assert.ok(v[2].includes('<details class="bfold" data-part-history><summary>History</summary>'), 'nothing done yet: History is a shut fold')
  assert.equal(v[2].includes('data-part-status'), false, 'no status line before any change')
  // the Deck agent writes the line again: the status line says so with Undo right there; History is open
  t.p.m.click({ partRw: 's04.b0' })
  t.p.m.click({ partRwgo: 's04.b0' })
  const ask = (t.p.m.writes.at(-1)!.obj.review as { rewrites: Record<string, unknown>[] }).rewrites[0]
  const data = t.p.m.win.__CLAN__ as { data: Record<string, unknown> }
  data.data = { ...data.data, review: { rewrites: [ask] }, run: { ...(data.data.run as object), human: { rewrites: { [String(ask.id)]: { status: 'done', after: 'Tuesday tea that tastes like you tried.' } } } } }
  t.p.m.fire('clan:dataupdated', {})
  t.p.m.fire('clan:dataupdated', {})   // the recorded entry shows on the next drawing, as it does for the person
  v = boothViewOf(t.h())!
  assert.ok(v[2].includes('<div class="u-row"><span class="pill plain">Not in the files yet</span><span class="pill plain">Written again</span></div>'), v[2])
  assert.ok(v[2].includes('<div class="pstat" role="status" data-part-status="rewrite"><span class="note">Written again by the Deck agent.</span><button type="button" class="btn sm" data-part-undo="s04.b0">Undo</button></div>'), v[2])
  assert.ok(v[2].includes('<details class="bfold" data-part-history open><summary>History<small>1</small></summary>'), 'History opens once it holds an entry')
  assert.match(t.h(), /data-changed-since-built/, 'the slide and its thumbnail say it is not in the files yet')
  // Undo, from the status line: the line is back to its built words, and everything says so
  t.p.m.click({ partUndo: 's04.b0' })
  assert.equal(edits65(t.p.m.writes.at(-1)!).at(-1)!.op, 'undo')
  assert.equal(t.p.m.toastEl.textContent, 'Back as built.')
  v = boothViewOf(t.h())!
  assert.ok(v[2].includes(`<p class="ptext" data-part-text>${t.built.replace(/'/g, '&#39;')}</p>`))
  assert.equal(/Not in the files yet|Your words|pill plain">Written again|Written again by the Deck agent/.test(v[2]), false, 'no stale chip and no stale rewrite line')
  assert.ok(v[2].includes('<div class="pstat" role="status" data-part-status="undo"><span class="note">Back as built.</span><button type="button" class="btn sm" data-part-undo="s04.b0">Redo</button></div>'), 'after an undo: Back as built, and the undo itself can be taken back (Redo)')
  assert.equal(/data-changed-since-built/.test(t.h()), false, 'neither the slide nor its thumbnail keeps the chip')
  // every toast said from here (the build the rewrite asked for answers on its own time: this host has no deck builder)
  const said: string[] = []
  Object.defineProperty(t.p.m.toastEl, 'textContent', { configurable: true, get() { return said.at(-1) ?? '' }, set(v: string) { said.push(v) } })
  // two edits, one undone: the line still says the person's first words, so it is still not in the files
  t.p.m.click({ partEdit: 's04.b0' }); t.el.textContent = 'First words.'; t.p.m.click({ partDone: '1' })
  t.p.m.click({ partEdit: 's04.b0' }); t.el.textContent = 'Second words.'; t.p.m.click({ partDone: '1' })
  v = boothViewOf(t.h())!
  assert.ok(v[2].includes('<span class="note">Saved. The slide shows your words.</span><button type="button" class="btn sm" data-part-undo="s04.b0">Undo</button>'))
  assert.match(boothCol(t.h()), /<\/section><div class="bupd-foot" data-update-files-foot="ready"><span class="note">(?:1 change|\d+ changes) not in the downloads yet<\/span><span aria-hidden="true">·<\/span><button type="button" class="btn sm go" data-update-files-go="1"[^>]*>Update the files<\/button><\/div>/, 'item 4: the part view’s foot carries Update the files')
  for (let i = 0; i < 6; i++) await Promise.resolve()   // 'Saved' only once the host has saved it
  assert.ok(said.includes('Saved. The slide shows your words now.'), 'no trip back to the whole deck')
  t.p.m.click({ partUndo: 's04.b0' })
  v = boothViewOf(t.h())!
  assert.ok(v[2].includes('<p class="ptext" data-part-text>First words.</p>') && v[2].includes('<span class="pill plain">Not in the files yet</span><span class="pill plain">Your words</span>'))
  assert.ok(v[2].includes('<span class="note">Undone. It says what it said before.</span>'))
  // Redo puts the second words back
  t.p.m.click({ partUndo: 's04.b0' })
  assert.equal(t.p.m.toastEl.textContent, 'Redone. The change is back on the slide.')
  assert.ok(boothViewOf(t.h())![2].includes('<p class="ptext" data-part-text>Second words.</p>'))
})

test('UX review 1: a part reads changed from its words against the built words, not from an entry existing', () => {
  const f = fixture('done') as Fx
  const built = (f.deck.slides.s04 as { blocks: { text: string }[] }).blocks[0].text
  const e1 = DB65.editPatch(f, 's04.b0', 'words', { before: built, after: 'New words.' }, 'human:ana', 't1', 'ed_1')
  const f1 = { ...f, review: e1.review }
  const u = DB65.undoPatch(f1, 's04.b0', built, 'human:ana', 't2', 'ed_2')
  const f2 = { ...f, review: u.review }
  assert.deepEqual(plain(DB65.editedSlides(f1)), { s04: true })
  assert.deepEqual(plain(DB65.editedSlides(f2)), {}, 'an undo back to the built words is as built')
  const m = DB65.model(f2, DB65.parseRef('part:s04.b0'))!
  assert.deepEqual(plain([m.changed, m.unbuilt, m.lastDid, m.history[0].redo]), [false, false, 'undo', true])
  // the files took the edit in (a build since): the same entry no longer differs from the built deck
  const rebuilt = JSON.parse(JSON.stringify(f1)) as Fx
  rebuilt.deck.slides.s04.blocks[0].text = 'New words.'
  assert.deepEqual(plain(DB65.editedSlides(rebuilt)), {}, 'built: nothing waits for the files')
  assert.equal(DB65.model(rebuilt, DB65.parseRef('part:s04.b0'))!.unbuilt, false)
})

// ── deck-simple-page (Sai, 2026-12-08): the simple ask, the one-stage build screen, and builds that never hang ──────────────────
const SRC_BRIEF = { title: 'Marl brief', objectives: 'Win the barista', insight: 'Owners reorder by habit', single_minded_proposition: 'Your jug, your oat',
  competitor_context: 'Two oat brands own the slot', budget_and_scope: 'EUR 120k', mandatories: ['Logo'] }
const SRC_TERR = { title: 'Marl · Territories', crew: [], territories: [{ id: 't_a', name: 'The House Oat' }, { id: 't_b', name: 'The Trial Shift' }],
  greenlit: [{ territory_id: 't_a', by: 'Sai' }, { territory_id: 't_b', by: 'Sai' }] }
const SRC_BRAND = { name: 'Marl Original', kit: { version: 2 }, visual: { colours: [{ hex: '#112233' }] } }
const srcData = (inputs: Fx = {}) => ({ inputs: { prompt: { client: 'Marl and Maker', project: 'Barista Launch', text: 'A pitch deck for Marl and Maker.' }, ...inputs },
  upstream: { 'doc-brief': SRC_BRIEF, 'doc-terr': SRC_TERR, 'doc-brand': SRC_BRAND }, projection: { findings: { f1: { status: 'verified' }, f2: { status: 'verified' } } } })
const chipKeys = (h: string) => [...h.matchAll(/data-src-toggle="([^"]+)"/g)].map(m => m[1])

test('deck-simple-page: the Using chips: the brief, the research, each greenlit route, the Brand Clan and Production (none yet)', () => {
  const brand = L.brandLook(srcData(), []).held
  const chips = L.sourceChips(srcData(), brand) as Fx[]
  assert.deepEqual(plain(chips.map(c => [c.key, c.ids, c.on])), [['brief', ['doc-brief'], true], ['research', ['research'], true],
    ['route:doc-terr#t_a', ['doc-terr#t_a'], true], ['route:doc-terr#t_b', ['doc-terr#t_b'], true], ['brand', ['doc-brand'], true], ['production', [], false]])
  assert.ok(chips[5].none)
  const h = mount(srcData()).app.innerHTML
  assert.deepEqual(chipKeys(h), ['brief', 'research', 'route:doc-terr#t_a', 'route:doc-terr#t_b', 'brand', 'production'])
  assert.ok(h.includes('The House Oat <span class="usub">greenlit route</span>') && h.includes('Brand Clan <span class="usub">Marl Original · v2</span>'))
  assert.ok(h.includes('For Marl and Maker · Barista Launch. Nothing you ticked is written again unless you choose to under Change.'))
})

test('deck-simple-page: unticking a chip writes inputs.exclude_upstream, ticking it again takes it out; Start then reads without it', () => {
  const m = mount(srcData())
  m.click({ srcToggle: 'brief' })
  m.click({ srcToggle: 'route:doc-terr#t_b' })
  m.click({ srcToggle: 'research' })
  assert.deepEqual(plain(m.writes.map(w => w.obj)), [{ inputs: { exclude_upstream: ['doc-brief'] } }, { inputs: { exclude_upstream: ['doc-terr#t_b'] } }, { inputs: { exclude_upstream: ['research'] } }],
    'each from the document as it was (the stub host does not write back)')
  assert.deepEqual(plain(m.writes.map(w => w.action)), ['leave out Brief', 'leave out The Trial Shift', 'leave out Research'])
  const off = mount(srcData({ exclude_upstream: ['doc-brief', 'doc-terr#t_b'] }))
  const h = off.app.innerHTML
  assert.match(h, /class="uchip off" role="checkbox" aria-checked="false" data-src-toggle="brief"/)
  assert.ok(h.includes('2 sources left out: the deck writes those parts from what remains.'))
  off.click({ srcToggle: 'brief' })
  assert.deepEqual(plain(off.writes[0].obj), { inputs: { exclude_upstream: ['doc-terr#t_b'] } })
  off.click({ srcToggle: 'production' })
  assert.equal(off.writes.length, 1, 'Production with none brought in cannot be ticked')
  // what Start reads skips them: no brief, one route
  const k = L.withoutExcluded(srcData({ exclude_upstream: ['doc-brief', 'doc-terr#t_b', 'research'] })) as Fx
  assert.deepEqual(Object.keys(k.upstream).sort(), ['doc-brand', 'doc-terr'])
  assert.deepEqual(plain(L.liveRoutes(k.upstream['doc-terr']).map((r: Fx) => r.id)), ['t_a'])
  assert.equal(k.projection, null)
  assert.equal(L.upstreamSummary(k).brief, null)
  const all = L.withoutExcluded(srcData({ exclude_upstream: ['doc-terr#t_a', 'doc-terr#t_b'] })) as Fx
  assert.equal('doc-terr' in all.upstream, false, 'no route left: the Territories document is left out whole')
  const same = srcData()
  assert.equal(L.withoutExcluded(same), same, 'nothing unticked: the document as it is')
})

test('deck-simple-page: Change holds Reuse or Write fresh per part; a part no source has is written; the estimate follows, labelled an estimate', () => {
  const v = L.partsView(srcData()) as Fx[]
  assert.deepEqual(plain(v.map(p => [p.k, p.has, p.fresh])), [['story', true, false], ['idea', true, false], ['exec', true, false], ['plan', true, false], ['case', true, false]])
  assert.equal(v[1].from, 'The House Oat (greenlit route)')
  assert.equal(v[4].from, 'the brief and the research')
  const bare = L.partsView({ inputs: { prompt: { text: 'x' } } }) as Fx[]
  assert.ok(bare.every(p => !p.has && p.fresh), 'nothing brought in: every part is written')
  const m = mount(srcData())
  m.click({ fresh: 'plan', freshTo: '1' })
  assert.deepEqual(plain(m.writes[0]), { obj: { inputs: { fresh_parts: ['plan'] } }, action: 'write fresh: plan' })
  const f = mount(srcData({ fresh_parts: ['plan', 'story'] }))
  const h = f.app.innerHTML
  assert.ok(h.includes('data-fresh="plan" data-fresh-to="1" aria-pressed="true">Write fresh <small>~$0.58 · ~67 s</small>'))
  f.click({ fresh: 'story', freshTo: '0' })
  assert.deepEqual(plain(f.writes[0].obj), { inputs: { fresh_parts: ['plan'] } })
  assert.deepEqual(plain(L.freshPatch({}, 'all', true)), { inputs: { fresh_parts: ['story', 'idea', 'exec', 'plan', 'case'] } })
  // the estimate: the fixed part plus each part written fresh plus each source left out; one UAT run's figures, never a measurement
  assert.equal(L.estimateOf(srcData(), []).line, 'About 1.6 min · 1 sign-off')
  assert.equal(L.estimateOf(srcData({ fresh_parts: ['plan', 'story'] }), []).line, 'About 4.5 min · 1 sign-off')
  assert.equal(L.estimateOf(bare.length ? { inputs: {} } : {}, [{ on: false }]).usd, 3.75)
  assert.match(h, /data-estimate>About 4\.5 min · 1 sign-off <span class="pill plain">estimate<\/span>/)
  // UAT 2026-12-10: '$3.60 · 7.7 min' for every type; now no price, and the time counts only the parts the type's profile writes
  const typed = (id: string) => L.estimateOf({ inputs: { prompt: { text: 'x' }, deck_type: { id, by: 'person', at: 't' } } }, []).line
  assert.equal(typed('agency_pitch'), 'About 7.7 min · 1 sign-off')
  assert.equal(typed('credentials'), 'About 3.4 min · 1 sign-off', 'a credentials deck writes its storyline only')
  assert.equal(typed('investor_seed'), 'About 3.4 min · 1 sign-off')
  assert.ok(!/\$/.test(typed('tender_response')))
  const none = mount({ inputs: { prompt: { text: 'x' } } }).app.innerHTML
  assert.ok(none.includes('data-fresh="story" data-fresh-to="0" aria-pressed="false" disabled>Reuse</button>'), 'no source: Reuse is off')
})

test('deck-simple-page: Build is one stage: pills, the circle in the middle, reused left, writing right, the agent, step, time and cost under it, the bar with the parts count', () => {
  const f = fixture('copy')
  const d: Fx = { ...f, ...srcData(), run: { ...f.run, cost_usd: 0.31 } }
  const h = mount(d).app.innerHTML
  assert.ok(h.includes('<div class="ahead-wrap" data-at="build">') && h.includes('<main class="build stage-only"><section><div class="dkpwrap"><div class="dkptop">'))
  const st = stageOf(h)
  assert.ok(st.indexOf('<div class="wsec-h">Reused from your sources</div>') < st.indexOf('data-orb') && st.indexOf('data-orb') < st.indexOf('<div class="wsec-h">Writing'))
  assert.ok(st.includes('<div class="wlab"><span>Storyline · Plan and measurement</span></div><div class="wsnip">From the brief</div>'), 'one box a source')
  assert.ok(st.includes('<div class="wlab"><span>The idea · Executions</span></div><div class="wsnip">From The House Oat (greenlit route)</div>'))
  assert.ok(st.includes('<div class="wlab"><span>Look, logo, pictures</span></div><div class="wsnip">Marl Original · v2</div>'))
  const ds = L.deckStatus(d.run)
  assert.match(st, new RegExp(`<div class="dkcap" data-run-caption><div class="dkag">${L.AGENTS.copy.name}</div><h1 class="sm u-mb">[^<]+</h1><p class="note">[^<]*</p><p class="note" data-run-meta>Step ${ds.step} of ${ds.of} · \\$0\\.31 so far</p>`))
  assert.match(h, /<div class="runbar"><button type="button" class="side-link flow-go" data-go="start">← Back to the ask<\/button><span class="sp"><\/span><span class="note" data-parts-line>Parts: 5 reused · 0 written<\/span><\/div>/)
  assert.equal(h.includes('<aside'), false, 'no side panels')
  assert.equal(L.timeSoFar('2026-12-08T10:00:00Z', Date.parse('2026-12-08T10:01:05Z')), '1:05 so far')
  assert.equal(L.timeSoFar('junk'), '')
})

const env = (task: string, job: Fx, extra: Fx = {}) => ({ ok: true, status: 200, data: { api: 'napkin.middleware/1', task, job, change: null, ...extra } })
const syncReply = (state: string, extra: Fx = {}) => env('sync_deck', { id: 'job_s', state: 'done' }, { result: { summary: 's', engine: { state, mode: 'replay', notices: [] } }, ...extra })
const buildingDoc = () => ({ ...fixture('copy') })

test('deck-simple-page: a page that loads on a building document and follows no job shows Checking where the deck is, then reads the engine (sync_deck), never build_deck', async () => {
  const p = proxy(syncReply('gate'))
  const m = mount(buildingDoc(), middleware(true), {}, { apiProxy: p.apiProxy, timers: true })
  await settle()
  assert.ok(m.app.innerHTML.includes('<h1 class="sm u-mb">Checking where the deck is</h1>'), 'nothing claims it builds before the engine is read')
  assert.deepEqual(p.calls, [], 'a moment first: a second tab gets its job from the host')
  m.timers.filter(t => t.ms === 1200).forEach(t => t.fn())
  await settle()
  assert.deepEqual(p.calls, [{ kind: 'middleware', task: 'sync_deck', input: {} }])
  assert.equal(m.app.innerHTML.includes('Checking where the deck is'), false, 'the answer drawn')
  // the host had a job for this document after all: it is followed, and no sync is made
  const q = proxy(reply('running'))
  const s2 = mount(buildingDoc(), middleware(true), {}, { apiProxy: q.apiProxy, timers: true })
  await settle()
  s2.fire('message', { data: { type: 'clan:jobs', jobs: ['job_7'] }, source: undefined })
  await settle()
  s2.timers.filter(t => t.ms === 1200).forEach(t => t.fn())
  await settle()
  assert.deepEqual(q.calls.map(c => c.task), ['job_status'])
})

test('deck-simple-page: job_status answering unknown_job (the middleware restarted) reads the engine once with sync_deck; a sync that finds a running build follows it', async () => {
  const lost = { ok: false, status: 404, error: { type: 'unknown_job', message: 'no such job for this document' } }
  const running = env('build_deck', { id: 'job_9', state: 'running', started_at: '2026-12-08T10:00:00Z' })
  const p = proxy(reply('queued'), lost, running, reply('running'))
  const m = mount({ inputs: { prompt: { client: 'C', project: 'P', text: 'A deck.' } } }, middleware(true), { ptext: { value: 'A deck.' } }, { apiProxy: p.apiProxy, timers: true })
  await settle()
  m.click({}, 'build'); await settle()
  m.timers.splice(0).forEach(t => t.fn()); await settle()   // the poll: unknown_job
  assert.deepEqual(p.calls.map(c => c.task), ['build_deck', 'job_status', 'sync_deck'], 'lost: the engine is read, nothing is built')
  m.timers.splice(0).forEach(t => t.fn()); await settle()
  assert.deepEqual(p.calls.at(-1), { kind: 'middleware', task: 'job_status', input: { job_id: 'job_9' } }, 'the running build the sync named is followed')
  assert.equal(/This page lost/.test(m.toastEl.textContent) && /Press/.test(m.toastEl.textContent), false)
})

test('deck-simple-page: Check on the build reads the engine (sync_deck) and never starts a build', async () => {
  const p = proxy(syncReply('building'))
  const m = mount(buildingDoc(), middleware(true), {}, { apiProxy: p.apiProxy, timers: true })
  await settle()
  m.timers.filter(t => t.ms === 1200).forEach(t => t.fn()); await settle()   // the read on load: still building, no job here
  assert.ok(m.app.innerHTML.includes('data-build-attach="1">Check on the build</button>'))
  m.click({ buildAttach: '1' }); await settle()
  assert.deepEqual(p.calls.map(c => c.task), ['sync_deck', 'sync_deck'])
  assert.equal(p.calls.some(c => c.task === 'build_deck'), false)
})

test('deck-simple-page: the watchdog: no run change for 4 minutes reads the engine; for 10 it says Taking longer than usual, with Check now and Stop', async () => {
  assert.deepEqual([L.watchState(0), L.watchState(L.WATCH_SYNC_MS), L.watchState(L.WATCH_SLOW_MS)], ['ok', 'sync', 'slow'])
  const p = proxy(reply('running'), syncReply('building'))
  const m = mount(buildingDoc(), middleware(true), {}, { apiProxy: p.apiProxy, timers: true })
  await settle()
  m.fire('message', { data: { type: 'clan:jobs', jobs: ['job_1'] }, source: undefined }); await settle()   // a followed job, not answering
  const w = m.win.__deckWatch as { tick: () => void; state: { since: number; sig: string | null } }
  w.tick()   // the run seen now
  w.state.since = Date.now() - L.WATCH_SYNC_MS - 1000
  w.tick(); await settle()
  assert.deepEqual(p.calls.map(c => c.task), ['job_status'], 'a job is followed: its own polls say where the deck is')
  const q = proxy(syncReply('building'))
  const n = mount(buildingDoc(), middleware(true), {}, { apiProxy: q.apiProxy, timers: true })
  await settle()
  const v = n.win.__deckWatch as { tick: () => void; state: { since: number } }
  v.tick(); v.state.since = Date.now() - L.WATCH_SYNC_MS - 1000
  v.tick(); await settle()
  assert.deepEqual(q.calls.map(c => c.task), ['sync_deck'], 'no change for 4 minutes: the engine is read')
  v.state.since = Date.now() - L.WATCH_SLOW_MS - 1000
  v.tick(); await settle()
  const h = n.app.innerHTML
  assert.ok(h.includes('<b>Taking longer than usual.</b>') && h.includes('data-build-attach="1">Check now</button>') && h.includes('data-stop-build-go="1">Stop</button>'))
})

test('deck-simple-page: Continue where it stopped asks build_deck; Write the rest fresh writes every part fresh, then builds', async () => {
  const p = proxy(reply('queued'))
  const m = mount(fixture('failed'), middleware(true), {}, { apiProxy: p.apiProxy, timers: true })
  await settle()
  m.click({ continue: '1' }); await settle()
  assert.deepEqual(p.calls, [{ kind: 'middleware', task: 'build_deck', input: {} }])
  assert.equal(m.writes.length, 0)
  const q = proxy(reply('queued'))
  const fx = fixture('failed'), withSeg = { ...fx, run: { ...fx.run, error: { ...(fx.run.error as object), segment: 'abcdef1234' } } }
  const n = mount(withSeg, middleware(true), {}, { apiProxy: q.apiProxy, timers: true })
  await settle()
  n.click({ freshRest: '1' }); await settle()
  assert.deepEqual(plain(n.writes[0]), { obj: { inputs: { fresh_parts: ['story', 'idea', 'exec', 'plan', 'case'], rest_fresh: 'abcdef1234' } }, action: 'write the rest fresh' })
  assert.deepEqual(q.calls.map(c => c.task), ['build_deck'])
})

test('deck-simple-page: the Check panel left Start: what the deck could not fill is asked under Build, folded, and never holds the build', () => {
  const f = fixture('storyline')
  const withGaps: Fx = { ...f, intake: intakeData.intake }
  assert.equal(mount({ ...withGaps, run: { state: 'draft', stages: [], gate: null } }).app.innerHTML.includes('id="check"'), false, 'not on Start')
  const h = mount(withGaps).app.innerHTML
  assert.match(h, /<details class="chk u-mt" data-check-fold><summary>Check: what the deck could not fill from what you gave<\/summary><section class="card sec" id="check">/)
})

test('deck-simple-page: a run the deck builder lost (no_run) offers Continue and does not claim what was kept; a host transport error is said in plain words', async () => {
  const f = fixture('failed')
  f.run.error = { stage: 'idea', message: "The deck builder no longer holds this deck's run. Press Continue where it stopped: Build deck picks it up again.", retryable: true, kind: 'no_run' }
  const h = mount(f).app.innerHTML
  assert.ok(h.includes('data-run-meta>Continue builds it again from your ask.</p>') && h.includes('data-continue="1">Continue where it stopped</button>'))
  assert.equal(h.includes('Everything finished is kept'), false)
  const p = proxy(reply('queued'), { ok: false, status: 502, error: 'could not reach http://127.0.0.1:8795/v1/tasks: error sending request for url (http://127.0.0.1:8795/v1/tasks)' })
  const m = mount({ inputs: { prompt: { client: 'C', project: 'P', text: 'A deck.' } } }, middleware(true), { ptext: { value: 'A deck.' } }, { apiProxy: p.apiProxy, timers: true })
  await settle()
  m.click({}, 'build'); await settle()
  m.timers.splice(0).forEach(t => t.fn()); await settle()
  assert.equal(m.toastEl.textContent, 'The deck builder could not be reached just now. This page tries again by itself.')
})

// ── deck-lineup-ui (step 3 of the deck-type-flows design, owner 2026-12-10): the line-up at the storyline sign-off, More slides you can add,
// Move out and Add a slide ──
const LV = { type: 'creative_work', label: 'Creative work session', core: [],
  lineup: [{ type: 'title', label: 'Cover' }, { type: 'insight', label: 'The insight' }, { type: 'proposition', label: 'The proposition' }, { type: 'territory', label: 'A route' }, { type: 'territory', label: 'A route' }],
  alternatives: [{ type: 'audience', label: 'The audience' }, { type: 'idea', label: 'The idea' }], more: [{ type: 'risks', label: 'Risks' }, { type: 'timeline', label: 'Timeline' }] }
const ANN = 'human:ann'

test('lineupOf: the type\'s line-up ticked, its alternatives not; the person\'s choice for this type wins; the cover always stays', () => {
  const lu = L.lineupOf({ run: { lineup: LV } })!
  assert.deepEqual(plain(lu.items.map(x => [x.key, x.type, x.on, x.fixed, x.alt])), [
    ['l0', 'title', true, true, false], ['l1', 'insight', true, false, false], ['l2', 'proposition', true, false, false], ['l3', 'territory', true, false, false],
    ['l4', 'territory', true, false, false], ['a0', 'audience', false, false, true], ['a1', 'idea', false, false, true]])
  assert.deepEqual(plain([lu.count, lu.changed]), [5, false])
  const mine = L.lineupOf({ run: { lineup: LV, lineup_choice: { type: 'creative_work', lineup: ['title', 'insight', 'territory', 'territory', 'audience'], by: ANN, at: 't' } } })!
  assert.deepEqual(plain(mine.items.filter(x => x.on).map(x => x.key)), ['l0', 'l1', 'l3', 'l4', 'a0'])
  assert.equal(mine.changed, true)
  const other = L.lineupOf({ run: { lineup: LV, lineup_choice: { type: 'credentials', lineup: ['title'], by: ANN, at: 't' } } })!
  assert.equal(other.changed, false, 'a choice made for another deck type is not this one')
  assert.equal(L.lineupOf({ run: { lineup: { ...LV, core: ['insight'] } } })!.items[1].fixed, true)
  assert.equal(L.lineupOf({ run: {} }), null)
  assert.equal(L.lineupOf({ run: { lineup: { lineup: [] } } }), null)
})

test('lineupPatch: untick or tick saves the person\'s line-up with who and when; back to the type\'s own clears it; the cover never goes', () => {
  const d = { run: { lineup: LV } }
  assert.deepEqual(plain(L.lineupPatch(d, 'l2', false, ANN, 't')), { run: { lineup_choice: { type: 'creative_work', lineup: ['title', 'insight', 'territory', 'territory'], by: ANN, at: 't' } } })
  assert.deepEqual(plain(L.lineupPatch(d, 'a0', true, ANN, 't')!.run.lineup_choice!.lineup), ['title', 'insight', 'proposition', 'territory', 'territory', 'audience'])
  const mine = { run: { lineup: LV, lineup_choice: { type: 'creative_work', lineup: ['title', 'insight', 'territory', 'territory'], by: ANN, at: 't' } } }
  assert.deepEqual(plain(L.lineupPatch(mine, 'l2', true, ANN, 't2')), { run: { lineup_choice: null } })
  assert.equal(L.lineupPatch(d, 'l0', false, ANN, 't'), null, 'the cover always stays')
  assert.equal(L.lineupPatch(d, 'l1', true, ANN, 't'), null, 'already ticked')
  assert.equal(L.lineupPatch(d, 'l2', false, 'You', 't'), null, 'a person: human:<id>')
  assert.equal(L.lineupPatch({ run: { lineup: { ...LV, lineup: LV.lineup.slice(0, 2), alternatives: [] } } }, 'l1', false, ANN, 't'), null, 'never fewer than two slides')
})

test('storyline sign-off: the line-up is shown under the beats; a tick saves run.lineup_choice at once', async () => {
  const m = mount(buildData({ ...storyRun(), lineup: LV }), undefined, {}, { me: { actor: 'human:ann', id: 'ann', name: 'Ann' } })
  const h = m.app.innerHTML
  assert.ok(h.includes('<div class="u-strong">Slides in the deck · 5</div>'), h)
  assert.ok(h.includes('<button type="button" class="beat lu" data-lineup="l0" aria-pressed="true" disabled title="Always shown in this kind of deck"><span class="box" aria-hidden="true"></span><span class="lu-t">Cover</span><span class="note u-small">Always shown</span></button>'))
  assert.ok(h.includes('data-lineup="a0" aria-pressed="false"><span class="box" aria-hidden="true"></span><span class="lu-t">The audience</span></button>'))
  assert.ok(h.includes('Extra slides you can show'))
  m.click({ lineup: 'l2' })
  await new Promise(r => setTimeout(r, 0))
  const w = m.writes.find(x => x.action === 'leave out The proposition')
  assert.ok(w, 'the untick is the person\'s recorded choice')
  const lc = (w!.obj as { run: { lineup_choice: Record<string, unknown> } }).run.lineup_choice
  assert.deepEqual(plain([lc.type, lc.lineup, lc.by]), ['creative_work', ['title', 'insight', 'territory', 'territory'], 'human:ann'])
  assert.equal(mount(buildData(storyRun())).app.innerHTML.includes('data-lineup'), false, 'no line-up (the agency pitch): nothing new on the sign-off')
})

const moreData = (run: Record<string, unknown> = {}, present: Record<string, unknown> = {}, extraReserve: unknown[] = []) => {
  const d = heldData({ presented: 10, target: 10, limit: 15, movable: { s02: 'rv-insight-0a0b0c0d' }, ...present }, { lineup: LV, ...run })
  d.deck.reserve = [...(d.deck.reserve as unknown[]), ...extraReserve]
  return d
}
const MOVED = { id: 'rv-insight-0a0b0c0d', type: 'insight', title: 'Refill wins by being wanted', held: 'moved_out', why: 'w', refs: [], requirements: [], slide: slideOf('insight', 'drafted') }

test('moreSlides: the slides written and held beside the deck, each with Add; Add a slide lists what the type can write on request', () => {
  const m = L.moreSlides(moreData())!
  assert.deepEqual(plain(m.items.map(x => [x.id, x.state])), [[CASE, 'offer']], 'a slide waiting for the person to fill (to supply) is not here')
  assert.deepEqual(plain(m.add.map(x => [x.type, x.label, x.state])), [['risks', 'Risks', 'offer'], ['timeline', 'Timeline', 'offer']])
  const moved = L.moreSlides(moreData({ move_out: [{ id: MOVED.id, by: ANN, at: 't' }] }, {}, [MOVED]))!
  assert.deepEqual(plain(moved.items[1]), { id: MOVED.id, type: 'insight', title: 'Refill wins by being wanted', state: 'offer', line: 'You moved it out.' })
  const back = L.moreSlides(moreData({}, {}, [MOVED]))!
  assert.equal(back.items[1].state, 'asked', 'Add pressed on a slide moved out: it comes back with the next build')
  const written = moreData({ write_slides: [{ type: 'risks', by: ANN, at: 't' }, { type: 'timeline', by: ANN, at: 't' }] })
  written.deck.meta.lineup = { lineup: [], written: [{ type: 'risks', status: 'done' }, { type: 'timeline', status: 'waits', message: 'Writing a new slide needs a live build.' }] }
  assert.deepEqual(plain(L.moreSlides(written)!.add), [{ type: 'timeline', label: 'Timeline', state: 'waits', line: 'Writing a new slide needs a live build.' }])
  assert.equal(L.moreSlides(runData()), null)
})

test('Add, Move out and Add a slide are the person\'s recorded asks; Move out undoes an Add and Add undoes a Move out', () => {
  const d = moreData()
  assert.deepEqual(plain(L.moreAddPatch(d, CASE, ANN, 't')), { run: { add_slides: [{ id: CASE, by: ANN, at: 't' }] } })
  assert.equal(L.movableId(d, 's02'), 'rv-insight-0a0b0c0d')
  assert.equal(L.movableId(d, 's01'), '', 'the cover is not movable')
  assert.deepEqual(plain(L.moveOutPatch(d, 's02', ANN, 't')), { run: { move_out: [{ id: 'rv-insight-0a0b0c0d', by: ANN, at: 't' }] } })
  assert.equal(L.moveOutPatch(d, 's01', ANN, 't'), null)
  assert.equal(L.moveOutPatch(d, 's02', 'Ann', 't'), null)
  const moving = moreData({ move_out: [{ id: MOVED.id, by: ANN, at: 't' }] }, {}, [MOVED])
  assert.equal(L.moveOutPatch(moving, 's02', ANN, 't2'), null, 'already moved out')
  assert.deepEqual(plain(L.moreAddPatch(moving, MOVED.id, ANN, 't2')), { run: { move_out: [] } })
  const added = moreData({ add_slides: [{ id: 'rv-insight-0a0b0c0d', by: ANN, at: 't' }] })
  assert.deepEqual(plain(L.moveOutPatch(added, 's02', ANN, 't2')), { run: { add_slides: [] } })
  assert.deepEqual(plain(L.writeSlidePatch(d, 'risks', ANN, 't')), { run: { write_slides: [{ type: 'risks', by: ANN, at: 't' }] } })
  assert.equal(L.writeSlidePatch(d, 'insight', ANN, 't'), null, 'only a slide the type offers')
  assert.equal(L.writeSlidePatch(moreData({ write_slides: [{ type: 'risks', by: ANN, at: 't' }] }), 'risks', ANN, 't2'), null, 'asked once')
  const failed = moreData({ write_slides: [{ type: 'risks', by: ANN, at: 't' }] })
  failed.deck.meta.lineup = { lineup: [], written: [{ type: 'risks', status: 'refused', message: 'The Deck agent could not write this slide. Try again later.' }] }
  assert.deepEqual(plain(L.writeSlidePatch(failed, 'risks', ANN, 't2')), { run: { write_slides: [{ type: 'risks', by: ANN, at: 't2' }] } }, 'Try again: a new ask')
})

test('Review: More slides you can add after the deck, Move out on a slide, Add a slide; each press records the ask', async () => {
  const me = { me: { actor: 'human:ann', id: 'ann', name: 'Ann' } }
  const m = mount(moreData(), undefined, {}, me)
  const h = m.app.innerHTML
  assert.ok(h.includes('<div class="eyebrow rail-div" data-more-row>More slides you can add</div><div class="more-card" data-more="' + CASE + '"><span class="t">Case study: Halden Rail</span><button type="button" class="btn sm" data-more-add="' + CASE + '">Add</button></div>'), h)
  assert.ok(h.includes('<div class="eyebrow rail-div" data-add-slide>Add a slide</div><div class="more-card" data-write="risks"><span class="t">Risks</span><button type="button" class="btn sm" data-write-slide="risks">Write this slide</button></div>'))
  m.click({ writeSlide: 'risks' })
  await new Promise(r => setTimeout(r, 0))
  const w = m.writes.find(x => x.action === 'write a new slide')
  assert.ok(w)
  assert.deepEqual(plain((w!.obj as { run: { write_slides: { type: string; by: string }[] } }).run.write_slides.map(q => [q.type, q.by])), [['risks', 'human:ann']])
  m.click({ moreAdd: CASE })
  await new Promise(r => setTimeout(r, 0))
  assert.ok(m.writes.find(x => x.action === 'add slide back'))
  const one = mount(moreData(), undefined, {}, me)
  one.click({ slide: 's02' })
  assert.ok(one.app.innerHTML.includes('data-move-out="s02"'), 'Move out on a slide that can move')
  one.click({ moveOut: 's02' })
  await new Promise(r => setTimeout(r, 0))
  const mo = one.writes.find(x => x.action === 'move slide out')
  assert.ok(mo)
  assert.deepEqual(plain((mo!.obj as { run: { move_out: { id: string }[] } }).run.move_out.map(q => q.id)), ['rv-insight-0a0b0c0d'])
  const cover = mount(moreData())
  cover.click({ slide: 's01' })
  assert.equal(cover.app.innerHTML.includes('data-move-out="s01"'), false, 'the cover always stays')
})

// ── deck-booth-clan (2026-12-10, owner: "make use of the booth like how brief tool uses it"): the engine's newer needs (a must-show slide
// to supply, a fact the Clan does not back held back, a picture held with its reason, words moved to the notes) reach the Booth's
// Needs you by their kind or its family, in plain words; Verify opens the Clan's own check (ClanFields.open(ref, …, review)) in the Booth. ──
const clanNeeds = () => {
  const d = keptData({}, { needs_you: [
    { kind: 'fact_held', text: 'The market grew 23% last year', ref: 'fi_m1', reason_code: 'unbacked' },
    { kind: 'unbacked_claim', text: 'Revenue doubled since launch', refs: ['brief:insight', 'f_r1'] },
    { kind: 'must_show_team', text: 'Add your team: the tender scores this at 30%', slide: 's02' },
    { kind: 'logo_missing', text: 'Add your logo: the brief asks for it on every slide', reason_code: 'no_logo' },
    { kind: 'picture_held', text: 'Insight picture', slide: 's01', reason: 'Blocked by content moderation (ValidationException)' },
    { kind: 'notes_moved', text: 'Two lines moved to the speaker notes to fit', slide: 's03' },
    { kind: 'slide_long', text: 'Slide 3 is too long: say it in fewer words' },
  ] }) as Record<string, unknown> & { deck: Fx }
  d.deck.slides.s03.slots = { picture: { image: { status: 'empty', reason: 'the shot was refused by the picture check' } } }
  return d
}

test('UAT RT3: a tender makes no pictures, so it never shows a Pictures held back fold', () => {
  const d = keptData() as Record<string, unknown> & { deck: Fx & { meta: Record<string, unknown> } }
  d.deck.slides.s01.slots = { picture: { kind: 'image', image: { status: 'empty', reason: 'no picture yet: none was given for this slide' } } }
  assert.ok(L.needsGroups(d)!.groups.some(g => g.key === 'pics_held'), 'a type that makes pictures says so')
  d.deck.meta.built_from = { ...(d.deck.meta.built_from as object || {}), type: 'tender_response' }
  assert.equal(L.makesNoPictures(d), true)
  assert.ok(!L.needsGroups(d)!.groups.some(g => g.key === 'pics_held'), 'a tender: no picture is held back')
  d.deck.meta.built_from = { type: 'agency_pitch' }
  assert.equal(L.makesNoPictures(d), false)
})

test('G4 UAT: pictures held back are one line per slide, slides with the same reason one line, and the fold is never split under More', () => {
  const figs = Array.from({ length: 7 }, (_, i) => ({ kind: 'figure_check', text: `Figure to check: ${i + 2} stores`, slide: 's01' }))
  const d = keptData({}, { needs_you: figs }) as Record<string, unknown> & { deck: Fx }
  const empty = (reason: string) => ({ kind: 'image', image: { status: 'empty', reason } })
  const five = (r: string) => Object.fromEntries(['frame_1', 'frame_2', 'frame_3', 'frame_4', 'picture'].map(k => [k, empty(r)]))
  d.deck.slides.s01.slots = { picture: empty('the shot was refused by the picture check') }
  d.deck.slides.s02.slots = five('no picture yet: the territory run has none for this slide and none was supplied')
  d.deck.slides.s03.slots = five('no picture yet: the territory run has none for this slide and none was supplied')
  const rows = L.picHeld(d) as { item: { text: string; where: string; ref: string; why: string } }[]
  assert.equal(rows.length, 2, 'ten empty places on two slides with one reason are one line; the refused picture its own')
  assert.equal(rows[0].item.where, 'Slide 01')
  assert.match(rows[1].item.text, /^2 slides with no picture: /)
  assert.equal(rows[1].item.where, 'Slides 02, 03')
  assert.equal(rows[1].item.ref, 'slide:s02')
  const t = L.needsTop(d)!
  const keys = (gs: { key: string }[]) => gs.map(g => g.key)
  assert.ok(keys(t.top).includes('pics_held') && !keys(t.rest).includes('pics_held'), 'one Pictures held back fold')
  assert.equal(t.top.find(g => g.key === 'pics_held')!.count, 2, 'one count')
  assert.equal(t.total, 9)
})

test('deck-booth-clan: a new kind reaches its fold by its family, with its reason in plain words and Verify on the fact it names', () => {
  assert.deepEqual(['fact_held', 'unbacked_claim', 'must_show_team', 'logo_missing', 'picture_held', 'image_refused', 'notes_moved', 'slide_long', 'figure_check'].map(k => L.needKind({ kind: k })),
    ['fact_held', 'fact_held', 'supply', 'supply', 'picture_held', 'picture_held', 'moved_to_notes', 'check', 'figure_check'])
  assert.equal(L.needRank({ kind: 'slide_long' }), 6, 'an unknown kind no family takes still ranks last')
  assert.equal(L.needRank({ kind: 'unbacked_claim' }), 1, 'a fact held back ranks with a figure to check')
  const g = L.needsGroups(clanNeeds())!
  const by = Object.fromEntries(g.groups.map(x => [x.key, x.items]))
  assert.deepEqual(plain(by.verify), [
    { text: 'The market grew 23% last year', ref: '', where: '', why: 'your Clan does not back it yet', verify: 'fi_m1' },
    { text: 'Revenue doubled since launch', ref: '', where: '', verify: 'f_r1' }], 'Verify on the first fact or finding it names; a brief ref is not one')
  assert.deepEqual(plain(by.slides.map(x => x.text)), ['Add your team: the tender scores this at 30%', 'Add your logo: the brief asks for it on every slide'])
  assert.deepEqual(plain(by.pics_held), [
    { text: 'Insight picture', ref: 'slide:s01', where: 'Slide 01', why: 'stopped by the picture service’s content check' },
    { text: 'next_step title: no picture', ref: 'slide:s03', where: 'Slide 03', why: 'the shot was refused by the picture check' }],
    'a held picture the engine lists, and one its slot holds back with a reason, each once, in plain words (no exception names)')
  assert.deepEqual(plain(by.notes.map(x => x.text)), ['Two lines moved to the speaker notes to fit'])
  assert.deepEqual(plain(by.checks.map(x => x.text)), ['Slide 3 is too long: say it in fewer words'])
  for (const x of g.groups) assert.ok(x.say.length > 20 && !/_/.test(x.say + x.label), x.key)
  assert.deepEqual(plain(L.picHeld({})), [])
  assert.equal(L.needFact({ ref: 'fi_x"><script>' }), '', 'an unsafe ref gets no Verify')
})

test('deck-booth-clan: Needs you shows each reason and Verify; Verify opens the Clan’s check in the Booth, as Brief’s Verify or reject does', () => {
  const m = mount(clanNeeds())
  const b = boothBody(m.app.innerHTML)
  assert.ok(b.includes('data-need-group="verify"') && b.includes('<b>Facts held back to verify</b>'), b.slice(0, 400))
  assert.ok(b.includes('<p class="note u-small" data-need-why>Your Clan does not back it yet.</p><button type="button" class="btn sm" data-clan-verify="fi_m1">Verify</button>'))
  assert.ok(b.includes('<p class="note u-small" data-need-why>Stopped by the picture service’s content check.</p>'))
  const F = { opened: [] as unknown[][], host: null as null | ((ref: string | null, kind?: string) => unknown),
    kindOf: (r: string) => (/^fi_/.test(r) ? 'finding' : /^f_/.test(r) ? 'pin' : null),
    open(...a: unknown[]) { F.opened.push(a) }, closePanel() {}, setPanelHost(fn: (ref: string | null) => unknown) { F.host = fn } }
  m.win.ClanFields = F
  const provEl = { getAttribute: (k: string) => (k === 'data-prov-root' ? /data-prov-root="([^"]*)"/.exec(m.app.innerHTML)?.[1] ?? null : null) }
  const byId = m.doc.getElementById as (id: string) => unknown
  m.doc.getElementById = (id: string) => (id === 'bProv' ? (m.app.innerHTML.includes('<div id="bProv"') ? provEl : null) : byId(id))
  m.click({ clanVerify: 'fi_m1' })
  assert.deepEqual(F.opened, [['fi_m1', false, '', true]], 'the finding’s review step: the point and “Is this right?” alone (/verify, /verdict through the host)')
  const v = boothViewOf(m.app.innerHTML)!
  assert.equal(v[1], 'deck')
  assert.ok(v[2].startsWith('<div id="bProv" class="bprov" data-prov-host="fi_m1" data-prov-root="Deck"></div>'), v[2].slice(0, 200))
  assert.equal(typeof F.host, 'function', 'the page is the Clan fields’ panel host')
  assert.equal((F.host!('fi_m1', 'finding') as { el: unknown }).el, provEl)
  F.host!(null)
  assert.ok(boothBody(m.app.innerHTML).includes('data-need-group="verify"'), 'recorded or closed: back to Needs you')
})

test('the deck document is named from its client and project, never over a title a person chose (UAT 2026-12-10)', () => {
  assert.equal(L.deckTitleOf({ client: 'Lumen Water', project: 'Summer water saving' }), 'Lumen Water \u00b7 Summer water saving')
  assert.equal(L.deckTitleOf({ client: 'Lumen Water', project: 'Lumen Water summer push' }), 'Lumen Water summer push', 'the client said once')
  assert.equal(L.deckTitleOf({ client: '[Client]', project: '' }), '', 'never a placeholder')
  assert.equal(L.deckTitleOf({}), '')
  assert.ok(L.deckTitleOf({ client: 'C', project: 'word '.repeat(40) }).length <= 81)
  assert.equal(L.retitle('', 'A \u00b7 B', ''), true)
  assert.equal(L.retitle('Untitled document', 'A \u00b7 B', ''), true)
  assert.equal(L.retitle('Deck Maker', 'A \u00b7 B', ''), true)
  assert.equal(L.retitle('A \u00b7 Old', 'A \u00b7 B', 'A \u00b7 Old'), true, 'the page renames what it named')
  assert.equal(L.retitle('My own name', 'A \u00b7 B', ''), false, 'a rename stays')
  assert.equal(L.retitle('A \u00b7 B', 'A \u00b7 B', ''), false)
  assert.equal(L.retitle('', '', ''), false)
  assert.match(html, /nameDocument\(s\)/, 'render names the document')
})

test('UAT G2: Write the rest fresh sends the stopped build back (inputs.rest_fresh) so its stages are written again', async () => {
  const f = fixture('failed')
  f.run.error = { ...f.run.error, kind: 'stopped', segment: '0123abcd4567ef89' }
  const q = proxy(reply('queued'))
  const n = mount(f, middleware(true), {}, { apiProxy: q.apiProxy, timers: true })
  await settle()
  n.click({ freshRest: '1' }); await settle()
  assert.deepEqual(plain(n.writes[0].obj), { inputs: { fresh_parts: ['story', 'idea', 'exec', 'plan', 'case'], rest_fresh: '0123abcd4567ef89' } })
  assert.deepEqual(q.calls.map(c => c.task), ['build_deck'])
})

test('UAT final 2: a reload on a build whose write the host refused shows it failed, with Continue, not Building for ever', async () => {
  const refused = syncReply('done', { change: { applied: false, reason: 'the schema rejects the result' } })
  const p = proxy(refused)
  const m = mount(buildingDoc(), middleware(true), {}, { apiProxy: p.apiProxy, timers: true })
  await settle()
  m.timers.filter(t => t.ms === 1200).forEach(t => t.fn()); await settle()
  const h = m.app.innerHTML
  assert.ok(h.includes('did not take what it wrote'), 'the reason is said')
  assert.ok(h.includes('data-continue="1">Continue where it stopped</button>'), 'and a way on')
  assert.equal(h.includes('data-build-attach="1">Check on the build</button>'), false, 'no longer Building')
  assert.deepEqual(p.calls.map(c => c.task), ['sync_deck'], 'nothing more is asked by itself')
})

test('UAT G2: a hidden toast leaves the page text and the accessibility tree (Stopping no longer read after the stop)', () => {
  assert.match(html, /\.toast\{[^}]*opacity:0;visibility:hidden;/)
  assert.match(html, /\.toast\.on\{opacity:1;visibility:visible;/)
})

test('UAT G1: a build the host refuses for the usage limit says so in plain words and stops; nothing retries by itself', async () => {
  const quota = { ok: false, error: 'agent quota reached for this session (400/400)' }
  const p = proxy(quota)
  const m = mount({ inputs: { prompt: { client: 'C', project: 'P', text: 'A deck.' } } }, middleware(true), { ptext: { value: 'A deck.' } }, { apiProxy: p.apiProxy, timers: true })
  await settle()
  m.click({}, 'build'); await settle()
  const words = 'The team’s usage limit for this session is reached; try again later or ask an admin.'
  assert.equal(m.toastEl.textContent, words)
  const h = m.app.innerHTML
  assert.ok(h.includes('<p class="note" data-build-refused>' + words + '</p>') && h.includes('data-continue="1">Try again</button>'))
  assert.equal(h.includes('Not connected to this document yet'), false)
  const before = p.calls.length
  m.timers.splice(0).forEach(t => t.fn()); await settle()
  assert.equal(p.calls.length, before, 'no call is made by itself')
  // a check on a building document refused the same way: said once, never asked again by itself
  const q = proxy(quota)
  const n = mount(buildingDoc(), middleware(true), {}, { apiProxy: q.apiProxy, timers: true })
  await settle()
  n.timers.splice(0).filter(t => t.ms === 1200).forEach(t => t.fn()); await settle()   // the read on load, once
  assert.equal(n.toastEl.textContent, words)
  n.timers.splice(0).filter(t => t.ms !== 1200).forEach(t => t.fn()); await settle()
  assert.deepEqual(q.calls.map(c => c.task), ['sync_deck'])
  assert.ok(n.app.innerHTML.includes(words))
})

test('UAT 2026-12-10: the working notes, the Booth and the bar say one needs-you count; a slide\'s held picture is one line', () => {
  const data = keptData()
  const n = L.needsYou(data).total
  const notes = L.workingNotes(data).split('\n')
  assert.ok(notes.includes(`## What needs you (${n})`), 'the notes say the Booth\'s count')
  const t = L.needsTop(data, 1000)!
  const booth = plain(t.top.concat(t.rest).flatMap(g => g.items.map(x => "- " + x.text)))
  const at = notes.indexOf(`## What needs you (${n})`)
  assert.deepEqual(notes.slice(at + 2, at + 2 + booth.length), booth, 'the Booth\'s lines, in its order')
  // the engine's own file keeps its other sections; its needs-you section is the Booth's
  const engine = ['# Working notes: x', '', '## What needs you (10)', '', '- an engine line', '', '## Requirements no presented slide answers (1)', '', '- R1'].join('\n')
  const merged = L.notesWithBooth(engine, data).split('\n')
  assert.ok(merged.includes(`## What needs you (${n})`) && !merged.includes('## What needs you (10)') && !merged.includes('- an engine line'))
  assert.ok(merged.includes('## Requirements no presented slide answers (1)') && merged.includes('- R1') && merged[0] === '# Working notes: x')
  // the bar: the same count, in plain words
  assert.equal(L.barCounts(15, n), L.needsWord(n))
  // three held pictures the engine reports on one slide are one line there
  const d = clanNeeds() as Record<string, unknown> & { deck: Fx }
  d.report = { pictures: { held: ['a', 'b', 'c'].map(slot => ({ slide: 's03', slot, reason: 'not made: no picture was asked for it in this build' })) } }
  assert.equal(L.picHeld(d).filter(x => x.slide === 's03').length, 1)
})

test('UAT 2026-12-10: no running cost on the finished page: the picture line says what was made, never its price', () => {
  assert.equal(L.noMoney('Pictures: 5 places, 3 made (drafts, $0.45 of $2.00), 2 still without a picture'), 'Pictures: 5 places, 3 made (drafts), 2 still without a picture')
  assert.equal(L.noMoney('Pictures: 2 places, $0.25 spent'), 'Pictures: 2 places')
})
