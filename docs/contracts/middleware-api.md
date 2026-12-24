# Middleware API — `napkin.middleware/1`

Status: **binding** for the host, the templates, the stand-in middleware and the
real one. Reads with: `docs/contracts/campaign-clan.md` (Contract 3 — what a
`change` may contain), `docs/contracts/os-layer.md` (Contract 4 — decisions,
addresses, M3/M4), `docs/contracts/peripherals.md` (Contract 5 — the
model, research, retrieval and layers ports behind the middleware).

The one HTTP contract between the Napkin host and the middleware. The host and
the templates depend on this document only — never on an implementation.

**The swap guarantee.** Two implementations exist: the dependency-free stand-in
in `mock-middleware/`, and the FastAPI middleware in `server/`. Both must pass
`mock-middleware/contract_test.py` **unchanged**. The suite names no
implementation, no port and no backend; if the real middleware needs the suite
edited to pass, the middleware is wrong or this contract is, and the fix is
made here first. Moving from one to the other is changing one value, the
`middleware` endpoint in `workspace.yaml`. No template, host or test code may
name the stand-in, its port, or branch on which implementation answered.

---

## 1. Request — host → middleware

`POST <endpoint>` where `<endpoint>` is `proxies.middleware.endpoint` in
`workspace.yaml` (path `/v1/tasks`). The app sends it through the host's
`clan://api-proxy` with `request_kind: "middleware"`; the host adds auth and the
`clan` context. The app never talks to the middleware directly.

```json
{
  "request_kind": "middleware",
  "payload": { "task": "extract_ask | research_lens | synthesise_findings | start_campaign | answer_question | compose_report | draft_brief | regenerate_field | fix_parts | job_status",
               "input": { "...": "task-specific, below" } },
  "clan": { "id": "<document_id>", "revision": "<manifest id>",
            "version": "<doc version the host holds>",
            "app": { "app_id": "...", "version": "..." },
            "schema": {}, "data": {}, "facts": [], "findings": [], "pipeline": {},
            "decision_chain": {}, "context": "...", "lineage": {},
            "upstream_payload"?: {}, "upstream_skipped"?: [], "upstream_ask"?: {},
            "workspace_client"?: { "id": "cli_…", "name": "..." },
            "client_models": { "fable": true } }
}
```

- `clan.id` is the document's identity — the manifest's `document_id`, which
  every revision carries unchanged (a file written before it existed uses its
  manifest `id`). It is the `<doc-id>` prefix of every address. `clan.revision`
  is the manifest `id` of the revision the host read, fresh on every write;
  informational. `clan.version` is the host's version of the archive (for the
  desktop, `sha256:` of its bytes). `clan.id` is required for every task,
  `clan.version` for every task except `job_status`. `facts` / `findings` are the members' lists (a
  `{facts: [...]}` / `{findings: [...]}` object is also accepted);
  `decision_chain` is `{decisions: [...]}`; `pipeline` is the parsed
  `app/pipeline.yaml`. The host sends the whole `clan` — the document as it
  holds it now — on **every** request, `job_status` included: a
  `start_campaign` job reads it on each poll (§8.4).
- **Upstream is sent as an index** (2026-09-29). A spun-off document holds
  its parent's data frozen at `data.upstream.<id>` (Contract 4 §5), often
  larger than the document itself. The host replaces it in `clan.data` with

  ```json
  "upstream": { "<id>": { "direct": true, "keys": ["campaign", "selection", "materials", "intake", "report"],
                          "open_contests": [{ "id": "ct_…", "key": "…", "fact_ids": ["f_…", "f_…"] }] } }
  ```

  one entry per key: `direct` whether it is `lineage.carried.document_id`,
  `keys` the frozen copy's top-level keys, `open_contests` its
  `selection.contested` entries still `open` and not resolved in the chain
  (Contract 4 §7.2), each with the `fact_id` of every value.
  The carried pins and findings are not here: they are merged into the
  document's own members and arrive in `clan.facts` and `clan.findings`. The
  frozen data reaches a model only as §10.13 says. `upstream` is read-only:
  a `data_patch` that names it is refused (Contract 4 §8.1).
- **`production_upstream`** (2026-11-22, features/production-spinoff): on a document whose `data.upstream` holds a Production project (a
  copy whose `app` is `production-tool`), the first such copy whole, `{id, data}`, beside the index above (which still lists it). It is
  the one frozen copy that travels whole, with what it carried itself put back under its own `data.upstream` (owner 2026-11-23: its full
  brief and research, never only the Brief node's spine; a kit is left out): the Deck's `build_deck` reads its finals, assets and the FULL
  brief (objectives, audience, mandatories, budget, timing; the spine `briefs` only when the project carries no brief) from it (no picture bytes: those are
  fetched from the relay by hash with the assets pass), puts it back under `data.upstream.<id>` for the Confidential marks, and sends it
  to the engine as `production_upstream`. Absent when the document carries no Production project.
- **`client_models`** (2026-12-06, features/ideation-fable-consent): the open document's client's model settings, from the host's
  client registry, on every request: `fable` is whether that client's Ideation ideas may be written by Claude Fable 5.2 (absent on the
  record: `true`; a document with no client: `true`). The host's word: a handler reads it here, never from `payload.input`.
- **`carried_upstream`** (2026-11-23, features/territories; Territories removed 2026-12-06): on an Ideation document
  (`ie.napkin.ideation`, since features/ideation-board, 2026-12-05; `CARRIES_UPSTREAM_APPS` in `ops/read.rs`, which also
  sends both the Brand Clan they hold as `brand_clan`), the frozen copies of
  `data.upstream` that are a brief or research, whole, `{<document id>: copy}`, beside the index above (a kit and a Production project are
  left out). `run_ideation` reads the brief from them (`doc.ctx_data_carried` puts them back under `data.upstream`), because from the
  index alone the engine finds no brief and asks for a category and a market. The index still lists them. Absent when the document
  carries none, and on every other app.
- **`brief_upstream`** (2026-11-25, UAT round 4 L2): on a Deck Maker document whose `data.upstream` holds a brief (the first entry with a
  Brief Maker field such as `objectives` or `mandatories`; never a Production project or a kit), the host sends `{id, data}` with that brief
  whole, beside the index. `build_deck@1` puts it back under `data.upstream.<id>` and sends it to the engine as `brief_upstream`, which
  builds from its fields. Absent when the Deck carries no brief. (Before it, a Deck from a brief built from an empty brief: the middleware
  saw only the index.) What the brief carried itself (its research, and any other document the spin-off hoisted beside it; never a
  Production project or a kit) goes back under the brief's own `upstream`, whole (2026-11-26, 5-tool run): a Confidential mark the brief's
  chain holds on its research names that document, and `marks_of` and the engine's marks check read it there. A mark naming a document
  the Deck does not hold is still refused.
- **`research_upstream`** (2026-12-10, deck-carry G3): on a Deck Maker document that carries a Research document (a `data.upstream`
  entry holding `campaign`; never a brief, a kit, a Production project or a Territories document), the host sends `{id, data: {report?,
  asks?}}`: that copy cut to its report and the person's questions. `build_deck@1` forwards it as `research_upstream` (anything else is
  dropped) unless the person unticked Research or that document on Start; the engine makes each answered question in the report a citable
  finding and the report's confirm and not-researched lists open questions. Absent when the Deck carries no research.
- **`brand_upstream`** (2026-11-25, acceptance A60): on a Deck Maker document that wears a Brand Clan (its `lineage.attached[]` entry of app
  `ie.napkin.brand`), the host sends `{id, version, data, logos, examples}`: the frozen copy at `data.upstream.<id>` whole, the version held, and its
  logo and example files as the host copied them in on attach or Update (`logos` and `examples`: `human/assets/brand/<id>/<file>` to base64; at most 4 MB of logo files and 24 MB of example files).
  `build_deck@1` forwards it to the engine as `brand_upstream` (anything else is dropped), and the engine dresses the deck from it as from a
  deck document (`run_deck --brand-upstream`): the Brand Clan's colours, type and logo. Absent when the Deck wears none. (Before it, a deck
  whose Start said it wore the client's Brand Clan was built in the default look: the middleware saw only the index.)
- **`attached_documents`** (2026-12-06, package 61, `features/deck-maker-intake.clan`): on a Deck Maker document's **`build_deck`**
  request only (never on `job_status` or any other task, never on another app), the files the person attached (`data.inputs.documents`)
  whose words the page did not keep, in that order: `{name, data}` the file's bytes in base64 as uploaded (`human/assets/<name>`, read from
  the workspace file store when it is a link); `{name, text, why}` for a file over a cap whose text the host extracted on upload
  (`human/assets/.extracted/<name>.txt`, at most 120,000 characters): its words only; `{name, skipped}` a file not sent, with the reason
  a person reads (over a cap with no extracted text, no longer in the document, past 20 files). Caps: **10 MB a file, 16 MB together**
  (raw bytes; base64 adds a third). With a Brand Clan's 4 MB of logos and 24 MB of examples the body stays under the middleware's 64 MiB.
  Absent when no attached file needs sending (`crates/napkin-host/src/ops/read.rs` `attach_deck_documents`).
- **`upstream_ask`** (2026-11-09, features/spinoff-and-links): on a document
  whose pipeline declares `extract_ask`, the ask of the brief it carries:
  `{document_id, direct, fields: {<path>: text}}`, the paths drawn only from
  `project_name`, `client`, `audience`, `background` and
  `objectives.{commercial,behavioural,attitudinal}` (a field's text, or its
  `value`; empty ones left out). Nothing the brief's agents drafted (insight,
  proposition, reasons to believe) is sent. `extract_ask@1` proposes
  `client_org`, `audience_stated`, `problem` and `objective` from it where
  the material and the roster gave nothing: origin `proposed`, citing
  `upstream_refs: ["<brief id>#<path>"]`, never over a `stated`, `confirmed`
  or `extracted` field. With no prompt or attachment, the brief is read
  alone and no model is called. `start_campaign`'s identify reads the same
  ask beside the material (2026-11-09): its one model call is given each
  path as a text `brief:<path>`, and a brand, client or category read only
  from the brief is proposed with `upstream_refs`, never extracted. When the
  material names no brand and the model read none from the brief, the
  brief's `client` paragraph becomes a name (the workspace client's name if
  the paragraph names it, else its first proper-noun phrase) and is
  proposed as the brand and the client. The material always wins; the
  confirm step gates every proposal.
- **`workspace_client`** (2026-11-09, features/research-new-ui): the client
  the document belongs to, its manifest's `client` (`{id, name}`, `id` is
  `cli_` and eight hex digits). Absent when the document has no client.
  `start_campaign`'s identify proposes `campaign.client_org` from it when
  neither the roster, the material nor a carried brief names one: origin
  `proposed`, with `workspace_ref: "<id>"` in place of `fact_ids` /
  `upstream_refs` (Contract 3, client_org and brand only). From 2026-11-24 it
  also settles `campaign.brand` when the material claims no brand as the
  client's (it names only comparators, or none): a brand named like the
  client (`same_house`), else the client's name without its legal suffix,
  each `proposed` with `workspace_ref`. With two or more brands claimed as
  the client's it still asks, the client as the first option.
- **`upstream_payload`** (2026-09-30): the research a brief carries, as Sai's
  brief engine takes it — exactly the engine's `upstream` object,
  `{brand?, category?, competitors, facts, decisions}` — printed by the
  extract's `upstream` printer (`clan_sdk::extract::upstream`,
  `docs/contracts/clan-extract.md` §1.1, §11.3) from the document's own
  bytes: the frozen copy, the merged members and the carried chain. `facts`
  are ADR 0014's fact rows (`research_facts`), `decisions` ADR 0015's
  decision rows (`research_decisions`): rejected and verified findings,
  resolved and open contests, edits and verdicts with a person's reason, and
  client answers, with people's words verbatim and names from the account
  (a dummy account in the host until accounts exist). Confidential exclusions do not redact the inference payload: legacy `model: false` is read as all four Napkin sink exclusions, with model calls allowed. `category` is the first of
  the research's categories that maps to one of the engine's (the fixed
  table `clan_sdk::extract::CATEGORY_MAP`: `soft_drinks.*` → `food_drink`,
  `alcohol.*` → `alcohol`, …); none maps, it is left out and named in
  `upstream_skipped`.
  - **When.** Sent when the document runs the brief tasks — its pipeline
    declares `draft_brief` or `regenerate_field`, or it is a Brief Maker
    document — and carries research (a `data.upstream` copy holding
    `campaign`, the direct parent first); absent otherwise. It rides every
    request on such a document, as the rest of `clan` does; `draft_brief`
    reads it (§10.14), and a task that does not simply ignores it.
  - **Never a halt.** The printer refuses nothing: what it could not print
    is named in `upstream_skipped`, `[{what, why}]` (an id or member path
    and a fixed reason, never a value), present only when something was
    left out. Its absence is not an error: the brief is drafted without
    research.
  - It is built at the call and never stored, logged or cached by the host.
- **Task → handler.** `payload.task` is resolved against `clan.pipeline.tasks.<task>.handler`
  (`name@major`). When the document carries no pipeline, the middleware's
  declared built-in map is used (`extract_ask@1`, `research_lens@1`,
  `synthesise_findings@1`, `start_campaign@1`, `answer_question@1`,
  `compose_report@1`, `draft_brief@1`, `regenerate_field@1`, `fix_parts@1`).
  A Brief Maker document whose pipeline predates `fix_parts` runs it through
  the built-in handler until it declares it, as `ask_research` and
  `reconsider`. A person's
  review calls no middleware task; the view follows each review with
  `reconsider@2` (Contract 3 §6.4).
  Any other task the pipeline does not declare, an
  unregistered handler, a handler registered for a different task, or a major
  the middleware does not implement is a hard error (M4) — never a
  fall-through to a default. `job_status` is a transport verb and is not
  resolved against the pipeline. `answer_question` **is** resolved (the
  pipeline must declare it), but like `job_status` its reply describes the job
  it answers (§2, Jobs).
- **Scope (org/brand) is never in the request** (M3). The middleware derives it
  from auth. A request that carries `scope`, `tenant`, `org`, `org_id` or
  `tenant_id` at the top level of the body, `payload`, `payload.input` or `clan`
  is refused with `400 invalid_input` — a caller must not be able to widen what
  it reads. In development the tenant is a fixed dev tenant from middleware
  configuration, reported back in `trace.scope`.

### Task inputs

