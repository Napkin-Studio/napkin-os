// Sound in the document (features/audio-studio.clan): what the store refuses, patches that never conflict but on one
// leaf, and the pure functions: words, a radio ad's arrangement, the two mixes, and what is left to make.
import { describe, expect, it } from 'vitest'
import {
  arrangeRadio, filmLayers, integrity, leafProblem, linkRuleFor, LocalPatchBus, outstanding, problems, radioLayers, sameWords, spokenSeconds, staleCue,
  type CueLike, type Doc, type SoundDoc,
} from '../src/index'
import { example, id, sha, store } from './fixtures'

const audio = () => structuredClone(example<Doc>('document.audio.json')) as unknown as Doc & Record<string, Record<string, Record<string, unknown>>>
const cueId = (n: string) => `cue_01K7D${'0'.repeat(19)}${n}`

describe('integrity of sound', () => {
  it('passes the example, and documents with no sound', () => {
    expect(integrity(audio())).toEqual([])
    expect(problems(example('document.media.json'))).toEqual([])
  })
  const cases: [string, (d: ReturnType<typeof audio>) => void, RegExp][] = [
    ['a cue whose film is gone', (d) => { d.videos = {}; d.links = {} }, /audio_cues\[.*its video .* is not in the document/],
    ['a cue whose radio ad is gone', (d) => { delete (d as Record<string, unknown>).radios; d.links = {} }, /audio_cues\[.*its radio .* is not in the document/],
    ['a voice in use taken out', (d) => { d.voices = {} }, /its voice .* is not in the document/],
    ['a take of another cue picked', (d) => { d.audio_cues[cueId('C1')].pick = d.audio_cues[cueId('C2')].pick }, /pick names .* not one of its takes/],
    ['a take whose cue is gone', (d) => { delete d.audio_cues[cueId('C1')] }, /audio_takes\[.*its cue .* is not in the document/],
    ['a film cue with no time', (d) => { delete d.audio_cues[cueId('C1')].at_s }, /a film's cue has a time/],
    ['a file that is not there', (d) => { d.media = {}; d.links = {} }, /its file .* is not an audio file/],
    ['a bad order key', (d) => { d.audio_cues[cueId('C1')].order_key = 'a00' }, /order_key "a00" is not an order key/],
    ['a cue whose key is not its id', (d) => { d.audio_cues[cueId('C1')].id = cueId('C9') }, /audio_cues\[.*not its key/],
  ]
  for (const [name, mutate, want] of cases) {
    it(`refuses ${name}`, () => {
      const d = audio()
      mutate(d)
      expect(integrity(d).join('\n')).toMatch(want)
    })
  }
  it('takes a script, a brief, a Brand Clan, films and audio files into a radio ad, and nothing out of it', () => {
    for (const [from, role, kind] of [['script', 'drives'], ['brief', 'brief'], ['brand_clan', 'brand'], ['video', 'input'], ['media', 'track', 'audio']]) {
      expect(linkRuleFor(from, 'radio', role, undefined, kind), from).toHaveProperty('rule')
    }
    expect(linkRuleFor('media', 'radio', 'track', undefined, 'video')).toHaveProperty('refused')
    for (const to of ['video', 'script', 'format_set']) expect(linkRuleFor('radio', to, 'input')).toEqual({ refused: 'Nothing is made from a radio ad yet: no link leaves it.' })
  })
})

describe('sound through the bus', () => {
  it('a mix is written leaf by leaf, a cue\'s pick whole', () => {
    for (const p of ['mix/target', 'mix/music_under_db', 'mix/effects_under_db', 'mix/buses/voice/gain_db', 'mix/buses/native/muted']) expect(leafProblem('videos', p), p).toBeNull()
    for (const p of ['mix', 'mix/buses', 'mix/buses/voice', 'mix/lufs', 'mix/buses/crowd/gain_db']) expect(leafProblem('videos', p), p).not.toBeNull()
    expect(leafProblem('audio_cues', 'pick')).toBeNull()
    expect(leafProblem('audio_cues', 'pick/current')).toMatch(/set whole/)
    expect(leafProblem('audio_takes', 'check/ok')).toMatch(/set whole/)
  })

  it('two people at once conflict only on the same leaf', async () => {
    const s = store()
    await s.create({ person: { id: 'p_maya001', handle: 'maya', tenant_id: '5b6f3c1e-9d2a-5c4b-8e7f-0a1b2c3d4e5f' }, title: 'Harbour Tea' })
    const bus = new LocalPatchBus(s)
    const video = id('video', 5)
    const cue = id('cue', 1)
    const made = await bus.apply({ why: { action: 'create sound' }, patches: [
      { op: 'create', entity: 'videos', id: video, value: { title: 'Film', ratio: '16:9', timeline: {} }, base_version: 0 },
      { op: 'create', entity: 'audio_cues', id: cue, value: { owner: { kind: 'video', id: video }, kind: 'line', text: 'Tea first.', order_key: 'a0', at_s: 1 }, base_version: 0 },
    ] })
    expect(made.refused).toEqual([])
    const set = (entity: 'videos' | 'audio_cues', path: string, value: unknown) => bus.apply({ why: { action: `set ${path}` }, patches: [{ op: 'set', entity, id: entity === 'videos' ? video : cue, path, value, base_version: 1 }] })
    expect((await set('videos', 'mix/buses/voice/gain_db', 2)).applied).toBe(true)
    expect((await set('videos', 'mix/buses/music/gain_db', -3)).applied).toBe(true)
    expect((await set('videos', 'mix/buses/voice/muted', true)).applied).toBe(true)
    expect((await set('videos', 'mix/buses/voice/gain_db', 5)).conflicts).toMatchObject([{ path: 'mix/buses/voice/gain_db', current: 2 }])
    expect((await set('audio_cues', 'gain_db', -2)).applied).toBe(true)
    expect((await set('audio_cues', 'text', 'Tea, first.')).applied).toBe(true)
    expect((await set('audio_cues', 'gain_db', 1)).conflicts).toHaveLength(1)
    expect(bus.doc().videos[video].mix).toEqual({ buses: { voice: { gain_db: 2, muted: true }, music: { gain_db: -3 } } })
    // The last level taken away takes the mix with it.
    const v = bus.doc().videos[video].v
    await bus.apply({ why: { action: 'reset mix' }, patches: ['voice/gain_db', 'voice/muted', 'music/gain_db'].map((p) => ({ op: 'set' as const, entity: 'videos' as const, id: video, path: `mix/buses/${p}`, value: null, base_version: v })) })
    expect(bus.doc().videos[video].mix).toBeUndefined()
    // A take that names no cue never lands.
    const lost = await bus.apply({ why: { action: 'render' }, patches: [{ op: 'create', entity: 'audio_takes', id: id('atk', 1), base_version: 0, value: { cue_id: id('cue', 9), asset: sha(1), duration_s: 1, model: 'eleven_v4', performed: 'x', words: 'x', how: 'made' } }] })
    expect(lost.applied).toBe(false)
    expect(lost.refused[0].message).toMatch(/its cue .* is not in the document/)
  })
})

describe('sameWords', () => {
  const yes: [string, string][] = [
    ['The first cup of the day.', '[softly] The FIRST cup... of the day!'],
    ["Don't wait, it's ready", '[laughs] DON’T wait — it’s ready'],
    ['Harbour Tea. Well-known since 1904.', 'Harbour Tea: well known, since 1904'],
    ['Only 1,000 left', 'only 1000 LEFT'],
    ['', '[sighs]'],
    ['Café crème', 'CAFÉ crème'],
  ]
  const no: [string, string][] = [
    ['The first cup of the day.', 'The first cup of day.'],
    ['Buy one', 'Buy one now'],
    ['Only €3.50', 'Only €350'],
    ['Only 3.50', 'Only 3 50'],
    ['50% off', '50 off'],
    ['First light', 'light first'],
  ]
  for (const [a, b] of yes) it(`${a} = ${b}`, () => expect(sameWords(a, b)).toBe(true))
  for (const [a, b] of no) it(`${a} ≠ ${b}`, () => expect(sameWords(a, b)).toBe(false))
  it('a take is out of date when it said other words, not when it was only punctuated', () => {
    expect(staleCue({ text: 'Tea first!' }, { words: 'Tea, first.' })).toBe(false)
    expect(staleCue({ text: 'Tea last.' }, { words: 'Tea, first.' })).toBe(true)
  })
})

describe('spokenSeconds', () => {
  it('is 2.6 words a second, numbers and web addresses slower', () => {
    expect(spokenSeconds('one two three four five six seven eight nine ten eleven twelve thirteen')).toBe(5)
    expect(spokenSeconds('call 1800 400 500')).toBeGreaterThan(spokenSeconds('call any time now') * 2)
    expect(spokenSeconds('harbourtea.example')).toBeGreaterThan(spokenSeconds('harbour tea'))
    expect(spokenSeconds('[softly] tea')).toBe(spokenSeconds('tea'))
    expect(spokenSeconds(' ')).toBe(0)
  })
})

// ── a radio ad ──────────────────────────────────────────────────────────────

const RADIO = id('rad', 1)
const owner = { kind: 'radio' as const, id: RADIO }
type Row = Partial<CueLike> & { kind: CueLike['kind']; take?: number }
/** A radio ad of `length` with these cues in order; `take` gives a cue a picked take that long. */
function radio(length: number, rows: Row[], extra: Partial<SoundDoc> = {}): SoundDoc {
  const d: Required<Pick<SoundDoc, 'audio_cues' | 'audio_takes' | 'radios'>> & SoundDoc = { radios: { [RADIO]: { id: RADIO, length_s: length } }, audio_cues: {}, audio_takes: {}, ...extra }
  rows.forEach(({ take, ...r }, i) => {
    const c: CueLike = { id: id('cue', i + 1), v: 1, owner, text: 'words', order_key: `a${i}`, ...r }
    if (take !== undefined) {
      c.pick = id('atk', i + 1)
      d.audio_takes[c.pick] = { id: c.pick, v: 1, cue_id: c.id, asset: sha(i + 1), duration_s: take, words: c.text }
    }
    d.audio_cues[c.id] = c
  })
  return d
}
const line = (take: number, r: Partial<Row> = {}): Row => ({ kind: 'line', take, ...r })

describe('arrangeRadio', () => {
  it('places each cue after the one before it, with a breath between sounds', () => {
    const p = arrangeRadio(radio(30, [line(4), { kind: 'sfx', take: 1 }, line(5)]), RADIO)
    expect(p.items.map((i) => [i.at_s, i.length_s])).toEqual([[0, 4], [4.35, 1], [5.7, 5]])
    expect(p).toMatchObject({ length_s: 30, ends_s: 10.7, over_s: 0, speed: 1, fitted: 'as_is' })
  })

  it('a line with no take lasts about as long as its words, and says so', () => {
    const p = arrangeRadio(radio(30, [{ kind: 'line', text: 'one two three four five six seven eight nine ten eleven twelve thirteen' }, line(2)]), RADIO)
    expect(p.items[0]).toMatchObject({ length_s: 5, estimated: true })
    expect(p.items[1]).toMatchObject({ at_s: 5.35, estimated: false })
  })

  it('what is under does not hold up the next; a bed plays to the end or to the next one of its kind', () => {
    const p = arrangeRadio(radio(20, [
      { kind: 'music', under: true, take: 60 }, { kind: 'ambience', under: true, take: 3 }, line(4), { kind: 'sfx', under: true, take: 2 }, line(4),
      { kind: 'music', under: true, take: 5 }, line(3),
    ]), RADIO)
    expect(p.items.map((i) => [i.kind, i.at_s, i.length_s])).toEqual([
      ['music', 0, 8.35], ['ambience', 0, 20], ['line', 0, 4], ['sfx', 4, 2], ['line', 4.35, 4], ['music', 8.35, 11.65], ['line', 8.7, 3],
    ])
  })

  it('a pause waits, and takes the place of the breath', () => {
    const p = arrangeRadio(radio(20, [line(2), { kind: 'pause', length_s: 1.5 }, line(2), { kind: 'pause' }, line(1)]), RADIO)
    expect(p.items.map((i) => [i.at_s, i.length_s])).toEqual([[0, 2], [2, 1.5], [3.5, 2], [5.5, 0.6], [6.1, 1]])
  })

  it('a cue with a time of its own starts there, and what follows goes on from it; speech never overlaps', () => {
    const p = arrangeRadio(radio(20, [line(2), line(2, { at_s: 10 }), line(2), line(2, { at_s: 5 })]), RADIO)
    expect(p.items.map((i) => i.at_s)).toEqual([0, 10, 12.35, 14.35])
  })

  it('closes the gaps first, only as far as it must', () => {
    const p = arrangeRadio(radio(10, [line(3), { kind: 'pause', length_s: 1 }, line(2.7), line(3)]), RADIO)
    expect(p.fitted).toBe('gaps')
    expect(p.items[1].length_s).toBe(1)
    expect(p.speed).toBe(1)
    expect(p.over_s).toBe(0)
    expect(p.ends_s).toBeCloseTo(10, 2)
  })

  it('then the pauses', () => {
    const p = arrangeRadio(radio(10, [line(3), { kind: 'pause', length_s: 1 }, line(3), line(3.3)]), RADIO)
    expect(p.fitted).toBe('pauses')
    expect(p.items[1].length_s).toBeGreaterThan(0.2)
    expect(p.items[1].length_s).toBeLessThan(1)
    expect(p.items.filter((i) => i.kind === 'line').map((i) => i.length_s)).toEqual([3, 3, 3.3])
    expect(p.ends_s).toBeCloseTo(10, 2)
  })

  it('then up to 6% faster, no more than it needs', () => {
    const p = arrangeRadio(radio(10, [line(5), line(5.2)]), RADIO)
    expect(p.fitted).toBe('speed')
    expect(p.speed).toBeGreaterThan(1.02)
    expect(p.speed).toBeLessThanOrEqual(1.06)
    expect(p.over_s).toBe(0)
    expect(p.ends_s).toBeLessThanOrEqual(10.005)
    expect(p.ends_s).toBeGreaterThan(9.98)
  })

  it('and says by how much it is still over, with every word there', () => {
    const p = arrangeRadio(radio(10, [line(6), line(6)]), RADIO)
    expect(p).toMatchObject({ fitted: 'over', speed: 1.06 })
    expect(p.over_s).toBeCloseTo(12 / 1.06 + 0.08 - 10, 2)
    expect(p.items.every((i) => i.length_s >= 5.66)).toBe(true)
  })

  it('an empty ad, and one that is not there, are nothing', () => {
    expect(arrangeRadio(radio(30, []), RADIO)).toEqual({ items: [], length_s: 30, ends_s: 0, over_s: 0, speed: 1, fitted: 'as_is' })
    expect(arrangeRadio({}, RADIO).items).toEqual([])
  })
})

describe('the mixes', () => {
  it('a film: its cues at their ad time with its levels, clips and tracks left to the timeline', () => {
    const d = example<SoundDoc>('document.audio.json')
    const film = Object.keys(d.videos!)[0]
    expect(filmLayers(d, film)).toEqual({
      target: { i: -23, tp: -1 }, musicUnderDb: -14, effectsUnderDb: -8,
      buses: { native: { gainDb: -6 }, music: { muted: false, gainDb: -2 } },
      layers: [
        { id: cueId('C3'), bus: 'music', asset: `sha256:${'d'.repeat(64)}`, atS: 0, inS: 0, outS: 15, gainDb: 0, fadeInS: 0.5, fadeOutS: 1.5 },
        { id: cueId('C2'), bus: 'effects', asset: `sha256:${'c'.repeat(64)}`, atS: 0.4, inS: 0, outS: 1.2, gainDb: -3, fadeOutS: 0.2 },
        { id: cueId('C1'), bus: 'voice', asset: `sha256:${'b'.repeat(64)}`, atS: 1.5, gainDb: 0 },
      ],
    })
  })

  it('a film with no mix is online at the default levels; a muted cue and one with no sound are not layers; a short bed loops', () => {
    const V = id('video', 1)
    const film = { kind: 'video' as const, id: V }
    const d = radio(30, [line(2, { owner: film, at_s: 1, length_s: 1 }), line(2, { owner: film, at_s: 4, muted: true }), { kind: 'line', owner: film, at_s: 6 },
      { kind: 'ambience', owner: film, at_s: 2, length_s: 10, take: 4 }], { videos: { [V]: { id: V } } })
    const mix = filmLayers(d, V)
    expect(mix).toMatchObject({ target: { i: -14, tp: -1 }, musicUnderDb: -12, effectsUnderDb: -8 })
    expect(mix).not.toHaveProperty('buses')
    // A line's length never cuts its take.
    expect(mix.layers).toEqual([
      { id: id('cue', 1), bus: 'voice', asset: sha(1), atS: 1, gainDb: 0 },
      { id: id('cue', 4), bus: 'effects', asset: sha(4), atS: 2, loopToS: 12, gainDb: 0 },
    ])
  })

  it('a radio ad: where the arrangement puts each cue, its tracks under it, at the radio level', () => {
    const M = id('media', 1)
    const L = id('link', 1)
    const d = radio(10, [{ kind: 'music', under: true, take: 4, gain_db: -3 }, line(5), { kind: 'line' , text: '' }, line(5.2), { kind: 'sfx', under: true, media_id: M }], {
      media: { [M]: { id: M, kind: 'audio', asset: sha(50), duration_s: 30 } },
      links: { [L]: { id: L, from: { kind: 'media', id: M }, to: { kind: 'radio', id: RADIO }, role: 'track', start_s: 2, gain_db: -10 } },
    })
    const plan = arrangeRadio(d, RADIO)
    const mix = radioLayers(d, RADIO)
    expect(mix.target).toEqual({ i: -16, tp: -1 })
    const at = (c: string) => mix.layers.find((l) => l.id === c)!
    expect(at(id('cue', 1))).toMatchObject({ bus: 'music', atS: 0, gainDb: -3, loopToS: 10 })
    expect(at(id('cue', 2))).toEqual({ id: id('cue', 2), bus: 'voice', asset: sha(2), atS: 0, gainDb: 0, speed: plan.speed })
    expect(at(id('cue', 4)).atS).toBe(plan.items[3].at_s)
    expect(at(id('cue', 3))).toBeUndefined()
    expect(at(L)).toEqual({ id: L, bus: 'music', asset: sha(50), atS: 2, inS: 0, outS: 8, gainDb: -10 })
    expect(mix.layers.filter((l) => l.speed).every((l) => l.bus === 'voice')).toBe(true)
    // One the person said something of waits for a cue to place it (features/audio-inputs.clan).
    d.links![L].about = 'Under the last line'
    expect(radioLayers(d, RADIO).layers.some((l) => l.id === L)).toBe(false)
  })

  it('no speed when the ad fits', () => {
    expect(radioLayers(radio(30, [line(4)]), RADIO).layers[0]).not.toHaveProperty('speed')
  })
})

describe('outstanding', () => {
  it('names each cue that still needs something, once, in order', () => {
    const d = radio(30, [
      line(2), { kind: 'line', text: 'No voice yet' }, { kind: 'line', text: 'No take yet', voice_id: id('vce', 1) }, line(2, { text: 'New words' }), line(2),
      line(2), { kind: 'sfx', text: '' }, { kind: 'pause' }, { kind: 'music', muted: true }, { kind: 'sfx', media_id: id('media', 1) },
    ])
    d.audio_takes![id('atk', 4)].words = 'Old words'
    d.audio_takes![id('atk', 5)].check = { ok: false }
    delete d.audio_cues![id('cue', 6)].pick
    expect(outstanding(d, owner).map((o) => [o.cue_id, o.why])).toEqual([
      [id('cue', 2), 'voice'], [id('cue', 3), 'take'], [id('cue', 4), 'stale'], [id('cue', 5), 'check'], [id('cue', 6), 'pick'], [id('cue', 7), 'words'],
    ])
  })
})
