// The contract-3 mirror: every example validates with ajv, every invalid case
// is refused, the typed fixture below compiles against types.ts AND validates,
// and the tables load.ts reads from common.schema.json cover every role and op.
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CONTRACTS, loadJson, makeAjv, SCHEMA } from '../test/schemas'
import { CAMERA_WORDS, LINK_RULE, OP_READS, quotaClassOf, REF_ROLE_TABLE } from './load'
import {
  CAMERA_ANGLES, CAMERA_MOVEMENTS, CAMERA_SIZES, LINK_ENDPOINT_KINDS, OPS, REF_ROLES, type ConfigFile, type FrameEditOutput, type Job, type JobRequest, type ProductionDocument, type Question,
} from './types'

const ajv = makeAjv()
const check = (ref: string, data: unknown) => {
  const v = ajv.getSchema(ref)
  if (!v) throw new Error(`no schema ${ref}`)
  const ok = v(data)
  return ok ? [] : (v.errors ?? []).map((e) => `${e.instancePath} ${e.message}`)
}

// The same pairs as contracts/check.py's CASES.
const CASES: [RegExp, string][] = [
  [/^config\..*\.json$/, SCHEMA('config')],
  [/^job-request\..*\.json$/, `${SCHEMA('relay-api')}#/$defs/JobRequest`],
  [/^job\..*\.json$/, `${SCHEMA('relay-api')}#/$defs/Job`],
  [/^job-answer\.json$/, `${SCHEMA('relay-api')}#/$defs/JobAnswer`],
  [/^answer-conflict\.json$/, `${SCHEMA('relay-api')}#/$defs/AnswerConflict`],
  [/^library-entry\..*\.json$/, `${SCHEMA('relay-api')}#/$defs/LibraryEntry`],
  [/^library-index\.json$/, `${SCHEMA('relay-api')}#/$defs/LibraryIndex`],
  [/^library-publish\..*\.json$/, `${SCHEMA('relay-api')}#/$defs/LibraryPublish`],
  [/^director\..*\.json$/, SCHEMA('director')],
  [/^customdata\..*\.json$/, SCHEMA('customdata')],
  [/^document.*\.json$/, SCHEMA('document')],
  [/^patch-batch\..*\.json$/, `${SCHEMA('patch')}#/$defs/PatchBatch`],
  [/^patch-result\..*\.json$/, `${SCHEMA('patch')}#/$defs/PatchResult`],
]

describe('contract 3 examples', () => {
  it('allows reciprocal video poster hashes only on video and image assets', () => {
    const schema = loadJson('document.schema.json') as { $defs: { asset: { properties: Record<string, unknown> } } }
    expect(schema.$defs.asset.properties.poster).toBeDefined()
    expect(schema.$defs.asset.properties.poster_of).toBeDefined()
  })
  const files = readdirSync(join(CONTRACTS, 'examples')).filter((f) => f.endsWith('.json'))
  for (const [re, ref] of CASES) {
    const matched = files.filter((f) => re.test(f))
    it(`${re} has examples`, () => expect(matched.length).toBeGreaterThan(0))
    for (const f of matched) {
      it(`${f} validates`, () => expect(check(ref, loadJson(`examples/${f}`))).toEqual([]))
    }
  }

  it('format-packs.json validates', () => {
    expect(check(SCHEMA('format-packs'), loadJson('format-packs.json'))).toEqual([])
  })

  // Only the schema-level invalid cases: check.py and clan-store's integrity
  // check refuse the rest (a key that is not its id, a 1 s window, a link
  // linkRule does not allow, a map key with a dot).
  const SCHEMA_REFUSED = ['document.v2', 'document.action-601', 'document.role-feel', 'document.rank-space', 'document.ambiguity-recommended',
    'job-request.contract-2', 'job-request.frame_edit-anchor', 'job-request.quality-frame', 'job-answer.both', 'patch-batch.no-why', 'customdata.pin',
    'question.ambiguity-recommended', 'director.frame_edit-movement-job', 'document.rights-unknown-word', 'document.final-size-not-size',
    'job-request.edit-plan-one-mask', 'job-request.delayer-no-input', 'job-request.delayer-wrong-op']
  const target: Record<string, string> = {
    document: SCHEMA('document'),
    'job-request': `${SCHEMA('relay-api')}#/$defs/JobRequest`,
    'job-answer': `${SCHEMA('relay-api')}#/$defs/JobAnswer`,
    'patch-batch': `${SCHEMA('patch')}#/$defs/PatchBatch`,
    customdata: SCHEMA('customdata'),
    question: `${SCHEMA('common')}#/$defs/question`,
    director: SCHEMA('director'),
  }
  for (const name of SCHEMA_REFUSED) {
    it(`invalid/${name} is refused`, () => {
      const data = loadJson(`examples/invalid/${name}.json`)
      expect(check(target[name.split('.')[0]], data).length).toBeGreaterThan(0)
    })
  }
})

