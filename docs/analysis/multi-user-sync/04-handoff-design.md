# Person handoff: the floor (owner re-scope, 2026-12-07)

Record: `features/person-handoff.clan` (`exploring`, not approved). Handoff comes before the sync work in the build order (`03-fix-options.md`).

This is the **floor** to build on: a visible, recorded convention. It does not enforce anything.
- **Roles and authorization are separate**, and neither is built now: no role checks, no permission for anyone in particular, no client membership, no access grants. Everyone in a workspace sees every client, as today (`crates/napkin-web/src/tenant.rs:6-12`).
- **Anyone can assign, reassign or recall**, so a handoff never gets stuck. Every change is recorded in the chain, with who made it.
- **Flow:** I assign a document to Keith. Keith sees it under **Assigned to me** on the landing (in-app only), opens it, and works on it.
- **No technical enforcement** of "only the assignee edits". Others are not made read-only. A banner, **"Assigned to Keith"**, gives the convention something to point at. Blocks come later, shaped by how agencies actually work.
- **Several assignees:** each makes her own copy of the next document. This is the existing spin-off, which carries the source frozen as upstream (`docs/contracts/os-layer.md:358-362`).
- **Kept from before:**
  - both entry points: **Assign** on a document, and **Spin off and assign** from Portals;
  - the sender sees each person's status;
  - anyone can recall;
  - nothing is automatic and there are no timers.

## 1. The record and where it lives

The storage choice is unchanged; the compatibility findings still hold.

| Option | Verdict | Why |
|---|---|---|
| Manifest key | Rejected | Old readers ignore unknown keys (`crates/clan-sdk/src/manifest.rs:805-811`). But `Manifest` has no catch-all (`manifest.rs:20-88`), so any older tool that rewrites the manifest drops the key (every patch does: `crates/clan-sdk/src/pack.rs:398-407`). |
| Key in `shared/data.yaml` | Rejected | Four schemas refuse unknown top-level keys: `app/templates/ideation/schema.json`, `brand-clan/schema.json`, `style-pack/schema.json`, `production-tool/contracts/document.schema.json`. Data is also frozen into every spin-off's `upstream` (`os-layer.md:406-412`). |
| Chain only | Audit trail only | Working out the current state means folding a chain that compresses. |
| **`shared/handoff.yaml` entry** | **Chosen** | `clan validate` checks only required entries, registered files and hashes (`crates/clan-sdk/src/validate.rs:60-130`). `pack` carries every other entry forward (`pack.rs:403-420`), so older writers keep it. |

Every change is also **one chain decision of kind `lease`**. All are pinned except `opened` (§2a). `lease` is already a known kind (`crates/clan-sdk/src/decision.rs:27-41`; `os-layer.md:64-65, 133`). A new kind such as `handoff` is rejected by the repo-built `clan validate` (exit 2, content: `validate.rs:294-299`), but the installed release 1.2.1 accepts it silently (baseline HO-B5). The two disagree. `lease` is clean on both. Pinning keeps the entries out of compression.

```yaml
v: 1
enforce: none          # reserved: a later version can say assignee_only without a migration
state: assigned        # assigned | recalled | completed   (no file = never assigned)
by: human:sam@wk       # who made this change, stamped by the host from the session, never from the app
at: 2026-12-07T10:00:00Z
note: "Brief is ready; deck for Friday."   # short; the long note stays in agent/next-agent-brief.md
assignees:
  - who: human:keith@wk
    state: pending     # pending | opened | copy_made | done
    opened_at: null
    copies: []         # [{doc, at}]: filled from spin-off backrefs
decision: d_…          # the lease decision behind this state
```

**Rules for the entry:**
- `agent/next-agent-brief.md` stays the free-text note (`spec/CLAN-SPEC.md:446-460`).
- **Spin-off does not carry the entry,** as "the lease does not travel" (`os-layer.md:378`). Spin off and assign writes a fresh entry in the child.
- **The entry is registered in the manifest file list with role `handoff`.** That way its hash is checked.
- **`by` is always the host's `ctx.actor`.** That is the signed-in person (`crates/napkin-web/src/tenant.rs:82-90`); the app cannot set it. This is what lets role checks be added later without rework (§7).