| Task | `input` | Notes |
|---|---|---|
| `extract_ask` | `{ "prompt": "...", "attachments": [{ "name", "sha256", "text"? }] }` | `text` is the host-extracted text. An attachment without it is recorded as unread and grounds nothing. Nothing to read at all is `400 invalid_input` |
| `research_lens` | `{ "lenses"?: [lens ids], "markets"?: [ISO 3166-1 alpha-2] }` | Defaults: all eight lenses × `campaign.markets`. One run per lens × market (N4), merged by entity + key + market. `UK` is not a code (the UK is `GB`). Research with no markets or no categories is `400 invalid_input` (gate `research`) |
| `synthesise_findings` | `{ "lenses"?: [lens ids], "redo"?: "audience" }` | Reads `clan.facts` (pins only). Never proposes a finding the document already holds, a rejected one included, and sends the rejected ones (statement, reason) to the model. `redo: "audience"` proposes `campaign.audience` again without rejected findings, replacing only an audience the agent proposed, and writes nothing else |
| `start_campaign` | `{ "prompt": "...", "attachments": [{ "material_id", "name", "sha256", "text"? }] }` | The chat intake (§8). Long. Each `material_id` must be a key of `clan.data.materials` with that `sha256` (the view indexes the file first). Nothing to read at all is `400 invalid_input`, as for `extract_ask` |
| `answer_question` | `{ "job_id": "...", "question_id": "...", "option_id"?: "...", "text"?: "...", "skip"?: true }` | Exactly one of `option_id` / `text` / `skip` (§8.3; *`skip` added 2026-11-12*). For a `draft_brief` job waiting at intake it is `{ "job_id", "questions_id", "answers": { "<question id>": "<text>" \| null } }` instead (§10.3) |
| `compose_report` | `{}` | Short. Re-composes `data.report` from the document as it stands (§8.5) |
| `draft_brief` | `{ "prompt"?: "...", "attachments": [{ "name", "label"?, "sha256", "media_type"?, "asset"?, "text"?, "image"?: { "media_type", "data" } }], "intake"?: true, "redraft"?: true, "tender"?: true \| false }` | Brief Maker (§10). Long. `image` is base64 bytes of a picture attachment (§10.1). `label` is the file's own name as the person chose it; `name` is the stored one the host reads it by. The material is named by `label` when given (*`label` added 2026-11-25*). `intake: true` lets the job stop once for a few questions (§10.3). `tender` is the tender switch (§10.1, §10.4; *added 2026-12-24*). Nothing to read at all is `400 invalid_input` |
| `regenerate_field` | `{ "field": "<dotted field key>", "guidance"?: "..." }` | Brief Maker (§10.10). Long. `field` one of the eighteen keys of §10.4 |
| `fix_parts` | `{ "verdict": "<decision id>", "guidance"?: "..." }` | Brief Maker (§10.15). Long. `verdict` a bad verdict still standing on the brief |
| `ask_research` | `{ "question": "...", "lens"?: "<lens id>", "about"?: "f_…" \| "fi_…", "ask_id"?: "ask_…", "again"?: true, "hint"?: "...", "attachments"?: [{ "name", "sha256", "text"? }] }` | Research Tool. Long. `question` up to 1000 characters. `lens` puts the answer after that lens's section; without it the answer gets a section of its own. `about` is the fact or finding the question was asked from: it must be in the document and in use (a fact not superseded, excluded or rejected; a finding `proposed` or `verified` that cites no fact out of use), else `400 invalid_input`. It leads the evidence, and the prompt says the question is about it. The answer is written to `data.asks[<id>]`, which records `about` (`null` when none was given) and `in_report`: `true` for a general question, `false` for one with `about`, whose answer the view shows under that item until a person adds it to the report (their attributed write of `in_report: true`, `in_report_by`, `in_report_at`; Take out writes `false`). Needs markets and categories, as `research_lens` does (*`about`, `in_report` added 2026-11-12*). `ask_id` names a question already in `data.asks`: it is answered again in that record, keeping its `asked_in` (`prompt` for one `start_campaign` found in the prompt), else `400 invalid_input`. jev decides the answer's `status` (a choice: answered / partly / not answered); on the final answer, when it is not answered fully, a second jev call says for each missing item whether the sources read speak to it, written to `gaps[]` (`no_source`, `unconfirmed`, or `not_searched` from the search record). No claim about where information exists (*added 2026-12-03*). It searches when jev's status is not answered, or (setting `NAPKIN_ASK_SEARCH_GAPS`, on) the first answer lists something missing or jev's grounded score is under `NAPKIN_ASK_GROUNDED_MIN` (0.5). Before searching, an earlier record of the same question (same words, lower case, punctuation and whitespace collapsed; same lens asked in) whose searches ran and added no facts holds the search back: the answer is from what is here and the record carries `already_searched: {at, sources, searches}`. `again: true` lifts that; `hint` (up to 300 characters, where else to look) joins the search focus (`… Look in: <hint>`), and pages earlier searches on the question read are dropped before pinning (the research port cannot exclude URLs), counted in `searches[].left_out` and `left_out`. A record that searched carries `found_nothing` (no new facts) and `searched_cost` (USD, when the research service reports `trace.cost_usd`; each search's in `searches[].cost`), plus `asked_lens`, and `again`/`hint` when given (*added 2026-12-11*) |
| `job_status` | `{ "job_id": "..." }` | Free: never charged to quota (§9) |

Lens ids, in taxonomy order: `market_structure`, `brands_positioning`,
`consumer_culture`, `category_codes`, `rhythm_moments`, `media_spend`,
`regulation_clearance`, `effectiveness_evidence`.

## 2. Response — middleware → host (HTTP 200)

```json
{
  "api": "napkin.middleware/1",
  "task": "research_lens",
  "handler": "research_lens@1.0",
  "job": { "id": "job_...", "state": "queued | running | needs_input | done | failed",
           "progress": { "done": 3, "total": 16 },
           "stage": "research", "question": null,
           "started_at": "...", "finished_at": null, "error": null },
  "result": { "summary": "human-readable one-liner", "...": "task-specific, display only" },
  "change": null,
  "trace": { "scope": { "org": "...", "brand": "..." }, "backend": "...", "model": null,
             "hits": [{ "id": "...", "scope": "...", "source": "..." }],
             "usage": { "input_tokens": 0, "output_tokens": 0 } }
}
```

- `handler` is `name@major.minor` — the form `findings[].derived_by` and
  `selection.lenses_run[].handler` must match (`^[a-z_]+@\d+(\.\d+)?$`). Its
  name and major are the ones the pipeline declared.
- `result` is display only. Nothing in it is written to the document.
  `result.messages` (`start_campaign`, `answer_question`, `compose_report`)
  is `[{ "id": "msg_...", "text": "...", "stage": "..." }]`: the job's chat
  narration so far, in order. Each id is also the key the middleware writes
  that message under in `intake.messages` (§8.2), so the view shows the list
  while the change is in flight and de-duplicates by id once it lands.
- `job.stage` and `job.question` are present on `start_campaign` jobs (and
  the replies of `answer_question`, which describe one), on
  `compose_report` replies (`stage: report`, `question: null`, §8.2), and on
  `draft_brief` and `regenerate_field` jobs (`question: null` always, §10.6;
  a `draft_brief` at intake carries `job.questions` instead, §10.3); other
  tasks omit them. `job.question` is non-null exactly when `job.state` is
  `needs_input` and the task is `start_campaign`.
- `trace.usage` is what was actually spent; an implementation that ran no model
  reports zeros and never an estimate. `trace.model` is `null` when no model ran.
  `trace.hits` lists what was read: facts (`scope` = layer, `source` = origin
  URI) or sources (`source` = the source URI).
- A 200 body never has a top-level `error` key.

### Jobs

- **Short tasks** (`extract_ask`, `compose_report`) answer `job.state: done`
  and a `change` in one response.
- **Long tasks** (`research_lens`, `synthesise_findings`, `start_campaign`,
  `draft_brief`, `regenerate_field`)
  answer `job.state: queued | running`; the caller polls `job_status`. A
  `queued`, `running` or `needs_input` reply **may** carry a `change` for work
  finished since the previous reply — `start_campaign` does, stage by stage
  (§8.4), and so does `draft_brief` (§10.9); `research_lens` and `synthesise_findings` send `change: null` until
  `done`. The `done` poll carries the (last) change; later polls of a done job
  return the same change again. **The host applies any reply's `change`,
  whatever the job's state.** Real research runs minutes and must survive the
  laptop closing (N2), so a job outlives the request that started it.
- **`needs_input`** (`start_campaign`, and a `draft_brief` asked to take intake,
  §10.3): the job is waiting for the person.
  A `start_campaign` job carries `job.question` (§8.3) and stays so — polls are
  free and change nothing — until an `answer_question` for it is accepted, or
  until its wait runs out and the job goes on with the question's stated default
  (§8.3; *changed 2026-09-30*: no stage may halt a research job). A `draft_brief`
  instead carries `job.questions` (a list) and `job.questions_id`, with
  `job.question` `null`, and its wait ends with each question skipped (§10.3,
  §10.6), not with a default.
- `progress.total` is the number of units of work: for `research_lens`, one per
  lens × market. `progress.done` never goes backwards.
- A `job_status` response describes the job: its `task` and `handler` are the
  job's own (`research_lens`, `research_lens@1.0`) — never `job_status` —
  because the host copies the handler onto the decisions it applies. The same
  holds for `answer_question`: its reply is `task: start_campaign`,
  `handler: start_campaign@1.x`.
- A job belongs to the tenant (from auth) and the document it was started on.
  Polling it from another tenant or another `clan.id` is `404`, the same as an
  id that never existed.
- Jobs live in the middleware's memory: a restart (a deploy) ends every job in
  flight, and later polls of one are `404 unknown_job`. There is no drain and
  no durable job store. The app treats `unknown_job` on a job it was following
  as the run's end: the run was interrupted, it says so ("This run was
  interrupted (the service restarted). Run it again.") in its existing failure
  state, and offers to run it again. What already landed stays (*2026-11-12*).
- The host also reads `job` for the landing's Running and Needs you: `queued` and
  `running` are working, `needs_input` is waiting on a person, `failed` is failed,
  `done` is finished (os-layer.md section 12.3, `RunTracker`). It adds no route and
  no field here; there is no `cancelled` state to report.
- `failed` carries `job.error: { type, message }`. For the tasks that send no
  staged changes it carries no change; a failed `start_campaign` carries the
  change for any stages finished since the previous reply, plus an agent
  message saying which stage failed. What already landed stays.
- *Amended 2026-11-12 (the owner, features/job-end-states.clan).* Besides a
  fault in the job runner (`type: internal`), a `start_campaign` or brief job
  (`draft_brief`, `regenerate_field`, `fix_parts`) ends `failed` in two cases,
  and `job.stage` is the stage it failed at:
  - **Nothing to show** (`type: stages_failed`): a stage failed (raised, its
    model call refused or invalid, or out of its time) and nothing came of the
    job — for `start_campaign` no fact, finding or report; for a brief job
    nothing written into the brief. Every stage still runs first (§8.4,
    §10.9); `message` is the first failure, `<stage> failed: <error type>:
    <error>`. A job with any output still ends `done` with its gaps.
  - **No progress** (`type: timeout`): a running stage wrote no event to the
    job's run log (heartbeats do not count) for its stall budget, ten minutes
    in the real middleware, while it was not waiting on a person (intake) or on
    the briefing engine (§10.14, its own time limit and fallback). `message` is
    `timed out in <stage> after <N> s waiting on <what was in flight>`. The
    stages after it do not run.

## 3. `change`

```json
{
  "doc": "<the clan.id it was computed for — the document_id>",
  "base_version": "<the clan.version it read>",
  "read": { "campaign.problem": { "value": "...", "origin": "stated", "...": "..." },
            "materials.mat_email01": null },
  "data_patch": { "campaign": { "<field>": { "value": "...", "origin": "extracted", "gate": "...",
                                              "source": {}, "decision": "d_..." } },
                  "selection": {}, "materials": {} },
  "facts_append": [ "entries per facts.schema.json" ],
  "findings_append": [ "entries per findings.schema.json" ],
  "findings_update": [ { "id": "fi_...", "confidence": "high | medium | low", "cites": [ "f_..." ],
                         "status": "superseded", "superseded_by": { "finding": "fi_...", "decision": "d_..." },
                         "recheck": { "decision": "d_...", "note": "..." } } ],
  "sources_append": [ { "id": "src_...", "uri": "https://...", "title": "...", "publisher": "...",
                        "published_at": "YYYY-MM-DD | null", "retrieved_at": "YYYY-MM-DD",
                        "tier": "...", "domain": "...", "licence": "open" } ],
  "decisions": [ { "id": "d_...", "kind": "edit | finding | contest | pin | verdict (§10.7)", "agent": "<handler>",
                   "action": "...", "rationale": "...", "targets": ["<doc-id>#<path>"],
                   "cites": ["f_...", "src_...", "mat_..."], "handler": "...", "backend": "...",
                   "timestamp": "...",
                   "reasoning": { "decided": "...", "because": [ { "point": "...", "cites": ["f_..."] } ],
                                  "rejected": [ { "option": "...", "why": "..." } ],
                                  "certainty": { "level": "high | medium | low", "why": "..." },
                                  "would_change_if": "...", "attention": "..." } } ]
}
```

Every change must leave the document valid against the campaign schemas
(`app/templates/campaign-research/{schema,facts.schema,findings.schema}.json`):

- **`read`** is the read-set: for each field the `data_patch` writes, the value
  the job read there, keyed by dotted path into `shared/data.yaml`
  (`campaign.<field>`, `materials.<id>`, `selection.<key>`,
  `intake.messages.<id>`, `report`); a field that was
  absent was read as `null`. Every path the patch sets (every leaf of the
  merge patch — a non-object, `null` included, or an empty object) must lie at
  or under one of its keys. It is what the host judges a stale base by (§4);
  required whenever `data_patch` sets anything, `{}` or absent when it sets
  nothing.
- **`data_patch`** is a JSON merge patch (RFC 7396) over `shared/data.yaml`. It
  never touches `projection` (host-owned). Because a merge patch replaces arrays
  whole, a patch to an array (`selection.lenses_run`, `gaps`, `contested`, a
  list field) carries the full array: what the document held plus this run's
  entries. Objects (`selection.coverage`, `coverage_by_market`, `materials`)
  merge key-wise. The merged data must validate against `schema.json`.
  `intake.messages` is a map for exactly this reason: a patch adds its keys
  and never replaces the person's. `report` is written whole — the patch
  carries the entire object (§8.5).
- **Campaign fields** are envelopes per Contract 3 §2. `extracted` carries a
  `source` span whose `quote` is verbatim in the cited material; `proposed`
  carries `fact_ids` that are pins in the document. A field the material does
  not support is **absent** — the extraction decision lists it in `abstained`.
  `budget_band` is a band, never the figure; its span has no quote. A field
  whose origin is `confirmed` or `stated`, or that carries an unanswered bad
  verdict, is never written (Contract 3 §2.2).
- **Materials.** Spans cite material ids. An attachment is matched to
  `data.materials` by `sha256`; material the document has not indexed yet is
  added to `data_patch.materials` with licence `client-confidential` (the
  strictest class) until a human reclassifies it.
- **`facts_append`**: each entry validates against `facts.schema.json`, and so
  does the document's facts list after the append. Every fact carries sources
  (source ids), confidence **derived** from source tier + corroboration (never
  self-reported), licence (the strictest of its sources), `as_of` (when true) ≤
  `retrieved_at` (when learned), `origin fact://<layer>/<entity path>/<key>@<version>`,
  and the `decision` that pinned it. No two pins share entity + key + market
  with different values. A pin carries `quotes`: for each of its `src_`
  sources, the verbatim passage that source gave for the value.
  *Changed 2026-10-19* (brief-fact-provenance): an entry is one of two kinds.
  A **layer copy** carries `origin` and `version`, as above. A **document
  pin** carries `kept_in_document: {why, measure_proposed}` instead, and no
  `origin` or `version`: a fact research found outside the measure list,
  kept so a brief can cite it, and never written to the layers. It still
  names the `layer` it would belong to, its `src_` sources with their
  `quotes`, its derived confidence, licence, `as_of`, `retrieved_at` and
  `decision`. Its id is deterministic (`f_` + a seeded base32 of the
  document, entity, key, market, value and `as_of`), so a rerun names the
  same pin. One pin per entity + key + market still holds across both
  kinds: an identity the document already pins is not pinned again, and a
  different value for it is a contest note, never a second pin. Only Brief
  Maker writes document pins (the Research Tool does not yet), and only when
  the document's own embedded `facts.schema.json` allows the
  `kept_in_document` branch; on an older brief the fact stays a run-log
  note (§10.13 item 9, §10.16).
- **`sources_append`** (optional): a record for every `src_` source a new pin
  or contest value cites — `id` and `uri` required, with its title, publisher,
  dates, tier, domain and licence — so a citation in the document leads to
  where it was read without a call to the layers. The host keeps the first
  record it is given for an id; a later one for the same id is dropped, never
  a conflict (two lenses citing one page under different titles).
- **Contests.** Two runs disagreeing on one entity + key (+ market) produce a
  `selection.contested` entry, `status: open`, carrying every value with its
  `fact_id`, `from`, `sources` and `quotes`, and a `contest` decision targeting it. None
  of the contested values is pinned — nothing is silently picked.
- **`findings_append`**: each validates against `findings.schema.json`; always
  `status: proposed` (only a human verifies — D1 amended); `derived_by` = the
  response's `handler`; every `cites` id is a pin in the document; confidence is
  the lowest cited confidence, one lower for a single or any stale citation
  (Contract 3 §6.1).
- **`findings_update`** (`reconsider@2`, Contract 3 §6.4): changes an existing
  finding in place. Only `confidence`, `cites`, `status: superseded` with
  `superseded_by` (the finding that replaces it, appended in this change or
  already held), and `recheck` (on a `verified` finding a review re-checked
  and that still holds) may be set; a statement, verification or rejection is
  never changed. A finding a person rejected takes only `confidence`. Each
  updated finding must be in `read` as `findings.<id>`, the whole finding as
  the job read it; one that differs now refuses the change (`409`, rerun).
  An entry the finding already matches is skipped. Applied after
  `findings_append`.
- **`decisions`**: ids `d_…`, kinds from Contract 4, `targets` are
  `<doc-id>#<entity-keyed path>` (never positional), `handler` and `backend`
  equal the response's. Every envelope's and fact's `decision` names one of
  them.
- **`reasoning`** (Contract 4 §3, the shape and its rules). **Required** on
  every decision of kind `pin`, `contest`, `finding` or `verdict`, on every
  `edit` whose action is `propose`, and on whatever the document's app
  declares in its `app/pipeline.yaml` (R1 is app knowledge, so the app
  declares it and the host applies it — Contract 4 §3):

  ```yaml
  reasoning:
    kinds: [...]      # decision kinds required on top of the floor above
    edits: [...]      # dotted data paths: an edit whose targets lie at or under one must say why
  ```

  A declaration the host cannot read refuses the change (M4). The Research
  Tool declares `edits: [campaign, selection, report]` — the agent-written
  fields; Brief Maker declares its eighteen fields' top-level keys plus
  `capture` and `review` (§10.2). For the Research Tool that is: extract (`extract`,
  `extract_ask`), identify (`identify` when it writes a field), the roster
  `lookup` pin, `select`, every `research_run`, the `research_merge` pin,
  every `open_contest`, every `synthesise_finding`, `propose_audience`, and
  `report` / `compose_report`. An `edit` that only posts a chat message or
  indexes a material (`narrate`, an identify question, `stage_failed`) may
  omit it; an implementation should still send it. Its rules:
  - every id a `because` point cites resolves in the document as it stands
    after the change — a pin, a finding, a decision, a material, a contest or
    a gap, a value a contest holds, a source a pin or a contested value rests
    on — or is an address on it (`<doc-id>#…`), or is a source in
    `result.sources`;
  - `certainty` is derived, never the model's: for a `pin` it is the lowest
    derived confidence of the pins it targets; for a `finding` it is the
    finding's derived confidence; for the rest, the implementation's stated
    rule from the evidence (coverage for a run, verified quotes for an
    extraction, how the brand was settled for identify);
  - where a model call decided (extract, identify, select, synthesise,
    report), the model may write `because`, `rejected`, `only_option`,
    `would_change_if` and `attention`; the implementation checks every cite
    against the ids the model was given, drops a point whose cites do not all
    resolve or that states a figure without a cite, and, when no point is left,
    writes its own from the evidence and sets `attention`;
  - `rationale` is its one-line summary (`decided` + the first point) unless
    the implementation sends its own; a host fills it from the reasoning when
    it is empty.
- **Staged writes** (any change sent on a reply before `done`, and every
  `start_campaign` change). A stage may be delivered more than once, so each
  must be recognisable as a repeat:
  - every field the `data_patch` writes is named by the `targets` of a
    decision in the same change (`<doc-id>#campaign.problem`,
    `<doc-id>#intake.messages[msg_…]` for the patch path
    `intake.messages.msg_…`, `<doc-id>#report`), and a repeat sends the same
    decision ids — the host then skips the field (§5);
  - agent chat messages therefore carry a decision too (one decision may
    target a stage's fields and its message together);
  - a later stage that deliberately rewrites a field an earlier stage wrote
    uses a **new** decision id and a `read` holding the value the earlier stage
    wrote (or takes `base_version` from the `clan.version` of the request it
    was computed on) — otherwise it reads as a stale write over its own
    earlier value and contests itself.
- **Source records.** Facts cite source *ids*; the source records (URI, tier,
  licence) live in the layer. An implementation may echo them in
  `result.sources` for display; the document does not store them.

## 4. Errors

| Status | Body | When |
|---|---|---|
| 400 | `{"error":{"type":"unknown_task","message"}}` | task not in the contract, or not declared by the document's pipeline |
| 400 | `{"error":{"type":"unknown_handler","message"}}` | handler unregistered, for another task, malformed, or an unimplemented major |
| 400 | `{"error":{"type":"invalid_input","message"}}` | body not JSON; `request_kind` not `middleware`; no task; no `clan.id` / `clan.version`; scope in the request; bad lens, market or attachment; nothing to read; gate not met |
| 401 | `{"error":{"type":"unauthenticated","message"}}` | credentials missing or wrong (when the deployment requires them) |
| 400 | `{"error":{"type":"invalid_input","message"}}` | also: `draft_brief` with an `intake` that is not a boolean; `answer_question` for a brief job with a `questions_id` that is not the job's, `answers` that is not an object, an id that is not one of the questions, or an answer that is neither text nor null; `start_campaign` attachment whose `material_id` is not in `clan.data.materials` with that `sha256`; `answer_question` with a `question_id` that is not the job's open question, not exactly one of `option_id` / `text` / `skip`, a `skip` that is not `true`, an `option_id` not among the question's candidates (an escape option is answered with `text`), `text` when `allow_text` is false; `compose_report` with no pin and no finding to cite |
| 404 | `{"error":{"type":"unknown_job","message"}}` | job id unknown to this tenant and document |
| 409 | `{"error":{"type":"job_state","message"}}` | `answer_question` for a job that is not `needs_input` (already answered, done or failed, or a brief job that never asked or went on without an answer); `start_campaign` or `compose_report` while a `start_campaign` job on the same document is `queued`, `running` or `needs_input` — one composition of a document at a time; `draft_brief` while a `draft_brief` or `regenerate_field` job on the same document is `queued` or `running`, and `regenerate_field` while a `draft_brief` job, or a `regenerate_field` job for the same field, is (§10.11) |
| 400 | `{"error":{"type":"invalid_input","message"}}` | also: `draft_brief` or `regenerate_field` on a brief whose `data.locked` is true; `regenerate_field` for a field not in §10.4 or in `data.locked_fields`; an `image` over 5 MB or of another media type (§10.1) |
| 409 | `{"error":{"type":"version_conflict","message"}}` | `base_version` is stale — only an implementation that holds the document (the web product) can know this |
| 500 | `{"error":{"type":"internal","message"}}` | anything else. The message never carries request content |

Never a 200 with a fallback. For `request_kind: middleware` the host passes
the body's `error` through to the app as the proxy envelope's `error` —
`{ "type", "message" }`, those two strings and nothing else — with `data:
null` and the status. (For every other request kind it strips upstream error
bodies and says only `upstream returned <status>`.) That is why a message
never carries request content. `401 unauthenticated` reaches the app the same
way: the host's configured secret is missing or wrong, which the app can
report but not fix.

**Stale base.** A job reads the document once, when it starts. If the document
moved on before the job finished, the `done` change still names the version it
read in `base_version`, and `read` says what it read. An implementation that
does not hold the document (the desktop case) returns it anyway and the
**host** decides, field by field (N2: "if a human edited a different fact
meanwhile, nothing conflicts; if they edited the same one, the job's write
becomes a contested value"):

- each `read` key the patch writes under is judged as one field: if the
  document still holds there what the job read — or already holds what the job
  would write — the patch applies there;
- if it holds something else, nothing is written there. The host records an
  open `contest` decision targeting `<doc-id>#<path>`, with `values`: the
  document's current value (`from: document`) and the job's (`from: <handler>`,
  with `base_version` and what it read). Job decisions that target only
  contested fields are held inside the contest (`withheld`, cited by id), not
  appended — they describe a write that did not happen;
- `facts_append` and `findings_append` are append-only and always apply;
  `findings_update` applies only when every finding it updates is as the
  job read it, else the whole change is refused;
- a stale base with a `data_patch` and no `read` is refused:
  `{ "applied": false, "reason": "stale base and no read-set; rerun" }`, and
  so is a `read` that does not cover every path the patch sets.

The store's own expected-version check (the document moving between the
host's read and its write) is separate and not yet implemented (W2-A4). One
that does hold the document may answer `409`.

## 5. Who applies a change — the host, never the app

The template never writes middleware output. When a `clan://api-proxy` reply for
`request_kind: middleware` carries a `change`:

1. the host checks `change.doc` equals the open document's `document_id`, else
   refuses;
2. applies it through the single write funnel as ONE Change: `data_patch` →
   `shared/data.yaml`, `facts_append` → `shared/facts.yaml`, `findings_append`
   then `findings_update` → `shared/findings.yaml`, `sources_append` → `shared/sources.yaml`, decisions appended with `actor: process:middleware`,
   `handler` and `backend` the response's, `scope` the one the host resolved,
   and the decision's own `id`, `kind`, `targets`, `cites`, `rationale` and
   `reasoning` as fields (`claimed_agent` = its `agent` when that is not the
   actor). A change carrying a decision whose `reasoning` is required (§3) and
   absent, or present and malformed, is refused whole —
   `{ "applied": false, "reason": "decision d_… (pin) carries no reasoning; …" }`
   — rather than accepted with a flag: reasoning is what the decider knew when
   it decided and cannot be added later without being invented, and the
   refusal names the decision so the fix lands at the source on a rerun. A
   contest the host opens over a stale write (§4) carries the host's own
   reasoning in the same shape;
3. rebuilds `projection` (pins by fact id, findings by id, `built_from` hashes)
   per Contract 3 §5;
4. emits the usual patch event so the view re-renders, and returns the envelope
   to the app with `change` replaced by

   ```json
   { "applied": true, "version": "<new>", "base_stale": false,
     "applied_fields": ["campaign.problem"], "contested_fields": [], "contests": [] }
   ```

   (`contests` the ids of the `contest` decisions it opened), or
   `{ "applied": false, "reason": "..." }`. When a change landed the envelope
   also carries `clan: { id, revision, version, data }` — the document as it
   now stands — beside `data`.

Applying is idempotent. A field whose decisions — every decision in the
change whose `targets` name it — are all already in the chain is a repeated
stage: it is skipped entirely, neither re-applied nor contested, and not
listed in `applied_fields` or `contested_fields`. Other entries already present are skipped: a fact or finding
with the same id and the same content (the same id with different content is
refused — a pin is frozen), a decision whose `id` is already in the chain
(or held in a contest), a contest already open over the same field and value.
A change of which nothing is new — every fact, finding and decision present,
the patch a no-op — is `{ "applied": false, "reason": "already applied" }`, so
a re-poll of a `done` job changes nothing.

In the web product the same apply runs server-side in-process (P2); the envelope
does not change.

## 6. Auth

The host holds the secret (`secrets.yaml`, `proxies.middleware.secret_ref`) and
sends it as `Authorization: Bearer <secret>` (`auth_kind: bearer`) or
`x-api-key` (the default). The sandboxed app never sees it. The middleware maps
the credential to a tenant — that mapping is the only source of scope.

## 7. Dev wiring

```yaml
# <app-config-dir>/workspace.yaml
proxies:
  middleware:
    endpoint: http://localhost:8790/v1/tasks    # the stand-in
    # endpoint: https://middleware.example/v1/tasks   # the real one — the only line that changes
    auth_kind: bearer
    secret_ref: middleware_api                  # key in secrets.yaml
```

**Configure `proxies.middleware` explicitly.** Other request kinds fall back
to `agent_url`; `middleware` never does. With no `proxies.middleware` the host
sends nothing and answers the task itself — the proxy envelope with `ok:
false`, `data: null` and `error: { "type": "no_middleware", "message" }` —
and a browser build with no network answers every task the same way. `GET
clan://middleware` answers `{ "api": "napkin.middleware/1", "configured":
bool }` — presence only, never the endpoint — so an app can say so on open.
The host still refuses any reply that does not carry `"api":
"napkin.middleware/1"` (an endpoint pointed at the wrong service): the app
sees an error naming the API and nothing is applied.

- Stand-in: `python3 mock-middleware/server.py` (stdlib only), `:8790`,
  `POST /v1/tasks`, `GET /healthz`. See `mock-middleware/README.md`.
- Contract suite: `python3 mock-middleware/contract_test.py --base-url <url>
  [--schema-dir app/templates/campaign-research] [--token <secret>]`. The real
  middleware must pass it unchanged.

---

## 8. The chat intake — `start_campaign`, `answer_question`, `compose_report`

The owner, 2026-09-23: *"The start campaign should work like a chat bot input.
Allow me to type prompt, attach any relevant material and return the campaign
to me, the middleware should be able to figure out the brand and category and
then give me the relevant research using the prompt and the model can then
send the relevant report to render."* Three decisions bind it: the report is
**structured blocks the app renders**, never model-written HTML, and every
claim cites pins or findings; when brand or category is ambiguous the bot
**asks back in the chat** and research waits — it never guesses the subject
brand; **only task submissions spend quota** (§9). What the document holds —
`intake.messages`, `report`, `selection.lenses_skipped` — is Contract 3
§16–17.

### 8.1 The flow

1. A new Research Tool document opens on a chat composer: prompt, attach
   files, Send.
2. The view uploads each file (`clan.uploadAsset`) and indexes it under
   `data.materials.<mat_id>`, indexes the prompt as a `kind: prompt` material
   (sha256 of the text's UTF-8 bytes), and writes the person's message into
   `intake.messages` — one human write. Then it sends `start_campaign`.
3. `start_campaign` is **one** middleware job (M1: orchestration lives in the
   middleware), in seven stages, in order:

   | Stage | Does | Writes |
   |---|---|---|
   | `extract` | `extract_ask` (Contract 3 §3): deterministic layer lookups, then one structured-output call — every field except `brand`, `client_org`, `categories` | `campaign.*` (extracted / proposed), `materials`, pins |
   | `identify` | the subject brand, the client and the categories, by §8.6; may enter `needs_input` | `campaign.brand` (extracted), `client_org`, `categories` (proposed) — or a question |
   | `select` | which lenses × `campaign.markets` this prompt needs, and the questions the prompt asks (each found in its words) | `selection.lenses_skipped`; `asks[<id>]` per question, `status: pending`, `asked_in: prompt` |
   | `research` | `research_lens` over the selected pairs only | pins, `selection.*` |
   | `synthesise` | `synthesise_findings` | findings, `campaign.audience` / `in_market` (proposed) |
   | `report` | composes the report (§8.5); the questions start being answered beside it | `report` |
   | `answer` | each prompt question answered as `ask_research` does, from the run's pins and findings, searching when jev says they do not answer it; a question no researched lens covers searched beside `research`. One still unanswered after `answer_wait` (eight minutes) is written `status: not_answered` with `why` | `asks[<id>]` as each lands |

   Every stage writes at least one short agent message into
   `intake.messages` (`role: agent`, its `job_id` and `stage`), except
   `answer` when the prompt asks no question (it then does nothing). The view
   shows the report as soon as it lands; while the job is at `answer`, the
   prompt's questions show as loading in the report's Your questions
   (*`answer` added 2026-12-03, features/research-questions*).
4. Each reply may carry a `change` for the stages finished since the previous
   one (§8.4); the host applies it. The chat shows `job.stage`,
   `job.progress` and the messages.
5. When `identify` cannot decide, the job enters `needs_input` with
   `job.question`; the view shows it as a bot message with buttons; the
   person's answer goes back with `answer_question`; the job continues.
6. When `done`, the view renders `data.report` on top of the campaign, then its
   `confirm` list (D3's confirmation step, Contract 3 §16.3).
7. **Refresh report** sends `compose_report`, which re-composes the report
   from the document as it now stands.

For `start_campaign`, `progress` counts stages: `{ "done": <stages
finished>, "total": 7 }` (six before 2026-12-03). The research fan-out is narrated in messages, not in
`progress`.

### 8.2 Replies

Every reply of a `start_campaign` job — to `start_campaign`, `job_status` or
`answer_question` — is the §2 envelope with `task: start_campaign`,
`handler: start_campaign@1.x`, and:

```json
{ "job": { "id": "job_…", "state": "needs_input", "stage": "identify",
           "progress": { "done": 1, "total": 6 },
           "question": { "id": "q_…", "text": "Which brand is the client's?",
                         "address": "<doc-id>#campaign.brand", "allow_text": true,
                         "options": [
                           { "id": "lunasa", "label": "Lúnasa",
                             "value": { "ref": "brand/lunasa", "name": "Lúnasa" },
                             "origin": "extracted",
                             "source": { "material_id": "mat_…", "locator": "¶1", "quote": "…" } },
                           { "id": "none", "label": "None of these" } ] },
           "started_at": "…", "finished_at": null, "error": null },
  "result": { "summary": "Waiting for you: which brand is the client's?",
              "messages": [{ "id": "msg_…", "text": "…", "stage": "extract" }, "…"] },
  "change": { "…": "the stages finished since the previous reply" } }
```

`compose_report` replies `task: compose_report`, `handler:
compose_report@1.x`, `job.state: done`, `job.stage: report`.

### 8.3 Questions and answers

`job.question` is `{ id, text, options, allow_text, address? }`, the same
object the middleware writes into the thread as the question message's
`question` (schema `definitions/question`):

- `address` is `<doc-id>#campaign.<field>`, the field the answer settles.
  Every `identify` question has one.
- An **option with a `value`** is a candidate. `value` is the complete value
  for that field, typed as Contract 3 §2.3 types it (a `{ref, name}` for
  `brand`, a ranked leaf list for `categories`, a code list for `markets`).
  `origin` says where the candidate came from and it carries what that origin
  carries: `extracted` + `source` (a span in the material), `proposed` +
  `fact_ids` (pins), or `stated` (the person's own words, from an earlier
  free-text answer).
- An **option without a `value`** is the escape ("None of these", "Something
  else"). A question with an escape, or with no options, has `allow_text:
  true`. Choosing the escape opens the text box; the answer is sent as
  `text`, never as the escape's id.

**The answer is the person's write, not the middleware's.** Before sending
`answer_question` the view writes, as a human, the person's message
(`role: user`, `job_id`, `answer: { question_id, option_id | text | skipped:
true }`) and, for an option answer, the field at `address`:

| Picked option's `origin` | The view writes the field as |
|---|---|
| `extracted` / `proposed` | `origin: confirmed`, `confirmed_from: <origin>`, `by: human:<id>`, keeping the option's `source` / `fact_ids` |
| `stated` | `origin: stated`, `by: human:<id>` |

That is D3's confirmation made in the chat: the person's answer becomes a
`confirmed` (or `stated`) field with the person as `by`, and the middleware
never writes a confirmed or stated field (Contract 3 §2.2). The middleware
continues with the answered value and never writes the answered field.

A **`text` answer** writes only the message. The middleware resolves the text
— to the brands, leaves or market codes it names — and asks again: a new
question (new id) whose candidates are what the text resolved to, the
last-resort candidate being the text itself as a new entity (`origin:
stated`, a brand `{ref: brand/<slug>, name: <text>}`). The field is then
written from that pick. Free text steers a question; it never becomes a field
value without the person picking it. When nothing resolves (a leaf or market
the taxonomy does not know), the new question says so and allows text again.

A **`skip: true` answer** (*added 2026-11-12, the owner: every question
the Research agents ask can be skipped*) is the person choosing not to answer.
The view writes only the message (`answer: { question_id, skipped: true }`,
text "Skipped"). The middleware leaves the field open and goes on exactly as
for a question nobody answers (below), except that it takes **no** default
(not even the material's most likely category) and later questions in the job
are still asked. It records the skip: an `identify` decision ("Went on
without the <field>: you skipped the question", naming the person and what
goes on without the field in `attention`), an agent message saying so, a gap
`{stage: identify, reason: skipped}` in `result.gaps`, and an `answer` event
with `skipped: true` in the run log. The field's question is not asked again
in that job. What each skipped field leaves: the **brand**, no roster row is
looked up and research covers the category and markets; the **categories**,
research needs a category, so it does not run (its lens × market pairs are
gaps); the **markets**, research runs once per market, so it does not run.
With nothing to cite the job still ends `done`, with no report and a message
saying what was skipped (§8.5).

`answer_question` is accepted only when the job is `needs_input` and
`question_id` is `job.question.id` (else `409 job_state` / `400
invalid_input`, §4). Its request's `clan` — which now holds the person's write
— becomes the job's base for the stages that follow. The reply describes the
job: `running` (or `needs_input` again, with the next question).

*Changed 2026-09-30 (the owner: no stage may halt a research job).* A question
nobody answers does not hold the job for ever. After a wait (30 minutes in the
real middleware) the job goes on with a **stated default**, written with an
`identify` decision and an agent message saying so: for `categories`, the
material's most likely candidate (`origin: extracted` with its span, or
`proposed` with its pins), certainty `low`, `attention` asking the person to
confirm it; for the `brand`, nothing: the subject brand is never guessed, and
the field stays open; for `markets`, or any question with no such candidate,
the field stays open. Once one question has gone unanswered, any later
question in the same job takes its default at once. A later `answer_question`
is `409 job_state`, saying that nobody answered in time.

### 8.4 Staged changes

- A reply carries the change for every stage finished since the previous reply
  (none: `change: null`). It **may** repeat stages already sent — every
  staged write carries its decision (§3, *Staged writes*), and the host skips
  a field whose decisions are all in the chain (§5), so a repeat is harmless.
  A middleware that cannot know whether its previous reply arrived should
  repeat every finished stage whose decisions are not yet in the
  `clan.decision_chain` the request carried.
- One change may span several stages. `base_version` is the version the
  earliest of them read; `read` holds, per path, what the stage that wrote it
  read.
- The host applies each reply's change regardless of `job.state` and returns
  its outcome in place of `change`, as for `done` (§5).
- The **`report` stage** composes from the document as the host holds it: from
  the `clan` of the first request (a poll) whose `clan.decision_chain` holds
  every decision of the earlier stages — i.e. once they have landed. Until
  then the job stays `running`, `stage: report`. *Changed 2026-09-30:* it
  never stays there for ever. A staged change missing from three polls after
  it was sent is sent on its own, and missing from three more polls the host
  has refused it. The middleware then stops sending it, so the stages after
  it can land, and records the refused stage as a gap (below). The report does
  not wait for it. When no poll brings the earlier stages within a wait (ten
  minutes in the real middleware), the report is composed from the job's own
  copy of the document, and its decision's `attention` says so; **Refresh
  report** composes it again from the document.
- **No stage halts the job** (the owner, 2026-09-30; *amended 2026-11-12*,
  see the end of this item). A stage can raise, have
  its model call refused or answered with output that never validates, run
  out of its time, or have its change refused by the host. None of these
  stops the job. The stage becomes a **gap**: a decision with the stage's own
  action (`extract`, `identify`, `select`, `research`, `synthesise`,
  `report`) and no field target. Its reasoning says why the stage did not
  finish and what the job does without it, and an agent message says the
  same in the crew's words (what we could not finish, why, and what we did
  instead; never a stage name, *changed 2026-09-30*); the stage and the kind
  stay in the reasoning and the logs. The next stage then runs, and the job
  ends `done`. Each reply's `result.gaps` lists `[{stage, reason}]` (display
  only), so the view shows a step the job went on without as skipped. A research gap
  also writes each selected lens × market into `selection.gaps`, with a
  `research_run` decision per pair, so the report names them and the view
  can offer to look again. With no model plan, `select` runs every lens in
  every market. With nothing to cite, the `report` stage writes no report,
  and its decision says why. `failed` is for a fault in the job runner
  itself and, *since 2026-11-12* (§2, Jobs), for a job that ran every stage
  and has nothing to show — a stage failed and no fact, finding or report
  came of it, `error.type: stages_failed` with the first stage's error and a
  `stage_failed` decision and agent message saying so — and for a stage that
  made no progress for its stall budget (`error.type: timeout`; the job stops
  there, with the same decision and message). A job with any output ends
  `done` with its gaps.

### 8.5 The report

`data.report` (Contract 3 §17) is written by the `report` stage and by
`compose_report`, and by nothing else. The patch sets `report` whole, with a
decision targeting `<doc-id>#report`, `read: { "report": <what the request's
document held> }`, and one agent message. It is composed from the request's
`clan`:

- `based_on`: `{ version: clan.version, facts_sha256, findings_sha256 }`, the
  two hashes copied from `clan.data.projection.built_from` — the host's hashes
  of the members the report describes.
- Every `claim` — the headline, each summary line, each `claim` block — cites
  at least one pin or finding present in `clan.facts` / `clan.findings`. None
  cites a rejected finding; no `finding` block shows one. A claim states no
  figure that is not in a cited pin (or verbatim in a cited finding); the
  view renders figures from `pins` blocks. `gap` and `contest` blocks name
  `selection.gaps` / `selection.contested` ids.
- `confirm` and `not_researched` follow Contract 3 §17.
- A model may compose it (structured output, the block schema enforced);
  every cite is checked against the document before the change is sent. The
  model's own confidence is never read.

### 8.6 Identify rules

The stand-in and the real middleware both follow these.

- **Subject brand.** Exactly one brand clearly the client — named in the
  prompt as ours or the client's, a `Brand:` label, or the only brand in the
  material — is written `campaign.brand`, `origin: extracted`, with the
  evidence span. (Contract 3's `proposed` is reserved for values derived from
  pins; a brand read from the material is `extracted`.) Several brands, or
  subject vs comparator unclear → `needs_input`: "which is the client's?",
  options the brands found (`extracted`, each with its span) plus "None of
  these". No brand → `needs_input`, free text.
- **Categories.** From the subject brand's roster row when one exists (a
  brand-layer fact `roster.categories…`, pinned) → `campaign.categories`,
  `origin: proposed`, citing the pin. Otherwise a ranked array of at most two
  candidates → `needs_input`: options the candidates (and, when there are
  two, both together — each option's value is a whole list) plus "Something
  else". Never classify by retrieving.
- **Client.** From the roster row (`roster.client_org`) → `proposed`; else as
  `extract_ask` would.
- **Markets.** None in the material → `needs_input`, free text; research
  cannot run without them (gate `research`).
- The answer becomes a `confirmed` field, by the person (§8.3), and the job
  continues. The subject brand is asked before categories: the roster row
  depends on it.

## 9. Quota

Only **task submissions** spend agent quota: the host (the web product's
meter) charges one unit for each `request_kind: middleware` request whose
task is not `job_status` — `start_campaign`, `answer_question`,
`compose_report` and the older tasks alike — before sending it, and refuses
over the cap with its own `429` (the middleware never sees the request).
`job_status` polls are free: a job is polled for minutes, and a poll spends
nothing upstream.

## 10. Brief Maker — `draft_brief`, `regenerate_field`, `fix_parts`

Brief Maker moves off `engine/agent-server/` (a bare-JSON backend whose output
the view wrote itself) onto the middleware. The engine's semantics port; its
transport does not. Every rule in §1–§5 holds: the reply is the §2 envelope,
the output is a job whose `change` the **host** applies — never bare JSON —
and nothing the view receives is written by the view. The peripherals each
stage uses are Contract 5 §6.

*Changed 2026-09-29*, for briefs spun off from research (Contract 4 §5): the
drafters read `clan.findings` and may cite `fi_` (§10.1, §10.3, §10.7), capture
stays free of research as well as of retrieval (§10.3), a brief is locked by
an `approve` on it rather than by a data flag (§10.5), and §10.13 says which
research evidence each loop gets and that nothing marked `model: false`
reaches a model (*withdrawn 2026-11-29*, §10.13 item 6: a marked part may
reach a model). The drafters never read findings before, so research could
not reach a brief; and the data flag let a view lock around the lock list.

### 10.1 Input

`draft_brief`: `{ "prompt"?, "attachments": [...], "intake"?, "redraft"?, "tender"? }`.

- `prompt` — the planner's typed ask (`data.brief_input`). It is a material
  (`kind: prompt`, sha256 of its UTF-8 bytes).
- Each attachment — `name`, `sha256` of its bytes, and what can be read:
  `text` (host-extracted, as for `extract_ask`), or `image: {media_type,
  data}` (base64 bytes; `image/png | image/jpeg | image/gif | image/webp`, at
  most 5 MB decoded, else `400 invalid_input`). `media_type` and `asset` (the
  document path of the bytes, from `reference_assets[].path`) are recorded on
  the material. An attachment with neither `text` nor `image` is recorded
  **unread** and grounds nothing.
- At least a non-empty `prompt`, a `text` or an `image`; else `400
  invalid_input`.
- `intake` — optional boolean, false when absent (*added 2026-10-30*, brief-intake-qa).
  `true` asks the planned flow to stop once, after the capture and before the plan,
  to ask the planner what the capture leaves open (§10.3). Absent or false, the job
  never waits, exactly as before. Anything else is `400 invalid_input`. The
  field-by-field flow and the engine path ignore it, and so do `regenerate_field`
  and `fix_parts`.
- `redraft` — optional boolean, false when absent (*added 2026-11-12*,
  brief-redraft-in-place). `true` says Draft it again on a drafted brief, run in
  place. Anything else is `400 invalid_input`. The planned flow reads the parts as
  they stand from the document either way: on a brief that already holds written
  parts, the plan and the whole draft are given `current` (each open part's words,
  capped, and `by`: `person` or `agent`, from its last writer). Locked parts are
  never in it, and the holder rule is unchanged: a part a person wrote last is
  proposed, not written.
- `tender` — optional boolean (*added 2026-12-24*, brief-tender-switch): the
  tender switch. `true` says the brief is made from a tender, and the job keeps
  every bid fact in `data.tender` (§10.4). `false` says it is not, whatever the
  material reads as. Absent: a choice a person stored in the brief
  (`data.tender.set_by: person`) stands; else the switch is on when the material
  reads as a tender (the test the planned flow's tender filter already uses,
  `brief/checks.py`). Anything
  else is `400 invalid_input`. `regenerate_field` and `fix_parts` do not take
  it: they read `data.tender` as it stands.

The drafters also read `clan.facts` and `clan.findings` (§1) — in a brief
spun off from research, the pins and findings it carried (§10.13); capture
never does.

The middleware indexes every material itself, in `data_patch.materials`
(§10.4); the view does not index first. Material ids are deterministic —
`mat_` + the first 16 hex of the sha256 — so a repeat, or a second draft over
the same file, names the same material.

### 10.2 The pipeline declaration

Brief Maker's `app/pipeline.yaml` becomes a declaration like the Research
Tool's (M2):

```yaml
pipeline: napkin-briefing
version: 2
request_kind: middleware
contract: middleware-api/1#10

tasks:
  draft_brief:
    handler: draft_brief@1
    job: long
    stages: [extract, draft, judge]
  regenerate_field:
    handler: regenerate_field@1
    job: long
    stages: [draft, judge]

fields:                      # app key -> how it is filled; the handler reads this map
  project_name:              { class: captured }
  client:                    { class: captured }
  background:                { class: captured, rubric: background }
  objectives.commercial:     { class: captured, rubric: objectives }
  objectives.behavioural:    { class: captured, rubric: objectives }
  objectives.attitudinal:    { class: captured, rubric: objectives }
  audience:                  { class: captured, rubric: audience }
  competitor_context:        { class: captured, rubric: competitor_context }
  budget_and_scope:          { class: captured, rubric: budget_scope }
  mandatories:               { class: captured, rubric: mandatories }
  tone_and_world:            { class: captured, rubric: tone_world_assets }
  insight:                   { class: drafted, rubric: insight, loop: loop4_insight }
  single_minded_proposition: { class: drafted, rubric: smp, loop: loop5_proposition }
  reasons_to_believe:        { class: drafted, rubric: reasons_to_believe, loop: loop6_substantiation }
  desired_response.think:    { class: drafted, rubric: desired_response, loop: loop5_proposition, drafter: desired_response }
  desired_response.feel:     { class: drafted, rubric: desired_response, loop: loop5_proposition, drafter: desired_response }
  desired_response.do:       { class: drafted, rubric: desired_response, loop: loop5_proposition, drafter: desired_response }
  open_questions:            { class: composed }

merge_policies:
  materials: append
  passages: append
  capture: last-write
  review: last-write
  "*": ask
```

`rubric` names a field of the golden-brief rubric, bundled with the handler
and versioned with it (Contract 5 §9, O9). The Brief Maker reads the server's
copy, `server/napkin/brief/golden_brief.schema.json`, which differs from
`engine/golden-brief/golden_brief.schema.json` on purpose (ADR 0034, 0035): it
has the job, barrier and objection fields and the planning skill's tests. The three `desired_response`
leaves share one drafter: they are a ladder.

### 10.3 The flow

One job, three stages, in order. `progress` counts stages: `{done, total: 3}`.

| Stage | Does | Writes (on the reply after it finishes) |
|---|---|---|
| `extract` | Transcribe each image (Contract 5 §1.6). **Loop 1 — no-loss capture:** one structured-output call over the materials returning the eighteen Loop-1 keys (the engine's `EXTRACTION_SYSTEM`: each item `{value, status: fact \| assumption, quote, material_id}`, plus `how_to_win` and `open_questions`); every `fact` quote checked verbatim in its material — an item whose quote is not found is dropped and its words stay unmapped; the no-loss ledger over the materials' segments. **Loop 2 — the working brief:** the captured fields, derived from the capture by the engine's `map_brief` rules (a Loop-2 client fact is never an insight or an SMP). The **BetterBriefs scorecard** (`SCORECARD_SYSTEM`: seven dimensions and single-mindedness, evidence quoted verbatim) | `materials`, `capture`, `review` (scorecard), every captured field it can support |
| `draft` | For each drafted field not locked, **one drafter, all in parallel** (N4). A drafter builds its loop's query from the working brief (the captured fields' values — never raw material, never the capture itself), asks the retrieval port for the packs whose `loops` include its loop (and, for insight and substantiation, each case pack at its own `k`), and drafts: insight and SMP by tournament (N candidates in one call, ranked, auto-gated, one sharpen pass), the rest once. It may cite passages (`psg_…`), capture items (`cap_…`), pins in `clan.facts` (`f_…`) and findings in `clan.findings` (`fi_…`, §10.13) — nothing else. Drafters never see each other's drafts | nothing yet: a draft lands only once judged |
| `judge` | **Serial** (N4). The Judge (§10.8) judges every field that holds or will hold a value, then the brief as a whole; one revision per failed drafted field, by its drafter with the Judge's `fix`, re-judged once. Composes `open_questions` | the drafted fields that passed, the `passages` they cite, verdicts, proposals, `review` (with the Judge), `open_questions` |

**The one hard rule: capture is RAG-free and research-free.** The `extract`
stage has no retrieval or research capability (Contract 5 §3.4): nothing
retrieved and nothing from research — no pin, finding, contest or report,
own or carried — is fed to Loop 1, and no captured field cites a passage, a
pin or a finding. The no-loss ledger measures
fidelity to the client's own words, and injected text craters it.

**Intake** (*added 2026-10-30*, brief-intake-qa; the owner approved the wait).
With `input.intake: true`, the planned flow's `context` stage pauses once: after
the library lookups and before the plan call, so the lookups run while the
person reads. It pauses only when the capture lacks something a sentence from
the planner would settle, by rule and with no model call: the client or brand
not named, the objective and its measure (no `objective` and no
`success_metrics` item), the audience (no `target_audience` item), the budget,
a must-appear or avoid line (no `mandatories` or `constraints` item), the
timing. In that priority, at most `settings.brief_intake_max` (3). Tone and
the strategic parts (insight, barrier, proposition, objection, reasons to
believe, competitors) are never asked: they are the planner's and the Strategy agent's work.
Something the capture, or an earlier answer the document holds, already has is
never asked, and an answered question is never asked again.

- The job is `needs_input`, `job.stage` stays `context`, and `job.questions` is
  `[{ id, key, text, why, priority, skippable }]` with `job.questions_id`;
  `job.question` stays `null`. Polls are free and change nothing.
- `answer_question` with `{ job_id, questions_id, answers: { <question id>: text |
  null } }`. A `null`, a missing id and `answers: {}` each skip a question; the
  job runs again at once. It is `409 job_state` unless the job is `needs_input`.
- **The wait has a clock** (additive, WP07). While `needs_input`, the job also carries
  `job.questions_left_s` (seconds left on the wait) and `job.questions_can_extend`.
  `answer_question` with `{ job_id, questions_id, extend: true }` adds one wait (to a
  ceiling of three) and leaves the questions open. `draft_brief` input may carry
  `client` (the desk's client name): intake does not ask which client it is for.
  A `draft_brief` job's reply carries `job.redraft` (true for a draft in place).
- **The wait is bounded** (`settings.brief_intake_wait`, 600 seconds; 0 turns
  intake off). When it runs out the job goes on exactly as if every question
  were skipped, and says so; `cancel_job` ends the wait at once
  (`cancelled`, from `needs_input` as from `running`). The 60-minute stage
  limit never ends it.
- **An answer is the client's word, as the planner gave it.** It lands as one
  material (`kind: other`, name `Intake answers`, text `Q: … A: …`, sha256 of
  that text) and one capture item per answer (`status: fact`, `quote` the answer
  verbatim, found in that material), filed under the capture key the question is
  about (the client question under `background_context`), in a change after the
  stage's own, with one `edit` decision (action `capture`, agent
  `…/extract`) whose `attention` says the planner gave it. Never a field write:
  a field a person holds is proposed, not written (§10.5). The part it feeds is
  then written with basis `client` and no `To confirm:` mark, and the Brief and Review agents
  read it in `client_said`.
- **A skipped or unanswered question changes nothing**: the part is an
  assumption marked `To confirm:` as before, the question stays in
  `open_questions` once, in the intake's wording, and a decision with no target
  (action `capture`) says nobody answered, or the person skipped. The run log
  records the wait on its own (`intake_wait`, with `secs` and the outcome) so
  the person's time is not counted as the model's.

**The planned engine** (*added 2026-10-19*, brief-fact-provenance). The
flow runs `extract → context → draft →
judge`: the Strategy agent plans the brief and runs the research it lacks, the Brief agent drafts every
part at once, and the Review agent (or jev's check loop) has the parts that need it
rewritten. Capture stays RAG-free and research-free as above. What changes is
where a part's value may come from: in the planned engine every part,
captured-class parts included, may rest on the client, the research (`f_`,
`fi_`), the library (`psg_`) or an assumption, and its decision says which.

- **Basis** is `client | research | library | assumption`, and it is
  derived from the part's claims (§10.7), never taken from the model's
  label. A part is `client` only when a capture item mapped to its key
  supports it: an item in `data.capture.items` (or this job's capture) whose
  quote holds the part's figures (for an `assumption`-status item, which has
  no quote, its value). The mapping is `working_brief()`'s for background,
  audience, competitor context, the objectives, tone and world, mandatories
  and budget and scope; the item's own name for `client` and
  `project_name`; `key_message` for the SMP; `proof_points` for reasons to
  believe; `strategic_angle` and `business_problem` for insight; `objective`
  (same type) and `success_metrics` for desired response. A value the
  working brief already holds is not, by itself, the client's words. A
  `builds_on_client` point takes the same gate.
- **Provenance is added after drafting, never by restricting it.** The Brief agent's
  draft call, its inputs and its schema are unchanged, and it is never asked
  for claim bookkeeping. One cleaner (`server/napkin/brief/provenance.py`,
  `clean_parts`) runs after every draft and every rewrite on every path:
  draft, review revise, the jev check-loop rewrite, `fix_parts`
  (§10.15) and the brief engine's rewrites (§10.14). It splits each value
  into claims, ties each one to the facts, capture items and passages that
  support it, recomputes every worked-out figure, and derives the basis and
  certainty. **It never edits a value.** A claim nothing supports is kept,
  marked `to_confirm`, and said in `attention`; it is never dropped or
  reworded, and neither the literal-number rule (`rules/cite.clean_claim`)
  nor any judge applies to a brief value.
- **Facts outside the measure list** that the context stage's research
  finds are kept as document pins (§3 `facts_append`, `kept_in_document`) in
  this job's change, before the draft, so the Brief agent can cite them and the cleaner
  can tie to them. They are never written to the layers.

**Omitted, not blank.** No patch sets a brief field to `""`, `[]`, `{}` or
`null`, and no patch removes one. A field nothing supports is absent from the
patch and named in its stage decision's `abstained`. A second draft never
blanks a box.

**Parallel drafting in v1** runs in-process: each drafter owns one field, so
the fan-out cannot collide (N4's reason), and the job's staged change carries
the result. Branches (`agents/<user>.<agent>.<task>/`) are the web product's
mechanism for the same thing and change nothing here.

### 10.4 What the document holds

Brief Maker's `shared/data.yaml`. The eighteen fields keep their bare shapes
(`schema.json`: strings, or arrays of strings for `reasons_to_believe`,
`tone_and_world`, `mandatories`, `open_questions`); provenance lives in the
decisions that target them, not in an envelope. Addresses are
`<doc-id>#<dotted key>` — `#insight`, `#objectives.commercial` — and a nested
patch merges key-wise (`{objectives: {commercial: …}}` leaves `behavioural`
alone).

Four blocks (and a fifth for a tender, below), written only by the middleware — additions to Brief Maker's
`schema.json` (shapes: `docs/contracts/peripherals/brief-maker.schema.json`;
Contract 5 §9, O5 and O12):

```yaml
materials:                        # as Contract 3 §1, plus two optional keys; merges key-wise
  mat_9f2c0a1b3d4e5f60:
    kind: prompt | client_brief | email | deck | image | other
    name: "Glenmore brief.pdf"
    sha256: "…"
    media_type: application/pdf
    asset: human/assets/…
    received_at: 2026-09-24T09:00:00Z
    licence: client-confidential  # the strictest class until a human reclassifies it
    unread: true                  # optional: nothing readable arrived
    transcribed: { model: claude-opus-5, backend: "…" }   # optional: its text is a vision transcription
    text: "…"                     # optional, kind prompt only: the prompt's words, at most 4000 chars
capture:                          # Loop 1; replaced whole by each extract stage
  built_at: …
  handler: draft_brief@1.0
  items:
    cap_1a2b3c4d5e6f7a8b:
      key: business_problem       # one of the eighteen Loop-1 keys
      value: "…"
      status: fact | assumption
      quote: "…verbatim in the material…"   # required for fact
      material_id: mat_…
      objective_type: commercial | behavioural | attitudinal   # objective items only
  gaps: [budget, decision_makers] # Loop-1 keys the material does not answer
  how_to_win: [{ kind: stated_evaluation_criteria | unstated_needs | likely_landmines | winning_themes | proof_required, point, evidence, material_id }]
  ledger: { total_segments, mapped_segments, coverage_pct, unmapped: [{ segment, material_id }] }
review:                           # replaced whole by extract, then by judge
  built_at: …
  handler: draft_brief@1.0
  based_on: { version }           # the clan.version the job read
  scorecard:
    dimensions: [{ dimension, verdict: pass | vague | missing, evidence?, fix? }]   # the seven, in order
    single_mindedness: { verdict: single | multiple | unchecked, split_into: [] }   # unchecked: the jev judge made no Review agent call
    summary: "…"
  judge:                          # absent until the judge stage
    reason_codes_version: "1"
    fields: { <key>: { outcome: passed | revised | failed | kept | absent, checks: [{ check, method: auto | llm | human, status: pass | fail | review, note, fix? }] } }
    dependencies: [{ id, status: pass | fail | review, note }]
    definition_of_done: [{ id, status: pass | fail | review }]
    health: 0-100                 # golden_critic's score, computed by code
passages:                         # every passage a decision cites; merges key-wise
  psg_3b9f0c2e7a41d5c8e210: { uri, pack, scope, licence, source, section, citation, text, text_sha256, pack_version, retrieved_at }
```

`cap_` ids are `cap_` + the first 16 hex of `sha256(key + "\n" + value + "\n"
+ material_id)`; `psg_` ids are the retrieval port's (Contract 5 §3.2). A
scorecard `evidence` is a verbatim quote from a material (checked; one not
found is dropped), absent for `missing`. The view renders `review` in place of
the old context panel; the middleware no longer returns a `context`.

*Changed 2026-10-19* (brief-fact-provenance; owner: store the prompt's words
so Sources can quote them). A material of `kind: prompt` may carry `text`:
the planner's typed ask, verbatim, at most 4000 characters. It is the
client's words, so its licence is `client-confidential` like any material.
An attachment's text is never stored here; it stays in the host's
`.extracted/` sidecar. The middleware writes `text` only when the brief's
embedded `schema.json` allows it (an older brief's `materials` refuse
unknown keys, and pack would refuse the document); otherwise the prompt is
indexed as before and Sources names it without quoting it.

*Added 2026-12-24* (brief-tender-switch; owner: a brief made from a tender
"should be able to take all facts"). A fifth block, `tender`, present only when
the tender switch was on (§10.1) or a person turned it off:

```yaml
tender:                           # replaced whole by each extract stage while the switch is on
  on: true
  set_by: person | material       # who turned it on or off; material: the material reads as a tender
  built_at: …
  handler: draft_brief@1.0
  partial: false                  # true: the material is longer than the capture reads, check the rest by hand
  groups:                         # always these five, in this order
    - id: marking | pass_fail | dates | contract | submit
      label: "How we get marked"  # | Pass or fail | Key dates | The contract | How to submit
      rows:
        - kind: criterion         # a kind of golden_brief.schema.json modules.tender
          label: "Award criterion"
          words: "8.1 Creative approach and campaign idea: 25% (250 marks)"   # the tender's own sentence
          cap: cap_1a2b3c4d5e6f7a8b   # the capture item it came from: its quote and material
          material_id: mat_…
      missing:                    # facts a bid needs that the tender does not state
        - { kind: submission_deadline, label: "Submission deadline", ask: "What is the deadline, …? — Not stated in the tender: ask the buyer." }
```

- **Built by code, never drafted.** With the switch on, the capture call is
  also told to keep every bid fact and to say each item's kind (one optional
  field on the model's answer, `tender`; it is not stored in `capture.items`),
  and it gets more room for its answer. Each row is a capture item that is a
  `fact` with a verified quote. Its kind is the capture's tag; without one, a
  rule on the item's own words; without that, its Loop-1 key (an award
  criterion, a budget line and a date are always rows). `words` is the whole
  sentence of the material that holds the item's quote, as written; no model
  writes or rewords a row. With the switch off the capture call is exactly
  what it was.
- **It does not depend on the first 12,000 characters** the plan and the draft
  read of the client's words: the rows come from every capture item, and the
  capture reads all the material up to its own limit (`partial` says when the
  material is longer).
- **Nothing is silently missing.** A group with no rows is shown as "Not stated
  in the tender". Each `missing` entry is a fact a bid needs (the kinds that
  declare an `ask`) that no row and no captured sentence states; a stated value
  that does not say whether it includes VAT or media asks that too. Their
  questions are added to `open_questions` after the cap of seven, each asked
  once, at most six, in the order of need; `missing` lists every one.
- **The creative brief stays a creative brief.** Mandatories and Budget &
  scope still carry no bidder administration (the planned flow's tender filter,
  unchanged). Budget & scope keeps what
  a stated value covers: where the planned flow writes the part and it does not
  already say so, code adds `The tender says: “<the value row's words>”`, with
  a `client` claim citing the row's `cap_` item.
- **A person's switch.** The view may write `tender.on` and `tender.set_by:
  person` to turn the part off or back on; the groups stay as built. A person's
  "not a tender" is stored as `{ on: false, set_by: person }` and the material
  does not turn it back on.
- **For the other tools** (none reads it yet): a tender-response deck would take
  its compliance and marking slides from `groups[].rows` (`label`, `words`, and
  `cap` for the source); research would read `marking` rows for what the buyer
  scores.

### 10.5 Fields the middleware never writes

- **Locked.** The brief is locked when `clan.decision_chain` holds an
  `approve` decision, not superseded, whose `targets` include `clan.id`
  (Contract 4 §7.1) — or, in a brief made before it locked through
  `/approve`, when `data.locked` is `true`. A carried `approve` (it targets
  the parent) does not lock the brief. Locked, both tasks are `400
  invalid_input`. A key in `data.locked_fields` — or whose top-level key is
  there — is locked: not drafted, not written, not proposed; its
  `result.fields` state is `kept`.
- **Human-held.** A field is held by a person when the latest decision in
  `clan.decision_chain` that wrote it is a person's: its `actor` begins
  `human` (or, with no `actor`, its `agent` does). A decision *wrote* key `K`
  (top-level `T`) when its `targets` include `<doc-id>#K` or `<doc-id>#T`, or,
  with no `targets`, its `fields_changed` includes `T` and either `K` is `T`
  or its `action` names no sibling `T.<x>` other than `K` (the view's own
  rule). A field that holds a value no decision wrote is human-held.
- **An unanswered bad verdict** by a person on the field (Contract 3 §2.2)
  makes it human-held too: it is not silently re-drafted. `fix_parts` is the
  exception: a person's bad verdict on a part it fixes is part of the problem
  they asked the crew to fix, so it does not hold that part (§10.15).

The middleware **proposes** instead of writing a human-held field: the value
goes in `result.proposals` (§10.6) and the change carries an `edit` decision
with `action: propose`, `targets: ["<doc-id>#K"]`, the value as
`proposed_value`, and reasoning — and no `data_patch` for `K`. Accepting is
the view's human write of `K` (as §8.3's answers are), citing the proposal's
decision from a point of its reasoning (`reasoning.because[].cites`: the host
keeps a view claim's reasoning, not a top-level `cites`); its rationale names
the proposer and never an id
(`Accepted the Brief agent's new version of the single-minded proposition.`). Briefs from
before 2026-10-23 named the id in the rationale instead (`Accepted d_…: …`), and
readers still understand that form. Ignoring a proposal changes nothing. Locked
fields are not even proposed. A human-held `open_questions` is proposed like
any field.

### 10.6 Replies

The §2 envelope; `task` and `handler` are the job's own (`draft_brief@1.x`,
`regenerate_field@1.x`) on every reply, `job_status` included.

```json
{ "job": { "id": "job_…", "state": "running", "stage": "draft",
           "progress": { "done": 1, "total": 3 }, "question": null,
           "started_at": "…", "finished_at": null, "error": null },
  "result": { "summary": "Drafting 4 fields in parallel.",
              "fields": {
                "background":                { "state": "done",     "by": "extract" },
                "budget_and_scope":          { "state": "absent",   "by": "extract" },
                "insight":                   { "state": "drafting", "by": "drafter" },
                "single_minded_proposition": { "state": "drafting", "by": "drafter" },
                "mandatories":               { "state": "kept",     "by": null },
                "…": "every one of the eighteen keys" },
              "proposals": [ { "field": "audience", "value": "…", "decision": "d_…" } ] },
  "change": { "…": "the stages finished since the previous reply" } }
```

- `job.stage`: `extract | draft | judge` (`regenerate_field`: `draft |
  judge`). `job.question` is always `null`. Brief Maker waits for the person
  only at intake: a `draft_brief` the request asked to take intake (§10.3) may be
  `needs_input` once, bounded, and then carries `job.questions` (a list) and
  `job.questions_id` and is `needs_input` for at most the intake wait; every
  other job, and every `draft_brief` without `intake: true`, is `queued`,
  `running` or finished and never carries `questions`.
- `result.fields` — all eighteen keys, each `{state, by}`. `state`: `waiting
  | extracting | drafting | judging | revising | done | proposed | absent |
  kept | failed`; `by`: the worker doing it or that last did it — `extract |
  drafter | judge` — or `null`. This is what lets the view show Extract, one
  Drafter per field and the Judge working for real. `done`: written by a change
  already sent or in this reply. `failed`: judged bad twice, or its stage did
  not finish (a gap, §10.9); not written. `absent`: nothing supports it.
- `result.proposals` — the proposals so far (§10.5). Display only.
- `result.withheld` — *withdrawn 2026-11-29* (§10.13 item 6): no mark keeps
  an id out of a model call, so nothing is withheld. An older document's
  decisions may still list `withheld` ids; readers keep them as known ids.
- `trace.hits` — each passage read (`id` its `psg_`, `scope` `house` or
  `agency:<org>`, `source` its `uri`) and each pin cited.

### 10.7 Decisions and reasoning

Every decision in a Brief Maker change carries `reasoning` (Contract 4 §3),
whatever the host currently requires (Contract 5 §10, item 6): each one writes
an agent field. `agent` is the worker — `draft_brief@1.x/extract`,
`…/drafter`, `…/judge` — so the chain says who did it; `handler` is the
reply's.

| Decision | Kind | Targets | Cites |
|---|---|---|---|
| one per captured field written | `edit`, action `extract` | `#K` | the `cap_` items and `mat_` it rests on |
| the capture | `edit`, action `capture` | `#capture`, each new `#materials[mat_…]` | the `mat_` ids; flatten tail `material_read`, `unread`, `abstained` (keys not written) |
| the intake answers, when there are any | `edit`, action `capture` | `#capture`, `#materials[mat_…]` (the `Intake answers` material) | that `mat_`; flatten tail `material_read` |
| intake questions skipped or not answered in time | `edit`, action `capture`, no target | none | none: the reasoning says which, and why |
| the scorecard, the review | `edit`, action `score` / `review` | `#review` | `mat_` ids / the verdict decision ids |
| the tender part, when the switch is on or a person turned it off (§10.4) | `edit`, action `tender` | `#tender` | the `cap_` items its rows are, and the `mat_` ids |
| one per drafted field written | `edit`, action `draft` (`regenerate` for §10.10) | `#K` | its `psg_`, `cap_`, `f_`, `fi_` grounds; in the planned engine every claim cite too, flatten `claims` |
| one per judged field | `verdict`, `polarity: good \| bad`, `reason_code` when bad, `taxonomy_version: "reason-codes/1"` | `#K` | the edit decision it judges; loop-7 `psg_` |
| a coherence failure | `verdict`, polarity `bad` | every field it names | their edit decisions |
| a proposal | `edit`, action `propose`, flatten `proposed_value` | `#K` | as a draft or an extraction |
| the open questions | `edit`, action `questions` | `#open_questions` | the verdicts and capture gaps they come from; for a tender, the tender part's questions for the buyer are in the same list (§10.4) |

Reasoning, by what decided:

- **Captured field.** `because`: the client's words, each point citing its
  `cap_` item. `only_option`: the value is what the client wrote. `certainty`
  (derived): `high` — every cited item is a `fact` whose quote was found
  verbatim in typed material; `medium` — an `assumption` among them, or a quote
  from a transcribed image; `low` — the value rests on assumptions alone.
  `would_change_if`: the client's material says otherwise, or a person edits
  it.
- **Drafted field.** `because`: the drafter's grounds, each citing passages,
  capture items, pins or findings; a point stating a figure cites the pin
  holding it, and a point that cites a finding and states a figure cites that
  finding's pins too (its `cites` that are in `clan.facts`).
  `rejected`: the losing tournament candidates, each with why it lost (the
  ranking's reason, a failed auto check, walking onto a competitor's ground).
  `certainty` (derived, never the model's): `high` — every rubric check passed
  first time and the grounds cite passages from at least two packs, or a pin
  (or a verified finding) and a passage; `medium` — passed with checks left at `review`, or grounded
  in one pack; `low` — passed only after revision, or grounded in no passage
  (retrieval unconfigured, failed or empty — `attention` then says so). A
  field whose kept points cite a finding not yet verified is at most
  `medium`, and its `attention` includes "rests on a finding not yet
  verified" (§10.13).
- **Verdict.** `decided`: the outcome; `because`: one point per check that
  decided it; `certainty`: `high` when auto checks alone decided, `medium` when
  a model check did; `attention` on every bad verdict and every check left at
  `review`.
- As §3: the model may write `because`, `rejected`, `would_change_if` and
  `attention`; the middleware checks every cite against the ids it gave the
  model, drops a point whose cites do not all resolve or that states a figure
  without a pin, and writes its own point from the evidence when none is left.
  The model's self-reported confidence is never asked for or read (the engine's
  `confidence_floor` does not port).

**Cites resolve in the document after the change** (§3), extended for these
tasks: a `psg_` resolves when `data.passages` holds it, a `cap_` when
`data.capture.items` does, and an `fi_` when `clan.findings` holds it with
status `proposed` or `verified` — a rejected finding never resolves, and a
point citing one is dropped. Every passage a decision cites is therefore written
into `passages` by the same change.

**Claims** (*added 2026-10-19*, brief-fact-provenance). In the planned
engine (§10.3), each part's writing decision (action `draft`, `propose`, or
`regenerate`) carries a flatten-tail key `claims`: what each sentence-sized
claim in the value rests on. The cleaner writes it; the model never does.

```yaml
claims:
  - text: "The €8.99 'for life' offer was over in 10 days"   # verbatim in the value
    kind: derived            # fact | derived | client | to_confirm
    cites: [f_A, f_B]        # the pins, findings, passages or capture items it rests on
    working: "15 Oct 2026 - 5 Oct 2026 = 10 days"   # derived only: how it was worked out
    calc: { op: days_between, inputs: [...] }       # derived only, when one was parsed
    check: recomputed        # derived and fact: recomputed | stated | false
    by: match                # match (code, through the part's own cites) | model (tie_claims, checked in code) | net (code) | writer (the Brief agent's own "To confirm:" line)
    suggest: [f_C]           # to_confirm only: ids that may support it, never cited
```

- **`fact`**: the claim's figures are in a cited pin's quote (or a finding's
  pins, or a passage). `check: false` when a figure is not (a stated €9.99
  against a pin saying €8.99). A sentence with no figure is a fact only when
  the pin's own words say it (its content words, the brands left out, found
  in the pin); naming the same brand is not enough (*2026-10-20*). A brand
  named in digits (48) is a name, not a figure. A sentence `tie_claims`
  marks `states: false` (an instruction, a proposal, a title) and that has no
  figure is no claim.
