# Multi-user sync: findings

Branch `feat/multi-user-sync`, from develop at `b4019cbb4`. The analysis was read-only. A free local baseline run on 2026-12-07 checked the predictions; its results are in §5a.
Feature record: `features/multi-user-sync.clan` (status `exploring`).

**The standard.** The owner (Sai) set the yardstick. When two people edit the same field at the same time, the conflict must show. Clicking it must show **both written versions, each labelled with who wrote it**, and let the person **pick which one to keep**. Every prediction below is measured against that, not against a generic standard.

**Wiring labels used in the tables:**
- **wired**: the tool uses the existing conflict foundation for person-against-person edits.
- **partly wired**: the foundation covers one kind of writer (e.g. agent against person) but not people against each other.
- **not wired**: none of the foundation is used.
- **planned (P1)**: in the owner's first wave (Brief and Production).
- **planned (P2)**: in a later wave.
- **deferred**: Ideation, decided after P1 is proven.

Nothing is "gated off": no conflict, lock or presence feature sits behind a flag today.

## 0. Who shares what (read this first)

- **In accounts mode the tenant is the agency.** Everyone in an agency shares one workspace directory. It is keyed `TenantId::of_agency` (`crates/napkin-web/src/tenant.rs:6-12, 50-61`).
  - So two strategists at WK edit the *same* documents.
  - Anonymous mode (`NAPKIN_AUTH=none`) gives every browser its own tenant (`tenant.rs:13-15`). Multi-user tests must therefore run with roster sign-in.
- **One server-side `Session` per (agency, document) is shared by every tab and every person** (`crates/napkin-web/src/state.rs:36-44, 92-122`; `api.rs:127-129`).
  - Writes through it are serialised by a mutex (`crates/napkin-host/src/session.rs:212-262`).
  - Each write is a merge onto the session's current snapshot.
- **The store's version check.** `TenantStore::apply` compares the change's base with the version on disk, under a per-path lock, and refuses a stale base with 409 "saved from somewhere else" (`crates/napkin-web/src/store.rs:48-50, 279-286, 385-427`).
  - Writes are temp file, fsync, rename (`store.rs:337-357`).
  - The lock is **in-process only**.
- **There is one web task.** `web_count` defaults to 1 because "app-frame tokens live in memory" (`infra/modules/services/variables.tf:152-156`; `main.tf:683`). The ALB is sticky per *browser* for 12 h (`main.tf:415-419`).
  - Inference: ECS rolling-deploy defaults (100/200) briefly run **two** tasks on the same EFS data dir (`main.tf:291-332, 517-533`; no `deployment_maximum_percent` set at `main.tf:679-707`).
- **Per-process state in napkin-web:**
  - sandbox tokens (`tokens.rs:30-40`)
  - the SSE event bus (`events.rs:30-57`)
  - the agent meter (`meter.rs:5-11`)
  - session cache (`state.rs:28-44`)
  - store locks (`store.rs:48-50`)
  - the client-registry `WRITE` mutex (`crates/napkin-host/src/clients.rs:132`)
- **The middleware is one uvicorn process with in-memory jobs** (`server/napkin/app.py:434`; `server/napkin/jobs.py:32, 173-188`). `middleware_count` is 1 in staging and UAT (`infra/envs/staging/variables.tf:112-116`).

- **App frames cannot open a network connection of their own.** The frame CSP is `connect-src 'none'`, inline scripts only, no workers (`crates/napkin-host/src/frame.rs:196`; `app/scripts/canvas-engine.mjs:3-4`). So any presence or lock traffic for Brief, Research, Deck or Ideation has to go through the shell: the shell holds the SSE stream (`app/src/host/http.ts:273-276`) and passes writes over `clan://`. A frame cannot hold a socket.

## 1. The existing sync foundation (what Sai referred to)

These pieces exist. None of them yet does what the owner describes for **two people** editing the same field.

**F0. The OS contract already specifies the sync model, but the code does not implement it.**
- `docs/contracts/os-layer.md:52-65` (§2, N3) says:
  - a write carries `patch-data {patch, base_version}`;
  - a stale base is a distinct conflict error, "never retried, merged or overwritten";
  - every open view gets `{doc, version, change}` over SSE and re-renders;
  - "one editor at a time: a lease with heartbeat, presence and a visible handoff; a force-take is a recorded decision".
- `os-layer.md:217-224` says that under the `ask` merge policy "the old value stays and nothing is picked … the losing value is superseded, never deleted". `§6` (`:705-717`) lists which writes need the lease.
- What the code does instead:
  - The bridge sends no `base_version` (`structuredEditBridge.js:91-108`).
  - The frame is never re-rendered on SSE (§3.1).
  - `Ctx` has no lease. `lease: Option<LeaseId>` appears only in the contract (`os-layer.md:88`); `grep lease crates/napkin-host/src/ctx.rs` finds nothing.
  - No lease code exists in napkin-host or napkin-web.
- The owner's chosen design (per-element locks, a picker, agents that wait) is a finer-grained version of this contract. It is **not a new direction**.

