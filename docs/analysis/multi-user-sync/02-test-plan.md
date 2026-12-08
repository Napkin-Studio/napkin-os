# Multi-user sync: break-test plan (for the executing agent)

Read `01-findings.md` first. Every prediction here comes from it.

The pass bar is the owner's: **a same-field conflict must show both versions, each labelled with who wrote it, and let a person pick which to keep.** A test that shows silent last-writer-wins is **BROKEN** against that bar, even if nothing crashes.

**Two kinds of test (revised 2026-12-07, after the owner's decisions).**

**BEFORE baseline — run now.** Phases A–G and H1–H6 record today's behaviour in every area. They are free and local. After each build, re-run the same tests: they become the regression set, and each says what result to expect AFTER.

**AFTER acceptance — written now, run once built.** These check the owner's chosen design:
- Phase **HO** (person handoff, built first)
- Phase **P** (Brief picker)
- Phase **L** (per-element locks and the agent-waits rule)
- Phase **R** (Production relay and presence)

Today each records **NOT TESTABLE UNTIL BUILT**. Do not try to fake it. They are written now so the build has a definition of done.

Cheapest first: A, B, C, D, E, F, G, H, R0, HO-B (BEFORE), then HO, P, L, R once each is built. That is the build order in `03-fix-options.md`.

## Baseline run, 2026-12-07 (BEFORE): status and how to repeat it

**Where things are.**
- Results: `/Users/saieeshwar/Projects/Work/work/napkin/multi-user-sync-baseline-2026-12-07/` (`summary.md`, `results.md`, `evidence/<ID>/`).
- The harness that ran it is in that folder's `harness/` (not in the repo). Copy it to `test-sandbox/multi-user-sync/` if Sai wants it versioned.
- **To repeat after each build:** `source harness/env.sh`, start `harness/stack-mu.mjs`, then run the script named per case below. Compare with the verdicts below.

**Harness lessons:**
- **`MU_URL` must be set outside `g-phase.mjs`.** ESM imports hoist, so `process.env.MU_URL ||=` inside the script does not take effect. Run it as `MU_URL=http://127.0.0.1:18190 node harness/g-phase.mjs`.
- **Start the stack with `NAPKIN_AGENT_CAP=1000`** for phases D, G, H and HO9. The default cap of 40 ran out mid-run and silently turned G2 into a false BROKEN. Phase E5 sets its own cap of 10.
- **Browser cases (B1, B8, C1, C4, F2, F3) ran 6 repeats, not 20.**
- **Repeat counts and timing:**
  - API races ran 50 repeats; deck and ideation API cases 30; G and H mostly 20.
  - Single runs: A9 to A11, E4, E5, F6, G6, R0.
  - Latencies come from an unoptimised debug napkin-web on a busy laptop. Read them for growth with more writers, not as absolute numbers.
- **R0 needs the wasm glue generated first,** then it is removed again so `git status` stays clean (see the baseline `summary.md`).

| ID | Baseline verdict | Frequency | Script |
|---|---|---|---|
| A1 | BROKEN | 50/50 at N = 2, 8 and 20 (1 survivor) | `api-races.mjs` |
| A2 | PASS | 0 of 400 lost | `api-races.mjs` |
| A3 | BROKEN | 50/50 (1 of 8 survives) | `api-races.mjs` |
| A4 | PASS | 0 of 240 lost | `api-races.mjs` |
| A5 | BROKEN (rename) | create PASS; rename 30/30 with no conflict | `api-races.mjs` |
| A6 | PASS (round 2) | 20/20: one 200, three 409 naming the winner | `round2/a6.mjs` |
| A7 | BROKEN | 20/20, 121 of 160 keys lost; safe_patch half NOT TESTABLE (Q4) | `cli-races.sh` |
| A8 | BROKEN (rare) | 23 of 1444 reads failed | `cli-races.sh` |
| A9 | PASS | single run | `api-races.mjs` |
| A10 | PASS | single run | `api-races.mjs` |
| A11 | PASS | single run | `api-races.mjs` |
| B1 | BROKEN | 6/6 | `b-brief.mjs` via `run-ui.sh` |
| B2 | PARTLY | 30/30 (API shape) | `c-api.mjs` |
| B3 | NOT TESTABLE | ideation card needs a full seeded board | `c-api.mjs` |
| B4 | NOT RUN | — | — |
| B5 | BROKEN | 20/20 | `b-other.mjs` |
| B6 | NOT RUN | — | — |
| B7 | PARTLY | 20/20 (409 works; no versions, no pick) | `b-other.mjs` |
| B8 | BROKEN | 6/6, 12 of 18 lost | `b-brief.mjs` |
| C1 | PASS (server); other page stale 6/6 | 6/6 | `b-brief.mjs` |
| C2 | BROKEN (b) | `run.decisions` 30/30 | `c-api.mjs` |
| C3 | BROKEN (b) | `board.dismissed` 30/30; (a) invalid | `c-api.mjs` |
| C4 | BROKEN | 6/6 | `b-brief.mjs` |
| C5 | BROKEN (round 2), worse than predicted | 8/8 lost; replaced version on the server nowhere 4/4 (a snapshot under 10 min existed); box names nobody 8/8 | `round2/c5f5.mjs` |
| D1 | PASS | 10 reps | `g-phase.mjs` |
| D2 | NOT TESTABLE | deck-local replay not set up; live deck is paid | — |
| D3 | PASS (one job); both presses charged | 8 reps | `g-phase.mjs` |
| D4 | PASS | 10 reps | `b-other.mjs` |
| E1 | BROKEN (shared field) | 172 of 176 shared writes lost | `scale.mjs` |
| E2 | BROKEN (shared field) | 189 of 193 | `scale.mjs` |
| E3 | BROKEN | 145 of 146 | `scale.mjs` |
| E4 | PASS | single run | `scale.mjs` |
| E5 | BROKEN (policy) | single run | `e5.mjs` |
| E6 | PASS | 20 streams | `scale.mjs` |
| F1 | BROKEN (round 2) | 6/6, one of the person's own two edits lost (tab 1 won 4, tab 2 won 2) | `b-brief.mjs` |
| F2 | PASS (prediction WRONG) | 0/6 restored | `b-brief.mjs` |
| F3 | PASS; words not in localStorage 0/6 | 6/6 | `b-brief.mjs` |
| F4 | NOT RUN | — | — |
| F5 | PARTLY (round 2): detection PASS, owner bar BROKEN | 6/6 409 box, server unchanged; no names, no both versions, no pick | `round2/c5f5.mjs` |
| F6 | BROKEN | single run | `f6.mjs` via `run-f6.sh` |
| G1 | PARTLY (fails owner bar) | 20/20 | `g-phase.mjs` |
| G2 | PASS | 20/20 (with cap 1000) | `g-phase.mjs` |
| G3 | NOT TESTABLE | no free `draft_brief` stand-in | — |
| G4 | NOT TESTABLE | deck-local replay | — |
| G5 | NOT TESTABLE | needs a seeded ideation board | — |
| G6 | PASS | single run | `g-phase.mjs` |
| H1 | NOT RUN | — | — |
| H2 | PASS (F2 contests); G1 contest has no pick | 2/2 | `g-phase.mjs` |
| H3 | BROKEN | 20/20 | `g-phase.mjs` |
| H4 | BROKEN | 20/20 | `g-phase.mjs` |
| H5 | BROKEN | 20/20 | `g-phase.mjs` |
| H6 | PASS | 10/10 | `g-phase.mjs` |
| R0 | PASS | single run | `npx vitest run src/script/twoclient.test.ts` in `production-tool/web` |
| HO-B1 to HO-B4, HO-B6 | as predicted (HO-B4 BROKEN by design) | — | `ho-b.mjs` |
| HO-B5 | PASS; prediction WRONG for the installed CLI | — | `ho-b.mjs` |
| HO-B7, HO-B8 | BROKEN | — | `ho-b.mjs` |
| HO-B9 | entry before the tab opens: PASS 18/18; tab open before the entry: BROKEN 9/9 (lost after "Save this as a new version") | round 2 | `round2/hob9.mjs` |

### What to run next, in order

Items 1 to 3 ran in round 2 (2026-12-08): results in the table above and in `01-findings.md` §5a "Baseline round 2". The order stands for the rest.

1. **HO-B9: Production save keeps `shared/handoff.yaml`.** Needs `scripts/run-production-local` (mock, free) and a small script using `ziptool.py`. It decides whether the `save.rs` re-apply is required. It is the handoff build's first unknown, so run it before the handoff build.
2. **A6, C5, F5: the Production races.** They need the same `run-production-local` stack, so run them in the same session. They confirm the whole-file 409 and the "save as new version" loss that Step 4 fixes.
3. **F1: one person, two tabs, one field.** The script is already fixed in `b-brief.mjs`; it just needs the stack. It is the cheapest proxy for multi-user and is quoted to agencies.
4. **H1: the conflict card in the UI, read by a third user.** Needs a Playwright script on the seeded F2 contest and G1 (exists in `g-phase.mjs`). It is the before-picture for the Brief picker (phase P).
5. **B4 (Research confirm) and B6 (Brand Clan draft):** UI scripts only. B6 may hit NOT TESTABLE if the editor is not reachable.
6. **D2 and G4 (deck):** need `scripts/deck-local.sh` in replay mode (free). Check first that replay honours upstream changes.
7. **B3, C3(a) and G5 (ideation):** need a full seeded board. Generate one from the template example (`make_ideation` writes `ideation.example.clan`) rather than by API. Low priority, because Ideation is deferred.
8. **G3 (Brief draft vs edit):** needs a free `draft_brief` stand-in (fake model behind `scripts/model-local`). Low priority.
9. **F4 (PWA offline copy):** low risk; run when convenient.

## Hard rules

1. **Run locally only.** Use 127.0.0.1 ports only. Never set any URL to staging, UAT, production, AWS, or the hackathon relay. Before starting, check that no `NAPKIN_*`, `PRODUCTION_*` or `AWS_*` variable in your environment points at a remote host. If one does, unset it.
2. **Use invented data only.** Clients are named "Harrow & Pike Tea", "Quill Bicycles", "Client A", "Client B", and similar. Never open `client_briefs/`, golden labels, or any real agency material.
3. **Make no paid calls by default.**
   - Use the e2e stand-in middleware, `mock-middleware/server.py`, deck replay mode, and `scripts/run-production-local` in mock mode.
   - Opt-in real-model tests are marked **[PAID]**. Do not run them unless Sai says so in this conversation.
4. **Do not change product code.** The harness lives in `test-sandbox/multi-user-sync/`, uncommitted. Evidence goes outside the repo, in `~/napkin-evidence/multi-user-sync/<run-id>/`.
5. **Stop rule.** If a test needs something you cannot get locally (a service, a flag that does not exist, a key, a second machine):
   - Record it as **NOT TESTABLE LOCALLY**.
   - Write what is missing.
   - Move on. Do not improvise a substitute, change product code, or point at a remote stack.
6. Prefix shell commands with `rtk`. Do not run `scripts/check.sh` or the repo's own test suites; they are not part of this job. The one exception is the single spec R0 names.

## Harness design

Create these under `test-sandbox/multi-user-sync/`:

| File | Purpose |
|---|---|
| `stack-mu.mjs` | A copy of `app/e2e/stack.mjs` (do not edit the original). Its changes are listed in the next table. |
| `users.ts` | Seeds the roster, signs users in, and opens documents for each user. Details below. |
| `tokens.ts` | Unique-token helpers for detecting lost updates. Details below. |
| `api-races.mjs` | Phase A. Uses Node `fetch` with `Promise.all` and a barrier (wait until every request is built, then release all at once). |
| `cli-races.sh` | Phase A CLI tests. Copies a throwaway `.clan` to the evidence dir first. |
| `mu.spec.ts` | Phases B, C, D, F, G and H. Uses a Playwright config `playwright.mu.config.ts` with `baseURL` http://127.0.0.1:18180, `workers: 1`, and `trace: 'retain-on-failure'`. |
| `scale.mjs` | Phase E. Runs N users from API scripts, plus 3 real browser contexts to watch the UI. |
| `record.ts` | Writes one `result.json` per test, plus HAR files and screenshots, into `~/napkin-evidence/multi-user-sync/<run-id>/<test-id>/`. |

**`stack-mu.mjs` differences from the original:**

| Setting | Value |
|---|---|
| Ports | web `NAPKIN_MU_PORT` (default **18180**), stand-in middleware **18181**. These avoid the e2e ports. |
| Roster | Always on (`NAPKIN_AUTH=roster`), written from `users.ts`. |
| Middleware | `NAPKIN_MU_MIDDLEWARE=standin|mock`. With `mock`, `workspace.yaml` points at `http://127.0.0.1:8790/v1/tasks`, served by `mock-middleware/server.py`, which runs separately. |
| Agent cap | `NAPKIN_AGENT_CAP` passed through (default 40; phase E sets 10). |
| Data dir | Printed, and **kept** on exit, so the archives can be inspected. Delete it yourself after copying evidence. |

**`users.ts`:**
- Roster lines are `user@agency<TAB>Name`. Agencies: `wk` (8–20 users), `tbwa` (2 users, the isolation control), plus `engineer@napkin` (the only admin; `crates/napkin-web/src/people.rs:47-53`).
- Roles are just names that pick which script a user runs: `strat1@wk`, `creative1@wk`, `prod1@wk`, `acct1@wk`, and so on.
- `signIn(ctx, user)`: `POST /api/auth/sign-in {user, agency, password: ""}`. Roster mode has no passwords (`crates/napkin-web/src/auth.rs:18-21`; body `api.rs:199-207`).
- `openDoc(ctx, docPath)`: `GET /api/t/{tenant}/d/{doc}`. Returns `{token, frame, …}`; the token is that person's grant.
- Seeding copies `app/e2e/shots.spec.ts:18-37`: `POST /api/t/{tenant}/clients`, `POST /api/t/{tenant}/documents {app_id, title, client_id}`, then `POST /s/{token}/patch-data {patch}`.

**Each user is a separate `browser.newContext()`.** Separate cookies mean separate sessions. Multi-tab tests use `context.newPage()` inside one context.

**Detecting lost updates (`tokens.ts`):**
- Every write carries a unique marker: `MU-<test>-<user>-<n>-<rand6>`.
- After the test, re-read the document *from the server* with `GET /api/t/{tenant}/d/{doc}/data` and fetch the decision chain with `/s/{token}/chain`. For each field written, check:
  - **merged fields:** every marker survives;
  - **same field:** exactly one marker survives; the others are listed as lost;
  - **arrays:** the set of markers present against the set sent;
  - **chain:** one decision per write, with `actor = human:<user>`. This proves who wrote what even when the value is lost.
- Also check that the archive still opens. A 200 on GET `…/data` is enough; on a 5xx, copy the raw file from the data dir.

**Evidence per test:**
- `result.json` (template below)
- a HAR per context (`recordHar`)
- screenshots of each user's view after the race and after a reload
- the server log tail
- a `diff` of `…/data` before and after

**Result template (`result.json`):**
```json
{
  "id": "B1", "status": "PASS | BROKEN | NOT TESTABLE LOCALLY | ERROR",
  "prediction": "BREAK", "matched_prediction": true,
  "users": 2, "writes_sent": 2, "markers_surviving": 1, "markers_lost": ["MU-B1-creative1-1-ab12cd"],
  "conflict_shown": false, "both_versions_shown": false, "authors_named": false, "pick_offered": false,
  "chain_actors": ["human:strat1@wk", "human:creative1@wk"],
  "errors": [], "http_statuses": {"200": 2},
  "notes": "", "missing_for_local_test": ""
}
```
In the end report, roll results up as a table: test id against status and prediction.

**Start-up order:**
1. `cd app && npm ci && npx playwright install chromium`, once. This is a local install and is free.
2. `node ../test-sandbox/multi-user-sync/stack-mu.mjs`. Set `NAPKIN_E2E_SKIP_BUILD=1` after the first build.
3. For phase G only: `python3 mock-middleware/server.py` with `MOCK_MIDDLEWARE_JOB_SECONDS=20`.

**Which stack each phase needs:**

| Phase | Stack |
|---|---|
| A–H | `stack-mu.mjs` |
| C5, F5, R0 context, L and R (once built) | `scripts/run-production-local` (mock mode is the default; ports 8091/8788). Add users by adding lines to `~/.local/state/napkin-production/roster.tsv` (`scripts/run-production-local:150-151`), then `stop` and `start`. |
| D2 | `scripts/deck-local.sh` (replay mode, free; anonymous, so this is one person in two tabs; ports 8099/8795/8793) |

## Test cases

Format: **ID · scenario · tools and fields · users · steps · what to assert · what broken looks like · prediction.**

### Phase A — API and store races (no browser)

Run each Phase A case **10 times**, since races are probabilistic. Record the counts.

- **A1 · Same field, parallel writes.** Brief doc, `insight`. Users: 2, 8 and 20 (wk).
  - Steps: every user opens the doc, which gives each a grant. Release N `/s/{token}/patch-data {patch:{insight:MARKER}, agent:'human', action:'edit insight'}` at once.
  - Assert:
    - all return 200;
    - the final value is one marker;
    - the chain has N `patch-data` decisions with N distinct actors;
    - no 5xx; the archive opens.
  - Broken (owner bar): N−1 markers are gone and no conflict record exists anywhere. Grep the archive's `shared/data.yaml` and chain for the lost markers.
  - Prediction: **BREAK** (silent LWW; lost values not stored).
- **A2 · Different fields, parallel writes.** Brief doc, N distinct fields (`insight`, `audience`, `proposition`…, or `notes_<i>` keys). Users: 8.
  - Assert: every marker survives.
  - Prediction: **SAFE**.
- **A3 · Whole-array race.** Brief doc, `locked_fields`. Users: 8. Each user reads the array, then writes it plus their own marker.
  - Assert: all 8 markers present.
  - Prediction: **BREAK** (about 1 survives).
- **A4 · Append race.** Deck doc seeded with an invented deck (copy the `deck()` shape from `app/tests/deckEditIntegrity.test.ts:33-42`). 8 users write `review.edits: [entry]` with `append_keys:['review.edits']`.
  - Assert: 8 entries survive, with distinct `by`.
  - Prediction: **SAFE**.
- **A5 · Client registry.** 8 users create 8 different clients at once. Then 8 users create the *same* name at once. Then 2 users rename the same client to different names.
  - Assert: 8 clients exist; exactly 1 of the same-name creates succeeds and the rest get 409; the rename ends on one name.
  - Prediction: **SAFE** for corruption and duplicates. For the rename, **BREAK** against the owner bar: no conflict is shown.
- **A6 · Production whole-file save race.** Needs `run-production-local`. 4 users `PUT …/save` with the same `If-Match`.
  - Assert: exactly one 200; the rest 409 naming the winner's version; a snapshot was taken.
  - Prediction: **SAFE** at the store level.
  - Baseline round 2: PASS 20/20.
- **A7 · CLI parallel patch.**
  - Steps: `clan create` a throwaway file in the evidence dir. Then run 8 parallel `clan patch-data f '{"k<i>":"MARKER"}' --no-decision`.
  - Assert: 8 keys present; `clan validate` passes.
  - Prediction: **BREAK** (keys lost; possibly an unreadable ZIP).
  - Repeat with `safe_patch.sh` if Sai gives its path. Otherwise mark that half NOT TESTABLE LOCALLY.
- **A8 · CLI writer against a reader.** Loop `clan patch-data` 200 times while 4 loops run `clan read data`.
  - Assert: no read error.
  - Prediction: **BREAK** (torn read, rare).
- **A9 · SSE fan-out.**
  - Steps: users B and C of wk, plus D of tbwa, open `EventSource /api/t/{tenant}/events`. User A patches a doc.
  - Assert: B and C get `clan-data-changed`; D does not.
  - Prediction: **SAFE**.
- **A10 · Cross-agency isolation.** A tbwa user calls GET/PATCH on a wk doc id and a wk client id, with their own tenant path and also with wk's tenant path.
  - Assert: 401/403/404 every time.
  - Prediction: **SAFE**.
- **A11 · Engine cache key and tenant.** Create a doc with the same title in wk and in tbwa.
  - Assert: the two `doc-` slugs differ. If they are equal, flag a cross-tenant engine-cache risk (findings §4).
  - Prediction: **unknown**.

### Phase B — two or three browser contexts, same field

For every Phase B case:
- Use `page.screenshot` on each context after its save and again after a reload.
- Save as close to simultaneously as possible: click Done in all contexts inside one `Promise.all`.
- For each case, assert the owner bar:
  - `conflict_shown`
  - `both_versions_shown`
  - `authors_named` (both users' display names)
  - `pick_offered`

Cases:
- **B1 · Brief field.** `insight`, typed in two contexts (strat1, creative1). Prediction: **BREAK**. Both pages say saved; each shows its own text; after reload both show the second write.
- **B2 · Deck slide line.** Line `s02.b0` edited by two contexts. Prediction: **PARTLY**. Both entries are in `review.edits` with `by`, but no conflict shows until a build marks one "Not applied". There is no side-by-side pick.
  - Also check what `by` says. Expected `human:<user>`; the fallback `human:you` (`deck-maker/index.html:7466`) counts as BROKEN attribution.
- **B3 · Ideation card text.** The same idea card, two contexts. Prediction: **BREAK**.
- **B4 · Research confirm.** The same `campaign.<k>` value. Prediction: **BREAK**. Also record which reviewer name shows; it may be a device-typed name.
- **B5 · Client rename.** The same client in the landing, two contexts. Prediction: **BREAK** (LWW, no conflict).
- **B6 · Brand Clan draft.** Two contexts edit the same draft field and save. Prediction: **BREAK**. If the Brand Clan editor cannot be reached in the stack, record NOT TESTABLE LOCALLY and what was missing.
- **B7 · Agency editor (reference).** engineer@napkin in two contexts edits the same agency's draft name.
  - Assert: the second gets "Changed elsewhere".
  - Prediction: **SAFE** for detection, **BREAK** against the owner bar (no versions, no pick).
- **B8 · Three writers, one field.** Brief `insight`, three contexts. Prediction: **BREAK** (2 lost).

### Phase C — same tool, different fields

- **C1 · Brief.** A edits `insight` while B edits `audience`. Then A edits `proposition` *without reloading*.
  - Assert: all three values survive on the server.
  - Also record that A's page still shows B's old `audience` (a stale view).
  - Prediction: **SAFE** server-side, **stale view**.
- **C2 · Deck.**
  - (a) Two different slides: **SAFE**.
  - (b) Two people approve two different gates at once, each writing `run.decisions`/`run.approvals`: **BREAK**, one approval lost. Also record the approver name, expected 'You' (`deck-maker/index.html:9549`).
- **C3 · Ideation.**
  - (a) Two different cards: **SAFE**.
  - (b) Two people dismiss different suggestions (`board.dismissed`): **BREAK**.
- **C4 · Brief locks.** Two people lock two different fields at once. Prediction: **BREAK**, one lock lost. Then check that `regenerate_field` on the lost-lock field is not refused: its effect depends on the lock surviving.
- **C5 · Production project.** Two users on `run-production-local` (add a second roster line) open the same project and edit different cards. Both wait for autosave (60 s) or press Save.
  - Assert: the second sees the conflict box.
  - Then choose "Save this as a new version", re-open as the first user, and check whether their card edit survives.
  - Prediction: **BREAK** (their edit lost from the newest version, kept only in a snapshot). Also record that the box names nobody.
  - Baseline round 2: BROKEN 8/8, worse than predicted. Kept as a snapshot only when it was the first save (4/4); otherwise on the server nowhere (4/4, `MIN_GAP_MS`). The box named nobody 8/8.

### Phase D — different tools, same project or client

- **D1 · Brief and Research on one client.** A edits a Brief for client Quill while B runs Research (`start_campaign` via mock-middleware) on Quill.
  - Assert: no cross-document write; each doc's chain shows only its own actors.
  - Prediction: **SAFE**.
- **D2 · Deck reads a Brief that is changing.** Single person in two tabs, `deck-local.sh`, replay mode.
  - Steps: Tab 1 starts Build. Tab 2 edits the upstream Brief or Research field the deck reads. After the build, start Build again.
  - Assert: the second build's `inputs_key` differs (`engine/deck/server.py:311-339`), and the deck states what it was built from.
  - Prediction: the first build uses stale inputs (**by design**); the second is fresh.
  - If replay mode ignores upstream changes, record that and mark the rest NOT TESTABLE LOCALLY (needs `NAPKIN_DECK_LIVE` = [PAID]).
- **D3 · Two people press Build or Draft on one doc at once.** build_deck needs deck-local, which is single-tenant: use two tabs. draft_brief needs a middleware that answers it: see G3.
  - Assert: one job; the second press gets 409 `job_state` and follows the same `job_id`; the change applies once (chain has one set of job decisions).
  - Prediction: **SAFE**.
- **D4 · Rename a client while documents for it are open** in other contexts. Assert the library and the open documents show the new name after the 5 s poll. Prediction: **SAFE**.

### Phase E — agency scale (scripted)

`scale.mjs` runs API-level users. Each user does a loop for 3 minutes:
- open a random doc of their role;
- write a field they "own" (80%) or a shared field (20%);
- read back.

Three real browser contexts watch the UI and take a screenshot every 30 s.

- **E1 · 8 users** (2 strategists, 2 creatives, 2 producers, 2 accounts) over 4 docs and 2 clients.
  - Assert: owned-field markers all survive; shared-field loss is measured (count and rate); p95 latency of patch-data; no 5xx.
  - Prediction: owned fields **SAFE**, shared fields **BREAK** at a rate equal to the overlap.
- **E2 · 20 users**, the same mix. Same asserts. Watch for latency growth: every write to one doc goes through one session mutex (`crates/napkin-host/src/session.rs:212-262`) and an fsync.
- **E3 · 20 users on one Brief field** for 60 s. Measure lost-marker counts and check that the archive is intact.
- **E4 · Session cache eviction.** One agency opens 40 docs (the cache holds 32, `crates/napkin-web/src/state.rs:28-30`) while writing to the first 5.
  - Assert: no 409 or 5xx from an evicted-then-reopened session.
  - Prediction: **SAFE** (unknown under contention).
- **E5 · Shared agent quota.**
  - Start the stack with `NAPKIN_AGENT_CAP=10`, using the stand-in middleware, which is free.
  - 3 users of wk each make 5 charged api-proxy calls (`task: start_campaign`); `job_status` is not charged.
  - Assert: call 11 gets 429 for whoever makes it; a tbwa user is unaffected.
  - Prediction: one agency-wide cap, **as coded** (`crates/napkin-web/src/meter.rs`). Record it for Sai as a policy question.
- **E6 · SSE load.** 20 open EventSources, 200 writes in 20 s.
  - Assert: each stream gets about 200 events. A lagged receiver drops events silently (`crates/napkin-web/src/api.rs:986-988`; BACKLOG 64), so record the drops.

### Phase F — one user, many tabs; offline and PWA

- **F1 · Two tabs, same Brief field.** Same as B1 inside one context. Prediction: **BREAK** (one user loses their own words).
  - Baseline round 2: BROKEN 6/6 (tab 1 won 4, tab 2 won 2), no conflict shown.
- **F2 · Unsent-draft resurrection.**
  - Steps: Tab 1 types into `insight` without saving, which writes localStorage. Tab 2 saves a new `insight`. Tab 1 reloads and opens the field again.
  - Assert: the restore warns that the server value changed.
  - Prediction: **BREAK** (old words restored silently; saving them overwrites Tab 2).
- **F3 · Offline edit.** `context.setOffline(true)`, edit a Brief field, press Done, then `setOffline(false)`.
  - Assert: the page says it did not save, and the words are not lost.
  - Prediction: save fails; words kept in localStorage only. There is no offline queue (`app/src/offline/*` is read-only, `app/pwa/sw.js:10-12`).
- **F4 · PWA offline copy.** Make an offline copy, go offline, open it, try to edit.
  - Assert: it is read-only and nothing is written back.
  - Prediction: **SAFE**.
- **F5 · Production in two tabs** (`run-production-local`).
  - Reuse the existing spec `production-tool/web/e2e/clan-app/two-tabs.spec.ts` if it runs against the local stack. Otherwise do it by hand: two tabs, edit, both save.
  - Assert: the conflict box appears in the second tab.
  - Prediction: **SAFE** detection, **BREAK** against the owner bar.
  - Baseline round 2: as predicted. Detection 6/6 (and S1-10 passes); no names, no both-versions view, no pick.
- **F6 · Server restart mid-session.** Restart napkin-web (tokens are in memory, `crates/napkin-web/src/tokens.rs`), then edit.
  - Assert: the page recovers, or says to reload, and no words are lost.
  - Prediction: recovers. The stale-token retry is in `app/src/host/http.ts:144-190`.

### Phase G — a long agent run against concurrent edits (mock-middleware, free)

Start mock-middleware with `MOCK_MIDDLEWARE_JOB_SECONDS=20`. Use `stack-mu.mjs` with `NAPKIN_MU_MIDDLEWARE=mock`.

- **G1 · Research run, a person edits the same field mid-run.**
  - Steps: start `start_campaign` on a Research doc. While it runs, user B edits a field the job will write. Find which one from the mock's change: run once alone first and record the `data_patch` keys.
  - Assert:
    - a `contest` decision is opened;
    - B's value stays in the doc;
    - the job's value is kept in `values`;
    - the decisions panel shows it as blocking lock.
  - Owner-bar asserts: does the UI show both values, and are they labelled "B's name" against the handler? Expected `from: document` (`crates/napkin-host/src/ops/middleware.rs:838-841`), so `authors_named` is false. Can a person pick? Expected: no route found.
  - Prediction: **PARTLY**.
- **G2 · As G1, but B edits a different field.**
  - Assert: the job's change applies fully and B's edit survives.
  - Prediction: **SAFE**.
- **G3 · Brief draft against an edit.** mock-middleware does not answer `draft_brief`.
  - Try the real middleware with the fake model: `MOCK_CLAUDE_BIN=mock-backend/tests/fake_claude.py`, per `mock-backend/README.md:385`, behind `scripts/model-local`.
  - If that cannot be made to answer `draft_brief` within 30 minutes of setup, record NOT TESTABLE LOCALLY, naming "a free model stand-in for draft_brief".
  - Never fall back to a real model.
- **G4 · Deck Build against a storyline edit** (`deck-local.sh`, replay).
  - Steps: Tab 1 holds at the storyline gate. Tab 2 edits the storyline. Tab 1 sends its own storyline edit made against the old sha.
  - Assert: 409 `storyline_changed` (`engine/deck/server.py:1413-1415`) and a clear message.
  - Prediction: **SAFE**.
- **G5 · Ideation step against a person's move.**
  - Steps: `run_ideation` via mock. A person adds a card during the step.
  - Assert: the move is deferred into the step (`server/napkin/app.py:283-295`) and the card exists afterwards.
  - Prediction: **SAFE**.
- **G6 · Middleware restart mid-job.**
  - Steps: kill and restart mock-middleware while G1 runs.
  - Assert: the job is reported lost or failed (not "running" forever); the doc is unchanged; a re-run works.
  - Prediction: the job is forgotten (`server/napkin/app.py:100-111`). Record what the page says.

### Phase H — the conflict flow today (BEFORE baseline for phases P and L)

Today only F1 (job against person) and F2 (source values) produce a pickable conflict. Seed conflicts directly so the UI can be tested without a model:

- An F2 contest: `POST /s/{token}/patch-data {patch:{selection:{contested:[{id:'c1', key:'headline', status:'open', values:[{value:'One', fact_id:'f1', pin:{…}}, {value:'Two', fact_id:'f2', pin:{…}}]}]}}}`.
  - This is the pattern from `app/e2e/shots.spec.ts:14-16`. Add `fact_id`s and `pin` objects so `/resolve` can pick (`crates/napkin-host/src/ops/review.rs:812-850`).
- An F1 contest: produce it through G1.

Cases:
- **H1 · Both versions visible, with authors.** Use the G1 contest and the seeded F2 contest. Open as a third user, C, and click the conflict.
  - Assert both values are visible; record exactly how each is labelled.
  - Pass only if **the writing person's display name** labels each human-written value.
  - Prediction: **BROKEN** for G1 (`document` against the handler). For F2 the labels are by source, so N/A: say so.
- **H2 · Pick either one.**
  - On the F2 contest, C picks value 2. Check:
    - `status: resolved`, `chosen`, `decided_by`;
    - a `resolve` decision with actor `human:C`;
    - the unpicked value still in `values`, which is the recorded-not-discarded design.
  - Repeat on a fresh seed picking value 1.
  - Then try to pick on the G1 field contest.
  - Prediction: F2 **SAFE**. G1 **NOT POSSIBLE** (no route). If no UI control exists, record "no pick control".
- **H3 · Three or more writers on one field.**
  - Steps: start G1, then have B and D both edit the same field before the job returns (two human writes, then the job).
  - Assert: the contest lists all three values with authors.
  - Prediction: **BROKEN**. The contest holds only the current document value and the job's; B's overwritten value is gone (`crates/napkin-host/src/ops/middleware.rs:838-841`; A1).
- **H4 · Conflict while one writer is offline.**
  - Steps: B goes offline (`setOffline(true)`) after typing into the field the job writes. G1's job lands. B comes back online and presses Done.
  - Assert: B is told the field is contested or changed, and is shown both values.
  - Prediction: **BROKEN**. B's save simply wins with LWW over the document value. The contest stays open but now holds a stale "document" value: record that.
- **H5 · Unresolved conflict, then a third person edits again.**
  - Steps: leave the G1 contest open. User D edits the contested field.
  - Assert: D is warned the field is contested; the contest stays coherent, i.e. it is updated or a new one opened.
  - Prediction: **BROKEN**. D's write lands silently; the contest's `values[0]` no longer matches the doc. Lock is still blocked.
- **H6 · Two people pick different values at once.** On a seeded F2 contest, B picks value 1 and C picks value 2 simultaneously.
  - Assert: one wins; the other gets 409 "already resolved" and a clear message.
  - Prediction: **SAFE**.

**R0 · Production in-browser merge, BEFORE baseline (runnable now, free).**
- Run only `npx vitest run src/script/twoclient.test.ts` in `production-tool/web`. This is the one existing two-client Yjs test (`production-tool/web/src/script/twoclient.test.ts`).
- It shows that convergence works in memory without a network. Record PASS or FAIL as the baseline that phase R builds on.

### [PAID] opt-in (only if Sai says yes; Q6 still open)

- **P-1** · G3 with a real Brief draft through `scripts/model-local`. It uses the Claude Code login, so no API spend, but it uses quota. 2 runs.
- **P-2** · D2 with `NAPKIN_DECK_LIVE=1` and `NAPKIN_DECK_MAX_USD=2.00`. 1 run, cap **$2**.
- Total cap **$3**. Stop at the first run that fails for a reason that is not concurrency.

### Phase HO — person handoff (built first; see `04-handoff-design.md`)

**HO-B: BEFORE baseline, runnable now, free.** Harness: `harness/ho-b.mjs`; baseline verdicts are in the status table above. HO-B1 to HO-B6 prove today's behaviour and the storage choice. HO-B7 and HO-B8 are no longer handoff dependencies, because the floor has no permissions; they stay as *other findings*.

- **HO-B1 · Today anyone in the agency edits anything.** wk users sam and maya patch the same doc; tbwa user tia tries it. Expect both wk writes 200 and tia 404.
- **HO-B2 · The next-agent note is ignored but kept.**
  - Steps: pack a doc that holds `agent/next-agent-brief.md`. Upload it, patch it, set its title, download it.
  - Expect: the entry survives byte for byte, and nothing in the UI shows it.
- **HO-B3 · `shared/handoff.yaml` survives host writes and does not travel.**
  - Steps: patch, then spin off.
  - Expect: the entry survives in the source and is **not** copied into the child.
  - Baseline: PASS for patch and spin-off. The Production half moved to HO-B9.
- **HO-B4 · An unknown manifest key is dropped on rewrite.** Expect the key gone; this is why the manifest was rejected.
- **HO-B5 · Decision kind.**
  - Steps: a pinned `lease` decision and a `handoff` one, then `clan validate` with **both** the installed release CLI and the repo-built CLI (`cargo run -p clan-cli`).
  - Expect: `lease` clean on both.
  - Baseline: the installed 1.2.1 accepts `handoff` silently, while the repo build rejects it (`rc 2`, content). The choice of `lease` stands.
- **HO-B6 · No handoff exists today.** `/api/session` and the listing carry no `handoff`; any agency member edits; the only role is `admin`.
- **HO-B7 · Roster sign-in takes any listed name with an empty password,** the admin included (other finding: trust in "who did it").
- **HO-B8 · Edit mode is shared** across people on one document (`crates/napkin-host/src/session.rs:510-516`) (other finding).
- **HO-B9 · NEW. Production's whole-project save keeps `shared/handoff.yaml`.**
  - Covers the risk the baseline did not: HO-B3 only covered host patch and spin-off.
  - Needs `scripts/run-production-local` (mock mode, free) with two roster lines.
  - Steps:
    1. Create a Production project.
    2. Add `shared/handoff.yaml` to the stored copy on the server. Download it, add the entry with the harness `ziptool.py`, then `PUT …/save` with the right `If-Match` and reason `manual`.
    3. Open the project in the browser, move a card, and let autosave run (60 s), or press Save.
    4. Download again.
  - Expect, today: **unknown**. If the entry is gone, the browser store drops unknown entries, and the `save.rs` re-apply in `04-handoff-design.md` §3 is required, not optional.
  - Baseline round 2 (2026-12-08): entry written before the tab opened, kept 18/18; tab open before the entry was written, lost 9/9 after the 409 and "Save this as a new version". The `save.rs` re-apply is required for that path.
  - Also record: any conflict box, and the stored version before and after.

**HO: AFTER acceptance (13 cases, from `04-handoff-design.md` §8).** NOT TESTABLE UNTIL BUILT. Run on `stack-mu.mjs` with users sam, keith and aoife, plus tia@tbwa. HO10 also needs `run-production-local`. Each case names its BEFORE test.

- **HO1 · Assign** [before: HO-B1, HO-B6]. Sam assigns to keith with a note.
  - Expect:
    - `shared/handoff.yaml` holds `state: assigned`, `by: human:sam@wk`, and keith `pending`;
    - there is a pinned `lease` `assign` decision with actor sam;
    - every viewer sees the banner "Assigned to Keith";
    - **aoife can still edit** (200; no enforcement, by design).
- **HO2 · Notification** [before: A9].
  - Expect:
    - keith, signed in, sees it in Assigned to me within 2 s over SSE;
    - signed out, he sees it on his next sign-in;
    - tia@tbwa never receives the event;
    - the event carries ids only (check the HAR).
- **HO3 · Opened, first open only** [before: none].
  - Steps: keith opens in two tabs at once, then again later; aoife opens it too.
  - Expect:
    - keith is `opened`;
    - exactly **one** `lease` `opened` decision, actor keith, **not pinned**;
    - nothing more on later opens;
    - nothing written for aoife;
    - the landing pick-up row's `last_editor` is unchanged.
- **HO4 · Several assignees, automatic completion** [before: HO-B3]. Assign to keith and aoife; each spins off.
  - Expect:
    - two copies, each with the source frozen under `upstream` and **no** `shared/handoff.yaml`;
    - the sender sees "Keith: copy made →, Aoife: copy made →";
    - the handoff becomes `completed` **in the same change** as the second spin-off, with a pinned `lease` `complete` and actor aoife.
  - Variants:
    - keith presses Done without a copy: it still completes;
    - a non-assignee's copy does not count.
- **HO5 · Spin off and assign, from Portals.** Expect the child assigned to keith; the source changed only by its backref.
- **HO6 · Anyone can recall and reassign.**
  - Steps: aoife (neither sender nor assignee) reassigns to sam; keith recalls; tia@tbwa tries to reassign.
  - Expect:
    - each change is recorded with its actor;
    - after the recall the banner is gone, and copies stay ("made before recall");
    - tia gets 404.
- **HO7 · Two at once** [before: A1 shape]. Aoife and keith reassign in the same 50 ms.
  - Expect: both are serialised; both decisions are in the chain; the final state is the later one; no 5xx.
  - In a two-process setup (optional A12), one gets a 409.
- **HO8 · Edge people.**
  - Assigning to a removed person: the banner says so, and the picker does not offer them.
  - Assigning to yourself is allowed.
  - A → B → A: both hops are recorded.
- **HO9 · An agent on an assigned document** [before: G1].
  - Steps: mock-middleware `start_campaign` (or `research_lens`, as G1) on an assigned Research doc, started by aoife.
  - Expect: it is allowed; a field keith changed meanwhile becomes a contest, not an overwrite. Set `NAPKIN_AGENT_CAP` high (see harness lessons).
- **HO10 · Production** [before: HO-B9]. `run-production-local`.
  - Assign: expect a save with reason `handoff` and a snapshot.
  - Edit in the browser and let autosave run: expect `shared/handoff.yaml` is still present.
  - Keith opens, which writes `opened`. Then keith and sam (whose tab was open before the assign) both edit and autosave.
  - Expect **no conflict box** for either: the saves are rebased over handoff-only writes, and the `opened` and `assign` decisions survive in the saved file.
- **HO11 · Old readers** [before: HO-B5]. Run the installed `clan validate` and `clan read data`, and the repo-built `clan validate`, on an assigned file. Expect both valid and the entry kept.
- **HO12 · Offline** [before: F3].
  - Assign while offline: expect a clear failure in the shell.
  - Edit offline on an assigned doc, then reconnect: the edit lands (nothing blocks).
- **HO13 · Role label** [before: HO-B6]. The admin sets keith's role to "Creative".
  - Expect:
    - it shows on the People page and in the Assign picker;
    - `/api/session`, the sandbox grant and `Ctx` carry no role;
    - an old `people.json` without `role` still loads;
    - every handoff action behaves the same whatever the label says.

---

## AFTER acceptance (record NOT TESTABLE UNTIL BUILT until the build lands)

All of these run on `stack-mu.mjs` (Brief) or `run-production-local` (Production), with free mocks. Agent cases use mock-middleware (Research and Ideation), deck replay, or the Production relay's mock provider.

Every AFTER case also records:
- `picker_entry`: the stored entry, with each value's `by`, display name and `at`;
- `chain_actors`.

### Phase P — the Brief conflict picker (owner decision 1)

Each case's BEFORE baseline is the test named in brackets.

- **P1 · Two people, one field: both versions shown, with names** [before: B1].
  - Steps: strat1 and creative1 open the same Brief and both edit `insight` from the same starting value. strat1 saves first; creative1 saves second.
  - Assert:
    - creative1's save is **not applied**, and creative1 sees "Two versions of Insight";
    - the field shows a badge for everyone, including a third user, acct1, after the SSE refresh;
    - clicking it shows both texts, labelled "Strat One" and "Creative One" (display names, not ids, not "document"), each with a time;
    - the stored entry has `by: human:strat1@wk` and `by: human:creative1@wk`.
- **P2 · Pick either one; the loser is kept** [before: H2].
  - Steps: acct1 picks creative1's version.
  - Assert:
    - the field now holds creative1's text;
    - the entry is `resolved` with `chosen` and `decided_by`;
    - a `resolve` decision has actor `human:acct1@wk`;
    - strat1's text is still in the entry's `values`, and can be found from the field's history.
  - Repeat, picking strat1's version.
- **P3 · Three writers** [before: B8, H3].
  - Steps: three people save the same field from the same base.
  - Assert: one entry with **three** values, three names, no duplicates. The first save applies; the next two go to the picker.
- **P4 · Writer offline** [before: H4, F3].
  - Steps: creative1 goes offline while editing. strat1 saves. creative1 comes back and presses Done.
  - Assert: creative1's text lands as a picker value labelled with their name. Nothing is overwritten.
- **P5 · Unresolved, then someone edits again** [before: H5].
  - Steps: leave a P1 entry open; prod1 edits the field.
  - Assert: prod1 is told there are open versions; their text joins the same entry as a further value. No second entry is opened for the same field. The lock blocker still counts one.
- **P6 · Different fields still merge** [before: A2, C1].
  - Assert: no picker entry, both values applied, both pages refresh within 2 s from SSE.
- **P7 · Unsent-draft restore** [before: F2].
  - Steps: a stale localStorage draft is restored after the server value moved.
  - Assert: it goes to the picker instead of saving over the newer value.
- **P8 · Whole-array fields** [before: A3, C4].
  - Steps: 8 people lock 8 different fields at once.
  - Assert: 8 locks held, no picker entry.
- **P9 · Old client.** A `patch-data` from a person without `read` on a picker-enabled app. Assert it is refused with a clear message (03 §edge cases), or record what happens.
- **P10 · Confidentiality.** A tbwa user's SSE never receives a wk picker entry or name. Inside wk, behaviour follows the answer to Q5.

### Phase L — per-element locks and agents that wait (owner decision 2)

Run each L case first on Brief (template tool, SSE-carried locks), then on Production (relay awareness) once phase R exists.

- **L1 · Two people grab at once** [before: B1, C5].
  - Steps: both focus the same field or element in the same 50 ms (`Promise.all` of clicks).
  - Assert: exactly one holds it; the other sees "<Name> is editing" within 1 s and cannot type into it. Neither loses text.
- **L2 · Ask to release.**
  - Steps: the blocked person presses Ask to release.
  - Assert: the holder sees "<Name> asks for Insight"; when the holder releases, the asker gets the lock.
- **L3 · Take over after a timeout.**
  - Steps: the holder types without saving, then goes idle past the timeout.
  - Assert:
    - Take over appears only after the timeout;
    - after the take-over, the previous holder's unsaved text appears as a picker value labelled with their name;
    - a take-over decision is recorded with the taker as actor.
- **L4 · Holder's tab dies.**
  - Steps: close the holder's page with no unload handler (`page.close({runBeforeUnload:false})`).
  - Assert: after heartbeat plus stale time (30 s proposed), others may take it at once. Restart the server and check that locks are re-taken by pages that still hold them.
- **L5 · Holder offline.**
  - Steps: `setOffline(true)` on the holder.
  - Assert:
    - the lock goes stale and another person takes it;
    - when the holder comes back, their unsaved text becomes a picker value, not a write;
    - the holder is told they lost the lock.
- **L6 · Holder idle with no unsaved text.**
  - Assert: after the timeout, a take-over adds no picker value, because there is nothing to keep.
- **L7 · An agent waits, then offers a second version** [before: G1].
  - Steps: strat1 holds `insight`. Start a job that writes `insight`: Research via mock-middleware on a Research field, or Brief `regenerate_field` once a free stand-in exists.
  - Assert:
    - the job's write to `insight` waits; its other fields apply;
    - after strat1 releases, the agent's value appears as a picker value labelled with the agent's name (e.g. "Brief agent");
    - strat1's text is not overwritten.
- **L8 · An agent behind a lock that never releases.**
  - Steps: start the stack with a short agent-wait cap (e.g. 30 s, via test config), then hold the lock past it.
  - Assert:
    - the agent lands its value in the picker after the cap;
    - the job ends done, not hung;
    - no second paid or model call is made (count the mock's requests).
- **L9 · Element deleted while locked.**
  - Steps: B deletes the card or element A holds.
  - Assert: the delete is refused with "<A> is editing this". Then make an offline delete replay and assert the picker shows "deleted by B / edited by A".
- **L10 · Same person, two tabs.**
  - Assert: the second tab sees "You are editing this in another tab" and can take over at once; the first tab's unsaved text goes to the picker.
- **L11 · Take-over during an agent write.**
  - Steps: an agent is waiting on A's lock; B takes over.
  - Assert: the agent keeps waiting on B, and its value still lands in the picker. No write lands on B's text.
- **L12 · Confidentiality of locks and cursors.**
  - Assert: a tbwa user sees no wk lock or presence event, and a user who cannot open a document (Q5) gets no lock or cursor for it. Events carry ids and names only, never field text (inspect the SSE or socket frames in the HAR).

### Phase R — Production relay and presence (owner decision 2)

The relay must carry what `03-fix-options.md` §2 lists. Run on `run-production-local` with 2–4 roster users, mock provider.

- **R1 · Live scene.** A moves a card; B sees it within 500 ms; both docs converge (`Y.encodeStateVector` equal).
- **R2 · Different fields of one element** (A recolours, B moves). Assert both are kept, matching `production-tool/canvas-engine/src/y/layout.ts:12-14`.
- **R3 · Same single-value field.** The lock (L1) prevents it. Force the case with an offline replay, and assert it goes to the picker, not to silent Yjs last-writer-wins.
- **R4 · Script text.** Two people type in one shot, in its fragment, while unlocked (or locked, per Q8). Assert the result converges and `last_writer` and the 60 s decisions name each person correctly. The relay stamps the sender.
- **R5 · One `.clan` writer.**
  - Steps: with two browsers open, run for 5 minutes.
  - Assert:
    - no `PUT …/save` comes from browsers while the room is live;
    - checkpoints are written by the relay only, at the four moments;
    - no 409 from the store;
    - after everyone leaves, the `.clan` opens with every edit in it.
- **R6 · Presence.** Each browser shows the others' names and colours. Cursors appear in scene coordinates and move within 200 ms. A closed tab disappears within 30 s.
- **R7 · Relay restart.** Clients reconnect with no lost edits; unsent local updates are sent after reconnect.
- **R8 · Offline browser.** It edits offline, reconnects, and merges. Single-value collisions go to the picker.
- **R9 · Agent job result on a locked element.**
  - Steps: a mock-provider job finishes for an element another person holds.
  - Assert: the job lands as a second version in the picker, labelled with the crew name (`production-tool/clan-store/src/attribution.ts`).
- **R10 · Paid-job safety unchanged.** Two people press Make on the same card. The relay's existing idempotency still holds: one job, the 2-in-flight cap enforced (`production-tool/relay/service.py:1047-1050, 1108`).
- **R11 · Cross-agency.** A tbwa browser can never join a wk room (socket refused), even with the room id.
- **R12 · Attribution cannot be forged.** A client that sends updates claiming another person's id is ignored: the relay's stamp wins.

### Ideation (deferred by the owner)

Keep B3, C3 and G5 as its BEFORE baseline. Write its P, L or R cases after the owner picks its route (`03-fix-options.md` §4).

## Test counts

| Phase | Kind | Count |
|---|---|---|
| A | BEFORE, run now | 11 |
| B | BEFORE, run now | 8 |
| C | BEFORE, run now | 5 |
| D | BEFORE, run now | 4 |
| E | BEFORE, run now | 6 |
| F | BEFORE, run now | 6 |
| G | BEFORE, run now | 6 |
| H | BEFORE, run now | 6 |
| R0 | BEFORE, run now | 1 |
| HO-B | BEFORE, run now | 9 (HO-B9 new) |
| HO | AFTER, not testable until built (built first) | 13 |
| P | AFTER, not testable until built | 10 |
| L | AFTER, not testable until built | 12 (×2 tools) |
| R | AFTER, not testable until built | 12 |
| [PAID] | opt-in | 2 |

**62 cases can run today for free; 48 produced a verdict in the 2026-12-07 baseline (6 more were recorded NOT TESTABLE). 47 acceptance cases wait on builds**: HO 13, P 10, L 12, R 12. That is 59 runs, counting L on both tools.

## Known things that may be NOT TESTABLE LOCALLY today

- **P, L and R:** not built. Record NOT TESTABLE UNTIL BUILT, with "needs: Brief picker", "needs: lock service" or "needs: Production relay".
- **G3:** depends on a free `draft_brief` stand-in.
- **A7 with `safe_patch.sh`:** the path is unknown (Q4).
- **Two web tasks on one EFS** (deploy overlap): can be reproduced locally as two napkin-web processes on one data dir with different ports. That is faithful, so it is allowed as an optional A12. Record it under "multi-process".
- **B6:** depends on the Brand Clan editor being reachable in the e2e seed.

## End report the executing agent writes

The rollup table (BEFORE and AFTER columns per area), then the three worst breaks with evidence paths, then every NOT TESTABLE item with what it needs, then any test where the prediction was wrong. Keep the report outside the repo, in the evidence dir.
