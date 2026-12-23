# Production Tool relay

Python 3.12 AWS Lambda behind a Function URL (CloudFront sends `/api/*` here).
Implements `production-tool/contracts/relay-api.schema.json`, contract 3
(features/contract-v3.clan).

## Contract 3

- A `JobRequest` or `JobAnswer` whose `contractVersion` is not "3" gets 400 `invalid_input`
  "This build reads contract 3; reload the page." before anything else is read; nothing is written.
- A job carries `tenantId`, `projectId`, `startedBy` (`human:<participantId>`), `crew` (dex plans,
  wren (Fin) films, edie stitches, …), `node`, `nonce` and `purpose`. Any member of its agency may read
  it, stop it and answer its question; its cost stays on its starter's budget.
- An op contract 3 names but the relay does not build (cutout, a resize that re-edits a still)
  answers 422 `capability_missing` (tests/test_contract3.py).
- When the director asks (`question`), the job waits in `needs_input`: uncharged, holding no
  in-flight place or provider slot, never timing out. `POST /jobs/{jobId}/answer` (`JobAnswer`)
  records the first answer (`answeredBy`, `answer`) with the ledger's conditional write and re-runs
  the director on the same job; a second answer is 409 `AnswerConflict` with the winner. Change is
  a new job with `input.answer` and `parentIds: [jobId]`. Locally, words with `[ask]` make the
  passthrough director ask (a Mock run of the whole flow). Skye (`write`, writer.py) never makes a
  person answer a question that offers no choice: a nudge with one option ("Draft it") is answered
  for them and she drafts (skye.v3); a real choice or a missing fact still waits in `needs_input`.
