// The J001 pilot job, de-identified: Client A, an Irish whiskey. Every line here is invented.
// No real brand, client, person or place. Nothing from client_briefs/ is read or copied.
// The brief comes in two forms: the messy one a planner pastes in, and the one that passes the Brief gate.

export const JOB = { number: 'J001', client: 'Client A', title: 'J001 brief' } as const

/** The first draft as it arrives: notes, no objective, no baseline. */
export const MESSY_BRIEF = {
  project_name: 'J001 Client A Irish whiskey',
  client: 'Client A',
  brief_input:
    'Client A makes an Irish whiskey. Wants it to feel more modern for younger drinkers without losing the heritage. '
    + 'Competitors are louder. Launch is the autumn. Budget not yet agreed. Something for bars and a shopper stand. '
    + 'Hero it on social. Maybe film. Needs to be famous.',
  background: 'A long-established Irish whiskey with a loyal older drinker and little pull with under 35s.',
  audience: 'Drinkers aged 25 to 34 who choose a whiskey for the occasion, not the label.',
  single_minded_proposition: 'The easy way into Irish whiskey.',
  tone_and_world: ['Warm', 'Dry humour', 'Unhurried'],
  open_questions: ['What does success look like?', 'Who signs off?'],
}

/** The brief once the gate's six items are answered: what a planner would hand on. */
export const READY_BRIEF = {
  ...MESSY_BRIEF,
  insight: 'Younger drinkers think Irish whiskey is for someone else, and nobody has ever shown them how to start.',
  single_minded_proposition: 'The easy way into Irish whiskey.',
  objectives: {
    commercial: 'Grow bar and shopper-stand sales by 8% in the autumn quarter against last autumn.',
    behavioural: 'Get 25 to 34s to order the whiskey as their first Irish pour.',
    attitudinal: 'Move it from a drink for someone else to a drink for me.',
  },
  desired_response: { think: 'This is easy to start with.', feel: 'Welcome.', do: 'Order a first pour.' },
  famous: 'A bar that closes its doors for one song.',
  reasons_to_believe: ['Triple distilled', 'Smooth enough to drink neat or in a long drink'],
  measurement: ['Baseline: 6% of bar orders in the target age band this autumn. Target: 14% by December, from till data.'],
  budget_and_scope: 'Production budget agreed in hours on the job record. Social, bars, shopper stand.',
  mandatories: ['Drink responsibly line', 'Age 18 plus only'],
  open_questions: [],
  // What the brief also keeps for the agency: the client's link never shows these (test 17).
  capture: {
    built_at: '2026-11-10T09:00:00Z', handler: 'extract@1', gaps: ['timeline'],
    items: { cap_0123456789abcdef: { key: 'constraints', value: 'Capture note: Client A will not go below the agreed price floor.', status: 'assumption', material_id: 'mat_0123456789abcdef' } },
    how_to_win: [{ kind: 'likely_landmines', point: 'Capture landmine: the stand sizes are not known.', evidence: 'Client A notes', material_id: 'mat_0123456789abcdef' }],
    ledger: { total_segments: 2, mapped_segments: 1, coverage_pct: 50, unmapped: [{ segment: 'Capture segment: a line about the old logo.', material_id: 'mat_0123456789abcdef' }] },
  },
  review: {
    built_at: '2026-11-10T09:05:00Z', handler: 'review@1', based_on: { version: '1' },
    scorecard: {
      dimensions: ['objectives_quality', 'audience_vividness', 'single_minded_message', 'evaluation_criteria', 'budget_interlock', 'strategic_clarity', 'language']
        .map(dimension => ({ dimension, verdict: 'pass' })),
      single_mindedness: { verdict: 'single', split_into: [] },
      summary: 'Review note: the proposition scores low on distinctiveness.',
    },
  },
  passages: {
    psg_0123456789abcdef0123: {
      uri: 'passage://house/x', pack: 'house', scope: 'house', licence: 'licensed-internal', source: 'an earlier whiskey campaign', section: 's1', citation: 'c1',
      text: 'Passage kept for the planner: a licensed line from an earlier whiskey campaign.', text_sha256: '0'.repeat(64), pack_version: 'sha256:00', retrieved_at: '2026-11-10T09:00:00Z',
    },
  },
  // One part of the brief is confidential: the client still reads it (test 17), and Napkin's own systems never take it in (tests 27, 62, 73).
  confidential_fields: ['audience'],
  // Who signs this brief: the planner first, then the creative director (the people in people.ts).
  signers: [{ role: 'planner', person: 'aoife@wk' }, { role: 'creative_director', person: 'dara@wk' }],
}

/** The agency-only words in READY_BRIEF: the client's link must hold none of them. */
export const INTERNAL_WORDS = [
  'will not go below the agreed price floor',
  'the stand sizes are not known',
  'a line about the old logo',
  'scores low on distinctiveness',
  'a licensed line from an earlier whiskey campaign',
]

export const RESEARCH_TITLE = 'J001 research'
export const DECK_TITLE = 'J001 pitch deck'
