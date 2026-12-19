# Motion: feature records (design drafts, all `exploring`)

Six records that take Motion from the prototype in `docs/production-tool/motion/` to a real Production Tool node that can be
tried on UAT. Each record is one PR into `develop`, on `feat/<slug>`, owner Shreyansh Soni. Every `design.approved_by` is empty:
no design here is approved, and no feature code is written until the owner approves each one (CLAUDE.md, workflow step 3).
The JSON files have the same keys as the Set records. They pass `features/feature.schema.json`, and they would pass the
`designed` gate's structure checks (`scripts/feature` `verify_one`) once an owner approves them.

## Build order

| # | Slug | Title | Depends on | Size | Relay/stitch deploy? |
|---|---|---|---|---|---|
| 1 | `motion-engine` | Motion engine: the prototype as a TS package | none (waits for red-team round 1's fixes) | 1.5-2 w | no |
| 2 | `motion-contracts` | Motion: the document map, spec schema, links, the motion_spec op and the flag | `motion-engine` | 3-4 d | no (the relay learns the fields in #4) |
| 3 | `motion-node` | Motion node and room: live preview and the checks dock | `motion-engine`, `motion-contracts` | 2 w | no |
| 4 | `motion-agent` | Claude makes and fixes Motion cards (motion_spec) | `motion-contracts`, `motion-node` | 1.5 w | relay first |
| 5 | `motion-render` | Render a Motion card to a take the Edit room uses | `motion-node` | 1.5 w | no (opaque cards on V1 use today's stitch) |
| 6 | `motion-edit` | Motion overlays and stingers in the Edit room and stitch | `motion-render` | 2 w | relay and stitch first |

Sizes assume agents build and the owner reviews, as the Set records do. Total about 9-10 weeks of work. With #4 run
alongside #5 and #6, it takes about 7.5-8.5 weeks end to end.

```
motion-engine ─▶ motion-contracts ─▶ motion-node ─┬─▶ motion-render ─▶ motion-edit
                                                  └─▶ motion-agent   (in parallel with render and edit)
```

## Critical path

The demo the owner asked for has five parts. Claude makes a card from a node, it previews live, the checks show, and
cards, stingers and overlays go into the film the Production Tool cuts. The path to it is:

`motion-engine → motion-contracts → motion-node → motion-render → motion-edit`. That is about 7.5-8.5 weeks, plus
`motion-agent`, which runs alongside after `motion-node`. Its relay half (motionspec.py, prompt, eval) can start as soon as
`motion-contracts` merges.

The earlier, smaller demos fall out of that path:
- After #3, a person makes and checks cards in the room on UAT.
- After #3 and #4, Claude makes and fixes cards.
- After #5, opaque cards (title, 3D end card) go on V1 and render through today's stitch, with no relay or stitch deploy.
- After #6, lower thirds, confetti, light leaks and stingers go in as well.

## Owner decisions, and what each blocks

The recommended answer comes first in each row.

| # | Question | Recommendation | Blocks |
|---|---|---|---|
| RT | Red-team round 1 on the Motion engine is still running. UAT gets the fixed engine (already answered). Which gate hash does the port start from? | Port from the hash recorded after the fixes. The frozen red-team rows become CI tests. | `motion-engine` (start) |
| MO1 | Should the engine be a package or a folder in web? Give one answer for Set's O4 too. | Package `production-tool/motion-engine`, like set-engine. | `motion-engine` |
| MO2 | Approve the licence root `production-tool/motion-engine` in `licences/policy.toml`. A person sets `NAPKIN_LICENCE_APPROVED`. | Approve it, in the same change as set-engine's root if they land close together. Its only runtime dependency is three (MIT). | `motion-engine` |
| MO3 | How does the flag turn on for UAT only? UAT and staging both proxy `/production` to the one hackathon relay, which reads one `config.json`. | Web shows Motion only when `config.flags.motion` is on **and** a UAT-only build argument is set in `deploy.yml`, next to ROSTER. No Terraform. The alternative is a napkin-web env var folded like `flags.dogfood`, which needs a person's terraform apply. | `motion-contracts` (and Set's flags.set rollout) |
| MO4 | What do we call it in the contracts? `linkRole` already has `motion`, which means "a video to move like". | Use `motion` for the node, endpoint and customdata kind, and give the card → Film link the role `graphics`. | `motion-contracts` |
| MO5 | Who signs Motion's cards in the Booth? Same question as Set O5. | Edie, who edits and already draws the film's words. | `motion-node`, `motion-agent` |
| MO6 | Which model and effort per round? Should Claude also see a contact sheet of its render? | Opus at medium for make and lower for fix rounds, measured in the eval. Leave the contact sheet out of v1. | `motion-agent` |
| MO7 | Which muxer, and in what order are codecs tried? Shared with set-clip. | mediabunny (MPL-2.0, unmodified) or mp4-muxer (MIT). Use H.264 where the browser can encode it, otherwise VP9 in MP4. Packed alpha in MP4 for transparency. | `motion-render` (and set-clip) |
| MO8 | Should overlays get a new Graphics row (track `motion`) or use V2? | A new row. V2 stays for footage (P3). | `motion-edit` |
| MO9 | Should stitch get more transitions (wipes, slides, zooms)? | Later. The Viewer would have to draw each one too. | `motion-edit` (scope only) |
| UAT | Should we test on UAT before any PR? The coordinator relayed this as the user's wish. | Build the records as stacked branches (each branched from the one before) and deploy the tip to UAT. Open PRs in order after the owner's walk. The pre-push hook still needs each record's design approved before its branch is pushed. | all |

Smaller questions sit in each record's `open_questions`: roles, ratio per Motion, keyframes, Safari, flashes as warn or
block, and others.

## How Motion interleaves with Set

The two can be built in parallel. Neither one's critical path waits on the other. They share code, so whichever lands
first builds the shared piece and the other reuses it:

| Shared piece | Built by (first to land) | Reused by |
|---|---|---|
| three pinned exactly at 0.181.2, three in web at the same pin and in `vite.config.ts` DEDUPE, checked by `dedupe.test.ts` | `motion-engine` or `set-engine` | the other |
| Fonts from the repo's `fonts/Geist`, `fonts/GeistMono` (already pinned in `licences/fonts.toml:146-159`), imported with Vite `?url` and COPY'd in the Dockerfile production stage | `motion-engine` or `set-engine` | the other |
| Playwright SwiftShader config, frozen red-team rows as CI, the CI step pattern after "Canvas engine" (`ci.yml:472`) | either engine | the other |
| `licences/policy.toml` roots: one person-approved change can add both | whichever is first; ideally together | |
| The Art Director overlay-room template (`campaign/sheet.ts`), card in its own layer | `motion-node` / `set-node` | |
| `web/src/ui/checks/ChecksDock.tsx` over the issue shape `{check, id, level, msg, fix}` | `motion-node` or `set-node` | the other, plus `motion-edit` in the Edit room |
| The browser round loop (`web/src/jobs/rounds.ts`): send, apply, check, at most 3 rounds, one undo step per round | `motion-agent` or `set-agent` | the other |
| `web/src/media/encode.ts`: WebCodecs, codec probe, packed alpha, muxer, upload | `motion-render` (smaller frames, earlier) | `set-clip` |
| Rooms' handling of a new local-render generation kind (`motion`, `set_render`) and Bin filters | `motion-render` | `set-clip` |
| A server render with headless Chromium (later; infra a person applies) | `set-render-relay` | could render Motion cards too |

A suggested interleave, two agent lanes:

| Weeks | Lane A (Motion) | Lane B (Set) |
|---|---|---|
| 1-2 | `motion-engine` (after the red-team fixes) | `set-contracts`, then `set-engine` starts |
| 2-3 | `motion-contracts` (rebased on set-contracts: same files) | `set-engine` |
| 3-5 | `motion-node` (builds ChecksDock) | `set-engine`, `set-plan-relay` |
| 5-6 | `motion-render` (builds encode.ts); `motion-agent` relay half | `set-node` (reuses ChecksDock) |
| 6-8 | `motion-edit`; `motion-agent` web half (builds rounds.ts) | `set-agent` (reuses rounds.ts), `set-views` |
| later | | `set-clip` (reuses encode.ts), `set-render-relay` |

Conflict hot spots when both are in flight:
- The contracts: `common.schema.json`, `document.schema.json`, `types.ts`, and the generated `validators.gen.js` and
  `app-template.gen.ts`. Land one, rebase the other and regenerate rather than hand-merge. Take README item numbers at
  merge time; items run to 43 today, so Set's planned "item 33" is stale.
- The canvas files: `nodes.ts`, `CanvasChrome.tsx`, `CanvasMount.tsx`, `links.ts`.
- The places a new package must be named: `ci.yml`, `check.sh`, `Dockerfile` and `policy.toml`.

## UAT, and what reaches staging

- **Web** (napkin-web's image, which bundles the Production Tool web app) goes to UAT with Actions → Deploy → Run workflow
  **from develop**, environment `uat`, `ref` = the branch. UAT holds one build at a time. An agent deploys only when
  asked.
- **Relay and stitch** are not per environment. UAT's and staging's `/production` both reach the hackathon stack's relay and
  stitch Lambdas (`infra/envs/uat/main.tf:370`, `infra/envs/staging/main.tf:283`,
  `features/uat-production-tool.clan`). They deploy with Actions → Deploy production tool, run on the branch itself.
  Three things follow:
  1. Relay and stitch changes (`motion-agent`, `motion-edit`) must be additive and do nothing until a Motion web sends them.
  2. Deploy them only from a branch rebased on develop. A branch behind develop rolls staging's relay back too.
  3. `config.json` is shared, so turning `flags.motion` on there alone would show Motion on staging (MO3). Set's records
     plan "a person turns flags.set on for UAT by a config upload", and that has the same problem.
- Nothing under `infra/` is needed if MO3 takes the build-argument route. The napkin-web env-var route needs a variable in
  `infra/envs/uat`, and a person applies it before the UAT deploy.
- Licence approvals by a person: the new npm root (MO2). The muxer goes into web, an existing root, and needs no approval
  unless the gate refuses it.
- Production: never.

## Risks found in the code

1. **The flag leaks to staging.** See MO3. It is not Motion-specific, and Set's rollouts share it.
2. **Relay and stitch deploys for UAT reach staging.** The hackathon stack is one stack.
3. **Firefox and CI's Chromium.** WebCodecs H.264 encoding may be missing. Playwright's Chromium likely has no proprietary
   codecs, and Firefox on Linux is the owner's browser. The plan falls back to VP9 in MP4, and the first task of
   `motion-render` checks this on real browsers. The same risk sits in set-clip.
4. **Alpha.** The document keeps clips as MP4 only, and stitch's static ffmpeg has no alpha-capable decode path the browser
   can also write. Hence packed alpha: the colour on the left, the matte on the right, unpacked with `crop` + `alphamerge`.
   The prototype's ProRes 4444 cannot be uploaded: it is over 32 MiB within seconds and has no mime.
5. **Two copies of three.** canvas-engine's precedent resolves each package's bare imports from its own node_modules.
   Without DEDUPE, Set and Motion each ship three.
6. **Fonts.** Web links Geist from Google Fonts (`web/index.html:10`), while the engine measures with the repo's TTF. The
   engine must register its own FontFace from the repo bytes, or fit and draw can differ.
7. **Module globals** in `motion.js` and `three3d.js` allow one card per page. The room, the card previews and the Edit
   room's Viewer need several at once.
8. **Naming.** `linkRole: "motion"` already exists (pt-media-inputs: "a video to move like").
9. **Red team.** Round 1 is still open. Set's nine cycles showed every fresh round found something, and only frozen
   earlier rows caught regressions. Motion has had one authoring round and a partial red-team round, so the port should
   expect fixes after UAT too.