- Stitch: a clip with `endCard` is left out of the stitch payload (stitch draws its own card).
- Change this… (`remakeWith`, features/make-and-edit.clan): the parent job's held request (its full `_req`;
  a patch's or feel's clip request is kept on it as `_clip`) is rebuilt with only the delta changed:
  camera.movement and words as a clip (the parent's model and seed), a moment as a clip_patch snapped by
  `time_rules.moment_window`, the feel as a clip_edit. `Job.remake` records the parent and the delta.
- Render ad from a timeline (`input.timeline`): `timeline_layers.py` checks the plan and draws each text
  and the person's end card into PNGs (typeset.py); stitch's timeline mode (`stitch/timeline.py`) renders it.
- The library is shelved: `GET /library/{shelf}`, `GET|POST /library/{shelf}/{key}[/{ver}]`, at
  `tenants/<tenantId>/library/<shelf>/…`; kinds key, brand_kit and format_pack.
- The director runs its newest bundled prompt (`director/claude.py` PROMPT_VERSION, the newest `prompts/director.v*.md`)
  unless config.json pins one (`director.promptVersion`: director.v17 to v19 are bundled besides director.v20, for a rollback; a pin
  to a prompt that is not bundled logs a warning and keeps the default); its role lines are written from
  common.schema.json's `refRoleTable` at load. A prompt older than v6 in config.json fails the job loudly.

| File | What |
|---|---|
| `service.py` | Routes, job ledger, quotas, fair-share queue, spend stop, the Runway floor, output copy |
| `identity.py` | Who is asking: `who(method, path_and_query, headers, body) -> {"pid", "h", "t", "name"?, "tenant"}` or `None` (then 401) |
| `rank.py`, `time_rules.py` | Order keys and the note window, the twins of clan-store's (contracts/examples/ranks.json, windows.json) |
| `store.py` | `MemoryStore` (tests, local) and `DynamoStore` (Lambda) |
| `blobs.py` | `LocalBlobs` and `S3Blobs` (`in/`, `out/`, `ads/` keys) |
| `runtime.py` | `config.json` cache (30 s, keeps the last good one), its defaults (`with_defaults`: routing, flags, from config.schema.json), provider keys from Secrets Manager |
| `handler.py` | Lambda entry: HTTP and the one-minute EventBridge sweep |
| `local.py` | The dev server |
| `providers/base.py` | The adapter interface (harness lane writes `providers/<name>.py`) |
| `producer/` | The harness for Claude with tools, step by step (features/producer-harness.clan). Nothing here calls it yet; `python -m producer show <run folder>` prints a run |
| `director/base.py` | The director hook, with a passthrough default |

## Run it locally (no AWS)

```bash
cd production-tool/relay
uv run python -m local            # http://localhost:8787
```

- Standalone (no `SERVICE_KEY`, no `TOKEN_SECRET`), every request is the local person:
  `NAPKIN_LOCAL_USER="handle@agency"`, else `local@napkin`. The startup line says who it runs as.
- Behind napkin-web (the full stack), set `SERVICE_KEY` to the same dev value (32 characters or more)
  napkin-web holds: every request must then carry napkin-web's service credential
  (`Authorization: Bearer` and a signed `X-Napkin-User`), as on AWS.
- Tenants on: `NAPKIN_LOCAL_TENANTS="napkin,acme"`, else `napkin` and the local person's agency.
  Everyone in an agency shares its projects and library; other agencies get "not on for your agency".
- `--port` and `--data <dir>` (default `.local-data/`) choose where it listens and keeps files.
- Routes answer both bare (`/jobs`) and under `/api` (`/api/jobs`). CORS is open.
- `GET /me` says who the relay takes the caller to be (`relay-api.schema.json#/$defs/Me`):
  participant id, handle, team, workspace, today's remaining quotas and saved projects.
- Documents live in the library of Napkin OS (napkin-web), not here (features/production-in-library.clan). The relay's own `/clan*` and `/projects*` routes were retired 2026-11-23 and deleted 2026-12-02 (features/pt-cleanup.clan); they are now 404. Old `tenants/<tenantId>/projects/` and `clan/` objects are left where they are: nothing is imported into the library.
- Pruning, once the data has been studied: `scripts/prune_workspaces.py` (dry run unless `--yes`; see its docstring).
- Uploads: `putUrl` is `http://localhost:8787/_upload/in/sha256:…` (PUT the bytes).
  Files are served from `.local-data/` at `/in/`, `/out/` and `/ads/`.
- Config: `contracts/examples/config.testing.json` with every step routed to
  `mock`, or `LOCAL_CONFIG=path/to/config.json` (re-read every 30 s). With a config
  that routes to Runway and `RUNWAY_API_KEY` set, inputs reach Runway inline (data
  URIs), since it cannot fetch `http://localhost`.
- Providers: whatever `providers/<name>.py` adapters exist. Without
  `providers/mock.py`, a stub stands in for mock: after 2 s it returns the
  job's first input asset as the output, labelled `kind: "mock"`.
- Director: `director/claude.py` (`make()`) when a model is configured, otherwise the
  passthrough (the shot list is split evenly from the script). To run the real director, the
  character cards and Skye on your own Claude Code login, start the relay under the one local
  model backend: `../../scripts/model-local run uv run python -m local` (the anthropic wire with
  `NAPKIN_MODEL_BASE_URL` on 127.0.0.1:8797, answered by `claude -p`; model.py refuses that URL
  on Lambda). The config's Bedrock ids (`eu.anthropic.…`) are accepted there as they are.
- Stitch runs in-process when `ffmpeg` is on the PATH.
- Local mode accepts `http://localhost` asset URLs; AWS requires `https://`.

## Who is asking

Every route but `GET /health` and `GET /config` takes its person from `identity.who(...)`
(features/drop-hackathon-extras.clan, features/os-sign-in.clan). It fails closed: with no identity,
every other route answers 401 `unauthorised`.

- On Lambda the source is napkin-web's service credential
  (`docs/contracts/production-tool-identity.md`): `Authorization: Bearer <SERVICE_KEY>` and an
  `X-Napkin-User` claim signed with the same key (Secrets Manager, re-read at most every 5 minutes;
  `new,old` during a rotation) and bound to the method, path, query and body. The only other
  credential is the Deck's read-only assets pass (`X-Napkin-Identity`, `aud: "assets"`, `TOKEN_SECRET`).
  Browsers never reach the relay: napkin-web calls it.
- The person's agency is their tenant. Only agencies with `enabled: true` in the tenants table
  (`TENANTS_TABLE`) may use the tool; anyone else gets 403 `flag_off`. Turn one on or off with
  `scripts/tenants.py` (a person's credentials). Every job carries the internal `_tenant`, and
  request logs carry `tenant`.
- Projects and the library are the agency's (`tenants/<tenantId>/…`). Quotas and in-flight
  limits stay per person (`participant_id` of agency and handle). A blocked name or team/name is
  refused on every write ("This name has been blocked.").

## Tests

```bash
uv run pytest        # offline: hand fakes and moto
```

## How a job moves

`POST /jobs` checks, in order: the ledger (same `jobId` → the same job, never a
second submit), flags and routing, the spend stop, the in-flight limit
(`queue_full`), the daily quota (`quota_exhausted`). Then the job is `queued`
and tries to take a slot at the first provider in `config.routing[op]` whose
sheet supports the op and whose concurrency (sheet `concurrency.image|video`)
has room. Jobs that find no slot wait in the fair-share queue: participants
with fewer jobs at a provider go first, then the oldest. Every poll of a
queued job retries for that job only; the minute sweep advances jobs nobody
polls, so closed tabs give their slots back.

Submit outcomes: an id → `submitted`; `Moderated` → `failed/moderated`, never
retried or rerouted; `CapabilityMissing` or `provider_unavailable`/`queue_full`
with `accepted=False` → the next provider; any other exception → `uncertain`
(the provider may have it; it is never sent again).

Runway is the floor (features/runway-fallback.clan): when `config.routing[op]`
names `runway`, a job's chain is its routing (or the picked provider) with Runway
last. A provider in front of Runway that fails for a provider or account reason,
before or after submit (uncertain and timeouts included), sends the job once to
Runway's default model for the op; `Job.fallbackFrom` and `fallbackReason` say so.
Moderation and invalid input never move, and Runway failing fails the job. A new
provider is an adapter (`providers/<name>.py`) plus its sheet; the chain needs
nothing else.

Polls call `status` no faster than the sheet's `minPollS`. On success the
outputs are downloaded, hashed and written to `out/sha256:<hex>` before the job
is `completed`. Failed and uncertain jobs carry `error` inside the `Job` body
(the Job schema allows it); route errors are non-2xx `ErrorResponse`s.

Spend: the higher price among the routed providers is reserved at admission and
re-reserved at the chosen provider's price; the confirmed cost replaces it when
the provider reports one. A sheet with no price reserves $1. A job that falls
back after its first provider may have charged keeps that reservation, and the
spend stop applies again to Runway's price.

## The Claude steps (features/claude-layer.clan)

Every Claude step runs on Opus 5.5 (`director/claude.py` PER_CLICK and SHOT_LIST) at effort medium, unless
`config.json director.efforts.<step>` says otherwise (`generate`, `frame`, …, `shot_list`, `write`, `cutdown`,
`edit_plan`, `read`, `picture_check`; no deploy). The picture cards keep their own model (`cards.py` CARD_MODEL, Sonnet 5.5, or
`director.cardModel`). Rolling back is config too: `perClickModel`/`shotListModel` to Sonnet, `promptVersion`
`director.v18`, `flags.autoModel` false.

- **One call per job, inside the request.** POST /jobs runs in one 60 s Lambda, so Dex gets what is left of
  `director.ROOM_S` (52 s) less the submit's 6 s, at most 40 s (45 s for a plan), in one try. With under 12 s left
  the words go as written ("Dex ran out of time…"). The cards (6 s) and the pictures (3 s) are fetched in parallel.
- **What Dex sees.** A region_edit's picture with the area tinted (`region/image_ops.mask_overlay`), a clip's first
  frame (and the frame it lands on), a frame's @anchor and @previous: our own store only, never with Claude off.
  The routed model's card (`model_cards.py`, the image and video guides) is in the sheet Dex reads.
- **Auto.** With `autoModel` and no pick, the dearest candidate is reserved; Dex picks (`autoModels`), the checks
  run on that model's sheet, and the reservation settles to it before the submit (`Job.autoModel`).
- **New steps.** `read` (Nell reads a PDF or text file once, `docread.py`, the excerpt kept by hash under
  `excerpts/`), the free edit plan (a region_edit with `input.editPlan`, `editplan.py`) whose steps run on the
  passthrough, and the shot list's continuity sheet.
- **The picture check** (features/pt-producer.clan). A frame with `input.check` makes no picture: Dex looks at one
  reference or frame (1024 px), up to six of its references (512 px) and every reference's card, against what it
  should show (`picturecheck.py`, `picture_check.v1`, one try of up to 40 s), and answers `Job.check` (pass, fix with
  the redo's words, or unverifiable). Free on the provider, Claude's spend on the job. Claude off, a timeout, a failed
  call or an answer off the contract read as unverifiable by none and the job completes; the relay never redoes the
  picture (the web's Producer run decides its one redo). Effort: `director.efforts.picture_check`. Eval:
  `eval/picture_check_eval.py` (hand-written recordings until the feature's live test records them).
- **Storyboard frames that follow on** (features/pt-storyboard-continuity.clan, `flags.storyboardContinuity`, off by
  default). On, the director runs `director.v22` (unless `director.promptVersion` pins one): the shot list writes each
  shot's `staging`, `continues_from` and `needs_views` (held by `staging.py settle_plan`, never refused for them); a frame
  sees @anchor (light and colour only) and @previous, and sends @previous only when the shot follows on from it (listed
  in `added` as `previous`; `picks.room` counts it only when it goes); the storyboard's own frames come as offered
  pictures with a frame card (`cards.py`, `cards/frame-<hex>.json`); a redraw may be given and send them too; asking for
  the camera the shot already has is no error. The picture check runs `picture_check.v2`: a frame against `before` and
  `staging`, and kind `storyboard` (every frame in order, one problem per frame to redraw). Off, the relay drops
  `staging` and `before` at admission and refuses a storyboard check and a redraw with the storyboard's frames
  (`flag_off`), so every job runs as before on v21 and v1. Evals: `cont_*` (director) and `frame_cont_*`, `sb_*`
  (picture check), hand-written until the live test records them.
- `scripts/director_try.py --go` times each step on the real model (a person runs it; it calls nothing without
  `--go`).

## Logs

One JSON line per request: `method route participant jobId op provider model
status latencyMs state error costUsd`. The saved Logs Insights queries are in
`infra/envs/hackathon/observability.tf`.