- **`derived`**: the claim is worked out from its inputs, which may mix
  `f_` and `cap_`. `working` shows how. The cleaner recomputes each `calc`
  (`days_between`, `difference`, `sum`, `ratio`, `percent_change`,
  `product`) from the full quotes of every source of each input, anchoring a
  relative date ("from today") to the source's `published_at` when the
  source dated the page itself. `recomputed`: the working holds. `stated`:
  no calc could be parsed, or a date could not be anchored. `false`: it
  recomputes to something else; the value is kept and `attention` says
  "Check the working". A figure worked out from the sentence's own
  figure over a period it names ("€12.99 a month … the first year comes to
  €155.88": `product`, 12.99 × 12) is `derived`, even when some pin happens
  to state the same figure; that pin is cited beside the working.
- **`client`**: the claim is in a capture item's quote, citing its `cap_`
  and `mat_`. Certainty comes from the capture (`capture_certainty`), never
  a fixed `high`.
- **`to_confirm`**: nothing the document holds supports it, or the Brief agent wrote
  the line as "To confirm: …" (`by: writer`), whatever a pin near it says. The value is
  unchanged; `attention` reads "To confirm: <claim>", certainty is `low`,
  and `cites` is empty. A coincidental match (a pin pair whose sum is right
  but whose entities the sentence does not name, or that the part did not
  cite and `tie_claims` did not name) goes only in `suggest`.

Rules:

- Every claim cite is in the decision's `cites` and resolves in the document
  after the change, so a pin marked wrong or replaced later reaches every
  conclusion resting on it (the view flags them, and the next clean reties
  them or marks them `to_confirm`).
- A model-named tie (`by: model`) stands only when code confirms it: each
  figure is in the named inputs, the calc recomputes, every named pin is
  used in the calc, and each input's entity (or a brand its quote names) is
  named in the sentence or is the brief's brand. Otherwise it is a
  `suggest`.
- Certainty for `fact` and `derived` claims is Contract 3 §6.1's: the
  lowest confidence among the cited pins, one lower for a single pin or a
  stale one. A recomputed working costs nothing more; `stated` is one step
  lower; `false` is `low`. The part's certainty is its lowest claim's.
- **Because and attention.** A client claim's point cites its `cap_` and
  `mat_`. A fact or derived claim's point cites its pins; a derived one reads
  "Worked out: <working>". An assumption's why and every `to_confirm`
  sentence go to `attention`, never into an uncited point. No point borrows
  the plan's or the materials' ids so that a figure seems cited.
- `cites` stays flat and `basis` stays one word, so readers that know
  neither claims nor kinds keep working.

**What the host keeps.** The host reads a middleware decision whole into
the chain: `id`, `kind` (`verdict` included), `agent`, `action`, `targets`,
`cites`, `rationale`, `reasoning`, the verdict fields (`polarity`,
`reason_code`, `taxonomy_version`, `reviewer_role`), `licence`,
`claimed_agent`, `fields_changed`, `superseded_by`, and every other key as
sent — the flatten tail (`abstained`, `material_read`, `unread`,
`proposed_value`, …). `actor`, `scope`, `handler`, `backend` and `timestamp`
are the host's (§5); a decision that sent its own keeps it as
`claimed_<field>`. Brief Maker's view finds a field's decisions by `targets`
(what `clan://chain` returns), and by `fields_changed` for a person's
patch-data, which has no targets.

### 10.8 The Judge

The engine's `golden_critic.py`, ported into the middleware, with the rubric
bundled with the handler. It never sees a drafter's prompt, candidates or
grounds — only the brief as it would stand, the rubric and loop-7
decision-rule passages (UC-6).

1. **Auto checks** in code: `within_limit`, `single_sentence`,
   `single_minded`, `reveals_why`, `max_items`, `three_levels`, `all_three`,
   `has_constraint`, `has_deliverables`, `names_rivals`.
2. **Model checks**, one structured call per field, one field at a time,
   carrying all its pending `llm` checks with the rubric's good and bad examples
   (`critic_prompts_batched`), schema `{<check>: {verdict: pass | fail, reason,
   fix}}`.
3. **Coherence**, once every field is judged: the dependencies
   (`backbone_balance`, `smp_derivation`, `rtb_supports_smp`,
   `response_ladders`, `ownable_needs_competitors`) and the definition of done,
   including `one_strategy` — the brief pulling in several directions,
   per-field drafting's risk (N4).
4. **Gating.** A drafted field with a failed check is revised once and
   re-judged; failing again it is **not written** — state `failed`, a bad
   verdict with `attention`, an open question "Agree the <label>." A captured
   field is never rewritten (it is the client's words): a failed check on it
   is a bad verdict with `attention` and an open question to take back to the
   client. A coherence failure never removes a field: it is a bad verdict on
   every field it names, with `attention`; an unanswered bad verdict is on the
   lock list (Contract 4 §7), so a person answers it before the brief locks.
5. **Reason codes** for bad verdicts: `within_limit`, `single_sentence`,
   `single_minded`, `one_strategy`, `max_items` → `not_single_minded`;
   `ownable`, `not_a_tagline` → `cliche`; `smp_derivation`,
   `rtb_supports_smp`, `supports_smp`, `response_ladders`, `derives_from`,
   `linked`, `backbone_balance` → `off_strategy`; `has_constraint` (budget
   against ambition) → `unfeasible`; anything else → `other`, with the check's
   reason as the text. Pending the creative director's redline (Contract 5
   §9, O11).
6. `review.judge.health` is `golden_critic._health`, computed by code.
7. **Open questions** (`open_questions`, written whole): the capture's open
   questions formatted `[<priority>] <question> — <why>` (the engine's
   `_format_question`), then one per failed field, then one per bad verdict on
   a captured field. Never a question the material already answers.

### 10.9 Staged changes

As §8.4: a reply carries the change for every stage finished since the
previous one and may repeat them with the same decision ids; the host skips a
field whose decisions are all in the chain.

- **After `extract`**: `materials`, `capture`, `review` (scorecard), the
  captured fields, and their decisions. `read` holds, per path, what the job
  read (`null` for absent).
- **After `judge`**: the drafted fields that passed, `passages`, verdicts,
  proposals, `open_questions`, and `review` again — a deliberate rewrite, so a
  **new** decision id and a `read` holding the value the extract stage wrote
  (§3, *Staged writes*).
- `draft` sends no change. *Changed 2026-09-30:* a stage that does not finish
  does not fail the job. *Amended 2026-10-30 (brief-intake-qa):* the rule is that
  no stage halts the brief, and the one wait it has is intake, on request only
  (`input.intake`), for at most the intake wait (§10.3). Nobody answering is a
  recorded default, never a halt and never a failure. It is a gap, as in §8.4: one decision with no field
  target (action `capture`, `draft` or `review`; agent `…/extract`,
  `…/drafter` or `…/judge`), and the fields it was working on become
  `failed`. Then the next stage runs, and the job ends `done`, with
  `result.gaps` listing `[{stage, reason, detail}]` (display only; absent
  when there are none). A judge stage that does not finish writes no draft
  unjudged. What landed stays. *Amended 2026-11-12 (§2, Jobs):* when a stage
  failed and nothing was written into the brief, the job ends `failed`
  (`error.type: stages_failed`, the first stage's error, `job.stage` that
  stage); a stage with no progress for its stall budget ends it `failed`
  (`error.type: timeout`) and the stages after it do not run.
- The `done` poll carries the last change; later polls repeat it.

### 10.10 `regenerate_field`

`{ field, guidance? }` — redraft one field.

- `field` is one of the eighteen keys; any other, or a locked one (§10.5), is
  `400 invalid_input`.
- Stages `draft` — one drafter; a captured field is re-derived from the
  capture, never from retrieval; `guidance` goes to the drafter as the
  planner's steer — then `judge` — that field's checks, then the coherence
  checks that involve it. `desired_response.*` redrafts the named leaf only,
  with the other two as context. `progress`: `{done, total: 2}`.
- It writes the field (an `edit`, action `regenerate`; `draft` on a planned
  brief, where the redraft runs as a one-part fix, §10.15 — plus its verdict)
  — or, when the field is human-held, proposes it (§10.5): pressing Redraft
  asks for a draft, and the planner decides whether it replaces their words. A
  draft the Review agent still fails after one revision is placed all the same, with low
  certainty and its reasons in its attention (an empty part helps nobody);
  `result.summary` says so and the bad verdict is recorded.
- **What steered a draft is on the record.** Its reasoning carries the
  planner's guidance as a point in their own words, `Your ask: “…”`, cited
  against the part (on a planned brief, against what wrote it), and its
  `decided` line says so: `Drafted the insight on your ask.`
- **The loop is recorded as it happened.** When the Review agent sends a draft back and
  the Brief agent revises it, the change carries three decisions for the part, in this
  order: the draft it sent back (`superseded_by` the rewrite; certainty low,
  `The Review agent sent it back`), its verdict on it (`bad`, citing that draft, its
  reasons as its points), and the rewrite, citing the verdict, with the point
  `The Review agent's note: …` and the line `Rewrote the insight on the Review agent's note and your
  ask.` Nothing is collapsed into one line. The same holds for `draft_brief`'s
  whole-brief review and for `fix_parts` (§10.15); there, the Review agent's pass on a
  part it sent back that its final review no longer flags is a `good` verdict
  with a reason, so its note is answered on the record and not only by a
  draft.
- *Changed 2026-10-19* (brief-fact-provenance; owner: no orphan route left).
  On a brief drafted by the planned engine (§10.3), `regenerate_field` runs
  as a one-part `fix_parts` (§10.15) with no verdict: the field is the only
  part, `guidance` is the planner's steer, and the rewrite passes through
  the provenance cleaner like every other path, so its decision carries
  `claims` (§10.7) and its basis is derived from them. The task name, its
  input and its `409` rules (§10.11) are unchanged; its replies carry
  `fix_parts`' stages. The
  field-by-field flow above still applies to a brief the planned engine did
  not draft.

### 10.11 Errors and concurrency

- `draft_brief` or `fix_parts` while any `draft_brief`, `fix_parts` or
  `regenerate_field` job on the same document is `queued` or `running` →
  `409 job_state`. `regenerate_field` while a `draft_brief` or `fix_parts`,
  or a `regenerate_field` for the same field, is → `409 job_state`.
  `regenerate_field` jobs for different fields may run together.
- A model failure in `extract` is a gap (§10.9), not the job's end. The
  captured fields are `failed`, and the drafters draft from what the document
  holds. A scorecard that cannot be made leaves the capture standing and the
  review out. A retrieval
  failure in `draft` does not: the drafter drafts without passages, certainty
  `low`, `attention` naming the failure. A model failure for one drafter makes
  that field `failed`; the others continue.
- Quota: each submission is one unit (§9); polls are free.

### 10.12 Contract suite additions

`mock-middleware/contract_test.py` gains, run against both middlewares:

- `draft_brief` with a prompt only → a long job whose replies carry `stage`
  and `result.fields` for all eighteen keys; the `done` change validates
  against Brief Maker's schema with the §10.4 blocks; no field is `""`, `[]`,
  `{}` or `null`; every written field is named by a decision's `targets`;
  every decision carries well-formed reasoning; every `cap_` and `psg_` cite
  resolves in the data after the change.
- In the field-by-field engine, every captured field's decision cites only
  `cap_` and `mat_` ids. In the planned engine (§10.3) a captured-class part
  may also cite `f_`, `fi_` and `psg_`; one whose basis is `client` cites a
  capture item mapped to its key. Every `fact` capture item's quote is a
  substring of its material's text.
- *Added 2026-10-19.* In the planned engine: every claim cite (§10.7)
  resolves in the document after the change and is in its decision's
  `cites`; every figure, date, duration and price in a written value lies in
  a claim (none is left untied and unmarked); no `because` point that states
  a figure cites nothing; and every value equals what the drafter wrote (the
  cleaner never edits one).
- A key in `locked_fields` is in no patch; a field last written by a human
  decision is in no patch and is in `result.proposals`.
- `regenerate_field` for an unknown or a locked field → `400`; a second
  `draft_brief` while one runs → `409`.
- Polling a `done` job again returns the same change.

### 10.13 Research-fed briefs

*Added 2026-09-29.* A brief can now start from a research document (Contract
4 §5): its pins, findings and sources are merged into the brief's members,
its data is frozen at `data.upstream.<research id>`, and its chain — contests,
verdicts, classify marks — comes with it. This section says which of that
reaches which loop, so research feeds the drafting without touching the
client's words, and each call carries only what it needs.

1. **Where it arrives.** Carried pins in `clan.facts`, carried findings in
   `clan.findings`, carried marks in `clan.decision_chain`, and the frozen data
   as the §1 index only. A brief is *research-fed* when `data.upstream` is not
   empty; one that is not keeps §10.3 exactly.
2. **Evidence by loop.** Chosen in code, per drafter, before any model call.

   | Stage · loop | Gets from the research | Never |
   |---|---|---|
   | `extract` · Loop 1, Loop 2, scorecard | Nothing | Any pin, finding, contest, report or `campaign.*` value |
   | `draft` · `loop4_insight` (insight) | Findings of lenses `consumer_culture`, `category_codes`, `rhythm_moments`, `brands_positioning`, and the pins they cite | |
   | `draft` · `loop5_proposition` (SMP, desired response) | Findings of `brands_positioning`, `consumer_culture`, `category_codes`, and their pins | |
   | `draft` · `loop6_substantiation` (reasons to believe) | Findings of `effectiveness_evidence`, `market_structure`, `brands_positioning`, `regulation_clearance`, and their pins | |
   | `judge` · loop 7 | Nothing: it judges the brief as it would stand (UC-6) | The drafters' findings and pins |

   The client's own material that travelled with the research — a frozen
   `materials` entry whose `asset` is in the brief's `human/assets/` — may be
   attached to `draft_brief` like any upload. It is the client's words, so it
   becomes a material of the brief (`mat_` from its bytes, §10.1) and is
   captured; it is never cited as research.
3. **The selection.** For each drafter:
   1. candidate findings: status `proposed` or `verified`, of the loop's
      lenses, not withheld (item 6);
   2. ordered verified first, then proposed; then `confidence` high, medium,
      low; then `derived_at`, newest first; **at most 12**;
   3. pins: those the chosen findings cite that `clan.facts` holds, not
      `replaced_by` another (the replacement is given instead), not a value of
      an open contest (item 5), not withheld; **at most 40**;
   4. a finding is sent as `{id, statement, status, confidence, lens,
      markets, cites}`, `cites` narrowed to the pins sent; a pin as today.
   The ids sent, with the passages and capture items, are the only ids the
   drafter may cite: a cite outside them is dropped (§10.7).
4. **Unchecked findings are cited only** (owner default, 2026-09-29; may be
   reversed). A `proposed` finding may ground insight, SMP, reasons to believe
   and desired response. It is shown there as **"derived by the agent"**;
   certainty is at most `medium`; `attention` includes "rests on a finding
   not yet verified". It never fills a captured field and never enters
   capture. A person verifies it in the brief (`/verify`, which also sends
   the research a `backref`) or upstream.
5. **Contests.** A pin that is a value of an open contest — the brief's own,
   or one the §1 index lists under `open_contests` (its `fact_ids`) — is not
   sent: nothing is picked yet. Once a person resolves it (Contract 4 §8.1), the chosen pin is
   in `clan.facts` like any other.
6. **Confidential marks permit inference and exclude Napkin's sinks, each by
   its own flag** (*changed 2026-11-29*, the split mark, Sai for Shrey; it
   was "`model: false` never goes into a payload").
   - The classify/Confidential control writes `no_rag`, `no_layers`,
     `no_training` and `no_evals` all `true`, with `model: true, export: true,
     corpus: false`. An absent exclusion is no exclusion; goldens are evals.
   - Every model call of every stage (the drafters, the Judge, the capture
     call, a vision transcription, the brief engine, the deck's and the
     Territory tool's text and picture calls) may take a marked part. No
     stage withholds a brief field, material, pin or finding for a mark, and
     a marked name in `clan.data` is sent and its engine value taken.
   - Each Napkin-owned sink checks only its flag: RAG `no_rag`, the
     knowledge layers `no_layers`, training and digests `no_training`, evals
     and goldens `no_evals` (os-layer §4 C4 lists where).
   - `corpus: false` is the older `no_rag`. A legacy mark (none of the four)
     with `model: false` reads as all four exclusions, model calls allowed.
   - The mark that holds is per sink: the newest `classify` decision in
     `clan.decision_chain`, not superseded, covering the item (own or
     carried; ids are never remapped, so a mark on `<research id>#facts[f_…]`
     holds for `f_…` in the brief; a mark on a data path holds for everything
     under it; a bare document id covers the whole document) and stating that
     sink. A brief part on `confidential_fields` carries all four.

7. **Cost** (owner default, 2026-09-29; may be reversed). Each drafter gets
   only item 3's selection — never `clan.facts` or `clan.findings` whole, and
   never the frozen data. Prompt caching is not used until a measured run
   shows what it saves.
8. **The extract.** For the brief engine, the research arrives as
   `clan.upstream_payload` (§1): the extract's `upstream` printer, fact rows
   and decision rows, which the engine adapter sends as `payload.upstream`
   (§10.14). The research's campaign fields and report reach no drafter
   (`docs/contracts/clan-extract.md` §11.5). The middleware's own drafters
   still get findings and pins only, as above.
9. **Facts outside the measure list** (*added 2026-10-19*,
   brief-fact-provenance). Research the context stage runs for a brief may
   find facts the measure list does not name. They are kept as document pins
   (§3 `facts_append`, `kept_in_document`, carrying the candidate's layer and
   sources) in the brief only, after `merge_rules.merge` against the pins it
   holds, so one identity holds one pin. They are listed first among the
   held facts the Brief agent sees, so the 400-fact cap never cuts them. They are never
   written to the layers; the measure is still proposed. On a brief whose
   embedded facts schema predates `kept_in_document` the fact stays a run-log
   note, and a claim resting on it is `to_confirm` with the fact id in
   `suggest`. The Research Tool keeps its gap notes as before.
10. **Rewrites keep what was worked out** (*added 2026-10-19*). Every
    rewrite (review revise, the jev check loop, `fix_parts`, the brief
    engine's) carries the part's prior claims, `research_upstream` and the
    draft's library, and asks the Brief agent to keep a worked-out conclusion unless the
    instruction says it is wrong. The rewrite passes through the cleaner like
    the draft. A conclusion a rewrite lost is counted in the run log
    (`derived_lost`), never restored by code.
11. **Judges never strip a conclusion** (*added 2026-10-19*). The Review agent grades a
    `derived` claim on its working and inputs, not on whether its number is
    literally in a fact, and code sets a recomputed derived claim to
    `supported` whatever the Review agent says. In jev mode the cleaner's `to_confirm`
    and `check: false` claims are added to `rv.claims` as code-derived
    `unsupported` verdicts, and `explain_flags` sees each claim with its
    working. In both modes **no claim verdict adds a part to the revise list
    or the check loop's todo** by itself, and a failed `tie_claims` call
    rewrites nothing.

When built, §10.12 gains, for a research-fed brief: no captured field's
decision cites an `f_` or `fi_`; a drafted decision citing a `proposed`
finding has certainty at most `medium` and the `attention` of item 4; no
decision is refused for citing a marked id (*changed 2026-11-29*: a marked id
may be cited like any other); every `fi_` cite resolves in
`clan.findings` and is not rejected.

### 10.14 Drafting through the brief engine (removed)

*Removed 2026-12-04* (owner decision D2). `draft_brief` is never drafted by an external brief engine: the
`NAPKIN_BRIEF_ENGINE_URL` and `NAPKIN_BRIEF_ENGINE_LOOPS37` settings, the adapter and the engine-checked job are gone.
The middleware's own planned job (§10.1-§10.13) is the only drafter. Earlier text that cites this section describes
the removed path.

---

### 10.15 `fix_parts`

*Added 2026-10-19* (owner: when the Review agent leaves a problem on a brief, the planner
asks the crew to fix it: the Strategy agent finds what it lacks, the Brief agent rewrites the parts
together, the Review agent checks them).

`{ verdict, guidance? }` — fix the problem a bad verdict names.

- `verdict` is the id of a bad verdict in `clan.decision_chain`, not
  superseded, that targets one or more of the eighteen keys of §10.4 not
  written since (a later `edit` or `resolve`, not a proposal). Any other id,
  a verdict every part of which is answered, a locked brief, or a verdict whose
  parts are all locked is `400 invalid_input`.
- **The problem** is the verdict's own words (its reasoning's `decided` and
  points), then those of every person's bad verdict still standing on the
  same parts. The job's parts are the verdict's open parts.
- Stages `context` — the Strategy agent: one plan call (`plan_fix`) with the brief as it
  stands, the parts, the problem and every fact and finding the brief holds,
  giving each part an instruction and the research the fix lacks; that
  research runs as `draft_brief`'s (§10.13): already-held needs skipped (jev),
  at most two runs, each pin and source in the change, its raw facts written
  to the layers as every research run's are — then `draft` — the Brief agent rewrites
  the parts together in one call (`fix_brief_parts`) from the problem, the
  instructions and the facts, never one a person excluded — then `judge` —
  `draft_brief`'s Judge on the parts only (the whole-brief review, or with
  jev the check loop), whose one rewrite reaches only those parts.
  `progress`: `{done, total: 3}`.
- It writes only the parts (an `edit`, action `draft`, each) and the review;
  a part a person wrote last is proposed (§10.5). `open_questions`, when not
  a part, only gains what the Review agent says only the client can answer. A part's later
  edit answers the verdict (Contract 4, the lock list). After a rewrite with
  jev, the Review agent's argument note is placed as a new bad verdict only while jev
  still reads the argument as broken.
- `result.summary`: how many parts were fixed, proposed, and the new facts.
- *Changed 2026-10-19* (brief-fact-provenance). The Brief agent's rewrite passes
  through `clean_parts` (§10.3), so each part's decision carries `claims`
  (§10.7). The client's words come from `data.capture.items`, the capture
  the document holds, so the client guard holds here as on the draft. The
  fix note no longer asks for an unsupported claim to be left out, nor bans
  a figure that is not literally in a cited fact: a worked-out figure is
  tied by the cleaner, and one nothing supports is kept as `to_confirm`.

### 10.16 The run log

*Added 2026-10-19* (brief-fact-provenance). The dogfood run log
(`server/napkin/runlog.py`, one JSON-lines file per job under
`NAPKIN_RUNLOG_DIR`) is not part of the change, but what it may hold is a
contract, because client material is confidential.

- **Bodies.** With `NAPKIN_RUNLOG_BODIES` unset, a model call is logged by
  its sizes only, a search by its ids and sizes, and every note this feature
  adds or changes holds only ids, kinds and counts. A decision line carries
  its agent, action, targets, certainty level, cite counts and claim kinds,
  and its `decided`, `why_certain`, `because` and `attention` text only when
  bodies are on. With `NAPKIN_RUNLOG_BODIES=1`, every model call's payload
  and reply and every search's queries, URLs and returned page text (title,
  `published_at` and text, capped per result) are logged too.
