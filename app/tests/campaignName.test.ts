// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// One campaign's name in every file it downloads (features/campaign-name-exports.clan, Phase 1). A brief named
// "Glenmore 12 relaunch" is spun off into a research, the research into an Ideation board, the board into a deck,
// and a film is made; every export name each tool gives must carry the same name. Before, the chain downloaded
// "campaign-research.pdf", "Ideation-board.pdf" and "napkin-media.zip" whenever an app's own name field was empty.
// Each tool's rule is read out of its page as it ships (the same way templates.test.ts does), Production's from its
// source; the spin-off titles are the shell's own (docTitle.ts spinoffTitle).

import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import vm from 'node:vm'
import { spinoffTitle } from '../src/shell/docTitle'
import { fileSafe, zipName } from '../../production-tool/web/src/media/fileSafe'
import { libraryName } from '../../production-tool/web/src/projects/libraryName'
import { filmTabTitle } from '../../production-tool/web/src/ui/shell/nameParts'

let root = new URL('.', import.meta.url)
while (!existsSync(new URL('package.json', root))) root = new URL('..', root)
const page = (rel: string) => readFileSync(new URL(`templates/${rel}`, root), 'utf8')
const BRIEF = page('brief-maker/index.html')
const RESEARCH = page('campaign-research/index.html')
const IDEATION = page('ideation/index.html')
const DECK = page('deck-maker/index.html')

function balanced(src: string, start: number): number {
  let depth = 0
  for (let i = start; i < src.length; i++) {
    const c = src[i]
    if (c === '/' && src[i + 1] === '/') { i = src.indexOf('\n', i); if (i < 0) break; continue }
    if (c === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i) + 1; continue }
    if (c === "'" || c === '"' || c === '`') {
      for (i++; i < src.length && src[i] !== c; i++) if (src[i] === '\\') i++
      continue
    }
    if (c === '{') depth++
    else if (c === '}' && --depth === 0) return i + 1
  }
  throw new Error('unbalanced')
}
function fn(src: string, name: string): string {
  const at = src.indexOf(`function ${name}(`)
  assert.ok(at >= 0, `function ${name} is in the page`)
  return src.slice(at, balanced(src, src.indexOf('{', at)))
}
function lift<T>(src: string, names: string[], env: Record<string, unknown>): T {
  return new Function(...Object.keys(env), `${names.map(n => fn(src, n)).join('\n')}\nreturn {${names.join(',')}};`)(...Object.values(env)) as T
}
const isObj = (o: unknown) => o !== null && typeof o === 'object' && !Array.isArray(o)
type Doc = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

const NAME = 'Glenmore 12 relaunch'
const SLUG = 'Glenmore-12-relaunch'
const BRIEF_APP = 'ie.napkin.brief-maker', RESEARCH_APP = 'ie.napkin.campaign-research', IDEATION_APP = 'ie.napkin.ideation'
const DECK_APP = 'ie.napkin.deck-maker', PROD_APP = 'ie.napkin.production'

// ── each tool's export name, from its page ─────────────────────────────────

function briefFile(data: Doc, title: string, client = ''): string {
  const f = lift<{ briefFileName(): string }>(BRIEF, ['nameForFiles', 'briefFileName'], {
    get: (k: string) => data[k], derivedTitle: () => '', clientName: () => client, window: { __CLAN__: { manifest: { title } } },
  })
  // the export's own slug (exportBrief): anything but a word character, a dot or a hyphen is one hyphen
  return f.briefFileName().replace(/[^\w.-]+/g, '-') + '-client-copy'
}

function researchFile(campaign: Doc, title: string, upstream: Doc = {}): string {
  const MARKET: Record<string, string> = { IE: 'Ireland', GB: 'Great Britain' }
  const camp = () => campaign
  const f = lift<{ researchFileName(): string; researchTitle(): string }>(RESEARCH,
    ['briefUpstream', 'briefData', 'briefShortName', 'brandName', 'workName', 'nameFromBrief', 'researchTitle', 'nameForFiles', 'researchFileName'], {
      camp, isObj, window: { __CLAN__: { manifest: { title } } }, D: () => ({ upstream }), ASK_FIELDS: ['client', 'audience', 'background', 'objectives'],
      marketNames: () => ((campaign.markets?.value ?? []) as string[]).map(m => MARKET[m] ?? m),
      listJoin: (a: string[]) => (a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1]),
    })
  return f.researchFileName().replace(/[^\w.-]+/g, '-')
}