| # | Piece | Where | What it does | Meets owner standard? |
|---|---|---|---|---|
| F1 | **Agent-vs-person stale-write contest** | `crates/napkin-host/src/ops/middleware.rs:243-260` (stale base, read-set), `:807-845` (`contest_decision`); contract `docs/contracts/middleware-api.md:521-547` | A job reads the doc at start and returns `base_version` and `read` (e.g. `server/napkin/brief/job.py:102`, `pipeline/research.py:925-926`, `deck/job.py:288-299`). On return the host judges each field: an untouched field applies; a field changed meanwhile is **not overwritten**. The host appends an open `contest` decision with `values: [{value: current, from: "document"}, {value: job's, from: <handler>}]`. Open contests block lock (`crates/napkin-host/src/ops/decisions.rs:1189-1220`). | **Partly.** Both values are kept. The person's side is labelled `"document"`, not the person's name (`middleware.rs:838-841`). I found **no pick route for a field contest**: `/resolve` only finds `selection.contested` entries (`ops/review.rs:717-735, 779-790`). A field contest clears only when some later `resolve`-kind decision targets the same address (`decisions.rs:1203`). Unknown which UI writes that; see open question Q3. |
| F2 | **Value contests + pick UI (Research sources)** | data `selection.contested[]`; `POST /resolve` in `crates/napkin-host/src/routes.rs:416-445` and `ops/review.rs:769-900`; UI `app/templates/shared/clan-fields.html:1056-1059` ("A *or* B"), `app/src/shell/decisions/DecisionBlock.tsx:42, 89` ("The sources disagree. Which is right?") | Shows both values side by side. The person picks one; `chosen`, `reason` and `decided_by` are written, and a `resolve` decision is credited to the person (`review.rs:780, 860-890`). The values stay in the entry. | **The closest thing to the owner's UI**, but for *source* values: each value is labelled by its fact and sources, not by a person. People's edits never create these entries. |
| F3 | **Branch merge conflicts with authors** | `crates/clan-sdk/src/merge.rs:31-68` (`MergeConflict {key, winner, losers[]}`, each `ConflictValue {value, agent}`); listed as a lock blocker, `decisions.rs:671, 1240-1270`; `clan patch-data` settles them (`crates/clan-cli/src/main.rs:2071-2077`) | `clan fork` and `clan merge` keep every branch's value **with the author (`agent`)**. | **Matches the data shape the owner wants** (all versions, by whom). It only runs for `clan fork`/`clan merge` branches. The web has `/fork` (`routes.rs:385`) but no merge route, and live web edits never fork. |
| F4 | **Deck edit log** | `app/templates/deck-maker/index.html:5418-5463` (put, append_keys), `:7681-7701` (commitPartEdit, base_sha), `app/tests/deckEditIntegrity.test.ts:5-9` | Slide-line edits are append-only entries in `review.edits` with `by`, `before`, `after` and `base_sha`. The host appends (`crates/napkin-host/src/ops/edit.rs:334, 388-396`). An edit made against changed words is "Not applied: ... your words are kept in its History". | **Partly.** No version is lost and each carries its author. But the page only notices another person's write after a refresh. There is no side-by-side pick: the losing edit sits in History and must be re-typed. |
| F5 | **Production field versions + live text CRDT** | `production-tool/contracts/collab.md:15-24, 109-134`; `production-tool/clan-store/src/bus/*`; Yjs + Tiptap Collaboration binding `production-tool/web/src/script/extensions.ts:19, 32-33`; two-client harness `production-tool/web/src/script/twoclient.test.ts:1-40` | Each entity leaf carries `field_v`. A set with an older `base_version` is a conflict and "the writer sees the winning value". Typed text is a Yjs fragment, so characters merge and `last_writer` is recorded (`collab.md:76-78`). | **Built for live-sync, but there is no network.** The bus runs inside one browser only. Nothing carries Y updates or patches between people (no provider; the only `applyUpdate` calls are local). Per the contract, the losing writer "sees the winning value", which is not the owner's "pick either". |
| F6 | **Production whole-save conflict** | `crates/napkin-web/src/save.rs:7-12, 49-55, 87-112`; `production-tool/web/src/projects/serverCopy.ts:148-258`; `production-tool/web/src/ui/SaveConflict.tsx:34-45` | `PUT …/save` with `If-Match`; a second writer gets 409. The box offers "Keep theirs as a copy" or "Save this as a new version". | **No.** It works per project, not per field. It says "another browser or tab", with no name. It does not show the two versions. "Save as new version" replaces the other person's whole project; theirs survives only in the snapshot ring (`save.rs:126-134`). |
| F7 | **Agency editor optimistic rev** | `app/src/shell/people/agencies/editor.ts:67-92, 155` | Sends `rev`; a 409 reloads and says "Changed elsewhere". | Reference pattern only. It shows no versions and offers no pick. |

**Owner decision (2026-12-07).** Brief and the other clan-template tools use **F2's picker** ("two values for the same thing, which is true?") as the base for conflicts between people. Each value is labelled with who wrote it, and the person picks one. The merge-conflict shape (F3) is not used. The changes this needs are in `03-fix-options.md` §1.

### 1a. Live cursors and presence: NOT BUILT

No live cursor or presence code exists. The owner confirmed this after searching:
- all 448 remote branches;
- the full history, by filename and by symbol;
- `Napkin-Studio/napkin-os-removed`;
- four copied prototype repos;
- every local worktree.

The only traces:
- the 2026-10-13 production-tool-overhaul plan (`cca37bee2`: a Yjs doc holding scene, script text and presence; Excalidraw `collaborators`);
- the `Presence` placeholder deleted in `fc7e0b39f`.

My own `git grep` over every local ref agrees: it was never built.