- **Where bodies are on.** On staging, always (owner, 2026-10-19: staging
  logs what the models and searches saw, so a brief can be traced claim by
  claim). Staging's roster holds only Napkin accounts, its run log is read
  only by them through `/api/dogfood/runlog`, and the dogfood purge empties
  it. Production never sets it. Terraform holds both
  (`infra/modules/services` variable `middleware_runlog_bodies`, `true` only
  in `infra/envs/staging`; `stack.tftest.hcl` asserts it). Locally, set it
  for test prompts only.
- **Stdout** (*added 2026-11-12*, job-observability). Every run-log event is
  also one stdout line, `runlog {json}`, with the job, task and org, whether
  or not `NAPKIN_RUNLOG_DIR` is set. It never carries a body key (payload,
  reply, results, queries, a decision's words, answers, question text,
  strategy, brand names), bodies on or off (`runlog.STDOUT_DROPS`).
- **`provenance`**, one note per clean (§10.3):

  ```yaml
  stage: draft | revise | check | fix
  parts:
    background:
      basis_said: client          # what the model labelled it
      basis: research             # what the claims derive
      claims: [{ n: 1, kind: derived, rests_on: [f_A, f_B], by: match, check: recomputed, suggest: [] }]
      dropped_cites: 0            # cites that did not resolve
      to_confirm: 0
      missed: 0                   # sentences the code net marked that tie_claims did not name
      derived_lost: 0             # worked-out claims a rewrite lost
  tie_call: ok | failed | skipped
  ```

  `rests_on` is `none` for a claim nothing supports. No claim text, value,
  quote or working is written with bodies off.
