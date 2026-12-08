# Multi-user sync: fix options (revised for the owner's decisions, 2026-12-07)

This is a design input, not a build. Findings: `01-findings.md`.

## The owner's target

- **A same-field conflict shows.** Clicking it shows both versions, each labelled with who wrote it, and the person picks which one to keep.
- **Locks are per element or field** (a node, a card, a text field), never the whole board.
  - A blocked person sees who holds the lock. They can ask the holder to release it, or take it over after a timeout.
  - The previous holder's unsaved text goes into the picker. It is never lost.
- **Agent runs wait.** Brief draft, Deck Build and Production jobs that need a locked or in-edit resource wait. Their result then lands as a second version in the picker, labelled with the agent's name. An agent never overwrites a person's text.
- **Rollout order:** Brief and Production first. Ideation later; its route is decided after the first two are proven.

The OS contract already asks for most of this: base versions on writes, SSE fan-out with re-render, "one editor at a time: a lease with heartbeat, presence and visible handoff; a force-take is a recorded decision", and "losing value superseded, never deleted" (`docs/contracts/os-layer.md:52-65, 217-224`). The owner's design narrows the lease from the whole document to **one element or field**. Building it also brings the code up to the contract.

## Baseline

**Baseline = (1) a conflict picker for people (Research shape), (2) per-element locks with takeover, (3) the agent-waits rule, (4) a relay and presence for Production. Ideation is deferred.**

### 1. The Brief picker: the smallest change that gives "both versions, by whom, pick one"

The four gaps, and which ones the smallest version needs:

| Gap (where) | Needed for the minimum? | The change |
|---|---|---|
| The bridge sends no version (`app/src/shell/bridge/structuredEditBridge.js:91-108`) | **Yes.** Without it the host cannot tell a stale write from a fresh one. | `patchData` sends `read: {<path>: <value the page showed when editing began>}`. This is the same read-set shape jobs already send (`docs/contracts/middleware-api.md:521-543`). It is no new concept. Brief already keeps the opening value (`brief-maker/index.html:4187`). |
| The host overwrites (`crates/napkin-host/src/ops/edit.rs:373-480`) | **Yes** | In `patch_data`, when `read` is given, run the job path's per-leaf judgement (`crates/napkin-host/src/ops/middleware.rs:253-262` `split_patch`). An unchanged leaf applies as today. A changed leaf is **not written**: the host opens a contest and answers `{applied: false, contested: [path]}`. |
| The person's side is labelled `document` (`middleware.rs:838-841`) | **Yes** | Each value in the contest carries `by` (`human:<id>` or the agent's handler), a display name, `at`, and the version.<br>The current side's `by` is the actor of the last decision whose `fields_changed` covers the leaf. The chain already records it (`edit.rs:81-106`).<br>The incoming side's `by` is `ctx.actor`, which the host stamps and the app cannot forge. |
| `/resolve` only takes `selection.contested` (`crates/napkin-host/src/ops/review.rs:717-735`) | **Yes** | **Smallest version:** write the person-vs-person contest into the **same `selection.contested[]` list**, as an entry with `kind: field`, `key: <path>`, and `values: [{value, by, name, at, id}]`. Then the existing `/resolve`, the "A or B" card (`app/templates/shared/clan-fields.html:1056-1059`), the Decisions panel (`app/src/shell/decisions/DecisionBlock.tsx:42`) and the lock blocker (`crates/napkin-host/src/ops/decisions.rs:1095-1125`) all see it.<br>`/resolve` needs a branch for `kind: field`. That branch writes the chosen value to `<path>` instead of pinning a fact (`review.rs:812-850`).<br>The F1 agent contests in the chain move to the same list, so there is one picker for people and agents. |
| `edit.rs` does not store the overwritten value | **No,** once the above is in. | A collision now stops the overwrite, so both values live in the contest entry.<br>**Is the loser kept?** Yes. `resolve` marks the entry `resolved` with `chosen`, `reason` and `decided_by`, and leaves the other value in `values` (`review.rs:860-870`). That is the contract's "superseded, never deleted".<br>Writes made *without* `read` (old pages, scripts) still overwrite silently.<br>**Baseline evidence (B1):** Brief UI edits already put "Changed from X to Y" in the decision rationale, with the actor. That is free text. The fix should record a structured `before` on every person's patch decision: about 1 extra day, and it also covers API writes, which today leave the rationale empty (A1). The picker can then rebuild "who wrote what" from the chain, even for writes made before the read-set existed. |

