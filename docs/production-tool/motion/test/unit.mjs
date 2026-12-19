// Unit tests that need no browser: eases, keyframes, the validator. node test/unit.mjs
import { EASES, ease, keyed, stateAt, rng } from '../engine/timeline.js'
import { prepare, parseColor, LIMITS } from '../engine/spec.js'

let pass = 0, fail = 0
const ok = (cond, name, extra = '') => { if (cond) pass++; else { fail++; console.log('FAIL', name, extra) } }

// eases: start at 0, end at 1, finite everywhere; the ones that shouldn't overshoot don't
for (const [n, f] of Object.entries(EASES)) {
  ok(Math.abs(f(0)) < 1e-6 && Math.abs(f(1) - 1) < 1e-3, `ease ${n} ends`, `${f(0)} ${f(1)}`)
  let mono = true, prev = -1, finite = true
  for (let i = 0; i <= 200; i++) { const v = f(i / 200); if (!Number.isFinite(v)) finite = false; if (v < prev - 1e-9) mono = false; prev = v }
  ok(finite, `ease ${n} finite`)
  if (!['outBack', 'inBack', 'spring'].includes(n)) ok(mono, `ease ${n} monotonic`)
}
ok(ease('nonsense', 0.5) === EASES.outCubic(0.5), 'unknown ease falls back')
ok(ease('linear', 2) === 1 && ease('linear', -1) === 0, 'ease clamps')
// keyframes
const K = [[0, 0], [1, 10], [2, 10, 'linear'], [3, 0, 'linear']]
ok(keyed(K, -1) === 0 && keyed(K, 5) === 0, 'keys hold at ends')
ok(keyed(K, 1) === 10 && keyed(K, 1.5) === 10, 'keys hit values')
ok(Math.abs(keyed(K, 2.5) - 5) < 1e-9, 'linear segment')
// seeded numbers are the same every time
const a = rng(42), b = rng(42); ok([...Array(100)].every(() => a() === b()), 'rng repeats')
ok([...Array(1000)].map(rng(7)).every((v) => v >= 0 && v < 1), 'rng range')

// colours
ok(parseColor('#fff').v.join() === '255,255,255,1', 'colour #fff')
ok(parseColor('#E41E2B80').v[3] > 0.49 && parseColor('#E41E2B80').v[3] < 0.51, 'colour alpha')
ok(parseColor('red').e, 'colour names refused (only white, black, transparent)')
ok(parseColor('accent', { accent: [1, 2, 3, 1] }).v[0] === 1, 'palette colour')
ok(parseColor('#12345').e && parseColor(42).e && parseColor('').e, 'bad colours')