- **`unlisted_measures`** is `[{key, fact_id}]`: the measure research found
  outside the list, and the id of the fact (the document pin that keeps it,
  §10.13 item 9). Never its quote or URI with bodies off.
- A research unit's model calls name their job in the CloudWatch line, and
  the `napkin.model` line carries `cache_read` and `cache_write` tokens.

## 11. Client review — no middleware task

*Removed 2026-09-30* (owner: no extra model call). `find_client_parts`, the
task that asked a model which parts of a document a client's answer was
about, is gone: no handler, no registry entry, no built-in map entry, no
stand-in. The host finds the parts itself, deterministically, from the
client's words and the app's part names (Contract 4 §7.5.2a), and nothing in
client review calls the middleware. A request for `find_client_parts` is
`400 unknown_task`.

## 12. Deck Maker: `build_deck`

*Added 2026-11-04* (`features/deck-maker-server.clan`). One task, `build_deck@1`, runs one **segment** of a Deck Maker run through the
deck engine (`engine/deck/server.py`) and writes what the engine reports into the document. The Deck's `app/pipeline.yaml` declares
`request_kind: middleware`: the host settles a reply's change only for that kind (`ops/middleware.rs`, `REQUEST_KIND`).

- **Input.** `input` is empty: the job reads the document. The engine is sent `inputs.prompt` (`text`, `client`, `project`, `agency`),
  `inputs.kind` (`agency` or `investor`), `inputs.format` and `run.approvals`, which the person wrote, and the process-wide
  `NAPKIN_DECK_RENDER` (`0`: the last segment stops at the deck and writes no files, so no LibreOffice is needed).
