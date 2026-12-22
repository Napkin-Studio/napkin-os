# Set and Motion: handoff (2026-12-19)

For whoever picks this up next, person or Claude session. It says what we set out to build, what has been decided,
what is built and where it lives, how far it is tested, and what comes next. Read it before touching any
`feat/set-*` branch.

## 0. Get the branches

The six `feat/set-*` branches below were finished in a cloud session that could not push them. Every push runs
the image suite, and that container cannot build the image. They reach your machine as a git bundle, built on
top of what is already on GitHub, so your local `feat/set-contracts` and `feat/set-engine` fast-forward:

```bash
git fetch origin
git fetch /path/to/set-branches.bundle 'refs/heads/feat/set-*:refs/heads/feat/set-*'
git push -u origin feat/set-contracts feat/set-engine feat/set-plan-relay feat/set-views feat/set-node feat/set-agent
```

The pre-push hook runs the checks on your machine, the image suite included (docker needed). Push in that
order. If `git ls-remote origin 'refs/heads/feat/set-*'` already lists all six at the bundle's commits, skip
this step.

## 1. What we are building, and why

Two new tools for the Production Tool (`production-tool/web`, the canvas where a team plans a video):

- **Set**: a 3D set builder that works as a node on the canvas. A person or Claude blocks out an event site
  (stages, stall rows, shop streets, fences, crowds, cameras) from a brief, pictures and plain words. The
  person moves and pins what matters. Claude proposes changes in rounds, and the engine refuses any change
  that would move a pinned item. Saved cameras make stills for the Storyboard, and camera moves make guide
  clips that Runway restyles into a video (photoreal, claymation, any style).
  The pitch case: an agency shows its client how a concert or festival will look with the client's branding
  on the banners, LED walls and stalls, before anything is built.
- **Motion**: graphic cards, transitions and effects (title cards, lower thirds, stingers, wipes) rendered
  in the browser, so a video can open, close and move between shots well without spending Runway credits.

What the owner asked for, in order:

- A three.js engine where Claude puts together pre-built assets ("bricks like Lego": humans, blocks, shapes)
  into maps from picture refs or text, to use as layout references for Runway video.
- Humans can link refs (site maps, textures, artwork) to the node and move things around.
- Naming is quick and deterministic, not chat.
- The engine maps different textures to different places: what is a banner, a stage, an LED board.
- Performance first: 900+ people must not crash a browser. Hence instancing, texture mipmaps and LOD,
  and two phases: a fast blocking-out phase a person edits, then a dressed look phase once they say OK.
- It plugs into the existing system: the node links to Storyboard and video jobs, and Claude plans through
  the relay.

## 2. History, short

1. Ideation, then a prototype engine (`docs/production-tool/set/prototype/`) and a demo video for pitches.
2. UI research (Blender, SketchUp, Unreal, Cvent and others) and the interface design (`docs/ui-spec.md`, mockups).
3. Eight independent red-team rounds against the prototype, and nine fix cycles. The frozen rows are now the
   engine's acceptance suite (968 rows, bars B1 to B7).
4. The final plan (`PLAN.md`), 13 feature records, and Motion's prototype with its own red team.
5. Owner approval of the critical path (2026-12-19), then the build: 7 parallel agents, one per record.
6. On 2026-12-19, the session on Shrey's machine (arm64) pushed two commits to `feat/set-engine`: the
   licence root and the per-CPU oracle corpus. Both are kept.
7. The pitch mock named a real drinks brand. Every Set file now writes it as `BRAND`.
   - Commits made before 2026-12-19 evening still carry the old text in history, both on this branch and on
     the first pushes of `feat/set-contracts` and `feat/set-engine`. Their tips are clean.
   - Rewriting that history would need a force-push, so the owner decides whether to do it.
   - The agency name (Catapult) stays: develop's own app code already names it.

## 3. Owner decisions (all recorded in the feature records' decision chains)