const ideationLogic = /<script id="ideation-exports-logic">([\s\S]*?)<\/script>/.exec(IDEATION)![1]
function ideationFiles(data: Doc, title: string): string[] {
  const X = vm.runInNewContext(`${ideationLogic}; IdeationExports`, { window: { __CLAN__: { manifest: { title } } } }) as Doc
  return (X.files(data) as Doc[]).map(f => f.name as string).concat(X.base(data) + '-what-the-room-said')
}

const deckLogic = /<script id="deck-logic">([\s\S]*?)<\/script>/.exec(DECK)![1]
const sphere = ['finish.js', 'agent-view.js', 'extra.js', 'roles.js'].map(f => readFileSync(new URL(`templates/shared/agent-sphere/${f}`, root), 'utf8')).join('\n')
const L = vm.runInNewContext(`(function (window) {\n${sphere}\n})(globalThis);\n${deckLogic}; DeckLogic`) as {
  exportName(meta: unknown, title?: string): string
  startDefaults(data: unknown, manifest?: unknown): { client: string; project: string; text: string }
}

// ── the chain ──────────────────────────────────────────────────────────────

const brief = { project_name: NAME, client: 'Glenmore Distillery', audience: 'Whiskey drinkers, 30-55', background: 'A twelve-year-old that lost its shelf.',
  objectives: { commercial: 'Relaunch Glenmore 12 in Ireland' } }
// The research's campaign as the middleware writes it from the brief (server/napkin/pipeline/extract.py UPSTREAM_ASK; its own test
// is server/tests/test_from_brief.py): the brief's project name, proposed, citing the brief.
const research = { campaign: { name: { value: NAME, origin: 'proposed', upstream_refs: ['b1#project_name'] }, brand: { value: { name: 'Glenmore', ref: 'brand/glenmore' } },
  markets: { value: ['IE'] } } }
const titles = {
  brief: 'Glenmore 12 relaunch',
  research: spinoffTitle('Glenmore 12 relaunch', BRIEF_APP, RESEARCH_APP)!,
  ideation: spinoffTitle('Glenmore 12 relaunch · Research', RESEARCH_APP, IDEATION_APP)!,
  deck: spinoffTitle('Glenmore 12 relaunch · Ideation', IDEATION_APP, DECK_APP)!,
  prod: spinoffTitle('Glenmore 12 relaunch · Deck', DECK_APP, PROD_APP)!,
}
// An Ideation board as it is before its first run (the seed's title) and after it (engine/territory/runner.py prepare names it).
const board = (title: string) => ({ title, upstream: { r1: research, b1: brief }, territories: [{ id: 't1', name: 'Weekend by Rail', status: 'live' }],
  greenlit: [{ territory_id: 't1' }], crew: [] })

test('the shell names each spin-off after the brief, with what it is', () => {
  assert.deepEqual(titles, {
    brief: NAME, research: `${NAME} · Research`, ideation: `${NAME} · Ideation`, deck: `${NAME} · Deck`, prod: `${NAME} · Production`,
  })
})

test('every file the chain downloads carries the campaign name', () => {
  const deckDefaults = L.startDefaults({ upstream: { i1: board('Ideation'), r1: research, b1: brief } }, { title: titles.deck })
  const names: Record<string, string[]> = {
    brief: [briefFile(brief, titles.brief)],
    research: [researchFile(research.campaign, titles.research, { b1: brief })],
    'ideation, before its first run': ideationFiles(board('Ideation'), titles.ideation),
    'ideation, named by its run': ideationFiles(board(NAME), titles.ideation),
    deck: [L.exportName({ client: deckDefaults.client, project: deckDefaults.project }, titles.deck)],
    production: [zipName(titles.prod), fileSafe(titles.prod) + '-ad.mp4'],
  }
  for (const [tool, files] of Object.entries(names)) {
    assert.ok(files.length > 0, tool)
    for (const f of files) assert.ok(f.includes(SLUG), `${tool}: "${f}" carries "${SLUG}"`)
    for (const f of files) assert.doesNotMatch(f, /^(brief|campaign-research|ideation|deck|napkin|project)(-|$)/i, `${tool}: "${f}" is not a generic name`)
  }
  assert.equal(deckDefaults.project, NAME, 'the deck’s Start chip names the project, never "Ideation"')
})