// the validator: a table of inputs and what must happen
const base = (layers, extra = {}) => ({ motion: 1, duration: 4, layers, ...extra })
const T = (o = {}) => ({ type: 'text', text: 'Hello', ...o })
const cases = [
  ['not an object', 'hello', { ok: false, check: 'not_json' }],
  ['array', [], { ok: false, check: 'not_a_spec' }],
  ['null', null, { ok: false, check: 'not_a_spec' }],
  ['no layers', { motion: 1 }, { ok: false, check: 'no_layers' }],
  ['empty layers', base([]), { ok: false, check: 'no_layers' }],
  ['good text', base([T()]), { ok: true, layers: 1, none: true }],
  ['unknown top field', base([T()], { colour: '#fff' }), { ok: true, check: 'unknown_field', level: 'warn' }],
  ['typo field suggests', base([T({ colour: '#fff' })]), { ok: true, check: 'unknown_field', msg: 'did you mean "color"' }],
  ['bad type', base([{ type: 'txt', text: 'a' }]), { ok: false, check: 'invalid_layer', msg: 'did you mean "text"' }],
  ['bad layer refused alone', base([T(), { type: 'rect', w: 'wide' }, T({ id: 'b' })]), { ok: true, layers: 2, check: 'invalid_layer' }],
  ['NaN-like', base([T({ size: Infinity })]), { ok: false, check: 'invalid_layer' }],
  ['string number', base([T({ size: '0.1' })]), { ok: false, check: 'invalid_layer' }],
  ['negative start', base([T({ start: -1 })]), { ok: false, check: 'invalid_layer' }],
  ['end before start', base([T({ start: 3, end: 2 })]), { ok: false, check: 'invalid_layer' }],
  ['end past card', base([T({ end: 9 })]), { ok: true, check: 'timing', level: 'warn' }],
  ['enter+exit squeezed', base([T({ end: 1, enter: { style: 'fade', dur: 1 }, exit: { style: 'fade', dur: 1 } })]), { ok: true, check: 'timing' }],
  ['bad enter style', base([T({ enter: 'explode' })]), { ok: false, check: 'invalid_layer' }],
  ['bad ease', base([T({ enter: { style: 'fade', ease: 'bouncy' } })]), { ok: false, check: 'invalid_layer' }],
  ['keys not increasing', base([T({ animate: { x: [[1, 0.5], [0.5, 0.2]] } })]), { ok: false, check: 'invalid_layer' }],
  ['keys out of range', base([T({ animate: { opacity: [[0, 0], [1, 5]] } })]), { ok: false, check: 'invalid_layer' }],
  ['key past card', base([T({ animate: { x: [[0, 0], [10, 1]] } })]), { ok: false, check: 'invalid_layer' }],
  ['unknown prop', base([T({ animate: { glow: [[0, 0]] } })]), { ok: true, check: 'unknown_field' }],
  ['rotY on text', base([T({ animate: { rotY: [[0, 0]] } })]), { ok: true, check: 'unknown_field' }],
  ['dup id', base([T({ id: 'a' }), T({ id: 'a' })]), { ok: true, layers: 1, check: 'dup_id' }],
  ['reserved id', base([T({ id: 'layer[3]' })]), { ok: false, check: 'reserved_id' }],
  ['empty text', base([T({ text: '\u200B\u200B ' })]), { ok: false, check: 'invalid_layer' }],
  ['text cut at limit', base([T({ text: 'x'.repeat(5000) })]), { ok: true, check: 'text_long' }],
  ['bad colour', base([T({ color: 'blue' })]), { ok: false, check: 'invalid_layer' }],
  ['palette colour', base([T({ color: 'ink' })], { palette: { ink: '#111111' } }), { ok: true, none: true }],
  ['bad palette', base([T()], { palette: { 'a b': '#111' } }), { ok: true, check: 'invalid_field' }],
  ['size odd', base([T()], { size: [1081, 1921] }), { ok: true, size: [1082, 1922] }],
  ['size too big', base([T()], { size: [3840, 3840] }), { ok: true, check: 'too_big', size: [1920, 1080] }],
  ['size float', base([T()], { size: [1920.5, 1080] }), { ok: true, check: 'invalid_field' }],
  ['fps', base([T()], { fps: 29.97 }), { ok: true, check: 'invalid_field' }],
  ['duration 0', base([T()], { duration: 0 }), { ok: true, check: 'invalid_field' }],
  ['duration huge', base([T()], { duration: 1e9 }), { ok: true, check: 'invalid_field' }],
  ['cover outside', base([T()], { cover: [3, 9] }), { ok: true, check: 'invalid_field' }],
  ['image no asset', base([{ type: 'image', src: 'logo' }]), { ok: false, check: 'invalid_layer' }],
  ['asset url refused', base([{ type: 'image', src: 'l' }], { assets: { l: 'https://example.com/x.png' } }), { ok: false, check: 'invalid_asset' }],
  ['asset js refused', base([T()], { assets: { l: 'javascript:alert(1)' } }), { ok: true, check: 'invalid_asset' }],
  ['logo3d needs text or shape', base([{ type: 'logo3d' }]), { ok: false, check: 'invalid_layer' }],
  ['particles over budget', base([{ type: 'particles', count: 4000 }, { type: 'particles', count: 4000, id: 'p2' }]), { ok: true, check: 'budget', layers: 1 }],
  ['particles colours', base([{ type: 'particles', colors: [] }]), { ok: false, check: 'invalid_layer' }],
  ['stops order', base([{ type: 'gradient', stops: [[0.5, '#fff'], [0.2, '#000']] }]), { ok: false, check: 'invalid_layer' }],
  ['too many layers', base([...Array(250)].map((_, i) => T({ id: 'l' + i }))), { ok: true, layers: LIMITS.layers, check: 'too_many' }],
  ['too many values', base([T()], { note: [...Array(250000)].map(() => 1) }), { ok: false, check: 'too_big' }],
  ['deep nesting', (() => { let o = {}; const r = o; for (let i = 0; i < 100000; i++) { o.a = {}; o = o.a } return base([T()], { note: r }) })(), { ok: false, check: 'too_big' }],
  ['prototype keys', JSON.parse('{"motion":1,"layers":[{"type":"text","text":"a","__proto__":{"x":5}}]}'), { ok: true, layers: 1 }],
  ['big string', 'x'.repeat(9e6), { ok: false, check: 'too_big' }],
  ['bidi in id quoted', base([T({ id: 'a\u202Eb' }), T({ id: 'a\u202Eb' })]), { ok: true, check: 'dup_id', msgNot: '\u202E' }],
  ['case upper', base([T({ text: 'straße', case: 'upper' })]), { ok: true, text: 'STRASSE' }],
]
for (const [name, input, want] of cases) {
  let r
  try { r = prepare(input) } catch (e) { ok(false, `validator ${name} threw`, e.message); continue }
  ok(r.ok === want.ok, `validator ${name}: ok`, JSON.stringify(r.issues.slice(0, 2)))
  if (want.check) ok(r.issues.some((i) => i.check === want.check && (!want.level || i.level === want.level)), `validator ${name}: issue ${want.check}`, JSON.stringify(r.issues.map((i) => i.check)))
  if (want.msg) ok(r.issues.some((i) => i.msg.includes(want.msg)), `validator ${name}: message`, JSON.stringify(r.issues.map((i) => i.msg)))
  if (want.msgNot) ok(r.issues.every((i) => !i.msg.includes(want.msgNot)), `validator ${name}: message is clean`)
  if (want.none) ok(r.issues.length === 0, `validator ${name}: no issues`, JSON.stringify(r.issues))
  if (want.layers !== undefined) ok(r.spec?.layers?.length === want.layers, `validator ${name}: layers`, r.spec?.layers?.length)
  if (want.size) ok(r.spec?.size?.join() === want.size.join(), `validator ${name}: size`, r.spec?.size)
  if (want.text) ok(r.spec?.layers?.[0]?.text === want.text, `validator ${name}: text`, r.spec?.layers?.[0]?.text)
  for (const i of r.issues) ok(['check', 'id', 'level', 'msg'].every((k) => typeof i[k] === 'string'), `validator ${name}: issue shape`)
}
// stateAt: a layer off screen is null; opacity stays in 0..1; enter at its start is invisible for fade
const P = prepare(base([T({ start: 1, end: 3, enter: { style: 'fade', dur: 0.5 }, exit: { style: 'fade', dur: 0.5 }, animate: { opacity: [[0, 0.5], [4, 1]] } })])).spec.layers[0]
ok(stateAt(P, 0.5) === null && stateAt(P, 3) === null, 'off screen is null')
ok(stateAt(P, 1).opacity === 0, 'fade starts at 0')
let inRange = true; for (let t = 1; t < 3; t += 0.01) { const o = stateAt(P, t).opacity; if (!(o >= 0 && o <= 1)) inRange = false } ok(inRange, 'opacity in range')
// prepare is pure: the same input gives the same output
const S1 = JSON.stringify(prepare(base([T(), { type: 'particles', seed: 3 }])))
ok(S1 === JSON.stringify(prepare(base([T(), { type: 'particles', seed: 3 }]))), 'prepare is deterministic')
// round 1 of the authoring test: outlines unfilled, logo weight, particle variety, wipe directions
{
  const L = (o) => prepare(base([o])).spec.layers[0]
  ok(L({ type: 'ellipse', stroke: { color: '#ffffff', width: 0.01 } }).color[3] === 0, 'stroke-only ellipse has no fill')
  ok(L({ type: 'rect', stroke: { color: '#ffffff', width: 0.01 } }).color[3] === 0, 'stroke-only rect has no fill')
  ok(L({ type: 'rect', stroke: { color: '#ffffff', width: 0.01 }, color: '#112233' }).color[2] === 0x33, 'stroke with color keeps the fill')
  ok(L({ type: 'rect' }).color.join() === '255,255,255,1', 'plain rect is white')
  ok(L({ type: 'logo3d', text: 'AB' }).weight === 700, 'logo3d weight defaults to 700')
  ok(L({ type: 'logo3d', text: 'AB', weight: 449 }).weight === 400, 'logo3d weight rounds to 100s')
  ok(prepare(base([{ type: 'logo3d', text: 'AB', weight: 950 }])).spec.layers.length === 0, 'logo3d weight out of range is refused')
  ok(L({ type: 'particles' }).vary === 0.6 && L({ type: 'particles', vary: 0 }).vary === 0, 'particles vary')
}
{
  const { MOVES } = await import('../engine/timeline.js')
  ok(MOVES['wipe-left'](0.5).clip.side === 'right' && MOVES['wipe-right'](0.5).clip.side === 'left', 'wipe-left reveals from the right (edge moves left)')
  ok(MOVES['slide-left'](0).dx > 0, 'slide-left starts on the right')
}
console.log(JSON.stringify({ unit: { pass, fail } }))
process.exit(fail ? 1 : 0)