| # | Decision |
|---|---|
| O1 | Keep strict fire lanes; a per-item "service aisle" exemption later |
| O2 | Approve the npm licence root `production-tool/set-engine` (done: `licences/policy.toml` on `feat/set-engine`, with KenPixel ruled CC0) |
| O3 | Yes: a media licence tier before any kit textures |
| O4 | The engine is a package, `production-tool/set-engine`, imported by source like canvas-engine |
| O5 | A new cast member, "Set agent" |
| O6 | Yes to both `why` (per item, 280 characters max) and `fix_patch` on issues |
| O7 | Auto-pin on, with a per-person setting |
| O8 | 32 px controls on a fine pointer, 44 px on coarse |
| O9 | Metres only |
| O10 | Show the 2 and 4 people/m² figures, with "for the picture, not a safety assessment" |
| O11 | Later |
| O12 | Opus 5.5 at medium effort for layout and change steps, low for fix rounds; measure it in the eval |
| O13 | A new `flags.setVideo`, with live checks |
| O14 | Follow the person's light or dark choice |
| O15 | Comments only |
| MO1 | Motion is a package |
| MO2 | Motion's licence root is approved |

Standing rules from the owner:

- One `feat/<slug>` branch per record, pushed, with **no PR until it is tested on UAT**.
- Brand art is a local mock only; committed files use `BRAND`, `FESTIVAL` and fictional names.
- Motion needs more work later. Set goes first.

## 4. The branches

Critical path: `set-contracts → set-engine → set-node → set-plan-relay → set-agent → set-views`.
All six records are `building`, approved by Shreyansh Soni.

| Branch | What it adds | Contains |
|---|---|---|
| `feat/set-contracts` | Plan schema (`set-engine/src/plan/schema.ts`, generated `contracts/set-plan.schema.json`, `set-kit.json`), the optional `sets` map in the document, the `set_plan` op, link rows, mirrors (README item 44) | develop |
| `feat/set-engine` | The prototype ported to a TS package `production-tool/set-engine` (`three` 0.181.2), harness, acceptance suite, CI step, nightly workflow (manual), device matrix, licence root | contracts |
| `feat/set-plan-relay` | `relay/setplan.py`: the stateless `set_plan` op (site, units, people, change steps), prompt `set_plan.v1`, eval with 6 recordings, `scripts/set_plan_try.py`, mock relay answer (`web/src/relay/mockSet.ts`) | contracts |
| `feat/set-views` | The Shots workspace, stills (1600 px long side), sending views to the Storyboard as `layout` refs, Geist fonts for sign text | engine |
| `feat/set-node` | The Set card and room on the canvas: Plan and Orbit views, pick, move, turn, size, box select, Kit drag, checks dock, Fix, pins | engine, views |
| `feat/set-agent` | Claude in the room: Ask box, rounds (compile and check, up to 3, pins never move), proposal cards with ticks, Apply as one undo step, Set agent figure. **Contract change (README item 45): Set becomes a generating node and a Brief may feed a Set. Needs the owner's OK.** | everything above, relay included |

**`feat/set-agent` is the integration branch.** It carries every Set branch, so deploy that one to UAT.
`feat/set-engine-acceptance` was merged into `feat/set-engine` and is not pushed separately.

## 5. Tested so far (2026-12-19, cloud session, x86-64)

- **Engine** (`feat/set-engine`):
  - unit tests 282 pass, browser pixels and probes pass, lint clean;
  - acceptance PR tier `RESULT: pass` (round1 to 8 and fuzz; B6 timing rows quarantined unless
    `SET_BENCH_TIMING=1`);
  - the oracle goldens were re-recorded from the prototype with the same `BRAND` text replacement, so they
    stay an independent oracle. The corpus golden was unchanged.
- **Integration** (`feat/set-agent`):
  - web type-check and lint clean, and all 3,352 web unit tests pass;
  - relay tests pass;
  - all 16 Set e2e tests pass, and the agent spec passed 12 of 12 over 4 repeats.