## 2. State machine (no permission checks)

Anyone signed in to the workspace may trigger any of these. Each one writes the entry and one pinned `lease` decision, with the actor and an `action`.

| From | Event | To | Recorded as |
|---|---|---|---|
| none | **Assign** to one or several people, with a note | `assigned`, each assignee `pending` | `lease` `assign` |
| none | **Spin off and assign** (Portals) | child `assigned`; the source gets only its normal backref (`crates/napkin-host/src/library.rs:814-860`) | `lease` `assign` in the child |
| assigned | An assignee opens the document **for the first time** in this handoff | that person `pending` → `opened` | `lease`, action `opened` (owner, Q-H3). Not pinned. Written by a separate `POST` from the shell after the open, never by the GET. Later opens write nothing (§2a) |
| assigned | An assignee spins it off | that person → `copy_made`, with the copy | the existing backref, plus the entry update in the **same change**. If that makes every assignee finished, also `lease` `complete` (auto) |
| assigned | **Done** (for someone who finishes without a copy) | that person → `done` | `lease` `done`. If that makes every assignee finished, also `lease` `complete` (auto) |
| assigned | The last current assignee reaches `copy_made` or `done` | `completed` **automatically** (owner, Q-H5). Worked out from the states, in the same change as the step that finished it. No timer | `lease` `complete`, pinned; actor = the person whose action finished it; rationale "every assignee finished" |
| assigned | **Reassign** (change who) | `assigned`, new people `pending` | `lease` `reassign` |
| assigned | **Recall** | `recalled`, which reads as no handoff | `lease` `recall` |
| recalled or completed | Assign again | `assigned` | `lease` `assign` |

### 2a. Owner answers (2026-12-07) and what they change

**Q-H3: "opened" is also a decision in the history. DECIDED by the owner, 2026-12-07.**
- **Kind and action.** Kind `lease`, action `opened`.
- **Written on each assignee's FIRST open per handoff only.** Later opens write nothing.
  - A reassign or a new assign starts a new handoff, so the person can be "opened" again there.
  - Only `assign`, `reassign`, `recall`, `done` and `complete` lines are pinned.
- **NOT pinned.** The handoff entry holds the state, so this history line may be compressed after the verbatim window.
- **Why first open only:** writing on every open would add a document write and a version bump each time someone glances at the document. It would also flood "Pick up where you left off" with `last_editor` changes (`app/src/shell/nui/deskData.ts:217-218`).
  - Non-assignees opening the document write nothing.
  - Two tabs opening at once: the ops are serialised in `Session::perform` (`crates/napkin-host/src/session.rs:219-262`), so the second sees "already opened" and is a no-op.
- **Extra writes.** At most one per assignee per handoff: `shared/handoff.yaml` and one chain line, in one change.
- **Read-sets and agent jobs: no effect on fields.** The write touches no `shared/data.yaml` leaf. A running job's base becomes stale, but it is judged leaf by leaf against its `read` (`crates/napkin-host/src/ops/middleware.rs:243-262`), and every unchanged leaf applies. All current jobs send `read`, so none hits "stale base and no read-set".
- **Pick-up rows.** The `opened` write must not set `last_editor` for the pick-up rows. The listing should skip `lease` decisions when it works out `last_editor`. One small change in `crates/napkin-host/src/listing.rs`.
- **Template tools: no effect on the page.** Brief, Research, Deck and Ideation send no base version; they merge on the newest copy.
- **Production: a real complication.**
  - Its browser saves the whole project with `If-Match` against the version it opened (`crates/napkin-web/src/save.rs:87-112`). Any server-side handoff write (assign, reassign, recall, opened, complete) bumps the version, so every open Production tab would get the "saved somewhere else" conflict on its next save. That includes the assignee's own tab, right after her own first open.
  - **Fix in `save.rs`.** When the only writes between the browser's base and the stored version are handoff writes, accept the save and carry the stored `shared/handoff.yaml` and the new `lease` decisions into the incoming bytes.
  - The host records which versions were handoff-only, in a small per-document list beside the snapshots (`crates/napkin-web/src/snapshots.rs`).
  - This is about 1.5–2.5 extra days, and it is required. Without it, handoff makes Production conflicts routine.