**Also needed so the page shows the picker:**
1. **Required, not optional:** the baseline showed the other person's page stale 6/6 (C1). The page re-reads data on SSE `clan-data-changed` for its own document. The shell fetches `/entry/data` and posts it into the frame (`app/src/shell/decisions/useDecisions.ts:50-58` is the only listener today).
2. The field shows a "two versions" badge that opens the card.
3. **The whole-array person fields become `append_keys` or keyed maps.** The baseline lost items 30/30 to 50/50:
   - `locked_fields` 50/50, plus 6/6 in the UI, where one run ended with no lock (A3, C4);
   - `board.dismissed` 30/30 (C3b);
   - Deck `run.decisions` 30/30 (C2b).

   **Order:** `locked_fields` and `dismissed_proposals` go in the Brief picker build. Deck `run.decisions` moves forward as a small standalone fix (1–2 days, `deck-maker/index.html:1324-1329`), because a lost gate approval breaks the Deck flow even with one person in two tabs. Ideation's arrays wait.
4. **Keep unsent words across a closed tab.** The baseline found offline words are not in localStorage (F3, 0/6). The picker's offline cases (P4, L5) need the page to keep unsent text in localStorage until the save lands, so it can be offered in the picker later. Half a day.

**Size:** host 4–6 days (read-set on patch-data, contest entry, `/resolve` branch, structured `before`, tests), bridge and shell 2–3 days, Brief template and clan-fields 3–4 days, unsent-words persistence 0.5. **About 2–3 weeks.** Run cost is near zero: one value comparison per write.

**Why it matters, from the baseline:** under sustained use, 97–99% of writes to a shared field were silently lost (E1 172/176, E2 189/193, E3 145/146). Owned fields lost nothing.
- Latency also grew with writers on one document (p50 595 ms at 8 users, 4080 ms at 20 on one field, debug build). Every write goes through one session mutex and an fsync (`crates/napkin-host/src/session.rs:219-262`; `crates/napkin-web/src/store.rs:337-357`).
- The picker adds only a compare. A release-build latency check at 20 writers belongs in the picker's acceptance (P-phase), so the mutex does not become the next complaint.

### 2. Production: the relay, and what it must carry

Today each browser runs its own Y.Docs and store Worker, and saves the whole `.clan` with If-Match (`production-tool/web/src/store/server.ts:1-10`; `crates/napkin-web/src/save.rs:7-12`). The relay must carry:

1. **Scene updates.** These are Yjs binary updates of the canvas doc (`elements` map, one key per field: `production-tool/canvas-engine/src/y/layout.ts:1-27`).
   - They flow browser → relay → other browsers.
   - The relay also appends them to the room's live log. This replaces each browser's `LiveLog` as the source on open (`server.ts:174-213`).
2. **Script text updates.** This is the second Y.Doc, `LocalTextBus`, one fragment per entity (`production-tool/clan-store/src/bus/text.ts:1-9, 54`). It goes in the same room, as a second doc or as subdocs.
3. **Entity patches.** `PatchBus` batches with `base_version` and `field_v` (`production-tool/contracts/collab.md:109-134`).
   - These are not Yjs. The relay, or the host behind it, must be the one place that applies them in order and judges `field_v`. That is the "network PatchBus" `collab.md:7-9` promises.
   - A patch that loses there becomes a **picker entry**. It does not become "sees the winning value" (`collab.md:19`). This is a change to that contract line.
4. **Awareness and presence:** person, colour, cursor (scene coordinates), selection, viewport, the editor in use, and **locks held** (§3).
5. **Who writes the `.clan`.** One writer: the relay, holding the document's lease. While a room is live, browsers stop whole-file saves (`production-tool/web/src/projects/session.ts:33-53`).
   - The relay writes the checkpoint (`canvas.ybin.zst`) and flat fields at the same four moments the Worker uses today (`server.ts:6-10`). It writes through napkin-host, not to the file directly.
   - When the last person leaves, the room checkpoints and closes.