describe('the tables in common.schema.json', () => {
  it('has a role line for every role, and they read as the spec says', () => {
    expect(Object.keys(REF_ROLE_TABLE).sort()).toEqual([...REF_ROLES].sort())
    expect(REF_ROLE_TABLE.lighting.ui_line).toBe('The Director agent matches its light only')
    expect(REF_ROLE_TABLE.layout.ui_line).toBe('The Director agent follows where things sit, not how they look')
    expect(Object.values(REF_ROLE_TABLE).filter((r) => r.picker === 'main')).toHaveLength(10)
  })
  it('has a quota class for every op', () => {
    for (const op of OPS) expect(['image', 'video', 'render', 'text']).toContain(quotaClassOf(op))
    expect(quotaClassOf('clip_patch')).toBe('video')
    expect(quotaClassOf('shot_list')).toBe('text')
    expect(quotaClassOf('read')).toBe('text') // Nell reads a document (features/claude-layer.clan)
    expect(quotaClassOf('delayer')).toBe('image') // Rhea splits a picture into layers (features/delayering.clan)
  })
  it('says every camera value, and the frameEdit types match director.schema.json', () => {
    const common = loadJson('common.schema.json') as { $defs: Record<string, { enum?: string[]; properties?: Record<string, unknown> }> }
    expect(Object.keys(CAMERA_WORDS.size).sort()).toEqual([...CAMERA_SIZES].sort())
    expect(Object.keys(CAMERA_WORDS.angle).sort()).toEqual([...CAMERA_ANGLES].sort())
    expect(Object.keys(CAMERA_WORDS.movement).sort()).toEqual([...CAMERA_MOVEMENTS].sort())
    expect(Object.keys(CAMERA_WORDS.movement_speed).sort()).toEqual([...(common.$defs.movementSpeed.enum ?? [])].sort())
    expect(CAMERA_WORDS.angle.eye_level.label).toBe('eye level')
    const director = loadJson('director.schema.json') as { $defs: { frameEdit: { properties: Record<string, { enum?: string[] }> } } }
    const props = director.$defs.frameEdit.properties
    const edit: Required<FrameEditOutput> = { reading: 'both', runAs: 'none', camera: {}, maskUnused: true, words_as_given: true, who: 'who is where' }
    expect(Object.keys(props).sort()).toEqual(Object.keys(edit).sort())
    expect(props.reading.enum).toEqual(['camera', 'local', 'both', 'redraw']) // redraw: features/frame-edit-or-redraw.clan
    expect(props.runAs.enum).toEqual(['frame', 'region_edit', 'none'])
  })
  it('loads what each step reads (common opReads, features/pt-context-budgets.clan): ops and their parts and kinds', () => {
    const spine = Object.keys((loadJson('common.schema.json') as { $defs: { briefSpine: { properties: object } } }).$defs.briefSpine.properties)
    const kinds = ['note', 'document', 'brand_rule', 'palette', 'typography', 'imagery', 'media'] // media: features/pt-media-inputs.clan
    for (const [op, r] of Object.entries(OP_READS)) {
      expect([...OPS, 'edit_plan']).toContain(op)
      for (const p of [...r!.brief.whole, ...r!.brief.share]) expect(spine).toContain(p)
      for (const k of r!.context.kinds) expect(kinds).toContain(k)
    }
    expect(OP_READS.shot_list!.brief.chars).toBe(18000) // every mandatory whole (UAT 2026-12-21 R25)
    // The brief's scope, open questions and named pictures go to the set planner only (R13, R15).
    for (const [op, r] of Object.entries(OP_READS)) {
      const parts: string[] = [...r!.brief.whole, ...r!.brief.share]
      expect(['scope', 'open_questions', 'pictures'].some((p) => parts.includes(p))).toBe(op === 'set_plan')
    }
    expect(Object.entries(OP_READS).filter(([, r]) => r!.paints).map(([op]) => op).sort()).toEqual(
      ['clip', 'clip_edit', 'clip_patch', 'edit_plan', 'frame', 'frame_edit', 'generate', 'region_edit'])
    expect(OP_READS.view).toBeUndefined()
  })
  it('lets a script drive a storyboard and no video drive a script', () => {
    expect(LINK_RULE.rules.some((r) => r.from.includes('script') && r.to.includes('storyboard') && r.roles.includes('drives'))).toBe(true)
    // A video feeds a script only as an input (its frames: features/pt-link-anything.clan), never drives or renders it.
    expect(LINK_RULE.rules.some((r) => r.from.includes('video') && r.to.includes('script') && (r.roles.includes('drives') || r.roles.includes('renders')))).toBe(false)
    expect(LINK_RULE.rules.some((r) => r.from.includes('video') && r.to.includes('script') && r.roles.includes('input'))).toBe(true)
  })
  it('lets a text on the canvas feed a generating node as a note, once per node, and only a Brand board or a Brand Clan feed a text (owner 2026-10-16; UAT round 4 S2-2; Brand Clan links, owner 2026-11-30)', () => {
    const row = LINK_RULE.rules.find((r) => r.from.includes('text'))
    expect(row).toMatchObject({ roles: ['note', 'context'], per_target: 'many', per_source: 'one' })
    expect(row?.to).toEqual(['script', 'storyboard', 'video', 'sketch', 'format_set', 'set'])
    expect(LINK_RULE.rules.filter((r) => r.to.includes('text'))).toEqual([
      { from: ['board'], to: ['text', 'note'], roles: ['brand'], per_target: 'one', board_purpose: 'brand' },
      { from: ['brand_clan'], to: ['script', 'storyboard', 'video', 'sketch', 'format_set', 'frame', 'text', 'note'], roles: ['brand'], per_target: 'one' },
    ])
    const doc = loadJson<{ properties: Record<string, unknown>; required: string[] }>('document.schema.json')
    expect(doc.properties.texts).toBeDefined()
    expect(doc.required).not.toContain('texts')
  })
  it('lets a whole key feed a node once, in its ref role (owner 2026-10-15), and mirrors its endpoint kind', () => {
    const row = LINK_RULE.rules.find((r) => r.from.includes('key'))
    expect(row).toMatchObject({ per_target: 'many', per_source: 'one' })
    expect(row?.to).toEqual(expect.arrayContaining(['script', 'storyboard', 'video', 'sketch', 'shot']))
    expect(row?.roles).toEqual(expect.arrayContaining(['character', 'location', 'product']))
    const common = loadJson<{ $defs: { linkEndpointKind: { enum: string[] } } }>('common.schema.json')
    expect(common.$defs.linkEndpointKind.enum).toEqual([...LINK_ENDPOINT_KINDS])
  })
})