**What does exist in Production (checked against the code):**
- **The canvas scene is a Y.Doc.**
  - Its layout is one `Y.Map` per element, split per field: `xy`, `wh`, `s:<style>`, `p:<prop>`. "Two people editing different fields of one element both keep their edit … last writer wins per field" (`production-tool/canvas-engine/src/y/layout.ts:1-27`).
  - The main thread holds a copy (`production-tool/web/src/canvas/adapter/own/engine.ts:108`; `web/src/store/client.ts:288-292`).
  - The store Worker holds the replica. It applies each update with origin `'main'`, appends it to the live log, and compacts every `COMPACT_AT` updates (`web/src/store/server.ts:1-10, 207-213`).
  - On open it rebuilds from the live log, else from the `.clan` checkpoint (`server.ts:174-204`).
  - The checkpoint `human/assets/canvas.ybin.zst` is written only at the 5-minute mirror, accept, handoff and export (`server.ts:6-10, 157, 216-226`).
  - The Worker is "the only .clan writer in this browser" (`server.ts:1-3`).
  - The Excalidraw engine was removed; the own engine is the only one (`production-tool/contracts/README.md:142`).
- **Script text is a separate Y.Doc,** `LocalTextBus` (`production-tool/clan-store/src/bus/text.ts:1-9, 54`):
  - one fragment per shot, scene, beat or review;
  - each change marks its fragment's last writer from the transaction origin;
  - `checkpoint()` writes the flat fields through PatchBus;
  - one attributed decision per person per fragment per 60 s.
  - It runs in memory and is rebuilt from the `.clan` prose.
- **Entity fields are not Y:** they use `PatchBus` with `field_v` (`production-tool/contracts/collab.md:109-134`).
- **Crew attribution:** a crew job lands as one decision with the crew member as agent (`production-tool/clan-store/src/attribution.ts:1-8`).
- **Two-client convergence is proven only in memory** (`production-tool/web/src/script/twoclient.test.ts:1-40`).

So Yjs merging exists within one browser. Missing:
1. a cross-browser transport and relay;
2. an awareness (presence) channel;
3. one `.clan` writer when two browsers are open — today each browser saves the whole file with `If-Match` and the second gets 409;
4. attribution across the wire. A Yjs binary update carries no origin, so the relay must stamp the sender.

What the relay would have to carry is listed in `03-fix-options.md` §2.