- **Fixed today:**
  - **The Set agent's proposal came back stale.** An edit made within about 250 ms before Ask got its new
    version only after the ask, so Apply stayed disabled. The ask now waits for `doc.flush()` before taking
    its base version (`web/src/set/agent/useSetAgent.ts`). On UAT, this would have disabled Apply whenever a
    person edited, then asked quickly.
  - The Orbit e2e specs seeded a Set before the canvas existed, and now wait for it as the other specs do.
- **Fixed 2026-12-21 (UAT: what the Producer was sent):**
  - **Linked pictures never reached the model.** The Refs tab's pictures (linked with L) and the linked Brand
    Clan's logo now go as `setPlan.refs`, at most 4 (site map first, logo last), each with its name and ref id
    (an art slot's `image` takes the id), uploaded once, with each step's first round, never a fix round
    (`web/src/set/refs.ts` refsToSend, `set/agent/jobs.ts` setPlanRefs, `loop.ts`, `useSetAgent.ts`). The
    relay passed `name` nowhere: it now goes as the picture's label (`relay/setplan.py` refs_for).
  - **The brief and brand cut** (`contracts/common.schema.json` opReads.set_plan): the proposition (whole)
    and the insight now go, in 2,200 characters; the context keeps the palette, in 3,200. The Brand Clan send
    row lists only what the op reads (`ui/sendRows.ts` brandClanSendRow: a Set says colours, not type).
    The brief has no objective to send: `briefSpine` holds none (see section 8).
  - **Cameras** were sent and dropped by the relay; they now go, compact (`setplan.cameras_for`).
  - The prompt's "What you get" (`relay/prompts/set_plan.v1.md`) and the send rows say what arrives.
  - The relay's `director` trace for `set_plan` carries `received`: counts, roles, brief parts and context
    kinds received and read (no words, names or pictures), in `/aws/lambda/<relay>`.
  - A linked Ideation route already went as `brief.route`, and a Research node as background research: a
    test pins both (`web/src/set/agent/context.test.ts`).
  - Needs both deploys: the relay Lambda (names, cameras, the opReads row, the prompt, the trace) and the web
    (refs, the opReads row, the send rows).
- **Fixed 2026-12-21 (UAT: what of the brief reaches the Producer and the Director):**
  - **R25: 6 of 16 mandatories, each cut at 120 characters.** `briefSpine` mandatories and don'ts now hold 20 lines of
    400 characters each (`contracts/common.schema.json`, `web/src/brief/spine.ts` BRIEF_SPINE), and the plans' budgets
    (opReads write and shot_list 18,000, set_plan 24,000 characters) keep every line whole before any softer part. A
    Brief node frozen before is offered the fuller spine from its Booth's Check for a newer version, though the brief
    is the same ("More of this brief can be read: update?", `web/src/brief/model.ts` freshness).
  - **R13: Budget & scope and Open questions never reached the Producer.** New spine parts `scope` and
    `open_questions`, read by set_plan only (opReads; the web sends them with no other job: `brief/model.ts`
    NARROW_PARTS). The prompt (`relay/prompts/set_plan.v1.md`) treats an open question as an unknown: an assumption
    taken from the brief and the scope, said in the words for the person to confirm, never a number from nowhere.
  - **R15: a brief picture showed only its file name.** Brief Maker's Your pictures: tap one to say what it is
    (`caption`) and what it is for (`role`: mood, texture, arrival, demo zone, …), stored on `reference_assets[i]`.
    The pictures a person named reach set_plan as words (`pictures`: "texture: Bamboo slat wall"); the pictures
    themselves do not (a Brief node holds no picture bytes).
  - **The Brief Booth's Feeds** says a Brief can be linked into a Set too, and lists a Set it feeds.
  - **R23: "Updated to v2" in Ideation's Portals, "v1" everywhere else.** The Portals row counted the board's takes
    of the brief (1 when made, one more per Update) and said them as a version. It now says "Updated · just now" and
    "updated once"; the brief's own version (its lock number) is what every place says (`app/src/frame/portalsModel.ts`,
    `app/src/components/updateSteps.ts`, Lineage `app/src/shell/nui/drawerData.ts`). A kit still says its own versions.
  - Needs both deploys, the relay first: a relay from before refuses a spine with the new parts or longer lines.
