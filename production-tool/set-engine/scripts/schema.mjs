#!/usr/bin/env node
// Writes production-tool/contracts/set-plan.schema.json and set-kit.json from src/plan/schema.ts (PLAN D5: the
// validator and the JSON Schema come from one source). With --check it writes nothing and fails when either
// committed file differs from what it would write, when schema.ts does not type-check, or when its RANK is not
// common.schema.json's rank. CI runs `node production-tool/set-engine/scripts/schema.mjs --check`.
//
// How the TypeScript runs (features/set-contracts.clan, decision): set-engine has no package yet (its package.json
// with three comes with the engine and a person's licence approval), and CI's Node 20 cannot run .ts. So this script
// borrows the TypeScript compiler an existing npm root already installs (canvas-engine first, then web), type-checks
// schema.ts with the engine's strict flags, transpiles it in memory and imports it from a data: URL. schema.ts
// imports nothing, so that is all it needs. No new dependency, no build output on disk.

import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const PT = join(HERE, '..', '..')
const SRC = join(HERE, '..', 'src', 'plan', 'schema.ts')
const CONTRACTS = join(PT, 'contracts')
const OUT = { plan: join(CONTRACTS, 'set-plan.schema.json'), kit: join(CONTRACTS, 'set-kit.json') }
const BASE = 'https://napkin.ie/production-tool/contracts/'
const check = process.argv.includes('--check')

// ── load schema.ts ──

function typescript() {
  for (const root of ['canvas-engine', 'web']) {
    const pkg = join(PT, root, 'package.json')
    if (!existsSync(join(PT, root, 'node_modules', 'typescript'))) continue
    return createRequire(pkg)('typescript')
  }
  console.error('schema.mjs: no TypeScript found. Run `npm ci` in production-tool/canvas-engine (or web) first.')
  process.exit(2)
}

async function load() {
  const ts = typescript()
  const options = {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    lib: ['lib.es2023.d.ts'], types: [], strict: true, noEmit: true, noUnusedLocals: true, noUnusedParameters: true,
    erasableSyntaxOnly: true, verbatimModuleSyntax: true, skipLibCheck: true,
  }
  const program = ts.createProgram([SRC], options)
  const diags = ts.getPreEmitDiagnostics(program)
  if (diags.length) {
    const host = { getCanonicalFileName: (f) => f, getCurrentDirectory: () => process.cwd(), getNewLine: () => '\n' }
    console.error(ts.formatDiagnostics(diags, host))
    console.error(`schema.mjs: ${relative(process.cwd(), SRC)} does not type-check`)
    process.exit(1)
  }
  const js = ts.transpileModule(readFileSync(SRC, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText
  return import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'))
}

// ── JSON, deterministically: keys sorted at every level, two-space indent, a trailing newline ──

function sorted(v) {
  if (Array.isArray(v)) return v.map(sorted)
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])]))
  return v
}
const text = (v) => JSON.stringify(sorted(v), null, 2) + '\n'

// ── set-plan.schema.json ──

const UNIT = { m: 'metres', degrees: 'degrees', s: 'seconds', 'm²': 'square metres' }
/** A case-insensitive pattern for the colour names (the validator matches them without case, trimmed). */
const namePattern = (names) => '^\\s*(' + names.map((n) => n.replace(/[a-z]/g, (c) => `[${c}${c.toUpperCase()}]`)).join('|') + ')\\s*$'