**Ideation is not on the canvas engine's scene or Yjs.**
- It inlines only a geometry slice of the engine as `NapkinCanvasEngine`: link routing and where a dropped card lands (`app/scripts/canvas-engine.mjs:1-16`; `app/templates/ideation/index.html:1155-1157, 1324-1330`).
- It has its own pan, zoom and drag, keeps the board in clan data (`board.ideas.*`), and has no Y.Doc.
- Live sync is a non-goal in `features/ideation-board.clan`.
- **Status: deferred** by the owner, after Brief and Production. Its route (thin sync on today's template, or porting onto the engine) is decided later.

## 2. Summary table

Storage key:
- **sess+EFS** = one shared server session over a `.clan` file in the agency's directory, on EFS in AWS.
- **LWW** = last writer wins, silently.

| Tool / surface | Storage | Write style | Versioning / locking | Push / presence | Foundation today | Plan (owner 2026-12-07) | Same-field prediction today (owner standard) | Severity |
|---|---|---|---|---|---|---|---|---|
| Brief Maker fields | sess+EFS `.clan` data | merge-patch per field (`patchData`), on Done/blur | none from client; host merges on newest | SSE reaches shell only; frame never reloads | partly wired (F1: jobs only) | planned (P1): picker + per-field lock + agent waits | **BREAK**: silent LWW, loser's page keeps own text | High |
| Brief locks / dismissed / list fields | same | **whole-array** replace | none | none | not wired | planned (P1): append or keyed, or one leaf contested whole | **BREAK**: lost entries | High |
| Brief unsent-draft restore | browser localStorage | restored into the next edit | none | none | not wired | planned (P1): restored words go to the picker if the server moved | predicted BREAK, **not reproduced** in the baseline (F2: 0/6 restored, 0/6 overwrites). Offline words are not in localStorage either (F3: 0/6) | Low |
| Research confirms / answers / report picks | same | merge-patch per key | none | none | partly wired (F1 jobs; F2 source values) | planned (P2): same picker as Brief | **BREAK** for person vs person; **partly safe** for job vs person (contest, but labelled "document") | High |
| Research source contests | same `selection.contested` | `/resolve` | first resolve wins, second 409 | none | wired for source values (F2) | unchanged; the base for the people picker | **SAFE-ish**: second picker gets 409 "already resolved"; values not by person | Low |
| Deck slide-line edits | same `review.edits` | **append** with base_sha | client sha check (local only) | none | partly wired (F4) | planned (P2): stale edit offered in the picker | **PARTLY**: both kept in History, no side-by-side pick, remote edit unseen until refresh | Med |
| Deck gate approvals / gate_requests / inputs.documents | same | **whole-array / whole-object** | none | none | not wired | planned (P2): append or keyed | **BREAK**: lost approvals; approver logged as 'You' | High |
| Deck Build | engine cache on EFS, job in memory | job change with read-set | 409 `job_state` (one build per doc), storyline sha 409 | job poll | partly wired (F1) | planned (P1 rule): agent waits on a locked field, lands as a second version | **SAFE** for double-start; contest on fields changed mid-build | Med |
| Ideation cards (leaf paths) | same | merge-patch leaf `board.ideas.<id>.*` | none | none | not wired | deferred | **BREAK**: LWW on same card; different cards safe | Med |
| Ideation undo / dismissed / rests_on | same | whole-array | none | none | not wired | deferred | **BREAK**: lost entries | Med |
| Clients (add / rename / archive) | client-registry `.clan` | server read-modify-write | process mutex + version check, 409 "try again" | landing poll 5 s | not wired | planned (P2) | **SAFE** from corruption; same-client rename LWW, no conflict shown | Low |
| People / agencies (admin) | `_people/people.json` | whole-file tmp+rename | in-process lock; agencies carry `rev` | none | F7 detection only | not planned | **SAFE** single admin; people edits LWW | Low |
| Brand Clan drafts | brand-clan docs | whole `candidate` PUT | `expect_version` = *published* version | none | not wired | planned (P2) | **BREAK**: LWW on the whole draft | Med |
| Production project | browser IndexedDB, then whole `.clan` save | whole-file PUT, `If-Match` | 409 + choose | job-settled event only | not wired across browsers (F5 local only, F6 whole-file) | planned (P1): relay + presence + per-element locks | **BREAK**: no field merge; "save as new version" replaces the other's work; no names | High |
| Production jobs (paid) | relay FileStore / Dynamo | client ULID, conditional create | `_ver` checks, inbox hard-link once | poll + settle | n/a | planned (P1 rule): result waits on a locked element | **SAFE**: idempotent | Low |
| Production image edits / drafts | browser IndexedDB only | local | n/a | n/a | not wired | planned (P1) if shared state; else stays per person | **NOT SHARED** at all | Med |
| Offline / PWA | IndexedDB read-only copies | never written back | n/a | n/a | n/a | n/a | **SAFE**: no offline edits exist; an edit made offline just fails | Low |
| Shell SSE events | in-process broadcast per agency | n/a | n/a | yes, agency-wide | n/a | planned (P1): carries locks and presence for template tools | events reach other people but only refresh the Decisions panel | Med |
| Agent quota (meter) | in-process per agency | counter | n/a | n/a | n/a | separate fix | one person can exhaust the agency's cap (400 per server start) | Med |
| `clan` CLI patches (shared stores) | `.clan` file on disk | read, modify, `std::fs::write` | **none**, not atomic | n/a | F3 on fork/merge only | separate fix (atomic write + lock) | **BREAK**: parallel patches lose whole keys; a reader can see a torn file | High (for agent workflows) |
| Desktop (Tauri) FsStore | local file | `std::fs::write` | base unchecked ("W2-A4" TODO) | none | not wired | not planned | single user; two app windows = LWW | Low |
| Browser wasm host | memory | n/a | n/a | n/a | n/a | n/a | single tab by design | n/a |

## 3. Evidence per surface

### 3.1 The write path every app shares (Brief, Research, Deck, Ideation)

- **What the bridge sends.** `patchData` posts `{patch, agent, action, rationale, pinned, append_keys?}` to `clan://…/patch-data` with **no version** (`app/src/shell/bridge/structuredEditBridge.js:88-108`).
  - On success it merges the patch into the page's own copy and fires `clan:dataupdated`. It never re-reads the server (`:109-117`).
  - Any error is generic; there is no 409/412 handling (`app/src/host/http.ts:112-123, 198-209`).
- **What the host does.** It merge-patches onto the *shared session snapshot* (`crates/napkin-host/src/ops/edit.rs:373-480`; `ops/mod.rs:81-95` `json_merge`):
  - Arrays are replaced unless named in `append_keys` (`edit.rs:388-396`).
  - A no-op write is skipped (`edit.rs:397-414`).
  - The decision records `actor` and `fields_changed` (`edit.rs:81-106`). There is no value field and no snapshot ring for app documents (that ring is Production only, `save.rs:126-134`).
  - **Correction from the baseline (B1):** Brief UI edits put the words into the decision's *rationale* ("Changed from ORIGINAL to <text>"), so the losing words do survive in the chain, with the actor. Nobody would look there, though. API patches send an empty rationale, so those losers are kept nowhere (A1).
- **Consequences:**
  - Different fields: both survive on the server.
  - The same field: the second write silently replaces the first. Both people get `ok: true`, and each sees their own value until they reload.
- **Live update.**
  - Every write publishes `DataChanged` to the agency's SSE stream (`crates/napkin-web/src/sandbox.rs:150-152`; `events.rs:52-57`). The shell only re-reads `/decisions` on it (`app/src/shell/decisions/useDecisions.ts:50-58`).
  - The open frame's data is never refreshed by a remote write. `refreshApp` runs only after the shell's own writes (`app/src/shell/appExport.ts:79-81`; `AppHost.tsx:264-267`).
  - The open document is excluded from the 5 s library freshness poll (`app/src/shell/docFreshness.ts:14-20`).

### 3.2 Brief Maker (`app/templates/brief-maker/index.html`)

- **Field save.** `patchData(f.key, value, …)` runs on Done, ⌘↵ or click-out (`:4206, 4228-4233`). The only stale check is against the local copy (`oldText===newText`, `:4187`). The locked path uses `/edit` (`:4196-4201`) and swaps in `res.clan.data` whole (`:1804-1814`).
- **Unsent words.** The code keeps them in `localStorage napkin.brief.draft:<doc>:<key>` and restores them on the next edit with no server comparison (`:4130-4132, 4155-4172`). The baseline could **not** reproduce a restore or a stale overwrite in the tested flow (F2, 0/6). An offline Done kept the words only in the editor, not in localStorage (F3, 0/6), so closing the tab loses them.
- **Whole-array writes:**
  - `locked_fields` (`:4437-4442`)
  - `dismissed_proposals` (`:2659-2661`)
  - list fields, sent as a whole array (`:4136-4142`)
- **Runs.** `draft_brief` / `regenerate_field` / `fix_parts` go through api-proxy (`:3487-3509, 4271, 4385`). They send no state: the middleware reads the document. A second start is 409 `job_state` and attaches to the running job (`:3021-3051`; `server/napkin/app.py:138-145`).
- **Write-back.** Brief jobs return `base_version` + `read` (`server/napkin/brief/job.py:91-106`), so F1 applies.

### 3.3 Research (`app/templates/campaign-research/index.html`)

- **Writes:**
  - confirm: `patchData('campaign.'+k, …)`, with `by:'human:'+id` inside the value (`:3146-3150`)
  - `humanWrite` merges onto a local snapshot (`:3528-3534`)
  - intake messages keyed by id, which is append-safe (`:4239-4249`)
- **Review routes.** `/verdict` (`:3157-3166`). `/verify`, `/resolve`, `/correct`, `/acknowledge` and `/approve` come through clan-fields (`app/templates/shared/clan-fields.html:2447-2485`).
- **Who is named.** The reviewer name can fall back to a name typed on the device (`localStorage clan.research.reviewer`, `:3033-3034`).
- **Jobs.** Research jobs send read-sets (`server/napkin/pipeline/research.py:925-926`, `ask.py:436`, `extract.py:462`).
- **One composition at a time.** It is per document, in memory (`app.py:241-243`).

### 3.4 Deck Maker (`app/templates/deck-maker/index.html`)

- **`put()`** calls `patchData(obj, {append_keys: review.edits|rewrites|appendix})` (`:5428-5454`). The code itself says "The page's copy has no revision to compare" (`:5418-5419`).
- **Line edits.** `commitPartEdit` checks the part's sha against the sha seen when the editor opened (`:7687-7691`). That check only sees writes the page already holds.
- **Gate approval:**
  - It writes the whole `run.approvals` and `run.decisions` arrays (`:1324-1329, 9551`).
  - The approver is the literal `'You'` (`:9549`).
  - Edits fall back to `'human:you'` (`:7466`).
- **Other whole writes:** `inputs.documents` (`:9728`), `run.gate_requests` (`:6388, 6510, 6717, 9274, 9597`).
- **Build.** One per document (409 `job_state`, `app.py:269-272`); the page follows the running build (`:5612-5626`).
  - Engine cache: `<doc>/<inputs_key>`, keyed by prompt plus upstream and attachment hashes (`engine/deck/server.py:311-339, 877`).
  - Storyline edits are sha-checked with 409 `storyline_changed` (`server.py:1413-1415`).
- **Booth** is per-person UI state in localStorage `napkin.booth.v1:<person>:<tool>` (`app/src/shell/booth.ts:15-44`). It is not shared, and is not a concurrency risk.

### 3.5 Ideation (`app/templates/ideation/index.html`)

- **Leaf writes.** `board.ideas.<id>.text|theme|state|kind|who` carry `targets` (`:2486-2495, 2560-2623`), so two different cards are safe.
- **Whole-array writes:** `board.undo` (`:2480`), `board.dismissed` (`:2666`), `rests_on`/`suggested` (`:2644-2645`).
- **During a step.** A person's move made during a running step is deferred into it (`server/napkin/app.py:283-295`). The step lock is non-blocking and answers "busy" (`server/napkin/ideation/steps.py:58-61`).
- **Engine files.** The territory store writes atomically but uses a fixed tmp name and a process lock (`engine/territory/runner.py:89-94, 153-159`).

### 3.6 Clients, people, agencies, brand clans

- **Client registry.**
  - Process-wide `WRITE` mutex, a fresh read, then the version re-checked before apply. A lost race is 409 "the client list changed while you were saving; try again" (`crates/napkin-host/src/clients.rs:132, 168-219, 316-420`).
  - Duplicate names are refused inside the process (`:330-339`).
  - Two renames of the same client: last wins, no conflict shown.
- **People store.**
  - Read fresh, change, then tmp+rename under an in-process lock (`crates/napkin-web/src/people.rs:787-812, 1408-1413`). Other tasks notice within `RECHECK` = 2 s (`:82, 762-781`).
  - There is no cross-task check, but only one admin exists (`:47-53`).
- **Brand Clan draft.** `PUT …/draft` sends the whole `candidate` plus `expect_version`, which is the published version (`app/src/host/brandClans.ts:38`; `controller.ts:101-106`). Unknown whether the server checks a draft revision.

### 3.7 Production tool

- **State lives in the browser.** IndexedDB per project, one store Worker as writer (`production-tool/web/src/projects/storage.ts:3-8`; `web/src/store/server.ts:1-10`).
- **Saving.** A whole-file save every 60 s, 10 s after a job, 1.5 s after a Final, and on close (`web/src/projects/session.ts:33-53, 138-246`).
- **A newer server copy is only noticed** when the project is opened or a save is refused (`web/src/projects/shell.ts:343-382`).
- **Image edits** are browser-only (`stages/ImageEditor.tsx:115-120, 531-545`).
- **Paid jobs are well guarded:**
  - client ULIDs and conditional create (`production-tool/relay/service.py:1047-1050, 1147-1153`; `store.py:345-349`);
  - same id from another person gives 409 (`service.py:1320-1322`);
  - per-person in-flight limit of 2 (`service.py:1108`);
  - agency monthly cap, default none (`contracts/spend-policy.json`), plus a global cap;
  - the inbox lands exactly once through a hard link (`crates/napkin-web/src/production.rs:664-738`).

### 3.8 Middleware, engines, mocks

- **Jobs** live in memory with ids `rid("job_",20)` and are scoped by `(scope, doc)` (`server/napkin/jobs.py:32, 173-197`). Unfinished jobs are lost on restart (`app.py:100-111`).
- **Identity.** It is a single service token, `NAPKIN_TOKEN` (`app.py:377-381`), and the scope is fixed per deployment (`server/napkin/config.py:124-125, 190-197`). Staging sets it to `org/sandbox` for every agency (`infra/envs/staging/main.tf:303-305`).
- **Caps:**
  - model and research semaphores, 8 per process (`app.py:97-98`);
  - deck runs, 3 (`engine/deck/server.py:44, 854`);
  - deck $2 per run (`server.py:41, 266`);
  - territory per document: $3 Claude / $2 pictures (`engine/territory/spend.py:33-38`).
  - There is **no per-person or per-agency cap** on Brief or Research spend.
- **engine/agent-server** runs one draft at a time globally (`engine/agent-server/server.py:62, 252`).
- **mock-agent** reuses the last draft's findings across documents (`mock-agent/server.py:197-201, 487-519`). That is a mock-only cross-request leak. Keep it out of the tests' assertions.

### 3.9 The CLAN CLI and shared agent stores

- **`clan patch-data`** opens the file, merges, and runs `std::fs::write(&file, …)` (`crates/clan-cli/src/main.rs:2055-2100`). There is no lock and no temp+rename. Every other CLI write is the same (`main.rs:952-2239`).
- **Two parallel patches** to `project_plan.clan` or `napkin-studio.clan` both read the same old archive, so the later write drops the earlier one's keys **even when the keys differ**. A reader mid-write can see a truncated ZIP.
- `safe_patch.sh`, mentioned in the brief, is **not in this repo** (searched both napkin folders, depth 7). See Q4.
- **Desktop.** `FsStore::apply` is "deliberately unchecked for now" and uses plain `fs::write` (`crates/napkin-host/src/store.rs:210-222`).

## 4. Data-loss and security angles that need several users

- **Inside an agency, everyone sees every client.** There is no per-client permission: the tenant is the agency (`tenant.rs:6-12`). A client record's `owner` is "informational, never a permission" (`crates/napkin-host/src/clients.rs:58-59`). Per-client confidentiality between teams of one agency is **not enforced**. Owner question Q5.
- **Cross-agency isolation is strong** at the store:
  - opaque ids, per-tenant roots, path checks (`crates/napkin-web/src/store.rs:293-317`);
  - another tenant's document is 404 (`save.rs:79-82`);
  - job ids are bound to their document (`api.rs:768-777`).
- **The middleware scope is shared.** It is fixed per deployment, `org/sandbox`, so every agency's brand-layer and confidential facts land in one layer DB scope (`infra/envs/staging/main.tf:303-305`; `server/napkin/layers/pg.py:199-203, 347-356`).
  - `scripts/check-confidential-policy.py` governs *which sinks* may take Confidential parts (`:1-20`). It does not cover per-agency scoping of the layer DB.
  - Cross-agency fact reuse within `NAPKIN_REUSE_DAYS`=30 (`server/napkin/config.py:56`) is **unknown and must be tested** before a second real agency.
- **Engine caches are keyed by doc id with no tenant:** deck (`engine/deck/server.py:877`), territory (`engine/territory/runner.py:64-94`).
  - Doc ids are per-tenant slugs (`doc-<slug>`). Inference: two agencies with the same slug would share an engine cache directory. Unknown how slugs are minted (likely uuid-prefixed: `Library::new_document(app_id, id_short)` at `crates/napkin-host/src/store.rs:134-136`). A test settles it.
- **Audit trail.**
  - Every patch records `actor` = the signed-in person, whatever the app claims (`crates/napkin-host/src/ops/edit.rs:94-106`). Who changed which field is known.
  - *What* they changed it from is not.
  - The Deck approver shows as 'You', and the Research reviewer can be a typed name (3.3, 3.4).
- **One agency's agent quota is shared by everyone in it.** It is held in process and resets on restart (`crates/napkin-web/src/meter.rs:5-11`; `NAPKIN_AGENT_CAP` 400 in AWS, `infra/modules/services/main.tf:484`; 40 by default, `crates/napkin-web/src/main.rs:248-250`).

## 5. Top risks, ranked (severity × likelihood in a real agency)

1. **Silent last-writer-wins on the same field in Brief, Research and Ideation, with no conflict shown.**
   - Code reason: no version is sent (`structuredEditBridge.js:91-108`); the host merges onto the newest snapshot (`edit.rs:373-480`); the overwritten value is not stored (`edit.rs:81-106`). Remote writes never refresh the open page (`useDecisions.ts:50-58` is the only listener).
   - Likely as soon as two people open one brief. **Fails the owner standard fully.**
2. **Whole-array fields lose entries:** `locked_fields`, `dismissed_proposals`, Deck `run.approvals`/`run.decisions`/`gate_requests`/`inputs.documents`, Ideation `board.dismissed`/`board.undo`.
   - Code reason: arrays replace in merge-patch (`edit.rs:388-396`; deck `:1329` says so).
   - A lost gate approval or a lost lock is a process failure, not just a typo.
3. **Production: "Save this as a new version" replaces a colleague's whole project, and the conflict names nobody.**
   - `serverCopy.ts:250-258`; `SaveConflict.tsx:37-43`.
   - Likely whenever a producer and a creative open the same film.
4. **Stale page plus a later write. A person keeps working on an old copy:**
   - Deck's sha check cannot see remote writes (`deck-maker/index.html:7687-7691`).
   - Brief's localStorage draft restore *could* resurrect old text (`brief-maker/index.html:4155-4172`), but the baseline did not reproduce it (F2, 0/6).
   - The other person's page stays stale until reload (C1, 6/6).
   - The agent/person contest labels the person's side `"document"`, and I found no pick route for it (`middleware.rs:838-841`; `review.rs:717-735`).
5. **Shared agent stores written by parallel agents** (project clans, feature records) with `clan patch-data`: non-atomic and unlocked (`crates/clan-cli/src/main.rs:2100`).
   - High likelihood given how this team runs parallel agents. It can drop whole keys or corrupt the ZIP.
6. **Agency-scale cost and capacity:**
   - no per-person or per-agency spend cap on Brief/Research;
   - 8 model slots per process (`app.py:97-98`);
   - a quota shared by the agency and reset on restart (`meter.rs`).
   - 20 people starting runs together queue behind 8 slots, and one heavy user can exhaust the agency's 400 calls.
7. **Shared middleware scope across agencies** (`staging/main.tf:303-305`): a confidentiality risk once two real agencies use staging. The likelihood is low today (sandbox), the severity high.
8. **Deploy overlap / second web task:**
   - the in-process store lock (`store.rs:48-50`), SSE bus, tokens and client `WRITE` mutex do not span tasks on the shared EFS;
   - the version check has a race window between read and rename across processes.
   - Low likelihood (one task), but it bites during every rolling deploy.

What is already good:
- cross-agency store isolation;
- paid Production jobs: idempotent, capped per person, inbox exactly once;
- one job per document, with attach-to-running;
- field-level agent contests;
- Deck's append-only edit log;
- atomic napkin-web writes;
- the client registry's version re-check.

## 5a. Baseline results (2026-12-07)

The free baseline was run by a Sonnet agent on the local stack with invented data and no paid calls.
- Results: `/Users/saieeshwar/Projects/Work/work/napkin/multi-user-sync-baseline-2026-12-07/` (`summary.md`, `results.md`, `evidence/<ID>/`).
- Repeats: browser cases 6, API races 30–50, G and H mostly 20. Latencies are from a debug build on a busy laptop.

**Counts per phase:**

| Phase | BROKEN | PARTLY | PASS | NOT TESTABLE | NOT RUN |
|---|---|---|---|---|---|
| A (11) | 5 | 0 | 5 | 0 | 1 |
| B (8) | 3 | 2 | 0 | 1 | 2 |
| C (5) | 3 | 0 | 1 | 0 | 1 |
| D (4) | 0 | 0 | 3 | 1 | 0 |
| E (6) | 4 | 0 | 2 | 0 | 0 |
| F (6) | 1 | 0 | 2 | 0 | 3 |
| G (6) | 0 | 1 | 2 | 3 | 0 |
| H (6) | 3 | 0 | 2 | 0 | 1 |
| R0 + HO-B (9) | 3 | 0 | 6 | 0 | 0 |

**Confirmed breaks, with frequency:**
- **Same field, silent last-writer-wins.**
  - API: 50/50 repeats at 2, 8 and 20 writers, with exactly one survivor each time (A1).
  - Brief UI: 6/6 with 2 users (B1); 6/6 with 3 users, 12 of 18 lost (B8).
  - Under sustained load, 97–99% of shared-field writes were lost: E1 172/176, E2 189/193, E3 145/146. Owned fields lost 0.
  - p50 patch latency grows with writers: 595 ms (8 users), 1700 ms (20), 4080 ms (20 on one field).
- **Whole-array fields lose items when people touch different items:**
  - `locked_fields` 50/50 (A3), and 6/6 in the UI, where one run ended with no lock at all (C4);
  - `board.dismissed` 30/30 (C3b);
  - Deck `run.decisions` 30/30 (C2b). `run.approvals` kept both.
- **Client rename:** 30/30 through the API and 20/20 in the UI with no conflict shown. Afterwards, 19/20 pages showed different names (A5, B5).
- **Job against person:** a contest was opened 20/20 and the person's value kept. But it is labelled `document` and `research_lens@1.0`, and nothing lets a person pick (G1).
- **Contest edge cases,** 20/20 each:
  - three writers gives two values (H3);
  - a late write is silently accepted and the contest's document value goes stale (H4);
  - a third person's edit leaves the contest open and stale (H5).
- **`clan patch-data` in parallel:** keys lost in 20/20 repeats (121 of 160). 1.6% of concurrent reads failed (A7, A8).
- **Identity and ownership:**
  - any wk user edits any document (HO-B1);
  - any roster name signs in with an empty password, the admin included (HO-B7);
  - edit mode is shared across people (HO-B8);
  - an unknown manifest key is dropped on rewrite (HO-B4).
- **One agent cap per agency:** after one person used it up, a colleague got 429 (E5).

**Predictions that were wrong:**
- **F2:** old unsent words were not restored (0/6), and nothing overwrote the newer save (0/6). The resurrection prediction did not hold in this flow.
- **HO-B5:** the *installed* clan 1.2.1 accepts decision kind `handoff` with no warning, while the *repo-built* clan rejects it (exit 2, content). The handoff design's choice of the existing `lease` kind is right for both.

**Unpredicted findings:**
- **UI edits keep the loser's words in the chain rationale** ("Changed from X to Y", with the actor). API patches leave the rationale empty (B1, A1). This helps the picker (`03-fix-options.md` §1).
- **The other person's page stays stale** until reload, 6/6 (C1). The server lost nothing.
- **An offline edit is not in localStorage** (F3, 0/6). The page says "not saved" and keeps the words only in the editor, so closing the tab loses them.
- **A refused second Build or Draft press still costs quota.** Both presses were charged, though only one job ran (D3).
- **A page cannot save after a server restart.** The sandbox token lives in memory, so the old token gets 403 `sandbox_token`; a fresh token works and the data is kept (F6, single run). Feature `stale-token-and-menus` is meant to recover from this: its shell retry did not show in this API-level test, so check it in the UI.

**Not run or not testable yet:**
- The Production cases (A6, C5, F5, plus the new HO-B9) need `run-production-local`.
- Deck replay cases (D2, G4).
- Ideation board seeding (B3, C3a, G5).
- G3: no free `draft_brief` stand-in.
- UI cases B4, B6, F1, F4, H1.

The order to run them in is at the top of `02-test-plan.md`. A6, C5, F5, HO-B9 and F1 ran in round 2, below.

### Baseline round 2 (2026-12-08)

The Production cases and F1, on the local mock stack (`run-production-local` copy, and `stack-mu.mjs` for F1), invented data, no paid call.
- Results: `/Users/saieeshwar/Projects/Work/work/napkin/multi-user-sync-baseline-2026-12-07/round2/` (`summary.md`, `results.md`, `evidence/<ID>/`; scripts `hob9.mjs`, `a6.mjs`, `c5f5.mjs`, F1 on `harness/b-brief.mjs`).

- **HO-B9: Production's save keeps `shared/handoff.yaml` only when the entry existed before the tab opened.**
  - Entry first, then the browser opens, edits and saves: kept byte for byte, manifest still lists it (role `handoff`, hash ok), **18/18** (solo, a second tab, a second user's tab, Ctrl+S and the 60 s autosave). The browser store does not drop unknown entries.
  - Tab open first, entry written server-side afterwards (the real handoff case): the next save is refused 409, and "Save this as a new version" stores the tab's older bytes, so the entry is **lost 9/9**. `save.rs` stores the bytes it is sent whole. The `save.rs` re-apply in `04-handoff-design.md` §3 is required, for that stale-tab path.
  - Side effect: every handoff write bumps the version, so every open Production tab, the assignee's own included, gets the "saved somewhere else" box on its next save (9/9).
- **A6: PASS 20/20.** Four users save with the same `If-Match`: exactly one 200, three 409 naming the winner's version, the winner's bytes stored, the winner snapshotted.
- **C5: BROKEN 8/8, and worse than predicted.** After "Save this as a new version" the first user's card is gone from the newest version. Her version survives as a snapshot only when it was the document's first save (4/4); when a snapshot under 10 minutes old existed (4/4), the replaced version is **on the server nowhere** (the snapshot gap rule, `snapshots.rs` `MIN_GAP_MS`, makes the loss permanent). The chosen save was not snapshotted either, and the box names nobody (8/8).
- **F5: detection works 6/6** (the second tab gets the 409 box, the server is unchanged; the repo spec S1-10 passes), but it fails the owner bar: no names, no both-versions view, no pick.
- **F1: BROKEN 6/6.** One person, two tabs, one Brief field: one of their own two edits is silently lost, with no conflict (tab 1 won 4, tab 2 won 2).

What the build does about them: the person-handoff package rebases a Production save over handoff-only writes and carries the entry in (HO-B9 stale-tab path), snapshots the replaced version with reason `replaced` before a save over someone else's version and names who saved in the 409 (C5, F5's names); the Brief picker package holds a second version of a field for a person to pick (F1). They are verified when the AFTER cases run.

## 6. Questions: answered and open

**Answered by the owner (2026-12-07):**
- **Q1 (where are the cursors?):** not built anywhere; see §1a.
- **Q2 (which conflict shape?):** extend Research's picker (F2), not the merge-conflict shape (F3).
- **Q3 (how is a field contest resolved?):** through the same picker, generalised to field contests. See `03-fix-options.md` §1.

**Still open:**
- **Q4** Where does `safe_patch.sh` live, so its locking can be tested beside raw `clan patch-data`?
- **Q5** Should teams inside one agency be kept apart per client, or is agency-wide visibility intended? This decides who may see a lock holder's name and cursor (`03-fix-options.md` §3, confidentiality).
- **Q6** May the executing agent run the two paid opt-in cases (cap $3)?
- **Q7** Lock timings. Proposed defaults, to confirm:
  - heartbeat 10 s;
  - a lock is stale after 30 s with no heartbeat;
  - takeover offered after 2 min idle, or at once if the holder's tab is gone;
  - an agent waits at most 10 min, then lands its version in the picker anyway.
- **Q8** Should a person's own concurrent typing in Production script text keep merging characters (Yjs, no picker)? Or should text fields also lock so the picker rule holds everywhere? The proposal: lock single-value fields; keep Yjs merging for free text inside a locked element.
