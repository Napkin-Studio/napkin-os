# Set: a 3D set builder for the Production Tool

Set is a planned node on the Production Tool canvas (`production-tool/web`). It opens a 3D room
where Claude lays out an event site from a brief and linked pictures: stages, stall grids, shop streets, fences,
crowds and cameras. A person moves and pins what matters. The engine checks the built scene and refuses anything
that would move a pinned item. Brand art goes onto named surfaces. Saved cameras make stills for the Storyboard,
and camera moves make guide clips that Runway restyles into a video.

**Status (2026-12-19): building.** The owner approved the critical path (set-contracts, set-engine, set-node,
set-plan-relay, set-agent, set-views) and answered O1-O15. Each record is built on its own `feat/<slug>` branch,
and `feat/set-agent` carries them all for UAT. No PR until the owner has tried it on UAT. Start with
[`HANDOFF.md`](HANDOFF.md): what we set out to build, the decisions, the branches, the tests and what comes next.
The prototype in `prototype/` is the reference the port is held to.

![Feature overview](docs/set-features-overview.png)

## Start here

| Read | For |
|---|---|
| [`HANDOFF.md`](HANDOFF.md) | Where the build stands: branches, tests, UAT, what waits on the owner, next steps |
| [`PLAN.md`](PLAN.md) | The final plan: ten decisions, build order, acceptance bars, test status, risks, owner questions |
| [`docs/engine-section.md`](docs/engine-section.md) | Appendix A: what the test cycles proved and the architecture that survived |
| [`docs/integration-plan.md`](docs/integration-plan.md) | Appendix B: every napkin-os file the node touches, data shape, relay, CI, licences, rework risks |
| [`docs/ui-spec.md`](docs/ui-spec.md), [`docs/ui-research.md`](docs/ui-research.md) | Appendix C: the interface, and the research behind it (Blender, SketchUp, Unreal, Cvent, Forma, Cine Tracer, AI layout papers) |
| [`docs/mockups/`](docs/mockups) | Six interface mockups (`0-canvas` to `5-handover`), as HTML and PNG |
| [`docs/contracts/CONTRACT-c9.md`](docs/contracts/CONTRACT-c9.md) | The behaviour contract the final engine is held to (c5 to c8 kept for history) |
| [`features.md`](features.md) | The 13 feature records: build order, critical path, the owner decisions that block each. The records themselves are `features/<slug>.clan` (`scripts/feature show <slug>`) |
| [`docs/history/`](docs/history) | The first build plan and the gap list it was revised from |

## Layout

```
PLAN.md                 the final plan
docs/                   appendices, contracts, mockups, earlier plans
features.md             index of the feature records in features/*.clan
prototype/
  engine/               the engine (three.js); git history has one commit per red-team round
  demos/                the earlier demo scenes (fest, set, set2, set2perf) and the block kit
testing/
  rounds/round1..8/     each red team's scenarios, harness, pre-registration, results and scoring
  gate/                 frozen copies of rounds 3-8 used as the regression gate, and the gate scripts
  gate-logs/            every gate run, cycle 5 to cycle 9 (gate-c9c is the final one)
  fuzz/                 the invariant fuzzer for bars B1-B7 and its plan generator
  probes/               one-off profiling and diagnosis probes
demo-video/             the scripts that rendered the pitch video and screenshots
```

## Engine history

`git log -- prototype/engine` shows the engine as each red-team round found it, then the cycle-9 fixes:

| Commit | Engine |
|---|---|
| round 2 snapshot | after cycle 1 |
| rounds 3 to 8 | after each fix cycle, as the next round attacked it |
| cycle 9 | fixes for round 8's nine failures; checked against every round's frozen tests, not yet by a fresh red team |

The acceptance bars (B1 budgets, B2 checks, B3 refusal per item, B4 pins, B5 determinism, B6 no task over 50 ms,
B7 no prompt hijack) are in `PLAN.md` §6, and the round-by-round results in §7.

## Run the prototype

From this folder (`docs/production-tool/set`):

```
# The fonts are napkin-os's own fonts/ files, byte for byte; they are not committed twice.
for d in prototype/fonts docs/mockups/fonts; do
  mkdir -p $d
  cp '../../../fonts/Geist/Geist[wght].ttf' $d/Geist.ttf
  cp '../../../fonts/GeistMono/GeistMono[wght].ttf' $d/GeistMono.ttf
done
cd prototype
npm install                       # three@0.181.2, the only dependency
python3 -m http.server 8765 --bind 127.0.0.1
```

Then open `http://127.0.0.1:8765/engine/run.html?w=1600&h=900` (the engine's test page) or
`http://127.0.0.1:8765/demos/set2.html` (the bigger demo scene).

## Run the tests

The harnesses need Node and Playwright with Chromium. On a machine without a GPU, launch Chromium with
`--use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader --ignore-gpu-blocklist`.

They were written in a scratch workspace and still use its absolute paths
(`/tmp/claude-0/s/526803119763/scratchpad/...`) and expect the engine served at
`http://127.0.0.1:8765/engine/`. Round 8 takes `RT_URL`, and round 7 takes `SET_BASE`. To run them elsewhere,
replace the scratch path in `testing/gate/gate9.sh` and the harnesses with this repo's path. Making them portable
and running them in CI is decision D10 in the plan, and part of the first feature.

```
cd testing/fuzz && node fuzz.cjs 1 1000          # 1,000 random plans against B1-B7
node fuzz.cjs 1 150 --big                          # 150 large plans
```

## Not in this repo, and why

- **Videos and frame dumps** (the pitch videos, rendered frames, traces, screenshots of test runs): large and
  re-creatable from `demo-video/` and the harnesses.
- **The test reference pictures** (`ref_*.png`, `cam*.png`, `catapult.svg`): their origin is unknown, so they
  are not committed (see `docs/integration-plan.md`).
- **`node_modules/`**: install with `npm install`.
- **The fonts**: the same files as `fonts/Geist` and `fonts/GeistMono`; copy them in as above.

## Brand names

The demo scenes name an agency (Catapult), because the pitch scenario used it. The drinks brand the pitch used is
written as "BRAND" everywhere in the repository, and the mockup renders use generic "BRAND" art. That art is a local
mock for an internal pitch, not anyone's material, and must not be published as theirs.

## Licences

`three` is MIT. Geist and Geist Mono are under the SIL Open Font License 1.1. This folder is a design record, not a
shipped root: `prototype/package.json` is not in `licences/policy.toml`'s roots. When `set-engine` makes the engine a
real package, that new npm root needs a person's licence approval (`NAPKIN_LICENCE_APPROVED`).