// ── typed fixtures: these must compile against types.ts and validate ─────────
const TENANT = '5b6f3c1e-9d2a-5c4b-8e7f-0a1b2c3d4e5f'
const U = (tail: string) => `01K7C${'0'.repeat(21 - tail.length)}${tail}`
const question: Question = {
  id: `q_${U('Q1')}`, kind: 'nudge', text: 'Plan a storyboard first?', allow_text: false, recommended_option_id: 'plan_first',
  options: [{ id: 'plan_first', label: 'Plan the storyboard first', value: { route: 'plan_storyboard' }, cost: { estimate: 1.2, currency: 'USD' } },
    { id: 'straight', label: 'Make clips straight from the script', value: { route: 'clips_from_script' } }],
}
const TYPED_DOC: ProductionDocument = {
  contract_version: '3', app: 'production-tool',
  project: { id: `proj_${U('P1')}`, tenant_id: TENANT, title: 'Typed', created_by: 'human:p_typed01', created_at: '2026-10-13T10:00:00Z' },
  assets: {}, boards: {}, sketches: {}, scripts: {}, scenes: {}, storyboards: {
    [`storyboard_${U('S1')}`]: { id: `storyboard_${U('S1')}`, v: 1, field_v: {}, title: 'Storyboard', ratio: '16:9', target_s: 15 },
  },
  shots: {
    [`shot_${U('H1')}`]: { id: `shot_${U('H1')}`, v: 2, field_v: { 'camera/size': 2 }, storyboard_id: `storyboard_${U('S1')}`, rank: 'a0', kind: 'shot', duration_s: 3,
      camera: { size: 'close', lens_mm: 85 }, status: 'planned', action: 'She smiles.', refs: [], last_writer: 'dex' },
  },
  beats: {}, frames: {}, videos: {}, generations: {}, renders: {}, reviews: {}, links: {}, keys: {}, refs: {}, documents: {}, format_sets: {}, sizes: {},
  checks: {}, asks: { [question.id]: { id: question.id, v: 1, field_v: {}, question, node: { kind: 'storyboard', id: `storyboard_${U('S1')}` }, crew: 'dex', state: 'open', answers: [] } },
  suggestions: {}, spin_ins: {}, jobs: {}, stale: {}, exports: {},
}
const TYPED_REQUEST: JobRequest = {
  contractVersion: '3', jobId: `job_${U('J1')}`, op: 'shot_list', projectId: `proj_${U('P1')}`, nonce: 'n_typed0001', node: { kind: 'storyboard', id: `storyboard_${U('S1')}` },
  parentIds: [], input: { script: 'She smiles.', targetS: 15 },
}
const TYPED_JOB: Job = {
  contractVersion: '3', jobId: `job_${U('J1')}`, participantId: 'p_typed01', tenantId: TENANT, projectId: `proj_${U('P1')}`, startedBy: 'human:p_typed01', crew: 'dex',
  node: { kind: 'storyboard', id: `storyboard_${U('S1')}` }, nonce: 'n_typed0001', op: 'shot_list', quotaClass: 'text', state: 'needs_input', inputHashes: [],
  question, cost: { currency: 'USD', unknown: true }, createdAt: '2026-10-13T10:00:00Z', updatedAt: '2026-10-13T10:00:01Z',
}