function planSchema(S) {
  const defs = {}
  const ref = (name) => ({ $ref: `#/$defs/${name}` })

  const needs = (list) => list.map((n) => {
    if ('notBoth' in n) return { not: { required: [...n.notBoth] }, description: n.msg }
    if ('any' in n) return { anyOf: n.any.map((g) => ({ required: [...g] })), description: n.msg }
    const cond = (c) => (c.is === undefined ? { required: [c.field] } : { required: [c.field], properties: { [c.field]: { const: c.is } } })
    if (!n.when && !n.unless) return { required: [...n.all], description: n.msg }
    const parts = [...(n.when ? [cond(n.when)] : []), ...(n.unless ? [{ not: cond(n.unless) }] : [])]
    return { if: parts.length === 1 ? parts[0] : { allOf: parts }, then: { required: [...n.all] }, description: n.msg }
  })

  const field = (f) => {
    switch (f.t) {
      case 'num': {
        const o = { type: f.int ? 'integer' : 'number' }
        if (f.size) o.exclusiveMinimum = 0
        if (f.lo != null && !(f.size && f.lo <= 0)) o.minimum = f.lo
        if (f.hi != null) o.maximum = f.hi
        if (f.unit) o.description = UNIT[f.unit]
        return o
      }
      case 'bool': return { type: 'boolean' }
      case 'null': return { type: 'null' }
      case 'str': return { type: 'string', maxLength: f.max, ...(f.pattern ? { pattern: f.pattern } : {}) }
      case 'enum': return { enum: [...f.vals] }
      case 'ref': return ref('ref')
      case 'color': return ref('color')
      case 'css': return ref('css')
      case 'pin': return ref('pin')
      case 'keys': return { type: 'array', minItems: S.MOVE_RULES.minKeys, maxItems: S.MOVE_RULES.maxKeys, items: ref('moveKey'), description: 'Times in seconds, going up; a move lasts at most ' + S.MOVE_RULES.maxSeconds + ' s (the validator checks both).' }
      case 'tuple': return { type: 'array', prefixItems: f.ts.map(field), minItems: f.ts.length, maxItems: f.ts.length }
      case 'list': return { type: 'array', items: field(f.of), ...(f.min ? { minItems: f.min } : {}), maxItems: f.max }
      case 'any': return { anyOf: f.alts.map(field), description: f.what }
      case 'obj': {
        if (f.def) {
          if (!(f.def in defs)) { defs[f.def] = null; defs[f.def] = closed(f) }
          return ref(f.def)
        }
        return closed(f)
      }
    }
    throw new Error(`schema.mjs: unknown field type ${f.t}`)
  }
  const open = (shape, list) => {
    const o = { type: 'object', properties: Object.fromEntries(Object.entries(shape).map(([k, v]) => [k, field(v)])) }
    if (list?.length) o.allOf = needs(list)
    return o
  }
  const closed = (f) => ({ ...open(f.shape, f.needs), additionalProperties: false })

  // shared pieces
  defs.itemId = { type: 'string', pattern: S.ITEM_ID, description: "An item, camera or move id: its key in the set's map (the patch path's characters)." }
  defs.ref = { type: 'string', pattern: S.REF, description: "An item's id, optionally with a part it makes (food:aisle0) or a slot on it (deck.top)." }
  defs.rank = { type: 'string', pattern: S.RANK, description: 'A fractional order key, as common.schema.json $defs.rank.' }
  defs.colourName = { type: 'string', pattern: namePattern(Object.keys(S.CSS_NAMES)), description: 'A CSS colour name, any case.' }
  const colour = [{ type: 'integer', minimum: 0, maximum: 0xffffff }, { type: 'string', pattern: S.HEX_COLOUR }, ref('colourName')]
  defs.color = { anyOf: colour, description: "A structure's colour: 0xE41E2B (a number), \"#E41E2B\", \"0xE41E2B\" or a colour name; stored as a number." }
  defs.css = { anyOf: colour, description: "A sign's colour: \"#E41E2B\", 0xE41E2B or a colour name; stored as \"#e41e2b\"." }
  defs.pin = {
    anyOf: [{ type: 'boolean' }, { type: 'array', minItems: 1, items: { enum: [...S.PIN_PARTS] } }],
    description: 'false, true (locks all but its look) or what is locked. Only a person pins.',
  }
  defs.kind = { enum: [...S.KINDS] }

  // each kind's fields (open: an item closes them with its id or rank)
  // META and PLACE once each; a kind's def takes them by $ref (the item's unevaluatedProperties sees through it)
  defs.meta = open(S.META)
  defs.place = open(S.PLACE)
  for (const k of S.KINDS) {
    const structure = S.KIND_GROUP[k] === 'structure', own = structure ? S.STRUCTURES[k] : S.GENERATORS[k]
    const shared = [S.META, ...(structure ? [S.PLACE] : [])]
    const clash = Object.keys(own).filter((f) => shared.some((m) => f in m))
    if (clash.length) throw new Error(`schema.mjs: ${k} says ${clash} again (it takes them from META/PLACE)`)
    const same = S.SAME_FIELDS_AS[k]
    const o = same && JSON.stringify(S.NEEDS[k] ?? null) === JSON.stringify(S.NEEDS[same] ?? null)
      ? { $ref: `#/$defs/kind.${same}` }
      : open(own, S.NEEDS[k])
    if (!o.$ref) o.allOf = [ref('meta'), ...(structure ? [ref('place')] : []), ...(o.allOf ?? [])]
    defs[`kind.${k}`] = { ...o, description: `A ${k.replace(/_/g, ' ')} (${S.KIND_GROUP[k]})${same ? `: the fields of a ${same.replace(/_/g, ' ')}` : ''}.` }
  }
  const byKind = S.KINDS.map((k) => ({ if: { properties: { kind: { const: k } }, required: ['kind'] }, then: ref(`kind.${k}`) }))
  defs.item = {
    type: 'object', required: ['kind', 'rank'], properties: { kind: ref('kind'), rank: ref('rank') }, allOf: byKind, unevaluatedProperties: false,
    description: "An item as the set keeps it: its key is its id, and rank orders it. A field its kind doesn't have is refused.",
  }
  defs.newItem = {
    type: 'object', required: ['id', 'kind'], properties: { id: ref('itemId'), kind: ref('kind') }, allOf: byKind, unevaluatedProperties: false,
    description: "An item a proposal adds: its id is the key it will have; the web gives it a rank after the last item. It can't be pinned.",
  }
  // the site, cameras and moves
  field(S.SITE)
  field(S.KEY)
  // a camera and a move in their maps: their own fields (name is a person's label) and a rank
  for (const [name, f] of [['cameraEntry', S.CAMERA], ['moveEntry', S.MOVE]]) {
    const o = open(f.shape, f.needs)
    o.properties.rank = ref('rank')
    defs[name] = { ...o, required: ['rank'], additionalProperties: false }
  }
  // a phase in its map (features/set-phases.clan): its own fields and a rank
  {
    const o = open(S.PHASE.shape, S.PHASE.needs)
    o.properties.rank = ref('rank')
    defs.phaseEntry = { ...o, required: ['rank', 'name'], additionalProperties: false, description: 'A build phase as the set keeps it: its key is its id (what an item\'s phase_in and phase_out name), and rank orders it.' }
    defs.newPhase = { ...open(S.PHASE.shape, S.PHASE.needs), required: ['id', 'name'], additionalProperties: false, description: 'A phase as a proposal lists it: its id, its name and optionally its dates.' }
    defs.newPhase.properties.id = ref('itemId')
  }
  field(S.SCALE)
  // a camera as a proposal adds it (its id is the key it will have) and as it changes one (null takes a field out)
  {
    const add = open(S.CAMERA.shape, S.CAMERA.needs)
    add.properties.id = ref('itemId')
    defs.newCamera = { ...add, required: ['id'], additionalProperties: false, description: "A camera a proposal adds: its id is the key it will have; the web gives it a rank after the last. The engine keeps it above the ground and its look-at on or above it." }
    const settable = Object.keys(S.CAMERA.shape).filter((k) => !S.PROPOSAL.cameraNotSettable.includes(k)).sort()
    defs.cameraChange = { type: 'object', minProperties: 1, propertyNames: { enum: settable }, additionalProperties: true, description: "One camera's field changes: { field: value }; null takes a field out. The engine checks the camera they leave." }
  }
  // a camera move as a proposal adds it and as it changes one (features/set-phases-more.clan)
  {
    const add = open(S.MOVE.shape, S.MOVE.needs)
    add.properties.id = ref('itemId')
    add.properties.camera = { ...ref('itemId'), description: 'The id of the camera (shot) the move is for.' }
    add.properties.keys = { ...add.properties.keys, maxItems: S.PROPOSAL.moveKeys, description: `Times in seconds, going up; a proposed move lasts at most ${S.PROPOSAL.moveSeconds} s (the engine and the relay check both).` }
    defs.newMove = { ...add, required: ['id', 'camera', 'keys'], additionalProperties: false, description: `A camera move a proposal adds: its id is the key it will have, camera the id of the camera (shot) it is for. At most ${S.PROPOSAL.moveKeys} keys and ${S.PROPOSAL.moveSeconds} s; straight lines between keys; the engine keeps every key at least ${S.PROPOSAL.cameraMinY} m up.` }
    const settable = Object.keys(S.MOVE.shape).filter((k) => !S.PROPOSAL.moveNotSettable.includes(k)).sort()
    defs.moveChange = { type: 'object', minProperties: 1, propertyNames: { enum: settable }, additionalProperties: true, description: "One move's field changes: { field: value }; null takes a field out. The engine checks the move they leave." }
  }
  const map = (entry, max, what) => ({ type: 'object', propertyNames: ref('itemId'), maxProperties: max, additionalProperties: ref(entry), description: what })

  // proposals and issues
  const settable = [...new Set(S.KINDS.flatMap((k) => Object.keys(S.SCHEMAS[k])))].filter((k) => !S.PROPOSAL.notSettable.includes(k)).sort()
  defs.change = {
    type: 'object', minProperties: 1, propertyNames: { enum: settable }, additionalProperties: true,
    description: "One item's field changes: { field: value }, each a leaf write items/<id>/<field>. The engine checks each value against the item's kind; a proposal can't change id, kind, rank or pinned.",
  }
  defs.patch = {
    type: 'object',
    properties: {
      set: { type: 'object', propertyNames: ref('itemId'), maxProperties: S.PROPOSAL.maxSet, additionalProperties: ref('change') },
      add: { type: 'array', maxItems: S.PROPOSAL.maxAdd, items: ref('newItem') },
      remove: { type: 'array', maxItems: S.PROPOSAL.maxRemove, items: ref('itemId') },
      why: {
        type: 'object', propertyNames: ref('itemId'), additionalProperties: { type: 'string', minLength: 1, maxLength: S.PROPOSAL.whyChars },
        description: 'Why, per item the proposal sets, adds or removes: one short reason for the review card (owner, O6).',
      },
      site: {
        type: 'object', minProperties: 1, properties: { w: field(S.SITE.shape.w), d: field(S.SITE.shape.d) }, additionalProperties: false,
        description: "The site's new sides, in metres (either or both). Its use is the person's.",
      },
      scale: { ...ref('scale'), description: 'Everything (items, cameras, the site) scaled by `by` about the point `about` ([x, z]; the middle of the site when unsaid), as one change. The engine works out each field; a pinned item keeps its place and size.' },
      phases: { type: 'array', minItems: 1, maxItems: S.PHASE_LIMITS.max, items: ref('newPhase'), description: 'The whole list of build phases, in order. A phase items still name cannot be dropped.' },
      cameras: {
        type: 'object',
        properties: {
          set: { type: 'object', propertyNames: ref('itemId'), maxProperties: S.MAP_LIMITS.cameras, additionalProperties: ref('cameraChange') },
          add: { type: 'array', maxItems: S.MAP_LIMITS.cameras, items: ref('newCamera') },
          remove: { type: 'array', maxItems: S.MAP_LIMITS.cameras, items: ref('itemId') },
          why: { type: 'object', propertyNames: ref('itemId'), additionalProperties: { type: 'string', minLength: 1, maxLength: S.PROPOSAL.whyChars } },
        },
        additionalProperties: false,
        description: 'Camera (shot) changes: fields set on cameras the set has, cameras added, cameras removed, and a why per camera.',
      },
      moves: {
        type: 'object',
        properties: {
          set: { type: 'object', propertyNames: ref('itemId'), maxProperties: S.PROPOSAL.moveAdd, additionalProperties: ref('moveChange') },
          add: { type: 'array', maxItems: S.PROPOSAL.moveAdd, items: ref('newMove') },
          remove: { type: 'array', maxItems: S.MAP_LIMITS.camera_paths, items: ref('itemId') },
          why: { type: 'object', propertyNames: ref('itemId'), additionalProperties: { type: 'string', minLength: 1, maxLength: S.PROPOSAL.whyChars } },
        },
        additionalProperties: false,
        description: "Camera move changes: fields set on moves the set has, moves added (each naming its camera), moves removed, and a why per move. A move whose camera the proposal removes goes with it.",
      },
    },
    description: 'What a proposal or a fix changes. Open: proposal and fixPatch close it. site, scale, phases and cameras were added 2026-12-22 (features/set-phases.clan; additive); moves 2026-12-30 (features/set-phases-more.clan; additive).',
  }
  defs.proposal = {
    $ref: '#/$defs/patch', properties: { base_version: { type: 'integer', minimum: 0, description: "The set's version the proposal was made against; any other is refused as stale." } },
    required: ['base_version'], unevaluatedProperties: false,
    description: "Claude's proposal: one atomic batch and one undo step. Each change is checked on its own; a change that would move a pin is refused, and the rest apply.",
  }
  defs.fixPatch = {
    $ref: '#/$defs/patch', unevaluatedProperties: false,
    description: "An issue's fix as a proposal without base_version: the web applies it to the current version through the same pin-checked path.",
  }
  defs.issue = {
    type: 'object', required: ['check', 'id', 'msg', 'level'],
    properties: {
      check: { enum: Object.keys(S.ISSUE_LEVEL) },
      id: { type: 'string', maxLength: S.ISSUE.idChars, description: "The plan's own key as written (data: never put in a prompt)." },
      ids: { type: 'array', maxItems: S.ISSUE.maxIds, items: { type: 'string', maxLength: S.ISSUE.idChars } },
      msg: { type: 'string', maxLength: S.ISSUE.msgChars },
      level: { enum: ['error', 'warn', 'info'] },
      fix: { type: 'string', maxLength: S.ISSUE.fixChars },
      fix_patch: ref('fixPatch'),
      field: { type: 'string', maxLength: S.ISSUE.fieldChars },
      count: { type: 'integer', minimum: 0 },
    },
    additionalProperties: true,
    description: "A finding of the engine's: the check's own numbers (depth, gap, need, placed, wanted, …) may ride along for the interface.",
  }

  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: BASE + 'set-plan.schema.json',
    title: 'Production Tool: a Set plan, its proposals and issues',
    description: 'GENERATED by production-tool/set-engine/scripts/schema.mjs from set-engine/src/plan/schema.ts: do not edit (CI fails on a diff). ' +
      "The plan a set holds (features/set-contracts.clan; PLAN D4, D5): the site, items keyed by id and ordered by rank, cameras and camera moves. Every written form the engine reads is accepted (colours as numbers, hex or names); the engine stores one form (set-kit.json canon). Rules JSON Schema can't say (rows × cols, a move's times going up, a camera's aspect value, references that resolve) are the validator's. $defs.proposal is Claude's answer to a set_plan job, $defs.issue the engine's findings.",
    type: 'object',
    required: ['site', 'items'],
    properties: {
      ...open(S.TOP).properties,
      site: ref('site'),
      items: map('item', S.MAP_LIMITS.items, `The items, keyed by id and ordered by rank; at most ${S.MAP_LIMITS.items}.`),
      cameras: map('cameraEntry', S.MAP_LIMITS.cameras, 'The cameras, keyed by id and ordered by rank.'),
      camera_paths: map('moveEntry', S.MAP_LIMITS.camera_paths, 'The camera moves, keyed by id and ordered by rank.'),
      phases: map('phaseEntry', S.PHASE_LIMITS.max, 'The build phases, keyed by id and ordered by rank (features/set-phases.clan). Absent: the defaults (set-kit.json phases.defaults), with every item standing in each. Added 2026-12-22 (additive).'),
    },
    additionalProperties: false,
    $defs: defs,
  }
}