**Q-H5: completion is automatic.**
- It is worked out from the assignees' states, with no timer. The **Done** action stays, for someone who finishes without making a copy.
- Because a copy is made by spin-off, the spin-off path that writes the backref into the source (`crates/napkin-host/src/library.rs:814-860`) must update the entry, and write `complete` when it is the last one, **in the same change**. Otherwise a crash between the two leaves a finished handoff showing as open.
- **Who counts:** only the *current* assignees.
  - A copy made by a non-assignee does not count.
  - A reassign resets the list.
  - Copies made before a reassign stay listed, but count only if their maker is still assigned.
- **After completion.** The banner shows "Handed off · done" for a while (display only), then stops. The document is free to assign again.

**Copies made before a recall stay.** Each is its own document; nothing in spin-off deletes a child. The sender's view lists them as "made before recall".

## 3. Where each piece lives

| Piece | Where | Change |
|---|---|---|
| Entry read and write, spin-off skip, `lease` helpers | clan-sdk: a new module beside `pack.rs`; the spin-off path in `crates/clan-sdk/src/instantiate.rs` | new |
| Ops: `assign`, `reassign`, `recall`, `complete`, `mark_opened` | napkin-host `ops/` plus routes in `crates/napkin-host/src/routes.rs`. They go through `Session::perform` (`crates/napkin-host/src/session.rs:219-262`), so they are serialised per document and version-checked by the store | new |
| `copies` from backrefs | napkin-host `library.rs` (backrefs, `:814-860`) | small |
| Listing summary | `LibraryItem.handoff {state, to[], by, at}` in `crates/napkin-host/src/listing.rs:75-96`, read with the chain the listing cache already reads | small |
| SSE event | `handoff-changed {doc, to[], state}`: ids only, no title or note. Published on the agency stream (`crates/napkin-web/src/events.rs:52-57`) | small |
| Production save keeps the entry | `crates/napkin-web/src/save.rs:70-112`. If the browser's bytes lack `shared/handoff.yaml`, copy the stored one in under the same lock (§5) | small |
| **Banner** "Assigned to Keith · by Sam · 2 days ago", with Reassign and Recall | the shell's document bar, around the frame, so no template changes. Production shows it in its own top bar (`production-tool/web/src/ui/chrome/Bar.tsx`) | new |
| **Assign** dialog | a shell people picker from the workspace roster (the People list the shell already loads), plus a note | new |
| **Sender status** "Keith: opened · Aoife: copy made →" | a shell panel off the banner | new |
| **Spin off and assign** | Portals Make rows (`app/src/frame/portalsModel.ts:267-290`, `onMake` → `app/src/components/barMenus.ts:300`): a second action per row that spins off and then assigns | small |
| **Assigned to me** | a landing section under "Pick up where you left off" (`app/src/shell/nui/Desk.tsx:251-275`; rows from `app/src/shell/nui/deskData.ts:156-260`). It is fed by the polled listing (`app/src/shell/landing/useLanding.ts:18, 68`) and re-read at once on `handoff-changed` when signed in. On sign-in it is simply in the first listing | new |
| Contracts | `docs/contracts/os-layer.md`: a handoff section (entry, states, `lease` actions, event, "does not travel"). `spec/CLAN-SPEC.md`: the optional entry beside `next-agent-brief.md` | doc |

**Per tool.** Brief, Research, Deck and Ideation need **no template change**: the banner and dialogs live in the shell around the frame. Production needs its own bar banner and the save-keeps-entry check.

## 4. Edge cases that still matter with no enforcement