// The Claude layer's fields (features/claude-layer.clan): typed here, so types.ts and the schemas cannot drift.
const ASSET = (c: string, mime: 'image/png' | 'application/pdf' = 'image/png') => ({ sha256: `sha256:${c.repeat(64)}`, url: `https://cdn.napkin.test/in/sha256:${c.repeat(64)}`, mime }) as const
const CONTINUITY = { people: [{ name: 'Leo', look: 'short dark curls', wardrobe: 'a navy rain shell', props: 'a black bike' }], places: [{ name: 'Canal path', light: 'blue hour' }] }
const TYPED_LAYER_DOC: ProductionDocument = {
  ...TYPED_DOC,
  storyboards: { [`storyboard_${U('S1')}`]: { ...TYPED_DOC.storyboards[`storyboard_${U('S1')}`], continuity: CONTINUITY, continuity_job: `job_${U('J1')}` } },
}
const TYPED_PLAN_REQUEST: JobRequest = {
  ...TYPED_REQUEST, op: 'region_edit', node: { kind: 'group', id: `job_${U('J1')}` },
  input: { image: ASSET('a'), aspect: { w: 1344, h: 756 }, context: [{ kind: 'imagery', title: 'Lumen', text: "Don't: never in a hand" }],
    editPlan: { step: 'plan', masks: [{ n: 1, mask: ASSET('b'), region: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 }, text: 'a red scarf' }, { n: 2, mask: ASSET('c'), region: { x: 0.6, y: 0.6, w: 0.2, h: 0.2 }, remove: true }] } },
}
const TYPED_STEP_REQUEST: JobRequest = {
  ...TYPED_REQUEST, op: 'region_edit', node: { kind: 'group', id: `job_${U('J2')}` }, modelChoice: { provider: 'runway', model: 'ideogram_4_5' },
  input: { image: ASSET('a'), mask: ASSET('b'), region: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 }, text: 'a red scarf', planned: { planJobId: `job_${U('J1')}`, step: 1 } },
}
const TYPED_READ_REQUEST: JobRequest = {
  ...TYPED_REQUEST, op: 'read', node: { kind: 'document', id: `doc_${U('D1')}` }, input: { document: { asset: ASSET('d', 'application/pdf'), fileName: 'Brand book.pdf', title: 'Brand book' } },
}
const TYPED_AUTO_REQUEST: JobRequest = { ...TYPED_REQUEST, op: 'generate', node: { kind: 'group', id: `job_${U('J1')}` }, input: { text: 'a cyclist at dawn' }, autoModel: true }
const TYPED_LAYER_JOB: Job = {
  ...TYPED_JOB, state: 'completed', question: undefined, autoModel: true, continuity: CONTINUITY,
  editPlan: { mode: 'steps', by: 'rules', steps: [{ n: 1, masks: [1], model: 'ideogram_4_5', prompt: 'a red scarf' }, { n: 2, masks: [2], model: 'ideogram_4_5', prompt: '', remove: true }], words: 'Two steps.' },
  excerpt: { text: 'Lumen is a bike light.', pages: 12 },
}
const TYPED_CONFIG: ConfigFile = {
  contractVersion: '3', quotas: { image: 40, video: 6, render: 3 }, inFlightPerParticipant: 2, jobTimeoutS: { image: 180, video: 600 }, spend: { capUsd: 200, warnUsd: 150 }, banner: '',
  director: { efforts: { shot_list: 'low', edit_plan: 'medium', read: 'high' }, cardModel: 'eu.anthropic.claude-sonnet-5-5' }, flags: { autoModel: false },
}

