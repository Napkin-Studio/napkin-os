# The Set engine's acceptance suite

The eight frozen red-team rounds (about 930 rows) and the invariant fuzzer, run in headless Chromium on
SwiftShader against the engine's dev harness page (features/set-engine.clan; PLAN D10, §6). Nine fix cycles
showed that a fix re-breaks an earlier round's row and only that round's frozen tests catch it, so every row
runs on every engine PR.

```sh
cd production-tool/set-engine
node acceptance/run.mjs                                   # PR tier: every round + fuzz (seeds 1-200 + corpus)
node acceptance/run.mjs --only round8,fuzz --jobs 2       # some suites, two at a time
SET_BENCH_TIMING=1 node acceptance/run.mjs --tier full --jobs 1   # nightly, fixed machine: timing rows gate
node acceptance/run.mjs --target prototype                # the prototype engine (SET_PROTOTYPE_DIR, SET_THREE_DIR)
node --test acceptance/frozen.test.mjs                    # no browser: hashes, glue, rows, the judge
```

Reports: `acceptance/out/summary.md`, `report.json` (every row with its outcome; a timing row also with
`longestTaskMs`, its longest main-thread task as the round observed it, so a trend shows though timing does not gate) and each suite's logs and
screenshots under `acceptance/out/<suite>/`. Exit 0 when every hard row holds, 1 when one does not, 2 when the
suite could not run.

## What runs

| Suite | Rows | Source (docs/production-tool/set/testing/) | Steps |
|---|---|---|---|
| round1 | 233 | rounds/round1/rescore + page module `page/rt/checks-r.mjs` | run.cjs |
| round2 | 85 | rounds/round2/rescore | run.cjs |
| round3 | 92 | gate/round3 | run.cjs, score.cjs |
| round4 | 112 | gate/round4 | run.cjs, score.cjs |
| round5 | 118 | gate/round5 | run.cjs, diag.cjs, score.cjs |
| round6 | 119 (2 preconditions) | gate/round6 | run.cjs (S13, timing, only when timing runs), score.cjs |
| round7 | 89 | gate/round7 | run.cjs (+ `run.cjs timing`), score.cjs |
| round8 | 120 | gate/round8 | run.cjs (TIMING job only when timing runs), score.cjs |
| fuzz | one row per invariant per run | fuzz/fuzz.cjs, gen.cjs; `fuzz/corpus.json` | PR: seeds 1-200 + 61 corpus seeds; full: 1-1000 and 1-150 `--big` |

The files under `rounds/` and `fuzz/` are the frozen harnesses byte for byte (the pre-registration hashes in
each `PREREG.txt` still verify). Nothing in them is edited. At run time they are copied to `out/<suite>/` and
`lib/rounds.mjs` applies its glue there, each substitution required to match: the prototype's address
(`http://127.0.0.1:8765`) becomes this suite's server, round 2 reads Geist from `fonts/`, and the fuzzer's seed
loop also reads a list (`FUZZ_SEEDS`) so the corpus runs in the same browser.

## How a row is judged

`rows/<suite>.json` holds every row: its bar, whether it is a timing row, and its status on the final prototype
(engine.c9-final, recorded with `--record --target prototype`; it reproduces gate c9c). Each row ends as:

| Outcome | Meaning | Gates |
|---|---|---|
| pass | held | |
| FAIL | a hard row did not hold; or a row went missing, appeared unlisted, shifted, or did not run where the prototype ran it | yes |
| skipped | disputed, withdrawn, instrument, contract-corrected, superseded or adjudicated, by the round's own adjudication file (or `adjudications/round2.json`, from round 2's RESCORE.md); shown with its reason | no |
| quarantined | a timing row (a main-thread task over 50 ms, a compile step, a wall-clock budget): measured and reported | only with `SET_BENCH_TIMING=1` |
| not run | a row the prototype could not run either (60 fps needs a real GPU; the relay validator came later) | no |

Bars B1-B5 and B7 are hard. B6 is split: rows that ask a build to settle, not throw or not hang (within 20,
120 or 180 s) are hard; rows that read a tighter clock are timing rows (`lib/judge.mjs`, `TIMING_IDS`; round 1:
its B6 budget rows; the fuzzer: `long`). Disputed rows are not run as expected-fail: a fix that makes a
disputed row pass must not turn CI red.

## The engine under test (`--target`)

`lib/serve.mjs` is the adapter. The rounds expect the page at `/engine/run.html`, festival v1 and v2 at
`./plans.js` beside it and at `/engine/plans.js`, round 1's module at `/rt/checks-r.mjs`, and a 404 for a
missing picture. The server puts them there whatever the target:

- `package` (default): starts the dev harness with `harness/serve.mjs` `start({ port: 0, host })` and proxies
  `/engine/*` to its root (`/engine/run.html` → its `/`). `plans.js` is `harness/plans.js` if it exists, else made
  from `test/fixtures/festival-v1.json` and `festival-v2.json` (they must be the build-list form the rows use).
- `prototype`: the prototype engine folder, three from `SET_THREE_DIR`, the repo's fonts.
- `url=<origin>`: a harness already served at `<origin>/`. `dir=<path>`: a static build (`<path>/index.html`).

The page's API is `harness/README.md`: `window.ready`, `runPlan`, `shoot`, `pixels`, `hashPixels`, `labels`,
`SET` (`last`, `S`, `THREE`, `G`, `compile`, `applyProposal`, `applyProposalAsync`, `occlusion`, `buildPrompt`,
`resolveCam`, `longTasks`, `W`, `H`, `clearArtSwaps`), with the prototype's names and shapes.

## The device matrix

Manual, on real GPUs: `device-matrix/CHECKLIST.md` and `device-matrix/run.mjs --device …`. A stand-in
`playwright` (`lib/pw-shim/`) swaps the rounds' SwiftShader launch for the device's browser and GPU, so the
rounds still run with their own code.