6. **Attribution.** A Yjs update carries no origin across the wire. The relay stamps each update with the sender's `human:<id>`, taken from the authenticated socket and never from the client. That keeps `last_writer` (`collab.md:76-78`) and the per-person 60 s typing decision (`text.ts:5-9`) correct.
   - Crew jobs keep their crew attribution (`production-tool/clan-store/src/attribution.ts:1-8`).
7. **Jobs.** Unchanged. They are already shared and idempotent in the relay (`production-tool/relay/service.py:1047-1050`). A job's *result* goes through rule 3 (agents wait).

**Where it runs.** Options: an extension of `production-tool/relay` (Python, already per-agency and HMAC-claimed from napkin-web, `crates/napkin-web/src/relay_client.rs:9-18`), or a Hocuspocus service (`features/canvas-engine.clan` P5).
- Today the relay runs on Lambda (`infra/envs/hackathon/lambda.tf`), which cannot hold sockets. Either way, it needs **one new long-lived service**, plus CSP `connect-src` for wss on `/production` (`crates/napkin-web/src/production.rs`).
- Terraform is planned by an agent and applied by a person.

**Size:** relay or sync service 3–4 weeks; web (provider, presence UI, locks, picker for losing patches, stop whole-file saves while live) 3–4 weeks; infra and CSP 1 week. **About 7–9 weeks for one person, about 5 for two.** Run cost: one more ECS service (roughly $15–40 a month on Fargate Spot) plus S3 room blobs.

### 3. Per-element locks (Brief and Production)

| Question | Proposal |
|---|---|
| Scope | One field, element or card: Brief `<path>`, Production `elements/<id>` or `<entity>/<id>/<leaf>`, a text fragment. |
| When taken | On focus or edit start, before the first keystroke. It is released on Done, blur, or leaving. |
| Held where | In the **live channel**, not the document. Production: relay awareness. Brief and other template tools: a small napkin-web lock table per agency and document, broadcast on the existing SSE (`crates/napkin-web/src/events.rs:30-57`) and taken or released through new `clan://` routes. App frames cannot open sockets (`crates/napkin-host/src/frame.rs:196`). |
| Liveness | Heartbeat every 10 s. Stale after 30 s with no beat: the tab died or went offline. |
| Blocked person | Sees "Ann is editing", with an **Ask to release** button that sends Ann a prompt. After an idle timeout (proposed 2 min), or at once if the lock is stale, they can **Take over**. A take-over is a recorded decision (`os-layer.md:64-65`). |
| Holder's unsaved text on takeover | The holder's page sends its unsaved text as a picker entry (`by: Ann`) the moment it learns it lost the lock. If the holder is offline, it is sent when they reconnect: their page still has the text in memory or localStorage (Brief already keeps unsent words, `brief-maker/index.html:4130-4132`). Never lost; never written over the new holder's value. |
| Agents | A job about to write a leaf that is locked, or whose read-set no longer matches, **waits** (polls the lock up to a cap, proposed 10 min). It then lands its value as a picker entry `by: <agent handler>`. Other fields still apply (F1 already splits per field). |
| Writes without a lock | Old clients and offline edits still go through the §1 read-set check, so a missed lock still ends in the picker, never in silent loss. |

### 4. Ideation (deferred)

Two routes, to decide after wave 1:
- **(a) Thin sync on today's template:** the §1 picker and §3 locks through the shell, like Brief, plus SSE re-render.
- **(b) Port onto the canvas engine's scene and the relay,** like Production.

Ideation today has its own pan, zoom and drag, keeps the board in clan data, and uses only a geometry slice of the engine (`app/scripts/canvas-engine.mjs:1-16`). That makes (a) the cheaper first step, about 2 weeks after Brief. Route (b) is about 4–6 weeks and gives live cursors.

## Alternatives, compared against the baseline

### Presence: Yjs awareness, or a custom channel

| | Yjs awareness (y-protocols) | Custom presence channel (napkin-web SSE + POST) |
|---|---|---|
| Fit for Production | Native: it rides the same socket as the Y updates; there is already a dependency on `y-protocols` (`production-tool/web/vite.config.ts:19`). | A second channel beside the Y socket. |
| Fit for Brief and other frames | Frames cannot open sockets, so the shell would need to run a Y provider just for presence. | Native: the shell already holds SSE. |
| Ephemeral and timeout | Built in: a 30 s outdated-state timeout and removal on disconnect. | Must be built: heartbeat and expiry. |
| Recommendation | **Use for Production.** | **Use for template tools.** Keep one presence shape (person, colour, element, since) so the shell can show both. |