describe('typed fixtures', () => {
  it('validate against the schemas', () => {
    expect(check(SCHEMA('document'), TYPED_DOC)).toEqual([])
    expect(check(`${SCHEMA('relay-api')}#/$defs/JobRequest`, TYPED_REQUEST)).toEqual([])
    expect(check(`${SCHEMA('relay-api')}#/$defs/Job`, TYPED_JOB)).toEqual([])
  })

  it('carry the Producer layer fields and validate (features/claude-layer.clan)', () => {
    expect(check(SCHEMA('document'), TYPED_LAYER_DOC)).toEqual([])
    for (const r of [TYPED_PLAN_REQUEST, TYPED_STEP_REQUEST, TYPED_READ_REQUEST, TYPED_AUTO_REQUEST]) {
      expect(check(`${SCHEMA('relay-api')}#/$defs/JobRequest`, r)).toEqual([])
    }
    const { question: _q, ...job } = TYPED_LAYER_JOB
    expect(check(`${SCHEMA('relay-api')}#/$defs/Job`, job)).toEqual([])
    expect(check(SCHEMA('config'), TYPED_CONFIG)).toEqual([])
    // A read without its document, and a plan on another op, are refused.
    expect(check(`${SCHEMA('relay-api')}#/$defs/JobRequest`, { ...TYPED_READ_REQUEST, input: {} })).not.toEqual([])
    expect(check(`${SCHEMA('relay-api')}#/$defs/JobRequest`, { ...TYPED_PLAN_REQUEST, op: 'frame' })).not.toEqual([])
  })

  it('accept what the host writes into a project spun off from a brief: upstream and projection', () => {
    // Found live (production-spinoff): the host's projection made the spun-off project refuse to open.
    const spun: ProductionDocument = {
      ...TYPED_DOC,
      upstream: { 'brief-1': { client: 'Lumen Water' } },
      projection: { built_from: { built_at: '2026-11-22T09:13:07Z', facts_sha256: 'sha256:aa', findings_sha256: 'sha256:bb' }, findings: {}, pins: {} },
    }
    expect(check(SCHEMA('document'), spun)).toEqual([])
    expect(check(SCHEMA('document'), { ...spun, projection: 'x' })).not.toEqual([])
  })
})