| Case | Behaviour |
|---|---|
| Assigned to someone who has left the roster | The handoff stays. The banner says "Keith is no longer on the roster". Anyone reassigns or recalls. The Assign picker lists only active people (`crates/napkin-web/src/people.rs` `active`) |
| Assign to yourself | Allowed. It reads as "I'm taking this", and is useful on a shared board. Recorded like any other assign |
| A → B → A | Allowed. Each hop is its own decision; history shows them all |
| Two people reassign at once | Both go through `perform` on the shared session, so they are serialised in one process. The second applies on top of the first, and both are recorded. Across processes, the store's version check turns one into a 409 (`crates/napkin-web/src/store.rs:385-427`); the shell says "changed just now" and re-reads |
| An assigned document edited by others anyway | Allowed by design. The banner was the warning. The chain shows who edited (`actor` on every write, `crates/napkin-host/src/ops/edit.rs:94-106`). The same-field silent overwrite from `01-findings.md` still applies, so the sync work is still needed |
| An agent run on an assigned document | Allowed for anyone, as today. Its change lands under the existing read-set rule: a field someone changed since the job read it becomes a contest, never an overwrite (`crates/napkin-host/src/ops/middleware.rs:243-262`). That matches "agents never overwrite a person's text" |
| Spin-off of an assigned document by a non-assignee | Allowed. Sender status shows "also copied by Sam" (from the backref) |
| Exports and snapshots | Exports carry the entry; it is harmless to old readers. On Assign, a Production project saves with `X-Clan-Reason: handoff`, which always snapshots (`crates/napkin-web/src/snapshots.rs:32, 43, 55, 63`). Other tools record the version handed over on the `assign` decision (`at_version`) |
| Production whole-project save drops the entry | The browser store rewrites the whole `.clan` (`production-tool/web/src/store/server.ts:1-10`). Whether it keeps unknown entries is unknown. Mitigation in `save.rs` (§3). HO-B3 decides whether it is needed |
| Offline | Assign, reassign and recall are server ops, so they fail cleanly while offline and the shell says so. A person editing offline is unaffected: nothing blocks her |
| A sealed (approved) brief handed off | "Locked for handoff" is the existing approve lock (`crates/clan-sdk/src/extract.rs:1962`; `os-layer.md:721+`), which is separate. The assignee spins it off, as today |
| Confidentiality | Nothing new is exposed. The listing and SSE are already agency-wide. The event carries ids only; the note stays inside the document and does not travel into copies |

## 5. What was removed, and why it is safe to drop

| Removed | Why it is safe now | What keeps it addable later without rework |
|---|---|---|
| Host guard refusing non-assignee writes (in `perform` and the bypass routes) | The owner chose convention first. Nothing that works today breaks | The hook points are named: `Session::perform` (`crates/napkin-host/src/session.rs:219`) plus `save.rs:70-112`, `api.rs:709-721` (`/patch`), `api.rs:729-746` (`set_title`) and `trash.rs`. The entry's `enforce: none` becomes `assignee_only` with no migration |
| Override flow and its decisions | With no block there is nothing to override | Overrides would be `lease` `override` decisions, the same kind |
| Roles (lead, producer), `Ctx.roles`, People-page role editing | No mechanism reads them | Every change already records `by` (host-stamped), so later checks can be applied and audited against history |
| Client membership and access grants | Everyone sees every client, as today | Grants would be `lease` decisions, plus a field on `assignees[]` |
| Read-only mode in each template | No enforcement | The banner lives in the shell, so a later read-only mode is one flag from the host into the frame |
| 403 `{handoff}` error body | No refusals | Add it with the guard |

**Role label: added now (owner, Q-H6). Read by nothing.**
- **Stored:** `role: Option<String>` on the person in `_people/people.json` (`crates/napkin-web/src/people.rs:87-112`).
  - It has a serde default and is skipped when empty, so old files and old servers read it unchanged.
  - It is free text, capped at 40 characters. Suggested values in the UI: Strategist, Creative, Producer, Account, Lead.
- **Set:** by the People admin through the existing `POST` and `PATCH /admin/people` (`crates/napkin-web/src/admin.rs:34-39`). Each change is logged in `changes.jsonl` like any other (`people.rs:787-812`).
- **Shown:** on the People page (`app/src/shell/people/*`) and, as a grey label, beside a name in the Assign picker. Display only.
- **Read by nothing for any decision.**
  - It is **not** copied into `Account` (`crates/napkin-web/src/auth.rs:74-78`), the session cookie, `Ctx` (`crates/napkin-host/src/ctx.rs:101-112`), sandbox tokens or any route check.
  - A unit test pins it: `Account` and `Ctx` have no role field. A grep in review confirms no reader outside the People API and the display.
  - The roster TSV seed stays two columns.

