# Contract: the Ideation document

`ie.napkin.ideation`, app version 1.0.0, `schema_version` 1. Feature `ideation-board` (plan:
`docs/ideation/BUILD-PLAN.md`). The room's ideas on a board, grouped into campaign themes and built into one campaign
(a route) for each theme; then Greenlight, worlds, the judge, exports and sends, as Territories had them. Territories itself was
removed on 2026-12-06 (`features/territories-removal.clan`; its documents went to Trash); its contract, `territories.md`, is kept
for the route shape Ideation's campaigns still use.

| What | Where |
|---|---|
| The schema (draft-07, closed) | `app/templates/ideation/schema.json` |
| The validator | `engine/territory/contract.py` (board mode: a document with `board` is checked against this schema) |
| The fixtures (fictional: Linea, a weekend return by rail in Ireland) | `app/templates/ideation/example/` |
| The fixture builder | `engine/territory/ideation_build.py` |
| The pipeline | `app/templates/ideation/app/pipeline.yaml`, handler `run_ideation@1` |
| The maker | `crates/clan-sdk/examples/make_ideation.rs` |

## 1. Where it runs

Inside the middleware, as Brief and Research do. `server/napkin/handlers/run_ideation.py` calls
`engine/territory` in-process (its board mode, `engine/territory/board.py`, plus the world, judge and checks Territories
built). The document is the only state.

## 2. The flow

Three steps (owner, 2026-12-04):

1. **Board.** Insights (from a linked brief and research), then ideas: the room's, typed with who said them and a kind,
   and the agents' (starters once the insights land; then only on request). Then themes: the agents find them, the room
   moves cards, makes, names and redesigns themes. The board can be arranged as cards or by theme.
2. **Campaigns.** One route for each theme (`territories`, `origin.kind = board`, `origin.theme`). Pressing *Build the
   campaigns* is the `campaigns` gate's approval. Develop (worlds, checks, the blind judge) follows, as in Territories.
3. **Greenlight.** As Territories: `greenlit`, `sends`. **No document lock** (owner, 2026-12-04): the greenlight
   approval is the hand-off.

## 3. Members