- **A segment, not a run.** The job is `long` with one stage, `build`. It runs the engine up to the next gate, or on to the finished deck
  once the last gate is approved, then ends `done`. A gate is a finished segment with `run.state: gate`; nothing waits across it, so a
  restart of the middleware loses nothing. A gate goes on only when its approval is in `run.approvals` **and** the stage output it covers
  existed when the call arrived (the engine decides; an approval of an earlier run never skips a gate of a new one). The gates are
  `storyline` (after stage b), `territories` (after c) and `idea` (after d); Review is the screen after the last gate, not a gate.
  An investor deck has the storyline gate only.
- **The change.** Each poll that finds the engine's report changed carries one staged change. Its `data_patch` writes the run keys
  the engine owns (`run.state`, `run.stage`, `run.stages`, `run.gate`, `run.agent`, `run.checks`, `run.error`, `run.done`,
  `run.images`, `run.human` and `run.mode` (deck-gate-edits), `run.auto`, `run.documents` (package 61), never a cost; a key the run no longer has, such as the agent at a gate or the gate once approved, is set to `null`), and once the deck
  is built `deck`, `validation`, `evidence`, `report` and `exports` (file names and sizes: the files stay on the engine's disk). It never writes
  `run.approvals`, `run.decisions` or `run.gate_requests`: the person writes those beside it, so the **read-set** names `run.<key>`, never
  the whole `run`, and a decision the person made while the job ran does not make the host judge the job's base stale. Each change
  carries one `edit` decision by `build_deck@1.x/engine` with its reasoning; its `targets` are the paths it writes. The merged data
  validates against the app's `schema.json`. A repeated poll of a finished job returns the same change, and the host skips it (§5).
- **A dropped engine is asked again** (review A, 2026-12-06). A call that gets no answer, times out or gets a 5xx or 429 (the engine
  being deployed or restarted, a load balancer's 502) is asked again with growing waits (1, 2, 4, 8, 15, then 30 s): a start for up to
  2 minutes, a poll for up to 10. A refusal (another 4xx) is the engine's answer and is not asked again.
- **Already building is not a failure.** The engine's own `409 job_state` on the start (another tab's job, a job the middleware lost in a
  restart, a start whose answer was lost and asked again) attaches the job to the build under way: it reads that build to its end and
  writes it as its own. When that build ends because a person stopped it (`error.kind: stopped`), the job then starts its own build once.
- **Failure is shown as failure.** An engine that answers an error, does not answer in time, cannot be reached, or answers something that
  is not a run ends the job `failed` with its message (`job.error.type`: the engine's own type, its `error.kind` (`cost_cap`, `stopped`,
  `deadline`) when the engine's run failed, or `engine_timeout`, `engine_unreachable`, `engine_garbage`), and the run is written `failed`
  with the same message in `run.error` (the running row marked `failed`, the agent in its `error` state). `retryable` is `false` for a
  spending-limit stop (`cost_cap`: a person approves more spend first) and `true` otherwise. **A `failed` is never written while the
  engine's last answer was `building`**: then only the job fails (`job.error`), the run keeps the engine's own state, and the app builds
  again, which attaches to the build (above). Nothing is ever made up: no deck, no cost, no percentage. What the engine had already
  written stays in its cache, so the next call resumes there.
- **Errors at the call.** `400 invalid_input` when the prompt is empty and no readable document is attached; `503 engine_unavailable`
  when no engine is configured (`NAPKIN_DECK_ENGINE_URL` unset); `409 job_state` when a `build_deck` for this document is still running
  (one segment at a time), with `error.job_id`: the running job, which the app reads with `job_status` (a new tab or a reload attaches
  to it instead of showing Building with no job).
- **Cancel.** `cancel_job` (by `job_id`) or `cancel_deck` (by the document: `input {}`, for an app that lost the job id) ends the job
  `cancelled` at once and asks the engine to stop the segment (`POST /cancel/<doc>`). The engine stops it at its next safe point (its next
  paid model call is refused; it checks between steps), so the run still reads `building` (with the notice "Stopping: ...") until the call
  under way ends, then `failed` with `run.error.kind: stopped`, `retryable: true`, every finished stage kept. The cancelled job goes on
  reading the engine (up to 15 minutes) and writes that end, so the app keeps polling `job_status` until `run.state` leaves `building`.
  `cancel_deck` with no job running asks the engine directly and answers a finished short job: `result {summary, engine {state, mode,
  notices}}`, change `null` (summary "Nothing is building on this document." when the engine has no run of it). Building again picks
  up from the last finished step.
- **Cost.** The run's cost so far reaches the document as the engine reports it, `run.cost_usd` (deck-simple-page, Sai 2026-12-08: the
  Deck page shows it under the circle; this reverses the 19 Nov 2026 rule for the Deck, and `COST_TO_PAGE` in `server/napkin/deck/job.py`
  restores it). The report's `cost_usd`, `engine_usd_total` and `usd_basis` are still dropped here. The picture cards keep their prices: a yes to a spend names it. `trace.usage` reports
  zeros: the engine's model calls are its own, capped there (`NAPKIN_DECK_MAX_USD`), not metered by this middleware. Since review A
  (2026-12-06) the cap is the document's whole life: the engine keeps a spend total per document that only goes up
  (`<data>/<doc>/spend.json`; a prompt edit, a retry or a pick at a gate no longer resets it), scanned-page reads included. The person
  reads "This deck has reached its spending limit. Ask a person on your team who can approve more spend." (`run.error.kind: cost_cap`).