- **Fixed 2026-12-22 (UAT: the Set agent says and does what was asked):**
  - **Turns (#554).** The plan's yaw runs anticlockwise as the plan shows it (0 south, 90 east, 180 north). The
    Producer now answers `turn_cw` (degrees clockwise from how the item stands) and the relay makes the yaw, the turned
    area or the turned line (`relay/setplan.py` turned). The card says "turned 40° clockwise", never a raw yaw.
  - **Sizes (#560).** A crowd check gave the free ground left in an area as if it were the area's size. It now gives
    both (`set-engine/src/plan/people.ts`). New areas show their size on the card, and a size the ask gives that
    nothing on the plan has is said (`web/src/set/agent/heed.ts`).
  - **Words (#556, #557).** "As you asked" is taken out of the Producer's words, and "everything stays clear" goes when
    the changes add a check of the ground (`loop.ts` ownWords, checkedWords). The relay says whose checks a round carries
    (`issuesAre`): a first round's were read as the last answer's to fix. The card names the changes the added checks are
    about, and any path, fence or structure of 20 m or more it moves.
  - **Notes of several points (#528).** A list of 4 points or more goes in up to 4 parts, each a call on the set the part
    before left; the fix rounds follow once. A part that runs out of time is halved; after 3 such calls the points left
    are named as not done and the rest is kept (`web/src/set/agent/note.ts`, `loop.ts`).
  - **Names (#539).** The label always went with the item; the prompt never said what it was. The relay now sends
    `names`, and the view names a prop, deck or can somebody named.
  - **Focus (#533)** and **areas in the diff (#527).** The chip says "Focus, not a limit", the card counts the changes
    outside it, and a changed area reads "moved 6 m north · 43 → 60 m²".
  - Needs both deploys, in either order: the relay (turn_cw, names, issuesAre, the prompt) and the web (the rest).
- **Not run here:**
  - the image suite: this container cannot reach Debian's mirror, so CI builds the image;
  - B6 timing rows on a fixed machine;
  - the device matrix (`production-tool/set-engine/acceptance/device-matrix/CHECKLIST.md`);
  - a live (paid) eval.

## 6. Run it locally

```bash
git fetch origin && git switch feat/set-agent      # the integration branch
cd production-tool/set-engine && npm ci
npm test                       # unit + oracle (x86-64 corpus.json, arm64 corpus.arm64.json)
npm run test:browser           # pixels, probes
npm run acceptance             # PR tier, about 10-15 min; acceptance:full adds timing rows
npm run harness                # the engine harness in a browser
cd ../web && npm ci && npm run dev
# In the app: config switch "All flags on" turns on flags.set; + Node > Set adds a Set card.
npx playwright test e2e/set --trace off             # the Set e2e
cd ../relay && uv run pytest -q                      # relay tests (set_plan included)
uv run python scripts/set_plan_try.py --help         # one set_plan call against a running relay
```

The mock relay answers `set_plan` from the contracts' festival example, so the Ask Claude loop works with no key.

## 7. UAT

- Run Actions → Deploy → Run workflow **from develop**, with environment `uat` and `ref` = `feat/set-agent`
  (CLAUDE.md, UAT). Agents deploy to UAT only when asked.
- Set is behind `flags.set`. UAT must have it on in its config, or pick "All flags on" if the switch is
  offered there.
- The owner's UAT walk:
  - **Room:** add a Set; move, pin and undo; switch Plan and Orbit; fix a fire-lane check.
  - **Claude:** Ask Claude, or Build from everything linked on an empty set; review, untick, Apply and undo; pin an
    item, ask Claude to move it, and see the refusal.
  - **Shots:** save a shot (C); send views to the Storyboard and find them linked there.
- Take a performance trace of the preview on a festival-sized set (set-agent's open question).

## 8. Waiting on the owner

1. Approve the README item 45 contract change on `feat/set-agent`: Set becomes a generating node, and a
   Brief may feed a Set.
2. Should S3.21 be split, so its pixel half stays a hard gate (its timing half is quarantined)?
3. Do 8 to 10 minute PR runs of the full acceptance suite stay, or is the fuzz trimmed (`SET_FUZZ_SEEDS`),
   leaving the rest to the nightly?
4. Should Dex send set views as layout guides to frame jobs (`jobs/candidates.ts` drops them now)?
5. Approve the paid live eval (`relay/eval/set_plan_eval.py record`), to measure effort levels (O12).
6. Which fixed machine runs the nightly B6 timing rows (`.github/workflows/set-engine-nightly.yml`)?
7. Does a fresh red team attack the port before set-node builds on it, or only before launch?
8. `licences/fonts.toml`: say that the repo Geist files now also ship in the web build (a person's licence
   approval).
9. Whether to rewrite the old commits that carry the brand text (needs a force-push).
10. Motion: MO3 and the next round of Motion work.
11. Delete the stray private repo `Napkin-Studio/set-tool` by hand (Settings → Danger Zone); the API
    refused.
12. The brief's objective: `briefSpine` has no objective part (Brief Maker's `objectives` never reach any
    agent). Adding one is a contract change to `briefSpine`, `web/src/brief/spine.ts` BRIEF_SPINE and every
    Brief node's frozen spine; say whether the Producer (or every op) should read it.

## 9. Next steps, in order

1. The owner's UAT walk on `feat/set-agent` (section 7).
2. Fix what UAT finds, on the branch where the code lives, then merge forward: contracts → engine → views →
   node → agent, and contracts → relay → agent.
3. Open PRs into `develop`, one per record, in critical-path order, once the owner says.
4. Then `set-engine-worker`, `media-licence-tier`, `set-dressing`, `set-clip` and `set-to-video`
   (`features.md`).

## 10. Gotchas

- **`.clan` records are ZIP files** (`*.clan binary`), so git cannot merge two edits to one record.
  - `feat/set-node` and its descendants carry an extra build-log entry and decision in
    `features/set-engine.clan` (SetView resize, pose and pick).
  - When merging engine forward, take the engine branch's record, then re-add node's entry with
    `clan patch-data` (the whole `build_log` array) and `clan patch-decision`.
- `scripts/check.sh`'s image suite needs a docker that can build the image. Without docker it skips, and CI
  builds the image.
- Under load, `image-editor/delayer.spec.ts` can flake (it passes alone). Rerun on a quiet machine.
- On arm64, the oracle corpus is `test/golden/corpus.arm64.json`, because the prototype's float maths
  differs in the last bit.
- Old git bundles sent from the cloud session predate today's work and carry the brand text. Delete them,
  and pull from GitHub instead.
- Commits are made as the owner (`Shreyansh Soni`), with no Co-Authored-By trailers (CLAUDE.md).

## 11. Where to read more

| Read | For |
|---|---|
| `docs/production-tool/set/PLAN.md` | The plan: decisions, build order, bars, risks |
| `docs/production-tool/set/features.md` | The 13 records and the critical path |
| `docs/production-tool/set/docs/ui-spec.md` | The interface |
| `docs/production-tool/set/docs/integration-plan.md` | Every napkin-os file the node touches |
| `docs/production-tool/motion/README.md` | Motion: status, format, red-team results |
| `scripts/feature show <slug>` on each branch | That record's design, log, open questions and next step |
