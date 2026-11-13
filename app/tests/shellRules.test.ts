// The shell's rules on words (features/align-confidential-prices.clan): no price, cost, credit or budget in the
// interface. Costs are recorded per job and read only in the decision tree. This reads the interface strings of
// app/src and app/templates (string literals, JSX text and the text of the templates' markup), never a document's
// content, and refuses a currency sign, "cents", "euro", "credit", "budget", "price" and "cost" in any of them,
// except where an allow list below names the file and says why. A brief about a price promotion is document
// content and is not read here.

import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { test } from 'node:test'

// the runner bundles each test into tests/.run-*/, so app/ is two levels up
const app = new URL('../../', import.meta.url).pathname

const FORBIDDEN = /[€£$]\s?\d|[€£]|\bcents?\b|\beuros?\b|\bcredits?\b|\bbudgets?\b|\bprices?\b|\bcosts?\b/i

interface Allowed { file: string; why: string }

/** Where a word on the list is the point of the screen. Each entry is a file and the reason, nothing broader. */
const ALLOWED: Allowed[] = [
  { file: 'src/shell/decisions/words.ts', why: 'the decision tree is the one place a run cost and a recorded budget are read' },
  { file: 'src/shell/job/JobDecisions.tsx', why: 'the job\'s Decisions is where the Money roles record a budget, as a decision' },
  { file: 'src/shell/clientReview/review.ts', why: 'Budget is one of the reasons a client gives for a change, a word of the client\'s feedback and not a figure' },
  { file: 'src/shell/clientReview/ClientReviewPanel.tsx', why: 'a placeholder example of what a client might say; no figure is shown' },
  { file: 'templates/brief-maker/index.html', why: 'Budget and scope is a part of the brief and the client\'s reason code Budget; document words, not a cost of Napkin\'s' },
  { file: 'templates/campaign-research/index.html', why: 'the client\'s budget band is a field of the research brief, shown as a band and never a figure; document words' },
  { file: 'templates/shared/clan-fields.html', why: 'a fact\'s unit and the reason words of a review; document words' },
  { file: 'templates/deck-maker/index.html', why: 'OPEN: the Deck Maker still shows its own run cost chip; the deck record owns the removal (reported, not fixed here)' },
  { file: 'templates/advertising-studio/index.html', why: 'OPEN: the production tool shows job costs; its own alignment record owns the removal (reported, not fixed here)' },
]

const SKIP_DIRS = new Set(['node_modules', 'dist', 'assets', 'fixtures', 'seed'])

function files(dir: string, out: string[] = []): string[] {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f)
    if (statSync(p).isDirectory()) { if (!SKIP_DIRS.has(f)) files(p, out) }
    else if (/\.(ts|tsx|js|jsx|html)$/.test(f) && !/\.(test|spec|golden)\./.test(f)) out.push(p)
  }
  return out
}

/** The strings a person could read: a literal with a space or a capital first letter (not a key or an id), and the
 *  text between tags. Comment lines are not interface. */
export function interfaceStrings(source: string): string[] {
  const out: string[] = []
  for (const raw of source.split('\n')) {
    const line = raw.trim()
    if (line === '' || /^(\/\/|\*|\/\*|<!--)/.test(line) || /^import\b/.test(line)) continue
    const code = line.replace(/\s\/\/ .*$/, '')
    for (const m of code.matchAll(/(['"`])((?:\\.|(?!\1).)*)\1/g)) {
      const s = m[2]
      if (/^(\$\{|\/|https?:)/.test(s)) continue // a path or a template of one, not words
      if (/^[A-Z]|\s/.test(s) && !/^[\w-]+$/.test(s.toLowerCase()) || /^[A-Z][a-z]+$/.test(s)) out.push(s)
    }
    for (const m of code.matchAll(/>([^<>{}]*[A-Za-z][^<>{}]*)</g)) out.push(m[1])
  }
  return out
}

test('interfaceStrings reads literals and tag text, and leaves keys and comments alone', () => {
  assert.deepEqual(interfaceStrings("// a budget of ten\nconst k = 'budget_hours'\nconst a = 'Record the budget'"), ['Record the budget'])
  assert.deepEqual(interfaceStrings('<p>This run costs more</p>'), ['This run costs more'])
  assert.deepEqual(interfaceStrings("const x = { budget: 'budget' }"), [])
})

test('no price, cost, credit, budget or currency sign in any interface string, except where a file is allowed and says why', () => {
  const allowed = new Map(ALLOWED.map(a => [a.file, a.why]))
  const found: string[] = []
  for (const p of [...files(join(app, 'src')), ...files(join(app, 'templates'))]) {
    const rel = relative(app, p)
    if (allowed.has(rel)) continue
    for (const s of interfaceStrings(readFileSync(p, 'utf8'))) if (FORBIDDEN.test(s)) found.push(`${rel}: ${s.slice(0, 90)}`)
  }
  assert.deepEqual(found, [], 'these strings show a price, cost, credit or budget')
  for (const a of ALLOWED) assert.ok(a.why.length > 20, `${a.file} needs a written reason`)
})

test('every allowed file exists, so the list does not outlive what it excuses', () => {
  for (const a of ALLOWED) assert.doesNotThrow(() => statSync(join(app, a.file)), a.file)
})