## 6. Size, files, risks

| Area | Files | Days |
|---|---|---|
| clan-sdk | new `handoff.rs`; `lib.rs`; `instantiate.rs` (spin-off skip); tests | 1.5–2.5 |
| napkin-host | `ops/handoff.rs` (new), `routes.rs`, `session.rs` (methods), `library.rs` (copies), `listing.rs` (summary), tests | 2.5–4 |
| napkin-web | `api.rs` routes and `doc_session` reuse, `events.rs` (event), `save.rs` (keep entry), tests | 1.5–2.5 |
| Shell | `app/src/host/http.ts` and `types.ts` (calls, event), banner and assign dialog and status panel (new components beside `app/src/components/barMenus.ts`), `app/src/frame/portalsModel.ts` (Spin off and assign), `app/src/shell/nui/Desk.tsx` and `deskData.ts` (Assigned to me), tests | 4–6 |
| Production | `production-tool/web/src/ui/chrome/Bar.tsx` (banner), Assign through the host routes, handoff-reason save | 1–2 |
| Production save rebase over handoff-only writes (Q-H3) | `crates/napkin-web/src/save.rs`, `snapshots.rs` (handoff-only version list), tests | 1.5–2.5 |
| "opened" decision, first open only, and the `last_editor` skip (Q-H3) | `ops/handoff.rs`, `listing.rs`, a shell call after open | 0.5–1 |
| Auto-complete in the spin-off backref change, plus Done (Q-H5) | `crates/napkin-host/src/library.rs`, `ops/handoff.rs` | 0.5–1 |
| Role label (Q-H6) | `crates/napkin-web/src/people.rs`, `admin.rs`, `app/src/shell/people/*`, picker label, the no-reader test | 0.5–1 |
| Contracts and spec | `docs/contracts/os-layer.md`, `spec/CLAN-SPEC.md` | 1 |
| Tests (the HO cases below) | harness in `test-sandbox/multi-user-sync/` | 1.5–2.5 |

**Total: about 16–25 working days for one person (roughly 3.5–5 weeks); about 2.5–3 weeks with two.** That is the floor (13–20) plus the owner's three answers (3–5.5). The previous enforced design was 26–38 days.

**What could still break:**
- **Production saves losing the entry.** The `save.rs` mitigation covers it.
- **Production conflicts after any handoff write**, now including `opened`. Without the `save.rs` rebase (§2a), every open Production tab would hit the conflict box after a handoff change.
- **The listing summary adds a read per document.** It is cached with the chain read, so the risk is low.
- **Portals rows gain a second action.** `app/tests` snapshot tests of Portals will need updating.
- **The SSE event reaches every tab in the agency.** It carries ids only.

**Earlier top risks that no longer apply:**
- a missed guard on a bypass route (there is no guard);
- the roles dependency;
- the client-grant confidentiality question.

**Reduced:** spoofable staging sign-in (`infra/envs/staging/main.tf:271-272`) now affects only *labels*: who assigned, who recalled. It affects no permissions. It still matters for trusting the history.

**Unchanged and separate:** the shared Edit-mode flag on one session (`crates/napkin-host/src/session.rs:510-516`). It is a latent bug, found here, and not part of this floor.

## 7. Questions for the owner

- Q-H3, Q-H5 and Q-H6 were answered on 2026-12-07 (§2a, §5).
- The owner confirmed (2026-12-07) that "opened" is written on each person's first open per handoff only, and not pinned (§2a).
- **No questions remain open for the floor.**

## 8. Test changes (APPLIED to `02-test-plan.md` on 2026-12-07, after the baseline run)

These are now in `02-test-plan.md` phase HO. A new case was added there: **HO-B9**, which checks that Production's whole-project save keeps `shared/handoff.yaml`. The baseline's HO-B3 covered only host patch and spin-off, and passed: the entry survives a patch and is not copied by spin-off. The text below is kept for the record.

**Replace** the phase HO block with the following. HO-B1 to HO-B5 are unchanged. HO-B6 changes. HO-B7 and HO-B8 stay but are no longer handoff dependencies: move them to "other findings".