`*` marks what the engine always writes (`contract.BOARD_MEMBERS`; `board`'s `ideas`, `themes`, `people`). The schema itself
requires none of them: the host starts every new document as `{}` and checks each write against the whole schema, so a
person's first card on a new board must pass alone; `runner.prepare` fills the rest from `seed.json` before the engine's
first write, and `run_ideation` takes a document with no `board` (a spin-off holds only `upstream` and `projection`) as a new
board. Kept from Territories with the same shape: `schema_version*` (const 1), `title*`, `upstream`,
`projection`, `finds`, `focus*` (`sources`, `insights`; an insight's `ticked` is optional and unused), `crew*`,
`territories*`, `greenlit*`, `asks`, `lookups`, `notes`, `sends`, `review`, `run*`. **Not in Ideation:** `expeditions`,
`journey`, `spread`, `actions`.

- `crew`: the five agents that write ideas (directions `core`, `feel`, `opposite`, `adjacent`, `outside`) and the room
  (`direction: yours`, id `cr_room`). Every campaign's `crew` is `cr_room`. Deck's and Production's "is this a
  Territories-shaped document" test needs `crew` to be a list (`engine/deck/inputs.py:436`,
  `production-tool/web/src/brief/routes.ts:26`).
- `run.gate.id` and `run.approvals` keys: `campaigns`, `greenlight`. `run.stage`: `board`, `campaigns`, `develop`,
  `greenlight`, `send`.
- A route: Territories' shape. `origin.kind` gains `board`; `origin.theme` names the theme it was built from.

### 3.1 `board*`

Maps keyed by id, not arrays, so a card typed while a job runs is neither lost nor contested. Ids are lowercase hex
after a prefix (a key containing letters such as "eur" or "cost" would trip the price lint).

| Member | Shape |
|---|---|
| `ideas{id_idea}` (≤150) | `text*` (1-280), `kind*` (`idea`, `question`, `line`, `reference`, `execution`), `by*` (`person`, `agent`), `agent` (when `by: agent`: `core`, `feel`, `opposite`, `adjacent`, `outside`, `review`), `who` (an `id_person`), `from` (an `id_insight`), `parents` (≤4 `id_idea`: built on, or combined from), `batch` (`b_` + hex: the cards one request made), `push` (`seed`, `same`, `opposite`, `next`, `rival`, `words`, `combine`, `thin`), `instruction` (≤300: the person's words given to the agent), `rests_on` (≤8 board cites), `suggested` (≤8 board cites nobody has accepted), `theme` (an `id_theme` or null), `placed` (true when a person put it in its theme), `state*` (`live`, `aside`), `picture` (asset id), `caption` (≤200: what the picture shows, written once by the Review agent; the agents read it in the picture's place), `at*` |
| `themes{id_theme}` (≤12) | `name*` (1-60), `line` (≤240), `rests_on` (≤8), `named_by*` (`person`, `agent`), `order*` (0-11), `was` (`{name, line}`: what a redesign replaced, for undo) |
| `people{id_person}` (≤12) | `name*` (1-40), `out` (taken out; their cards keep the name), `you` (the signed-in person) |
| `undo` (≤20) | `{label, writes: [{path, before}]}`: undo is a new write that puts `before` back |
| `dismissed` (≤200) | the ids of `propose` decisions a person ignored (Brief's `dismissed_proposals`): an ignored proposal stays ignored after a reload |

**`board_look`** (top-level, `x-clan-appearance`: the host rolls appearance writes into one entry and reads that flag on
top-level members only): `cards{id_idea: {x, y}}` (a card a person dragged), `zoom`, `show` (`all`, `room`), `arrange`
(`cards`, `themes`), `speaker` (an `id_person`), `size` (`s`, `m`, `l`: the cards' size on the board of cards, default `m`).

Ids: `id_idea` `^id_[0-9a-f]{6,12}$`, `id_theme` `^th_[0-9a-f]{6,12}$`, `id_person` `^pp_[0-9a-f]{6,12}$`. A board cite
is a Territories `cite` (`brief:<field>`, `f_…`, `fi_…`, `x_…`) or an `id_insight`.

## 4. Who writes what

**A person** (the app, `window.clan.patchData(path, value, {actor: 'human', action, rationale, pinned: true})`), one
decision per write, on the leaf path: `add_idea`, `edit_idea`, `set_kind`, `set_who`, `set_aside`, `restore_idea`,
`build_idea` (a card with `parents`, no model), `combine_mine`, `move_idea` (sets `theme` and `placed: true`),
`make_theme`, `name_theme` (sets `named_by: person`), `remove_theme` (*2026-12-21*: the theme set to null, its cards' `theme` and `placed` cleared, so they are new cards again), `accept_source`, `ignore_source`, `accept_proposal`,
`ignore_proposal` (adds the proposal's id to `board.dismissed`, citing it), `add_person`, `take_out`, `undo`. `board_look` is appearance: no reason needed, one rolling entry. **Adding a card never calls the middleware.**

**An agent** (the middleware, `run_ideation@1`): one decision per card, theme or campaign it makes, `kind: edit`,
`agent: <handler>/<key>`, e.g. `run_ideation@1.0/core` (`core`, `feel`, `opposite`, `adjacent`, `outside`, `review`), `action` the step's verb
(`seed_idea`, `push_idea`, `combine_ideas`, `suggest_source`, `find_theme`, `file_idea`, `redesign_theme`,
`build_campaign`, `caption_picture`, `thin_idea`), `targets: ["<doc>#board.ideas.<id>"]` (or the theme, or `territories[<id>]`), `cites` (what it rests
on), `reasoning`. A patch path no decision names is refused by the job (Brief's rule).

**Held.** A leaf path is held when the newest decision that wrote it is a person's (`docs/contracts/middleware-api.md`
§10.5). No agent step writes a held path. Where an agent would put a held card in another theme, or name a held theme
differently, it records `action: propose` with `proposed_value` instead; the app offers Accept or Ignore (Ignore is kept on `board.dismissed`).

## 5. Steps on `run_ideation@1`

| Step | Input | Model | Writes |
|---|---|---|---|
| `insights` | — | Sonnet 5.5 | `focus` |
| `seed_ideas` | — | idea model (Fable 5.2; fallback Opus 5.5) ×5 | 3-5 cards per agent |
| `push_idea` | `card`, `kind` (`same`, `opposite`, `next`, `rival`, `words`), `instruction?` | idea model | 2-3 cards (1 for `rival`) |
| `combine_ideas` | `cards[]`, `instruction?` | idea model | 1 card with several parents |
| `suggest_sources` | — | Sonnet 5.5 | `suggested` on the room's cards |
| `find_themes` | — | Opus 5.5 | `themes`, each card's `theme` (not held ones) |
| `file_ideas` | — | Sonnet 5.5 | `theme` on unfiled cards; may add one theme |
| `redesign_theme` | `theme` | Opus 5.5 | `name` (unless a person named it), `line`, `was` |
| `thin_areas` | — (themes must exist) | idea model | at most 3 thin directions, 1-2 cards each as that direction's agent (`push: thin`); a card that plainly belongs is filed in its theme, not `placed` |
| `caption_picture` | `card`, `image` (`{media_type, data}`: the page reads the card's picture and shrinks it to 1024 px; the middleware never fetches assets) | Sonnet 5.5 | `caption` on the card, once |
| `build_campaigns` | — | Opus 5.5 per theme + Sonnet checks | `territories`, `run`; then develop runs. A theme with no cards makes no campaign, and a campaign built from a theme that is gone or empty is taken off (`remove_campaign`, *2026-12-21*) |
| `more`, `push`, `rerank_routes` | as Territories | as Territories | as Territories |
| `recheck` | `territory_id` | Sonnet checks + the judge | the route's `checks` and `marks`, every route's `rank` (`world.recheck`: its words as they stand, the lead line included) |
| quick steps | as Territories (`greenlight_route`, `remove_route`, `answer_ask`, `record_review`, `approve`, `send_routes`, `set_lead`, `star_line`, `keep_feel`, `set_final`, `set_rights`, `pin_quote`, `lookup`, `place_pictures`) | — | as Territories |
| Make pictures | `frames` (`ids`, `card_id?`, `ok?`, `retry_*?`), `frames_approve` / `frames_leave` (`keys[]`), `frames_material` (`origin`), `frames_status`; `by` a named person (middleware-api §13a) | one Claude plan call, then Runway, behind the cost card and `NAPKIN_TERRITORY_IMAGES=1` | frames on the campaign's `pictures`, the files as `assets_put` |

"Same way" is the agent that wrote the card (`core` for a person's card); "Opposite" is `opposite`; "Next door" is
`adjacent`; "Challenge" (`rival`) is `review`; own words without a shortcut and combine are `core`.

The idea model is read from `NAPKIN_IDEATION_IDEA_MODEL`, default `claude-fable-5-2`.

**Per client** (features/ideation-fable-consent, owner 2026-12-06). On Bedrock, Fable runs only under the `aws_review` or
`provider_data_share` data-retention mode, which would keep prompts and answers for review. So a client's record says whether its ideas
may use Fable (`fable`, on unless someone turns it off), and the host sends that as `clan.client_models.fable` on every request:

- **On:** the idea stages ask for Fable 5.2 and name the Bedrock project `NAPKIN_IDEATION_FABLE_PROJECT` (made with
  `aws bedrock create-project --name napkin-fable --data-retention mode=aws_review`) in the `X-Amzn-Bedrock-ProjectIdentifier` header,
  so only these calls are kept for review; the account's own mode is untouched. No project set: none is named.
- **Off:** Opus 5.5, on the account's default project.
- **Fallback:** an idea call the account cannot make at all falls back to `claude-opus-5-5` once and says so in the log: the model is
  unknown, access is denied (no agreement, no permission on the model or the project), or the retention mode is refused.

Ideation's Booth (The agents) says which model writes the ideas and holds the switch; it reads and sets it through the frame endpoint
`/client-models` (`{client, fable: {on, by, at}}`; POST `{fable: bool}`, a person only). The setting covers all the client's boards.

## 6. Job status

`job.view()` returns `{id, state, progress{done,total}, stage, agent, reading}`: `agent` is the key of the agent at work,
`reading` a short phrase naming the card or insight it works from. The app's Booth and the frame's bottom line read
them.
