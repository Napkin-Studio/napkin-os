// integrity.ts over the examples, and over broken copies of the overhaul scenario.
import { describe, expect, it } from 'vitest'
import { integrity, linkRuleFor, type Doc, type Entity } from '../src/index'
import { makesLoop } from '../src/integrity'
import { example, id } from './fixtures'

const ad = () => structuredClone(example<Doc>('document.ad.json'))
const first = (d: Doc, map: keyof Doc) => Object.values(d[map] as Record<string, Entity>)[0]
const find = (d: Doc, map: keyof Doc, f: (e: Entity) => boolean) => Object.values(d[map] as Record<string, Entity>).find(f)!
const add = (d: Doc, map: keyof Doc, e: Record<string, unknown>) => {
  (d[map] as Record<string, unknown>)[e.id as string] = { v: 1, field_v: {}, ...e }
}

describe('integrity', () => {
  it('passes the examples', () => {
    expect(integrity(example<Doc>('document.json'))).toEqual([])
    expect(integrity(ad())).toEqual([])
  })

  const broken: [string, (d: Doc) => void, RegExp][] = [
    ['a link not in linkRule', (d) => { const l = first(d, 'links'); l.from = { kind: 'video', id: first(d, 'videos').id }; l.to = { kind: 'script', id: first(d, 'scripts').id }; l.role = 'renders' }, /A video does not feed a script as renders/],
    ['two drives links into one storyboard', (d) => {
      const sb = first(d, 'storyboards').id
      add(d, 'scripts', { id: id('script', 9), title: 'Other', target_s: 15 })
      add(d, 'links', { id: id('link', 90), from: { kind: 'script', id: id('script', 9) }, to: { kind: 'storyboard', id: sb }, role: 'drives' })
    }, /2 drives links into storyboard/],
    ['two links of one role on one port', (d) => {
      const l = find(d, 'links', (x) => x.role === 'lighting')
      add(d, 'links', { ...structuredClone(l), id: id('link', 91) })
    }, /2 links of one role on one port/],
    ['a duplicate ref name', (d) => { const r = first(d, 'refs'); add(d, 'refs', { ...structuredClone(r), id: id('ref', 99) }) }, /is also refs/],
    ['a palette ref without swatches', (d) => { delete find(d, 'refs', (r) => r.role === 'palette').swatches }, /palette ref holds swatches/],
    ['an image role without an asset', (d) => { delete find(d, 'refs', (r) => r.role === 'character').asset }, /character ref holds asset/],
    ['a beat past its shot', (d) => { first(d, 'beats').at_s = 29.5 }, /past the end/],
    ['a 1 s window', (d) => { find(d, 'reviews', (r) => !!r.window).window = { from_s: 2, to_s: 3 } }, /at least 2 s/],
    ['a window across a cut', (d) => { find(d, 'reviews', (r) => !!r.window).window = { from_s: 4, to_s: 7 } }, /crosses a cut/],
    ['an orphan size', (d) => { first(d, 'sizes').set_id = id('fset', 99) }, /orphan size/],
    ['an ask without its job', (d) => { find(d, 'asks', (a) => !!a.job_id).job_id = id('job', 999) }, /its job .* is not in the document/],
    ['text in both a scene and a shot', (d) => {
      const s = find(d, 'shots', (x) => typeof x.action === 'string' && (x.action as string).length > 12 && !!x.scene_id)
      d.scenes[s.scene_id as string].text = `before ${s.action as string} after`
    }, /text has one owner/],
    ['a bad rank', (d) => { first(d, 'shots').rank = 'a0' + '0' }, /not an order key/],
    ['a key that is not its id', (d) => { first(d, 'boards').id = id('board', 99) }, /not its key/],
    // A key link (owner 2026-10-15): the whole character, one link per key and target.
    ['a key link whose key is gone', (d) => {
      add(d, 'links', { id: id('link', 92), from: { kind: 'key', id: id('key', 99) }, to: { kind: 'script', id: first(d, 'scripts').id }, role: 'character' })
    }, /its key .* is not in the document/],
    ['two links from one key into one node', (d) => {
      const k = find(d, 'keys', (x) => x.key === 'maya').id
      for (const n of [93, 94]) add(d, 'links', { id: id('link', n), from: { kind: 'key', id: k }, to: { kind: 'script', id: first(d, 'scripts').id }, role: 'character' })
    }, /2 links of one role on one port/],
  ]
  broken.push(
    // A text on the canvas as a link end (owner 2026-10-16, README item 20).
    ['a text link whose text is gone', (d) => {
      add(d, 'links', { id: id('link', 96), from: { kind: 'text', id: id('text', 99) }, to: { kind: 'script', id: first(d, 'scripts').id }, role: 'note' })
    }, /its text .* is not in the document/],
    ['a text feeding a text', (d) => {
      (d as Record<string, unknown>).texts = {}
      for (const n of [97, 98]) add(d, 'texts', { id: id('text', n), node: `own_text_${n}`, words: 'Rain' })
      add(d, 'links', { id: id('link', 97), from: { kind: 'text', id: id('text', 97) }, to: { kind: 'text', id: id('text', 98) }, role: 'note' })
    }, /A text cannot feed a text/],
  )
  for (const [name, mutate, want] of broken) {
    it(`refuses ${name}`, () => {
      const d = ad()
      mutate(d)
      expect(integrity(d).join('\n')).toMatch(want)
    })
  }

  it('passes a text linked into a script as a note, and a document with no texts map', () => {
    const d = ad()
    // A document made before texts existed has no texts map: it still passes.
    delete (d as Record<string, unknown>).texts
    expect(integrity(d)).toEqual([])
    ;(d as Record<string, unknown>).texts = {}
    add(d, 'texts', { id: id('text', 1), node: 'own_text_1', words: 'Rain on the window.' })
    add(d, 'links', { id: id('link', 99), from: { kind: 'text', id: id('text', 1) }, to: { kind: 'script', id: first(d, 'scripts').id }, role: 'note' })
    expect(integrity(d)).toEqual([])
  })

  // features/pt-link-anything.clan: a Film feeds a script, a storyboard, a film or a sketch area; a note, text or document one
  // shot; a brief a sketch area. A Film into the storyboard that renders it is a loop.
  it('passes a Film as an input, a text and a document into one shot, and a brief into a sketch area', () => {
    const d = ad()
    const film = first(d, 'videos')
    add(d, 'videos', { ...structuredClone(film), id: id('video', 77) })
    ;(d as Record<string, unknown>).texts = {}
    add(d, 'texts', { id: id('text', 2), node: 'own_text_2', words: 'Low sun.' })
    const shot = first(d, 'shots').id
    const sketch = first(d, 'sketches').id
    add(d, 'links', { id: id('link', 81), from: { kind: 'video', id: film.id }, to: { kind: 'sketch', id: sketch }, role: 'input' })
    add(d, 'links', { id: id('link', 82), from: { kind: 'video', id: film.id }, to: { kind: 'video', id: id('video', 77) }, role: 'input' })
    add(d, 'links', { id: id('link', 83), from: { kind: 'text', id: id('text', 2) }, to: { kind: 'shot', id: shot }, role: 'note' })
    add(d, 'links', { id: id('link', 84), from: { kind: 'document', id: first(d, 'documents').id }, to: { kind: 'shot', id: shot }, role: 'context' })
    const brief = Object.values(d.briefs ?? {})[0] as Entity | undefined
    if (brief) add(d, 'links', { id: id('link', 85), from: { kind: 'brief', id: brief.id }, to: { kind: 'sketch', id: sketch }, role: 'brief' })
    expect(integrity(d)).toEqual([])
  })

  it('refuses a Film into a shot, and a Film into the storyboard that renders it (a loop)', () => {
    const d = ad()
    const film = first(d, 'videos').id
    add(d, 'links', { id: id('link', 86), from: { kind: 'video', id: film }, to: { kind: 'shot', id: first(d, 'shots').id }, role: 'input' })
    expect(integrity(d).join('\n')).toMatch(/A video feeds only a script, a storyboard, a video, a sketch area or a radio ad/)
    const e = ad()
    const renders = find(e, 'links', (l) => l.role === 'renders') as unknown as { from: { id: string }; to: { id: string } }
    add(e, 'links', { id: id('link', 87), from: { kind: 'video', id: renders.to.id }, to: { kind: 'storyboard', id: renders.from.id }, role: 'input' })
    expect(integrity(e).join('\n')).toMatch(/makes a loop/)
  })

  it('passes a key link: the whole character into a script', () => {
    const d = ad()
    const k = find(d, 'keys', (x) => x.key === 'maya').id
    add(d, 'links', { id: id('link', 95), from: { kind: 'key', id: k }, to: { kind: 'script', id: first(d, 'scripts').id }, role: 'character' })
    expect(integrity(d)).toEqual([])
  })

  // A Film may feed a script, a storyboard, a film or a sketch area (features/pt-link-anything.clan): the loop check
  // refuses one into the storyboard that renders it, or the script that drives that storyboard.
  it('finds a loop', () => {
    const links = [
      { from: { kind: 'script', id: 'a' }, to: { kind: 'storyboard', id: 'b' } },
      { from: { kind: 'storyboard', id: 'b' }, to: { kind: 'video', id: 'c' } },
    ]
    expect(makesLoop(links, { kind: 'video', id: 'c' }, { kind: 'script', id: 'a' })).toBe(true)
    expect(makesLoop(links, { kind: 'script', id: 'a' }, { kind: 'video', id: 'd' })).toBe(false)
  })

  it('linkRuleFor agrees with examples/links.json', () => {
    const { cases } = example<{ cases: { from: string; to: string; role: string; ok: boolean; board_purpose?: string; media_kind?: string }[] }>('links.json')
    for (const c of cases) expect([c.from, c.to, c.role, 'rule' in linkRuleFor(c.from, c.to, c.role, c.board_purpose, c.media_kind)]).toEqual([c.from, c.to, c.role, c.ok])
  })

  // Video and audio files (features/pt-media-inputs.clan): the media example passes; an audio file as motion, a link to a
  // media file that is not there, and a link into a media file are refused.
  it('checks media links by the file kind', () => {
    const d = structuredClone(example<Doc>('document.media.json'))
    expect(integrity(d)).toEqual([])
    const links = d.links as Record<string, Entity & { role: string; from: { kind: string; id: string }; to: { kind: string; id: string } }>
    const track = Object.values(links).find((l) => l.role === 'track')!
    track.role = 'motion'
    expect(integrity(d).join(' ')).toMatch(/audio file does not feed a script as motion/)
    track.role = 'track'
    track.from.id = 'media_01K7A0000000000000000000ZZ'
    expect(integrity(d).join(' ')).toMatch(/is not in the document/)
    expect(linkRuleFor('script', 'media', 'input')).toEqual({ refused: 'Nothing feeds a media file: it is an input only.' })
  })
})