### Lock storage: relay or session memory, or the document

| | Held in the relay or napkin-web memory (recommended) | Stored in the document (`shared/data.yaml` or chain) |
|---|---|---|
| Speed | Instant; no file write per focus. | A write and fsync per focus. It spams versions and decisions and invalidates the jobs' read-sets. |
| Holder's tab dies | The heartbeat lapses, and the lock is stale after 30 s. | The lock stays until someone clears it. That needs the same TTL logic plus a write. |
| Holder offline | Same as a dead tab. Their text reaches the picker on reconnect. | The offline holder "owns" the field while away, which blocks others. |
| Survives a server restart | No. Everyone re-takes on reconnect, which is acceptable. | Yes, but stale. |
| Takeover record | A decision in the chain, which is durable. | Same. |
| Multi-instance | Needs a shared store (Redis or Dynamo) once there is more than one web task. Today there is one (`infra/modules/services/variables.tf:152-156`). | Works across tasks, at the same cost as any write. |
| Recommendation | **Use this.** Record only takeovers and picker choices in the document. | Reject. |

### A lock, or a CRDT merge, for single-value fields

- A Yjs `Y.Map` key is **last writer wins** (`production-tool/canvas-engine/src/y/layout.ts:12-14`).
  - Two people setting a card's colour or position at once: one value silently disappears. That fails the owner bar.
  - So single-value fields need the **lock**, plus the picker for the rare offline or old-client case.
- Free text inside a locked element can keep Yjs character merging; Q8 asks whether that is acceptable. In a locked element only one person types at a time, so merging only matters for offline replays.

### Other alternatives

| Option | Build | Run | Rework risk | Against the baseline |
|---|---|---|---|---|
| Whole-document If-Match on every patch, then reload | 1 wk | ~0 | Low | Detects only: no versions, no names, no pick. It also refuses harmless edits to different fields. A stop-gap at most. |
| CRDT everywhere (Yjs for all fields, all tools) | 10+ wk | +service | High | Merges instead of asking. It contradicts the owner's pick rule for single values. |
| Hard server locks with no takeover | 2 wk | ~0 | Medium | Stuck locks and abandoned tabs. The owner explicitly wants takeover. |
| Merge-conflict shape (`crates/clan-sdk/src/merge.rs:41-68`) instead of `selection.contested` | 3 wk | ~0 | Medium | The owner chose the Research picker. This shape would need its own UI and route. |
| Whole-board lease (`os-layer.md:64`, as written) | 2 wk | ~0 | Low | Too coarse: blocks everyone on a board. The owner chose per element. Update the contract to per-element. |

## Edge cases the design must answer

| Case | Proposed behaviour | Test (02-test-plan) |
|---|---|---|
| Two people grab the same element at the same moment | One take succeeds: compare-and-set in the lock table, or the first awareness claim by relay order. The other sees "Ann is editing" within 1 s. Neither has typed yet, so nothing is lost. | L1 |
| Holder goes offline | Heartbeat lapses, stale at 30 s, others may take over. The holder's unsaved text goes to the picker on reconnect, labelled with their name. | L5 |
| Holder idle (tab open, no typing) | After 2 min idle, others see Take over. The holder is told. Their unsaved text goes to the picker. | L6 |
| Takeover during an agent write | The agent is waiting on the lock, so the new holder gets the lock and the agent keeps waiting. The agent's eventual result lands in the picker, never overwriting. | L11 |
| Agent queued behind a lock that never releases | After the cap (10 min), the agent lands its value as a picker entry and its job ends `done (waiting for a choice)`. No job hangs forever. Cost is already spent, so there is no re-run. | L8 |
| Element deleted while locked | The delete needs the element's lock, so it is refused while another holds it ("Ann is editing this"). A delete by the holder is allowed. If a delete arrives without a lock (offline replay), the deleted element and the unsaved text are offered in the picker as "deleted by X / edited by Y". | L9 |
| Same person, two tabs | The lock is held per person *and* tab. The second tab sees "You are editing this in another tab" and may take over at once, with no timeout. | L10 |
| Confidentiality | Presence and lock events are scoped to the document's room, and only people who may open the document can join. Events never carry field values, only element ids and names. Cross-agency is already separate (one SSE per agency, `crates/napkin-web/src/events.rs:30-47`). Inside an agency it depends on Q5: if some people must not see a client's work, the room join and the SSE lock events must check that per document, not per agency (today SSE is agency-wide, `crates/napkin-web/src/sandbox.rs:150-152`). A cursor must never show a client name or text to someone who cannot open the document. | L12 |
| Server restart or deploy | Locks are lost, and pages re-take on reconnect. In-progress text stays in the page. A collision on re-take goes to the picker. | L4 |
| Old client without lock support | It writes with no read-set, so its write overwrites. Mitigation: once deployed, the host refuses `patch-data` without `read` from a person (not from scripts) on documents of apps that declare the picker. | H-after |