test('with each app’s own name field empty, the document’s title names the file, then the brand, then the generic word', () => {
  assert.equal(briefFile({}, titles.brief), `${SLUG}-client-copy`, 'the brief’s title')
  assert.equal(briefFile({}, 'Untitled brief', 'Glenmore Distillery'), 'Glenmore-Distillery-client-copy', 'the client')
  assert.equal(briefFile({}, 'New brief'), 'brief-client-copy', 'nothing names it')
  assert.equal(briefFile({ project_name: 'To confirm: Glenmore 12 relaunch' }, ''), `${SLUG}-client-copy`, 'the brief’s "To confirm:" mark is not a name')
  // a research made before the brief's name was carried over: its title, without the shell's " · Research"
  assert.equal(researchFile({}, titles.research), SLUG)
  assert.equal(researchFile({ brand: { value: { name: 'Glenmore' } } }, 'Research Tool'), 'Glenmore')
  assert.equal(researchFile({}, 'Untitled research'), 'campaign-research')
  assert.equal(researchFile({ name: { value: 'Weekend push', origin: 'stated' } }, titles.research), 'Weekend-push', 'a working name a person typed wins')
  const bare = { title: 'Ideation', territories: board('x').territories, greenlit: board('x').greenlit, crew: [] }
  assert.equal(ideationFiles(bare, titles.ideation)[0], `${SLUG}-board`, 'the board’s document title')
  assert.equal(ideationFiles(bare, 'New board')[0], 'ideation-board', 'nothing names it')
  assert.equal(L.exportName({}, titles.deck), SLUG, 'the deck’s title')
  assert.equal(L.exportName({}, 'Deck Maker'), 'deck')
  assert.equal(L.exportName({ client: 'Glenmore Distillery', project: NAME }, 'Something else · Deck'), 'Glenmore-Distillery-Glenmore-12-relaunch', 'its own fields first')
})

test('a research from a brief keeps "<name> · <markets>" as its title, and a name a person gave it leads alone', () => {
  const t = (campaign: Doc) => lift<{ researchTitle(): string }>(RESEARCH,
    ['briefUpstream', 'briefData', 'briefShortName', 'brandName', 'workName', 'nameFromBrief', 'researchTitle'], {
      camp: () => campaign, isObj, window: {}, D: () => ({ upstream: { b1: brief } }), ASK_FIELDS: ['client', 'audience', 'background', 'objectives'],
      marketNames: () => ['Ireland'], listJoin: (a: string[]) => a.join(', '),
    }).researchTitle()
  assert.equal(t(research.campaign), `${NAME} · Ireland`)
  assert.equal(t({ ...research.campaign, name: { value: 'Weekend push', origin: 'stated' } }), 'Weekend push')
})

test('the deck’s Start chip never offers a tool’s word as the project', () => {
  for (const title of ['Ideation', 'Territories', 'New board', `${NAME} · Ideation`]) {
    const d = L.startDefaults({ upstream: { i1: board(title) } }, {})
    assert.notEqual(d.project.toLowerCase(), 'ideation', title)
    assert.notEqual(d.project.toLowerCase(), 'new board', title)
    if (title.startsWith(NAME)) assert.equal(d.project, NAME, 'the kind the shell added goes')
  }
})

test('Production takes a name the OS gave the film, and names its browser tab', () => {
  assert.equal(libraryName('Glenmore pitch film', NAME), 'Glenmore pitch film', 'renamed in the library')
  assert.equal(libraryName(NAME, NAME), null, 'the same name: nothing to take')
  assert.equal(libraryName('Untitled project', NAME), null)
  assert.equal(libraryName('', NAME), null)
  assert.equal(libraryName('Production', 'x'), null)
  assert.equal(filmTabTitle(NAME), `Production · ${NAME}`)
  assert.equal(filmTabTitle(' '), 'Napkin Studio Production')
})

test('Brief Maker: a project name edited from the tab moves a title it set, never one the person chose', async () => {
  const run = (title: string, was: string, now: string, last = '') => {
    const set: string[] = []
    const f = lift<{ retitleFor(o: string, v: string): void }>(BRIEF, ['shortName', 'briefTitleOurs', 'retitleFor'], {
      window: { __CLAN__: { manifest: { title } }, clan: { setTitle: (t: string) => { set.push(t); return Promise.resolve({ ok: true }) } } },
      TITLE: { done: '', last }, derivedTitle: () => '', isResearchFed: () => false, upTitle: () => '', upStoreTitle: () => '',
    })
    f.retitleFor(was, now)
    return set
  }
  assert.deepEqual(run('Glenmore 12', 'Glenmore 12', NAME), [NAME], 'the title was the old project name: it follows')
  assert.deepEqual(run('Untitled brief', '', NAME), [NAME], 'untitled')
  assert.deepEqual(run(`${NAME} · Brief`, '', NAME), [NAME], 'the shell’s spin-off name')
  assert.deepEqual(run('Our Glenmore pitch', 'Glenmore 12', NAME), [], 'a title the person gave it in the OS stays')
  assert.deepEqual(run(NAME, 'Glenmore 12', NAME), [], 'already so')
})