- **What the person left out, and what to write fresh** (deck-simple-page, 2026-12-08). `inputs.exclude_upstream` (upstream document ids,
  `research`, `<Territories id>#<route id>`) is applied before the body is built: an excluded document leaves `data.upstream` and its side
  copy (`brief_upstream`, `territories_upstream`, `production_upstream`, `brand_upstream`), `research` leaves `members`, a route leaves its
  Territories document (which is dropped when no route is left). The list is then sent as written in `inputs.exclude_upstream`, and
  `inputs.fresh_parts` (`story`, `idea`, `exec`, `plan`, `case`, each once, in that order) in `inputs.fresh_parts`; each only when not empty.
  Both are part of the engine's run key (`docs/contracts/deck-maker.md`).
- **`sync_deck`: the engine's real state, read back** (deck-simple-page, 2026-12-08). Jobs live in the middleware's memory, so after a
  restart `job_status` answers `404 unknown_job` while the engine kept the run (`<data>/<doc>/current.json`). `sync_deck@1` (`input {}`,
  `job: short`, declared in the Deck's pipeline; a document whose pipeline predates it resolves it from the built-in map) reads
  `GET /run/<doc>` once and answers a finished short job whose `change` is what a build's poll would write for that view (the same run
  keys, read-set and `edit` decision, by `sync_deck@1.x/engine`), or `null` when nothing moved. `result {summary, engine {state, mode,
  notices}}`; `engine.state` is `building`, `gate`, `done`, `failed` or `no_run`. It **never posts to the engine**: no segment starts and
  nothing is spent. With a `build_deck` job of the document still running in this middleware, the reply is that job's (`task: build_deck`),
  for the app to follow. The engine's `404 no_run` with the document saying `building` or `gate` writes the run `failed`, `retryable: true`,
  `error.kind: no_run`, with words that Build deck picks it up again; otherwise `no_run` writes nothing. An engine that does not answer
  within a few seconds is `502` with its type (`engine_unreachable`, `engine_timeout`): no state is made up. `503 engine_unavailable` with
  no engine configured. The app calls it on load when the document says building and it follows no job, on `unknown_job`, from Check on
  the build, every few seconds while the engine builds and no job is followed, and from its watchdog (no run change for 4 minutes).