// Layer stacks (features/delayering.clan): every layer in a stack that is there, every stack an owner names there,
// ranks valid and keys their ids, like every map.
describe('integrity of layer stacks', () => {
  const layered = () => structuredClone(example<Doc>('document.layers.json'))
  const d0 = layered() as unknown as Record<string, Record<string, Entity>>
  it('passes the layered example', () => {
    expect(integrity(layered())).toEqual([])
  })
  const cases: [string, (d: Record<string, Record<string, Entity>>) => void, RegExp][] = [
    ['a layer whose stack is gone', (d) => { Object.values(d.stack_layers)[0].stack_id = 'lstack_01JF8Z6Q000000000000000ZZZ' }, /stack_layers\[.*its stack .* is not in the document/],
    ['a frame whose stack is gone', (d) => { delete d.layer_stacks[Object.values(d.frames).find((f) => f.stack_id)!.stack_id as string] }, /frames\[.*its stack/],
    ['a master whose stack is gone', (d) => { (Object.values(d.format_sets)[0].master as Record<string, unknown>).stack_id = 'lstack_01JF8Z6Q000000000000000ZZZ' }, /master: its stack/],
    ['a relaid size whose stack is gone', (d) => { (Object.values(d.sizes).find((z) => z.placed)!.placed as Record<string, unknown>).stack_id = 'lstack_01JF8Z6Q000000000000000ZZZ' }, /placed: its stack/],
    ['a layer with a bad rank', (d) => { Object.values(d.stack_layers)[0].rank = 'a00' }, /stack_layers\[.*not an order key/],
    ['a layer whose key is not its id', (d) => { Object.values(d.stack_layers)[0].id = 'layer_01JF8Z6Q000000000000000ZZZ' }, /stack_layers\[.*not its key/],
  ]
  for (const [name, mutate, want] of cases) {
    it(`refuses ${name}`, () => {
      const d = structuredClone(d0)
      mutate(d)
      expect(integrity(d as unknown as Doc).join('\n')).toMatch(want)
    })
  }
})

// A set's references (features/set-contracts.clan): check.py set_rules refuses the same three examples.
describe('integrity: sets', () => {
  it('passes the set example', () => {
    expect(integrity(example<Doc>('document.set.json'))).toEqual([])
  })
  for (const [name, want] of [
    ['document.set-missing-art-ref', /sets\[set_\w+\]\.items\[\w+\]: its picture ref_\w+ is not in refs/],
    ['document.set-camera-attach-missing', /sets\[set_\w+\]\.cameras\[\w+\]: it rides \w+/],
    ['document.set-view-missing-ref', /sets\[set_\w+\]\.views\[\w+\]: its still ref_\w+ is not in refs/],
  ] as const) {
    it(`refuses ${name}`, () => {
      expect(integrity(example<Doc>(`invalid/${name}.json`)).join('\n')).toMatch(want)
    })
  }
})
