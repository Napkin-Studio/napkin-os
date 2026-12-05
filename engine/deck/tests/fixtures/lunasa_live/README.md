Lúnasa Cold Brew, an **invented** Irish cold-brew brand: the UAT golden test of 2026-11-29 (develop dffbd1c8), an agency pitch
spun off a Production project (Continue in → New deck), gates 1 to 3, built live in the cloud. It passed every deck test and still
shipped with 14 validation errors, the routes slide wrong after the gate-2 edits, and no "N words in the notes" chip.
`test_lunasa_live.py` replays it.

Where each part comes from:

- `inputs/` (gzipped JSON, as the engine server writes them for run_deck): the documents the deck carried, read from the deck's own
  document on UAT through the app's read-only endpoints. `brief_upstream` (the Brief Maker brief), `territories_upstream` (the
  Territories document; stage c is built from it in the test, with no model call, as run_deck does live), `production_upstream` (the
  Production project as the build saw it, with its one final; the second final was marked after the build and is left out),
  `brand_upstream` (the Brand Clan with its logo) and `members` (the research facts, findings, sources and the decision chain).
- `stages/`: the model stages. The engine does not serve its stage files, so these are rebuilt from the deck the run wrote
  (`deck.json`: its slides, `meta.insight_candidates` and the judge's verdicts, `meta.red_team`, `fit`, `requirements`, `messages`), from
  the screenshots (the agents' idea line before gate 3, "Lúnasa: the slow-made lift for the afternoon.", g97) and from the run record.
  Replayed, they give the run's own presented order and the same 14 errors (1 word_budget, 9 placeholder, 4 message_carried) on develop.
  The manifesto and script beyond what the slides show are filled in, marked as rebuilt in `produced_by`; nothing on a presented slide is.
- `gates.json`: the person's hand as recorded in `run.json`: gate 1 approved with no edit, gate 2's routes (route 1 renamed "Someone Sat Up
  For You" with a new thought, their own route "The Night Shift Brew" added and picked), gate 3's retry note and the line they wrote.

**Anonymised.** Every person is a placeholder: the UAT login reads `planner@example`, the teammate who greenlit the routes `Person A`,
the Production user id `p_0000000001`, and the tenant id is all zeros. Every cost is zeroed (each `*usd*`, `cost` and `price` number, and
every `$` figure said in a rationale), and the middleware and RAG are named without the product. What is left of "napkin" is the apps'
own ids (`ie.napkin.territories`, `ie.napkin.brand`, ...), which the engine reads to tell the carried documents apart, and the host's
system agent names (`napkin-host`, `napkin-spinoff`, `napkin-attach`). The brand and its research are invented.

The evidence (screenshots, the exported PPTX, PDF and web deck, and the fetched files) is outside the repo, in the owner's
"Claude outputs/uat-golden-2026-11-29".