// ── set-kit.json ──

function kit(S) {
  const shapes = {}
  const spec = (f) => {
    if (f.t === 'obj') {
      if (f.def) {
        if (!(f.def in shapes)) { shapes[f.def] = null; shapes[f.def] = objSpec(f) }
        return { use: f.def }
      }
      return objSpec(f)
    }
    if (f.t === 'tuple') return { t: 'tuple', ts: f.ts.map(spec) }
    if (f.t === 'list') return { ...f, of: spec(f.of) }
    if (f.t === 'any') return { ...f, alts: f.alts.map(spec) }
    return { ...f }
  }
  const fields = (shape) => Object.fromEntries(Object.entries(shape).map(([k, v]) => [k, spec(v)]))
  const objSpec = (f) => ({ t: 'obj', fields: fields(f.shape), ...(f.needs ? { needs: f.needs } : {}) })
  const slotsOf = (own) => (own.art?.t === 'obj' && !own.art.def ? Object.keys(own.art.shape) : undefined)

  const kinds = {}
  for (const k of S.KINDS) {
    const own = S.STRUCTURES[k] ?? S.GENERATORS[k]
    kinds[k] = {
      group: S.KIND_GROUP[k],
      takes: S.KIND_GROUP[k] === 'structure' ? ['meta', 'place'] : ['meta'],
      fields: fields(own),
      ...(S.NEEDS[k] ? { needs: S.NEEDS[k] } : {}),
      ...(slotsOf(own) ? { slots: slotsOf(own) } : {}),
      ...(S.SAME_FIELDS_AS[k] ? { same_fields_as: S.SAME_FIELDS_AS[k] } : {}),
    }
  }
  return {
    about: 'GENERATED by production-tool/set-engine/scripts/schema.mjs from set-engine/src/plan/schema.ts: do not edit (CI fails on a diff). ' +
      "The Set kit: every kind, its fields (t: num|bool|null|str|enum|ref|color|css|tuple|list|obj|any|pin|keys, with lo/hi, unit, size, count, spacing, coord), what each needs, its art slots, the limits, the pin and look rules and how a plan is put in one form. For the set_plan prompt, check.py and the engine. A shared shape is { use: <name> }, defined once in shapes.",
    forms: S.FORMS,
    limits: S.LIMITS,
    read_limits: S.READ_LIMITS,
    map_limits: S.MAP_LIMITS,
    ids: { item: S.ITEM_ID, ref: S.REF, camera_attach: S.CAMERA_ATTACH, reserved: S.RESERVED_ID, rank: S.RANK, aspect_text: S.ASPECT_TEXT, hex_colour: S.HEX_COLOUR },
    common: { meta: fields(S.META), place: fields(S.PLACE) },
    kinds,
    item_rules: S.ITEM_RULES,
    site: spec(S.SITE),
    stand_max_side: S.STAND_MAX_SIDE,
    camera: spec(S.CAMERA),
    aspect_range: S.ASPECT_RANGE,
    move: spec(S.MOVE),
    move_key: spec(S.KEY),
    move_rules: S.MOVE_RULES,
    phases: { phase: spec(S.PHASE), defaults: S.PHASE_DEFAULTS, limits: S.PHASE_LIMITS, fields: S.PHASE_FIELDS, date: S.ISO_DATE },
    scale: spec(S.SCALE),
    top: fields(S.TOP),
    shapes,
    pins: { parts: S.PIN_PARTS, fields: S.PIN_FIELDS, place_fields: S.PLACE_FIELDS, look_fields: S.LOOK_FIELDS },
    proposal: S.PROPOSAL,
    issue: S.ISSUE,
    issue_levels: S.ISSUE_LEVEL,
    units: S.UNITS,
    made_of: S.MADE_OF,
    tent_forms: S.TENT_FORMS,
    production_kit: S.PRODUCTION_KIT,
    canon: S.CANON,
    colour_names: Object.fromEntries(Object.entries(S.CSS_NAMES).map(([k, n]) => [k, '#' + n.toString(16).padStart(6, '0')])),
  }
}

// ── write or check ──

const S = await load()
const commonRank = JSON.parse(readFileSync(join(CONTRACTS, 'common.schema.json'), 'utf8')).$defs.rank.pattern
if (S.RANK !== commonRank) {
  console.error(`schema.mjs: schema.ts RANK ${S.RANK} is not common.schema.json $defs.rank ${commonRank}`)
  process.exit(1)
}
const files = [[OUT.plan, text(planSchema(S))], [OUT.kit, text(kit(S))]]
let bad = 0
for (const [path, want] of files) {
  const name = relative(process.cwd(), path)
  const have = existsSync(path) ? readFileSync(path, 'utf8') : null
  if (check) {
    if (have === want) console.log(`✓ ${name} matches schema.ts`)
    else { bad++; console.error(`✗ ${name} ${have == null ? 'is missing' : 'differs from what schema.ts generates'}: run node production-tool/set-engine/scripts/schema.mjs and commit it`) }
  } else if (have !== want) { writeFileSync(path, want); console.log(`wrote ${name}`) }
  else console.log(`${name} unchanged`)
}
process.exit(bad ? 1 : 0)