**BEFORE, runnable now:**
- HO-B1 to HO-B5 as written.
- **HO-B6 (new wording):** no handoff exists today. `/api/session` and the listing carry no `handoff`. Any agency member edits.

**AFTER, NOT TESTABLE UNTIL BUILT.** Run on `stack-mu.mjs` with users sam, keith, aoife, plus tia@tbwa:

- **HO1 · Assign.** Sam assigns to keith with a note.
  - Expect:
    - `shared/handoff.yaml` has `state: assigned`, `by: human:sam@wk`, keith `pending`;
    - a pinned `lease` `assign` decision, actor sam;
    - the banner "Assigned to Keith" for every viewer;
    - **aoife can still edit**, with a 200 (no enforcement, by design).
- **HO2 · Notification.**
  - Expect:
    - signed in, keith sees the item in Assigned to me within 2 s over SSE;
    - signed out, he sees it on his next sign-in;
    - tia@tbwa never receives the event;
    - the HAR shows the event carries ids only.
- **HO3 · Opened (first open only).**
  - Steps: Keith opens the document in two tabs at once, then again later. Aoife opens it too.
  - Expect:
    - keith `opened`;
    - exactly **one** `lease` `opened` decision, actor keith, not pinned;
    - no further decision on the later opens;
    - nothing written for aoife;
    - the pick-up row's `last_editor` unchanged.
- **HO4 · Several assignees.** Assign to keith and aoife; each spins off.
  - Expect:
    - two copies, each with the source frozen under `upstream`;
    - sender status reads "Keith: copy made →, Aoife: copy made →";
    - the copies have **no** `shared/handoff.yaml`;
    - after the second copy, the handoff is **`completed` automatically**, in the same change as aoife's spin-off, with a pinned `lease` `complete`, actor aoife.
  - Variant: keith presses **Done** without a copy and aoife makes a copy. Expect it completed.
  - Variant: a non-assignee's copy does not count.
- **HO5 · Spin off and assign** from Portals. Expect the child assigned to keith, and the source changed only by its backref.
- **HO6 · Anyone can recall and reassign.**
  - Steps: aoife (neither the sender nor an assignee) reassigns to sam. Keith then recalls. tia@tbwa tries to reassign.
  - Expect:
    - aoife's and keith's changes are each recorded with their actor;
    - after the recall the banner is gone, and copies stay ("made before recall");
    - tia gets 404: other agencies are already separate.
- **HO7 · Two at once.** Aoife and keith reassign in the same 50 ms.
  - Expect both serialised: both decisions are in the chain, the final state is the later one, and no 5xx. With the optional two-process A12 setup, one gets a 409.
- **HO8 · Edge people.**
  - Assign to a removed person: the banner shows it, and the picker does not offer them.
  - Assign to yourself: allowed.
  - A → B → A: both recorded.
- **HO9 · An agent on an assigned document.** Use mock-middleware `start_campaign` on an assigned Research doc, started by aoife. Expect the run allowed; a field keith changed meanwhile becomes a contest, not an overwrite.
- **HO10 · Production.**
  - Assign: expect a save with reason `handoff` and a snapshot.
  - Then edit in the browser and let autosave run: expect `shared/handoff.yaml` still present after the browser's whole-project save.
  - Keith opens the project, which writes `opened`. Then keith and sam, who still has a tab open from before the assign, both edit and autosave.
  - Expect **no conflict box** for either. The saves are rebased over handoff-only writes, and the `opened` and `assign` decisions survive in the saved file.
- **HO11 · Old readers.** The released `clan validate` and `clan read data` on an assigned file: expect it valid and the entry kept.
- **HO12 · Offline.**
  - Assign while offline: expect a clear failure in the shell.
  - Edit offline on an assigned doc, then reconnect: expect the edit lands (nothing blocks).

- **HO13 · Role label (Q-H6).**
  - Steps: the admin sets keith's role to "Creative".
  - Expect:
    - it shows on the People page and in the Assign picker;
    - `/api/session`, the sandbox grant and the `Ctx` actor carry no role;
    - an admin-API test confirms an old `people.json` without `role` still loads;
    - every handoff action behaves the same whatever the label says.

**Update the counts:** HO-B stays 8 runnable now. HO becomes 13 AFTER cases instead of 17.
