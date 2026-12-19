# Set: feature records

One record per feature of the Set tool, in napkin-os's feature system: `features/<slug>.clan`
(schema `features/feature.schema.json`). Read one with `scripts/feature show <slug>`.

**Approved 2026-12-19:** the owner approved the critical path (set-contracts, set-engine, set-node, set-plan-relay, set-agent, set-views; `status: designed`) and took the recommended answer to every PLAN §9 decision (O1-O15). The other records stay `exploring`. The
owner, Shreyansh Soni, approves each design before any code is written for it (`CLAUDE.md`, workflow step 3).

## The records

| # | Phase | Slug | Title | Depends on | Size | Status |
|---|---|---|---|---|---|---|
| 1 | M0 contracts | [`set-contracts`](../../../features/set-contracts.clan) | Set: the document map, plan schema, links and the set_plan op | none | 3-4 d | exploring |
| 2 | M1 engine | [`set-engine`](../../../features/set-engine.clan) | Set engine: the prototype as a TS package | `set-contracts` | 2-3 w | exploring |
| 3 | M1 engine | [`set-engine-worker`](../../../features/set-engine-worker.clan) | Set engine: compile in a worker, art on the main thread | `set-engine` | 1 w | exploring |
| 4 | M2 node and room | [`set-node`](../../../features/set-node.clan) | Set node and room on the canvas | `set-contracts`, `set-engine` | 2 w | exploring |
| 5 | M3 Claude | [`set-plan-relay`](../../../features/set-plan-relay.clan) | set_plan: Claude proposes changes to a set | `set-contracts` | 1 w | exploring |
| 6 | M3 Claude | [`set-agent`](../../../features/set-agent.clan) | Claude builds and fixes a set in rounds | `set-node`, `set-plan-relay` | 1-1.5 w | exploring |
| 7 | M4 views | [`set-views`](../../../features/set-views.clan) | Set views to the Storyboard | `set-node` | 1 w | exploring |
| 8 | M5 look | [`media-licence-tier`](../../../features/media-licence-tier.clan) | Licence gate: a media tier | none (owner decision O3) | 2-3 d | exploring |
| 9 | M5 look | [`set-dressing`](../../../features/set-dressing.clan) | Set dressing: textures, surfaces, art made for a surface | `set-agent`, `media-licence-tier` | 3 w | exploring |
| 10 | M6 video | [`set-clip`](../../../features/set-clip.clan) | Render a set clip into the Edit room | `set-node` | 1.5 w | exploring |
| 11 | M6 video | [`set-to-video`](../../../features/set-to-video.clan) | From a set clip to a Runway video | `set-clip` | 2 w | exploring |
| 12 | Later | [`set-render-relay`](../../../features/set-render-relay.clan) | Server render of sets (later) | `set-clip` | 1-2 w + infra | exploring |
| – | Later | [`set-structures`](../../../features/set-structures.clan) | Set structures: the brick DSL and per-structure phases (later) | `set-engine`, `set-agent` | tbd | exploring |

Sizes are agent-built with owner review, one PR each into `develop` (PLAN §4; integration-plan §8).
`set-structures` is the "Later" row of PLAN §4 and is a placeholder: nothing in it is designed.

## The critical path

From PLAN §4: the shortest route to a product you can demo (a person and Claude block out a site, fix the checks
and send stills to the Storyboard) is

```
set-contracts → set-engine → set-node → set-plan-relay → set-agent → set-views
      1              2            4             5              6           7
```

That is about 8-10 weeks, agent-built with owner review. `set-engine-worker` (3) and `set-plan-relay` (5) can run
alongside `set-node` (4). Several owner decisions (PLAN §9) block records on this path: O6 blocks
`set-contracts`; O1, O2 and O4 block `set-engine`; O5, O7-O10, O14 and O15 block `set-node`; O12 blocks
`set-plan-relay`. Each record lists its own under `open_questions`.

## How the records cite their sources

Each record's `sources` name the files it comes from, by short name. They are in this folder:

| Short name | File |
|---|---|
| PLAN | [`PLAN.md`](PLAN.md) |
| integration-plan | [`docs/integration-plan.md`](docs/integration-plan.md) |
| engine-section | [`docs/engine-section.md`](docs/engine-section.md) |
| ui-spec, ui-research | [`docs/ui-spec.md`](docs/ui-spec.md), [`docs/ui-research.md`](docs/ui-research.md) |
| CONTRACT-c9 | [`docs/contracts/CONTRACT-c9.md`](docs/contracts/CONTRACT-c9.md) |

Paths such as `setdemo/engine.c9-final/…` name the scratch copy of the prototype; here it is `prototype/engine/`.
Repo paths with line numbers (`service.py:142`) are as of napkin-os `bb0c71a` (integration-plan header).

## Fields, and how they map onto the napkin-os schema

The records were written with the schema's own field names and patched in as they were:

- `design.prior_art`: `{path, what, reuse}`
- `design.approaches`: `{name, summary, cost, chosen, why}`. The schema has a single `cost`, so each one reads
  "Build: … Run: …".
- `design.rework_risks`: `{risk, avoided_by}`
- `design.contracts`: strings, each ending with "Readers: …"
- `design.breakage`: `{risk, guard}`
- `design.touches`: values from the schema's enum only. `licences/` and the root `Dockerfile` have no value in
  the enum, so records that change them use `ci` and say so.
- `depends_on` (slugs) and `size` are not properties in the schema. The schema allows extra fields, and
  existing napkin-os records use both (for example `features/board-autolayout.clan`).

## Picking up a record

The records were imported from the Set plan on one design branch. When a feature's work starts:

```bash
git switch develop && git pull
git switch -c feat/<slug>
scripts/feature show <slug>          # the design, open questions and next step
scripts/feature status <slug> building   # only once design.approved_by is set and status is designed
```

1. **Re-read the code before you trust the design.** Line numbers come from napkin-os `bb0c71a`. Update anything
   that moved with `clan patch-data features/<slug>.clan '<json>' --agent claude --action "design: …"`.
2. **Show the owner the design and stop.** Write no feature code until they approve it.
3. **Only after they approve**, set `design.approved_by` to their name and run
   `scripts/feature status <slug> designed`. An agent never fills in `approved_by` on its own.
4. Build, log (`scripts/feature log`), check (`scripts/check.sh`, then `scripts/feature checked`), push
   `feat/<slug>` and open a PR into `develop`.

Licence changes (`set-engine`'s new npm root and `media-licence-tier`) need `NAPKIN_LICENCE_APPROVED` set by a
person, and `set-render-relay`'s Terraform is applied by a person. An agent does neither.