- **The person's words and asks at the gates** (deck-beat-editor 2026-11-25, deck-gate-edits 2026-11-29). Beside `run.approvals` the body
  carries, each only when the document has it, as the app wrote it (the middleware never writes these keys):
  - `storyline_edit {base, beats: [{key, title, words}], proposition?, by, at}` from `run.storyline_edit`: the person's storyline at
    gate 1 and, optionally, their single-minded proposition line;
  - `territories_edit {base, territories: [{id, name, thought, why, own?}], by, at}` from `run.territories_edit`: gate 2's routes in the
    person's words, with any route of their own (`id t_own_<n>`, `own: true`);
  - `idea_edit {base, line, idea, by, at}` from `run.idea_edit`: gate 3's line and sentence;
  - `requests [{id, gate, kind: retry|own, by, at, note?, own?}]`: the entries of `run.gate_requests` that wait and carry an `id`
    (a retry with its note; the person's own idea at gate 3, `own {line, idea}`); an entry without an `id` is a record only and is not sent.

  The engine applies each edit when its gate is approved, before the next stage, with no model call; `base` is the sha256 of the stage file
  the edit was made against, and a stale one fails the segment (`409 territories_changed`, `idea_changed`); a stale storyline edit holds
  gate 1 again with a notice instead (UAT 2026-12-11 #27). It acts on
  each request once, at the gate the run holds; one for a gate the run has not reached waits, one for a gate it has passed is refused in
  words. A retry and an own idea need a live run: on a replay both are refused in words and change nothing. The engine reports
  `run.human {requests: {<id>: {gate, kind, status: done|refused, message}}}` and `run.mode` (`replay` | `live`), which this task writes.
- **Attached documents** (package 58, 2026-12-06; package 61, 2026-12-06). The engine is sent `documents`, a list of at most 20 in the
  person's order, each name once, each exactly one of: `{name, text}` (the words the page kept for a plain-text file,
  `inputs.documents[].text`, at most 120,000 characters; or the host's extracted words of an oversized file, then with `why`),
  `{name, data}` (the file's own bytes in base64 from `clan.attached_documents`, at most 10 MB decoded) or `{name, skipped}` (a file the host
  did not send, and why). `build_deck` forwards only names that are in `inputs.documents`; a file the host sent nothing for (an older host)
  is left out as before; a malformed entry is dropped. The engine refuses a malformed list with `400 bad_request` before any run. It writes
  each file under its own name (bytes keep their suffix) and opens it first with no model call (`engine/deck/inputs.py` `check_doc`): PDF,
  Word (.docx), PowerPoint (.pptx, slide by slide), Excel (.xlsx, sheet by sheet), email (.eml), pictures and plain text are read; a
  password-protected, damaged or old-format file (.doc, .ppt, .xls, Keynote, Pages, Numbers) gets no `--doc`. Each readable file is a
  source cited `doc:<key>#pN`. The engine reports **`run.documents`** `[{name, read, why?, note?, pages?}]`, one per document, which this
  task writes (a run key it owns): `read: false` carries `why`, and the Documents list shows "Could not read <name>: <why>"; a partial read
  carries `note`. Never a silent drop, never a read that did not happen. Attaching or changing a document starts a fresh run (it is part of
  the engine's inputs key).
- **Not yet.** `ask_change` (rewrite one slide's words; no handler, so a request for it is `400 unknown_task`; the app no longer writes
  `change_requests`, which nothing read: package 65 writes `review.edits` instead), the document's brief and
  research as inputs, the person's intake answers, acting on an `edit` decision without words, and a poll that survives a
  restart of the middleware (an in-memory job store, as everywhere here: the next `build_deck` resumes from the engine's cache).
- **Pictures (deck-image-gen).** With `NAPKIN_DECK_IMAGES=1` on the engine, the request may carry `marks` (always sent by `build_deck`: the
  document's Confidential parts, `[]` when none), `review` and `approver`, and `run.approvals.images {decision approve, by human:<id>, at,
  card, usd}` (a yes to ONE card by id). The engine answers with `run.images {state, cards {subjects?, pictures?, heroes?}, spent_usd,
  cap_usd}` (engine-owned, passed through); each card holds `id, rows, usd, spent_usd, cap_usd, left_usd, held_back, optional, unknown,
  over_cap, prompts {<slide>.<slot>: prompt}`. The app does no arithmetic and the middleware makes no picture: the engine plans, makes only
  for a yes naming an open card, and a yes for a card that is no longer open fails the segment with `stale_card`. The API key is the
  engine host's environment (`RUNWAYML_API_SECRET`) and never travels in a request.
- **Picture controls (deck-picture-controls, 2026-12-01).** `build_deck` sends `look.make_pictures` (a boolean, from the document's
  `look.make_pictures.on`; absent when never set, and the engine reads absent as on) beside `look.size`. On, the engine's last segment
  makes draft pictures for the slides short of one within the deck's picture cap ($2.00 by default) with no card; off, the cards above
  wait for a yes. The person's picture actions travel inside `review` as `review.pictures['<slide>.<slot>'] = {action, by, at, version?,
  words?, mode?, source?, key?}` (action: `try_again`, `change` {words, mode parts|redraw}, `final`, `pick` / `apply` / `keep_both` /
  `discard` / `delete` {version}, `replace` {source, key}, `remove`), one row per slot, which the app replaces whole with a merge patch
  (unused fields null). The engine applies each action once and writes what happened, the versions with thumbnails and the spend line to
  `pictures.json`, which `fetch_deck_file` serves. No new route.
- **Slide edits (editable Deck slides, packages 64 to 67, 2026-12-06).** The person's changes on built slides travel inside `review` as
  `review.edits`, an append-only log the app writes whole: `[{id, part, op, before?, after?, base_sha?, note?, undoes?, refs?, asked_by?,
  by, at}]`, op `words` | `rewrite` | `slide_again` | `undo`. `part` is the web deck's `data-part` id (`s04.title`, `s04.b2`,
  `s04.b2.i3`, counted from 0), `s04` for the whole slide and `s04.notes` for its speaker notes. An undo names its entry (`undoes`) and
  carries that entry's `before` as its `after`. `refs` on a words entry are the sources the person attached (Attach a source); a
  `rewrite` entry is `by: agent:deck` with the line's `refs` and `asked_by`. `base_sha` is one rule on both sides: the first 12 hex of
  the sha256 of the part's value as the page showed it, as canonical JSON (keys sorted, no spaces; `slide_edit.fingerprint`, a shared
  test vector in the engine's and the app's tests); empty for a whole-slide or notes entry. A stale entry is refused in words on
  `meta.needs_you`. The asks to write one line again are `review.rewrites` (`[{id, part, before, refs, slide, base_sha, note?, by,
  at}]`): the engine acts on each once with Claude (`engine/deck/slide_rewrite.py`) and adds the done ones to `review.edits` for that
  build (the page records them). Move to appendix is `review.appendix` (`[{id, slide, title, to: appendix|story, by, at}]`); a
  `slide_again` without its words, and its undo, are written by `engine/deck/slide_level.py`, not `slide_edit`. `build_deck` passes
  `review` whole and adds `review.vouched` (`{<part id>: {by, at}}`): the document's `intake.verified` entries that name a part (I
  vouch for it), which the engine's numbers checks read for that line. The document schema checks each entry's shape. The engine writes
  them into the run's review file, keys the out folder by a hash of the edits, the moves and the vouches (a change rebuilds from the
  cached stages, never a paid stage), and applies them before the layout plan (`engine/deck/slide_edit.py`). An entry it cannot apply
  is one line on `meta.needs_you`, never a failed segment. No new route.
- **Production pictures (deck-prod-picker).** `attach_production@1` (short, writes nothing) takes `input {name, data_b64}`: a Production
  `.clan` or export `.zip` the person attached, base64, at most 64 MB (`413 too_large` above; `400` for any other name or bad base64). It
  sends the bytes to the engine's `POST /production {doc, name, data_b64}`, which checks the file as its picker reads it and keeps it by
  its sha256; the result is `{summary, sha256, name, kind, rows, eligible}` and the app records `inputs.production`. `build_deck` then
  passes `inputs.production {sha256, fetch, look}` on every segment (absent when the document names no file); the engine adds
  `--production FILE`, and `--production-fetch` / `--production-look` only when the person turned them on. The payload gains
  `production` (the picker's view, never a location). Nothing is fetched by the middleware.
- **Deck files (deck-cloud).** `fetch_deck_file@1` (short, writes nothing) takes `input {name}`, `deck.html`, `deck.pptx` or `pictures.json` (Review's picture panel, deck-picture-controls), and answers `result {name, media_type, bytes, data_b64}` from the deck engine's `GET /file/<doc>/<name>`; any other name is a 400, a file not built yet a 404 `no_file`, no engine a 503. The PDF is not served: the app sends `deck.html` to the host's Chromium export.

## 13. Route steps and moves (Territories' tasks, removed)

*Added 2026-11-23* (`features/territories-handlers.clan`) for Territories (`ie.napkin.territories`). **Removed 2026-12-06**
(`features/territories-removal.clan`, the owner: "remove the territory tool, completely"): `run_territories@1` and `fetch_territories_file@1`
are no longer registered, so a request for either is `400 unknown_task` / `unknown_handler`; Territories documents are in the Trash. What
follows is the machinery Territories built that **Ideation (§13a) still runs** on its campaigns, which keep Territories' route shape
(`territories`, `greenlit`, `sends`); it is written here once and §13a points to it. The Territories-only steps (`run` with Pick and Explore,
`steer`, `undo`, the crew in the job status) went with the tool. The `frames*` picture steps moved to `run_ideation` (§13a, 2026-12-06,
`features/ideation-pictures.clan`).

It runs **inside the middleware**, like Brief and Research (owner, 2026-11-23): the handlers call `engine/territory` in this process. There
is no engine URL, no sidecar and no second container. The document is the only state (a run's stage, gates and answers live in `data.run`),
so a step that dies resumes from the document.

- **Model steps on a route** (long, one stage `run`; a job thread calls `engine/territory/runner.py`): `more` (`territory_id`, `steer?`, `n?`,
  `by`), `push` (`territory_id`, `instruction?`, `by`), `rerank_routes` (`by`; one blind-judge call).
- **Quick moves** (no model; answered in the request: the first reply is already `done` with its change, or `failed` with the refusal in words):
  `greenlight_route` / `remove_route` (`territory_id`, `by`), `answer_ask` (`ask_id`, `answer`, `note?`, `by`), `record_review` (`by`), `approve`
  (`gate`, `note?`, `by`), `send_routes` (`to` one of `deck-maker`, `production-tool`, `territory_ids`, `not_chosen`, `by`). The rules are
  `engine/territory/gates.py`'s; an open gate is refreshed after a move so `run.gate.blocked_by` and `asks` match the document.
- **Pictures a step made** (2026-11-26, owner: the host stores the bytes). A step's change may carry pictures as
  `assets_put: [{name, sha256, data_b64}]`, `name` = `frames/<sha256>.<png|jpg|webp>`. The host checks each name against its bytes (at most 64,
  25 MB each; anything else refuses the change whole) and keeps it at `human/assets/<name>`: a link to the workspace's file store when it has one,
  embedded otherwise; one it already holds is not added again. The reply's `change` says `assets_saved`. The page draws a frame at
  `/assets/frames/<sha256>.png`; a spin-off carries the link. A page that knows a picture only by its hash (Production's route nodes) reads it from
  napkin-web's `GET /api/t/{tenant}/blobs/{sha256}` (pictures only, the caller's workspace only). (`run_ideation`'s `frames` step writes these,
  §13a; the engine is `engine/territory/frames.py`.)
- **Pictures that arrive.** A document with pictures (an `assets` map, its own or its frozen source's at `upstream.<id>.assets`) has every one put on the
  workspace store (`NAPKIN_TERRITORY_BLOBS`, else the territory data root; `blobs/<aa>/<sha256>`) by `territory.pictures.rehome` before a step reads
  it, and `require_all` refuses a partial arrival in words (`job.error.type: refused`, "19 of 23 pictures arrived ..."). The bytes come from a
  reader the source's feature registers (`delivery.register_asset_reader`, the signed assets pass); with none, a picture not already on the store is
  named missing. The quick step `place_pictures` (`territory_id?`, and `slot_id` + `sha256` to name one) puts arrived pictures into slots by link:
  `pictures.fill` (once each, never one hash in two slots or on two routes) or `pictures.attach`; a refusal is words. A greenlit Final with no stated
  rights holds the gate (`picture_rights`, gates.blockers).
- **A person's choices about a world, and the write race.** `set_lead` (`territory_id`, `line` or null), `star_line` (`territory_id`, `line`, `on`) and
  `keep_feel` (`territory_id`, `dial_set` of `tone`, `energy`, `register`, `brand` as whole numbers 0 to 100 (the schema's dial), or null) are small moves, not a patch of
  the whole `territories` array (RFC 7396 replaces arrays, so an engine write and a choice at the same moment lost one of the two). With no step of the
  document running a move applies to the current document and the reply carries its change. While a step runs (a `push`, a `more`) the move is checked
  against the document now (a refusal is a failed job in words) and **held inside that step**: it is applied to the document the step returns, under the
  step's own lock, in the same change, so both survive; a cancelled step writes the held moves as a change of their own. Any other step on a document
  that has one running is still `409`. `push` takes `instruction` as the World view's four names (`braver`, `safer`, `more ownable`, `more proof`) or
  the person's own words.
- **The Pictures view's choices.** `set_final` (`territory_id`, `picture_id` (the slot id; `slot_id` or `sha256` also name it), `on` true/false) and `set_rights` (`territory_id?`, `picture_id` or `sha256`, `rights` one of
  `generated`, `own`, `licensed`, `unknown`) are small moves of the same kind (`territory.pictures.set_final` / `set_rights`; a held-inside-a-running-step,
  same lock). The open gate is refreshed: a Final with no stated rights holds the greenlight (`picture_rights`) until the rights move.
- **What goes to the runner.** The document (`data`), the carried `facts`, `findings` and `sources` as the request holds them, the Confidential
  marks (`build_deck.marks_of`: the same reading as the deck, always a list), a per-document store (`NAPKIN_TERRITORY_DATA/<doc id>/`: the resume
  cache, so a retry never repays a finished call) and the job's cancel Event. The model is the engine's `LiveLLM` over `engine/brief_llm.py`
  (the Anthropic API, the local model backend, or Bedrock with the task role under `NAPKIN_MODEL_API=bedrock`); the runner's cap is
  `NAPKIN_TERRITORY_MAX_USD` (default 3.00).
- **The change.** One staged change per step: the merge patch from the document the job read to the document the runner returned (arrays whole,
  a key that went `null`). A model step never writes `run.approvals`, `run.decisions` or `run.gate_requests` (the person's): the read-set names
  `run.<key>`, never the whole `run`. `approve`, `answer_ask`, `record_review` and a send that went write the person's own move, as the person asked.
  The runner's ledger entries (`ask`, one `spend` per paid call, `outcome`) become `edit` decisions by `run_ideation@1.x/ledger` whose `action` is
  the entry's kind and whose rationale says the figures in words: **the only place a price is written**, never the document (`contract.lint` holds
  that). An entry already in the chain is not sent again.
- **Failure is shown as failure.** A run the engine could not finish is a change that writes `run.state: failed` and `run.error` (words,
  `retryable`) and a job that is `done`. A move the engine refuses (a route not greenlit, a review by nobody named) is a job
  `failed` with `error {type: refused, message}` (the engine's words) and no change. A runner that is busy with another run of the document is a
  job `failed` with `error.type: job_state`.
- **Errors at the call.** `400 invalid_input` for an unknown `step` or a missing id; `503 engine_unavailable` when the engine package is not in the
  middleware; `409 job_state` when a step on this document is still running (one step at a time per document).
- **Cancel.** `cancel_job` stops the job at once: no further model call is made, what was already paid for is in the store (the next run reads it,
  never pays twice), and nothing the job computed is written.
- **`send_routes` and a destination that is not built.** `sends[].status` is `sent` only when a destination was registered
  (`napkin/territories/delivery.py register_destination`) and returned; otherwise the send is written `not_built`, the run stays at its
  gate and the words say "<Destination> is not built yet, so nothing was sent. The choice is saved."
- **The file delivery path** (`fetch_ideation_file@1`, short, writes nothing): `input.name` names a file a feature registered with
  `delivery.register_file(name, media_type, make)` (the board, the one-pagers, the JSON: `napkin/territories/exports.py`); the reply's `result` is
  `{name, media_type, bytes, data_b64}`. `503 not_built` with words when nothing is registered, `400 unknown_file` for a name nobody registered,
  `502 file_failed` (words, never a trace) when it could not be made, `413` over 24 MB.
- **Not yet.** A poll that survives a restart of the middleware (an in-memory job store, as everywhere here: the next step resumes from the
  document and the store).

### 13a. Ideation: `run_ideation`, `fetch_ideation_file`

*Added 2026-12-04* (`features/ideation-board.clan`). The contract is `docs/contracts/ideation.md` (§4 who writes what, §5 the steps, §6 the job
status); this section says only how the middleware carries it. Ideation runs in this process
(`server/napkin/handlers/run_ideation.py`, `server/napkin/ideation/`) on §13's machinery: the same per-document store, spend, lock and cancel,
and the same envelope, errors and `409 job_state` (one step of a document at a time).

- **One task, many steps.** `run_ideation@1` takes `input.step` (required). Board steps (long), each calling `engine/territory/board.py`:
  `insights` (the engine's insights stage, no Pick gate; then the starters once, when the board has none), `seed_ideas`, `push_idea` (`card`,
  `kind`, `instruction?`), `combine_ideas` (`cards[]`, `instruction?`), `suggest_sources`, `find_themes`, `file_ideas`, `redesign_theme` (`theme`),
  `build_campaigns` (`by`: the press is the `campaigns` approval, recorded in `run.approvals` as any approval is; one campaign per theme with cards,
  replacing the route an earlier build made for that theme; then develop, then the Greenlight gate). `more`, `push`, `rerank_routes` and the quick
  moves (`greenlight_route`, `remove_route`, `answer_ask`, `record_review`, `approve`, `send_routes`, `set_lead`, `star_line`, `keep_feel`,
  `set_final`, `set_rights`, `pin_quote`, `lookup`, `place_pictures`) are §13's, on the members Ideation keeps. A board's gates are `campaigns` and
  `greenlight` (`engine/territory/gates.py`, board mode).
- **Make pictures** (*added 2026-12-06*, `features/ideation-pictures.clan`; the steps Territories had, now on `run_ideation`), for a greenlit, live,
  developed campaign, through `engine/territory/frames.py`; off unless `NAPKIN_TERRITORY_IMAGES=1`. `frames` (`ids?`, `by`, `retry_flagged?`,
  `retry_unknown?`, `retry_refused?`): without `card_id` it asks, answered at once with the cost card in `result.info.card` (no call; the price is
  only in the ledger's history); with `card_id` and `ok: true` it is a long job that plans (one Claude call), makes the frames (Runway, under the
  spend caps), checks each with the guard and places the clean ones; `ok: false` is "Not made.". `frames_approve` / `frames_leave` (`keys[]`, `by`: a
  named person) place or leave out a held frame. `frames_material` (`origin`, `by`) records what the document's material is, once, before any frame
  (until then `frames` fails with `job.error.need: material`). `frames_status` reads the held and refused frames (`result.info.frames`); with pictures
  off it is `done` with `pictures: off`, never a failure. A refusal is the engine's, in words; `job.error.need` is `material` or `retry_refused` where
  a person's answer unblocks it. The frames made ride back as `assets_put` (§13).
- **Decisions.** One `edit` decision per card, theme, campaign, developed route or insight, by `run_ideation@1.x/<agent key>` (`core`, `feel`,
  `opposite`, `adjacent`, `outside`, `review`; `insights` for an insight, `engine` for the run's own state and the Territories machinery), with the
  engine record's `action`, `targets` (`<doc>#board.ideas.<id>`, a leaf, a theme, `territories[<id>]`), `cites` and reasoning. No decision covers a
  step as a whole. A patch path no decision names makes the job fail (`internal`, words) with nothing written. The ledger is §13's.
- **Held paths and proposals.** Before `suggest_sources`, `find_themes`, `file_ideas` and `redesign_theme`, the job reads the board's held leaf paths
  from `clan.decision_chain` with `server/napkin/held.py` (§10.5's rule on dotted paths: a target names its path, a parent of it, or something under
  it; with no targets, `fields_changed` and the `action` as §10.5 says; a leaf a person's write only surrounded and left empty is not held). A held
  path is never patched: the change carries an `edit` decision with `action: propose`, `targets: [<doc>#<path>]` and `proposed_value`, and
  `result.proposals` lists `{path, value, decision, agent}`.
- **Leaf paths in the change.** The patch writes `board.ideas.<id>` whole for a new card and leaf paths for a change, and the read-set names the
  same paths, so a card a person types while a step runs is neither lost nor contested.
- **Job status** adds `job.agent` (the key at work, null when finished), `job.reading` (≤ 60 characters: the card, "the 6 insights", the theme)
  and, while several agents work at once, `job.agents: [{key, state}]`; `progress` counts the five agents for `seed_ideas`.
- **`fetch_ideation_file@1`** is §13's file delivery path on an Ideation document (the registered files, the errors).
- **Not yet.** A person's `patchData` records only the top-level key it wrote (`fields_changed: [board]`); until the frame's bridge sends the leaf
  path as `targets`, a person's write holds every filled board path, and an agent proposes where it would otherwise write.

## 14. Brand Clan: `brand_identify`, `brand_build`

*Added 2026-11-23* (`features/brand-clan.clan`, lane B; the Brand Clan itself is `docs/contracts/brand-clan.md`, section 7 is what these write against). Two tasks, both per agency
(the scope's tenant), both on the document the file was added to (`clan` names that Brief or Research document; it is never written). **Confidential**
(owner, 2026-11-13): the bible goes to the model and nowhere else. No purpose here (`brand_identify`, `brand_build_piece`, `brand_build_pictures`) is ever logged with a request or
reply body, whatever `NAPKIN_RUNLOG_BODIES` says; no error message carries what the file said; nothing reaches the shared layers, RAG or evals.

- **The file** (both tasks) is `input.file {name, pages?, text?, data_b64?}`, or, for a file already stored in the document, **exactly one `input.attachments[]` entry `{name: <stored name>, label: <the person's name for it>}`**,
  which the host fills as it does for every task (`ops/read.rs`: `text`, a PDF as `document {media_type, data}` up to 32 MB, a Word or PowerPoint file's `images`). A zip goes as `data_b64`. The file's name in the
  Brand Clan is `label`, never the stored name.
- **`brand_identify@1`** (short, writes nothing). `input {file | attachments, client {id, name}, brand_clans [{document_id, path, name, default}]}`. The host's
  text and page count are used as sent; with only the bytes the middleware reads the file itself (PDF, Word, PowerPoint, zip, picture, text). Step 1 is free rules over the file name and text
  (`brand/signals.py`: name words, "logo clear space", "colour palette", "typography", "tone of voice", hex or Pantone codes, more than 8 pages, a zip's logo or font files): `no` stops there, **no
  model call, no question**. Otherwise step 2 is **one** Claude Haiku call (purpose `brand_identify`, Bedrock id from `model_routes.ALIASES["haiku-4.5"]`, built-in route, a routes file overrides it;
  at most 6,000 characters of text, 200 tokens out; about a cent), counted in `trace.usage` like every model call. Result: `{ask, reason, pages, signals {score, verdict, found}, model_called,
  brand_bible, brand_name, confidence, matches_client, question}`. `ask` is true when the model says yes with confidence of at least 0.5. `question` is mock a1:
  `{mode new|choose, options, update {document_id, name}|null, pages, over_cap, page_cap: 120}`; with no Brand Clan `options` is `[build, not_bible]`, otherwise `[update, new, not_bible]`
  with `update` the Brand Clan whose name is in the file's name (a non-default one is preselected, still asked), else the default. A detection that fails or times out is **not an error**:
  `ask: false, reason: detection_failed`; the file chip keeps its "Build a Brand Clan from this" action. `brand_name` is matched to `client.name` (`matches_client`), never typed by the person.
- **`brand_build@1`** (long). `input {file | attachments, client {id}, workspace (the `{tenant}` of the host's routes; the shell reads it from `/api/session`), mode new|update, name? (new, default "Original"), brand_clan {document_id, path, name, current?} (update; `current` is the Brand Clan's published bible, sent by the shell so the build copies its words wherever the book says the same, *added 2026-12-13*), confirmed_over_cap?}`.
  `400` for bad input, `409 over_cap` for a file over
  **120 pages** until `confirmed_over_cap: true` (the middleware never reads more than 400), `409 job_state` while another `brand_build` runs on the document. The job reads the file in runs of 15 pages, each
  sent as its own PDF so the model sees logos and colour chips as pictures (`brand_build_piece`, Sonnet 5.5), then the pictures the file holds (embedded JPEGs and 8-bit images of a PDF, a zip's picture
  files) in batches of 12, each classified logo, example or other (`brand_build_pictures`). The merge (`brand/merge.py`) invents nothing: an invalid hex, an unknown role or a picture the model never
  saw is dropped; every item gets a stable id; a section the file did not give is omitted from the candidate and listed in `candidate.gaps`. **Nothing is written unless the build has content**
  (`422 no_content`, the file untouched). *Changed 2026-12-13 (features/brand-build-host-save.clan):* the job **writes nothing**; it needs no host address or credential. Its result carries the write plan
  `write {mode new|update, client, name, path? (update), candidate, source, from {kind build|upload, file}, files [{name, media, data_b64, path}]}`, each file named `human/assets/<sha10>-<name>` (sha10: first 10 hex digits of the SHA-256 of the bytes) and the candidate already pointing at those names.
  The host carries the plan out once, as `process:brand_build`, when the finished reply comes back through it (brand-clan.md section 7): **new** `create` then `asset.put` each file; **update** `asset.put` each file, then `proposal.set` (a new version waiting for a person: nothing changes until they take it).
  An unreadable file `422 unreadable_file`, `415 unsupported_file`. Result: `{summary, mode, name, pending, counts, gaps (areas), actor, write}`; the host replaces `write` with `{document_id, path, pending}` before the page sees it, or turns the reply into a failed job (`host_write_failed`). `change` is always null. `cancel_job`
  stops the spend, and a cancelled job has no plan.
- **Vector logos.** A logo a PDF draws as paths is rendered with pypdfium2 (`==5.14.0`, licence reviewed in `licences/policy.toml`): on the cover pages and each page whose text speaks of a logo, the regions the drawing occupies (not a page-sized background, not a page of more than 300 paths) are rendered at 2x, cropped to the region, and join the embedded pictures for the model to classify.
- **Not yet.** CMYK, masked and JPX embedded pictures; a file over 64 MB (the middleware's request cap).
- **The shell's side** (`app/src/shell/brand/`). An app that stored a file in its document says so to the shell with `window.parent.postMessage({type: 'clan:file-added', name: <stored name>, label: <the person's name>}, '*')`
  (Brief Maker after `upload-asset`; Research after `uploadAsset`, when a research starts with files, since 2026-12-13). The shell hears only its own frame, and only in Brief Maker and Research. Production opens outside the shell (`/production/d/<id>`), so a file added there is not asked about. When a build ends done, the shell posts `clan:brand-changed` to the page, which reads the client's Brand Clans again at once. It calls `brand_identify` with that one
  attachment through the document's `/api-proxy` (each `brand_identify` and `brand_build` is a charged call; `job_status` is not), asks the one question when `ask` is true, and starts `brand_build` on the answer. A job
  in flight is kept in the tab's session storage and picked up again after a reload. Detection that fails leaves a small "Build a Brand Clan from this" action and asks nothing.