## Separate fixes

- **`clan` CLI: PRIORITY, now in Step 0.** Add an atomic write and an advisory lock (`crates/clan-cli/src/main.rs:2055-2100`). 1–2 days.
  - The baseline lost keys in 20/20 repeats of 8 parallel patches (121 of 160 keys), and 1.6% of concurrent reads failed (A7, A8).
  - It hits every agent workflow that patches shared project and feature clans in parallel.
- **Quota charge on a refused second press** (D3): both presses of Build or Draft were charged, though only one job ran. Charge after the middleware accepts, or refund on 409 `job_state` (`crates/napkin-web/src/sandbox.rs:80-95`). 0.5–1 day.
- **Page cannot save after a server restart** (F6): the sandbox token is in memory (`crates/napkin-web/src/tokens.rs`). Feature `stale-token-and-menus` covers it; confirm its retry in the UI, or persist tokens. 0.5–2 days.
- **Multi-task safety:** before `web_count` > 1, share tokens, SSE, locks and the store lock (`crates/napkin-web/src/store.rs:48-50`). 1–2 weeks.
- **Cost caps:** per-agency durable meter and per-person in-flight caps for Brief and Research. 1 week.
- **Middleware scope:** take it from the signed-in agency, not `org/sandbox` (`infra/envs/staging/main.tf:303-305`). Needs Terraform, applied by a person.

## Recommendation and order (owner, 2026-12-07)

**Step 0 — groundwork (about 1 week):**
- Contract edits:
  - `os-layer.md`: per-element lease; a handoff section;
  - `collab.md:19`: losing patches go to the picker;
  - spec: the optional `shared/handoff.yaml`.
- **First:** the `clan` CLI atomic write plus advisory lock (`crates/clan-cli/src/main.rs:2055-2100`), 1–2 days. The baseline lost keys 20/20.
- The Deck `run.decisions` append fix, 1–2 days (C2b, 30/30).
- The BEFORE baseline: **done 2026-12-07** (48 verdicts). Next, run the Production cases HO-B9, A6, C5 and F5 on `run-production-local` (free) before Step 1.

**Step 1 — person handoff, the floor** (`04-handoff-design.md`; record `features/person-handoff.clan`): about **16–25 working days** for one person.
- It is a convention with no enforcement: anyone can assign, reassign or recall, and every change is recorded.
- There are no roles to build first. The optional role label is read by nothing.
- Its permissions-free design no longer depends on real sign-in on staging. Only the trust in "who did it" does (HO-B7: any roster name signs in with an empty password).

**Step 2 — Brief picker** (§1): about 2–3 weeks.

**Step 3 — locks and agents-wait** (§3), Brief first: about 2 weeks.

**Step 4 — Production relay, presence and locks** (§2, §3): about 7–9 weeks.

Later:
- Research, Deck and Brand Clan on the same picker: about 1 week each.
- Ideation, by the route chosen after Steps 2–4 (§4).

**Size of Steps 0–4 for one person:** roughly **15–20 weeks**; with two in parallel, roughly 10–12.

Risks to watch:
- the contract edits;
- the relay moving off Lambda for sockets;
- the Production save conflict that handoff writes create (the `save.rs` rebase in `04-handoff-design.md` §2a);
- trust in recorded authors on staging until real sign-in is on.
